/** 库存余额与流水（第 10 节）。 */

import type { Step } from '../db/executor';
import type { InventoryRow, InventoryTransaction, InventoryTxType } from '../domain/types';
import { newId, nowIso } from '../domain/ids';
import { auditStep, beginIdempotent, ex, idempotencyStep } from './context';
import { DomainError } from './catalog';

export const TX_TYPE_LABEL: Record<InventoryTxType, string> = {
  initial: '初始入库', reservation: '下单预留', reservation_release: '取消预留', sale: '已售出',
  refund_return: '退货入库', correction_return: '撤销后入库', restock: '补货',
  correction: '盘点调整', damaged: '报损', gift: '赠出', personal: '自用', lost: '遗失', other: '其他'
};

export function getInventory(eventId: string, variantId: string): Promise<InventoryRow | null> {
  return ex().readOne<InventoryRow>(
    'SELECT * FROM inventory WHERE event_id = ? AND variant_id = ?',
    [eventId, variantId]
  );
}

export function listInventory(eventId: string): Promise<InventoryRow[]> {
  return ex().read<InventoryRow>('SELECT * FROM inventory WHERE event_id = ?', [eventId]);
}

export interface StockOverview {
  variant_id: string;
  product_name: string;
  cover_asset_id?: string | null;
  short_name: string | null;
  variant_name: string;
  sku: string | null;
  bundles: string | null;
  in_event: number;
  low_stock_threshold: number;
  initial_stock: number | null;
  physical_stock: number | null;
  reserved_stock: number | null;
}

/** 单品即使没有单独参展，只要套装还用到它，仍需备货、补货和盘点。 */
export function listStockOverview(eventId: string) {
  return ex().read<StockOverview>(
    `WITH parts AS (
       SELECT bc.component_variant_id AS variant_id, GROUP_CONCAT(bp.name, '、') AS bundles
       FROM event_variant_configs c JOIN bundle_components bc ON bc.bundle_variant_id = c.variant_id
       JOIN product_variants bv ON bv.id = c.variant_id JOIN products bp ON bp.id = bv.product_id
       WHERE c.event_id = ? AND bv.archived = 0 AND bp.archived = 0
       GROUP BY bc.component_variant_id
     )
     SELECT v.id AS variant_id, p.name AS product_name, p.cover_asset_id, p.short_name, v.name AS variant_name,
            v.sku, parts.bundles, c.variant_id IS NOT NULL AS in_event,
            COALESCE(c.low_stock_threshold, 3) AS low_stock_threshold,
            i.initial_stock, i.physical_stock, i.reserved_stock
     FROM product_variants v JOIN products p ON p.id = v.product_id
     LEFT JOIN parts ON parts.variant_id = v.id
     LEFT JOIN event_variant_configs c ON c.variant_id = v.id AND c.event_id = ?
     LEFT JOIN inventory i ON i.variant_id = v.id AND i.event_id = ?
     WHERE p.type IN ('normal', 'gift') AND (c.variant_id IS NOT NULL OR parts.variant_id IS NOT NULL)
     ORDER BY c.sort_order IS NULL, c.sort_order, p.name, v.name`,
    [eventId, eventId, eventId]
  );
}

export function needsStock(row: StockOverview) {
  return row.physical_stock == null || row.physical_stock - (row.reserved_stock ?? 0) <= row.low_stock_threshold;
}

/** 流水也要显示已从展会移除的商品名。 */
export function listStockHistory(eventId: string, limit: number, variantId?: string) {
  return ex().read<InventoryTransaction & { product_name: string; variant_name: string; order_no: number | null }>(
    `SELECT t.*, p.name AS product_name, v.name AS variant_name, o.human_readable_number AS order_no
     FROM inventory_transactions t JOIN product_variants v ON v.id = t.variant_id
     JOIN products p ON p.id = v.product_id LEFT JOIN orders o ON o.id = t.order_id
     WHERE t.event_id = ? ${variantId ? 'AND t.variant_id = ?' : ''} ORDER BY t.created_at DESC, t.rowid DESC LIMIT ?`,
    variantId ? [eventId, variantId, limit] : [eventId, limit]
  );
}

export function listTransactions(eventId: string, variantId?: string): Promise<InventoryTransaction[]> {
  if (variantId) {
    return ex().read<InventoryTransaction>(
      'SELECT * FROM inventory_transactions WHERE event_id = ? AND variant_id = ? ORDER BY created_at DESC, id DESC',
      [eventId, variantId]
    );
  }
  return ex().read<InventoryTransaction>(
    'SELECT * FROM inventory_transactions WHERE event_id = ? ORDER BY created_at DESC, id DESC',
    [eventId]
  );
}

/**
 * 初始化初始库存。只做一次；之后补货、盘点、报损都走流水，不覆盖 initial_stock。
 */
export async function initializeStock(
  eventId: string,
  variantId: string,
  quantity: number,
  operationId?: string
): Promise<void> {
  if (!Number.isSafeInteger(quantity) || quantity < 0) throw new DomainError('库存请填 0 或正整数');
  const opId = operationId ?? newId();
  const { hash, existing: idempotentResult } = await beginIdempotent('inventory.initial', opId, { eventId, variantId, quantity });
  if (idempotentResult) return;

  const existing = await ex().readOne<{ c: number }>(
    "SELECT COUNT(*) AS c FROM inventory_transactions WHERE event_id = ? AND variant_id = ? AND type = 'initial'",
    [eventId, variantId]
  );
  if (Number(existing?.c ?? 0) > 0) {
    // 已经初始化过：只有在还没有其他流水时才允许改写，避免制造两套初始库存来源
    const other = await ex().readOne<{ c: number }>(
      "SELECT COUNT(*) AS c FROM inventory_transactions WHERE event_id = ? AND variant_id = ? AND type <> 'initial'",
      [eventId, variantId]
    );
    if (Number(other?.c ?? 0) > 0) {
      throw new DomainError('这款商品已有库存记录，请用补货或盘点来调整');
    }
  }

  const steps: Step[] = [
    {
      t: 'assert',
      sql: "SELECT COUNT(*) FROM inventory_transactions WHERE event_id = ? AND variant_id = ? AND type <> 'initial'",
      params: [eventId, variantId],
      equals: 0,
      message: '这款商品已有库存记录，请用补货或盘点来调整'
    },
    {
      t: 'assert',
      sql: 'SELECT COALESCE((SELECT reserved_stock FROM inventory WHERE event_id = ? AND variant_id = ?), 0)',
      params: [eventId, variantId],
      equals: 0,
      message: '这款商品已有订单预留，请用补货或盘点调整库存'
    },
    {
      t: 'run',
      sql: `UPDATE inventory_transactions SET delta_physical = ? WHERE event_id = ? AND variant_id = ? AND type = 'initial'`,
      params: [quantity, eventId, variantId]
    },
    {
      t: 'run',
      sql: `INSERT INTO inventory_transactions (id, event_id, variant_id, delta_physical, delta_reserved, type, order_id, operation_id, reason, note, created_at)
            SELECT ?, ?, ?, ?, 0, 'initial', NULL, ?, NULL, NULL, ?
            WHERE NOT EXISTS (SELECT 1 FROM inventory_transactions t WHERE t.event_id = ? AND t.variant_id = ? AND t.type = 'initial')`,
      params: [newId(), eventId, variantId, quantity, opId, nowIso(), eventId, variantId]
    },
    {
      t: 'run',
      sql: `INSERT INTO inventory (event_id, variant_id, initial_stock, physical_stock, reserved_stock)
            VALUES (?, ?, ?, ?, 0)
            ON CONFLICT(event_id, variant_id) DO UPDATE SET initial_stock = excluded.initial_stock, physical_stock = excluded.physical_stock`,
      params: [eventId, variantId, quantity, quantity]
    },
    idempotencyStep(opId, 'inventory.initial', hash, { eventId, variantId, quantity })
  ];
  await ex().tx(steps);
}

export interface AdjustInput {
  eventId: string;
  variantId: string;
  /** 实际库存增减量，整数（可为负）。 */
  deltaPhysical: number;
  type: Extract<InventoryTxType, 'restock' | 'correction' | 'damaged' | 'personal' | 'lost' | 'other'>;
  reason?: string | null;
  note?: string | null;
  operationId?: string;
}

/**
 * 库存调整（补货 / 盘点 / 报损 / 自用 / 丢失 / 其他）。
 * 余额与流水在同一事务写入；调整后实际库存低于已预留时拒绝。
 */
export async function adjustStock(input: AdjustInput): Promise<{ before: number; after: number }> {
  if (!Number.isSafeInteger(input.deltaPhysical) || input.deltaPhysical === 0) {
    throw new DomainError('请填写增减件数，数量要用整数');
  }
  const opId = input.operationId ?? newId();
  const { hash, existing } = await beginIdempotent('inventory.adjust', opId, input);
  if (existing) return existing as { before: number; after: number };

  const inv = await getInventory(input.eventId, input.variantId);
  if (!inv) throw new DomainError('该商品没有库存记录，请先设置初始库存');
  const before = inv.physical_stock;
  const after = before + input.deltaPhysical;
  if (!Number.isSafeInteger(after)) throw new DomainError('数量太大，请核对库存');

  const steps: Step[] = [
    {
      t: 'assert',
      sql: 'SELECT CASE WHEN COALESCE((SELECT physical_stock + ? FROM inventory WHERE event_id = ? AND variant_id = ?), -1) >= 0 THEN 1 ELSE 0 END',
      params: [input.deltaPhysical, input.eventId, input.variantId],
      equals: 1,
      message: '调整后实际库存会变成负数'
    },
    {
      t: 'assert',
      sql: 'SELECT CASE WHEN COALESCE((SELECT physical_stock + ? - reserved_stock FROM inventory WHERE event_id = ? AND variant_id = ?), -1) >= 0 THEN 1 ELSE 0 END',
      params: [input.deltaPhysical, input.eventId, input.variantId],
      equals: 1,
      message: '调整后库存会低于已预留件数，请先核对待付款订单'
    },
    {
      t: 'run',
      sql: 'UPDATE inventory SET physical_stock = physical_stock + ? WHERE event_id = ? AND variant_id = ?',
      params: [input.deltaPhysical, input.eventId, input.variantId],
      expectChanges: 1
    },
    {
      t: 'one',
      sql: 'SELECT physical_stock FROM inventory WHERE event_id = ? AND variant_id = ?',
      params: [input.eventId, input.variantId]
    },
    {
      t: 'run',
      sql: `INSERT INTO inventory_transactions (id, event_id, variant_id, delta_physical, delta_reserved, type, order_id, operation_id, reason, note, created_at)
            VALUES (?, ?, ?, ?, 0, ?, NULL, ?, ?, ?, ?)`,
      params: [
        newId(),
        input.eventId,
        input.variantId,
        input.deltaPhysical,
        input.type,
        opId,
        input.reason ?? null,
        input.note ?? null,
        nowIso()
      ]
    },
    auditStep('inventory.adjust', 'inventory', input.variantId, {
      eventId: input.eventId,
      delta: input.deltaPhysical,
      type: input.type,
      before,
      after,
      reason: input.reason ?? null
    }),
    idempotencyStep(opId, 'inventory.adjust', hash, { before, after })
  ];
  const results = await ex().tx(steps);
  const updated = results[3] as { physical_stock?: number } | null;
  const actualAfter = updated?.physical_stock !== undefined ? Number(updated.physical_stock) : after;
  return { before: actualAfter - input.deltaPhysical, after: actualAfter };
}

/** 对账：余额等于流水累计，预留等于待付款订单成分汇总。 */
export async function reconcile(eventId: string): Promise<string[]> {
  const problems: string[] = [];
  const names = await ex().read<{ id: string; name: string }>(
    `SELECT v.id, p.name || CASE WHEN v.name IN ('默认', '默认规格', '') THEN '' ELSE ' · ' || v.name END AS name
     FROM inventory i JOIN product_variants v ON i.variant_id = v.id JOIN products p ON p.id = v.product_id
     WHERE i.event_id = ?`, [eventId]);
  const byId = new Map(names.map(row => [row.id, row.name]));
  const physical = await ex().read<{ variant_id: string; diff: number }>(
    `SELECT i.variant_id,
            i.physical_stock - COALESCE((SELECT SUM(t.delta_physical) FROM inventory_transactions t
              WHERE t.event_id = i.event_id AND t.variant_id = i.variant_id), 0) AS diff
     FROM inventory i WHERE i.event_id = ?`,
    [eventId]
  );
  for (const r of physical) {
    if (Number(r.diff) !== 0) problems.push(`「${byId.get(r.variant_id) ?? '未知商品'}」实际库存和出入库记录相差 ${Math.abs(r.diff)} 件`);
  }
  const reserved = await ex().read<{ variant_id: string; diff: number }>(
    `SELECT i.variant_id,
            i.reserved_stock - COALESCE((SELECT SUM(c.quantity_total)
               FROM order_inventory_components c
               JOIN order_items oi ON oi.id = c.order_item_id
               JOIN orders o ON o.id = oi.order_id
               WHERE o.status = 'pending_payment' AND o.event_id = i.event_id
                 AND c.component_variant_id = i.variant_id), 0) AS diff
     FROM inventory i WHERE i.event_id = ?`,
    [eventId]
  );
  for (const r of reserved) {
    if (Number(r.diff) !== 0) problems.push(`「${byId.get(r.variant_id) ?? '未知商品'}」预留库存和待付款订单相差 ${Math.abs(r.diff)} 件`);
  }
  const negative = await ex().read<{ variant_id: string }>(
    'SELECT variant_id FROM inventory WHERE event_id = ? AND (physical_stock < 0 OR reserved_stock < 0 OR physical_stock < reserved_stock)',
    [eventId]
  );
  for (const r of negative) problems.push(`请核对「${byId.get(r.variant_id) ?? '未知商品'}」的实际库存和预留数量`);
  return problems;
}

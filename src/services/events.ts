/** 展会、参展配置、支付方式（第 9、14 节）。 */

import type { Step } from '../db/executor';
import type { Currency, Event, EventVariantConfig, PaymentMethod } from '../domain/types';
import { newId, nowIso } from '../domain/ids';
import { validateEventDates } from '../domain/event-dates';
import { auditStep, ex, getSetting } from './context';
import { DomainError } from './catalog';

/** Reorder the visible subset while preserving the slots of hidden products. */
export async function saveMenuOrder(eventId: string, ids: string[]): Promise<void> {
  if (!ids.length || new Set(ids).size !== ids.length) throw new DomainError('商品顺序无效');
  const rows = await ex().read<{ variant_id: string }>(
    `SELECT c.variant_id FROM event_variant_configs c JOIN product_variants v ON v.id=c.variant_id
     JOIN products p ON p.id=v.product_id WHERE c.event_id=? ORDER BY c.sort_order, p.name, v.name`, [eventId]
  );
  const selected = new Set(ids);
  if (ids.some(id => !rows.some(row => row.variant_id === id))) throw new DomainError('参展商品已变化，请重新打开排序');
  let next = 0;
  const steps: Step[] = [{ t: 'assert', sql: 'SELECT COUNT(*) FROM event_variant_configs WHERE event_id=?', params: [eventId], equals: rows.length, message: '参展商品已变化，请重新打开排序' }, ...rows.map((row, index): Step => ({
    t: 'run', sql: 'UPDATE event_variant_configs SET sort_order=? WHERE event_id=? AND variant_id=?',
    params: [index, eventId, selected.has(row.variant_id) ? ids[next++] : row.variant_id], expectChanges: 1
  }))];
  steps.push(auditStep('menu.reorder', 'event', eventId, { variantIds: ids }));
  await ex().tx(steps);
}

export function listEvents(): Promise<Event[]> {
  return ex().read<Event>('SELECT * FROM events ORDER BY created_at DESC');
}

export function getEvent(id: string): Promise<Event | null> {
  return ex().readOne<Event>('SELECT * FROM events WHERE id = ?', [id]);
}

export async function getActiveEvent(): Promise<Event | null> {
  return ex().readOne<Event>("SELECT * FROM events WHERE status = 'active'");
}

export interface EventInput {
  name: string;
  start_date?: string | null;
  end_date?: string | null;
  timezone?: string;
  booth_number?: string | null;
  currency: Currency;
  note?: string | null;
}

export async function createEvent(input: EventInput): Promise<string> {
  const name = input.name.trim();
  if (!name) throw new DomainError('展会名称不能为空');
  const dateErr = validateEventDates(input.start_date ?? null, input.end_date ?? null);
  if (dateErr) throw new DomainError(dateErr);
  const id = newId();
  const now = nowIso();
  await ex().tx([
    {
      t: 'run',
      sql: `INSERT INTO events (id, name, start_date, end_date, timezone, booth_number, currency, status, note, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
      params: [
        id,
        name,
        input.start_date ?? null,
        input.end_date ?? null,
        input.timezone ?? 'Asia/Shanghai',
        input.booth_number?.trim() || null,
        input.currency,
        input.note ?? null,
        now,
        now
      ]
    }
  ]);
  return id;
}

export async function updateEvent(
  id: string,
  patch: Partial<Pick<Event, 'name' | 'start_date' | 'end_date' | 'timezone' | 'booth_number' | 'currency' | 'note'>>
): Promise<void> {
  const current = await getEvent(id);
  if (!current) throw new DomainError('展会不存在');
  if (patch.name !== undefined && !patch.name.trim()) {
    throw new DomainError('展会名称不能为空');
  }
  if (patch.start_date !== undefined || patch.end_date !== undefined) {
    const nextStart = patch.start_date !== undefined ? patch.start_date : current.start_date;
    const nextEnd = patch.end_date !== undefined ? patch.end_date : current.end_date;
    const dateErr = validateEventDates(nextStart ?? null, nextEnd ?? null);
    if (dateErr) throw new DomainError(dateErr);
  }
  const changingCurrency = patch.currency !== undefined && patch.currency !== current.currency;
  const steps: Step[] = [];
  if (changingCurrency) {
    if (current.status !== 'draft') throw new DomainError('开场后不能再更改币种');
    steps.push(
      {
        t: 'assert',
        sql: `SELECT COUNT(*) FROM events e WHERE e.id = ? AND e.status = 'draft'
              AND NOT EXISTS (SELECT 1 FROM orders WHERE event_id = e.id)
              AND NOT EXISTS (SELECT 1 FROM cash_movements WHERE event_id = e.id)
              AND NOT EXISTS (SELECT 1 FROM settlements WHERE event_id = e.id)`,
        params: [id], equals: 1, message: '本场已开场或有收支记录，不能再更改币种'
      },
      {
        t: 'run',
        sql: `UPDATE event_variant_configs SET event_price_minor = (
                SELECT p.default_price_minor FROM product_variants v JOIN products p ON p.id = v.product_id
                WHERE v.id = event_variant_configs.variant_id AND p.default_currency = ?
              ) WHERE event_id = ?`,
        params: [patch.currency!, id]
      },
      { t: 'run', sql: 'DELETE FROM settings WHERE key = ?', params: [`promotions.${id}`] }
    );
  }
  const fields: [string, unknown][] = [];
  for (const key of ['name', 'start_date', 'end_date', 'timezone', 'booth_number', 'currency', 'note'] as const) {
    const v = patch[key];
    if (v !== undefined) fields.push([key, key === 'name' && typeof v === 'string' ? v.trim() : v]);
  }
  if (!fields.length) return;
  await ex().tx([
    ...steps,
    {
      t: 'run',
      sql: `UPDATE events SET ${fields.map(([c]) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      params: [...fields.map(([, v]) => v as string | null), nowIso(), id]
    }
  ]);
}

/** 开场：校验配置与离线状态，并把展会置为 active（同时最多一个）。 */
export async function activateEvent(id: string): Promise<void> {
  const ev = await getEvent(id);
  if (!ev) throw new DomainError('展会不存在');
  if (ev.status === 'active') return;
  if (ev.status === 'closed') throw new DomainError('本场已经收摊，请选择「重新打开」');
  const active = await getActiveEvent();
  if (active && active.id !== id) {
    const activePending = await ex().readOne<{ c: number }>(
      "SELECT COUNT(*) AS c FROM orders WHERE event_id = ? AND status = 'pending_payment'",
      [active.id]
    );
    if (Number(activePending?.c ?? 0) > 0) {
      throw new DomainError(`「${active.name}」还有 ${activePending?.c} 笔待付款。请先处理这些订单，再为下一场开场`);
    }
  }
  const issues = await checkEventReady(id);
  if (issues.length) throw new DomainError(`无法开场：${issues.join('；')}`);
  const now = nowIso();
  await ex().tx([
    {
      t: 'assert',
      sql: "SELECT COUNT(*) FROM orders o JOIN events e ON e.id = o.event_id WHERE e.status = 'active' AND e.id <> ? AND o.status = 'pending_payment'",
      params: [id],
      equals: 0,
      message: '上一场还有待付款订单，请先处理'
    },
    ...(active && active.id !== id
      ? [
          { t: 'run' as const, sql: "UPDATE events SET status = 'closed', updated_at = ? WHERE status = 'active' AND id <> ?", params: [now, id] },
          auditStep('event.close', 'event', active.id, { reason: 'switch_to_new_event', nextEventId: id })
        ]
      : [{ t: 'run' as const, sql: "UPDATE events SET status = 'closed', updated_at = ? WHERE status = 'active' AND id <> ?", params: [now, id] }]),
    { t: 'run', sql: "UPDATE events SET status = 'active', updated_at = ? WHERE id = ? AND status = 'draft'", params: [now, id], expectChanges: 1 },
    auditStep('event.open', 'event', id, { name: ev.name })
  ]);
}

export async function checkEventReady(id: string): Promise<string[]> {
  const issues: string[] = [];
  const ev = await getEvent(id);
  if (!ev) return ['展会不存在'];

  type CheckRow = {
    product_name: string;
    variant_name: string;
    type: string;
    event_price_minor: number | null;
    has_inventory: number;
    bundle_incomplete: number;
  };
  const rows = await ex().read<CheckRow>(
    `SELECT p.name AS product_name, v.name AS variant_name, p.type, c.event_price_minor,
            i.variant_id IS NOT NULL AS has_inventory,
            p.type = 'bundle' AND (
              NOT EXISTS (SELECT 1 FROM bundle_components bc WHERE bc.bundle_variant_id = c.variant_id)
              OR EXISTS (SELECT 1 FROM bundle_components bc
                         WHERE bc.bundle_variant_id = c.variant_id AND NOT EXISTS (
                           SELECT 1 FROM inventory bi WHERE bi.event_id = c.event_id AND bi.variant_id = bc.component_variant_id))
            ) AS bundle_incomplete
     FROM event_variant_configs c
     JOIN product_variants v ON v.id = c.variant_id AND v.archived = 0
     JOIN products p ON p.id = v.product_id AND p.archived = 0
     LEFT JOIN inventory i ON i.event_id = c.event_id AND i.variant_id = c.variant_id
     WHERE c.event_id = ? AND c.enabled = 1 ORDER BY c.sort_order, p.name, v.name`,
    [id]
  );
  function describe(items: CheckRow[]) {
    const first = items[0];
    const name = [first.product_name, ['默认', '默认规格'].includes(first.variant_name) ? null : first.variant_name].filter(Boolean).join(' · ');
    return `「${name}」${items.length > 1 ? `等 ${items.length} 个规格` : ''}`;
  }
  if (!rows.length) issues.push('请先把商品加入本场并上架');
  const missingPrice = rows.filter(r => r.type !== 'gift' && r.event_price_minor == null);
  if (missingPrice.length) issues.push(`${describe(missingPrice)}未设置本场价格`);
  const noStock = rows.filter(r => (r.type === 'normal' || r.type === 'gift') && !r.has_inventory);
  if (noStock.length) issues.push(`${describe(noStock)}未设置初始库存`);
  const bundles = rows.filter(r => r.bundle_incomplete);
  if (bundles.length) issues.push(`请检查${describe(bundles)}的套装内容，为每件单品填写初始库存`);

  const methods = await getEventPaymentMethods(id);
  if (!methods.length && rows.some(r => r.type !== 'gift' && r.event_price_minor !== 0)) {
    issues.push('请至少勾选一种收款方式');
  }
  const incompleteQr = methods.filter((m) => m.type === 'qr_payment' && !m.qr_asset_id);
  if (incompleteQr.length) {
    issues.push(`「${incompleteQr.map((m) => m.name).join('」「')}」的收款码未上传，请先添加图片`);
  }
  return issues;
}

/** 复制展会：只复制配置，不复制订单、库存余额、现金流水。 */
export async function duplicateEvent(id: string, newName: string): Promise<string> {
  const ev = await getEvent(id);
  if (!ev) throw new DomainError('展会不存在');
  const freshId = newId();
  const now = nowIso();
  await ex().tx([
    {
      t: 'run',
      sql: `INSERT INTO events (id, name, start_date, end_date, timezone, booth_number, currency, status, note, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
      params: [
        freshId,
        newName.trim() || `${ev.name}（副本）`,
        ev.start_date,
        ev.end_date,
        ev.timezone,
        ev.booth_number,
        ev.currency,
        ev.note,
        now,
        now
      ]
    },
    {
      t: 'run',
      sql: `INSERT INTO event_variant_configs (event_id, variant_id, enabled, event_price_minor, sort_order, purchase_limit, show_exact_stock, low_stock_threshold, kiosk_visible)
            SELECT ?, variant_id, enabled, event_price_minor, sort_order, purchase_limit, show_exact_stock, low_stock_threshold, kiosk_visible
            FROM event_variant_configs WHERE event_id = ?`,
      params: [freshId, id]
    },
    {
      t: 'run',
      sql: 'INSERT INTO settings (key,value) SELECT ?,value FROM settings WHERE key=?',
      params: [`promotions.${freshId}`, `promotions.${id}`]
    },
    {
      t: 'run',
      sql: `INSERT INTO event_payment_methods (event_id, payment_method_id, enabled, sort_order)
            SELECT ?, payment_method_id, enabled, sort_order FROM event_payment_methods WHERE event_id = ?`,
      params: [freshId, id]
    }
  ]);
  return freshId;
}

export async function closeEvent(id: string): Promise<void> {
  const ev = await getEvent(id);
  if (!ev) throw new DomainError('展会不存在');
  const pending = await ex().readOne<{ c: number }>(
    "SELECT COUNT(*) AS c FROM orders WHERE event_id = ? AND status = 'pending_payment'",
    [id]
  );
  if (Number(pending?.c ?? 0) > 0) {
    throw new DomainError(`还有 ${pending?.c} 笔待付款订单未处理，不能收摊`);
  }
  await ex().tx([
    {
      t: 'assert',
      sql: "SELECT COUNT(*) FROM orders WHERE event_id = ? AND status = 'pending_payment'",
      params: [id],
      equals: 0,
      message: '还有待付款订单未处理，不能收摊'
    },
    { t: 'run', sql: "UPDATE events SET status = 'closed', updated_at = ? WHERE id = ?", params: [nowIso(), id], expectChanges: 1 },
    auditStep('event.close', 'event', id, {})
  ]);
}

/** 重新打开已关闭展会：需要原因与审计记录，且不能与另一个 active 展会冲突。 */
export async function reopenEvent(id: string, reason: string): Promise<void> {
  if (!reason.trim()) throw new DomainError('请填写重新打开的原因');
  const ev = await getEvent(id);
  if (!ev) throw new DomainError('展会不存在');
  if (ev.status !== 'closed') throw new DomainError('只有已收摊的展会可以重新打开');
  const active = await getActiveEvent();
  if (active && active.id !== id) {
    throw new DomainError(`「${active.name}」还在营业，请先收摊`);
  }
  await ex().tx([
    {
      t: 'assert',
      sql: "SELECT COUNT(*) FROM events WHERE status = 'active' AND id <> ?",
      params: [id],
      equals: 0,
      message: '另一场展会还在营业，请先收摊'
    },
    { t: 'run', sql: "UPDATE events SET status = 'active', updated_at = ? WHERE id = ? AND status = 'closed'", params: [nowIso(), id], expectChanges: 1 },
    auditStep('event.reopen', 'event', id, { reason })
  ]);
}

/** 只有未产生订单、库存或现金等业务流水的草稿展会可删除。 */
export async function deleteDraftEvent(id: string): Promise<void> {
  const ev = await getEvent(id);
  if (!ev) throw new DomainError('展会不存在');
  if (ev.status !== 'draft') throw new DomainError('只能删除准备中的展会');
  const counts = await Promise.all([
    ex().readOne<{ c: number }>('SELECT COUNT(*) AS c FROM orders WHERE event_id = ?', [id]),
    ex().readOne<{ c: number }>('SELECT COUNT(*) AS c FROM inventory_transactions WHERE event_id = ?', [id]),
    ex().readOne<{ c: number }>('SELECT COUNT(*) AS c FROM cash_movements WHERE event_id = ?', [id])
  ]);
  const total = counts.reduce((a, r) => a + Number(r?.c ?? 0), 0);
  if (total > 0) throw new DomainError('本场已有订单、库存或收支记录，无法删除');
  await ex().tx([
    { t: 'run', sql: 'DELETE FROM event_variant_configs WHERE event_id = ?', params: [id] },
    { t: 'run', sql: 'DELETE FROM event_payment_methods WHERE event_id = ?', params: [id] },
    { t: 'run', sql: 'DELETE FROM inventory WHERE event_id = ?', params: [id] },
    { t: 'run', sql: "DELETE FROM events WHERE id = ? AND status = 'draft'", params: [id], expectChanges: 1 },
    { t: 'run', sql: 'DELETE FROM settings WHERE key = ?', params: [`promotions.${id}`] },
    {
      t: 'run',
      sql: `UPDATE settings SET value = COALESCE((
              SELECT id FROM events ORDER BY (status = 'active') DESC, created_at DESC, id LIMIT 1
            ), '') WHERE key = 'app.current_event_id' AND value = ?`,
      params: [id]
    }
  ]);
}

/* ------------------------------------------------------------ 参展配置 */

export interface EventConfigRow extends EventVariantConfig {
  product_id: string;
  product_name: string;
  product_type: string;
  variant_name: string;
  sku: string | null;
  category_name: string | null;
  archived: number;
  initial_stock: number | null;
  physical_stock: number | null;
  reserved_stock: number | null;
}

export async function listEventConfigs(eventId: string): Promise<EventConfigRow[]> {
  return ex().read<EventConfigRow>(
    `SELECT c.*, p.id AS product_id, p.name AS product_name, p.type AS product_type, p.archived AS archived,
            v.name AS variant_name, v.sku, cat.name AS category_name,
            i.initial_stock, i.physical_stock, i.reserved_stock
     FROM event_variant_configs c
     JOIN product_variants v ON v.id = c.variant_id
     JOIN products p ON p.id = v.product_id
     LEFT JOIN categories cat ON cat.id = p.category_id
     LEFT JOIN inventory i ON i.event_id = c.event_id AND i.variant_id = c.variant_id
     WHERE c.event_id = ?
     ORDER BY c.sort_order, p.name, v.name`,
    [eventId]
  );
}

/**
 * 把商品规格加入本场。
 *
 * 本场价格直接沿用商品的默认价格 —— 原来插入的是 NULL，
 * 于是「加入所选」之后整张表的「本场价格」是空的，现场看起来像没定价，
 * 而且被开场的「N 个启用商品未设置本场价格」挡住，还不知道拦在哪。
 * 弹窗里写的「本场价格默认沿用商品默认价格」本来就该是这个意思。
 *
 * 币种不同则仍然留空：把 120 日元当 120 元是实打实的算错账，
 * 宁可让摊主自己填，也不做汇率臆测。
 */
export async function addVariantsToEvent(eventId: string, variantIds: string[]): Promise<void> {
  if (!variantIds.length) return;
  const ev = await getEvent(eventId);
  const currency = ev?.currency ?? null;
  const steps: Step[] = [];
  for (const variantId of variantIds) {
    steps.push({
      t: 'run',
      sql: `INSERT INTO event_variant_configs (event_id, variant_id, enabled, event_price_minor, sort_order, purchase_limit, show_exact_stock, low_stock_threshold, kiosk_visible)
            SELECT ?, ?, 1,
                   (SELECT CASE WHEN p.default_currency = ? THEN p.default_price_minor ELSE NULL END
                      FROM product_variants v2 JOIN products p ON p.id = v2.product_id
                     WHERE v2.id = ?),
                   (SELECT COALESCE(MAX(sort_order),0)+1 FROM event_variant_configs WHERE event_id = ?),
                   NULL, 0, 3,
                   CASE WHEN (SELECT p.type FROM product_variants v2 JOIN products p ON p.id = v2.product_id WHERE v2.id = ?) = 'gift' THEN 0 ELSE 1 END
            ON CONFLICT(event_id, variant_id) DO NOTHING`,
      params: [eventId, variantId, currency, variantId, eventId, variantId]
    });
  }
  if (steps.length) await ex().tx(steps);
}

export async function updateConfig(
  eventId: string,
  variantId: string,
  patch: Partial<Omit<EventVariantConfig, 'event_id' | 'variant_id'>>
): Promise<void> {
  const ev = await getEvent(eventId);
  if (patch.purchase_limit != null && (!Number.isSafeInteger(patch.purchase_limit) || patch.purchase_limit < 1)) {
    throw new DomainError('限购数量请填大于 0 的整数，不限购就留空');
  }
  if (patch.event_price_minor != null && (!Number.isSafeInteger(patch.event_price_minor) || patch.event_price_minor < 0)) {
    throw new DomainError('请填写正确的本场价格');
  }
  if (ev?.status === 'closed' && patch.event_price_minor !== undefined) {
    throw new DomainError('展会已收摊，不能改价');
  }
  const fields: [string, unknown][] = [];
  for (const key of ['enabled', 'event_price_minor', 'sort_order', 'purchase_limit', 'show_exact_stock', 'low_stock_threshold', 'kiosk_visible'] as const) {
    const v = patch[key];
    if (v !== undefined) fields.push([key, v]);
  }
  if (!fields.length) return;
  const steps: Step[] = [
    {
      t: 'run',
      sql: `UPDATE event_variant_configs SET ${fields.map(([c]) => `${c} = ?`).join(', ')}
            WHERE event_id = ? AND variant_id = ?`,
      params: [...fields.map(([, v]) => v as string | number | null), eventId, variantId]
    }
  ];
  // 清理或同步已失效的单品活动价：防止清空定价或降价低于活动特价后锁死整场「保存本场优惠」
  if (patch.event_price_minor !== undefined) {
    const promoKey = `promotions.${eventId}`;
    const raw = await getSetting(promoKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { prices?: Record<string, { kind: 'price' | 'rate'; value: number }> };
        const adj = parsed.prices?.[variantId];
        if (adj && (patch.event_price_minor === null || (adj.kind === 'price' && adj.value > patch.event_price_minor))) {
          steps.push({
            t: 'run',
            sql: "UPDATE settings SET value = json_set(json_remove(value, ?), '$.version', ?) WHERE key = ?",
            params: [`$.prices.${JSON.stringify(variantId)}`, newId(), promoKey]
          });
        }
      } catch {
        /* 忽略格式异常 */
      }
    }
  }
  await ex().tx(steps);
}

export async function setVariantsEnabled(eventId: string, variantIds: string[], enabled: boolean): Promise<void> {
  if (!variantIds.length) return;
  const steps: Step[] = variantIds.map((variantId) => ({
    t: 'run',
    sql: 'UPDATE event_variant_configs SET enabled = ? WHERE event_id = ? AND variant_id = ?',
    params: [enabled ? 1 : 0, eventId, variantId]
  }));
  await ex().tx(steps);
}

export async function bulkSetCategoryEnabled(
  eventId: string,
  categoryId: string,
  enabled: boolean
): Promise<void> {
  await ex().tx([
    {
      t: 'run',
      sql: `UPDATE event_variant_configs SET enabled = ?
            WHERE event_id = ? AND variant_id IN (
              SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.category_id = ?)`,
      params: [enabled ? 1 : 0, eventId, categoryId]
    }
  ]);
}

/**
 * 把规格从本场移除（连同它的本场配置整行删掉）。
 *
 * 与「下架」的区别：下架是留着配置、只是不进游客菜单与收银台；
 * 移除是从参展商品表里整行去掉，本场价格、库存开关、上架状态一起没了。
 *
 * 只挡一种情况：这件还有待付款订单占着预留 —— 那种状态下删配置会让预留凭空悬着。
 * 其余一律允许。**库存流水与 initial_stock 故意保留在原地**：
 * 它们是「这批货带到过这场」的记录，万一以后又加回来，备货数和流水都还在，
 * 不会被当成新加的货重录一遍（重复 initializeStock 会把 initial_stock 覆盖掉）。
 */
export async function removeVariantsFromEvent(eventId: string, variantIds: string[]): Promise<void> {
  if (!variantIds.length) return;
  const ph = variantIds.map(() => '?').join(',');
  const held = await ex().read<{ product_name: string; reserved_stock: number }>(
    `SELECT p.name AS product_name, i.reserved_stock
     FROM inventory i
     JOIN product_variants v ON v.id = i.variant_id
     JOIN products p ON p.id = v.product_id
     WHERE i.event_id = ? AND i.variant_id IN (${ph}) AND i.reserved_stock > 0`,
    [eventId, ...variantIds]
  );
  if (held.length) {
    throw new DomainError(
      `${held
        .map((h) => `「${h.product_name}」还有 ${h.reserved_stock} 件被待付款订单占用`)
        .join('；')}，请先处理这些订单`
    );
  }
  const steps: Step[] = variantIds.map((variantId) => ({
    t: 'run',
    sql: 'DELETE FROM event_variant_configs WHERE event_id = ? AND variant_id = ?',
    params: [eventId, variantId]
  }));
  // Removed products must not leave invisible, uneditable special prices behind.
  for (const variantId of variantIds) {
    steps.push({ t: 'run', sql: 'UPDATE settings SET value=json_remove(value,?) WHERE key=?',
      params: [`$.prices.${JSON.stringify(variantId)}`, `promotions.${eventId}`] });
  }
  steps.push({ t: 'run', sql: "UPDATE settings SET value=json_set(value,'$.version',?) WHERE key=?", params: [newId(), `promotions.${eventId}`] });
  steps.push(auditStep('event.variant_remove', 'event', eventId, { variantIds }));
  await ex().tx(steps);
}

/* ------------------------------------------------------------ 支付方式 */

export function listPaymentMethods(): Promise<PaymentMethod[]> {
  return ex().read<PaymentMethod>('SELECT * FROM payment_methods ORDER BY sort_order, name');
}

export async function createPaymentMethod(input: {
  name: string;
  type: PaymentMethod['type'];
  qr_asset_id?: string | null;
  instruction?: string | null;
  confirm_requires_pin?: boolean;
}): Promise<string> {
  const name = input.name.trim();
  if (!name) throw new DomainError('请填写收款方式名称');
  const id = newId();
  await ex().tx([
    {
      t: 'run',
      sql: `INSERT INTO payment_methods (id, name, type, qr_asset_id, enabled, sort_order, instruction, confirm_requires_pin, created_at)
            VALUES (?, ?, ?, ?, 1, (SELECT COALESCE(MAX(sort_order),0)+1 FROM payment_methods), ?, ?, ?)`,
      params: [
        id,
        name,
        input.type,
        input.qr_asset_id ?? null,
        input.instruction ?? null,
        input.confirm_requires_pin === false ? 0 : 1,
        nowIso()
      ]
    }
  ]);
  return id;
}

export async function updatePaymentMethod(
  id: string,
  patch: { name?: string; type?: PaymentMethod['type']; qr_asset_id?: string | null; enabled?: boolean; sort_order?: number; instruction?: string | null; confirm_requires_pin?: boolean }
): Promise<void> {
  const fields: [string, unknown][] = [];
  const map: Record<string, string> = {
    name: 'name',
    type: 'type',
    qr_asset_id: 'qr_asset_id',
    enabled: 'enabled',
    sort_order: 'sort_order',
    instruction: 'instruction',
    confirm_requires_pin: 'confirm_requires_pin'
  };
  for (const [key, col] of Object.entries(map)) {
    const v = (patch as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (key === 'name') {
      const trimmed = String(v).trim();
      if (!trimmed) throw new DomainError('请填写收款方式名称');
      fields.push([col, trimmed]);
      continue;
    }
    fields.push([col, typeof v === 'boolean' ? (v ? 1 : 0) : v]);
  }
  if (!fields.length) return;
  await ex().tx([
    {
      t: 'run',
      sql: `UPDATE payment_methods SET ${fields.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`,
      params: [...fields.map(([, v]) => v as string | number | null), id]
    }
  ]);
}

export interface EventPaymentMethodRow extends PaymentMethod {
  event_enabled: number;
  event_sort_order: number;
}

/** 本场启用的支付方式（模板不等于自动启用）。 */
export async function getEventPaymentMethods(eventId: string): Promise<EventPaymentMethodRow[]> {
  return ex().read<EventPaymentMethodRow>(
    `SELECT m.*, e.enabled AS event_enabled, e.sort_order AS event_sort_order
     FROM event_payment_methods e JOIN payment_methods m ON m.id = e.payment_method_id
     WHERE e.event_id = ? AND e.enabled = 1 AND m.enabled = 1
     ORDER BY e.sort_order, m.name`,
    [eventId]
  );
}

/** 只更改本场的一项支付方式。旧备份中的全局停用项在其他场次仍保持停用。 */
export async function setEventPaymentEnabled(eventId: string, methodId: string, enabled: boolean): Promise<void> {
  const steps: Step[] = [];
  if (enabled) {
    steps.push(
      {
        t: 'run',
        sql: `UPDATE event_payment_methods SET enabled = 0
              WHERE payment_method_id = ? AND EXISTS (SELECT 1 FROM payment_methods WHERE id = ? AND enabled = 0)`,
        params: [methodId, methodId]
      },
      { t: 'run', sql: 'UPDATE payment_methods SET enabled = 1 WHERE id = ?', params: [methodId] },
      {
        t: 'run',
        sql: `INSERT INTO event_payment_methods (event_id, payment_method_id, enabled, sort_order)
              VALUES (?, ?, 1, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM event_payment_methods WHERE event_id = ?))
              ON CONFLICT(event_id, payment_method_id) DO UPDATE SET enabled = 1`,
        params: [eventId, methodId, eventId]
      }
    );
  } else {
    steps.push({ t: 'run', sql: 'UPDATE event_payment_methods SET enabled = 0 WHERE event_id = ? AND payment_method_id = ?', params: [eventId, methodId] });
  }
  await ex().tx(steps);
}

export async function setEventPaymentMethods(
  eventId: string,
  methodIds: string[]
): Promise<void> {
  const steps: Step[] = [{ t: 'run', sql: 'DELETE FROM event_payment_methods WHERE event_id = ?', params: [eventId] }];
  methodIds.forEach((methodId, i) => {
    steps.push({
      t: 'run',
      sql: 'INSERT INTO event_payment_methods (event_id, payment_method_id, enabled, sort_order) VALUES (?, ?, 1, ?)',
      params: [eventId, methodId, i]
    });
  });
  await ex().tx(steps);
}

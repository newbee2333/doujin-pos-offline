/**
 * 订单、收款、退款、纠错与库存成分快照（第 11、13、15、16、17 节）。
 *
 * 关键点：
 * - 购物车不占库；pending_payment 预留；completed 消耗实际库存并释放原预留；voided 只释放预留。
 * - 套装与普通商品共用库存，按整单合并成分后校验，逐行检查会漏掉「A×1 + 含 A 的套装」这类冲突。
 * - 确认、取消、退款、纠错只读订单快照，不重读现行套装配方或价格。
 */

import type { Step } from '../db/executor';
import type {
  Currency,
  MenuItem,
  Order,
  OrderItem,
  Payment,
  PaymentMethodType,
  ProductType,
  StockComponent,
  Refund,
  OrderSource
} from '../domain/types';
import { newId, nowIso } from '../domain/ids';
import { mulQty, sumMinor } from '../domain/money';
import { auditStep, beginIdempotent, ex, idempotencyStep } from './context';
import { DomainError } from './catalog';
import { getBundleComponentsBatch } from './catalog';
import { getEvent } from './events';
import { automaticUnit, type OrderAdjustment, type PricedLine, type PriceAdjustment } from '../domain/pricing';
import { authorizeAdjustment, getPromotions, promotionGuard, quoteCart } from './promotions';

export class OrderValidationError extends Error {
  issues: string[];
  priceChanges?: { variantId: string; oldPrice: number; newPrice: number }[];
  constructor(issues: string[], priceChanges?: { variantId: string; oldPrice: number; newPrice: number }[]) {
    super(issues.join('；'));
    this.name = 'OrderValidationError';
    this.issues = issues;
    this.priceChanges = priceChanges;
  }
}

export interface CartLine {
  variantId: string;
  quantity: number;
  lineId?: string;
  manual?: PriceAdjustment;
}

interface VariantContext {
  variant_id: string;
  variant_name: string;
  sku: string | null;
  variant_archived: number;
  product_id: string;
  product_name: string;
  product_type: ProductType;
  product_archived: number;
  category_id: string | null;
  category_hidden: number | null;
  event_price_minor: number | null;
  enabled: number | null;
  purchase_limit: number | null;
  kiosk_visible: number | null;
  show_exact_stock: number | null;
  low_stock_threshold: number | null;
}

interface ResolvedItem {
  variantId: string;
  quantity: number;
  productId: string;
  productName: string;
  variantName: string;
  sku: string | null;
  productType: ProductType;
  unitPrice: number;
  subtotal: number;
  pricing?: PricedLine;
  /** 每 1 件该商品消耗的库存成分。 */
  perUnitComponents: { variantId: string; quantity: number; name: string; sku: string | null }[];
}

export interface OrderPlan {
  eventId: string;
  currency: Currency;
  items: ResolvedItem[];
  /** 整单合并后的成分需求。 */
  componentDemand: Map<string, number>;
  totalMinor: number;
  pricing: Awaited<ReturnType<typeof quoteCart>>;
}

/* ------------------------------------------------------------ 解析与校验 */

export async function buildOrderPlan(
  eventId: string,
  lines: CartLine[],
  opts: { source: OrderSource; expectedPrices?: Record<string, number>; manual?: OrderAdjustment }
): Promise<OrderPlan> {
  const event = await getEvent(eventId);
  if (!event) throw new DomainError('展会不存在');
  if (event.status !== 'active') throw new DomainError('本场暂不接单，请联系摊主');

  if (!lines.length) throw new OrderValidationError(['购物车是空的']);
  if (opts.source === 'kiosk' && (opts.manual || lines.some(l => l.manual))) throw new DomainError('游客不能设置人工优惠');
  const issues: string[] = [];
  const priceChanges: { variantId: string; oldPrice: number; newPrice: number }[] = [];

  const ids = lines.map((l) => l.variantId);
  const rows = await ex().read<VariantContext>(
    `SELECT v.id AS variant_id, v.name AS variant_name, v.sku, v.archived AS variant_archived,
            p.id AS product_id, p.name AS product_name, p.type AS product_type, p.archived AS product_archived,
            p.category_id, cat.hidden AS category_hidden,
            cfg.event_price_minor, cfg.enabled, cfg.purchase_limit, cfg.kiosk_visible,
            cfg.show_exact_stock, cfg.low_stock_threshold
     FROM product_variants v
     JOIN products p ON p.id = v.product_id
     LEFT JOIN categories cat ON cat.id = p.category_id
     LEFT JOIN event_variant_configs cfg ON cfg.variant_id = v.id AND cfg.event_id = ?
     WHERE v.id IN (${ids.map(() => '?').join(',')})`,
    [eventId, ...ids]
  );
  const ctxMap = new Map(rows.map((r) => [r.variant_id, r]));

  const bundleIds = rows.filter((r) => r.product_type === 'bundle').map((r) => r.variant_id);
  const bundleMap = await getBundleComponentsBatch(bundleIds);

  // 先做行级基础校验，避免已下架/已删除/数量异常的商品被 quoteCart 笼统报成「未设置本场价格」
  let cannotQuote = false;
  for (const line of lines) {
    const ctx = ctxMap.get(line.variantId);
    if (!ctx) {
      issues.push('有商品已下架，请重新核对购物车');
      cannotQuote = true;
      continue;
    }
    const qty = line.quantity;
    if (!Number.isInteger(qty) || qty <= 0) {
      issues.push('商品数量请填大于 0 的整数');
      cannotQuote = true;
      continue;
    }
    if (ctx.enabled !== 1) {
      issues.push(`「${ctx.product_name}」本场未上架`);
      if (ctx.product_type !== 'gift' && ctx.event_price_minor === null) cannotQuote = true;
      continue;
    }
    if (ctx.product_archived === 1 || ctx.variant_archived === 1) {
      issues.push(`「${ctx.product_name}」已归档`);
      if (ctx.product_type !== 'gift' && ctx.event_price_minor === null) cannotQuote = true;
      continue;
    }
    if (opts.source === 'kiosk') {
      if (ctx.category_hidden === 1) {
        issues.push(`「${ctx.product_name}」所在分类已隐藏`);
        continue;
      }
      if (ctx.kiosk_visible !== 1) {
        issues.push(`「${ctx.product_name}」暂时不能下单`);
        continue;
      }
    }
    if (ctx.product_type !== 'gift' && ctx.event_price_minor === null) {
      issues.push(`「${ctx.product_name}」未设置本场价格`);
      cannotQuote = true;
      continue;
    }
  }
  if (cannotQuote) throw new OrderValidationError(issues);

  const pricing = await quoteCart(eventId, lines, opts.manual);

  const items: ResolvedItem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ctx = ctxMap.get(line.variantId);
    if (!ctx || ctx.enabled !== 1 || ctx.product_archived === 1 || ctx.variant_archived === 1) continue;
    if (opts.source === 'kiosk' && (ctx.category_hidden === 1 || ctx.kiosk_visible !== 1)) continue;
    if (ctx.product_type !== 'gift' && ctx.event_price_minor === null) continue;
    const qty = line.quantity;
    const priced = pricing.lines[i];
    const unitPrice = priced.unit;
    if (opts.expectedPrices && opts.expectedPrices[line.variantId] !== undefined) {
      const expected = opts.expectedPrices[line.variantId];
      if (expected !== unitPrice) {
        priceChanges.push({ variantId: line.variantId, oldPrice: expected, newPrice: unitPrice });
      }
    }

    let perUnitComponents: ResolvedItem['perUnitComponents'] = [];
    if (ctx.product_type === 'bundle') {
      const comps = bundleMap.get(ctx.variant_id) ?? [];
      if (!comps.length) {
        issues.push(`套装「${ctx.product_name}」还没选好套装内的商品，请联系摊主`);
        continue;
      }
      perUnitComponents = comps.map((c) => ({
        variantId: c.component_variant_id,
        quantity: c.quantity,
        name: '',
        sku: null
      }));
    } else if (ctx.product_type === 'normal' || ctx.product_type === 'gift') {
      perUnitComponents = [
        { variantId: ctx.variant_id, quantity: 1, name: ctx.variant_name, sku: ctx.sku }
      ];
    }
    items.push({
      variantId: ctx.variant_id,
      quantity: qty,
      productId: ctx.product_id,
      productName: ctx.product_name,
      variantName: ctx.variant_name,
      sku: ctx.sku,
      productType: ctx.product_type,
      unitPrice,
      subtotal: mulQty(unitPrice, qty),
      pricing: priced,
      perUnitComponents
    });
  }

  if (priceChanges.length) {
    throw new OrderValidationError(['价格已变化，请确认新的金额后重新提交'], priceChanges);
  }

  // 整单合并成分需求
  const componentDemand = new Map<string, number>();
  const directQuantities = new Map<string, number>();
  for (const item of items) directQuantities.set(item.variantId, (directQuantities.get(item.variantId) ?? 0) + item.quantity);
  for (const item of items) {
    for (const c of item.perUnitComponents) {
      const need = c.quantity * item.quantity;
      componentDemand.set(c.variantId, (componentDemand.get(c.variantId) ?? 0) + need);
    }
  }

  // 库存校验：合并后的实际需求
  const compIds = Array.from(componentDemand.keys());
  if (compIds.length) {
    const invRows = await ex().read<{ variant_id: string; physical_stock: number; reserved_stock: number; name: string }>(
      `SELECT i.variant_id, i.physical_stock, i.reserved_stock, v.name
       FROM inventory i JOIN product_variants v ON v.id = i.variant_id
       WHERE i.event_id = ? AND i.variant_id IN (${compIds.map(() => '?').join(',')})`,
      [eventId, ...compIds]
    );
    const invMap = new Map(invRows.map((r) => [r.variant_id, r]));
    for (const [variantId, need] of componentDemand) {
      const inv = invMap.get(variantId);
      const available = inv ? inv.physical_stock - inv.reserved_stock : 0;
      if (available < need) {
        issues.push(`「${inv?.name || '商品'}」库存不足，还剩 ${available} 件，本单需要 ${need} 件`);
      }
    }
  }

  // 限购：对本单「实际消耗的每个 variant」逐一检查，而不是只遍历订单直接行。
  // 只遍历直接行时，没有单独加入购物车的套装成分根本不在 items 里，
  // 于是"只买套装"可以绕过限量单品的每单限购——而库存需求已经把它算进去了。
  const consumedByVariant = new Map<string, number>(componentDemand);
  for (const item of items) {
    // 套装自身也是商品，要受自己的限购约束（componentDemand 里只有它的成分，没有它自己）
    if (item.productType === 'bundle' || item.productType === 'non_stock') {
      consumedByVariant.set(
        item.variantId,
        Math.max(consumedByVariant.get(item.variantId) ?? 0, directQuantities.get(item.variantId) ?? 0)
      );
    }
  }
  // 成分 variant 可能不在订单直接行里，它们的限购配置要单独查出来
  const missingIds = Array.from(consumedByVariant.keys()).filter((id) => !ctxMap.has(id));
  if (missingIds.length) {
    const extra = await ex().read<VariantContext>(
      `SELECT v.id AS variant_id, v.name AS variant_name, v.sku, v.archived AS variant_archived,
              p.id AS product_id, p.name AS product_name, p.type AS product_type, p.archived AS product_archived,
              p.category_id, cat.hidden AS category_hidden,
              cfg.event_price_minor, cfg.enabled, cfg.purchase_limit, cfg.kiosk_visible,
              cfg.show_exact_stock, cfg.low_stock_threshold
       FROM product_variants v
       JOIN products p ON p.id = v.product_id
       LEFT JOIN categories cat ON cat.id = p.category_id
       LEFT JOIN event_variant_configs cfg ON cfg.variant_id = v.id AND cfg.event_id = ?
       WHERE v.id IN (${missingIds.map(() => '?').join(',')})`,
      [eventId, ...missingIds]
    );
    for (const r of extra) ctxMap.set(r.variant_id, r);
  }
  for (const [variantId, consumed] of consumedByVariant) {
    const ctx = ctxMap.get(variantId);
    if (!ctx || ctx.purchase_limit === null || consumed <= 0) continue;
    if (consumed > Number(ctx.purchase_limit)) {
      issues.push(`「${ctx.product_name}」每单限购 ${ctx.purchase_limit} 件，本单 ${consumed} 件`);
    }
  }

  if (issues.length) throw new OrderValidationError(issues);

  return {
    eventId,
    currency: event.currency,
    items,
    componentDemand,
    totalMinor: pricing.total,
    pricing
  };
}

/* -------------------------------------------------------------- 建单步骤 */
function checkExpectedQuote(plan: OrderPlan, expected: { expectedTotalMinor?: number; expectedPromotionVersion?: string }) {
  if ((expected.expectedTotalMinor !== undefined && expected.expectedTotalMinor !== plan.totalMinor) ||
      (expected.expectedPromotionVersion !== undefined && expected.expectedPromotionVersion !== plan.pricing.rules.version)) {
    throw new DomainError('价格或优惠已变化，请重新核对金额后提交');
  }
}

interface BuildResult {
  orderId: string;
  steps: Step[];
}

function insertOrderSteps(
  plan: OrderPlan,
  orderId: string,
  status: 'pending_payment' | 'completed',
  source: OrderSource,
  operationId: string,
  planned: { id: string | null; name: string | null; type: PaymentMethodType | null; instruction: string | null; qr: string | null },
  note?: string | null
): Step[] {
  const now = nowIso();
  const steps: Step[] = [
    promotionGuard(plan.eventId, plan.pricing.rules),
    ...plan.pricing.lines.map((line): Step => ({
      t: 'assert',
      sql: `SELECT COUNT(*) FROM event_variant_configs c JOIN product_variants v ON v.id=c.variant_id
            JOIN products p ON p.id=v.product_id WHERE c.event_id=? AND c.variant_id=? AND c.enabled=1
            AND (CASE WHEN p.type='gift' THEN 0 ELSE c.event_price_minor END)=?`,
      params: [plan.eventId, line.variantId, line.listUnit], equals: 1,
      message: '本场定价或上架状态已变化，请重新核对后提交'
    })),
    {
      t: 'assert',
      sql: "SELECT CASE WHEN (SELECT status FROM events WHERE id = ?) = 'active' THEN 1 ELSE 0 END",
      params: [plan.eventId],
      equals: 1,
      message: '本场已停止接单，订单未提交'
    },
    {
      t: 'run',
      sql: `INSERT INTO orders (id, human_readable_number, event_id, status, currency, subtotal_minor, total_minor,
              planned_payment_method_id, planned_method_name_snapshot, planned_method_type_snapshot,
              planned_instruction_snapshot, planned_qr_asset_id, source, created_at, completed_at, note, operation_id)
            VALUES (?, (SELECT COALESCE(MAX(human_readable_number), 0) + 1 FROM orders WHERE event_id = ?),
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        orderId,
        plan.eventId,
        plan.eventId,
        status,
        plan.currency,
        plan.pricing.subtotal,
        plan.totalMinor,
        planned.id,
        planned.name,
        planned.type,
        planned.instruction,
        planned.qr,
        source,
        now,
        status === 'completed' ? now : null,
        note ?? null,
        operationId
      ],
      expectChanges: 1
    }
  ];
  steps.push({ t: 'run', sql: 'UPDATE orders SET pricing_json = ? WHERE id = ?', params: [JSON.stringify(plan.pricing), orderId] });

  for (const item of plan.items) {
    const itemId = newId();
    steps.push({
      t: 'run',
      sql: `INSERT INTO order_items (id, order_id, product_id, variant_id, product_name_snapshot, variant_name_snapshot,
              sku_snapshot, product_type_snapshot, unit_price_minor, quantity, subtotal_minor, pricing_json, net_minor)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        itemId,
        orderId,
        item.productId,
        item.variantId,
        item.productName,
        item.variantName,
        item.sku,
        item.productType,
        item.unitPrice,
        item.quantity,
        item.subtotal,
        JSON.stringify(item.pricing),
        item.pricing!.net
      ]
    });
    for (const c of item.perUnitComponents) {
      steps.push({
        t: 'run',
        // 快照要能自己说明「这是哪个商品」。原来只存了 v.name，而绝大多数商品的
        // 规格名都是「默认规格」——于是订单页退出/纠错时的成分清单、以及按快照显示的
        // 那些地方，一列看下去全是「默认规格」，认不出东西。
        sql: `INSERT INTO order_inventory_components (id, order_item_id, component_variant_id, quantity_total, component_name_snapshot, sku_snapshot)
              SELECT ?, ?, ?, ?,
                     COALESCE((SELECT p.name || '（' || v.name || '）'
                               FROM product_variants v JOIN products p ON p.id = v.product_id
                               WHERE v.id = ?), ?),
                     (SELECT v.sku FROM product_variants v WHERE v.id = ?)`,
        params: [newId(), itemId, c.variantId, c.quantity * item.quantity, c.variantId, c.name || c.variantId, c.variantId]
      });
    }
  }
  return steps;
}

function reserveSteps(plan: OrderPlan, orderId: string, operationId: string): Step[] {
  const steps: Step[] = [];
  for (const [variantId, need] of plan.componentDemand) {
    steps.push({
      t: 'run',
      sql: 'UPDATE inventory SET reserved_stock = reserved_stock + ? WHERE event_id = ? AND variant_id = ? AND physical_stock - reserved_stock >= ?',
      params: [need, plan.eventId, variantId, need],
      expectChanges: 1
    });
    steps.push({
      t: 'run',
      sql: `INSERT INTO inventory_transactions (id, event_id, variant_id, delta_physical, delta_reserved, type, order_id, operation_id, reason, note, created_at)
            VALUES (?, ?, ?, 0, ?, 'reservation', ?, ?, NULL, NULL, ?)`,
      params: [newId(), plan.eventId, variantId, need, orderId, operationId, nowIso()]
    });
  }
  return steps;
}

/** 直接销售：扣实际库存 + 写 sale/gift 流水（不经过预留）。 */
function consumeSteps(plan: OrderPlan, orderId: string, operationId: string): Step[] {
  const steps: Step[] = [];
  for (const item of plan.items) {
    const isGift = item.productType === 'gift';
    for (const c of item.perUnitComponents) {
      const need = c.quantity * item.quantity;
      steps.push({
        t: 'run',
        sql: 'UPDATE inventory SET physical_stock = physical_stock - ? WHERE event_id = ? AND variant_id = ? AND physical_stock - reserved_stock >= ?',
        params: [need, plan.eventId, c.variantId, need],
        expectChanges: 1
      });
      steps.push({
        t: 'run',
        sql: `INSERT INTO inventory_transactions (id, event_id, variant_id, delta_physical, delta_reserved, type, order_id, operation_id, reason, note, created_at)
              VALUES (?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL, ?)`,
        params: [
          newId(),
          plan.eventId,
          c.variantId,
          -need,
          isGift ? 'gift' : 'sale',
          orderId,
          operationId,
          nowIso()
        ]
      });
    }
  }
  return steps;
}

function paymentStep(
  orderId: string,
  method: { id: string; name: string; type: PaymentMethodType },
  amount: number,
  currency: Currency,
  operationId: string,
  tendered?: number | null
): Step {
  return {
    t: 'run',
    sql: `INSERT INTO payments (id, order_id, amount_minor, currency, payment_method_id, method_name_snapshot,
            method_type_snapshot, confirmed_at, tendered_minor, change_minor, operation_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      newId(),
      orderId,
      amount,
      currency,
      method.id,
      method.name,
      method.type,
      nowIso(),
      tendered ?? null,
      tendered != null ? tendered - amount : null,
      operationId
    ]
  };
}

/* ------------------------------------------------------------ 对外服务 */

export interface CreatePendingInput {
  eventId: string;
  lines: CartLine[];
  plannedPaymentMethodId: string | null;
  operationId?: string;
  note?: string | null;
  expectedTotalMinor?: number;
  expectedPromotionVersion?: string;
}

/** 游客提交：创建 pending_payment 并预留库存。 */
export async function createPendingOrder(input: CreatePendingInput): Promise<{ orderId: string }> {
  const opId = input.operationId ?? newId();
  const { hash, existing } = await beginIdempotent('order.createPending', opId, input);
  if (existing) return existing as { orderId: string };

  const plan = await buildOrderPlan(input.eventId, input.lines, { source: 'kiosk' });
  checkExpectedQuote(plan, input);
  let planned = { id: null as string | null, name: null as string | null, type: null as PaymentMethodType | null, instruction: null as string | null, qr: null as string | null };
  if (plan.totalMinor > 0) {
    if (!input.plannedPaymentMethodId) throw new DomainError('请选择付款方式');
    const m = await ex().readOne<{ id: string; name: string; type: PaymentMethodType; instruction: string | null; qr_asset_id: string | null; enabled: number; event_enabled: number | null }>(
      `SELECT m.id, m.name, m.type, m.instruction, m.qr_asset_id, m.enabled, e.enabled AS event_enabled
       FROM payment_methods m
       LEFT JOIN event_payment_methods e ON e.payment_method_id = m.id AND e.event_id = ?
       WHERE m.id = ?`,
      [input.eventId, input.plannedPaymentMethodId]
    );
    if (!m) throw new DomainError('找不到这种付款方式，请重新选择');
    if (m.enabled !== 1 || m.event_enabled !== 1) throw new DomainError('本场未启用这种付款方式，请换一种');
    if (m.type === 'qr_payment' && !m.qr_asset_id) throw new DomainError('还没有收款码，请换一种付款方式');
    planned = { id: m.id, name: m.name, type: m.type, instruction: m.instruction, qr: m.qr_asset_id };
  }

  const orderId = newId();
  const steps: Step[] = [
    ...insertOrderSteps(plan, orderId, 'pending_payment', 'kiosk', opId, planned, input.note),
    ...reserveSteps(plan, orderId, opId),
    auditStep('order.createPending', 'order', orderId, { total: plan.totalMinor, source: 'kiosk' }, 'kiosk'),
    idempotencyStep(opId, 'order.createPending', hash, { orderId })
  ];
  await ex().tx(steps);
  return { orderId };
}

export interface StaffSaleInput {
  eventId: string;
  lines: CartLine[];
  paymentMethodId: string;
  tenderedMinor?: number | null;
  operationId?: string;
  note?: string | null;
  manual?: OrderAdjustment;
  adjustmentPin?: string;
  adjustmentReason?: string;
  expectedTotalMinor?: number;
  expectedPromotionVersion?: string;
}

/** 摊主直接收银：一步完成，扣实际库存并写收款。 */
export async function staffDirectSale(input: StaffSaleInput): Promise<{ orderId: string }> {
  const opId = input.operationId ?? newId();
  const { adjustmentPin, ...payload } = input;
  const { hash, existing } = await beginIdempotent('order.staffSale', opId, payload);
  if (existing) return existing as { orderId: string };

  const plan = await buildOrderPlan(input.eventId, input.lines, { source: 'staff', manual: input.manual });
  checkExpectedQuote(plan, input);
  if (input.manual || input.lines.some(l => l.manual)) {
    await authorizeAdjustment(adjustmentPin);
  }
  const method = await ex().readOne<{ id: string; name: string; type: PaymentMethodType; instruction: string | null; qr_asset_id: string | null; enabled: number; event_enabled: number | null }>(
    `SELECT m.id, m.name, m.type, m.instruction, m.qr_asset_id, m.enabled, e.enabled AS event_enabled
     FROM payment_methods m
     LEFT JOIN event_payment_methods e ON e.payment_method_id = m.id AND e.event_id = ?
     WHERE m.id = ?`,
    [input.eventId, input.paymentMethodId]
  );
  if (!method && plan.totalMinor > 0) throw new DomainError('找不到这种付款方式，请重新选择');
  if (plan.totalMinor > 0 && (method!.enabled !== 1 || method!.event_enabled !== 1)) {
    throw new DomainError('本场未启用这种付款方式，请换一种');
  }

  let cashTendered: number | null = null;
  if (plan.totalMinor > 0 && method!.type === 'cash') {
    const tendered = input.tenderedMinor ?? null;
    if (tendered === null || !Number.isSafeInteger(tendered)) throw new DomainError('请按顾客给的现金填写实收金额');
    if (tendered < plan.totalMinor) throw new DomainError('实收不足，请核对金额');
    cashTendered = tendered;
  }

  const orderId = newId();
  const planned = { id: method?.id ?? null, name: method?.name ?? null, type: method?.type ?? null, instruction: method?.instruction ?? null, qr: method?.qr_asset_id ?? null };
  const steps: Step[] = [
    ...insertOrderSteps(plan, orderId, 'completed', 'staff', opId, planned, input.note),
    ...consumeSteps(plan, orderId, opId)
  ];
  if (plan.totalMinor > 0) {
    steps.push(paymentStep(orderId, method!, plan.totalMinor, plan.currency, opId, cashTendered));
  }
  steps.push(auditStep('order.staffSale', 'order', orderId, { total: plan.totalMinor, method: method?.name, pricing: plan.pricing, reason: input.adjustmentReason }));
  steps.push(idempotencyStep(opId, 'order.staffSale', hash, { orderId }));
  await ex().tx(steps);
  return { orderId };
}

export interface ConfirmInput {
  orderId: string;
  paymentMethodId?: string | null;
  tenderedMinor?: number | null;
  operationId?: string;
  expectedPricingVersion?: number;
}

/**
 * 摊主确认收款：pending_payment → completed。
 * 只读订单快照扣库，不因现行配方或价格变化重算。
 */
export async function confirmPayment(input: ConfirmInput): Promise<void> {
  const opId = input.operationId ?? newId();
  const { hash, existing } = await beginIdempotent('order.confirm', opId, input);
  if (existing) return;

  const order = await ex().readOne<Order>('SELECT * FROM orders WHERE id = ?', [input.orderId]);
  if (!order) throw new DomainError('订单不存在');
  if (order.status !== 'pending_payment') throw new DomainError('只有待付款订单可以确认收款');
  if (order.pricing_editing || (order.customer_ack_version ?? 0) !== (order.pricing_version ?? 0)) throw new DomainError('金额有调整，请先和顾客重新确认');
  if ((input.expectedPricingVersion ?? 0) !== (order.pricing_version ?? 0)) throw new DomainError('订单金额已变化，请刷新并核对后再收款');
  let confirmedMethod: { id: string; name: string; type: PaymentMethodType } | null = null;
  let cashTendered: number | null = null;
  if (order.total_minor > 0) {
    const methodId = input.paymentMethodId ?? order.planned_payment_method_id;
    if (!methodId) throw new DomainError('请选择实际收款方式');
    const method = await ex().readOne<{ id: string; name: string; type: PaymentMethodType }>(
      'SELECT id, name, type FROM payment_methods WHERE id = ?',
      [methodId]
    );
    if (!method) throw new DomainError('收款方式不存在');
    if (method.type === 'cash') {
      const tendered = input.tenderedMinor ?? null;
      if (tendered === null || !Number.isSafeInteger(tendered)) throw new DomainError('请按顾客给的现金填写实收金额');
      if (tendered < order.total_minor) throw new DomainError('实收不足，请核对金额');
      cashTendered = tendered;
    }
    confirmedMethod = method;
  }

  const components = await ex().read<{ component_variant_id: string; is_gift: number; quantity_total: number }>(
    `SELECT c.component_variant_id,
            CASE WHEN oi.product_type_snapshot = 'gift' THEN 1 ELSE 0 END AS is_gift,
            SUM(c.quantity_total) AS quantity_total
     FROM order_inventory_components c JOIN order_items oi ON oi.id = c.order_item_id
     WHERE oi.order_id = ?
     GROUP BY c.component_variant_id, CASE WHEN oi.product_type_snapshot = 'gift' THEN 1 ELSE 0 END`,
    [order.id]
  );

  const steps: Step[] = [
    { t: 'assert', sql: 'SELECT COUNT(*) FROM orders WHERE id=? AND pricing_version=? AND customer_ack_version=pricing_version AND pricing_editing=0', params: [order.id, order.pricing_version ?? 0], equals: 1, message: '金额已变化或正在调整，请重新确认' },
    {
      t: 'assert',
      sql: "SELECT CASE WHEN (SELECT status FROM orders WHERE id = ?) = 'pending_payment' THEN 1 ELSE 0 END",
      params: [order.id],
      equals: 1,
      message: '订单状态已变化，请刷新后重试'
    }
  ];

  for (const c of components) {
    const qty = Number(c.quantity_total);
    steps.push({
      t: 'run',
      sql: 'UPDATE inventory SET physical_stock = physical_stock - ?, reserved_stock = reserved_stock - ? WHERE event_id = ? AND variant_id = ? AND physical_stock >= ? AND reserved_stock >= ?',
      params: [qty, qty, order.event_id, c.component_variant_id, qty, qty],
      expectChanges: 1
    });
    steps.push({
      t: 'run',
      sql: `INSERT INTO inventory_transactions (id, event_id, variant_id, delta_physical, delta_reserved, type, order_id, operation_id, reason, note, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      params: [newId(), order.event_id, c.component_variant_id, -qty, -qty, Number(c.is_gift) === 1 ? 'gift' : 'sale', order.id, opId, nowIso()]
    });
  }

  if (order.total_minor > 0 && confirmedMethod) {
    steps.push(
      paymentStep(
        order.id,
        confirmedMethod,
        order.total_minor,
        order.currency,
        opId,
        cashTendered
      )
    );
  }

  steps.push({
    t: 'run',
    sql: "UPDATE orders SET status = 'completed', completed_at = ? WHERE id = ? AND status = 'pending_payment'",
    params: [nowIso(), order.id],
    expectChanges: 1
  });
  steps.push(auditStep('order.confirm', 'order', order.id, { total: order.total_minor }));
  steps.push(idempotencyStep(opId, 'order.confirm', hash, { orderId: order.id }));
  await ex().tx(steps);
}

/** 取消未付款订单：只释放预留。 */
export async function voidOrder(orderId: string, reason: string | null, operationId?: string): Promise<void> {
  const opId = operationId ?? newId();
  const { hash, existing } = await beginIdempotent('order.void', opId, { orderId, reason });
  if (existing) return;

  const order = await ex().readOne<Order>('SELECT * FROM orders WHERE id = ?', [orderId]);
  if (!order) throw new DomainError('订单不存在');
  if (order.status !== 'pending_payment') throw new DomainError('只有待付款订单可以取消');

  const components = await ex().read<{ component_variant_id: string; quantity_total: number }>(
    `SELECT c.component_variant_id, SUM(c.quantity_total) AS quantity_total
     FROM order_inventory_components c JOIN order_items oi ON oi.id = c.order_item_id
     WHERE oi.order_id = ? GROUP BY c.component_variant_id`,
    [orderId]
  );

  const steps: Step[] = [
    {
      t: 'assert',
      sql: "SELECT CASE WHEN (SELECT status FROM orders WHERE id = ?) = 'pending_payment' THEN 1 ELSE 0 END",
      params: [orderId],
      equals: 1,
      message: '订单状态已变化，请刷新后重试'
    }
  ];
  for (const c of components) {
    const qty = Number(c.quantity_total);
    steps.push({
      t: 'run',
      sql: 'UPDATE inventory SET reserved_stock = reserved_stock - ? WHERE event_id = ? AND variant_id = ? AND reserved_stock >= ?',
      params: [qty, order.event_id, c.component_variant_id, qty],
      expectChanges: 1
    });
    steps.push({
      t: 'run',
      sql: `INSERT INTO inventory_transactions (id, event_id, variant_id, delta_physical, delta_reserved, type, order_id, operation_id, reason, note, created_at)
            VALUES (?, ?, ?, 0, ?, 'reservation_release', ?, ?, ?, NULL, ?)`,
      params: [newId(), order.event_id, c.component_variant_id, -qty, orderId, opId, reason, nowIso()]
    });
  }
  steps.push({
    t: 'run',
    sql: "UPDATE orders SET status = 'voided', voided_at = ? WHERE id = ? AND status = 'pending_payment'",
    params: [nowIso(), orderId],
    expectChanges: 1
  });
  steps.push(auditStep('order.void', 'order', orderId, { reason }));
  steps.push(idempotencyStep(opId, 'order.void', hash, { orderId }));
  await ex().tx(steps);
}

export interface RefundInput {
  orderId: string;
  /** 实际退款渠道，可与原收款渠道不同。 */
  paymentMethodId: string;
  reason: string;
  /** 各成分实际返库数量，key 为 component_variant_id。 */
  returns: Record<string, number>;
  operationId?: string;
}

/**
 * 记录已完成的整单退款。金额恒等于原订单金额；返库数量可为 0 到原售出量。
 */
export async function recordRefund(input: RefundInput): Promise<void> {
  const opId = input.operationId ?? newId();
  const { hash, existing } = await beginIdempotent('order.refund', opId, input);
  if (existing) return;

  const order = await ex().readOne<Order>('SELECT * FROM orders WHERE id = ?', [input.orderId]);
  if (!order) throw new DomainError('订单不存在');
  if (order.status !== 'completed') throw new DomainError('只有已完成的订单可以记录退款');
  if (!input.reason.trim()) throw new DomainError('请填写退款原因');
  const method = await ex().readOne<{ id: string; name: string; type: PaymentMethodType }>(
    'SELECT id, name, type FROM payment_methods WHERE id = ?',
    [input.paymentMethodId]
  );
  if (!method) throw new DomainError('请重新选择退款方式');

  const payment = await ex().readOne<{ id: string }>('SELECT id FROM payments WHERE order_id = ?', [order.id]);
  const components = await ex().read<{ component_variant_id: string; quantity_total: number }>(
    `SELECT c.component_variant_id, SUM(c.quantity_total) AS quantity_total
     FROM order_inventory_components c JOIN order_items oi ON oi.id = c.order_item_id
     WHERE oi.order_id = ? GROUP BY c.component_variant_id`,
    [order.id]
  );
  for (const c of components) {
    const back = input.returns[c.component_variant_id] ?? 0;
    if (!Number.isInteger(back) || back < 0) throw new DomainError('放回库存的件数请填 0 或正整数');
    if (back > Number(c.quantity_total)) throw new DomainError('放回库存的件数不能超过原来卖出的件数');
  }

  const refundId = newId();
  const steps: Step[] = [
    {
      t: 'assert',
      sql: "SELECT CASE WHEN (SELECT status FROM orders WHERE id = ?) = 'completed' THEN 1 ELSE 0 END",
      params: [order.id],
      equals: 1,
      message: '订单状态已变化，请刷新后重试'
    },
    {
      t: 'run',
      sql: `INSERT INTO refunds (id, order_id, payment_id, amount_minor, currency, payment_method_id,
              method_name_snapshot, method_type_snapshot, confirmed_at, reason, operation_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        refundId,
        order.id,
        payment?.id ?? null,
        order.total_minor,
        order.currency,
        method.id,
        method.name,
        method.type,
        nowIso(),
        input.reason,
        opId
      ],
      expectChanges: 1
    }
  ];
  for (const c of components) {
    const back = input.returns[c.component_variant_id] ?? 0;
    steps.push({
      t: 'run',
      sql: 'INSERT INTO refund_returns (id, refund_id, component_variant_id, quantity_returned) VALUES (?, ?, ?, ?)',
      params: [newId(), refundId, c.component_variant_id, back]
    });
    if (back > 0) {
      steps.push({
        t: 'run',
        sql: 'UPDATE inventory SET physical_stock = physical_stock + ? WHERE event_id = ? AND variant_id = ?',
        params: [back, order.event_id, c.component_variant_id],
        expectChanges: 1
      });
      steps.push({
        t: 'run',
        sql: `INSERT INTO inventory_transactions (id, event_id, variant_id, delta_physical, delta_reserved, type, order_id, operation_id, reason, note, created_at)
              VALUES (?, ?, ?, ?, 0, 'refund_return', ?, ?, ?, NULL, ?)`,
        params: [newId(), order.event_id, c.component_variant_id, back, order.id, opId, input.reason, nowIso()]
      });
    }
  }
  steps.push({
    t: 'run',
    sql: "UPDATE orders SET status = 'refunded', refunded_at = ? WHERE id = ? AND status = 'completed'",
    params: [nowIso(), order.id],
    expectChanges: 1
  });
  steps.push(auditStep('order.refund', 'order', order.id, { amount: order.total_minor, method: method.name, reason: input.reason }));
  steps.push(idempotencyStep(opId, 'order.refund', hash, { refundId }));
  await ex().tx(steps);
}

export interface CorrectionInput {
  orderId: string;
  reason: string;
  returns: Record<string, number>;
  operationId?: string;
}

/**
 * 撤销误记（记账纠错）。与真实退款分开：不生成退款记录，原收款作为错误记录保留。
 */
export async function correctOrder(input: CorrectionInput): Promise<void> {
  const opId = input.operationId ?? newId();
  const { hash, existing } = await beginIdempotent('order.correct', opId, input);
  if (existing) return;

  const order = await ex().readOne<Order>('SELECT * FROM orders WHERE id = ?', [input.orderId]);
  if (!order) throw new DomainError('订单不存在');
  if (order.status !== 'completed') throw new DomainError('只有已完成的订单可以撤销误记');
  if (!input.reason.trim()) throw new DomainError('请填写撤销原因');

  const payment = await ex().readOne<{ id: string }>('SELECT id FROM payments WHERE order_id = ?', [order.id]);
  const components = await ex().read<{ component_variant_id: string; quantity_total: number }>(
    `SELECT c.component_variant_id, SUM(c.quantity_total) AS quantity_total
     FROM order_inventory_components c JOIN order_items oi ON oi.id = c.order_item_id
     WHERE oi.order_id = ? GROUP BY c.component_variant_id`,
    [order.id]
  );
  for (const c of components) {
    const back = input.returns[c.component_variant_id] ?? 0;
    if (!Number.isInteger(back) || back < 0) throw new DomainError('放回库存的件数请填 0 或正整数');
    if (back > Number(c.quantity_total)) throw new DomainError('放回库存的件数不能超过原来卖出的件数');
  }

  const correctionId = newId();
  const steps: Step[] = [
    {
      t: 'assert',
      sql: "SELECT CASE WHEN (SELECT status FROM orders WHERE id = ?) = 'completed' THEN 1 ELSE 0 END",
      params: [order.id],
      equals: 1,
      message: '订单状态已变化，请刷新后重试'
    },
    {
      t: 'run',
      sql: 'INSERT INTO order_corrections (id, order_id, payment_id, reason, created_at, operation_id) VALUES (?, ?, ?, ?, ?, ?)',
      params: [correctionId, order.id, payment?.id ?? null, input.reason, nowIso(), opId],
      expectChanges: 1
    }
  ];
  for (const c of components) {
    const back = input.returns[c.component_variant_id] ?? 0;
    steps.push({
      t: 'run',
      sql: 'INSERT INTO correction_returns (id, correction_id, component_variant_id, quantity_returned) VALUES (?, ?, ?, ?)',
      params: [newId(), correctionId, c.component_variant_id, back]
    });
    if (back > 0) {
      steps.push({
        t: 'run',
        sql: 'UPDATE inventory SET physical_stock = physical_stock + ? WHERE event_id = ? AND variant_id = ?',
        params: [back, order.event_id, c.component_variant_id],
        expectChanges: 1
      });
      steps.push({
        t: 'run',
        sql: `INSERT INTO inventory_transactions (id, event_id, variant_id, delta_physical, delta_reserved, type, order_id, operation_id, reason, note, created_at)
              VALUES (?, ?, ?, ?, 0, 'correction_return', ?, ?, ?, NULL, ?)`,
        params: [newId(), order.event_id, c.component_variant_id, back, order.id, opId, input.reason, nowIso()]
      });
    }
  }
  steps.push({
    t: 'run',
    sql: "UPDATE orders SET status = 'corrected', corrected_at = ? WHERE id = ? AND status = 'completed'",
    params: [nowIso(), order.id],
    expectChanges: 1
  });
  steps.push(auditStep('order.correct', 'order', order.id, { reason: input.reason, amount: order.total_minor }));
  steps.push(idempotencyStep(opId, 'order.correct', hash, { correctionId }));
  await ex().tx(steps);
}

/* ---------------------------------------------------------------- 查询 */

export interface OrderFilter {
  eventId?: string;
  status?: string;
  source?: OrderSource;
  keyword?: string;
  /** 起始时间（含），UTC ISO 字符串。 */
  from?: string;
  /** 结束时间（不含），UTC ISO 字符串。 */
  to?: string;
  /** 实际支付方式；没有收款记录时回退到计划的支付方式（待付款单）。 */
  paymentMethodId?: string;
  /** 设为 null 时读取完整的待付款队列。 */
  limit?: number | null;
}

export async function countPendingOrders(eventId: string): Promise<number> {
  const row = await ex().readOne<{ c: number }>(
    "SELECT COUNT(*) AS c FROM orders WHERE event_id = ? AND status = 'pending_payment'",
    [eventId]
  );
  return Number(row?.c ?? 0);
}

function orderQuery(filter: OrderFilter) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.eventId) {
    where.push('o.event_id = ?');
    params.push(filter.eventId);
  }
  if (filter.status) {
    where.push('o.status = ?');
    params.push(filter.status);
  }
  if (filter.source) {
    where.push('o.source = ?');
    params.push(filter.source);
  }
  if (filter.from) {
    where.push('o.created_at >= ?');
    params.push(filter.from);
  }
  if (filter.to) {
    where.push('o.created_at < ?');
    params.push(filter.to);
  }
  if (filter.paymentMethodId) {
    where.push(`(EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.payment_method_id = ?)
                 OR (o.planned_payment_method_id = ? AND NOT EXISTS (SELECT 1 FROM payments p2 WHERE p2.order_id = o.id)))`);
    params.push(filter.paymentMethodId, filter.paymentMethodId);
  }
  const keyword = filter.keyword?.trim();
  if (keyword) {
    const pickup = keyword.normalize('NFKC').match(/^#\s*(\d+)$/);
    if (pickup) {
      where.push('o.human_readable_number = ?');
      params.push(Number(pickup[1]));
    } else {
      where.push(`(CAST(o.human_readable_number AS TEXT) LIKE ? ESCAPE '!'
        OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND
          (oi.product_name_snapshot LIKE ? ESCAPE '!' OR oi.variant_name_snapshot LIKE ? ESCAPE '!' OR oi.sku_snapshot LIKE ? ESCAPE '!')))`);
      const like = `%${keyword.replace(/[!%_]/g, '!$&')}%`;
      params.push(like, like, like, like);
    }
  }
  params.push(filter.limit === null ? -1 : filter.limit ?? 200);
  return {
    sql: `FROM orders o ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY o.created_at DESC, o.human_readable_number DESC LIMIT ?`,
    params
  };
}

export async function listOrders(filter: OrderFilter = {}): Promise<Order[]> {
  const { sql, params } = orderQuery(filter);
  return ex().read<Order>(`SELECT o.* ${sql}`, params);
}

export interface OrderSummary extends Order {
  item_summary: string;
  item_skus: string;
  payment_method_name: string;
}

/** Batch list presentation fields without recalculating historical prices. */
export async function listOrderSummaries(filter: OrderFilter = {}): Promise<OrderSummary[]> {
  const { sql, params } = orderQuery(filter);
  return ex().read<OrderSummary>(
    `SELECT o.*,
      COALESCE((SELECT GROUP_CONCAT(oi.product_name_snapshot || CASE WHEN oi.variant_name_snapshot <> '默认规格' THEN ' · ' || oi.variant_name_snapshot ELSE '' END || ' ×' || oi.quantity, '、') FROM order_items oi WHERE oi.order_id = o.id), '') AS item_summary,
      COALESCE((SELECT GROUP_CONCAT(oi.sku_snapshot, char(10)) FROM order_items oi WHERE oi.order_id = o.id), '') AS item_skus,
      COALESCE((SELECT p.method_name_snapshot FROM payments p WHERE p.order_id = o.id LIMIT 1),
               o.planned_method_name_snapshot, CASE WHEN o.total_minor = 0 THEN '零元发放' ELSE '未指定' END) AS payment_method_name
     ${sql}`, params
  );
}

export interface OrderDetail {
  order: Order;
  items: (OrderItem & {
    cover_asset_id?: string | null;
    components: {
      component_variant_id: string; quantity_total: number; component_name_snapshot: string;
      sku_snapshot?: string | null; cover_asset_id?: string | null;
    }[];
  })[];
  payment: Payment | null;
  refund: Refund | null;
  correction: { id: string; reason: string; created_at: string; returns: { component_variant_id: string; quantity_returned: number }[] } | null;
  transactions: { id: string; type: string; variant_id: string; delta_physical: number; delta_reserved: number; created_at: string }[];
}

export async function getOrderDetail(orderId: string): Promise<OrderDetail | null> {
  const order = await ex().readOne<Order>('SELECT * FROM orders WHERE id = ?', [orderId]);
  if (!order) return null;
  // 封面只辅助认货。名称、规格和件数都取下单时的快照，改过名或已删除的商品不再配图。
  const items = await ex().read<OrderItem & { cover_asset_id: string | null }>(
    `SELECT i.*, CASE WHEN p.name = i.product_name_snapshot AND v.name = i.variant_name_snapshot
                      THEN p.cover_asset_id END AS cover_asset_id
     FROM order_items i LEFT JOIN product_variants v ON v.id = i.variant_id
     LEFT JOIN products p ON p.id = v.product_id AND p.id = i.product_id
     WHERE i.order_id = ? ORDER BY i.rowid`, [orderId]
  );
  const comps = await ex().read<OrderDetail['items'][number]['components'][number] & { order_item_id: string }>(
    `SELECT c.*, CASE WHEN (p.name || '（' || v.name || '）') = c.component_name_snapshot
                      THEN p.cover_asset_id END AS cover_asset_id
     FROM order_inventory_components c LEFT JOIN product_variants v ON v.id = c.component_variant_id
     LEFT JOIN products p ON p.id = v.product_id
     WHERE c.order_item_id IN (SELECT id FROM order_items WHERE order_id = ?) ORDER BY c.rowid`,
    [orderId]
  );
  const byItem = new Map<string, typeof comps>();
  for (const c of comps) {
    const arr = byItem.get(c.order_item_id) ?? [];
    arr.push(c);
    byItem.set(c.order_item_id, arr);
  }
  const payment = await ex().readOne<Payment>('SELECT * FROM payments WHERE order_id = ?', [orderId]);
  const refund = await ex().readOne<Refund>('SELECT * FROM refunds WHERE order_id = ?', [orderId]);
  const correctionRow = await ex().readOne<{ id: string; reason: string; created_at: string; payment_id: string | null }>(
    'SELECT id, reason, created_at, payment_id FROM order_corrections WHERE order_id = ?',
    [orderId]
  );
  let correction: OrderDetail['correction'] = null;
  if (correctionRow) {
    const returns = await ex().read<{ component_variant_id: string; quantity_returned: number }>(
      'SELECT component_variant_id, quantity_returned FROM correction_returns WHERE correction_id = ?',
      [correctionRow.id]
    );
    correction = { id: correctionRow.id, reason: correctionRow.reason, created_at: correctionRow.created_at, returns };
  }
  const transactions = await ex().read<OrderDetail['transactions'][number]>(
    'SELECT id, type, variant_id, delta_physical, delta_reserved, created_at FROM inventory_transactions WHERE order_id = ? ORDER BY created_at',
    [orderId]
  );
  return {
    order,
    items: items.map((i) => ({ ...i, components: byItem.get(i.id) ?? [] })),
    payment: payment ?? null,
    refund: refund ?? null,
    correction,
    transactions
  };
}

/* ------------------------------------------------------------ 游客菜单 */

/** 库存独立于参展名单，未单独上架的成分也会被套装消耗。 */
async function getBundleStock(eventId: string, ids: string[]) {
  const map = new Map<string, StockComponent[]>();
  if (!ids.length) return map;
  const rows = await ex().read<StockComponent & { bundleId: string }>(
    `SELECT b.bundle_variant_id AS bundleId, b.component_variant_id AS variantId, b.quantity,
            COALESCE(i.physical_stock - i.reserved_stock, 0) AS available, c.purchase_limit AS "limit"
     FROM bundle_components b
     LEFT JOIN inventory i ON i.variant_id = b.component_variant_id AND i.event_id = ?
     LEFT JOIN event_variant_configs c ON c.variant_id = b.component_variant_id AND c.event_id = ?
     WHERE b.bundle_variant_id IN (${ids.map(() => '?').join(',')})`,
    [eventId, eventId, ...ids]
  );
  for (const { bundleId, ...part } of rows) {
    const parts = map.get(bundleId) ?? [];
    parts.push(part);
    map.set(bundleId, parts);
  }
  return map;
}

function bundleCount(parts: StockComponent[] = []) {
  return parts.length ? Math.min(...parts.map(part => Math.floor(part.available / part.quantity))) : 0;
}

export async function getBundleAvailability(eventId: string, ids: string[]): Promise<Map<string, number>> {
  const parts = await getBundleStock(eventId, ids);
  return new Map(ids.map(id => [id, bundleCount(parts.get(id))]));
}

export async function getKioskMenu(eventId: string): Promise<MenuItem[]> {
  return (await getKioskCatalog(eventId))?.items ?? [];
}

export async function getKioskCatalog(eventId: string) {
  const event = await getEvent(eventId);
  if (!event) return null;
  const rows = await ex().read<{
    variant_id: string;
    product_id: string;
    product_name: string;
    short_name: string | null;
    variant_name: string;
    sku: string | null;
    description: string | null;
    category_id: string | null;
    category_name: string | null;
    product_type: ProductType;
    event_price_minor: number | null;
    cover_asset_id: string | null;
    show_exact_stock: number;
    low_stock_threshold: number;
    purchase_limit: number | null;
    sort_order: number;
    physical_stock: number | null;
    reserved_stock: number | null;
  }>(
    `SELECT v.id AS variant_id, p.id AS product_id, p.name AS product_name, p.short_name,
            v.name AS variant_name, v.sku, p.description, p.category_id, cat.name AS category_name,
            p.type AS product_type, c.event_price_minor, p.cover_asset_id,
            c.show_exact_stock, c.low_stock_threshold, c.purchase_limit, c.sort_order,
            i.physical_stock, i.reserved_stock
     FROM event_variant_configs c
     JOIN product_variants v ON v.id = c.variant_id
     JOIN products p ON p.id = v.product_id
     LEFT JOIN categories cat ON cat.id = p.category_id
     LEFT JOIN inventory i ON i.event_id = c.event_id AND i.variant_id = c.variant_id
     WHERE c.event_id = ? AND c.enabled = 1 AND c.kiosk_visible = 1
       AND (p.type = 'gift' OR c.event_price_minor IS NOT NULL)
       AND p.archived = 0 AND v.archived = 0
       AND COALESCE(cat.hidden, 0) = 0
     ORDER BY c.sort_order, p.name, v.name`,
    [eventId]
  );

  const bundleIds = rows.filter((r) => r.product_type === 'bundle').map((r) => r.variant_id);
  const components = await getBundleStock(eventId, bundleIds);
  const rules = await getPromotions(eventId);

  const items: MenuItem[] = rows.map((r) => {
    let available: number | null = null;
    if (r.product_type === 'bundle') {
      available = bundleCount(components.get(r.variant_id));
    } else if (r.product_type === 'normal' || r.product_type === 'gift') {
      available = r.physical_stock === null ? 0 : r.physical_stock - (r.reserved_stock ?? 0);
    }
    return {
      variant_id: r.variant_id,
      product_id: r.product_id,
      product_name: r.product_name,
      short_name: r.short_name,
      variant_name: r.variant_name,
      sku: r.sku,
      description: r.description,
      category_id: r.category_id,
      category_name: r.category_name,
      product_type: r.product_type,
      price_minor: automaticUnit(r.product_type === 'gift' ? 0 : Number(r.event_price_minor ?? 0), rules.prices[r.variant_id]),
      promotion_rate: rules.prices[r.variant_id]?.kind === 'rate' ? rules.prices[r.variant_id].value : undefined,
      list_price_minor: r.product_type === 'gift' ? 0 : Number(r.event_price_minor ?? 0),
      currency: event.currency,
      cover_asset_id: r.cover_asset_id,
      available_stock: available,
      components: components.get(r.variant_id),
      display_stock: r.product_type !== 'non_stock',
      show_exact_stock: r.show_exact_stock,
      low_stock_threshold: r.low_stock_threshold,
      purchase_limit: r.purchase_limit,
      sort_order: r.sort_order
    };
  });
  return { event, items, rules };
}

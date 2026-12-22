import { useState } from 'react';
import { counterAmount, formatMoney } from '../domain/money';
import type { Currency, Order, OrderItem } from '../domain/types';
import type { OrderDetail } from '../services/orders';
import { useApp } from '../store';
import { AssetImage } from './components';
import { Icon } from './Icon';
import type { CartQuote } from './Pricing';

type Items = OrderDetail['items'];
type OrderProps = { order: Order; items: Items };

function itemName(item: OrderItem) {
  const variant = item.variant_name_snapshot;
  return variant && variant !== '默认规格' ? item.product_name_snapshot + '（' + variant + '）' : item.product_name_snapshot;
}

export function orderUnits(items: Items) {
  let sets = 0;
  let singles = 0;
  for (const item of items) {
    if (item.product_type_snapshot === 'bundle') sets += item.quantity;
    else singles += item.quantity;
  }
  return [sets && sets + ' 套', singles && singles + ' 件'].filter(Boolean).join(' + ');
}

type PackRow = {
  id: string; name: string; qty: number; fromSet: number;
  cover?: string | null; sku?: string | null;
};

/** 只用下单时保存的明细。套装内是整行合计，不能再乘套数。 */
export function packingPlan(items: Items) {
  const parts = new Map<string, PackRow>();
  const hasSets = items.some(it => it.product_type_snapshot === 'bundle');
  function add(row: PackRow) {
    const prev = parts.get(row.id);
    if (prev) {
      prev.qty += row.qty;
      prev.fromSet += row.fromSet;
      prev.cover ??= row.cover;
    } else parts.set(row.id, row);
  }
  for (const it of items) {
    if (it.product_type_snapshot !== 'bundle') {
      // 不计库存的商品没有扣货记录，也要列给摊主核对。
      add({ id: it.variant_id, name: itemName(it), qty: it.quantity, fromSet: 0,
        cover: it.cover_asset_id, sku: it.sku_snapshot });
      continue;
    }
    if (!it.components.length) return null;
    for (const part of it.components) {
      const name = part.component_name_snapshot.replace(/（默认规格）$/, '').trim();
      // 早期订单可能只存了规格或内部编号，不凭现在的商品设置猜原单内容。
      if (!name || name === '默认规格' || name === part.component_variant_id) return null;
      add({ id: part.component_variant_id, name, qty: part.quantity_total, fromSet: part.quantity_total,
        cover: part.cover_asset_id, sku: part.sku_snapshot });
    }
  }
  if (!parts.size) return null;
  const rows = Array.from(parts.values());
  return { rows, hasSets, count: rows.reduce((sum, row) => sum + row.qty, 0) };
}

function partDescription(row: PackRow) {
  if (!row.fromSet) return row.sku;
  if (row.fromSet === row.qty) return ['套装内', row.sku].filter(Boolean).join(' · ');
  return '套装里 ' + row.fromSet + ' 件，另买 ' + (row.qty - row.fromSet) + ' 件';
}

export function Amount({ minor, currency }: { minor: number; currency: Currency }) {
  const value = counterAmount(minor, currency);
  return <strong className={'counter-amount' + (value.length > 9 ? ' long' : '')}>
    <span>¥</span>{value.slice(1)}
  </strong>;
}

function Breakdown({ order, items, detailed = false }: OrderProps & { detailed?: boolean }) {
  const money = (n: number) => detailed ? formatMoney(n, order.currency) : counterAmount(n, order.currency);
  const quote: CartQuote | null = order.pricing_json ? JSON.parse(order.pricing_json) : null;
  const tier = quote?.rules?.tiers.filter(t => quote.eligibleBase >= t.threshold)
    .sort((a, b) => b.threshold - a.threshold)[0];
  const subtotal = items.reduce((n, it) => n + it.subtotal_minor, 0);
  const reduction = subtotal - order.total_minor;
  const threshold = quote?.thresholdDiscount ?? 0;
  const unitDiscount = (quote?.listTotal ?? subtotal) - subtotal;
  return <>
    <div className="ticket-lines">
      {items.map(item => {
        const setCount = item.components.reduce((n, c) => n + c.quantity_total, 0);
        return (
          <div key={item.id} className="ticket-line">
            <AssetImage assetId={item.cover_asset_id} alt="" className="ticket-thumb" />
            <div className="ticket-caption">
              <strong>{itemName(item)}</strong>
              <span>{money(item.unit_price_minor)} × {item.quantity}
                {item.product_type_snapshot === 'bundle' && setCount > 0 && ' · 每套 ' + (setCount / item.quantity) + ' 件'}
              </span>
              {detailed && item.net_minor != null && item.net_minor !== item.subtotal_minor &&
                <span>分摊优惠后 {money(item.net_minor)}</span>}
            </div>
            <b>{money(item.subtotal_minor)}</b>
          </div>
        );
      })}
    </div>
    <div className="ticket-totals">
      {unitDiscount > 0 && <span className="small">以上单价已含商品优惠，共省 {money(unitDiscount)}</span>}
      {reduction > 0 && <div><span>商品小计</span><strong>{money(subtotal)}</strong></div>}
      {threshold > 0 && <div className="saved"><span>{tier ? '满 ' + money(tier.threshold) + ' 减 ' + money(threshold) : '满减'}</span><strong>−{money(threshold)}</strong></div>}
      {reduction > threshold && <div className="saved"><span>整单优惠</span><strong>−{money(reduction - threshold)}</strong></div>}
      <div className="grand-total"><strong>合计</strong><b>{money(order.total_minor)}</b></div>
    </div>
  </>;
}

export function OrderPanel({ order, items, staff = false }: OrderProps & { staff?: boolean }) {
  const plan = staff ? packingPlan(items) : null;
  const [details, setDetails] = useState(false);
  const packed = useApp(s => s.packed[order.id]);
  const toggle = useApp(s => s.togglePacked);
  const count = plan?.rows.reduce((sum, row) => sum + (packed?.includes(row.id) ? row.qty : 0), 0) ?? 0;
  return (
    <div className="order-sheet">
      <section className="ticket-panel" aria-label={plan && !details ? '配货清单' : '商品明细'}>
        <div className="ticket-panel-head">
          {plan ? <div className="handoff-tabs" role="group" aria-label="查看本单">
            <button type="button" aria-pressed={!details} onClick={() => setDetails(false)}>配货清单</button>
            <button type="button" aria-pressed={details} onClick={() => setDetails(true)}>订单明细</button>
          </div> : <h2>商品明细</h2>}
          <span>{plan && !details ? '共 ' + plan.count + ' 件' : orderUnits(items)}</span>
        </div>
        {plan && !details ? <>
          <div className="ticket-lines">
            {plan.rows.map(row => {
              const done = !!packed?.includes(row.id);
              return <button type="button" className="ticket-line pick-row" key={row.id} aria-pressed={done}
                onClick={() => toggle(order.id, row.id)}>
                <AssetImage assetId={row.cover} alt="" className="ticket-thumb" />
                <span className="ticket-caption"><strong>{row.name}</strong>
                  {partDescription(row) && <span>{partDescription(row)}</span>}
                </span>
                <b>× {row.qty}</b><span className="pick-check">{done && <Icon name="tick" />}</span>
              </button>;
            })}
          </div>
          <div className="packed-progress">
            <strong aria-live="polite">已拿 {count} / {plan.count} 件</strong>
            <span>{count === plan.count ? '已拿齐' : '拿到后可以勾选'}</span>
          </div>
        </> : <Breakdown order={order} items={items} />}
      </section>
      {plan?.hasSets && !details && <p className="pack-note"><Icon name="box" size={17} />已算上套装里的商品，同款同规格合在一起。</p>}
      {staff && !plan && <p className="pack-note">这笔订单的套装明细不全，请按原单核对。</p>}
    </div>
  );
}

/** 历史订单保留分摊后的金额，方便对账和退款。 */
export default function OrderItems({ order, items }: OrderProps) {
  const plan = packingPlan(items);
  return (
    <div className="order-items">
      <Breakdown order={order} items={items} detailed />
      {plan && (plan.hasSets || plan.rows.length < items.length) && (
        <details className="packing-list">
          <summary>配货清单 · 共 {plan.count} 件</summary>
          <ul>{plan.rows.map(row => <li key={row.id}><span>{row.name}</span><strong>× {row.qty}</strong></li>)}</ul>
        </details>
      )}
    </div>
  );
}

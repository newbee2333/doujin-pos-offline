import { formatMoney } from '../domain/money';
import type { Order, OrderItem } from '../domain/types';
import type { OrderDetail } from '../services/orders';
import { PriceSummary } from './Pricing';

type Items = OrderDetail['items'];

function itemName(item: OrderItem) {
  const variant = item.variant_name_snapshot;
  return variant && variant !== '默认规格' ? `${item.product_name_snapshot}（${variant}）` : item.product_name_snapshot;
}

export function orderUnits(items: Items) {
  let sets = 0;
  let singles = 0;
  for (const item of items) {
    if (item.product_type_snapshot === 'bundle') sets += item.quantity;
    else singles += item.quantity;
  }
  return [sets && `${sets} 套`, singles && `${singles} 件`].filter(Boolean).join(' + ');
}

/** 只用下单时保存的明细。套装内是整行合计，不能再乘套数。 */
export function PackingList({ items, receipt = false }: { items: Items; receipt?: boolean }) {
  const hasSets = items.some(it => it.product_type_snapshot === 'bundle');
  const parts = new Map<string, { name: string; qty: number }>();
  function add(id: string, name: string, qty: number) {
    parts.set(id, { name, qty: (parts.get(id)?.qty ?? 0) + qty });
  }
  for (const it of items) {
    if (it.product_type_snapshot !== 'bundle') {
      // 不计库存的商品没有扣货记录，也要列给摊主核对。
      add(it.variant_id, itemName(it), it.quantity);
      continue;
    }
    if (!it.components.length) return null;
    for (const part of it.components) {
      const name = part.component_name_snapshot.replace(/（默认规格）$/, '').trim();
      // 早期订单可能只存了规格或内部编号，不凭现在的商品设置猜原单内容。
      if (!name || name === '默认规格' || name === part.component_variant_id) return null;
      add(part.component_variant_id, name, part.quantity_total);
    }
  }
  if (!parts.size || (!receipt && !hasSets && parts.size === items.length)) return null;
  const rows = Array.from(parts);
  const count = rows.reduce((sum, [, part]) => sum + part.qty, 0);
  return (
    <details className="packing-list">
      <summary>配货清单 · 共 {count} 件</summary>
      {hasSets && <p className="small muted">已算上套装里的商品，同款同规格合在一起。</p>}
      <ul>
        {rows.map(([id, part]) => (
          <li key={id}><span>{part.name}</span><strong>× {part.qty}</strong></li>
        ))}
      </ul>
    </details>
  );
}

export default function OrderItems({ order, items }: { order: Order; items: Items }) {
  const { currency } = order;
  return (
    <div className="order-items">
      {items.map(item => {
        const net = item.net_minor ?? item.subtotal_minor;
        const reduction = item.subtotal_minor - net;
        return (
          <div key={item.id} className="pos-line">
            <div className="pos-line-main">
              <div className="pos-line-name">{itemName(item)}</div>
              <div className="pos-line-sub">
                <span>{formatMoney(item.unit_price_minor, currency)} × {item.quantity}</span>
                {reduction > 0 && <span>另减 {formatMoney(reduction, currency)}</span>}
              </div>
            </div>
            <div className="pos-line-amt">{formatMoney(net, currency)}</div>
          </div>
        );
      })}
      <PriceSummary quote={order.pricing_json ? JSON.parse(order.pricing_json) : null} currency={currency} />
      {(order.status === 'pending_payment' || order.status === 'completed') && <PackingList items={items} />}
    </div>
  );
}

import type { MenuItem, StockComponent } from './types';

export interface CartLimit {
  max: number | null;
  kind: 'purchase' | 'stock' | null;
  reason: string;
}

function partsOf(item: MenuItem): StockComponent[] {
  if (item.product_type === 'bundle') return item.components ?? [];
  if (item.product_type === 'non_stock') return [];
  return [{
    variantId: item.variant_id,
    quantity: 1,
    available: item.available_stock ?? 0,
    limit: item.purchase_limit
  }];
}

/**
 * 计算每行可选的总件数。单品与套装共用库存、限购，当前行本身已选的数量要加回。
 * 重新读取菜单时，库存缩减优先保留先选的商品。
 */
export function cartAvailability(menu: MenuItem[], cart: { variantId: string; quantity: number }[]) {
  const items = new Map(menu.map(item => [item.variant_id, item]));
  const used = new Map<string, number>();
  const quantities = new Map<string, number>();

  function limitFor(item: MenuItem, own: number): CartLimit {
    let max = item.purchase_limit ?? Infinity;
    let kind: CartLimit['kind'] = Number.isFinite(max) ? 'purchase' : null;
    const unit = item.product_type === 'bundle' ? '套' : '件';
    let reason = kind ? `每单限购 ${max} ${unit}` : '';
    const parts = partsOf(item);
    if (item.product_type === 'bundle' && !parts.length) return { max: 0, kind: 'stock', reason: '套装暂时缺货' };
    for (const part of parts) {
      const other = (used.get(part.variantId) ?? 0) - own * part.quantity;
      const limited = part.limit !== null && part.limit <= part.available;
      const available = Math.min(part.available, part.limit ?? Infinity) - other;
      const count = Math.max(0, Math.floor(available / part.quantity));
      if (count >= max) continue;
      max = count;
      kind = limited ? 'purchase' : 'stock';
      if (other > 0) {
        const shared = limited ? '单品和套装合并限购' : '单品和套装共用库存';
        reason = count ? `${shared}，这款最多可选 ${count} ${unit}` : `${shared}，请先减少购物车里同款商品的数量`;
      } else if (limited && item.product_type === 'bundle') {
        reason = count ? `套装内有商品限购，每单最多选 ${count} 套` : '一套里的商品件数超过了限购数量，请联系摊主';
      } else {
        reason = count ? `这款最多可选 ${count} ${unit}` : '这款已售罄';
      }
    }
    return { max: Number.isFinite(max) ? max : null, kind, reason };
  }

  for (const row of cart) {
    const item = items.get(row.variantId);
    if (!item) continue;
    const quantity = Math.min(row.quantity, limitFor(item, 0).max ?? Infinity);
    if (quantity <= 0) continue;
    quantities.set(row.variantId, quantity);
    for (const part of partsOf(item)) {
      used.set(part.variantId, (used.get(part.variantId) ?? 0) + quantity * part.quantity);
    }
  }
  const limits = new Map(menu.map(item => [
    item.variant_id, limitFor(item, quantities.get(item.variant_id) ?? 0)
  ]));
  return { items, quantities, limits };
}

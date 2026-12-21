import { useCallback, useEffect, useMemo, useState } from 'react';
import { cartAvailability } from '../domain/cart';
import { getKioskCatalog } from '../services/orders';
import { priceCart } from '../services/promotions';
import { errorMessage, type CartItem } from '../store';
import { useAsync } from './components';

/** 游客和预览使用相同的数量限制与计价逻辑，购物车分别由各自的页面保存。 */
export function useKioskCart(eventId: string | null, saved: CartItem[], setCart: (cart: CartItem[]) => void) {
  const catalog = useAsync(() => eventId ? getKioskCatalog(eventId) : Promise.resolve(null), [eventId]);
  const data = catalog.data?.event.id === eventId ? catalog.data : null;
  const [notice, setNotice] = useState('');
  const { items, quantities, limits } = useMemo(
    () => cartAvailability(data?.items ?? [], saved), [data, saved]
  );
  const makeRow = useCallback((variantId: string, quantity: number): CartItem => {
    const item = items.get(variantId)!;
    return {
      variantId, quantity, productName: item.product_name, variantName: item.variant_name,
      priceMinor: item.price_minor, maxAvailable: limits.get(variantId)!.max, coverAssetId: item.cover_asset_id
    };
  }, [items, limits]);
  const cart = useMemo(() => Array.from(quantities, ([id, count]) => makeRow(id, count)), [makeRow, quantities]);
  const configs = useMemo(() => new Map(data?.items.map(item => [
    item.variant_id, { type: item.product_type, event_price_minor: item.list_price_minor ?? item.price_minor }
  ])), [data]);
  const quote = useMemo(() => {
    try {
      const lines = Array.from(quantities, ([variantId, quantity]) => ({ variantId, quantity }));
      return { data: data ? priceCart(lines, data.rules, configs) : null, error: null };
    } catch (e) {
      return { data: null, error: errorMessage(e) };
    }
  }, [data, quantities, configs]);

  useEffect(() => {
    if (!data || catalog.loading || catalog.error) return;
    const changed = saved.filter(row => row.quantity !== quantities.get(row.variantId) ||
      row.priceMinor !== items.get(row.variantId)?.price_minor);
    if (!changed.length) return;
    setNotice(`${changed.map(row => `「${row.productName}」`).join('、')}的价格或可选数量已变化，请重新核对购物车。`);
    setCart(cart);
  }, [data, saved, cart, quantities, items, setCart, catalog.loading, catalog.error]);

  function setQty(id: string, requested: number) {
    if (!items.has(id)) return;
    const count = Math.min(requested, limits.get(id)?.max ?? Infinity);
    if (count <= 0) setCart(cart.filter(row => row.variantId !== id));
    else if (quantities.has(id)) setCart(cart.map(row => row.variantId === id ? makeRow(id, count) : row));
    else setCart([...cart, makeRow(id, count)]);
  }

  return {
    menu: { ...catalog, data: data?.items },
    event: data?.event, cart, setQty, limits, quantities, quote, notice, clearNotice: () => setNotice('')
  };
}

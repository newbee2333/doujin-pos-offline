import { AssetImage, QtyStepper } from './components';
import type { CartLimit } from '../domain/cart';
import { Icon } from './Icon';
import { counterAmount } from '../domain/money';
import { stockLabel, type MenuItem } from '../domain/types';

/** 目录、预览、排序与套装选择共用商品卡。 */
export type MenuCardItem = { purchase_limit?: number | null } & Pick<
  MenuItem,
  | 'product_name'
  | 'variant_name'
  | 'category_name'
  | 'cover_asset_id'
  | 'price_minor'
  | 'list_price_minor'
  | 'promotion_rate'
  | 'currency'
  | 'product_type'
  | 'available_stock'
  | 'show_exact_stock'
  | 'low_stock_threshold'
>;

export function effectiveItemMax(
  item: Pick<MenuItem, 'product_type' | 'available_stock'> & { purchase_limit?: number | null }
): number | null {
  const stockCap = item.product_type === 'non_stock' ? null : (item.available_stock ?? 0);
  const limitCap = item.purchase_limit ?? null;
  if (stockCap === null) return limitCap;
  if (limitCap === null) return stockCap;
  return Math.min(stockCap, limitCap);
}

export default function MenuCard({
  item,
  limit,
  thresholdEligible,
  inCartQty = 0,
  onAdd,
  onSetQty,
  onOpenDetail,
  onPick,
  selected = false
}: {
  item: MenuCardItem;
  limit?: CartLimit;
  thresholdEligible?: boolean;
  /** 已在购物车中的数量；为 0 时显示「加入」按钮 */
  inCartQty?: number;
  /**
   * 选择模式：传了它就点不动「详情 / 加购」，整张卡变成一个选项。
   * 这个模式下不判售罄 —— 调用方（商品编辑器）手里没有本场库存，
   * 把「拿不到」当成「卖完了」会直接把选项全挡死。
   */
  onPick?: () => void;
  selected?: boolean;
  onAdd?: () => void;
  onSetQty?: (quantity: number) => void;
  onOpenDetail?: () => void;
}) {
  const picker = !!onPick;
  const label = stockLabel(item);
  const soldOut = !picker && label === '售罄';
  const max = limit?.max ?? effectiveItemMax(item);
  const name = item.variant_name === '默认规格' ? item.product_name : `${item.product_name} · ${item.variant_name}`;

  const stock = item.available_stock ?? 0;
  const exact =
    item.show_exact_stock && item.product_type !== 'non_stock' && item.available_stock !== null;
  const tag =
    picker || soldOut
      ? null
      : exact
        ? { text: `剩 ${stock}`, kind: stock <= item.low_stock_threshold ? 'warn' : 'flat' }
        : label === '少量'
          ? { text: '少量', kind: 'warn' }
          : null;

  const variant = item.variant_name !== '默认规格' ? item.variant_name : '';
  const discounted = item.list_price_minor !== undefined && item.list_price_minor > item.price_minor;
  const offer = discounted ? item.promotion_rate !== undefined
    ? (item.promotion_rate / 1000) + ' 折'
    : '直降 ' + counterAmount(item.list_price_minor! - item.price_minor, item.currency) : null;

  return (
    <div className={`menu-card menu-card-cover ${soldOut ? 'sold-out' : ''} ${selected ? 'picked' : ''} ${!picker && inCartQty > 0 ? 'in-cart' : ''}`}>
      <button
        type="button"
        className="menu-card-info"
        onClick={picker ? onPick : onOpenDetail}
        aria-label={picker ? `选择 ${name}` : `查看 ${name} 详情`}
        aria-pressed={picker ? selected : undefined}
      >
        <span className="thumb-wrap">
          <AssetImage assetId={item.cover_asset_id} alt={item.product_name} categoryName={item.category_name} />
          {tag ? <span className={`stock-tag ${tag.kind}`}>{tag.text}</span> : null}
          {soldOut ? (
            <span className="sold-veil">
              <span className="sold-mark">售罄</span>
            </span>
          ) : null}
        </span>
        <span className="caption">
          <span className="name">{item.product_name}</span>
          {(thresholdEligible || variant || offer || picker) && <span className="sub">
            {variant && <span className="variant-name">{variant}</span>}
            {picker && item.category_name}
            {offer && <span className="menu-promotion">
              <del className="list-price">{counterAmount(item.list_price_minor!, item.currency)}</del>
              <span>{offer}</span>
            </span>}
            {thresholdEligible && <strong className="offer-label">参与满减</strong>}
          </span>}
        </span>
      </button>
      <div className="menu-card-action">
        <span className="price">
          {item.price_minor === 0 ? '免费' : counterAmount(item.price_minor, item.currency)}
          {picker && item.price_minor > 0 && <span className="cur">{item.currency}</span>}
        </span>
        {picker ? (
          <button
            type="button"
            className={`pick-btn${selected ? ' on' : ''}`}
            onClick={onPick}
            aria-pressed={selected}
          >
            {selected ? '已选' : '选择'}
          </button>
        ) : soldOut ? null : inCartQty > 0 ? (
          <QtyStepper label={name} value={inCartQty} min={0} max={max} onChange={(v) => onSetQty?.(v)} />
        ) : max === 0 ? (
          <button type="button" className="small cart-limit" onClick={onOpenDetail}>
            {limit?.kind === 'purchase' ? '限购说明' : '库存说明'}
          </button>
        ) : (
          <button
            type="button"
            className="add-btn"
            onClick={() => onAdd?.()}
            aria-label={`加入购物车：${name}`}
          >
            <Icon name="plus" size={22} />
          </button>
        )}
      </div>
    </div>
  );
}

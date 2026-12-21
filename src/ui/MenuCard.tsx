import { AssetImage, QtyStepper } from './components';
import type { CartLimit } from '../domain/cart';
import { formatAmountOnly } from '../domain/money';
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

  // 只在「会影响购买决策」的状态下显示标签。
  // 「有货」是默认状态，标在每张卡上只是噪音，还会压住封面顶部的书名区。
  // 摊主若开了「显示精确库存」，把它放出来——这是摊主明确要的信息。
  //
  // 售罄时**不显示角标**：下面还有一整块 .sold-veil 盖在图片正中写「售罄」，
  // 两个「售罄」同时出现（右上角 44×24 角标 + 正中 68×38 覆盖层）既重复又吵。
  // 中央覆盖层更不容易被划走，留它。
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

  // 副标题：分类 + 非默认规格。两样都没有就整行不渲染，不留空行。
  const sub = [
    item.category_name ?? '',
    item.variant_name && item.variant_name !== '默认规格' ? item.variant_name : ''
  ]
    .filter(Boolean)
    .join(' · ');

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
          {(thresholdEligible || sub) && <span className="sub">
            {thresholdEligible && <strong className="offer-label">参与满减</strong>}{sub}
          </span>}
        </span>
      </button>
      <div className="menu-card-action">
        <span className="price">
          {item.list_price_minor !== undefined && item.list_price_minor > item.price_minor ? <div className="menu-promotion"><del className="list-price">{formatAmountOnly(item.list_price_minor, item.currency)}</del><span>{item.promotion_rate !== undefined ? (item.promotion_rate / 1000) + " 折" : "直降 " + formatAmountOnly(item.list_price_minor - item.price_minor, item.currency)}</span></div> : null}
          {formatAmountOnly(item.price_minor, item.currency)}
          <span className="cur">{item.currency}</span>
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
            +
          </button>
        )}
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { listCategories } from '../services/catalog';
import { getBoothName } from '../services/system';
import { formatMoney } from '../domain/money';
import { stockLabel, type MenuItem } from '../domain/types';
import { ConfirmDialog, ErrorBox, useAsync } from './components';
import MenuCard from './MenuCard';
import KioskSideCart from './KioskSideCart';
import KioskCatalogHeader from './KioskCatalogHeader';
import KioskItemDetailModal from './KioskItemDetailModal';
import { getThresholdStatus, PromotionHint } from './Pricing';
import type { useKioskCart } from './useKioskCart';

/** 实际点单与后台预览共用目录和操作，预览只修改自己的购物车。 */
export default function KioskCatalog({ shop, onClear, preview = false }: {
  shop: ReturnType<typeof useKioskCart>;
  onClear: () => void;
  preview?: boolean;
}) {
  const navigate = useNavigate();
  const { menu, event, cart, limits, quantities, setQty, quote, notice, clearNotice } = shop;
  const [category, setCategory] = useState('');
  const [keyword, setKeyword] = useState('');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [promoOnly, setPromoOnly] = useState(false);
  const eligibleIds = quote.data?.rules.tiers.length ? quote.data.rules.eligible : null;
  const eligible = useMemo(() => eligibleIds ? new Set(eligibleIds) : null, [eligibleIds]);
  const [detail, setDetail] = useState<MenuItem | null>(null);
  const [detailQty, setDetailQty] = useState(1);
  const [clearing, setClearing] = useState(false);
  const [pop, setPop] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const boothName = useAsync(getBoothName, []);
  const cats = useAsync(() => listCategories(false), []);
  const visibleCategories = useMemo(() => {
    const used = new Set(menu.data?.map(item => item.category_id));
    return (cats.data ?? []).filter(c => used.has(c.id));
  }, [cats.data, menu.data]);

  useEffect(() => {
    if (!menu.loading && category && !visibleCategories.some(c => c.id === category)) setCategory('');
  }, [menu.loading, category, visibleCategories]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return (menu.data ?? []).filter(item => {
      if (promoOnly && eligible?.size && !eligible.has(item.variant_id)) return false;
      if (category && item.category_id !== category) return false;
      if (inStockOnly && stockLabel(item) === '售罄') return false;
      return !kw || [item.product_name, item.short_name, item.variant_name, item.sku, item.category_name]
        .some(text => text?.toLowerCase().includes(kw));
    });
  }, [menu.data, category, inStockOnly, keyword, promoOnly, eligible]);

  useEffect(() => {
    grid.current?.scrollTo(0, 0);
    if (preview) grid.current?.closest('.preview-frame')?.scrollTo(0, 0);
    else window.scrollTo(0, 0);
  }, [category, inStockOnly, keyword, preview, promoOnly]);

  const count = cart.reduce((sum, row) => sum + row.quantity, 0);
  const currency = event?.currency ?? 'CNY';
  const threshold = getThresholdStatus(quote.data, currency);
  const prevCount = useRef(count);
  useEffect(() => {
    const increased = count > prevCount.current;
    prevCount.current = count;
    setPop(false);
    if (!increased) return;
    const id = requestAnimationFrame(() => setPop(true));
    const timer = window.setTimeout(() => setPop(false), 260);
    return () => {
      cancelAnimationFrame(id);
      window.clearTimeout(timer);
    };
  }, [count]);

  function resetFilters() {
    setCategory('');
    setInStockOnly(false);
    setPromoOnly(false);
    setKeyword('');
  }

  return (
    <>
      <KioskCatalogHeader
        boothName={boothName.data}
        eventName={event?.name}
        boothNumber={event?.booth_number}
        preview={preview}
        itemCount={filtered.length}
        categories={visibleCategories}
        activeCategory={category}
        onSelectCategory={setCategory}
        inStockOnly={inStockOnly}
        onToggleInStockOnly={() => setInStockOnly(value => !value)}
        keyword={keyword}
        onKeywordChange={setKeyword}
        onStaffClick={() => navigate('/staff/pending')}
      />
      <PromotionHint rules={quote.data?.rules} currency={currency} filtered={promoOnly} onToggle={() => setPromoOnly(v => !v)} />
      {notice && <div className="notice row" role="status">{notice}<button className="small" onClick={clearNotice}>知道了</button></div>}
      <ErrorBox message={quote.error} />
      <div className="kiosk-menu-body">
        <div className="menu-grid" ref={grid}>
          {filtered.map(item => {
            const id = item.variant_id;
            const quantity = quantities.get(id) ?? 0;
            return (
              <MenuCard
                key={id}
                item={item}
                limit={limits.get(id)}
                thresholdEligible={eligible?.has(id) && item.product_type !== 'gift'}
                inCartQty={quantity}
                onAdd={() => setQty(id, quantity + 1)}
                onSetQty={value => setQty(id, value)}
                onOpenDetail={() => {
                  setDetailQty(Math.max(1, quantity));
                  setDetail(item);
                }}
              />
            );
          })}
          {!filtered.length && (
            <div className="kiosk-empty">
              {menu.data?.length ? (
                <>
                  <strong>{inStockOnly ? '没有符合条件的在售商品' : '没有找到商品'}</strong>
                  <p>换个关键词试试。</p>
                  <button onClick={resetFilters}>查看全部商品</button>
                </>
              ) : (
                <strong>{preview ? '本场还没有商品，请先到「展会配置」上架。' : '暂时没有上架的商品'}</strong>
              )}
            </div>
          )}
        </div>
        <KioskSideCart
          cart={cart}
          currency={currency}
          quote={quote.data}
          preview={preview}
          onSetQty={setQty}
          onClear={() => preview ? onClear() : setClearing(true)}
          onCheckout={() => { if (!preview) navigate('/kiosk/checkout'); }}
        />
      </div>
      {clearing && (
        <ConfirmDialog
          title="清空购物车？"
          message={`将移除选中的 ${count} 件商品。`}
          confirmText="确认清空"
          danger
          onCancel={() => setClearing(false)}
          onConfirm={() => { onClear(); setClearing(false); }}
        />
      )}
      {detail && (
        <KioskItemDetailModal
          item={detail}
          limit={limits.get(detail.variant_id)}
          qty={detailQty}
          inCartQty={quantities.get(detail.variant_id) ?? 0}
          preview={preview}
          onQtyChange={setDetailQty}
          onClose={() => setDetail(null)}
          onAdd={qty => { setQty(detail.variant_id, qty); setDetail(null); }}
        />
      )}
      <div className="cart-bar">
        <span className={`count${pop ? ' cart-pop' : ''}`}>{count}</span>
        <div className="cart-bar-main" aria-live="polite" aria-atomic="true">
          <span className="strong">{quote.data ? formatMoney(quote.data.total, currency) : '暂时无法计价'}</span>
          {threshold && <span className="cart-bar-nudge">{threshold.compactText}</span>}
        </div>
        <span className="spacer" />
        {preview
          ? <button onClick={onClear} disabled={!cart.length}>清空预览</button>
          : <button onClick={() => navigate('/kiosk/cart')} disabled={!cart.length}>查看购物车</button>}
      </div>
    </>
  );
}

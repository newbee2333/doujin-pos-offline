import { counterAmount } from '../domain/money';
import { AssetImage, QtyStepper } from './components';
import { CheckoutActions, PreviewPayment } from './pages/KioskCheckout';
import { ThresholdProgress, PriceSummary } from './Pricing';
import { Icon } from './Icon';
import type { useKioskCart } from './useKioskCart';

export default function KioskSideCart({ shop, preview, pop, busy, setBusy, onClear, onBack, expanded }: {
  shop: ReturnType<typeof useKioskCart>;
  preview: boolean; pop: boolean; busy: boolean; setBusy: (v: boolean) => void;
  expanded: boolean; onBack: () => void; onClear: () => void;
}) {
  const { event, cart, setQty, limits } = shop;
  const currency = event?.currency ?? 'CNY';
  const quote = shop.quote.data;
  const reached = quote?.rules.tiers
    .filter(t => t.threshold <= quote.eligibleBase)
    .sort((a, b) => b.threshold - a.threshold)[0];
  const thresholdOnly = reached && quote?.discount === quote?.thresholdDiscount;
  const count = cart.reduce((n, line) => n + line.quantity, 0);
  return (
    <aside className="kiosk-side-cart" aria-labelledby="side-cart-title">
      <header className="side-cart-header">
        {expanded && <button className="ghost continue-shopping" onClick={onBack} disabled={busy} aria-label="继续选购">
          <Icon name="back" />
        </button>}
        <div className="side-cart-title">
          <Icon name="bag" size={22} />
          <h2 id="side-cart-title">购物车</h2>
          {!!count && <span className={`side-cart-count${pop ? ' cart-pop' : ''}`}>{count}</span>}
        </div>
        {expanded && <span className="small muted">{currency}</span>}
        {!!count && <button className="small ghost" disabled={busy} onClick={onClear}><Icon name="trash" size={16} />清空</button>}
      </header>
      <div className="side-cart-items">
        {!count ? (
          <div className="side-cart-empty">
            <Icon name="bag" size={44} />
            <strong>还没选商品</strong>
            <p>点商品旁的加号，放进购物车。</p>
            {expanded && <button onClick={onBack}>返回菜单</button>}
          </div>
        ) : cart.map((item, index) => {
          const source = shop.menu.data?.find(i => i.variant_id === item.variantId);
          const variant = item.variantName === '默认规格' ? '' : item.variantName;
          const price = quote?.lines[index]?.unit ?? item.priceMinor;
          const pieces = source?.product_type === 'bundle' ? source.components?.reduce((n, part) => n + part.quantity, 0) : null;
          const limit = item.maxAvailable === item.quantity && limits.get(item.variantId)?.reason;
          return (
            <article className="side-cart-item" key={item.variantId} aria-label={item.productName}>
              <AssetImage assetId={item.coverAssetId} alt={item.productName} categoryName={source?.category_name} className="side-cart-thumb" />
              <div className="side-cart-product-name">{item.productName}</div>
              <strong className="side-cart-line-total">
                {price ? counterAmount(quote?.lines[index]?.subtotal ?? price * item.quantity, currency) : '免费'}
              </strong>
              <div className="side-cart-product-info">
                {variant && <div>{variant}</div>}
                {item.quantity > 1 ? `${counterAmount(price, currency)} × ${item.quantity}` :
                  pieces ? '每套 ' + pieces + ' 件' : !variant && source?.category_name}
              </div>
              <div className="side-cart-item-actions">
                <QtyStepper label={item.productName + variant} value={item.quantity} min={0} max={item.maxAvailable}
                  onChange={qty => { if (!busy) setQty(item.variantId, qty); }} />
              </div>
              {limit && <span className="cart-constraint">{limit}</span>}
            </article>
          );
        })}
      </div>
      <footer className="side-cart-footer">
        {count > 0 && <ThresholdProgress quote={quote} currency={currency} />}
        {count > 0 && <>
          {!!quote?.discount && <details className="cart-savings">
            <summary>
              <Icon name="coupon" size={18} />
              {thresholdOnly ? '满 ' + counterAmount(reached.threshold, currency) + ' 优惠' : '优惠明细'}
              <span>−{counterAmount(quote.discount, currency)}</span>
              <Icon name="next" size={16} />
            </summary>
            <PriceSummary quote={quote} currency={currency} />
          </details>}
          <div className="side-cart-total" aria-live="polite">
            <span>{quote?.total === 0 ? '无需付款' : '合计'}</span>
            <strong>{quote ? counterAmount(quote.total, currency) : '暂时无法计价'}</strong>
          </div>
        </>}
        {preview ? (count > 0 && <PreviewPayment eventId={event?.id} pay={!!quote?.total} />) :
          <CheckoutActions shop={shop} busy={busy} setBusy={setBusy} />}
      </footer>
    </aside>
  );
}

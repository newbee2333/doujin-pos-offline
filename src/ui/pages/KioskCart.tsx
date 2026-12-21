import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatMoney } from '../../domain/money';
import { useKioskCart } from '../useKioskCart';
import { useApp } from '../../store';
import { AssetImage, ConfirmDialog, ErrorBox, QtyStepper, Spinner } from '../components';
import { PriceSummary, ThresholdProgress } from '../Pricing';

export default function KioskCartPage() {
  const navigate = useNavigate();
  const saved = useApp((s) => s.cart);
  const setCart = useApp((s) => s.setCart);
  const clearCart = useApp((s) => s.clearCart);
  const eventId = useApp((s) => s.currentEventId);
  const [clearing, setClearing] = useState(false);
  const { cart, event, quote, menu, setQty, notice, limits } = useKioskCart(eventId, saved, setCart);
  if (menu.loading) return <div className="center-page"><Spinner label="正在打开购物车…" /></div>;
  if (!event || menu.error) return (
    <div className="center-page"><div className="card">
      <ErrorBox message={menu.error ?? '本场暂不接单'} />
      <button onClick={() => navigate('/kiosk')}>返回游客菜单</button>
    </div></div>
  );
  const currency = event.currency;
  const total = quote.data ? formatMoney(quote.data.total, currency) : '暂时无法计价';

  return (
    <div className="kiosk">
      <div className="kiosk-header">
        <button className="small ghost" onClick={() => navigate('/kiosk')}>
          ‹ 继续选购
        </button>
        <span className="title">购物车</span>
        <span className="spacer" />
        <button className="small ghost" disabled={!cart.length} onClick={() => setClearing(true)}>
          清空
        </button>
      </div>

      <div className="content narrow" style={{ paddingBottom: 110 }}>
        {notice && <p className="notice" role="status">{notice}</p>}
        {event.status !== 'active' && <p className="notice">本场暂不接单，请联系摊主。</p>}
        {!cart.length ? (
          <div className="card center">
            <p className="muted">购物车里还没有商品</p>
            <button onClick={() => navigate('/kiosk')}>继续选购</button>
          </div>
        ) : (
          <div className="col">
            {cart.map((c, index) => (
              <div key={c.variantId} className="card cart-line">
                <div className="cart-line-main">
                  <AssetImage
                    assetId={c.coverAssetId}
                    alt={c.productName}
                    className="cart-thumb"
                  />
                  <div className="cart-product">
                    <div className="strong">{c.productName}</div>
                    {c.variantName !== '默认规格' ? <div className="small muted">{c.variantName}</div> : null}
                    <div className="small muted">
                      {formatMoney(quote.data?.lines[index]?.unit ?? c.priceMinor, currency)} × {c.quantity}
                    </div>
                  </div>
                </div>
                <div className="cart-line-actions">
                  <QtyStepper
                    label={c.productName}
                    value={c.quantity}
                    min={0}
                    max={c.maxAvailable}
                    onChange={(v) => setQty(c.variantId, v)}
                  />
                  <div className="strong nowrap">{formatMoney(quote.data?.lines[index]?.subtotal ?? c.priceMinor * c.quantity, currency)}</div>
                </div>
                {c.maxAvailable === c.quantity && <span className="tiny muted">{limits.get(c.variantId)?.reason}</span>}
              </div>
            ))}

            <div className="card">
              <ThresholdProgress quote={quote.data} currency={currency} />
              <PriceSummary quote={quote.data} currency={currency} />
              <ErrorBox message={quote.error} />
              <div className="row">
                <span className="strong">合计</span>
                <span className="spacer" />
                <span className="big-price">{total}</span>
              </div>
              <p className="tiny muted" style={{ marginBottom: 0 }}>
                下单后为你预留商品。
              </p>
            </div>
          </div>
        )}
      </div>

      {clearing ? (
        <ConfirmDialog
          title="清空购物车？"
          message="将移除所有已选商品。"
          confirmText="确认清空"
          danger
          onConfirm={() => {
            clearCart();
            setClearing(false);
          }}
          onCancel={() => setClearing(false)}
        />
      ) : null}

      <div className="cart-bar">
        <span className="strong" aria-live="polite">{total}</span>
        <span className="spacer" />
        <button className="primary" disabled={!cart.length || !quote.data || event.status !== 'active'} onClick={() => navigate('/kiosk/checkout')}>
          去结算
        </button>
      </div>
    </div>
  );
}

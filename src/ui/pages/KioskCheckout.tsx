import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatMoney } from '../../domain/money';
import { newId } from '../../domain/ids';
import { createPendingOrder } from '../../services/orders';
import { getEventPaymentMethods } from '../../services/events';
import { useApp, errorMessage } from '../../store';
import { AssetImage, ErrorBox, Spinner, useAssetUrl, useAsync } from '../components';
import { useKioskCart } from '../useKioskCart';
import { PriceSummary } from '../Pricing';

export default function KioskCheckoutPage() {
  const navigate = useNavigate();
  const saved = useApp((s) => s.cart);
  const setCart = useApp((s) => s.setCart);
  const eventId = useApp((s) => s.currentEventId);
  const clearCart = useApp((s) => s.clearCart);
  const setCurrentOrder = useApp((s) => s.setCurrentOrder);

  const [methodId, setMethodId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { menu, event, quote, cart, notice, clearNotice } = useKioskCart(eventId, saved, setCart);
  const methods = useAsync(
    () => (eventId ? getEventPaymentMethods(eventId) : Promise.resolve([])),
    [eventId]
  );

  const currency = event?.currency ?? 'CNY';
  const eventActive = event?.status === 'active';
  const totalMinor = quote.data?.total ?? 0;
  const usable = useMemo(
    () => (methods.data ?? []).filter((m) => m.type !== 'qr_payment' || m.qr_asset_id),
    [methods.data]
  );

  // 本场仅启用 1 种支付方式时自动默认选中，减少游客多余点击
  useEffect(() => {
    if (!usable.some(m => m.id === methodId)) setMethodId(usable.length === 1 ? usable[0].id : '');
  }, [methodId, usable]);

  if (menu.loading) return <div className="center-page"><Spinner label="正在核对商品和金额…" /></div>;
  if (!cart.length || !event || menu.error || quote.error) {
    return (
      <div className="center-page">
        <div className="card">
          <ErrorBox message={menu.error ?? quote.error} />
          {!menu.error && !quote.error && <p>{notice || (!event ? '本场暂不接单，请联系摊主。' : '购物车里还没有商品。')}</p>}
          <button onClick={() => navigate('/kiosk')}>返回菜单</button>
        </div>
      </div>
    );
  }

  const needsChoice = totalMinor > 0 && usable.length > 1 && !methodId;
  const canSubmit = !busy && !!quote.data && eventActive && !notice &&
    (totalMinor === 0 || (!methods.loading && !methods.error && usable.some(m => m.id === methodId)));

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const { orderId } = await createPendingOrder({
        eventId: eventId!,
        lines: cart.map((c) => ({ variantId: c.variantId, quantity: c.quantity })),
        plannedPaymentMethodId: totalMinor > 0 ? methodId || null : null,
        expectedTotalMinor: quote.data!.total,
        expectedPromotionVersion: quote.data!.rules.version,
        operationId: newId()
      });
      setCurrentOrder(orderId);
      clearCart();
      navigate(`/kiosk/order/${orderId}`, { replace: true });
    } catch (e) {
      setError(errorMessage(e));
      menu.reload();
      methods.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kiosk kiosk-checkout">
      <div className="kiosk-header">
        <button className="small ghost" onClick={() => navigate('/kiosk')} disabled={busy}>
          ‹ 继续选购
        </button>
        <span className="title">结算</span>
      </div>

      <div className="content narrow kiosk-with-action-bar">
        {notice && (
          <div className="notice row" role="alert">
            {notice}
            <button onClick={clearNotice}>已核对</button>
          </div>
        )}
        <div className="card">
          <div className="row">
            <h2 style={{ margin: 0 }}>订单内容</h2>
            <span className="spacer" />
            <button className="small ghost" disabled={busy} onClick={() => navigate('/kiosk/cart', { replace: true })}>修改数量</button>
          </div>
          {cart.map((c, index) => (
            <div key={c.variantId} className="row" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
              <AssetImage
                assetId={c.coverAssetId}
                alt={c.productName}
                className="cart-thumb cart-thumb-sm"
              />
              <div className="cart-product">
                <div>{c.productName}</div>
                <div className="small muted">
                  {c.variantName !== '默认规格' && `${c.variantName} · `}{formatMoney(quote.data?.lines[index]?.unit ?? c.priceMinor, currency)} × {c.quantity}
                </div>
              </div>
              <div className="strong nowrap">{formatMoney(quote.data?.lines[index]?.subtotal ?? c.priceMinor * c.quantity, currency)}</div>
            </div>
          ))}
          <PriceSummary quote={quote.data} currency={currency} />
          <div className="row" style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
            <span className="strong">应付总额</span>
            <span className="spacer" />
            <span className="big-price">{formatMoney(totalMinor, currency)}</span>
          </div>
        </div>

        {totalMinor > 0 ? (
          <div className="card">
            <h2>{usable.length === 1 ? '付款方式' : '选择付款方式'}</h2>
            <ErrorBox message={methods.error} />
            {methods.loading ? <Spinner label="正在读取付款方式…" /> : null}
            <div className="grid cols-2">
              {usable.map((m) => (
                <button
                  key={m.id}
                  className={methodId === m.id ? 'primary' : ''}
                  aria-pressed={methodId === m.id}
                  disabled={busy}
                  onClick={() => { setError(null); setMethodId(m.id); }}
                >
                  {m.name}
                </button>
              ))}
            </div>
            {!methods.loading && !methods.error && !usable.length ? (
              <div className="notice danger">暂时没有可用的付款方式，请联系摊主。</div>
            ) : null}
          </div>
        ) : quote.data ? (
          <div className="notice ok">无需付款。下单后，请向摊主出示领货券。</div>
        ) : null}

        <ErrorBox message={error ?? quote.error} />

        {!eventActive ? (
          <div className="notice danger">
            本场{event.status === 'closed' ? '已收摊' : '还没开场'}，暂时无法下单。
          </div>
        ) : null}
      </div>

      <div className="kiosk-action-bar">
        <div className="inner">
          {needsChoice && <p className="small" role="status">请先选择付款方式。</p>}
          <button
            className="primary block"
            disabled={!canSubmit}
            onClick={submit}
          >
            {busy ? <span className="spinner" /> : null}
            {totalMinor > 0 ? `提交订单 ${formatMoney(totalMinor, currency)}` : '提交订单'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function QrPreview({ assetId }: { assetId: string | null }) {
  const url = useAssetUrl(assetId);
  if (!url) return null;
  return (
    <div className="qr-box">
      <img src={url} alt="收款二维码" />
    </div>
  );
}

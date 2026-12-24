import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { newId } from '../../domain/ids';
import { createPendingOrder } from '../../services/orders';
import { getEventPaymentMethods } from '../../services/events';
import { errorMessage, useApp } from '../../store';
import { ErrorBox, Spinner, useAsync } from '../components';
import type { useKioskCart } from '../useKioskCart';
import { Icon } from '../Icon';
import PaymentChoices from '../PaymentChoices';

function usePaymentOptions(eventId?: string) {
  const methods = useAsync(() => eventId ? getEventPaymentMethods(eventId) : Promise.resolve([]), [eventId]);
  const usable = (methods.data ?? []).filter(m => m.type !== 'qr_payment' || m.qr_asset_id);
  const [methodId, setMethodId] = useState('');
  const selected = usable.length === 1 ? usable[0].id : usable.some(m => m.id === methodId) ? methodId : '';
  return { methods, usable, selected, setMethodId };
}

/** 预览可试选本场付款方式，没有提交接口。 */
export function PreviewPayment({ eventId, pay }: { eventId?: string; pay: boolean }) {
  const { methods, usable, selected, setMethodId } = usePaymentOptions(eventId);
  return <div className="checkout-actions">
    {pay && <>
      <div className="checkout-label">付款方式</div>
      {methods.loading ? <Spinner label="正在读取付款方式…" /> :
        methods.error ? <ErrorBox message={methods.error} /> :
        !usable.length ? <p className="notice">还没有可用的付款方式，请在「展会配置」里设置。</p> :
        <PaymentChoices methods={usable} value={selected} onChange={setMethodId} />}
    </>}
    <button type="button" className="primary block submit-order" disabled>预览中，不能提交</button>
  </div>;
}

/** 两种布局只挂载一个下单入口，试选菜单不会挂载它。 */
export function CheckoutActions({ shop, busy, setBusy }: {
  shop: ReturnType<typeof useKioskCart>; busy: boolean; setBusy: (v: boolean) => void;
}) {
  const navigate = useNavigate();
  const { event, quote, cart, menu, notice } = shop;
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const eventId = event?.id;
  const { methods, usable, selected, setMethodId } = usePaymentOptions(eventId);
  const pay = (quote.data?.total ?? 0) > 0;
  useEffect(() => {
    if (!pay) setMethodId('');
    if (!cart.length) setError(null);
  }, [cart, pay, setMethodId]);

  const canSubmit = !busy && !!cart.length && !!quote.data && event?.status === 'active' && !notice &&
    !menu.loading && !menu.error && (!pay || (!methods.loading && !methods.error && !!selected));

  async function submit() {
    if (!canSubmit || submitting.current || !eventId || !quote.data) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      const { orderId } = await createPendingOrder({
        eventId,
        lines: cart.map(c => ({ variantId: c.variantId, quantity: c.quantity })),
        plannedPaymentMethodId: pay ? selected : null,
        expectedTotalMinor: quote.data.total,
        expectedPromotionVersion: quote.data.rules.version,
        operationId: newId()
      });
      const state = useApp.getState();
      state.bumpDataVersion();
      if (state.currentEventId !== eventId) return;
      state.clearCart();
      state.lockStaff();
      state.setCurrentOrder(orderId);
      navigate(`/kiosk/order/${orderId}`, { replace: true });
    } catch (e) {
      setError(errorMessage(e));
      menu.reload();
      methods.reload();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (!cart.length) return null;
  return (
    <div className="checkout-actions">
      {pay && <>
        <div className="checkout-label">付款方式</div>
        {methods.loading ? <Spinner label="正在读取付款方式…" /> :
          methods.error ? <><ErrorBox message={methods.error} /><button onClick={methods.reload}>重新加载</button></> :
          !usable.length ? <p className="notice danger">暂时没有可用的付款方式，请联系摊主。</p> :
          <PaymentChoices methods={usable} value={selected} disabled={busy}
            onChange={id => { setMethodId(id); setError(null); }} />}
      </>}
      <ErrorBox message={menu.error ?? error} />
      {menu.error && <button onClick={menu.reload}>重新核对商品</button>}
      <button type="button" className="primary block submit-order" disabled={!canSubmit} onClick={submit}>
        {busy ? '正在提交…' : notice ? '请先核对购物车' : pay && !selected ? '请先选择付款方式' :
          <>{pay ? '提交订单' : '提交领货单'}<Icon name="arrow" /></>}
      </button>
    </div>
  );
}

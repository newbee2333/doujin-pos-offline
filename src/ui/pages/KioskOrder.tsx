import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { counterAmount, parseAmountToMinor } from '../../domain/money';
import { newId } from '../../domain/ids';
import { confirmPayment, getOrderDetail, voidOrder } from '../../services/orders';
import { getEvent, listPaymentMethods, getEventPaymentMethods } from '../../services/events';
import { getBoothName, verifyPin } from '../../services/system';
import { errorMessage, useApp } from '../../store';
import { ConfirmDialog, ErrorBox, Modal, PinPad, Spinner, useAsync } from '../components';
import { checkTender } from '../CashTenderControl';
import { Icon } from '../Icon';
import { StallIdentity } from '../KioskCatalogHeader';
import { boothCurrency, codeTitle, Collect, Collected, methodInfo } from '../Collection';
import { PayCode } from '../PayCode';
import { acknowledgeOrderPrice } from '../../services/order-pricing';
import type { Order } from '../../domain/types';
import PendingPriceEditor from '../PendingPriceEditor';
import { Amount, OrderPanel, packingPlan } from '../OrderItems';

export default function KioskOrderPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const currentId = useApp(s => s.currentOrderId);

  // 只在本次交接中读取这张券。刷新、挂起或交给下一位后，旧网址不能再读订单。
  if (!id || id !== currentId) {
    return (
      <div className="center-page">
        <div className="card">
          <h2>领货券已关闭</h2>
          <p className="muted">已下单的话，请让摊主先查「待付款」或「订单」，不用再下一单。</p>
          <div className="row">
            <button className="primary" onClick={() => navigate('/kiosk', { replace: true })}>返回游客菜单</button>
            <button onClick={() => navigate('/staff/pending', { replace: true })}>摊主查找订单</button>
          </div>
        </div>
      </div>
    );
  }
  return <CurrentTicket key={id} id={id} />;
}

function CurrentTicket({ id }: { id: string }) {
  const navigate = useNavigate();
  const [verified, setVerified] = useState(false);
  const lockStaff = useApp((s) => s.lockStaff);
  const clearCart = useApp((s) => s.clearCart);

  const [adjustOrder, setAdjustOrder] = useState<Order | null>(null);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [pinMode, setPinMode] = useState<'handoff' | 'price' | { method: string } | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [methodId, setMethodId] = useState<string>('');
  const [tendered, setTendered] = useState('');
  const [staffMode, setStaffMode] = useState(false);
  const [more, setMore] = useState(false);
  const [allowNext, setAllowNext] = useState(false);
  const pane = useRef<HTMLElement>(null);
  const booth = useAsync(getBoothName, []);

  const detail = useAsync(() => getOrderDetail(id), [id]);
  const order = detail.data?.order;
  const [beforeRefresh, setBeforeRefresh] = useState<Order>();
  const refreshing = !!order && order === beforeRefresh;
  function refreshAfterAction() {
    setBeforeRefresh(order);
    setError(null);
    detail.reload();
  }
  const isPendingOrder = order?.status === 'pending_payment';
  const needsAcknowledgement = order && (order.customer_ack_version ?? 0) !== (order.pricing_version ?? 0);
  const priceBlocked = !!order?.pricing_editing || !!needsAcknowledgement || !!adjustOrder;
  // 刚收款时短暂防连点，避免第二下点掉找零和配货清单。
  useEffect(() => {
    if (order?.status !== 'completed') return;
    const timer = window.setTimeout(() => setAllowNext(true), 550);
    return () => window.clearTimeout(timer);
  }, [order?.status]);
  useEffect(() => {
    if (!isPendingOrder || detail.loading || adjustOrder || busy) return;
    const timer = window.setTimeout(detail.reload, 1500);
    return () => window.clearTimeout(timer);
  }, [id, isPendingOrder, detail.reload, detail.loading, adjustOrder, busy]);

  // 验证只在这张券内生效，离开即结束当次交接。
  useEffect(() => () => {
    const state = useApp.getState();
    if (state.currentOrderId === id) state.lockStaff();
  }, [id]);

  const eventId = detail.data?.order.event_id;
  const event = useAsync(() => eventId ? getEvent(eventId) : Promise.resolve(null), [eventId]);
  const methods = useAsync(
    () => (eventId ? getEventPaymentMethods(eventId) : Promise.resolve([])),
    [eventId]
  );
  const allMethods = useAsync(() => listPaymentMethods(), []);

  const planned = order?.planned_payment_method_id ?? null;
  const selectedMethodId = methodId || planned || '';
  const selectedMethod = allMethods.data?.find((x) => x.id === selectedMethodId) ?? null;

  const plannedMethod = planned ? allMethods.data?.find((x) => x.id === planned) : undefined;
  // 实际收款方式也要遵守自己的密码设置。零元发放始终由摊主解锁。
  const needsPin = order?.total_minor === 0 || plannedMethod?.confirm_requires_pin !== 0 || selectedMethod?.confirm_requires_pin !== 0;
  const canManage = staffMode && (verified || !needsPin) && !pinMode;
  const paused = priceBlocked || refreshing || !!detail.error;

  useLayoutEffect(() => {
    setTendered('');
  }, [order?.pricing_version, order?.total_minor, selectedMethodId, staffMode]);
  useLayoutEffect(() => {
    pane.current?.scrollTo(0, 0);
    document.querySelector('.kiosk-order')?.scrollTo(0, 0);
  }, [order?.status, canManage, priceBlocked]);

  if (detail.loading && !order) {
    return (
      <div className="center-page">
        <Spinner label="读取订单…" />
      </div>
    );
  }
  if (!order) return (
    <div className="center-page">
      <div className="card">
        <ErrorBox message={detail.error ?? '找不到这笔订单，请让摊主核对取货号。'} />
        <button onClick={detail.reload}>重新加载</button>
        <button onClick={() => navigate('/staff/pending')}>摊主查找订单</button>
      </div>
    </div>
  );

  const currency = order.currency;
  const isFree = order.total_minor === 0;
  const cashInvalid = selectedMethod?.type === 'cash' && !checkTender(tendered, order.total_minor, currency).valid;
  const payment = detail.data?.payment;
  const items = detail.data?.items ?? [];
  const completed = order.status === 'completed';
  const status = completed ? isFree ? '已发放' : '已收款'
    : order.status === 'voided' ? '已取消'
    : order.status === 'refunded' ? '已退款'
    : order.status === 'corrected' ? '已撤销'
    : paused ? '核对中' : isFree ? '待发放' : '待付款';
  const canConfirm = canManage && !busy && !paused && (isFree || (!!selectedMethod && !cashInvalid));
  const info = methodInfo(order, canManage ? selectedMethod : plannedMethod);
  const qr = isPendingOrder && !canManage && !paused && (!pinMode || pinMode === 'handoff')
    && !isFree && info.type === 'qr_payment' && info.qrId;
  const packing = completed || (canManage && isPendingOrder && !needsAcknowledgement);
  const count = packing ? packingPlan(items)?.count : null;

  function lockTicket() {
    setVerified(false);
    setStaffMode(false);
    setMore(false);
    setPinMode(null);
    setConfirmVoid(false);
    setMethodId('');
    setTendered('');
    setPinError(null);
    setError(null);
  }

  function editPrice() {
    if (verified && order) setAdjustOrder(order);
    else setPinMode('price');
  }

  async function acknowledge() {
    if (busy) return;
    setBusy(true);
    try {
      await acknowledgeOrderPrice(id, order!.pricing_version ?? 0, 'kiosk');
      lockTicket();
      refreshAfterAction();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function doConfirm() {
    if (!canConfirm) return;
    setBusy(true);
    setError(null);
    try {
      const isPaidOrder = order!.total_minor > 0;
      const m = isPaidOrder ? allMethods.data?.find((x) => x.id === (methodId || planned)) : null;
      await confirmPayment({
        orderId: order!.id,
        paymentMethodId: isPaidOrder ? (methodId || null) : null,
        tenderedMinor: isPaidOrder && m?.type === 'cash' ? parseAmountToMinor(tendered, order!.currency) : null,
        expectedPricingVersion: order!.pricing_version ?? 0,
        operationId: newId()
      });
      useApp.getState().bumpDataVersion();
      refreshAfterAction();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function doVoid() {
    if (busy || !canManage || paused) return;
    setBusy(true);
    setError(null);
    try {
      await voidOrder(order!.id, '摊主核实未收款', newId());
      useApp.getState().clearPacked(id);
      useApp.getState().bumpDataVersion();
      refreshAfterAction();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setConfirmVoid(false);
      setBusy(false);
    }
  }

  function finishAndReturn() {
    if (!isPendingOrder) useApp.getState().clearPacked(id);
    clearCart();
    lockStaff();
    navigate('/kiosk', { replace: true });
  }

  const takeOver = (
    <button className="primary ticket-go" disabled={busy || !!pinMode || allMethods.loading}
      onClick={() => needsPin ? setPinMode('handoff') : setStaffMode(true)}>
      <Icon name={needsPin ? 'lock' : 'arrow'} size={18} />摊主接手
    </button>
  );

  return (
    <div className="kiosk kiosk-order">
      <header className="handoff-top">
        <StallIdentity name={booth.data?.trim() || event.data?.name || '领货券'} booth={event.data?.booth_number} />
        <div className="ticket-number">
          <span>取货号</span><strong className="order-no">#{order.human_readable_number}</strong>
          <span role="status" className={'ticket-kicker' + (completed ? ' paid' : canManage || !isPendingOrder ? ' neutral' : '')}>{status}</span>
        </div>
        {canManage && isPendingOrder && (
          <button className="lock-ticket" disabled={busy || !!adjustOrder} onClick={lockTicket}>
            <Icon name="lock" size={17} />锁定
          </button>
        )}
      </header>

      <div className={'handoff-body' + (packing ? ' with-packing' : qr ? ' scan-payment' : '')}>
        <OrderPanel order={order} items={items} staff={packing} />
        <section className="handoff-counter" ref={pane} aria-label={isPendingOrder ? '核对收款' : '订单结果'}>
          {isPendingOrder ? (
            detail.error || refreshing || priceBlocked ? <>
              <div className="ticket-prompt price-warning" role="status">
                <h2>{detail.error ? '暂时无法核对订单' : refreshing ? '正在更新订单…'
                  : order.pricing_editing || adjustOrder ? '摊主正在改价，请先别付款' : '请核对新金额'}</h2>
                {!detail.error && !refreshing && !order.pricing_editing && !adjustOrder &&
                  <p>{isFree ? '本单无需付款，请核对商品。' : '如果已经付款，请给摊主看付款记录。'}</p>}
                {!refreshing && <div className="pay-stub">
                  <strong>{needsAcknowledgement && !order.pricing_editing ? '调整后' : '原金额'} · {boothCurrency(order)}</strong>
                  <Amount minor={order.total_minor} currency={currency} />
                </div>}
              </div>
              {detail.error ? <button onClick={detail.reload}>重新核对订单</button> : !refreshing && !adjustOrder && (
                order.pricing_editing
                  ? <button className="primary ticket-go" disabled={busy} onClick={editPrice}>继续调价</button>
                  : <button className="primary ticket-go" disabled={busy} onClick={acknowledge}>
                    已核对 {counterAmount(order.total_minor, currency)}{!isFree && '，继续付款'}
                  </button>
              )}
            </> : canManage ? <>
              <Collect order={order} methods={methods.data ?? []} selected={selectedMethod}
                changeMethod={next => {
                  setError(null);
                  if (!verified && allMethods.data?.find(m => m.id === next)?.confirm_requires_pin !== 0) {
                    setPinMode({ method: next });
                  } else setMethodId(next);
                }}
                tendered={tendered} onTender={value => { setError(null); setTendered(value); }}
                disabled={busy} onEdit={editPrice} showCode />
              <div className="counter-actions">
                <ErrorBox message={methods.error ?? allMethods.error ?? error} />
                <button className="primary ticket-go staff-go" disabled={!canConfirm} onClick={doConfirm}>
                  {busy && <span className="spinner" />}{isFree ? '确认已发放' : '确认已收款'}
                </button>
                <div className="handoff-secondary">
                  <button className="hold-btn" disabled={busy} onClick={finishAndReturn}>
                    <Icon name="pause" size={19} />挂起，接待下一位
                  </button>
                  <button disabled={busy} onClick={() => setMore(true)} aria-haspopup="dialog">
                    <Icon name="more" />更多
                  </button>
                </div>
              </div>
            </> : qr ? <>
              <div className="scan-total">
                <h2><Icon name="qr_payment" size={24} />{info.name || '扫码付款'}</h2>
                <div>应付（{boothCurrency(order)}）<Amount minor={order.total_minor} currency={currency} /></div>
              </div>
              {!pinMode && <PayCode key={qr} assetId={qr} title={codeTitle(order, info.name)} />}
              {info.instruction && <p className="pay-instruction">{info.instruction}</p>}
            </> : <>
              <div className="ticket-prompt">
                <h2>请把平板交给摊主</h2>
                <p>{isFree ? '本单无需付款' : info.type === 'cash' ? '请准备好现金' : '请向摊主付款'}</p>
                <div className="pay-stub">
                  <strong>{isFree ? '订单金额' : '应付金额'} · {boothCurrency(order)}</strong>
                  <Amount minor={order.total_minor} currency={currency} />
                  {!isFree && info.name && <div className="stub-method">
                    <Icon name={info.type || 'other'} />{info.name}
                  </div>}
                </div>
                {!isFree && info.instruction && <p className="pay-instruction">{info.instruction}</p>}
              </div>
              {takeOver}
            </>
          ) : completed ? <>
            <Collected order={order} payment={payment} />
            <div className="counter-actions">
              <p>{count ? '请核对 ' + count + ' 件商品后交给顾客。' : '请核对商品后交给顾客。'}</p>
              <button className="primary ticket-go staff-go" disabled={!allowNext} onClick={finishAndReturn}>
                已交货，下一位<Icon name="arrow" />
              </button>
            </div>
          </> : <>
            <div className="ticket-prompt">
              <h2>订单{status}</h2>
              <p>取货号 #{order.human_readable_number}</p>
            </div>
            <button className="primary ticket-go" onClick={finishAndReturn}>返回游客菜单</button>
          </>}
          {(!canManage || paused) && <ErrorBox message={detail.error ?? error} />}
        </section>
        {qr && <footer className="scan-handoff">
          <p>付款后，请把平板交给摊主</p>
          {takeOver}
        </footer>}
      </div>

      {pinMode && isPendingOrder && <Modal title={pinMode === 'price' ? '确认改价权限' : typeof pinMode === 'object' ? '切换收款方式' : '摊主接手'} className="handoff-unlock">
        <PinPad hint="请输入后台密码" error={pinError}
          onCancel={() => {
            setPinMode(null);
            setPinError(null);
          }}
          onSubmit={async pin => {
            if (!await verifyPin(pin)) return setPinError('后台密码不正确');
            setPinMode(null);
            setPinError(null);
            setVerified(true);
            setStaffMode(true);
            if (pinMode === 'price') setAdjustOrder(order);
            else if (typeof pinMode === 'object') setMethodId(pinMode.method);
          }} />
      </Modal>}
      {adjustOrder?.id === order.id && (
        <PendingPriceEditor order={adjustOrder}
          onClose={() => {
            setAdjustOrder(null);
            refreshAfterAction();
          }}
          onDone={() => {
            setAdjustOrder(null);
            lockTicket();
            refreshAfterAction();
          }} />
      )}
      {more && canManage && isPendingOrder && !paused && <Modal title={'取货号 #' + order.human_readable_number}
        onClose={() => setMore(false)} className="ticket-more">
        <p>挂起后会继续为顾客留货。要接着收款，请到后台打开「待付款」。</p>
        <button className="block" onClick={finishAndReturn}><Icon name="pause" />挂起，接待下一位</button>
        <button className="danger block" onClick={() => { setMore(false); setConfirmVoid(true); }}>取消订单</button>
      </Modal>}

      {confirmVoid && canManage && isPendingOrder && !paused ? (
        <ConfirmDialog
          title={`取消订单 #${order.human_readable_number}？`}
          message={isFree ? '请先确认还没发放。取消后，预留的商品会放回库存。' : '请先确认没有收到钱。取消后，预留的商品会放回库存。'}
          confirmText="确认取消"
          danger
          busy={busy}
          onConfirm={doVoid}
          onCancel={() => setConfirmVoid(false)}
        />
      ) : null}
    </div>
  );
}

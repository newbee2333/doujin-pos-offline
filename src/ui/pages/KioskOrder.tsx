import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { formatMoney, minorToInput, parseAmountToMinor } from '../../domain/money';
import { newId } from '../../domain/ids';
import { confirmPayment, getOrderDetail, voidOrder } from '../../services/orders';
import { listPaymentMethods, getEventPaymentMethods } from '../../services/events';
import { verifyPin } from '../../services/system';
import { errorMessage, useApp } from '../../store';
import { ConfirmDialog, ErrorBox, PinPad, Spinner, useAsync } from '../components';
import CashTenderControl, { checkTender } from '../CashTenderControl';
import { QrPreview } from './KioskCheckout';
import { acknowledgeOrderPrice } from '../../services/order-pricing';
import type { Order } from '../../domain/types';
import PendingPriceEditor from '../PendingPriceEditor';
import OrderItems, { orderUnits } from '../OrderItems';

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
  const [pinMode, setPinMode] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [methodId, setMethodId] = useState<string>('');
  const [tendered, setTendered] = useState('');
  const lastAutoKeyRef = useRef('');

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
  const ticketStatus = priceBlocked ? 'review' : order?.status;
  useEffect(() => {
    if (ticketStatus && ticketStatus !== 'pending_payment') {
      document.querySelector('.kiosk-order')?.scrollIntoView({ block: 'start' });
    }
  }, [ticketStatus]);
  useEffect(() => {
    if (!isPendingOrder || detail.loading || adjustOrder || busy) return;
    const timer = window.setTimeout(detail.reload, 1500);
    return () => window.clearTimeout(timer);
  }, [id, isPendingOrder, detail.reload, detail.loading, adjustOrder, busy]);

  // 验证只在这张券内生效，离开即结束当次交接。
  useEffect(() => () => {
    useApp.getState().lockStaff();
  }, []);

  const eventId = detail.data?.order.event_id;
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
  const canManage = verified || !needsPin;
  const paused = priceBlocked || refreshing || !!detail.error;

  // 仅在订单/定价版本/金额/支付方式变化时自动回填现金实收，不干扰用户退格清空重输
  const autoKey =
    order && !paused && selectedMethod?.type === 'cash' && order.total_minor > 0
      ? `${order.id}:${order.pricing_version ?? 0}:${order.total_minor}:${selectedMethod.id}`
      : '';
  useEffect(() => {
    if (!autoKey) {
      lastAutoKeyRef.current = '';
      if (order && order.total_minor === 0) setTendered('');
      return;
    }
    if (lastAutoKeyRef.current !== autoKey && order) {
      lastAutoKeyRef.current = autoKey;
      setTendered(minorToInput(order.total_minor, order.currency));
    }
  }, [autoKey, order]);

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
  const amountLabel = completed ? '订单金额' : !isPendingOrder ? '原订单金额'
    : order.pricing_editing ? '原金额' : needsAcknowledgement ? '调整后'
    : paused ? '订单金额' : isFree ? '无需付款' : '应付';
  const canConfirm = canManage && !busy && !paused && (isFree || (!!selectedMethod && !cashInvalid));
  // 仍按下单时的收款方式付款时，沿用订单里保存的名称、说明和收款码。
  const changedMethod = !!methodId && methodId !== planned;
  const methodName = changedMethod ? selectedMethod?.name : order.planned_method_name_snapshot;
  const instruction = changedMethod ? selectedMethod?.instruction : order.planned_instruction_snapshot;
  const qrId = changedMethod
    ? selectedMethod?.type === 'qr_payment' ? selectedMethod.qr_asset_id : null
    : order.planned_qr_asset_id;
  const hasQrImage = !!qrId;
  const showQr = isPendingOrder && !isFree && !paused && hasQrImage;
  const simpleTicket = !isPendingOrder || (!canManage && !pinMode && !priceBlocked && !showQr);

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
    setBusy(true);
    setError(null);
    try {
      await voidOrder(order!.id, '摊主核实未收款', newId());
      setConfirmVoid(false);
      useApp.getState().bumpDataVersion();
      refreshAfterAction();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function finishAndReturn() {
    clearCart();
    lockStaff();
    navigate('/kiosk', { replace: true });
  }

  return (
    <div className="kiosk kiosk-order">
      <div className="kiosk-header">
        <span className="title">领货券</span>
      </div>

      <div className={`content narrow kiosk-order-page${showQr ? ' has-qr' : simpleTicket ? ' simple-ticket' : ''}`}>
        {isPendingOrder && priceBlocked && !adjustOrder && !refreshing && !detail.error && (
          <div className="card ord-price-warning" role="alert">
            <h2>{order.pricing_editing ? '摊主正在改价，请先别付款' : '请核对新金额'}</h2>
            {!order.pricing_editing && <p>{isFree ? '本单无需付款，请核对商品。' : '如果已付款，请向摊主出示付款记录，别重复付款。'}</p>}
            {!order.pricing_editing && (
              <button
                className="primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await acknowledgeOrderPrice(order.id, order.pricing_version ?? 0, 'kiosk');
                    setTendered('');
                    refreshAfterAction();
                  } catch (e) {
                    setError(errorMessage(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                已核对 {formatMoney(order.total_minor, currency)}{!isFree && '，继续付款'}
              </button>
            )}
          </div>
        )}

        <div
          className={`card center ord-no ticket-card${
            completed ? ' is-completed' : isPendingOrder ? '' : ' is-voided'
          }`}
        >
          <div className="ticket-kicker" role="status">
            {order.status === 'completed'
              ? isFree ? '已发放 · 取货号' : '已收款 · 取货号'
              : order.status === 'voided'
                ? '已取消 · 取货号'
                : order.status === 'refunded' ? '已退款 · 取货号'
                : order.status === 'corrected' ? '已撤销 · 取货号'
                : paused ? '核对中 · 取货号' : isFree ? '待发放 · 取货号' : '待付款 · 取货号'}
          </div>
          <div className="order-no">#{order.human_readable_number}</div>
          <div className="ticket-divider" aria-hidden="true" />
          <div className="big-price">
            <span className="small">{amountLabel} </span>{formatMoney(order.total_minor, currency)}
          </div>
          {completed && payment && (
            <div className="ticket-change">
              <span className="badge">{payment.method_name_snapshot}</span>
              {payment.tendered_minor != null && <>
                <span>实收 {formatMoney(payment.tendered_minor, currency)}</span>
                <strong>{payment.change_minor ? `应找零 ${formatMoney(payment.change_minor, currency)}` : '无需找零'}</strong>
              </>}
            </div>
          )}
          {isPendingOrder && !paused && !hasQrImage && !isFree && methodName ? (
            <div className="ticket-method-line">
              <span className="badge">{methodName}</span>
              {instruction ? (
                <span className="small muted">{instruction}</span>
              ) : null}
            </div>
          ) : null}
          {isPendingOrder && !priceBlocked && (
            <div className="small muted" style={{ marginTop: 6 }}>
              {detail.error ? '暂时无法核对订单，请先别付款。'
                : refreshing ? '正在更新订单…'
                : isFree ? '请向摊主出示领货券。'
                : hasQrImage ? '请扫码付款，再让摊主确认到账。' : '请向摊主付款并出示领货券。'}
            </div>
          )}
        </div>

        {showQr ? (
          <div className="card ord-qr">
            <h2>{methodName ?? '付款'}</h2>
            <QrPreview assetId={qrId ?? null} />
            {instruction ? (
              <p className="small muted">{instruction}</p>
            ) : null}
          </div>
        ) : null}

        <div className="card ord-items">
          <div className="section-heading">
            <h2>商品明细</h2>
            <span className="small muted">{orderUnits(items)}</span>
          </div>
          <OrderItems order={order} items={items} />
        </div>

        <div className="ord-err">
          <ErrorBox message={detail.error ?? error} />
          {detail.error && <button onClick={detail.reload}>重新核对订单</button>}
        </div>

        {order.status === 'pending_payment' ? (
          (!canManage || pinMode) ? (
            <div className="card ord-staff ord-staff-sep">
              {pinMode ? (
                <PinPad
                  hint="后台密码"
                  error={pinError}
                  onCancel={() => { setPinMode(false); setPinError(null); setMethodId(''); }}
                  onSubmit={async (pin) => {
                    if (await verifyPin(pin)) {
                      setPinMode(false);
                      setPinError(null);
                      setVerified(true);
                    } else setPinError('后台密码不正确');
                  }}
                />
              ) : (
                <button className="primary block" onClick={() => setPinMode(true)}>
                  请摊主处理
                </button>
              )}
            </div>
          ) : (
            <div className="card ord-staff ord-staff-sep">
              <div className="row">
                <h2>摊主处理</h2>
                <span className="spacer" />
                {verified && <button className="small ghost" disabled={busy} onClick={() => {
                  setVerified(false);
                  setPinError(null);
                  setMethodId('');
                  setTendered(plannedMethod?.type === 'cash' ? minorToInput(order.total_minor, currency) : '');
                  lastAutoKeyRef.current = '';
                }}>收起并锁定</button>}
                <button
                  className="small"
                  disabled={busy || refreshing || !!detail.error || (needsAcknowledgement && !order.pricing_editing)}
                  onClick={() => {
                    if (verified) setAdjustOrder(order);
                    else setPinMode(true);
                  }}
                >
                  {order.pricing_editing ? '继续调价' : '改应收'}
                </button>
              </div>
              {adjustOrder?.id === order.id && (
                <PendingPriceEditor
                  order={adjustOrder}
                  onClose={() => {
                    setAdjustOrder(null);
                    refreshAfterAction();
                  }}
                  onDone={() => {
                    setAdjustOrder(null);
                    setTendered('');
                    refreshAfterAction();
                  }}
                />
              )}
              {order.total_minor > 0 ? (
                <div className="col">
                  <label className="field">
                    <span>实际收款方式</span>
                    <select value={selectedMethodId} disabled={busy || paused} onChange={e => {
                      const next = e.target.value;
                      setError(null);
                      setMethodId(next);
                      if (!verified && allMethods.data?.find(m => m.id === next)?.confirm_requires_pin !== 0) setPinMode(true);
                    }}>
                      {!selectedMethodId && <option value="">请选择实际收款方式</option>}
                      {planned && !(methods.data ?? []).some((m) => m.id === planned) ? (
                        <option value={planned}>
                          {order.planned_method_name_snapshot ?? '下单时的付款方式'}（已停用）
                        </option>
                      ) : null}
                      {(methods.data ?? []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedMethod?.type === 'cash' ? (
                    <CashTenderControl
                      totalMinor={order.total_minor}
                      currency={currency}
                      value={tendered}
                      disabled={busy || paused}
                      onChange={(next) => { setError(null); setTendered(next); }}
                    />
                  ) : null}
                </div>
              ) : null}

              <ErrorBox message={methods.error ?? allMethods.error} />
              <div className="ticket-actions">
                <button className="primary" onClick={doConfirm} disabled={!canConfirm}>
                  {busy ? <span className="spinner" /> : null}
                  {order.total_minor > 0 ? '确认已收款' : '确认发放'}
                </button>
                <button className="danger" onClick={() => setConfirmVoid(true)} disabled={busy}>
                  取消订单
                </button>
                <button onClick={finishAndReturn} disabled={busy}>
                  挂起，接待下一位
                </button>
              </div>
            </div>
          )
        ) : null}

        {order.status !== 'pending_payment' ? (
          <button className="primary block ord-staff" style={{ minHeight: 54 }} onClick={finishAndReturn}>
            {order.status === 'completed' ? '完成并返回菜单' : '返回游客菜单'}
          </button>
        ) : null}
      </div>

      {confirmVoid ? (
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

import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { confirmPayment, getOrderDetail, listOrderSummaries, voidOrder, type OrderDetail, type OrderSummary } from '../../services/orders';
import { getEvent, getEventPaymentMethods, listPaymentMethods } from '../../services/events';
import { counterAmount, formatMoney, parseAmountToMinor } from '../../domain/money';
import { newId } from '../../domain/ids';
import { errorMessage, useApp } from '../../store';
import { ConfirmDialog, ErrorBox, Spinner, useAsync } from '../components';
import { checkTender } from '../CashTenderControl';
import type { Order, Payment } from '../../domain/types';
import PendingPriceEditor from '../PendingPriceEditor';
import { acknowledgeOrderPrice } from '../../services/order-pricing';
import { OrderPanel, orderUnits } from '../OrderItems';
import { Collect, Collected } from '../Collection';
import { NoEvent } from '../Workspace';
import { confirmEnterKiosk } from '../kiosk-entry';
import { Icon } from '../Icon';

type Receipt = {
  order: Order;
  cancelled?: boolean;
  items: OrderDetail['items'];
  payment?: Pick<Payment, 'method_name_snapshot' | 'tendered_minor' | 'change_minor'>;
};

function toQueue(orders: OrderSummary[]): OrderSummary[] {
  return [...orders].reverse();
}

function clockOf(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function waitedMinutes(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
}

export default function StaffPendingPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [ticket, setTicket] = useState<Order | null>(null);
  const [allowNext, setAllowNext] = useState(false);
  const eventId = useApp((s) => s.currentEventId);
  const bumpDataVersion = useApp((s) => s.bumpDataVersion);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState('');
  const [tendered, setTendered] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('order'));
  const [adjustOrder, setAdjustOrder] = useState<Order | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Order | null>(null);

  const event = useAsync(() => eventId ? getEvent(eventId) : Promise.resolve(null), [eventId]);
  const orders = useAsync(
    () => (eventId ? listOrderSummaries({ eventId, status: 'pending_payment', limit: null }) : Promise.resolve([])),
    [eventId]
  );

  // 切回页面或窗口重新聚焦时自动刷新待付款队列，避免忘记点刷新漏单
  useEffect(() => {
    const onResume = () => {
      if (document.visibilityState === 'visible') orders.reload();
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [orders.reload]);
  const methods = useAsync(
    () => (eventId ? getEventPaymentMethods(eventId) : Promise.resolve([])),
    [eventId]
  );
  const allMethods = useAsync(() => listPaymentMethods(), []);
  const queue = useMemo(
    () => toQueue(orders.data ?? []).filter(o => o.id !== receipt?.order.id),
    [orders.data, receipt]
  );
  const keyword = search.trim().normalize('NFKC').toLowerCase();
  const matches = useMemo(() => {
    if (!keyword) return queue;
    const pickup = keyword.match(/^#\s*(\d+)$/);
    if (pickup) return queue.filter(o => o.human_readable_number === Number(pickup[1]));
    // 纯数字也可能是商品编号。与取货号重合时列出两笔，交给摊主选择。
    const numeric = /^\d+$/.test(keyword);
    return queue.filter(o => {
      const skus = o.item_skus.normalize('NFKC').toLowerCase();
      if (numeric) return o.human_readable_number === Number(keyword) || skus.split('\n').includes(keyword);
      return skus.includes(keyword) || o.item_summary.normalize('NFKC').toLowerCase().includes(keyword);
    });
  }, [queue, keyword]);

  // 只在首次打开时自动选最早一笔。处理完、指定订单失效时都不能直接切到另一笔可收款的订单。
  const selected = receipt ? null : selectedId
    ? matches.find(o => o.id === selectedId) ?? null
    : !keyword || matches.length === 1 ? matches[0] ?? null : null;
  const detail = useAsync(
    () => selected ? getOrderDetail(selected.id) : Promise.resolve(null),
    [selected?.id, selected?.pricing_version]
  );
  const currentDetail = detail.data?.order.id === selected?.id &&
    detail.data?.order.pricing_version === selected?.pricing_version ? detail.data : null;

  const methodId = method || selected?.planned_payment_method_id || '';
  const selectedMethod = allMethods.data?.find(x => x.id === methodId);
  const cashInvalid = selected && selected.total_minor > 0 && selectedMethod?.type === 'cash' &&
    !checkTender(tendered, selected.total_minor, selected.currency).valid;
  const locked = !!busyId || orders.loading || !!orders.error || !!detail.error || !currentDetail;
  const needsAck = selected && (selected.customer_ack_version ?? 0) !== (selected.pricing_version ?? 0);
  const active = receipt?.order ?? selected;

  // 切单、调价或更换收款方式时，重新核对手里拿到的现金。
  useLayoutEffect(() => {
    setMethod('');
    setTendered('');
    setError(null);
  }, [selected?.id, selected?.pricing_version, selected?.total_minor]);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setAllowNext(true), 550);
    return () => {
      window.clearTimeout(timer);
      useApp.getState().clearPacked(receipt.order.id);
    };
  }, [receipt]);

  function choose(id: string | null) {
    setReceipt(null);
    setAllowNext(false);
    setError(null);
    setSelectedId(id);
  }

  function showTicket(order: Order) {
    const state = useApp.getState();
    state.lockStaff();
    state.clearCart();
    state.setCurrentOrder(order.id);
    navigate(`/kiosk/order/${order.id}`);
  }

  useEffect(() => {
    if (selected) {
      document.querySelector('.queue-item.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [selected?.id]);

  async function confirm(o: Order) {
    setBusyId(o.id);
    setError(null);
    try {
      const isPaid = o.total_minor > 0;
      const m = isPaid ? allMethods.data?.find((x) => x.id === methodId) : null;
      const tenderedMinor =
        isPaid && m?.type === 'cash' ? parseAmountToMinor(tendered, o.currency) : null;
      await confirmPayment({
        orderId: o.id,
        paymentMethodId: isPaid ? methodId || null : null,
        tenderedMinor,
        expectedPricingVersion: o.pricing_version ?? 0,
        operationId: newId()
      });
      setReceipt({
        order: o, items: currentDetail?.items ?? [],
        payment: m ? {
          method_name_snapshot: m.name, tendered_minor: tenderedMinor,
          change_minor: tenderedMinor == null ? null : tenderedMinor - o.total_minor
        } : undefined
      });
      setSearch('');
      bumpDataVersion();
      orders.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  }

  async function doCancel(o: Order) {
    setBusyId(o.id);
    setError(null);
    try {
      await voidOrder(o.id, '摊主核实未收款', newId());
      useApp.getState().clearPacked(o.id);
      setReceipt({ order: o, cancelled: true, items: [] });
      setSearch('');
      bumpDataVersion();
      orders.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCancelTarget(null);
      setBusyId(null);
    }
  }

  if (!eventId) return <NoEvent />;
  if (orders.loading && !orders.data) {
    return (
      <div className="center-page">
        <Spinner label="读取待付款订单…" />
      </div>
    );
  }

  return (
    <div className="page pending-page">
      {adjustOrder && (
        <PendingPriceEditor
          order={adjustOrder}
          onClose={() => {
            setAdjustOrder(null);
            orders.reload();
          }}
          onDone={() => {
            setTendered('');
            setAdjustOrder(null);
            orders.reload();
          }}
        />
      )}

      {cancelTarget ? (
        <ConfirmDialog
          title={`取消订单 #${cancelTarget.human_readable_number}？`}
          message={cancelTarget.total_minor ? '请先确认没有收到钱。取消后，预留的商品会放回库存。' : '请先确认还没发放。取消后，预留的商品会放回库存。'}
          confirmText="确认取消"
          danger
          busy={busyId === cancelTarget.id}
          onConfirm={() => void doCancel(cancelTarget)}
          onCancel={() => setCancelTarget(null)}
        />
      ) : null}

      {ticket && (
        <ConfirmDialog title={'向顾客出示 #' + ticket.human_readable_number + ' 的领货券？'}
          message={'出示时会锁定后台。' + (useApp.getState().cart.length ? '当前购物车会清空。' : '')}
          confirmText="锁定并出示" onCancel={() => setTicket(null)} onConfirm={() => showTicket(ticket)} />
      )}
      <div className="page-head">
        <h1>待付款</h1>
        {queue.length ? <span className="badge accent">{queue.length} 笔等待处理</span> : null}
        <span className="spacer" />
        <button className="small" onClick={orders.reload} disabled={orders.loading}>
          <Icon name="refresh" size={17} />刷新
        </button>
      </div>

      <ErrorBox message={orders.error ?? methods.error ?? allMethods.error} />

      {!queue.length && !receipt && !orders.loading && !orders.error ? (
        <div className="empty-action">
          <Icon name="checked" size={38} />
          <h2>没有待付款的订单</h2>
          {event.data?.status === 'active' ? (
            <button className="primary" onClick={() => confirmEnterKiosk(navigate)}>进入游客菜单<Icon name="arrow" /></button>
          ) : <button onClick={() => navigate('/staff/orders')}>查看订单</button>}
        </div>
      ) : (
        <div className={'queue-layout' + (!queue.length ? ' receipt-only' : '')}>
          {!!queue.length && <section className="queue-list" aria-label="待付款订单">
            <div className="queue-find">
              <input type="search" aria-label="查找待付款订单" placeholder="取货号、商品名或编号"
                value={search} disabled={!!busyId || (!!receipt && !allowNext)}
                onChange={e => { setSearch(e.target.value); choose(null); }} />
              <span>{keyword ? matches.length + ' 笔匹配' : '最早在前'}</span>
            </div>
            <div className="queue">
              {!matches.length && <button onClick={() => setSearch('')}>清空搜索</button>}
              {matches.map(o => (
                <button key={o.id} type="button"
                  className={'queue-item' + (o.id === selected?.id ? ' active' : '')}
                  onClick={() => choose(o.id)} disabled={!!busyId || (!!receipt && !allowNext)}
                  aria-pressed={o.id === selected?.id}>
                  <span className="queue-no">#{o.human_readable_number}</span>
                  <span className="queue-amt">{counterAmount(o.total_minor, o.currency)}</span>
                  <span className="queue-meta">
                    {clockOf(o.created_at)} · {o.total_minor === 0 ? '零元发放' : o.payment_method_name}
                    {o.pricing_editing ? ' · 调价中' : o.customer_ack_version !== o.pricing_version ? ' · 待核价' : ''}
                  </span>
                  {o.item_summary && <span className="queue-summary">{o.item_summary}</span>}
                </button>
              ))}
            </div>
          </section>}

          {active ? (
            <section className="queue-detail" key={active.id}>
              <div className="queue-detail-head">
                <strong>取货号 #{active.human_readable_number}</strong>
                {receipt ? <span className="badge" role="status">{receipt.cancelled ? '已取消' : active.total_minor ? '已收款' : '已发放'}</span> :
                  <PendingMeta order={active} items={currentDetail?.items ?? []} />}
                {!receipt && <button className="small" disabled={locked} onClick={() => setTicket(active)}>出示领货券</button>}
              </div>
              {active.note && <div className="notice info">备注：{active.note}</div>}
              {receipt?.cancelled ? (
                <div className="empty-action queue-outcome">
                  <h2>订单已取消，商品已放回库存</h2>
                  <button disabled={!allowNext || orders.loading || !!orders.error} onClick={() => choose(queue[0]?.id ?? null)}>
                    {queue.length ? '核对下一笔 #' + queue[0].human_readable_number : '完成'}
                  </button>
                </div>
              ) : !receipt && detail.error ? (
                <div><ErrorBox message={detail.error} /><button onClick={detail.reload}>重试读取明细</button></div>
              ) : !receipt && !currentDetail ? <Spinner label="读取明细…" /> : (
                <div className="queue-work">
                  <OrderPanel order={active} items={receipt?.items ?? currentDetail?.items ?? []} staff />
                  <div className="queue-counter">
                    {receipt ? <>
                      <Collected order={active} payment={receipt.payment} />
                      <div className="counter-actions">
                        <button className="primary ticket-go staff-go"
                          disabled={!allowNext || orders.loading || !!orders.error}
                          onClick={() => choose(queue[0]?.id ?? null)}>
                          {queue.length ? '已交货，核对下一笔 #' + queue[0].human_readable_number : '已交货，完成'}
                        </button>
                      </div>
                    </> : selected && <>
                      {selected.pricing_editing || needsAck ? (
                        <div className="notice warn">
                          <h2>{formatMoney(selected.total_minor, selected.currency)}</h2>
                          {selected.pricing_editing ? <>
                            <p>调价中，收款已暂停。</p>
                            <button disabled={locked} onClick={() => setAdjustOrder(selected)}>继续调价</button>
                          </> : <>
                            <p>请顾客核对新的应付金额。</p>
                            <button disabled={locked} onClick={async () => {
                              setError(null);
                              setBusyId(selected.id);
                              try {
                                await acknowledgeOrderPrice(selected.id, selected.pricing_version ?? 0, 'staff');
                                orders.reload();
                              } catch (e) {
                                setError(errorMessage(e));
                              } finally {
                                setBusyId(null);
                              }
                            }}>顾客已核对新金额</button>
                          </>}
                        </div>
                      ) : (
                        <Collect order={selected} methods={methods.data ?? []} selected={selectedMethod}
                          changeMethod={id => { setError(null); if (id !== methodId) setTendered(''); setMethod(id); }}
                          tendered={tendered} onTender={value => { setTendered(value); setError(null); }}
                          disabled={locked} onEdit={() => setAdjustOrder(selected)} />
                      )}
                      <div className="counter-actions">
                        <ErrorBox message={error} />
                        <button className="primary ticket-go staff-go"
                          disabled={locked || !!cashInvalid || !!selected.pricing_editing || !!needsAck ||
                            (selected.total_minor > 0 && !selectedMethod)}
                          onClick={() => confirm(selected)}>
                          {busyId === selected.id && <span className="spinner" />}
                          {selected.total_minor > 0 ? '确认已收款' : '确认已发放'}
                        </button>
                        <button className="ghost cancel-order" disabled={locked} onClick={() => setCancelTarget(selected)}>
                          取消订单
                        </button>
                      </div>
                    </>}
                  </div>
                </div>
              )}
            </section>
          ) : (
            <div className="empty-action queue-outcome">
              <p>{selectedId ? '这笔订单已处理或不在本场，请重新选择。' : !matches.length ? '没找到匹配的订单。' : '请选择要核对的订单。'}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PendingMeta({ order, items }: { order: Order; items: OrderDetail['items'] }) {
  const [waited, setWaited] = useState(() => waitedMinutes(order.created_at));
  useEffect(() => {
    const id = window.setInterval(() => setWaited(waitedMinutes(order.created_at)), 30000);
    return () => window.clearInterval(id);
  }, [order.created_at]);

  return (
    <span className="small muted">
      {order.source === 'kiosk' ? '顾客下单' : '摊主开单'} · {clockOf(order.created_at)}
      {!!items.length && ' · ' + orderUnits(items)} · {waited ? '等待 ' + waited + ' 分钟' : '刚刚下单'}
    </span>
  );
}

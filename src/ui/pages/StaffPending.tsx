import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { confirmPayment, getOrderDetail, listOrderSummaries, voidOrder, type OrderSummary } from '../../services/orders';
import { getEventPaymentMethods, listPaymentMethods } from '../../services/events';
import { formatMoney, minorToInput, parseAmountToMinor } from '../../domain/money';
import { newId } from '../../domain/ids';
import { errorMessage, useApp } from '../../store';
import { ConfirmDialog, ErrorBox, Spinner, useAsync } from '../components';
import CashTenderControl, { checkTender } from '../CashTenderControl';
import type { Order, OrderItem } from '../../domain/types';
import PendingPriceEditor from '../PendingPriceEditor';
import { acknowledgeOrderPrice } from '../../services/order-pricing';
import { PriceSummary } from '../Pricing';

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
  const [receipt, setReceipt] = useState<{ id: string; message: string; change?: string } | null>(null);
  const eventId = useApp((s) => s.currentEventId);
  const bumpDataVersion = useApp((s) => s.bumpDataVersion);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [methodFor, setMethodFor] = useState<Record<string, string>>({});
  const [tenderedFor, setTenderedFor] = useState<Record<string, string>>({});
  const lastAutoKeyFor = useRef<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('order'));
  const [adjustOrder, setAdjustOrder] = useState<Order | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Order | null>(null);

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
    () => toQueue(orders.data ?? []).filter(o => o.id !== receipt?.id),
    [orders.data, receipt]
  );
  const keyword = search.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!keyword) return queue;
    const number = keyword.replace(/^[#＃]\s*/, '');
    return queue.filter(o => /^\d+$/.test(number)
      ? o.human_readable_number === Number(number)
      : o.item_summary.toLowerCase().includes(keyword));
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

  function choose(id: string) {
    setReceipt(null);
    setError(null);
    setSelectedId(id);
  }

  function showTicket(order: Order) {
    const state = useApp.getState();
    const warning = state.cart.length ? '当前购物车会清空。' : '';
    if (!window.confirm(`出示 #${order.human_readable_number} 的领货券并锁定后台？${warning}`)) return;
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

  useEffect(() => {
    if (!orders.data || !allMethods.data) return;
    const cashIds = new Set(allMethods.data.filter((m) => m.type === 'cash').map((m) => m.id));
    const updates: Record<string, string> = {};
    const activeIds = new Set<string>();
    for (const o of orders.data) {
      activeIds.add(o.id);
      const methodId = methodFor[o.id] ?? o.planned_payment_method_id ?? '';
      const isCash = cashIds.has(methodId) && o.total_minor > 0;
      const autoKey = isCash ? `${o.pricing_version ?? 0}:${o.total_minor}:${methodId}` : '';
      if (!autoKey) {
        delete lastAutoKeyFor.current[o.id];
        continue;
      }
      if (lastAutoKeyFor.current[o.id] !== autoKey) {
        lastAutoKeyFor.current[o.id] = autoKey;
        updates[o.id] = minorToInput(o.total_minor, o.currency);
      }
    }
    for (const id of Object.keys(lastAutoKeyFor.current)) {
      if (!activeIds.has(id)) delete lastAutoKeyFor.current[id];
    }
    if (Object.keys(updates).length) {
      setTenderedFor((prev) => ({ ...prev, ...updates }));
    }
  }, [orders.data, allMethods.data, methodFor]);

  async function confirm(o: Order) {
    setBusyId(o.id);
    setError(null);
    try {
      const isPaid = o.total_minor > 0;
      const methodId = isPaid ? (methodFor[o.id] ?? o.planned_payment_method_id ?? '') : '';
      const m = isPaid ? allMethods.data?.find((x) => x.id === methodId) : null;
      const tenderedMinor =
        isPaid && m?.type === 'cash' ? parseAmountToMinor(tenderedFor[o.id] ?? '', o.currency) : null;
      await confirmPayment({
        orderId: o.id,
        paymentMethodId: isPaid ? methodId || null : null,
        tenderedMinor,
        expectedPricingVersion: o.pricing_version ?? 0,
        operationId: newId()
      });
      const change = tenderedMinor === null ? 0 : tenderedMinor - o.total_minor;
      setReceipt({
        id: o.id,
        message: `#${o.human_readable_number} ${isPaid ? `已收款 · ${m?.name} ${formatMoney(o.total_minor, o.currency)}` : '已发放'}`,
        change: change > 0 ? formatMoney(change, o.currency) : undefined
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
      setCancelTarget(null);
      setReceipt({ id: o.id, message: `#${o.human_readable_number} 已取消，商品已放回库存` });
      setSearch('');
      bumpDataVersion();
      orders.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  }

  if (!eventId) return <ErrorBox message="请先选择展会" />;
  if (orders.loading && !orders.data) {
    return (
      <div className="center-page">
        <Spinner label="读取待付款订单…" />
      </div>
    );
  }

  const selectedMethodId = selected
    ? methodFor[selected.id] ?? selected.planned_payment_method_id ?? ''
    : '';
  const selectedMethod = allMethods.data?.find((x) => x.id === selectedMethodId);
  const cashInvalid = selected && selected.total_minor > 0 && selectedMethod?.type === 'cash' &&
    !checkTender(tenderedFor[selected.id] ?? '', selected.total_minor, selected.currency).valid;
  const locked = !!busyId || orders.loading || !!orders.error || !!detail.error || !currentDetail;
  const result = receipt && (
    <div className="queue-receipt" role="status">
      <strong>{receipt.message}</strong>
      {receipt.change && <div className="big-price">应找零 {receipt.change}</div>}
      {queue.length > 0 && (
        <button className="primary" disabled={orders.loading || !!orders.error} onClick={() => choose(queue[0].id)}>
          核对下一笔 #{queue[0].human_readable_number}
        </button>
      )}
    </div>
  );

  return (
    <div className="page page-cols">
      {adjustOrder && (
        <PendingPriceEditor
          order={adjustOrder}
          onClose={() => {
            setAdjustOrder(null);
            orders.reload();
          }}
          onDone={() => {
            setTenderedFor((previous) => {
              const next = { ...previous };
              delete next[adjustOrder.id];
              return next;
            });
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

      <div className="page-head">
        <h1>待付款</h1>
        {queue.length ? <span className="badge accent">{queue.length} 笔等待处理</span> : null}
        <span className="spacer" />
        <button className="small" onClick={orders.reload} disabled={orders.loading}>
          刷新
        </button>
      </div>

      <ErrorBox message={orders.error ?? methods.error ?? allMethods.error} />

      {!queue.length ? (
        <>
          {result}
          {!orders.loading && !orders.error && <div className="notice ok">当前没有待付款订单。</div>}
        </>
      ) : (
        <div className="cols-side queue-layout">
          <div className="side-panel queue-list">
            <div className="side-panel-head">
              <input
                type="search"
                aria-label="查找待付款订单"
                placeholder="取货号、商品名或编号"
                value={search}
                disabled={!!busyId}
                onChange={e => {
                  setSearch(e.target.value);
                  setSelectedId(null);
                  setReceipt(null);
                  setError(null);
                }}
              />
              <span className="tiny muted nowrap">{keyword ? `${matches.length} 笔匹配` : '最早在前'}</span>
            </div>
            <div className="side-panel-body">
              <div className="queue">
                {!matches.length && (
                  <button onClick={() => setSearch('')}>清空搜索</button>
                )}
                {matches.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    className={`queue-item ${o.id === selected?.id ? 'active' : ''}`}
                    onClick={() => choose(o.id)}
                    disabled={!!busyId}
                    aria-pressed={o.id === selected?.id}
                  >
                    <div>
                      <div className="queue-no">#{o.human_readable_number}</div>
                      <div className="queue-meta">
                        {clockOf(o.created_at)} · {o.total_minor === 0 ? '零元发放' : o.payment_method_name}
                      </div>
                      {o.item_summary ? <div className="queue-summary">{o.item_summary}</div> : null}
                    </div>
                    <span className="queue-amt">{formatMoney(o.total_minor, o.currency)}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {selected ? (
            <div className="side-panel queue-detail" key={selected.id}>
              <div className="side-panel-head">
                <span className="strong total-price">#{selected.human_readable_number}</span>
                <span className="badge warn">{selected.total_minor > 0 ? '待付款' : '待发放'}</span>
                <span className="spacer" />
                <span className="big-price total-price">{formatMoney(selected.total_minor, selected.currency)}</span>
              </div>

              <div className="side-panel-body">
                {detail.error ? (
                  <><ErrorBox message={detail.error} /><button onClick={detail.reload}>重试读取明细</button></>
                ) : currentDetail ? (
                  <PendingDetail order={selected} items={currentDetail.items} />
                ) : <Spinner label="读取明细…" />}
                <div className="queue-tools">
                  <button className="small" disabled={locked} onClick={() => showTicket(selected)}>出示领货券</button>
                  <button className="small" disabled={locked} onClick={() => setAdjustOrder(selected)}>
                    {selected.pricing_editing ? '继续调价' : '改应收'}
                  </button>
                </div>
                {selected.pricing_editing ? (
                  <div className="notice warn">请先保存或取消调价。</div>
                ) : (selected.customer_ack_version ?? 0) !== (selected.pricing_version ?? 0) ? (
                  <div className="notice warn">
                    <p>请顾客核对新的应付金额。</p>
                    <button
                      disabled={locked}
                      onClick={async () => {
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
                      }}
                    >
                      顾客已核对新金额
                    </button>
                  </div>
                ) : null}
                {selected.total_minor > 0 ? (
                  <>
                    <div className="field-label">实际收款方式</div>
                    <div className="seg">
                      {selectedMethod && methods.data && !methods.data.some(pm => pm.id === selectedMethod.id) && (
                        <button type="button" className="seg-item active" aria-pressed="true" disabled>
                          {selectedMethod.name}（已停用）
                        </button>
                      )}
                      {(methods.data ?? []).map((pm) => (
                        <button
                          key={pm.id}
                          type="button"
                          className={`seg-item ${selectedMethodId === pm.id ? 'active' : ''}`}
                          aria-pressed={selectedMethodId === pm.id}
                          disabled={!!busyId}
                          onClick={() => { setError(null); setMethodFor({ ...methodFor, [selected.id]: pm.id }); }}
                        >
                          {pm.name}
                        </button>
                      ))}
                    </div>
                    {selectedMethod?.type === 'cash' ? (
                      <CashTenderControl
                        totalMinor={selected.total_minor}
                        currency={selected.currency}
                        value={tenderedFor[selected.id] ?? ''}
                        disabled={busyId === selected.id}
                        onChange={(next) => setTenderedFor({ ...tenderedFor, [selected.id]: next })}
                      />
                    ) : null}
                  </>
                ) : null}

              </div>
              <div className="side-panel-foot">
                <ErrorBox message={error} />
                <div className="row">
                  <button
                    className="primary"
                    style={{ flex: 1, minHeight: 52 }}
                    disabled={
                      locked || !!cashInvalid ||
                      !!selected.pricing_editing ||
                      (selected.customer_ack_version ?? 0) !== (selected.pricing_version ?? 0) ||
                      (selected.total_minor > 0 && !selectedMethod)
                    }
                    onClick={() => confirm(selected)}
                  >
                    {busyId === selected.id ? <span className="spinner" /> : null}
                    {selected.total_minor > 0 ? '确认已收款' : '确认发放'}
                  </button>
                  <button
                    className="danger"
                    style={{ minHeight: 52 }}
                    disabled={locked}
                    onClick={() => setCancelTarget(selected)}
                  >
                    取消订单
                  </button>
                </div>

                <p className="tiny muted" style={{ margin: 0 }}>
                  {selected.total_minor ? '请核对到账金额后再确认。' : '发放商品后再确认。'}
                </p>
              </div>
            </div>
          ) : (
            <div className="side-panel queue-outcome">
              {result ?? <p className="muted">{selectedId ? '这笔订单已处理或不在本场，请重新选择。' : '请选择要核对的订单。'}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PendingDetail({ order, items }: { order: Order; items: OrderItem[] }) {
  const currency = order.currency;
  const units = items.reduce((a, it) => a + it.quantity, 0);
  const [waited, setWaited] = useState(() => waitedMinutes(order.created_at));
  useEffect(() => {
    const id = window.setInterval(() => setWaited(waitedMinutes(order.created_at)), 30000);
    return () => window.clearInterval(id);
  }, [order.created_at]);

  return (
    <>
      <p className="small muted" style={{ marginTop: 0 }}>
        {order.source === 'kiosk' ? '顾客下单' : '摊主开单'} · {clockOf(order.created_at)}
        {items.length ? ` · 共 ${units} 件` : ''} · {waited ? `等待 ${waited} 分钟` : '刚刚下单'}
      </p>

      {items.map((it) => (
        <div key={it.id} className="pos-line">
          <div className="pos-line-main">
            <div className="pos-line-name">
              {it.product_name_snapshot}{it.variant_name_snapshot !== '默认规格' && ` · ${it.variant_name_snapshot}`}
            </div>
            <div className="pos-line-sub">
              {formatMoney(it.unit_price_minor, currency)} × {it.quantity}
            </div>
          </div>
          <div className="pos-line-amt">{formatMoney(it.net_minor ?? it.subtotal_minor, currency)}</div>
        </div>
      ))}

      <PriceSummary quote={order.pricing_json ? JSON.parse(order.pricing_json) : null} currency={currency} />
      {order.note ? <div className="notice info">备注：{order.note}</div> : null}
    </>
  );
}

import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { correctOrder, getOrderDetail, listOrderSummaries, recordRefund } from '../../services/orders';
import { getEvent, listPaymentMethods } from '../../services/events';
import { formatMoney } from '../../domain/money';
import { newId } from '../../domain/ids';
import { errorMessage, useApp } from '../../store';
import { ErrorBox, Field, Modal, Spinner, useAsync } from '../components';
import { ORDER_STATUS_LABEL as STATUS_LABEL, orderStatusClass } from '../order-status';
import { confirmEnterKiosk } from '../kiosk-entry';
import { PriceSummary } from '../Pricing';

const PAGE_SIZE = 100;

/** 结束日期含当天，按设备所在时区计算下一天的零点。 */
function localMidnight(date: string, nextDay = false) {
  if (!date) return undefined;
  const time = new Date(`${date}T00:00:00`);
  if (nextDay) time.setDate(time.getDate() + 1);
  return time.toISOString();
}

export default function StaffOrdersPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const eventId = useApp(s => s.currentEventId);
  const [status, setStatus] = useState('');
  const [keyword, setKeyword] = useState('');
  const [source, setSource] = useState('');
  const [methodId, setMethodId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const detailId = params.get('order');
  const event = useAsync(() => eventId ? getEvent(eventId) : Promise.resolve(null), [eventId]);
  const methods = useAsync(() => listPaymentMethods(), []);
  const invalidDateRange = dateFrom && dateTo && dateFrom > dateTo;
  useEffect(() => setLimit(PAGE_SIZE), [eventId, status, source, methodId, keyword, dateFrom, dateTo]);
  const orders = useAsync(() => eventId && !invalidDateRange ? listOrderSummaries({
    eventId, status: status || undefined, limit: limit + 1,
    source: (source || undefined) as 'kiosk' | 'staff' | undefined,
    keyword: keyword.trim() || undefined, paymentMethodId: methodId || undefined,
    from: localMidnight(dateFrom), to: localMidnight(dateTo, true)
  }) : Promise.resolve([]), [eventId, status, source, methodId, keyword, dateFrom, dateTo, limit]);
  const filtered = !!(status || source || methodId || dateFrom || dateTo || keyword);
  const rows = orders.data?.slice(0, limit) ?? [];
  const hasMore = (orders.data?.length ?? 0) > limit;
  function clearFilters() {
    setStatus(''); setSource(''); setMethodId(''); setDateFrom(''); setDateTo(''); setKeyword('');
  }
  function showOrder(id: string | null) {
    const next = new URLSearchParams(params);
    if (id) next.set('order', id);
    else next.delete('order');
    setParams(next, { replace: true });
  }
  if (!eventId) return <ErrorBox message="请先选择展会" />;
  return <div className="page orders-page">
    <div className="page-head"><h1>订单</h1><span className="small muted">{event.data?.name}</span></div>
    <div className="orders-toolbar">
      <div className="order-status-filters" role="group" aria-label="订单状态">
        {[['', '全部'], ...Object.entries(STATUS_LABEL)].map(([value, label]) => (
          <button key={value} type="button" className={status === value ? 'primary' : ''} aria-pressed={status === value} onClick={() => setStatus(value)}>{label}</button>
        ))}
      </div>
      <input type="search" aria-label="搜索订单" placeholder="取货号（如 #23）、商品名或编号" value={keyword} onChange={e => setKeyword(e.target.value)} />
      <details className="order-advanced">
        <summary>更多筛选{source || methodId || dateFrom || dateTo ? ' · 已设置' : ''}</summary>
        <div className="grid cols-2">
          <Field label="订单来源"><select value={source} onChange={e => setSource(e.target.value)}><option value="">全部来源</option><option value="kiosk">顾客下单</option><option value="staff">摊主开单</option></select></Field>
          <Field label="支付方式"><select value={methodId} onChange={e => setMethodId(e.target.value)}><option value="">全部支付方式</option>{methods.data?.map(method => <option value={method.id} key={method.id}>{method.name}</option>)}</select></Field>
          <Field label="开始日期"><input type="date" max={dateTo || undefined} value={dateFrom} onChange={e => setDateFrom(e.target.value)} /></Field>
          <Field label="结束日期（含当天）"><input type="date" min={dateFrom || undefined} value={dateTo} onChange={e => setDateTo(e.target.value)} /></Field>
        </div>
        <p className="tiny muted">日期按本机时间计算。</p>
        <ErrorBox message={methods.error} />
      </details>
    </div>
    <div className="section-heading order-results-heading">
      <span className="small muted" role="status">{orders.loading ? '正在查找…' : hasMore ? `已显示最近 ${limit} 笔` : `共 ${rows.length} 笔`}</span>
      {filtered && <button className="small ghost" onClick={clearFilters}>清空筛选</button>}
    </div>
    {invalidDateRange ? <ErrorBox message="结束日期不能早于开始日期" /> :
      orders.error ? <><ErrorBox message={orders.error} /><button onClick={orders.reload}>重新加载</button></> :
      orders.loading && !rows.length ? <Spinner label="正在查找订单…" /> :
      !rows.length ? <div className="empty-panel">
        <h2>{filtered ? '没有匹配的订单' : '本场还没有订单'}</h2>
        {filtered && <p className="muted">请检查取货号、商品名或筛选条件。</p>}
        {!filtered && event.data?.status === 'active' && <button onClick={() => confirmEnterKiosk(navigate)}>进入游客菜单</button>}
      </div> : <>
        <div className="order-list" aria-busy={orders.loading}>
          {rows.map(order => <article className="order-list-row" key={order.id} aria-label={`订单 #${order.human_readable_number}`}>
            <div className="order-identity">
              <button className="order-number" onClick={() => showOrder(order.id)}>#{order.human_readable_number}</button>
              <span className={`badge ${orderStatusClass(order.status)}`}>{order.status === 'pending_payment' && !order.total_minor ? '待发放' : STATUS_LABEL[order.status]}</span>
            </div>
            <div className="order-list-content">
              <div className="order-items-summary">{order.item_summary || '查看商品明细'}</div>
              <div className="small muted">{new Date(order.created_at).toLocaleString('zh-CN')} · {order.source === 'kiosk' ? '顾客下单' : '摊主开单'} · {order.total_minor ? order.payment_method_name : '无需付款'}</div>
            </div>
            <strong className="order-list-amount">{formatMoney(order.total_minor, order.currency)}</strong>
            <button className="small order-open" onClick={() => showOrder(order.id)}>详情</button>
          </article>)}
        </div>
        {hasMore && <button className="block more-orders" disabled={orders.loading} onClick={() => setLimit(limit + PAGE_SIZE)}>查看更多订单</button>}
      </>}
    {detailId && <OrderDetailModal key={detailId} eventId={eventId} orderId={detailId} onClose={() => showOrder(null)} onChanged={orders.reload} />}
  </div>;
}

function OrderDetailModal({ eventId, orderId, onClose, onChanged }: {
  eventId: string; orderId: string; onClose: () => void; onChanged: () => void;
}) {
  const navigate = useNavigate();
  const showToast = useApp(s => s.showToast);
  const bumpDataVersion = useApp(s => s.bumpDataVersion);
  const detail = useAsync(() => getOrderDetail(orderId), [orderId]);
  const methods = useAsync(listPaymentMethods, []);
  const [action, setAction] = useState<'refund' | 'correct' | null>(null);
  const [methodId, setMethodId] = useState('');
  const [reason, setReason] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (detail.loading || detail.error || detail.data?.order.event_id !== eventId) {
    return <Modal title="订单详情" onClose={onClose} actions={<button onClick={onClose}>关闭</button>}>
      {detail.error ? <ErrorBox message={detail.error} /> : detail.loading ? <Spinner label="正在打开订单…" /> : <p>本场没有这笔订单，请检查所选的展会。</p>}
    </Modal>;
  }
  const { order, items, payment, refund, correction, transactions } = detail.data;
  const { currency } = order;
  const total = formatMoney(order.total_minor, currency);
  const free = !order.total_minor;
  const pending = order.status === 'pending_payment';
  const parts = new Map<string, { qty: number; name: string }>();
  for (const item of items) {
    for (const part of item.components) {
      const id = part.component_variant_id;
      parts.set(id, {
        qty: (parts.get(id)?.qty ?? 0) + part.quantity_total,
        name: part.component_name_snapshot.replace(/（默认规格）$/, '')
      });
    }
  }
  const values = Array.from(parts.entries());
  const returns: Record<string, number> = {};
  let returnedCount = 0;
  let validation = '';
  for (const [id, item] of values) {
    const text = amounts[id] ?? '0';
    if (!/^\d+$/.test(text) || Number(text) > item.qty) {
      validation = `「${item.name}」请填写 0 到 ${item.qty} 之间的整数`;
      break;
    }
    returns[id] = Number(text);
    returnedCount += returns[id];
  }
  const recordedReturns = transactions.filter(t => t.type === 'refund_return' || t.type === 'correction_return');
  const canSubmit = action && !busy && reason.trim() && !validation &&
    (action !== 'refund' || methods.data?.some(m => m.id === methodId));

  function selectAction(next: typeof action) {
    setError(null);
    setAmounts({});
    setReason('');
    setMethodId(payment?.payment_method_id ?? '');
    setAction(next);
  }

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const input = { orderId, reason: reason.trim(), returns, operationId: newId() };
      if (action === 'refund') {
        await recordRefund({ ...input, paymentMethodId: methodId });
        showToast('已记录整单退款');
      } else {
        await correctOrder(input);
        showToast(free ? '已撤销发放' : '已撤销误记');
      }
      setAction(null);
      detail.reload();
      bumpDataVersion();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const undoLabel = free ? '撤销发放' : '撤销误记';
  if (action) return (
    <Modal
      key="edit"
      title={`${action === 'refund' ? '整单退款' : undoLabel} · #${order.human_readable_number}`}
      onClose={busy ? undefined : () => selectAction(null)}
      actions={<>
        <button disabled={busy} onClick={() => selectAction(null)}>返回订单</button>
        <button className="danger" disabled={!canSubmit} onClick={submit}>
          {busy && <span className="spinner" />}{action === 'refund' ? '确认记录退款' : '确认撤销'}
        </button>
      </>}
    >
      <div className="col">
        <div className="notice">
          {action === 'refund'
            ? `请先把 ${total} 退给顾客。记录退款不会自动转账。`
            : free ? '撤销后，这笔订单不再计入已发放数量。'
            : `撤销后，${total} 将从销售额中扣除。如果收过钱，请返回订单选择「整单退款」。`}
        </div>
        {action === 'refund' && <>
          <Field label="实际退款方式">
            <select value={methodId} onChange={e => setMethodId(e.target.value)}>
              <option value="">请选择</option>
              {methods.data?.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
          <ErrorBox message={methods.error} />
        </>}
        <Field label={action === 'refund' ? '退款原因（必填）' : '撤销原因（必填）'}>
          <input value={reason} maxLength={200} onChange={e => setReason(e.target.value)} placeholder={action === 'refund' ? '如顾客退货' : '如重复记了一单'} />
        </Field>
        {!!parts.size && (
          <div className="return-stock">
            <h3>放回库存的数量</h3>
            <p className="small muted">只填能继续出售或发放的数量。套装按里面的单品分别计算。</p>
            <div className="row">
              <button className="small" onClick={() => setAmounts(Object.fromEntries(values.map(([id, part]) => [id, String(part.qty)])))}>全部放回</button>
              <button className="small" onClick={() => setAmounts({})}>全部不放回</button>
            </div>
            {values.map(([id, part]) => (
              <label key={id} className="return-row">
                <span>{part.name}</span>
                <input type="text" inputMode="numeric" value={amounts[id] ?? '0'}
                  aria-label={`${part.name} 放回库存数量`} onFocus={e => e.currentTarget.select()}
                  onChange={e => setAmounts({ ...amounts, [id]: e.target.value })} />
                <span className="small muted">/ {part.qty}</span>
              </label>
            ))}
            {validation ? <ErrorBox message={validation} /> : <div className="small strong" role="status">
              {returnedCount ? `将放回库存 ${returnedCount} 件` : '库存保持不变'}
            </div>}
          </div>
        )}
        <ErrorBox message={error} />
      </div>
    </Modal>
  );

  return (
    <Modal
      key="view"
      title={`订单 #${order.human_readable_number}`}
      onClose={onClose}
      actions={<>
        <button onClick={onClose}>关闭</button>
        {pending && <button className="primary" onClick={() => navigate(`/staff/pending?order=${orderId}`)}>{free ? '去核对发放' : '去收款'}</button>}
      </>}
    >
      <div className="col order-detail">
        <div className="row">
          <span className={`badge ${orderStatusClass(order.status)}`}>{pending && free ? '待发放' : STATUS_LABEL[order.status]}</span>
          <span className="small muted">{new Date(order.created_at).toLocaleString('zh-CN')}</span>
          <span className="spacer" />
          <strong>{total}</strong>
        </div>
        <div>
          {items.some(item => item.net_minor != null && item.net_minor !== item.subtotal_minor) &&
            <p className="tiny muted">每件商品的金额已扣除分摊的整单优惠。</p>}
          {items.map(item => (
            <div key={item.id} className="row" style={{ padding: '4px 0' }}>
              <div style={{ flex: 1 }}>
                {item.product_name_snapshot}{item.variant_name_snapshot !== '默认规格' && ` · ${item.variant_name_snapshot}`}
                <div className="tiny muted">{formatMoney(item.unit_price_minor, currency)} × {item.quantity}</div>
              </div>
              <div className="nowrap">{formatMoney(item.net_minor ?? item.subtotal_minor, currency)}</div>
            </div>
          ))}
        </div>
        <PriceSummary quote={order.pricing_json ? JSON.parse(order.pricing_json) : null} currency={currency}/>
        {payment && <div className="small">
          收款 · {payment.method_name_snapshot} · {formatMoney(payment.amount_minor, currency)}
          {payment.tendered_minor !== null && ` · 实收 ${formatMoney(payment.tendered_minor, currency)}，找零 ${formatMoney(payment.change_minor ?? 0, currency)}`}
        </div>}
        {refund && <div className="small">已退款 · {refund.method_name_snapshot} · {formatMoney(refund.amount_minor, currency)} · {refund.reason}</div>}
        {correction && <div className="small">{undoLabel} · {correction.reason}</div>}
        {(refund || correction) && !!parts.size && <div className="notice info">
          {recordedReturns.length
            ? `已放回库存　${recordedReturns.map(t => `${parts.get(t.variant_id)?.name ?? '商品'} ×${t.delta_physical}`).join('、')}`
            : '没有商品放回库存'}
        </div>}
        {order.note && <div className="notice info">备注　{order.note}</div>}
        {order.status === 'completed' && <div className="order-fixes">
          {!free && <div>
            <button onClick={() => selectAction('refund')}>整单退款</button>
            <span className="small">已全额退款时使用。报表会保留销售和退款记录。</span>
          </div>}
          <div>
            <button onClick={() => selectAction('correct')}>{undoLabel}</button>
            <span className="small">{free ? '误点发放或重复登记时使用。' : '没收钱却误点了收款，或重复记账时使用。撤销后不计入销售额。'}</span>
          </div>
        </div>}
      </div>
    </Modal>
  );
}

import { Icon } from '../Icon';
import { Filters, NoEvent } from '../Workspace';
import ReportExport from '../ReportExport';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  addCashMovement,
  getDashboard,
  getExpectedCash,
  getInventoryConsumption,
  getPaymentSummary,
  getProductRanking,
  listCashMovements,
  listSettlements,
  settleEvent
} from '../../services/reports';
import { closeEvent, getEvent } from '../../services/events';
import { formatAmountOnly, formatMoney, parseAmountToMinor } from '../../domain/money';
import { newId } from '../../domain/ids';
import { errorMessage, useApp } from '../../store';
import { ConfirmDialog, ErrorBox, Field, Modal, Spinner, useAsync } from '../components';
import type { CashMovementType, Currency } from '../../domain/types';

const MOVEMENT_LABEL: Record<string, string> = {
  opening: '备用金',
  deposit: '存入',
  withdrawal: '取出'
};

export default function StaffReportsPage() {
  const eventId = useApp((s) => s.currentEventId);
  const showToast = useApp((s) => s.showToast);
  const event = useAsync(() => (eventId ? getEvent(eventId) : Promise.resolve(null)), [eventId]);
  const dash = useAsync(() => (eventId ? getDashboard(eventId) : Promise.resolve(null)), [eventId]);
  const payments = useAsync(() => (eventId ? getPaymentSummary(eventId) : Promise.resolve([])), [eventId]);
  const ranking = useAsync(() => (eventId ? getProductRanking(eventId) : Promise.resolve([])), [eventId]);
  const consumption = useAsync(
    () => (eventId ? getInventoryConsumption(eventId) : Promise.resolve([])),
    [eventId]
  );
  const cash = useAsync(() => (eventId ? getExpectedCash(eventId) : Promise.resolve(null)), [eventId]);
  const movements = useAsync(() => (eventId ? listCashMovements(eventId) : Promise.resolve([])), [eventId]);
  const settlements = useAsync(() => (eventId ? listSettlements(eventId) : Promise.resolve([])), [eventId]);

  const bump = useApp(s => s.bumpDataVersion);
  const cashInput = useRef<HTMLInputElement>(null);
  const [params] = useSearchParams();
  const [table, setTable] = useState(params.get('tab') === 'cash' ? 'cash' : 'ranking');
  const ready = !!cash.data && !!event.data && !!dash.data && !dash.loading;
  useEffect(() => {
    if (ready && params.get('section') === 'count') cashInput.current?.scrollIntoView({ block: 'center' });
  }, [ready, params]);
  const [closing, setClosing] = useState(false);
  const [actual, setActual] = useState('');
  const [settleNote, setSettleNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [movementModal, setMovementModal] = useState<{ kind: CashMovementType; title: string } | null>(null);
  const [movementAmount, setMovementAmount] = useState('');
  const [movementNote, setMovementNote] = useState('');
  const [movementBusy, setMovementBusy] = useState(false);
  const [movementError, setMovementError] = useState<string | null>(null);

  if (!eventId) return <NoEvent />;
  const currency: Currency = event.data?.currency ?? 'CNY';
  const amount = (minor: number) => formatAmountOnly(minor, currency);
  const pending = dash.data?.counts.pending_payment ?? 0;
  let actualMinor: number | null = null;
  let amountError = '';
  if (actual.trim()) {
    try {
      actualMinor = parseAmountToMinor(actual, currency);
    } catch (e) {
      amountError = errorMessage(e);
    }
  }
  const diff = actualMinor != null && cash.data ? actualMinor - cash.data.expectedMinor : null;
  const describeCash = (value: number) => value === 0 ? '现金正好对上了' :
    `比账面${value > 0 ? '多' : '少'} ${formatMoney(Math.abs(value), currency)}`;
  const last = settlements.data?.find(s => !s.superseded);
  const unsaved = !!actual.trim() || !!settleNote.trim();

  function openMovement(kind: CashMovementType, title: string) {
    setMovementModal({ kind, title });
    setMovementAmount('');
    setMovementNote('');
    setMovementError(null);
  }

  async function submitMovement() {
    if (!movementModal) return;
    setMovementBusy(true);
    setMovementError(null);
    try {
      const amountMinor = parseAmountToMinor(movementAmount.trim(), currency);
      if (amountMinor <= 0 && movementModal.kind !== 'opening') {
        throw new Error('请输入大于 0 的金额');
      }
      await addCashMovement(
        eventId!,
        movementModal.kind,
        amountMinor,
        movementNote.trim() || movementModal.title,
        newId()
      );
      showToast(`已记录${movementModal.title}`);
      setMovementModal(null);
      cash.reload();
      movements.reload();
    } catch (e) {
      setMovementError(errorMessage(e));
    } finally {
      setMovementBusy(false);
    }
  }

  if (dash.loading || (event.loading && !event.data)) {
    return (
      <div className="center-page">
        <Spinner label="统计中…" />
      </div>
    );
  }

  return (
    <div className="page reports-page">
      <div className="page-head">
        <h1>报表与收摊</h1>
        <span className="spacer" />
        <div className="row tight closing-actions">
          <button onClick={() => {
            cashInput.current?.focus({ preventScroll: true });
            cashInput.current?.scrollIntoView({ block: 'center' });
          }}><Icon name="cash" size={18} />核对现金</button>
          <button onClick={() => document.getElementById('report-export-title')?.scrollIntoView({ block: 'center' })}>
            <Icon name="report" size={18} />导出报表
          </button>
          {pending ? <Link className="btn primary" to="/staff/pending">处理 {pending} 笔待付款</Link> :
            event.data?.status === 'active' && <button className="primary" disabled={busy || !!dash.error} onClick={() => { setError(null); setClosing(true); }}>收摊</button>}
          {event.data?.status === 'closed' && <Link className="btn primary" to="/staff/backup">去备份<Icon name="arrow" size={18} /></Link>}
        </div>
      </div>
      {closing && <ConfirmDialog title="确认收摊？" busy={busy} confirmText="确认收摊"
        onCancel={() => { setClosing(false); setError(null); }}
        message={<>
          <p>「{event.data?.name}」收摊后会停止接单。要继续营业，可以在「展会配置」里重新开场。</p>
          {unsaved && <p className="notice">现金盘点还没保存。可以先点「取消」，回去保存结算。</p>}
          {!unsaved && !last && <p className="small muted">本场还没有盘点记录，收摊后也能核对现金。</p>}
          <ErrorBox message={error} />
        </>}
        onConfirm={async () => {
          setBusy(true);
          try {
            await closeEvent(eventId);
            setClosing(false);
            setError(null);
            bump();
            event.reload();
            showToast('已收摊，记得导出备份');
          } catch (e) {
            setError(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }} />}
      <ErrorBox message={event.error || dash.error || cash.error || movements.error || settlements.error || payments.error || consumption.error} />
      {dash.data && (
        <section className="report-overview" aria-label="营业概览">
          <div className="report-primary">
            <span>本场净销售额</span>
            <strong>{formatMoney(dash.data.netSalesMinor, currency)}</strong>
            <span className="small muted">已扣除退款，未扣除成本</span>
          </div>
          <div className="report-orders">
            <span>已完成订单</span>
            <strong>{dash.data.counts.completed} <small>笔</small></strong>
            <div className="small muted">
              <span>待付款 {pending}</span><span>已取消 {dash.data.counts.voided}</span>
              <span>已退款 {dash.data.counts.refunded}</span><span>已撤销 {dash.data.counts.corrected}</span>
            </div>
          </div>
          <dl className="report-secondary">
            <div><dt>销售额</dt><dd>{amount(dash.data.salesMinor)}</dd></div>
            <div><dt>退款额</dt><dd>{amount(dash.data.refundMinor)}</dd></div>
            <div><dt>优惠合计</dt><dd>{amount(dash.data.discountMinor)}</dd></div>
            <div><dt>已撤销金额</dt><dd>{amount(dash.data.correctionMinor)}</dd></div>
            <div><dt>销量 / 赠品</dt><dd>{dash.data.unitsSold} / {dash.data.giftUnits} 件</dd></div>
          </dl>
        </section>
      )}

      <div className="report-columns">
        <div className="stack">
          <section className="report-details card" aria-label="报表明细">
            <Filters label="报表类型" value={table} onChange={setTable}
              options={[[ 'ranking', '商品排行' ], [ 'stock', '库存消耗' ], [ 'methods', '收款方式' ], [ 'cash', '结算记录' ]]} />
            {table === 'ranking' && <>
              <p className="small muted">按销售额从高到低排列，销量和金额包含已退款的订单。</p>
              <ErrorBox message={ranking.error} />
              {!ranking.data?.length && !ranking.loading && !ranking.error && <p>本场还没有商品销售记录。</p>}
              {!!ranking.data?.length && <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>商品</th><th className="num">销量</th><th className="num">销售额（{currency}）</th><th className="num">退款单数</th></tr>
                  </thead>
                  <tbody>
                    {ranking.data.map((r, i) => (
                      <tr key={i}>
                        <td>
                          <span className="rank-index">{i + 1}</span>{r.product_name}
                          <div className="tiny muted">{r.variant_name === '默认规格' ? '' : r.variant_name}{r.sku && ' ' + r.sku}</div>
                        </td>
                        <td className="num" data-field="销量">{r.units}</td>
                        <td className="num strong" data-field={currency}>{amount(r.amount_minor)}</td>
                        <td className="num" data-field="退款单数">{r.refund_order_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>}
            </>}
            {table === 'stock' && <>
              <p className="small muted">售出件数包含随套装卖出的商品。扣掉退回库存的数量，就是净消耗。</p>
              {!consumption.data?.length && !consumption.loading && !consumption.error && <p>本场还没有库存消耗记录。</p>}
              {!!consumption.data?.length && <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>商品</th><th className="num">随套装</th><th className="num">单卖</th>
                      <th className="num">售出</th><th className="num">退回</th><th className="num">净消耗</th></tr>
                  </thead>
                  <tbody>
                    {consumption.data.map(r => (
                      <tr key={r.variant_id}>
                        <td>
                          {r.product_name}
                          <div className="tiny muted">{r.variant_name === '默认规格' ? '' : r.variant_name}{r.sku && ' ' + r.sku}</div>
                        </td>
                        <td className="num" data-field="随套装">{r.from_bundle_units}</td>
                        <td className="num" data-field="单卖">{r.solo_units}</td>
                        <td className="num" data-field="售出">{r.sold_units}</td>
                        <td className="num" data-field="退回">{r.returned_units}</td>
                        <td className="num strong" data-field="净消耗">{r.net_units}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>}
            </>}
            {table === 'methods' && <>
              <p className="small muted">按实际收款和退款的方式统计，金额以{currency === 'CNY' ? '人民币' : '日元'}计算。</p>
              {!payments.data?.length && !payments.loading && !payments.error && <p>本场还没有收款或退款记录。</p>}
              {!!payments.data?.length && <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>方式</th><th className="num">收款</th><th className="num">退款</th><th className="num">净收款</th></tr>
                  </thead>
                  <tbody>
                    {payments.data.map(p => (
                      <tr key={p.method_type + ':' + p.method_name}>
                        <td>{p.method_name}</td>
                        <td className="num" data-field="收款">{amount(p.received_minor)}</td>
                        <td className="num" data-field="退款">{amount(p.refunded_minor)}</td>
                        <td className="num strong" data-field="净收款">{amount(p.net_minor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>}
            </>}
            {table === 'cash' && <>
              <p className="small muted">每次保存都会留下当时的盘点结果。金额以{currency === 'CNY' ? '人民币' : '日元'}计算。</p>
              {!settlements.data?.length && !settlements.loading && !settlements.error && <p>还没有结算记录。数一数钱箱里的现金，再点「保存结算」。</p>}
              {!!settlements.data?.length && <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>结算时间</th><th className="num">账面现金</th><th className="num">实盘现金</th><th className="num">差额</th></tr>
                  </thead>
                  <tbody>
                    {settlements.data.map(s => (
                      <tr key={s.id}>
                        <td>
                          {new Date(s.settled_at).toLocaleString('zh-CN', { hour12: false })}
                          {!s.superseded && <span className="badge ok">最新</span>}
                          {s.note && <div className="small muted">{s.note}</div>}
                        </td>
                        <td className="num" data-field="账面">{amount(s.expected_cash_minor)}</td>
                        <td className="num" data-field="实盘">{amount(s.actual_cash_minor)}</td>
                        <td className="num strong" data-field="差额">
                          {s.difference_minor === 0 ? '相符' : (s.difference_minor > 0 ? '多 ' : '少 ') + amount(Math.abs(s.difference_minor))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>}
            </>}
          </section>
          <ReportExport eventId={eventId} eventName={event.data?.name ?? '展会'} />
        </div>

        <aside className="card report-cash" aria-label="现金盘点">
          <h2><Icon name="cash" size={21} />现金核对与收摊</h2>
          {cash.data ? (
            <>
              <dl className="ledger">
                <div className="ledger-line"><dt>备用金</dt><dd>{amount(cash.data.openingMinor)}</dd></div>
                <div className="ledger-line"><dt>现金收款</dt><dd>＋ {amount(cash.data.cashSalesMinor)}</dd></div>
                <div className="ledger-line"><dt>现金退款</dt><dd>－ {amount(cash.data.cashRefundMinor)}</dd></div>
                <div className="ledger-line"><dt>额外存入</dt><dd>＋ {amount(cash.data.depositMinor)}</dd></div>
                <div className="ledger-line"><dt>取出</dt><dd>－ {amount(cash.data.withdrawalMinor)}</dd></div>
                <div className="ledger-total">
                  <dt>账面现金</dt><dd>{formatMoney(cash.data.expectedMinor, currency)}</dd>
                </div>
              </dl>
              <div className="cash-actions">
                {!movements.data?.some(m => m.type === 'opening') &&
                  <button disabled={busy || movements.loading} onClick={() => openMovement('opening', '备用金')}>设置备用金</button>}
                <button disabled={busy} onClick={() => openMovement('deposit', '存入')}>存入</button>
                <button disabled={busy} onClick={() => openMovement('withdrawal', '取出')}>取出</button>
              </div>
              {!!movements.data?.length && (
                <details className="cash-log">
                  <summary>查看现金流水（{movements.data.length}）</summary>
                  <ul>
                    {movements.data.map(m => (
                      <li key={m.id}>
                        <div>
                          {MOVEMENT_LABEL[m.type]}{m.reason && m.reason !== MOVEMENT_LABEL[m.type] && ' · ' + m.reason}
                          <div className="tiny muted">{new Date(m.created_at).toLocaleString('zh-CN', { hour12: false })}</div>
                        </div>
                        <span>{amount(m.amount_minor)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <Field label="实际盘点现金">
                <input ref={cashInput} aria-label="实际盘点现金" disabled={busy} value={actual}
                  onChange={e => { setActual(e.target.value); setError(null); }}
                  placeholder={currency === 'CNY' ? '0.00' : '0'}
                  inputMode={currency === 'JPY' ? 'numeric' : 'decimal'} />
              </Field>
              {actual.trim() ? amountError ? <ErrorBox message={amountError} /> :
                <div role="status" className={'notice' + (diff === 0 ? ' ok' : '')}>{diff != null && describeCash(diff)}</div> :
                <span className="small muted">{last ? '上次实盘 ' + formatMoney(last.actual_cash_minor, currency) + '。再次保存会新增一条记录。' : '填钱箱里数到的金额。没有现金就填 0。'}</span>}
              <Field label="备注（选填）">
                <input disabled={busy} value={settleNote} onChange={e => setSettleNote(e.target.value)} />
              </Field>
            </>
          ) : !cash.error && <Spinner label="读取现金账…" />}
          <div className="cash-settlement">
            {!closing && <ErrorBox message={error} />}
            <p className="small muted" style={{ marginTop: 0 }}>{pending ? `还有 ${pending} 笔待付款，处理完才能保存结算。` : event.data?.status === 'active' ? '保存结算后仍可接单，收摊才会停止接单。' : '保存后可在结算记录中查看差额。'}</p>
            <button
              className="primary block"
              disabled={busy || !cash.data || cash.loading || !event.data || !dash.data || !!cash.error || !!dash.error || !!pending || actualMinor == null}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  if (actualMinor == null) return;
                  const saved = await settleEvent(
                    eventId,
                    actualMinor,
                    settleNote.trim() || null,
                    newId()
                  );
                  showToast('结算已保存，' + describeCash(saved.differenceMinor));
                  setTable('cash');
                  setActual('');
                  setSettleNote('');
                  settlements.reload();
                  cash.reload();
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <span className="spinner" /> : null}
              保存结算
            </button>
          </div>
        </aside>
      </div>

      {movementModal ? (
        <Modal
          title={`记录${movementModal.title}`}
          onClose={movementBusy ? undefined : () => setMovementModal(null)}
          actions={
            <>
              <button disabled={movementBusy} onClick={() => setMovementModal(null)}>
                取消
              </button>
              <button className="primary" disabled={movementBusy || !movementAmount.trim()} onClick={submitMovement}>
                {movementBusy ? <span className="spinner" /> : null}
                确认记录
              </button>
            </>
          }
        >
          <div className="col">
            <Field label={`${movementModal.title}金额（${currency === 'CNY' ? '元' : '日元'}）`}>
              <input
                type="text"
                inputMode={currency === 'JPY' ? 'numeric' : 'decimal'}
                autoFocus
                value={movementAmount}
                onChange={(e) => setMovementAmount(e.target.value)}
                placeholder={currency === 'CNY' ? '例如 200.00' : '例如 10000'}
              />
            </Field>
            <Field label="说明（选填）">
              <input
                type="text"
                value={movementNote}
                onChange={(e) => setMovementNote(e.target.value)}
                placeholder="例如：去换零钱"
              />
            </Field>
            <ErrorBox message={movementError} />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

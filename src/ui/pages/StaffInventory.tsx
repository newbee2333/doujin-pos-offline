import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { initializeStock, listStockHistory, listStockOverview, needsStock, reconcile, type StockOverview } from '../../services/inventory';
import { errorMessage, useApp } from '../../store';
import { ErrorBox, Field, Modal, Spinner, useAsync } from '../components';
import { AdjustStockModal, type AdjustKind } from '../AdjustStockModal';
import type { InventoryTxType } from '../../domain/types';

const TX_TYPE_LABEL: Record<InventoryTxType, string> = {
  initial: '初始入库', reservation: '下单预留', reservation_release: '取消预留', sale: '已售出',
  refund_return: '退货入库', correction_return: '撤销收款后入库', restock: '补货',
  correction: '盘点调整', damaged: '报损', gift: '赠出', personal: '自用', lost: '遗失', other: '其他'
};

function itemName(row: { product_name: string; variant_name: string }) {
  return !row.variant_name || row.variant_name === '默认规格' || row.variant_name === '默认'
    ? row.product_name : `${row.product_name} · ${row.variant_name}`;
}
interface AdjustTarget {
  item: StockOverview;
  preset?: { type: AdjustKind; delta: number; reason: string };
}

export default function StaffInventoryPage() {
  const eventId = useApp(s => s.currentEventId);
  const showToast = useApp(s => s.showToast);
  const [params, setParams] = useSearchParams();
  const lowOnly = params.has('low');
  const [query, setQuery] = useState('');
  const [adjust, setAdjust] = useState<AdjustTarget | null>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [showTx, setShowTx] = useState(false);
  const [version, setVersion] = useState(0);
  const inventory = useAsync(() => eventId ? listStockOverview(eventId) : Promise.resolve([]), [eventId, version]);

  if (!eventId) return <ErrorBox message="请先选择展会" />;
  if (inventory.loading && !inventory.data) return <div className="center-page"><Spinner label="读取库存…" /></div>;
  if (inventory.error) return <ErrorBox message={inventory.error} />;

  const needle = query.trim().toLowerCase();
  const all = inventory.data ?? [];
  const rows = all.filter(c => (!lowOnly || needsStock(c)) &&
    (!needle || [c.product_name, c.short_name, c.variant_name, c.sku, c.bundles].some(v => v?.toLowerCase().includes(needle))));
  function refresh() {
    setAdjust(null);
    setProblems(null);
    setVersion(n => n + 1);
  }

  return (
    <div className="page">
      <div className="row">
        <h1 style={{ margin: 0 }}>库存与流水</h1>
        <span className="spacer" />
        <button onClick={async () => {
          try {
            setProblems(await reconcile(eventId));
          } catch (e) {
            showToast(errorMessage(e));
          }
        }}>对账</button>
      </div>
      {problems && (problems.length ? (
        <div className="notice danger" role="alert" style={{ marginTop: 10 }}>
          {problems.map(p => <div key={p}>{p}</div>)}
        </div>
      ) : (
        <div className="notice ok" role="status" style={{ marginTop: 10 }}>库存和出入库记录相符，预留件数也与待付款订单一致。</div>
      ))}

      <div className="card" style={{ marginTop: 12 }}>
        <div className="row">
          <input type="search" aria-label="查库存" placeholder="搜商品、套装、规格或编号"
            value={query} onChange={e => setQuery(e.target.value)} style={{ flex: '1 1 210px', maxWidth: 360 }} />
          <label className="check"><input type="checkbox" checked={lowOnly}
            onChange={e => setParams(e.target.checked ? { low: '1' } : {}, { replace: true })} />
            只看库存少、售罄或未填写的商品（{all.filter(needsStock).length}）
          </label>
        </div>
        <p className="small muted">可用件数已扣除订单预留。套装和单品共用库存。</p>
        {!rows.length ? (
          <div className="empty-panel">
            <p>{!all.length ? '本场还没有需要记录库存的商品。' : needle ? '没找到符合条件的商品。' : '本场商品库存充足。'}</p>
            {(lowOnly || query) && <button onClick={() => { setParams({}, { replace: true }); setQuery(''); }}>查看全部库存</button>}
          </div>
        ) : (
          <div className="table-wrap stock-roster">
            <table>
              <thead><tr>
                <th>商品</th><th className="num">初始</th><th className="num">实际</th>
                <th className="num">预留</th><th className="num">可用</th><th>操作</th>
              </tr></thead>
              <tbody>{rows.map(item => {
                const available = item.physical_stock == null ? null : item.physical_stock - (item.reserved_stock ?? 0);
                return (
                  <tr key={item.variant_id} className="stock-row">
                    <td>
                      <strong>{itemName(item)}</strong>
                      {item.sku && <span className="small muted"> · {item.sku}</span>}
                      {item.bundles && <div className="tiny muted">{item.in_event ? '也用于' : '仅用于'}「{item.bundles}」</div>}
                      {needsStock(item) && <span className={`badge ${available === 0 ? 'danger' : 'warn'}`}>
                        {available == null ? '待填库存' : available === 0 ? '售罄' : '少量'}
                      </span>}
                    </td>
                    <td data-field="初始" className="num">{item.initial_stock ?? '—'}</td>
                    <td data-field="实际" className="num">{item.physical_stock ?? '—'}</td>
                    <td data-field="预留" className="num">{item.reserved_stock ?? '—'}</td>
                    <td data-field="可用" className="num strong">{available ?? '—'}</td>
                    <td className="nowrap">
                      {available == null ? <button className="small" onClick={() => setAdjust({ item })}>填初始库存</button> : (
                        <span className="row tight">
                          <button className="small" onClick={() => setAdjust({ item, preset: { type: 'restock', delta: 1, reason: '补货' } })}>补货 +1</button>
                          <button className="small" disabled={available <= 0}
                            onClick={() => setAdjust({ item, preset: { type: 'damaged', delta: -1, reason: '报损' } })}>报损 −1</button>
                          <button className="small ghost" onClick={() => setAdjust({ item })}>调整…</button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </div>

      {showTx ? <TransactionList eventId={eventId} version={version} /> :
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={() => setShowTx(true)}>查看库存流水</button>
          <span className="small muted">含补货、预留、售出和退货记录。</span>
        </div>}

      {adjust && (adjust.item.initial_stock == null ?
        <InitialStock eventId={eventId} item={adjust.item} onClose={() => setAdjust(null)} onDone={refresh} /> :
        <AdjustStockModal eventId={eventId} variantId={adjust.item.variant_id} name={itemName(adjust.item)}
          preset={adjust.preset} onClose={() => setAdjust(null)} onDone={refresh} />)}
    </div>
  );
}

function InitialStock({ eventId, item, onDone, onClose }: {
  eventId: string; item: StockOverview; onDone: () => void; onClose: () => void;
}) {
  const [qty, setQty] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setBusy(true);
    try {
      await initializeStock(eventId, item.variant_id, Number(qty));
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return <Modal title="填初始库存" onClose={busy ? undefined : onClose} actions={<>
    <button disabled={busy} onClick={onClose}>取消</button>
    <button className="primary" disabled={busy || !qty} onClick={save}>保存库存</button>
  </>}>
    <p>{itemName(item)}</p>
    <Field label="本场带了多少件？">
      <input type="number" inputMode="numeric" min={0} value={qty} onChange={e => setQty(e.target.value)} />
    </Field>
    <ErrorBox message={error} />
  </Modal>;
}

function TransactionList({ eventId, version }: { eventId: string; version: number }) {
  const [limit, setLimit] = useState(100);
  const txs = useAsync(() => listStockHistory(eventId, limit + 1), [eventId, version, limit]);
  if (txs.loading && !txs.data) return <Spinner label="读取流水…" />;
  if (txs.error) return <ErrorBox message={txs.error} />;
  const delta = (n: number) => n > 0 ? `+${n}` : n || '—';
  return (
    <div className="card">
      <h2>库存流水</h2>
      {!txs.data?.length ? <p>本场还没有库存变动。</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th>时间</th><th>商品</th><th>类型</th><th className="num">实际增减</th>
              <th className="num">预留增减</th><th>原因</th>
            </tr></thead>
            <tbody>
              {txs.data.slice(0, limit).map(t => (
                <tr key={t.id}>
                  <td className="tiny">{new Date(t.created_at).toLocaleString('zh-CN')}</td>
                  <td>{itemName(t)}</td>
                  <td><span className="badge">{TX_TYPE_LABEL[t.type] ?? '其他'}</span>{t.order_no != null && ` #${t.order_no}`}</td>
                  <td className="num">{delta(t.delta_physical)}</td>
                  <td className="num">{delta(t.delta_reserved)}</td>
                  <td className="small">{t.reason || '—'}</td>
                </tr>
              ))}
              {txs.data.length > limit && <tr><td colSpan={6} className="center">
                <button onClick={() => setLimit(n => n + 100)} disabled={txs.loading}>查看更多流水</button>
              </td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

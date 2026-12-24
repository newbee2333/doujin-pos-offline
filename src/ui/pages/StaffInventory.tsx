import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { initializeStock, listStockHistory, listStockOverview, needsStock, reconcile, TX_TYPE_LABEL, type StockOverview } from '../../services/inventory';
import { errorMessage, useApp } from '../../store';
import { DeskSearch, Filters, NoEvent } from '../Workspace';
import { Icon } from '../Icon';
import { AssetImage, ErrorBox, Field, Modal, Spinner, useAsync } from '../components';
import { AdjustStockModal, type AdjustKind } from '../AdjustStockModal';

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
  const filter = params.has('low') ? 'low' : params.get('state') ?? '';
  const [query, setQuery] = useState(() => params.get('q') ?? '');
  const [adjust, setAdjust] = useState<AdjustTarget | null>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [history, setHistory] = useState<StockOverview | 'all' | null>(null);
  const [version, setVersion] = useState(0);
  const inventory = useAsync(() => eventId ? listStockOverview(eventId) : Promise.resolve([]), [eventId, version]);

  if (!eventId) return <NoEvent />;
  if (inventory.loading && !inventory.data) return <div className="center-page"><Spinner label="读取库存…" /></div>;
  if (inventory.error) return <ErrorBox message={inventory.error} />;

  const needle = query.trim().toLowerCase();
  const all = inventory.data ?? [];
  function match(c: StockOverview, id: string) {
    if (id === 'low') return needsStock(c);
    if (id === 'sold') return c.physical_stock != null && c.physical_stock <= (c.reserved_stock ?? 0);
    if (id === 'reserved') return (c.reserved_stock ?? 0) > 0;
    if (id === 'unset') return c.physical_stock == null;
    return true;
  }
  const groups: [string, string][] = [['', '全部'], ['low', '库存提醒'], ['sold', '售罄'], ['reserved', '已预留'], ['unset', '未填库存']];
  const rows = all.filter(c => match(c, filter) &&
    (!needle || [c.product_name, c.short_name, c.variant_name, c.sku, c.bundles].some(v => v?.toLowerCase().includes(needle))));
  function refresh() {
    setAdjust(null);
    setProblems(null);
    setVersion(n => n + 1);
  }

  return (
    <div className="page stock-page">
      <div className="page-head">
        <h1 style={{ margin: 0 }}>库存与流水</h1>
        <span className="spacer" />
        <button onClick={() => setHistory('all')}><Icon name="clock" size={18} />查看库存流水</button>
        <button onClick={async () => {
          try {
            setProblems(await reconcile(eventId));
          } catch (e) {
            showToast(errorMessage(e));
          }
        }}><Icon name="checked" size={18} />对账</button>
      </div>
      {problems && (problems.length ? (
        <div className="notice danger" role="alert" style={{ marginTop: 10 }}>
          {problems.map(p => <div key={p}>{p}</div>)}
        </div>
      ) : (
        <div className="notice ok" role="status" style={{ marginTop: 10 }}>库存和出入库记录相符，预留件数也与待付款订单一致。</div>
      ))}

      <div className="stock-browser">
        <Filters label="库存状态" value={filter}
          options={groups.map(([id, label]) => [id, label, all.filter(c => match(c, id)).length])}
          onChange={id => setParams(id === 'low' ? { low: '1' } : id ? { state: id } : {}, { replace: true })} />
        <div className="catalog-tools">
          <DeskSearch label="查库存" placeholder="商品、套装、规格或编号" value={query} onChange={setQuery} />
          <span className="small muted">可用件数已扣除预留，套装和单品共用库存。</span>
        </div>
        {!rows.length ? (
          <div className="empty-panel">
            <p>{!all.length ? '本场还没有需要记录库存的商品。' : needle ? '没找到符合条件的商品。' : filter === 'low' ? '目前没有需要补货的商品。' : '没有符合条件的商品。'}</p>
            {(filter || query) && <button onClick={() => { setParams({}, { replace: true }); setQuery(''); }}>查看全部库存</button>}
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
                      <div className="stock-product">
                        <AssetImage className="row-thumb" assetId={item.cover_asset_id} alt="" />
                        <div>
                          <button className="stock-name" title="查看这款商品的库存流水"
                            onClick={() => setHistory(item)}>{itemName(item)}<Icon name="next" size={15} /></button>
                          {item.sku && <span className="small muted"> · {item.sku}</span>}
                          {item.bundles && <div className="tiny muted">{item.in_event ? '也用于' : '仅用于'}「{item.bundles}」</div>}
                          {needsStock(item) && <span className={`badge ${available === 0 ? 'danger' : 'warn'}`}>
                        {available == null ? '待填库存' : available === 0 ? '售罄' : '少量'}
                      </span>}
                        </div>
                      </div>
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

      {history && (
        <Modal title={history === 'all' ? '库存流水' : itemName(history) + ' · 库存流水'}
          onClose={() => setHistory(null)} className="stock-history"
          actions={<button onClick={() => setHistory(null)}>关闭</button>}>
          {history !== 'all' && <p className="small muted">
            现有 {history.physical_stock ?? '—'} 件 · 已预留 {history.reserved_stock ?? 0} 件
          </p>}
          <TransactionList eventId={eventId} version={version} variantId={history === 'all' ? undefined : history.variant_id} />
        </Modal>
      )}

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

function TransactionList({ eventId, version, variantId }: { eventId: string; version: number; variantId?: string }) {
  const [limit, setLimit] = useState(100);
  const txs = useAsync(() => listStockHistory(eventId, limit + 1, variantId), [eventId, version, variantId, limit]);
  if (txs.loading && !txs.data) return <Spinner label="读取流水…" />;
  if (txs.error) return <ErrorBox message={txs.error} />;
  const delta = (n: number) => n > 0 ? `+${n}` : n || '—';
  return (
    <div className="history-records">
      {!txs.data?.length ? <p>本场还没有库存变动。</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th>时间</th>{!variantId && <th>商品</th>}<th>类型</th><th className="num">实际增减</th>
              <th className="num">预留增减</th><th>原因</th>
            </tr></thead>
            <tbody>
              {txs.data.slice(0, limit).map(t => (
                <tr key={t.id}>
                  <td className="tiny">{new Date(t.created_at).toLocaleString('zh-CN')}</td>
                  {!variantId && <td>{itemName(t)}</td>}
                  <td><span className="badge">{TX_TYPE_LABEL[t.type] ?? '其他'}</span>{t.order_no != null && ` #${t.order_no}`}</td>
                  <td data-field="实际增减" className="num">{delta(t.delta_physical)}</td>
                  <td data-field="预留增减" className="num">{delta(t.delta_reserved)}</td>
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

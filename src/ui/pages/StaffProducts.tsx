import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getEvent, listEventConfigs } from '../../services/events';
import { deleteUnusedAssets, listCategories, listProducts, setProductArchived } from '../../services/catalog';
import { formatMoney } from '../../domain/money';
import { errorMessage, useApp } from '../../store';
import { AssetImage, ConfirmDialog, ErrorBox, Spinner, useAsync } from '../components';
import { DeskSearch } from '../Workspace';
import { Icon } from '../Icon';
import AddProductsModal from './AddProductsModal';
import { CategoryManagerModal } from '../CategoryManager';
import { ProductEditorModal, TYPE_LABEL } from '../ProductEditor';
import type { Category } from '../../domain/types';
import type { ProductWithVariants } from '../../services/catalog';

export default function StaffProductsPage() {
  const showToast = useApp((s) => s.showToast);
  const navigate = useNavigate();
  const eventId = useApp(s => s.currentEventId);
  const current = useAsync(() => eventId ? getEvent(eventId) : Promise.resolve(null), [eventId]);
  const configs = useAsync(() => eventId ? listEventConfigs(eventId) : Promise.resolve([]), [eventId]);
  const [joining, setJoining] = useState<ProductWithVariants | null>(null);
  const [showImages, setShowImages] = useState(false);
  const [missing, setMissing] = useState(false);
  const [cleanup, setCleanup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<ProductWithVariants | null>(null);
  const [creating, setCreating] = useState(false);
  const [managingCats, setManagingCats] = useState(false);

  const products = useAsync(
    () => listProducts({ search, categoryId: categoryId || null, archived: showArchived ? null : false }),
    [search, categoryId, showArchived]
  );
  const cats = useAsync(() => listCategories(true), []);

  if (products.loading && !products.data) {
    return (
      <div className="center-page">
        <Spinner label="读取商品…" />
      </div>
    );
  }


  const canJoin = current.data && current.data.status !== 'closed' && !!configs.data && !configs.error;
  const roster = new Set(configs.data?.map(c => c.variant_id));
  const remaining = (p: ProductWithVariants) => p.archived ? [] :
    p.variants.filter(v => !v.archived && !roster.has(v.id));
  const shown = products.data?.filter(p => !canJoin || !missing || remaining(p).length > 0) ?? [];
  const price = (p: ProductWithVariants) => p.default_price_minor == null
    ? '未定价' : formatMoney(p.default_price_minor, p.default_currency);
  const variants = (p: ProductWithVariants) => p.variants
    .map(v => [v.name === '默认规格' ? '' : v.name, v.sku].filter(Boolean).join(' · ')).filter(Boolean).join('、');

  function entry(p: ProductWithVariants) {
    if (p.archived) return <span className="badge">已归档</span>;
    if (!canJoin) return null;
    const available = remaining(p);
    return available.length ? (
      <button type="button" className="join-product small" disabled={configs.loading} onClick={() => setJoining(p)}>
        <Icon name="plus" size={16} />{p.variants.some(v => roster.has(v.id)) ? '加入更多规格' : '加入本场'}
      </button>
    ) : p.variants.some(v => roster.has(v.id)) ? (
      <span className="in-roster"><Icon name="tick" size={16} />已加入</span>
    ) : null;
  }

  async function archive(p: ProductWithVariants) {
    if (!p.archived && !window.confirm('归档「' + p.name + '」？所有展会的游客菜单都会隐藏这款商品。')) return;
    try {
      await setProductArchived(p.id, !p.archived);
      products.reload();
      configs.reload();
    } catch (e) { showToast(errorMessage(e)); }
  }

  function reset() {
    setSearch('');
    setCategoryId('');
    setMissing(false);
  }

  return (
    <div className="page products-page">
      <div className="page-head">
        <h1>商品管理</h1>
        <span className="spacer" />
        <button onClick={() => setManagingCats(true)}>分类管理</button>
        <button className="primary" onClick={() => setCreating(true)}><Icon name="plus" size={18} />新增商品</button>
      </div>
      <div className="catalog-tools">
        <DeskSearch label="搜索商品" placeholder="名称、编号、规格或标签" value={search} onChange={setSearch} />
        <select aria-label="筛选商品分类" value={categoryId} onChange={e => setCategoryId(e.target.value)}>
          <option value="">全部分类</option>
          {cats.data?.map((c: Category) => <option key={c.id} value={c.id}>{c.name}{!!c.hidden && '（隐藏）'}</option>)}
        </select>
        <div className="view-switch" role="group" aria-label="商品视图">
          <button aria-pressed={!showImages} onClick={() => setShowImages(false)}><Icon name="list" size={17} />列表</button>
          <button aria-pressed={showImages} onClick={() => setShowImages(true)}><Icon name="grid" size={17} />封面</button>
        </div>
      </div>
      <div className="roster-tools">
        <span role="status">{products.loading ? '正在查找…' : '共 ' + shown.length + ' 款'}</span>
        {canJoin && <label className="check">
          <input type="checkbox" checked={missing} onChange={e => setMissing(e.target.checked)} />
          可加入本场
        </label>}
        <label className="check">
          <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
          显示已归档
        </label>
        <button className="ghost small" onClick={() => navigate('/preview')}><Icon name="preview" size={17} />菜单预览</button>
      </div>

      {!shown.length && !products.loading && !products.error ? (
        <div className="empty-panel">
          <h2>{search || categoryId ? '没找到商品' : missing ? '没有可加入的规格' : '还没有商品'}</h2>
          {search || categoryId || missing ? <button onClick={reset}>清除筛选</button> :
            <button className="primary" onClick={() => setCreating(true)}>添加第一款商品</button>}
        </div>
      ) : showImages ? (
        <div className="product-gallery">
          {shown.map(p => <article key={p.id}>
            <button className="gallery-edit" onClick={() => setEditing(p)} aria-label={'编辑 ' + p.name}>
              <AssetImage assetId={p.cover_asset_id} alt="" categoryName={p.category_name} />
              <strong>{p.name}</strong>
              <span>{[p.category_name, TYPE_LABEL[p.type], variants(p)].filter(Boolean).join(' · ')}</span>
            </button>
            <div className="gallery-meta"><b>{price(p)}</b>{entry(p)}</div>
          </article>)}
        </div>
      ) : (
        <div className="table-wrap product-roster">
          <table>
            <thead><tr>
              <th>商品</th><th>分类</th><th>类型</th><th className="num">默认价格</th>
              <th>规格与编号</th><th>操作</th>
            </tr></thead>
            <tbody>
              {shown.map(p => (
                <tr key={p.id} className="product-row">
                  <td><div className="cell-product">
                    <AssetImage className="row-thumb" assetId={p.cover_asset_id} alt="" categoryName={p.category_name} />
                    <div className="cell-body">
                      <strong>{p.name}</strong>
                      {p.short_name && <div className="small muted">{p.short_name}</div>}
                      {entry(p)}
                    </div>
                  </div></td>
                  <td>{p.category_name ?? '—'}</td>
                  <td>{TYPE_LABEL[p.type]}</td>
                  <td className="num">{price(p)}</td>
                  <td className="small muted">{variants(p) || '—'}</td>
                  <td>
                    <button className="small" onClick={() => setEditing(p)}>编辑</button>
                    <button className="small ghost" onClick={() => archive(p)}>{p.archived ? '取消归档' : '归档'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="catalog-foot">
        {eventId && <button className="ghost small" onClick={() => navigate('/staff/events?section=roster')}>本场价格与库存<Icon name="next" size={16} /></button>}
        <button className="ghost small" onClick={() => setCleanup(true)}>清理闲置图片</button>
      </div>
      {cleanup && <ConfirmDialog title="清理闲置图片？" message="使用中的封面和收款码会保留。"
        confirmText="清理图片" danger busy={busy} onCancel={() => setCleanup(false)}
        onConfirm={async () => {
          setBusy(true);
          try {
            const n = await deleteUnusedAssets();
            showToast(n ? '已清理 ' + n + ' 张图片' : '没有需要清理的图片');
          } catch (e) { showToast(errorMessage(e)); }
          finally { setBusy(false); setCleanup(false); }
        }} />}
      {joining && current.data && canJoin && <AddProductsModal eventId={current.data.id} eventName={current.data.name}
        notAdded={remaining(joining).map(v => ({
          ...v, pname: joining.name, ptype: joining.type, cover: joining.cover_asset_id, category: joining.category_name
        }))}
        onClose={() => setJoining(null)}
        onAdded={() => {
          showToast('已加入本场，请到「展会配置」核对价格和库存');
          setJoining(null);
          configs.reload();
        }}
      />}
      {creating ? (
        <ProductEditorModal
          mode="create"
          defaultCurrency={current.data?.currency}
          categories={cats.data ?? []}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            reset();
            products.reload();
          }}
        />
      ) : null}

      {editing ? (
        <ProductEditorModal
          mode="edit"
          product={editing}
          categories={cats.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            products.reload();
          }}
        />
      ) : null}

      {managingCats ? (
        <CategoryManagerModal
          categories={cats.data ?? []}
          onClose={() => setManagingCats(false)}
          onChanged={() => {
            // 分类改名后商品列表里的分类名也要跟着变
            cats.reload();
            products.reload();
          }}
        />
      ) : null}

      <ErrorBox message={products.error ?? cats.error ?? configs.error ?? current.error} />
    </div>
  );
}

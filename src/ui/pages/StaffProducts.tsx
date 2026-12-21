import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getEvent } from '../../services/events';
import { deleteUnusedAssets, listCategories, listProducts, setProductArchived } from '../../services/catalog';
import { formatMoney } from '../../domain/money';
import { errorMessage, useApp } from '../../store';
import { AssetImage, ErrorBox, Spinner, useAsync } from '../components';
import { CategoryManagerModal } from '../CategoryManager';
import { ProductEditorModal, TYPE_LABEL } from '../ProductEditor';
import type { Category } from '../../domain/types';
import type { ProductWithVariants } from '../../services/catalog';

export default function StaffProductsPage() {
  const showToast = useApp((s) => s.showToast);
  const navigate = useNavigate();
  const eventId = useApp(s => s.currentEventId);
  const current = useAsync(() => eventId ? getEvent(eventId) : Promise.resolve(null), [eventId]);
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

  return (
    <div className="page">
      <div className="row">
        <h1 style={{ margin: 0 }}>商品管理</h1>
        <span className="spacer" />
        <button onClick={async () => {
          if (!window.confirm('清理闲置图片？使用中的封面和收款码会保留。')) return;
          try {
            const n = await deleteUnusedAssets();
            showToast(n ? `已清理 ${n} 张图片` : '没有需要清理的图片');
          } catch (e) {
            showToast(errorMessage(e));
          }
        }}>清理闲置图片</button>
        <button onClick={() => navigate('/preview')} title="不锁定后台，可切换屏幕尺寸">
          菜单预览
        </button>
        {/* 分类是商品的属性，管理入口放在商品页最顺：
            新增分类之后马上就能在下面「新增商品」里选到它 */}
        <button onClick={() => setManagingCats(true)} title="管理菜单分类">
          分类管理
        </button>
        <button className="primary" onClick={() => setCreating(true)}>
          新增商品
        </button>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <div className="row">
          <input
            type="search"
            aria-label="搜索商品" placeholder="搜名称、编号、规格或标签"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ maxWidth: 280 }}
          />
          <select aria-label="筛选商品分类" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} style={{ maxWidth: 200 }}>
            <option value="">全部分类</option>
            {cats.data?.map((c: Category) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.hidden ? '（隐藏）' : ''}
              </option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            显示已归档
          </label>
        </div>

        <div className="table-wrap product-roster" style={{ marginTop: 10 }}>
          <table>
            <thead>
              <tr>
                <th>商品</th>
                <th>分类</th>
                <th>类型</th>
                <th className="num">默认价格</th>
                <th>规格</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {!products.loading && !products.error && !products.data?.length && (
                <tr><td colSpan={6} className="center">
                  {search || categoryId ? <>没找到商品。<button className="small ghost" onClick={() => { setSearch(''); setCategoryId(''); }}>清除筛选</button></> : '还没有商品。'}
                </td></tr>
              )}
              {products.data?.map((p) => (
                <tr key={p.id} className="product-row">
                  <td><div className="cell-product">
                    <AssetImage className="row-thumb" assetId={p.cover_asset_id} alt="" />
                    <div className="cell-body">
                    <strong>{p.name}</strong>
                    {p.archived ? (
                      <span className="badge" style={{ marginLeft: 6 }}>
                        已归档
                      </span>
                    ) : null}
                    {p.short_name ? <div className="tiny muted">{p.short_name}</div> : null}
                    </div></div>
                  </td>
                  <td>{p.category_name ?? '—'}</td>
                  <td>{TYPE_LABEL[p.type]}</td>
                  <td className="num nowrap">
                    {p.default_price_minor === null ? '—' : formatMoney(p.default_price_minor, p.default_currency)}
                  </td>
                  <td className="small muted">{p.variants.map(v => [v.name === '默认规格' ? '' : v.name, v.sku].filter(Boolean).join(' · ')).filter(Boolean).join('、') || '—'}</td>
                  <td className="nowrap">
                    <button className="small" onClick={() => setEditing(p)}>
                      编辑
                    </button>
                    <button
                      className="small"
                      onClick={async () => {
                        try {
                          if (!p.archived && !window.confirm(`归档「${p.name}」？所有展会的游客菜单都会隐藏这款商品。`)) return;
                          await setProductArchived(p.id, !p.archived);
                          products.reload();
                        } catch (e) {
                          showToast(errorMessage(e));
                        }
                      }}
                    >
                      {p.archived ? '取消归档' : '归档'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 新增和编辑共用同一个弹窗，字段完全一致——
          不再出现「新建时只有 5 个字段、建完还得再点一次编辑」这种事 */}
      {creating ? (
        <ProductEditorModal
          mode="create"
          defaultCurrency={current.data?.currency}
          categories={cats.data ?? []}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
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

      <ErrorBox message={products.error} />
    </div>
  );
}

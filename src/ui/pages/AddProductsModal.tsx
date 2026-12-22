/**
 * 添加商品到本场：从已有商品里勾选加入，或转去「新增商品」（用商品页同一套编辑器）。
 *
 * 这里曾经自己带一套精简的「现场新建」表单（只有名称/类型/价格/分类四项），
 * 和商品页的「新增商品」、以及「编辑商品」是三套不同的字段集。
 * 现在只保留「从已有商品勾选」这一件事，新建走同一个编辑器——
 * 一个对象一套字段，不再有「建完发现少了封面和说明，还得再点一次编辑」。
 */
import { useMemo, useState } from 'react';
import { addVariantsToEvent } from '../../services/events';
import { errorMessage } from '../../store';
import { AssetImage, ErrorBox, Modal } from '../components';

interface NotAddedItem {
  id: string;
  name: string;
  sku: string | null;
  pname: string;
  ptype: string;
  /** 商品的封面与分类，用来在列表里认出是哪一件 */
  cover?: string | null;
  category?: string | null;
}

export default function AddProductsModal({
  eventId,
  notAdded,
  onClose,
  onAdded,
  onCreateNew,
  eventName
}: {
  eventId: string;
  notAdded: NotAddedItem[];
  onClose: () => void;
  onAdded: () => void;
  /** 转去「新增商品」：调用方负责关掉本弹窗并打开商品编辑器 */
  onCreateNew?: () => void;
  eventName?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(eventName && notAdded.length === 1 ? [notAdded[0].id] : []));

  const [query, setQuery] = useState('');
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return !needle ? notAdded : notAdded.filter(v => [v.pname, v.name, v.category, v.sku].some(s => s?.toLowerCase().includes(needle)));
  }, [query, notAdded]);
  const selectedHere = visible.filter(v => selected.has(v.id)).length;

  async function doExisting() {
    if (!selected.size) {
      setError('请至少选择一个规格');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await addVariantsToEvent(eventId, Array.from(selected));
      onAdded();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={eventName ? '加入「' + eventName + '」' : '添加商品到本场'}
      onClose={busy ? undefined : onClose}
      actions={
        <>
          <button onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="primary" disabled={busy || !selected.size} onClick={doExisting}>
            {busy ? <span className="spinner" /> : null}
            加入所选（{selected.size}）
          </button>
        </>
      }
    >
      <div className="col">
        {notAdded.length ? (
          <>
            <div className="row">
              <p className="tiny muted" style={{ margin: 0, flex: 1, minWidth: 200 }}>
                加入后请在「展会配置」核对本场价格和库存。
              </p>
              {onCreateNew && <button onClick={onCreateNew} disabled={busy}>
                + 新增商品
              </button>}
            </div>
            {(!eventName || notAdded.length > 1) && <div className="row">
              <input type="search" aria-label="搜索待加入商品" placeholder="搜商品、规格、分类或编号"
                value={query} onChange={e => setQuery(e.target.value)} style={{ maxWidth: 300 }} />
              <button className="small" disabled={busy || selectedHere === visible.length}
                onClick={() => setSelected(new Set([...selected, ...visible.map(v => v.id)]))}>
                {query.trim() ? '全选搜索结果' : '全选'}
              </button>
              <button className="small" disabled={busy || !selected.size} onClick={() => setSelected(new Set())}>
                取消全选
              </button>
              <span className="small muted">已选 {selected.size} / {notAdded.length}
                {selected.size > selectedHere ? `，其中 ${selected.size - selectedHere} 个不在当前结果中` : ''}
              </span>
            </div>}
            <div className="table-wrap join-roster" style={{ maxHeight: '40vh' }}>
              <table>
                <thead>
                  <tr>
                    <th />
                    <th>商品</th>
                    <th>规格</th>
                    <th>商品编号</th>
                  </tr>
                </thead>
                <tbody>
                  {!visible.length && <tr><td colSpan={4} className="center">没找到符合条件的商品。</td></tr>}
                  {visible.map(v => (
                      <tr className="join-row" key={v.id}>
                        <td>
                          <input
                            type="checkbox"
                            checked={selected.has(v.id)}
                            aria-label={`选择 ${v.pname} ${v.name}`}
                            onChange={(e) => {
                              const s = new Set(selected);
                              if (e.target.checked) s.add(v.id);
                              else s.delete(v.id);
                              setSelected(s);
                            }}
                          />
                        </td>
                        <td>
                          {/* 同名商品靠封面和分类区分，光看名字容易勾错 */}
                          <span className="cell-product">
                            <AssetImage assetId={v.cover ?? null} alt={v.pname} className="row-thumb" />
                            <span className="cell-body">
                              <span>{v.pname}</span>
                              {v.category ? (
                                <span className="tiny muted" style={{ display: 'block' }}>
                                  {v.category}
                                </span>
                              ) : null}
                            </span>
                          </span>
                        </td>
                        <td>{v.name}</td>
                        <td className="tiny muted">{v.sku ?? '—'}</td>
                      </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div className="col">
            <div className="notice info">
              没有可添加的商品，请新建商品或切换分类。
            </div>
            <div className="row">
              {onCreateNew && <button className="primary" onClick={onCreateNew} disabled={busy}>
                新建并加入本场
              </button>}
            </div>
          </div>
        )}

        <ErrorBox message={error} />
      </div>
    </Modal>
  );
}

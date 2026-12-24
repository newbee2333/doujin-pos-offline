import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  activateEvent,
  addVariantsToEvent,
  bulkSetCategoryEnabled,
  checkEventReady,
  closeEvent,
  deleteDraftEvent,
  duplicateEvent,
  getActiveEvent,
  getEvent,
  getEventPaymentMethods,
  listEventConfigs,
  listEvents,
  listPaymentMethods,
  removeVariantsFromEvent,
  setEventPaymentEnabled,
  setVariantsEnabled,
  updateConfig,
  updatePaymentMethod
} from '../../services/events';
import { createAsset, getBundleComponentsBatch, listCategories, listProducts } from '../../services/catalog';
import { getVariantSales } from '../../services/reports';
import { initializeStock } from '../../services/inventory';
import { hashBytes, preparePaymentQr } from '../../domain/image';
import { countPendingOrders, getKioskMenu } from '../../services/orders';
import { resolveCurrentEventId, setCurrentEventId } from '../../services/system';
import { minorToInput, parseAmountToMinor } from '../../domain/money';
import { errorMessage, useApp } from '../../store';
import AssetEditor from '../AssetEditor';
import EventForm from '../EventForm';
import { AdjustStockModal } from '../AdjustStockModal';
import ReopenEventDialog from '../ReopenEventDialog';
import { Icon } from '../Icon';
import { AssetImage, ConfirmDialog, Modal, ErrorBox, InfoDot, Spinner, useAsync } from '../components';
import { CategoryManagerModal } from '../CategoryManager';
import AddProductsModal from './AddProductsModal';
import PromotionSettings from '../PromotionSettings';
import { ProductEditorModal } from '../ProductEditor';
import type { ProductWithVariants } from '../../services/catalog';

export default function StaffEventsPage() {
  const showToast = useApp((s) => s.showToast);
  const currentEventId = useApp((s) => s.currentEventId);
  const setCurrentEvent = useApp((s) => s.setCurrentEvent);
  const events = useAsync(() => listEvents(), []);
  const [params, setParams] = useSearchParams();
  const [switching, setSwitching] = useState(false);
  const bumpDataVersion = useApp(s => s.bumpDataVersion);
  const currentId = currentEventId;
  const current = events.data?.find(e => e.id === currentId);
  const closeForm = () => setParams({}, { replace: true });

  async function selectEvent(id: string) {
    if (useApp.getState().cart.length && !window.confirm('切换展会会清空当前购物车，确定切换？')) return;
    setSwitching(true);
    try {
      await setCurrentEventId(id);
      setCurrentEvent(id);
    } catch (err) {
      showToast(errorMessage(err));
    } finally {
      setSwitching(false);
    }
  }

  return (
    <div className="page events-page">
      <div className="page-head">
        <h1 style={{ margin: 0 }}>展会配置</h1>
        <span className="spacer" />
        <select
          value={currentId ?? ''}
          aria-label="切换展会"
          disabled={switching || !events.data?.length}
          onChange={e => void selectEvent(e.target.value)}
          className="event-switch"
        >
          <option value="" disabled>选择展会</option>
          {events.data?.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}（{e.status === 'active' ? '营业中' : e.status === 'closed' ? '已收摊' : '准备中'}）
            </option>
          ))}
        </select>
        <button
          className="primary"
          disabled={switching}
          onClick={() => setParams({ new: '1' }, { replace: true })}
        >
          <Icon name="plus" size={18} />新建展会
        </button>
      </div>

      {params.has('new') || (params.has('edit') && current) ? (
        <EventForm
          event={params.has('edit') ? current : undefined}
          onClose={closeForm}
          onSaved={id => {
            closeForm();
            if (currentId !== id) void selectEvent(id);
            else showToast('展会信息已更新');
            bumpDataVersion();
            events.reload();
          }}
        />
      ) : null}
      <ErrorBox message={events.error} />

      {!currentId ? (
        <div className="notice info" style={{ marginTop: 12 }}>
          还没有展会。
        </div>
      ) : (
        <EventDetail onEdit={() => setParams({ edit: '1' }, { replace: true })} key={currentId} eventId={currentId} onChanged={events.reload} showToast={showToast} />
      )}
    </div>
  );
}

function EventDetail({
  onEdit,
  eventId,
  onChanged,
  showToast
}: {
  onEdit: () => void;
  eventId: string;
  onChanged: () => void;
  showToast: (m: string) => void;
}) {
  const dataVersion = useApp(s => s.dataVersion);
  const event = useAsync(() => getEvent(eventId), [eventId, dataVersion]);
  const navigate = useNavigate();
  const setCurrentEvent = useApp((s) => s.setCurrentEvent);
  const bumpDataVersion = useApp((s) => s.bumpDataVersion);
  const methodQueueRef = useRef<Promise<void>>(Promise.resolve());
  const configs = useAsync(() => listEventConfigs(eventId), [eventId, dataVersion]);
  const methods = useAsync(() => listPaymentMethods(), []);
  const eventMethods = useAsync(() => getEventPaymentMethods(eventId), [eventId]);
  const products = useAsync(() => listProducts({ archived: false }), []);
  const cats = useAsync(() => listCategories(true), []);
  // 本场已售。跟着 configs 一起重取：下架/上架不改销量，但库存调整和成交会改。
  const sales = useAsync(() => getVariantSales(eventId), [eventId, configs.data]);
  const [ready, setReady] = useState<string[] | null>(null);
  const [stockTarget, setStockTarget] = useState<{ variantId: string; name: string } | null>(null);
  const [action, setAction] = useState<'copy' | 'delete' | 'more' | 'close' | null>(null);
  const [copyName, setCopyName] = useState('');
  const [params] = useSearchParams();
  const target = params.get('section');
  function jump(section: string) {
    const el = document.getElementById(section);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'start' });
  }
  const sectionsReady = !!event.data && !!configs.data;
  useEffect(() => {
    if (!target || !sectionsReady || !['roster', 'payment', 'offers'].includes(target)) return;
    const frame = requestAnimationFrame(() => jump(target));
    return () => cancelAnimationFrame(frame);
  }, [target, sectionsReady]);
  const [reopening, setReopening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [categoryFilter, setCategoryFilter] = useState('');
  const [query, setQuery] = useState('');
  // 支付方式开关使用乐观状态：避免写入完成前复选框回弹
  const [methodOn, setMethodOn] = useState<Record<string, boolean>>({});
  useEffect(() => { setReady(null); }, [configs.data, eventMethods.data, methods.data]);
  const [pinFor, setPinFor] = useState<Record<string, boolean>>({});
  // 表格里的三个开关（游客可见 / 精确库存 / 上架）也用乐观状态，理由和支付方式那两个一样：
  // 写入是异步的，直接写 checked={c.xxx === 1} 会让方框在写入完成前弹回旧值。
  // ⚠️ 批量操作动了哪个键，就必须把那个键的乐观值清掉 ——
  // 否则用户点完「批量下架」，屏幕会拿着旧乐观值把刚写进库的结果又盖回去。
  const [visibleOn, setVisibleOn] = useState<Record<string, boolean>>({});
  const [exactOn, setExactOn] = useState<Record<string, boolean>>({});
  const [enabledOn, setEnabledOn] = useState<Record<string, boolean>>({});
  const [managingCategories, setManagingCategories] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  // 参展商品表里的「编辑」直接用「商品」页那套完整编辑器；
  // 新建也走同一个弹窗（不再有展会页专属的精简表单）
  const [editingProduct, setEditingProduct] = useState<ProductWithVariants | null>(null);
  const [creatingProduct, setCreatingProduct] = useState(false);

  // 参展商品表的行来自 event_variant_configs，那里只有 product_id，
  // 没有封面和分类。回商品列表建一次索引，别每一行 find 三遍。
  const productById = useMemo(
    () => new Map((products.data ?? []).map((p) => [p.id, p])),
    [products.data]
  );
  const soldById = useMemo(
    () => new Map((sales.data ?? []).map((r) => [r.variant_id, Number(r.sold_units)])),
    [sales.data]
  );

  // 本场所有「组合套装」的规格 id。移除规格前要查它是不是某个套装的成分。
  const inEventBundleIds = useMemo(
    () => (configs.data ?? []).filter((c) => c.product_type === 'bundle').map((c) => c.variant_id).sort(),
    [configs.data]
  );
  const bundleComps = useAsync(
    () =>
      inEventBundleIds.length
        ? getBundleComponentsBatch(inEventBundleIds)
        : Promise.resolve(new Map<string, { component_variant_id: string }[]>()),
    [inEventBundleIds.join(','), configs.data]
  );

  /**
   * 成分 → 还在拿它当成分的本场套装。
   *
   * 只在「从本场移除」时用一次。这个缺口光看界面看不出来：
   * 库存页是按本场名册（event_variant_configs）渲染行的，移除之后这一行就没了，
   * 所以补货入口也没了；可套装还在按成分扣它的库存 ——
   * 现场真缺货了，摊主会发现「这件东西在扣，但我找不到地方给它加回去」。
   * 两个方向都只在名册里找，套装自己已经被移除的情况不算数。
   */
  const componentOwners = useMemo(() => {
    const owners = new Map<string, { variantId: string; name: string }[]>();
    const map = bundleComps.data;
    if (!map) return owners;
    const roster = configs.data ?? [];
    const inRoster = new Set(roster.map((c) => c.variant_id));
    const productName = new Map(roster.map((c) => [c.variant_id, c.product_name]));
    for (const [bundleVariantId, comps] of map) {
      if (!inRoster.has(bundleVariantId)) continue;
      const owner = { variantId: bundleVariantId, name: productName.get(bundleVariantId) ?? '套装' };
      for (const c of comps) {
        const arr = owners.get(c.component_variant_id);
        if (arr) arr.push(owner);
        else owners.set(c.component_variant_id, [owner]);
      }
    }
    return owners;
  }, [bundleComps.data, configs.data]);

  // 只在「第一次还没有数据」时占屏。
  // 原来是 `event.loading || configs.loading`，而 useAsync 每次 reload 都会把 loading 置 true ——
  // 于是每改一个开关（上架 / 游客可见 / 限购）整张表都会先被 Spinner 顶掉再重建。
  // 在 iPad 上表现为「点一下，表格闪一下」，同时把正在编辑的输入框和焦点一起丢掉。
  if ((event.loading && !event.data) || (configs.loading && !configs.data)) {
    return (
      <div className="center-page">
        <Spinner label="读取展会配置…" />
      </div>
    );
  }
  const ev = event.data;
  if (!ev) return <ErrorBox message="展会不存在" />;
  const currency = ev.currency;
  const cfgRows = configs.data ?? [];

  const hiddenCategories = new Set(cats.data?.filter(c => c.hidden).map(c => c.id));
  const categoryHidden = (productId: string) => hiddenCategories.has(productById.get(productId)?.category_id ?? '');
  const hiddenInMenu = cfgRows.filter(c => !c.archived && categoryHidden(c.product_id)
    && (enabledOn[c.variant_id] ?? c.enabled === 1) && (visibleOn[c.variant_id] ?? c.kiosk_visible === 1)).length;
  const needle = query.trim().toLowerCase();
  const visibleRows = cfgRows.filter(c => {
    if (categoryFilter && productById.get(c.product_id)?.category_id !== categoryFilter) return false;
    return !needle || [c.product_name, c.variant_name, c.sku, productById.get(c.product_id)?.short_name]
      .some(name => name?.toLowerCase().includes(needle));
  });
  const shownSelection = visibleRows.map(c => c.variant_id).filter(id => selected.has(id));
  const rosterIds = new Set(cfgRows.map((c) => c.variant_id));
  const notAdded = (products.data ?? []).flatMap((p) =>
    p.variants
      .filter((v) => !rosterIds.has(v.id) && (!categoryFilter || p.category_id === categoryFilter))
      .map((v) => ({
        ...v,
        pname: p.name,
        ptype: p.type,
        cover: p.cover_asset_id,
        category: p.category_name
      }))
  );

  async function refreshReady() {
    try {
      setError(null);
      await methodQueueRef.current;
      const issues = await checkEventReady(eventId);
      if (!issues.length && !(await getKioskMenu(eventId)).length) {
        issues.push('菜单里还没有商品。请检查上架状态、游客可见和分类设置。');
      }
      setReady(issues);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function openEvent() {
    await methodQueueRef.current;
    const issues = await checkEventReady(eventId);
    if (issues.length) {
      setReady(issues);
      return false;
    }
    const active = await getActiveEvent();
    if (active && active.id !== eventId) {
      const pending = await countPendingOrders(active.id);
      if (pending) throw new Error(`「${active.name}」还有 ${pending} 笔待付款。请先切回该场处理订单。`);
    }
    const notes: string[] = [];
    if (active && active.id !== eventId) notes.push(`「${active.name}」会同时收摊。`);
    if (!(await getKioskMenu(eventId)).length) notes.push('游客菜单还是空的。');
    if (notes.length && !window.confirm(`${notes.join('')}确定为「${ev?.name}」开场吗？`)) return false;
    await activateEvent(eventId);
  }

  /**
   * 批量改上架状态。
   *
   * 原来这里两件事都缺：
   *  1. 没有 try/catch —— 写失败会变成一条 unhandled rejection，屏幕上什么都不发生；
   *  2. 没有清乐观值 —— 而「全选」那个表头复选框是**非受控**的，
   *     只要用户中途取消过某一行，它就仍然显示已勾选，于是「批量下架」静默地只作用于一部分行。
   *     用户看到的是「批量下架只下架了几个」，从界面上完全看不出为什么。
   */
  async function bulkEnabled(ids: string[], enabled: boolean, label: string) {
    if (!ids.length) {
      showToast('先勾选要操作的规格');
      return;
    }
    try {
      await setVariantsEnabled(eventId, ids, enabled);
      setEnabledOn({});
      configs.reload();
      showToast(`${label}：${ids.length} 个规格已${enabled ? '上架' : '下架'}`);
    } catch (e) {
      showToast(errorMessage(e));
    }
  }

  /**
   * 从本场移除（不是下架）。
   *
   * 之前只有上下架 —— 不在本场卖的商品会一直留在表里占一行，
   * 想清干净只能靠「删除展会」或者改库。移除是整行去掉。
   * 已经卖出去的件数要提前说出来：报表与库存流水都不受影响，免得摊主以为会丢账。
   */
  async function removeFromEvent(ids: string[]) {
    if (!ids.length) {
      showToast('先勾选要移除的规格');
      return;
    }
    const sold = ids.reduce((a, id) => a + (soldById.get(id) ?? 0), 0);
    const what = ids.length === 1 ? `「${cfgRows.find((c) => c.variant_id === ids[0])?.product_name ?? '这件'}」` : `选中的 ${ids.length} 个规格`;
    const soldNote = sold > 0 ? `本场已售的 ${sold} 件仍计入报表。` : '';

    // 仍被本场套装当成分的，单独警告一句。这次一起移除的套装不算 —— 移完就没它了。
    const removing = new Set(ids);
    const stillUsed: string[] = [];
    for (const id of ids) {
      const owners = (componentOwners.get(id) ?? []).filter((o) => !removing.has(o.variantId));
      if (!owners.length) continue;
      const row = cfgRows.find((c) => c.variant_id === id);
      const self =
        ids.length === 1 && row
          ? `「${row.product_name}${row.variant_name ? ` · ${row.variant_name}` : ''}」`
          : `「${row?.product_name ?? '其中一个规格'}」`;
      stillUsed.push(`套装${owners.map(o => `「${o.name}」`).join('、')}还会用到${self}`);
    }
    const bundleNote = stillUsed.length
      ? `\n\n${stillUsed.join('。')}。移除后，卖套装仍会扣这些单品的库存。你可以在「库存」里补货。`
      : '';

    if (
      !window.confirm(
        `从本场移除${what}吗？本场价格和上架设置将清除，商品和库存记录会保留。${soldNote}${bundleNote}`
      )
    ) {
      return;
    }
    try {
      await removeVariantsFromEvent(eventId, ids);
      setSelected((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setEnabledOn({});
      setVisibleOn({});
      setExactOn({});
      configs.reload();
      showToast(`已从本场移除 ${ids.length} 个规格`);
    } catch (e) {
      showToast(errorMessage(e));
    }
  }

  async function run(fn: () => Promise<void | false>, ok: string) {
    setBusy(true);
    setError(null);
    try {
      if (await fn() === false) return;
      showToast(ok);
      bumpDataVersion();
      event.reload();
      configs.reload();
      onChanged();
      setReady(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {reopening ? <ReopenEventDialog eventId={eventId} name={ev.name} onClose={() => setReopening(false)} onDone={() => {
        setReopening(false);
        showToast('已重新打开');
        bumpDataVersion();
        event.reload(); configs.reload(); onChanged(); setReady(null);
      }} /> : null}
      {action === 'copy' && (
        <Modal title="复制展会" onClose={busy ? undefined : () => setAction(null)}
          actions={<>
            <button disabled={busy} onClick={() => setAction(null)}>取消</button>
            <button className="primary" disabled={busy || !copyName.trim()} onClick={() => run(async () => {
              const id = await duplicateEvent(eventId, copyName.trim());
              await setCurrentEventId(id);
              setAction(null);
              setCurrentEvent(id);
            }, '已切换到新展会，请填写本场库存')}>复制并切换</button>
          </>}>
          <p>沿用「{ev.name}」的商品、价格、优惠和收款方式。新展会需要重新填写库存。</p>
          <label className="field"><span>新展会名称</span>
            <input autoFocus value={copyName} onChange={e => setCopyName(e.target.value)} />
          </label>
          <ErrorBox message={error} />
        </Modal>
      )}
      {action === 'close' && (
        <ConfirmDialog title={'确认「' + ev.name + '」收摊？'}
          message="收摊后，顾客不能再下单。你可以在「报表与收摊」核对现金和结算。"
          confirmText="确认收摊" busy={busy} onCancel={() => setAction(null)}
          onConfirm={async () => {
            await run(() => closeEvent(eventId), '已收摊');
            setAction(null);
          }} />
      )}
      {action === 'delete' && (
        <ConfirmDialog title={'删除展会「' + ev.name + '」？'} message="本场设置会被删除，商品仍保留在商品库。"
          danger confirmText="删除展会" busy={busy} onCancel={() => setAction(null)}
          onConfirm={async () => {
            setBusy(true);
            setError(null);
            try {
              await deleteDraftEvent(eventId);
              setCurrentEvent(await resolveCurrentEventId());
              bumpDataVersion();
              showToast('已删除展会');
              onChanged();
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
              setAction(null);
            }
          }} />
      )}
      {action === 'more' && (
        <Modal title="管理展会" onClose={() => setAction(null)} className="event-more">
          <h3>{ev.name}</h3>
          <button className="desk-jump" onClick={() => { setAction(null); onEdit(); }}>
            <Icon name="edit" />修改展会信息<Icon name="next" size={16} />
          </button>
          <button className="desk-jump" onClick={() => {
            setError(null); setCopyName(ev.name + '（副本）'); setAction('copy');
          }}><Icon name="calendar" />复制展会<Icon name="next" size={16} /></button>
          {ev.status === 'draft' &&
            <button className="desk-jump cancel-order" onClick={() => setAction('delete')}>
              <Icon name="trash" />删除展会<Icon name="next" size={16} />
            </button>}
        </Modal>
      )}
      <section className="event-identity" aria-label="展会信息">
        <div>
          <div className="row">
            <h2>{ev.name}</h2>
            <span className={'badge ' + (ev.status === 'active' ? 'ok' : '')}>
              {ev.status === 'active' ? '营业中' : ev.status === 'closed' ? '已收摊' : '准备中'}
            </span>
          </div>
          <p className="small muted">
            {ev.booth_number && '摊位 ' + ev.booth_number + ' · '}
            {ev.start_date && ev.start_date + (ev.end_date && ev.end_date !== ev.start_date ? ' 至 ' + ev.end_date : '') + ' · '}
            {currency === 'CNY' ? '人民币' : '日元'}
          </p>
        </div>
        <div className="row">
          {ev.status === 'draft' && <button disabled={busy} onClick={refreshReady}>检查开场条件</button>}
          {ev.status === 'draft' && <button className="primary" disabled={busy}
            onClick={() => run(openEvent, '已开场')}><Icon name="stall" size={18} />开场</button>}
          {ev.status === 'active' && <button disabled={busy} onClick={() => setAction('close')}>收摊</button>}
          {ev.status === 'closed' && <button disabled={busy} onClick={() => setReopening(true)}>重新打开</button>}
          <button aria-label="管理展会" title="管理展会" disabled={busy} onClick={() => setAction('more')}>
            <Icon name="more" size={21} />
          </button>
        </div>
      </section>
      {ready && (ready.length ?
        <div className="notice" role="alert">{ready.map(issue => <div key={issue}>{issue}</div>)}</div> :
        <div className="notice ok" role="status">满足开场条件</div>)}
      <ErrorBox message={error ?? configs.error ?? products.error ?? event.error} />

      <nav aria-label="展会配置分区" className="event-jumps">
        <button onClick={() => jump('roster')}><Icon name="book" size={18} />参展商品 <b>{cfgRows.length}</b></button>
        <button onClick={() => jump('payment')}><Icon name="cash" size={18} />收款方式 <b>{eventMethods.data?.length ?? 0}</b></button>
        <button onClick={() => jump('offers')}><Icon name="coupon" size={18} />优惠活动</button>
        <button onClick={() => navigate('/preview')}><Icon name="preview" size={18} />菜单预览</button>
      </nav>
      <section className="card roster-config" id="roster" tabIndex={-1}>
        <div className="section-heading">
          <h2>参展商品</h2>
          <button className="primary" onClick={() => setShowAdd(true)}>
            <Icon name="plus" size={18} />添加商品
          </button>
        </div>
        <p className="small muted roster-help">
          价格和库存会自动保存。勾选「上架」和「游客可见」后，商品才会出现在菜单里。
        </p>
        {hiddenInMenu > 0 && <div className="notice row">
          <span>有 {hiddenInMenu} 个规格所在的分类已隐藏，顾客看不到。</span>
          <button className="small" onClick={() => setManagingCategories(true)}>分类管理</button>
        </div>}
        <div className="row roster-filters">
          <select aria-label="按分类筛选" value={categoryFilter} onChange={e => { setCategoryFilter(e.target.value); setSelected(new Set()); }} style={{ maxWidth: 200 }}>
            <option value="">全部分类</option>
            {cats.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}{c.hidden ? '（已隐藏）' : ''}
              </option>
            ))}
          </select>
          {!needle && notAdded.length > 0 && <>
            <select
              aria-label="从商品库快速加入"
              value=""
              onChange={async (e) => {
                const variantId = e.target.value;
                if (!variantId) return;
                try {
                  await addVariantsToEvent(eventId, [variantId]);
                  setQuery('');
                  configs.reload();
                } catch (err) {
                  showToast(errorMessage(err));
                }
              }}
              style={{ maxWidth: 320 }}
            >
              <option value="">从商品库快速加入…</option>
              {notAdded.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.pname}（{v.name}）
                </option>
              ))}
            </select>
            <button
              onClick={async () => {
                try {
                  await addVariantsToEvent(
                    eventId,
                    notAdded.map((v) => v.id)
                  );
                  configs.reload();
                  showToast(`已加入 ${notAdded.length} 个规格`);
                } catch (e) {
                  showToast(errorMessage(e));
                }
              }}
              title={`加入剩余 ${notAdded.length} 个规格`}
            >
              {categoryFilter ? '本分类全部加入' : '全部加入本场'}
            </button>
          </>}
          {categoryFilter && !needle ? (
            <>
              {/* 整类上下架也走同一个「清乐观值 + 提示」的路径，
                  否则整类的行内方框会停在旧值上，看起来和批量按钮一样「没反应」。 */}
              <button
                onClick={async () => {
                  try {
                    await bulkSetCategoryEnabled(eventId, categoryFilter, true);
                    setEnabledOn({});
                    configs.reload();
                    showToast('本分类已上架');
                  } catch (e) {
                    showToast(errorMessage(e));
                  }
                }}
              >
                本分类上架
              </button>
              <button
                onClick={async () => {
                  try {
                    await bulkSetCategoryEnabled(eventId, categoryFilter, false);
                    setEnabledOn({});
                    configs.reload();
                    showToast('本分类已下架');
                  } catch (e) {
                    showToast(errorMessage(e));
                  }
                }}
              >
                本分类下架
              </button>
            </>
          ) : null}
        </div>

        {cfgRows.length > 0 && <div className="row roster-search">
          <input type="search" aria-label="搜索参展商品" placeholder="搜本场商品、规格或编号" value={query}
            style={{ flex: '1 1 190px', maxWidth: 320 }} onChange={e => { setQuery(e.target.value); setSelected(new Set()); }} />
          <span className="small muted">显示 {visibleRows.length} / {cfgRows.length} 个规格</span>
          {(query || categoryFilter) && <button className="small ghost" onClick={() => { setCategoryFilter(''); setQuery(''); setSelected(new Set()); }}>清除筛选</button>}
        </div>}
        {shownSelection.length ? (
          <div className="row roster-batch">
            <span className="small muted">已选 {shownSelection.length} / {visibleRows.length}</span>
            <button onClick={() => void bulkEnabled(shownSelection, true, '批量上架')}>
              批量上架
            </button>
            <button onClick={() => void bulkEnabled(shownSelection, false, '批量下架')}>
              批量下架
            </button>
            <button onClick={() => void removeFromEvent(shownSelection)} title="移除本场价格和上架设置，保留库存记录">
              批量移除本场
            </button>
            <button className="ghost" onClick={() => setSelected(new Set())}>
              取消选择
            </button>
          </div>
        ) : null}
        <div className="table-wrap event-roster" style={{ marginTop: 10 }}>
          <table>
            <thead>
              <tr>
                <th>
                  {/* 受控 + 三态。
                      原来这个框是非受控的：用户取消掉某一行之后，它仍然显示「已勾选」，
                      于是「批量下架」只作用于剩下的那几行 —— 屏幕上看起来就是
                      「批量下架只下架了一部分」，而且没有任何提示说明为什么。
                      indeterminate 只能走 DOM（React 没有这个 prop），所以放在 ref 里设。 */}
                  <input
                    type="checkbox"
                    aria-label="全选参展商品"
                    disabled={!visibleRows.length}
                    checked={shownSelection.length > 0 && shownSelection.length === visibleRows.length}
                    ref={(el) => {
                      if (el) el.indeterminate = shownSelection.length > 0 && shownSelection.length < visibleRows.length;
                    }}
                    onChange={(e) => {
                      setSelected(e.target.checked ? new Set(visibleRows.map((c) => c.variant_id)) : new Set());
                    }}
                  />
                </th>
                <th>商品</th>
                <th>本场价格</th>
                <th className="num">
                  库存 · 已售
                  <InfoDot text="「剩」已扣除预留件数。「已售」只算已完成的订单。「备」指初始库存，不含补货。" />
                </th>
                <th>限购</th>
                <th>游客可见</th>
                <th>
                  精确库存
                  <InfoDot text="勾选后，顾客能看到剩余件数。未勾选时只提示少量或售罄。" />
                </th>
                <th>上架</th>
              </tr>
            </thead>
            <tbody>
              {!cfgRows.length ? (
                <tr>
                  <td colSpan={8} className="center" style={{ padding: '36px 12px' }}>
                    <div className="muted">本场还没有商品。</div>
                  </td>
                </tr>
              ) : null}
              {!!cfgRows.length && !visibleRows.length && <tr><td colSpan={8} className="muted center">没有符合条件的商品。</td></tr>}
              {visibleRows.map((c) => (
                <tr className="roster-row" key={c.variant_id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${c.product_name}`}
                      checked={selected.has(c.variant_id)}
                      onChange={(e) => {
                        const s = new Set(selected);
                        if (e.target.checked) s.add(c.variant_id);
                        else s.delete(c.variant_id);
                        setSelected(s);
                      }}
                    />
                  </td>
                  <td>
                    <span className="cell-product">
                      <AssetImage
                        assetId={productById.get(c.product_id)?.cover_asset_id ?? null}
                        alt={c.product_name}
                        className="row-thumb"
                      />
                      <span className="cell-body">
                        <span className="row tight" style={{ gap: 6, alignItems: 'baseline' }}>
                          {/* .cell-name 是给验收脚本用的稳定抓手：
                              这一格里还有「编辑」按钮和收银缩略图，靠 innerText 取商品名
                              会连按钮文字一起带上。 */}
                          <span className="cell-name">{c.product_name}</span>
                          {c.archived === 1 && <span className="badge">已归档</span>}
                          {categoryHidden(c.product_id) && <span className="badge warn">分类已隐藏</span>}
                          {/* 参展商品也要能改商品属性，否则在展会现场发现名字写错、
                              没配封面，就得切到「商品」页再翻回来找这一件 */}
                          <button
                            className="small ghost"
                            title="编辑商品信息"
                            onClick={() => {
                              const p = productById.get(c.product_id);
                              if (p) setEditingProduct(p);
                              else showToast('商品已被归档或删除，请到「商品」页处理');
                            }}
                          >
                            编辑
                          </button>
                          {/* 移除 = 整行从本场去掉，不是下架。
                              原来只有上下架，不在本场卖的商品会永远占着一行。 */}
                          <button
                            className="small ghost"
                            title="移除本场价格和上架设置，保留商品和库存记录"
                            onClick={() => void removeFromEvent([c.variant_id])}
                          >
                            移除
                          </button>
                        </span>
                        {/* 副标题原来第三段是商品类型（normal / bundle…）。
                            类型在英文标识符里看不出意义，中文那版（「普通库存」）又和
                            「初始库存」列的语境打架——换成分类，才知道这件摆在哪一区。 */}
                        <div className="tiny muted">
                          {[
                            c.variant_name,
                            productById.get(c.product_id)?.category_name ?? '未分类',
                            c.sku
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </span>
                    </span>
                  </td>
                  <td data-field="本场价格">
                    {c.product_type === 'gift' ? (
                      <span className="badge">赠品 0</span>
                    ) : (
                      <input
                        key={`${c.variant_id}:${currency}:${c.event_price_minor ?? 'null'}`}
                        type="text"
                        inputMode={currency === 'JPY' ? 'numeric' : 'decimal'}
                        aria-label={`${c.product_name} 本场价格`}
                        disabled={ev.status === 'closed'}
                        defaultValue={c.event_price_minor === null ? '' : minorToInput(c.event_price_minor, currency)}
                        placeholder={currency === 'CNY' ? '0.00' : '0'}
                        style={{ maxWidth: 120 }}
                        onBlur={async (e) => {
                          const raw = e.target.value.trim();
                          try {
                            if (!raw && c.event_price_minor == null) return;
                            if (!raw) {
                              await updateConfig(eventId, c.variant_id, { event_price_minor: null });
                              configs.reload();
                              return;
                            }
                            const v = parseAmountToMinor(raw, currency);
                            if (v === c.event_price_minor) return;
                            await updateConfig(eventId, c.variant_id, { event_price_minor: v });
                            configs.reload();
                          } catch (err) {
                            e.target.value = c.event_price_minor === null ? '' : minorToInput(c.event_price_minor, currency);
                            showToast(errorMessage(err));
                          }
                        }}
                      />
                    )}
                  </td>
                  <td className="num" data-field="库存 · 已售">
                    {c.product_type === 'non_stock' || c.product_type === 'bundle' ? (
                      // 不计库存/套装本来就没有库存，但「卖了多少」照样要看
                      <span className="tiny muted">已售 {soldById.get(c.variant_id) ?? 0}</span>
                    ) : c.initial_stock === null ? (
                      <input
                        type="number"
                        min={0}
                        placeholder="0"
                        aria-label={`${c.product_name} 初始库存`}
                        style={{ maxWidth: 90 }}
                        onBlur={async (e) => {
                          const raw = e.target.value.trim();
                          if (raw === '') return;
                          const v = Number(raw);
                          if (!Number.isSafeInteger(v) || v < 0) {
                            e.target.value = '';
                            showToast('库存请填 0 或正整数');
                            return;
                          }
                          try {
                            await initializeStock(eventId, c.variant_id, v);
                            configs.reload();
                          } catch (err) {
                            e.target.value = '';
                            showToast(errorMessage(err));
                          }
                        }}
                      />
                    ) : (
                      // 已设过库存：数字本身不可改，改动必须走「调整」——要选原因并记入流水。
                      //
                      // 原来这里是两列：「初始库存」和「可用」。开场之后初始库存就是一个
                      // 永远不动的数字，真正要看的「卖了多少」反而没有 —— 得翻到报表页。
                      // 现在并成一格：第一行是「剩多少 · 卖了多少」，第二行才是「带了备货多少」
                      // 和调整入口。列数没变，但营业中一眼能拿到的信息多了一条。
                      <span className="stock-cell">
                        <span className="row tight" style={{ justifyContent: 'flex-end', gap: 8 }}>
                          <span className="strong">
                            剩 {c.physical_stock === null ? '—' : c.physical_stock - (c.reserved_stock ?? 0)}
                          </span>
                          <span className="tiny muted">已售 {soldById.get(c.variant_id) ?? 0}</span>
                        </span>
                        <span className="row tight" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          <span className="tiny muted">备 {c.initial_stock}</span>
                          <button
                            className="small ghost"
                            title="调整后会记入库存流水"
                            onClick={() => setStockTarget({ variantId: c.variant_id, name: c.product_name })}
                          >
                            调整
                          </button>
                        </span>
                      </span>
                    )}
                  </td>
                  <td className="num" data-field="每单限购">
                    <input
                      type="number"
                      min={1}
                      defaultValue={c.purchase_limit ?? ''}
                      placeholder="不限"
                      aria-label={`${c.product_name} 限购`}
                      style={{ maxWidth: 80 }}
                      onBlur={async (e) => {
                        try {
                          if (e.target.validity.badInput) throw new Error('限购数量请填正整数，不限购就留空');
                          const next = e.target.value ? Number(e.target.value) : null;
                          if (next === c.purchase_limit) return;
                          await updateConfig(eventId, c.variant_id, { purchase_limit: next });
                          configs.reload();
                        } catch (err) {
                          e.target.value = String(c.purchase_limit ?? '');
                          showToast(errorMessage(err));
                        }
                      }}
                    />
                  </td>
                  <td data-field="游客可见">
                    {/* 受控 + 乐观值。写库是异步的，直接绑 checked={c.kiosk_visible === 1}
                        会让方框在写入期间弹回旧值 —— 这几个开关都不 reload，弹回后就再也不动了。 */}
                    <input
                      type="checkbox"
                      aria-label={`${c.product_name} 游客可见`}
                      checked={visibleOn[c.variant_id] ?? c.kiosk_visible === 1}
                      onChange={async (e) => {
                        const value = e.target.checked;
                        setVisibleOn((s) => ({ ...s, [c.variant_id]: value }));
                        try {
                          await updateConfig(eventId, c.variant_id, { kiosk_visible: value ? 1 : 0 });
                          setReady(null);
                        } catch (err) {
                          setVisibleOn((s) => ({ ...s, [c.variant_id]: !value }));
                          showToast(errorMessage(err));
                        }
                      }}
                    />
                  </td>
                  <td data-field="精确库存">
                    <input
                      type="checkbox"
                      aria-label={`${c.product_name} 精确库存`}
                      checked={exactOn[c.variant_id] ?? c.show_exact_stock === 1}
                      onChange={async (e) => {
                        const value = e.target.checked;
                        setExactOn((s) => ({ ...s, [c.variant_id]: value }));
                        try {
                          await updateConfig(eventId, c.variant_id, { show_exact_stock: value ? 1 : 0 });
                        } catch (err) {
                          setExactOn((s) => ({ ...s, [c.variant_id]: !value }));
                          showToast(errorMessage(err));
                        }
                      }}
                    />
                  </td>
                  <td data-field="上架">
                    {/* 上架：受控 + 乐观值。原来是非受控的 defaultChecked，
                        批量操作改了库之后行内方框不会跟着变（除非整表被重建）。 */}
                    <input
                      type="checkbox"
                      aria-label={`${c.product_name} 上架`}
                      checked={enabledOn[c.variant_id] ?? c.enabled === 1}
                      onChange={async (e) => {
                        const value = e.target.checked;
                        setEnabledOn((s) => ({ ...s, [c.variant_id]: value }));
                        try {
                          await updateConfig(eventId, c.variant_id, { enabled: value ? 1 : 0 });
                          configs.reload();
                        } catch (err) {
                          setEnabledOn((s) => ({ ...s, [c.variant_id]: !value }));
                          showToast(errorMessage(err));
                        }
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {stockTarget ? (
          <AdjustStockModal
            eventId={eventId}
            variantId={stockTarget.variantId}
            name={stockTarget.name}
            onClose={() => setStockTarget(null)}
            onDone={() => {
              setStockTarget(null);
              configs.reload();
            }}
          />
        ) : null}

      </section>
      <section className="card payment-config" id="payment" tabIndex={-1}>
        <div className="section-heading">
          <h2>收款方式</h2>
          <button className="small ghost" onClick={() => jump('roster')}>返回参展商品</button>
        </div>
        <p className="small muted">
          只勾选本场要用的方式。更换收款码或修改密码验证设置，会影响所有展会。
        </p>
        <ErrorBox message={methods.error || eventMethods.error} />
        <div className="payment-rows">
          {methods.data?.map((m) => {
            const requirePin = pinFor[m.id] ?? m.confirm_requires_pin === 1;
            const on = methodOn[m.id] ?? (eventMethods.data ?? []).some((x) => x.id === m.id);
            return (
              <div key={m.id} className={'row payment-row' + (on ? ' enabled' : '')}>
                <label className="check payment-name">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!eventMethods.data || !!eventMethods.error}
                    onChange={e => {
                      const value = e.target.checked;
                      setMethodOn(prev => ({ ...prev, [m.id]: value }));
                      methodQueueRef.current = methodQueueRef.current.then(async () => {
                        try {
                          await setEventPaymentEnabled(eventId, m.id, value);
                          eventMethods.reload();
                        } catch (err) {
                          setMethodOn(prev => ({ ...prev, [m.id]: !value }));
                          showToast(errorMessage(err));
                        }
                      });
                    }}
                  />
                  <Icon name={m.type} size={19} />{m.name}
                  {m.type === 'qr_payment' && on && !m.qr_asset_id && <span className="badge warn">还缺收款码</span>}
                </label>
                <div className="col">
                  <label className="check">
                  <input
                    type="checkbox"
                    checked={requirePin}
                    aria-label={`${m.name}收款时验证密码`}
                    onChange={async (e) => {
                      const value = e.target.checked;
                      setPinFor((s) => ({ ...s, [m.id]: value }));
                      try {
                        await updatePaymentMethod(m.id, { confirm_requires_pin: value });
                        methods.reload();
                      } catch (err) {
                        setPinFor((s) => ({ ...s, [m.id]: !value }));
                        showToast(errorMessage(err));
                      }
                    }}
                  />
                    收款时验证密码
                  </label>
                  {!requirePin && <span className="small notice warn">任何人都能在领货券上确认收款。</span>}
                </div>
                {m.type === 'qr_payment' ? (
                  <div className="method-qr">
                    <AssetEditor
                      label="收款码"
                      assetId={m.qr_asset_id}
                      lossless
                      onChange={id => void updatePaymentMethod(m.id, { qr_asset_id: id }).then(methods.reload).catch(err => showToast(errorMessage(err)))}
                      onPick={async (file) => {
                        const prepared = await preparePaymentQr(file);
                        const id = await createAsset(
                          prepared.mimeType,
                          prepared.width,
                          prepared.height,
                          prepared.bytes,
                          await hashBytes(prepared.bytes)
                        );
                        await updatePaymentMethod(m.id, { qr_asset_id: id });
                        methods.reload();
                      }}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
      <div id="offers" tabIndex={-1}>
        <PromotionSettings key={currency} eventId={eventId} currency={currency} disabled={ev.status === 'closed'}/>
      </div>

      {managingCategories && <CategoryManagerModal categories={cats.data ?? []}
        onClose={() => setManagingCategories(false)}
        onChanged={() => { cats.reload(); products.reload(); setReady(null); }} />}
      {showAdd ? (
        <AddProductsModal
          eventId={eventId}
          notAdded={notAdded}
          onClose={() => setShowAdd(false)}
          onCreateNew={() => {
            setShowAdd(false);
            setCreatingProduct(true);
          }}
          onAdded={() => {
            setQuery('');
            configs.reload();
            products.reload();
            setShowAdd(false);
          }}
        />
      ) : null}

      {creatingProduct ? (
        <ProductEditorModal
          mode="create"
          categories={cats.data ?? []}
          defaultCurrency={currency}
          onClose={() => setCreatingProduct(false)}
          onSaved={async ({ variantId }) => {
            setCreatingProduct(false);
            // 新建完顺手加进本场——「添加商品到本场」里点的新建，目的就是加进来
            if (variantId) {
              try {
                await addVariantsToEvent(eventId, [variantId]);
                setQuery('');
                setCategoryFilter('');
                setSelected(new Set());
                showToast('已创建并加入本场');
              } catch (e) {
                showToast(errorMessage(e));
              }
            }
            configs.reload();
            products.reload();
          }}
        />
      ) : null}

      {editingProduct ? (
        <ProductEditorModal
          mode="edit"
          product={editingProduct}
          categories={cats.data ?? []}
          onClose={() => setEditingProduct(null)}
          onSaved={() => {
            setEditingProduct(null);
            configs.reload();
            products.reload();
          }}
        />
      ) : null}
    </>
  );
}

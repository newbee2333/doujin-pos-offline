import { useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Currency } from '../domain/types';
import { formatAmountOnly, formatMoney, minorToInput, parseAmountToMinor } from '../domain/money';
import { adjustedUnit, automaticUnit, type PriceAdjustment, type PromotionRules } from '../domain/pricing';
import { getPromotions, savePromotions } from '../services/promotions';
import { listEventConfigs, type EventConfigRow } from '../services/events';
import { listCategories, listProducts } from '../services/catalog';
import { DeskSearch, Filters } from './Workspace';
import { Icon } from './Icon';
import { errorMessage } from '../store';
import { AssetImage, ConfirmDialog, ErrorBox, Modal, Spinner, useAsync } from './components';

/** Keep event setup short; prices are edited in a dedicated visual workspace. */
export default function PromotionSettings({ eventId, currency, disabled }: { eventId: string; currency: Currency; disabled: boolean }) {
  const state = useAsync(() => getPromotions(eventId), [eventId]);
  const count = Object.keys(state.data?.prices ?? {}).length;
  const summary = [
    count ? count + ' 个规格有活动价' : '',
    ...(state.data?.tiers.map(t => '满 ' + formatAmountOnly(t.threshold, currency) + ' 减 ' + formatAmountOnly(t.reduction, currency)) ?? [])
  ].filter(Boolean).join(' · ');
  return <section className="card promotion-settings promotion-entry">
    <div><h2>优惠活动</h2>
      {state.data && <span className="small muted">{summary || '还没有优惠，可设置单品折扣或满减。'}</span>}
      <ErrorBox message={state.error}/>
    </div>
    <Link className="btn primary" to={`/staff/promotions?event=${encodeURIComponent(eventId)}`}>{disabled ? '查看优惠活动' : '设置优惠活动'}</Link>
  </section>;
}
async function loadWorkspace(eventId: string) {
  const [rules, configs, categories, products] = await Promise.all([getPromotions(eventId), listEventConfigs(eventId), listCategories(true), listProducts({})]);
  return { rules, configs, categories, products };
}
export function PromotionWorkspace({ eventId, currency, disabled }: { eventId: string; currency: Currency; disabled: boolean }) {
  const state = useAsync(() => loadWorkspace(eventId), [eventId]);
  if (state.loading) return <Spinner label="读取优惠与商品…" />;
  if (!state.data) return <ErrorBox message={state.error} />;
  return <PromotionForm key={eventId} data={state.data} eventId={eventId} currency={currency} disabled={disabled}/>;
}
type TierDraft = { threshold: string; reduction: string };
const tierDrafts = (rules: PromotionRules, currency: Currency): TierDraft[] => rules.tiers.map(t => ({ threshold: minorToInput(t.threshold, currency), reduction: minorToInput(t.reduction, currency) }));
const fingerprint = (rules: PromotionRules, tiers: TierDraft[]) => JSON.stringify({ prices: rules.prices, eligible: rules.eligible, tiers });
const discountLabel = (value?: PriceAdjustment) => value?.kind === 'rate' ? `${value.value / 1000} 折` : value ? '特价' : '';

function PromotionForm({ data, eventId, currency, disabled }: {
  data: Awaited<ReturnType<typeof loadWorkspace>>; eventId: string; currency: Currency; disabled: boolean;
}) {
  const [rules, setRules] = useState(data.rules);
  const [savedRules, setSavedRules] = useState(data.rules);
  const [tiers, setTiers] = useState(tierDrafts(data.rules, currency));
  const [selected, setSelected] = useState<string[]>([]);
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState('');
  const [onlyDiscounted, setOnlyDiscounted] = useState(false);
  const [editing, setEditing] = useState<{ ids: string[]; scope: string; batch: boolean } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const products = new Map(data.products.map(p => [p.id, p]));
  const available = data.configs.filter(c => c.enabled && !c.archived && c.product_type !== 'gift');
  const inCategory = available.filter(c => !category || products.get(c.product_id)?.category_id === category);
  const rows = inCategory.filter(c => (!onlyDiscounted || !!rules.prices[c.variant_id]) && `${c.product_name} ${c.variant_name} ${c.sku ?? ''}`.toLowerCase().includes(keyword.trim().toLowerCase()));
  const selectable = rows.filter(c => c.event_price_minor !== null).map(c => c.variant_id);
  const categoryTargets = inCategory.filter(c => c.event_price_minor !== null).map(c => c.variant_id);
  const dirty = fingerprint(rules, tiers) !== fingerprint(savedRules, tierDrafts(savedRules, currency));
  const outsideSelection = selected.filter(id => !selectable.includes(id)).length;
  const activeCategories = data.categories.filter(cat => available.some(c => products.get(c.product_id)?.category_id === cat.id));
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    const guardNavigation = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || link.hasAttribute('download')) return;
      const destination = new URL(link.href);
      if (destination.origin !== location.origin || destination.href === location.href) return;
      event.preventDefault(); event.stopPropagation(); setLeaving(destination.pathname + destination.search + destination.hash);
    };
    window.addEventListener('beforeunload', guard);
    document.addEventListener('click', guardNavigation, true);
    return () => { window.removeEventListener('beforeunload', guard); document.removeEventListener('click', guardNavigation, true); };
  }, [dirty]);
  function restore(ids: string[]) {
    const prices = { ...rules.prices }; ids.forEach(id => { delete prices[id]; });
    setRules({ ...rules, prices }); setError(null);
  }
  async function save() {
    if (disabled || busy) return;
    setBusy(true); setError(null);
    try {
      // 自动清理已下架、已移除、已清空本场价或特价高于现行参考价的残留项，避免整场优惠无法保存
      const availableMap = new Map(available.map(c => [c.variant_id, c]));
      const cleanPrices: PromotionRules['prices'] = {};
      for (const [id, adj] of Object.entries(rules.prices)) {
        const cfg = availableMap.get(id);
        if (!cfg || cfg.event_price_minor === null) continue;
        if (adj.kind === 'price' && adj.value > cfg.event_price_minor) continue;
        cleanPrices[id] = adj;
      }
      const eligible = rules.eligible?.filter(id => availableMap.get(id)?.event_price_minor != null) ?? null;
      if (tiers.length && eligible?.length === 0) {
        throw new Error('请指定参加满减的商品，或勾选「全部商品参加」。');
      }
      const nextTiers = tiers.map((t, index) => {
        try {
          const threshold = parseAmountToMinor(t.threshold, currency);
          const reduction = parseAmountToMinor(t.reduction, currency);
          if (reduction === 0) throw new Error('减免金额要大于 0');
          return { threshold, reduction };
        } catch (e) {
          throw new Error(`第 ${index + 1} 档满减，${errorMessage(e)}`);
        }
      });
      await savePromotions(eventId, { ...rules, eligible, prices: cleanPrices, tiers: nextTiers });
      const next = await getPromotions(eventId);
      setRules(next); setSavedRules(next); setTiers(tierDrafts(next, currency));
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  const categories: [string, string, number][] = activeCategories.map(cat => [
    cat.id, cat.name, available.filter(c => products.get(c.product_id)?.category_id === cat.id).length
  ]);
  const unit = currency === 'CNY' ? '元' : '日元';
  function jumpTo(id: string) {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }
  function changeTier(index: number, patch: Partial<TierDraft>) {
    setTiers(tiers.map((current, i) => i === index ? { ...current, ...patch } : current));
    setError(null);
  }
  return <>
    <fieldset disabled={busy} className="promotion-form promotion-workspace">
      <legend className="sr-only">本场优惠</legend>
      <div className="promotion-workspace-body">
        <section className="promotion-catalog" id="offer-selection" tabIndex={-1} aria-label="优惠商品目录">
          <div className="promotion-catalog-tools">
            <DeskSearch label="搜索活动商品" placeholder="搜商品名、规格或编号" value={keyword} onChange={setKeyword} />
            <label className="check"><input type="checkbox" checked={onlyDiscounted}
              onChange={e => setOnlyDiscounted(e.target.checked)} />只看活动价</label>
            <button className="jump-offer" onClick={() => jumpTo('offer-tiers')}><Icon name="coupon" size={18} />满减设置</button>
          </div>
          <Filters label="活动商品分类" value={category} onChange={setCategory}
            options={[[ '', '全部', available.length ], ...categories]} />
          <div className="promotion-selection-row">
            <span className="small muted">{rows.length} 个规格 · {currency === 'CNY' ? '人民币' : '日元'}</span>
            {!disabled && <div className="row tight">
              <button className="small" disabled={!selectable.length}
                onClick={() => setSelected([...new Set([...selected, ...selectable])])}>选择当前结果</button>
              {category && <button className="small" disabled={!categoryTargets.length}
                onClick={() => setEditing({
                  ids: categoryTargets, scope: (data.categories.find(c => c.id === category)?.name ?? '当前分类') + ' · 共 ' + categoryTargets.length + ' 个规格', batch: true
                })}>整类优惠</button>}
            </div>}
          </div>
          {!rows.length ? (
            <div className="empty-action">
              <Icon name="coupon" size={32} />
              <strong>{available.length ? '没有匹配的商品' : '还没有可设置优惠的商品'}</strong>
              {available.length ? (
                <button onClick={() => { setCategory(''); setKeyword(''); setOnlyDiscounted(false); }}>清空筛选</button>
              ) : <>
                <p className="small muted">先在「展会配置」上架商品。赠品不参加优惠。</p>
                <Link className="btn" to="/staff/events?section=roster">前往展会配置</Link>
              </>}
            </div>
          ) : (
            <div className="promotion-card-grid">
              {rows.map(c => {
                const product = products.get(c.product_id), adjustment = rules.prices[c.variant_id], base = c.event_price_minor;
                const price = base === null ? null : automaticUnit(base, adjustment), picked = selected.includes(c.variant_id);
                const eligible = rules.eligible === null || rules.eligible.includes(c.variant_id);
                const scope = c.product_name + ' · ' + c.variant_name;
                const details = [c.variant_name !== '默认规格' && c.variant_name, c.category_name].filter(Boolean).join(' · ');
                return <article className={'promotion-card' + (picked ? ' picked' : '')} key={c.variant_id} aria-label={scope}>
                  {!disabled && <label className="promotion-pick">
                    <input type="checkbox" aria-label={'选择 ' + scope} disabled={base === null} checked={picked}
                      onChange={e => setSelected(e.target.checked ? [...selected, c.variant_id] : selected.filter(id => id !== c.variant_id))} />
                  </label>}
                  <button aria-label={'设置 ' + scope + ' 优惠'} className="promotion-edit" disabled={disabled || base === null}
                    onClick={() => setEditing({ ids: [c.variant_id], scope, batch: false })}>
                    <span className="promo-cover">
                      <AssetImage assetId={product?.cover_asset_id} alt={c.product_name} />
                      {adjustment && <span className="promotion-card-tag">{discountLabel(adjustment)}</span>}
                    </span>
                    <span className="promo-name">{c.product_name}</span>
                    <span className="small muted">{details}</span>
                    <span className="promo-price">
                      <strong className={adjustment ? 'price' : ''}>{price === null ? '未定价' : formatAmountOnly(price, currency)}</strong>
                      {adjustment && base !== null && <del className="tiny muted">{formatAmountOnly(base, currency)}</del>}
                      {!disabled && base !== null && <Icon name="edit" size={16} />}
                    </span>
                    {base === null ? <span className="tiny muted">先设置本场价格</span> :
                      !!tiers.length && <span className="promotion-card-scope">
                        {eligible && <Icon name="tick" size={14} />}{eligible ? '参与满减' : '不参与满减'}
                      </span>}
                  </button>
                </article>;
              })}
            </div>
          )}
        </section>
        <aside className="promotion-rules card" id="offer-tiers" tabIndex={-1} aria-label="满减设置">
          <div className="section-heading">
            <h2><Icon name="coupon" size={21} />满减</h2>
            <button className="jump-offer small" onClick={() => jumpTo('offer-selection')}>回到商品</button>
          </div>
          <p className="small muted">按折后价凑满减，每单只减符合条件的最高一档。</p>
          <label className="check">
            <input type="checkbox" disabled={disabled} checked={rules.eligible === null}
              onChange={e => { setRules({ ...rules, eligible: e.target.checked ? null : [] }); setError(null); }} />
            全部商品参加（赠品除外）
          </label>
          {rules.eligible !== null && <div className="promotion-scope">
            <strong className="small">已指定 {rules.eligible.length} 个规格</strong>
            {!disabled && <>
              <button disabled={!selected.length} onClick={() => { setRules({ ...rules, eligible: [...selected] }); setError(null); }}>用所选商品</button>
              <p className="small muted">{selected.length ? '将用选中的 ' + selected.length + ' 个规格替换原来的名单。' : '先勾选商品，再点「用所选商品」。'}</p>
            </>}
          </div>}
          {!tiers.length && <p className="small muted">{disabled ? '这场展会没有满减' :
            currency === 'CNY' ? '例如满 150 元减 20 元' : '例如满 3000 日元减 500 日元'}</p>}
          {tiers.map((tier, index) => (
            <div className="promotion-tier" key={index}>
              <label>
                <span>满（{unit}）</span>
                <input aria-label={'满减门槛' + (index + 1)} readOnly={disabled}
                  inputMode={currency === 'CNY' ? 'decimal' : 'numeric'} value={tier.threshold}
                  onChange={e => changeTier(index, { threshold: e.target.value })} />
              </label>
              <label>
                <span>减（{unit}）</span>
                <input aria-label={'满减金额' + (index + 1)} readOnly={disabled}
                  inputMode={currency === 'CNY' ? 'decimal' : 'numeric'} value={tier.reduction}
                  onChange={e => changeTier(index, { reduction: e.target.value })} />
              </label>
              {!disabled && <button className="ghost" aria-label={'删除第' + (index + 1) + '档'}
                onClick={() => { setTiers(tiers.filter((_, i) => i !== index)); setError(null); }}>
                <Icon name="trash" size={19} />
              </button>}
            </div>
          ))}
          {!disabled && <button onClick={() => setTiers([...tiers, { threshold: '', reduction: '' }])}>
            <Icon name="plus" size={18} />添加满减档位
          </button>}
          <details className="promotion-explanation">
            <summary className="small">满减怎么算？</summary>
            <p className="small muted">
              {currency === 'CNY' ? '原价 100 元打八折，按 80 元算。' : '原价 1000 日元打八折，按 800 日元算。'}
              套装按整套价格算。收款前临时改价不影响满减资格，最多减到参加活动的商品合计为零。
            </p>
          </details>
        </aside>
      </div>
      <div className="promotion-save-bar">
        {!!selected.length && <div className="promotion-batch">
          <div>
            <strong>已选 {selected.length} 项</strong>
            {outsideSelection > 0 && <span className="small muted">含筛选外 {outsideSelection} 项</span>}
          </div>
          <button className="primary" onClick={() => setEditing({
            ids: selected, scope: '勾选商品 · 共 ' + selected.length + ' 个规格' + (outsideSelection ? '（含筛选外 ' + outsideSelection + ' 项）' : ''), batch: true
          })}>批量设置优惠</button>
          <button className="small ghost" onClick={() => setSelected([])}>清除选择</button>
        </div>}
        <ErrorBox message={error} />
        <div className="promotion-save-actions">
          <span role="status" className={'small ' + (dirty ? 'promotion-unsaved' : 'muted')}>
            {disabled ? '已收摊，重新打开后可修改优惠' : dirty ? '修改尚未生效' : '本场优惠已保存'}
          </span>
          <span className="spacer" />
          {!disabled && <>
            <button disabled={!dirty} onClick={() => setResetting(true)}>放弃修改</button>
            <button className="primary" disabled={!dirty} onClick={save}>{busy && <span className="spinner" />}保存本场优惠</button>
          </>}
        </div>
      </div>
    </fieldset>
    {editing && <ProductPriceDialog rows={available.filter(c => editing.ids.includes(c.variant_id))} scope={editing.scope} batch={editing.batch} products={products} currency={currency} rules={rules} onClose={() => setEditing(null)} onApply={adjustment => {
      const prices = { ...rules.prices }; editing.ids.forEach(id => { prices[id] = adjustment; }); setRules({ ...rules, prices }); setEditing(null); setError(null);
    }} onRestore={() => { restore(editing.ids); setEditing(null); }} />}
    {resetting && <ConfirmDialog title="放弃本次修改？" message="商品活动价和满减将恢复到上次保存的设置。" confirmText="放弃修改" onCancel={() => setResetting(false)} onConfirm={() => { setRules(savedRules); setTiers(tierDrafts(savedRules, currency)); setError(null); setResetting(false); }} />}
    {leaving && <ConfirmDialog title="还有未保存的优惠"
      message={leaving === '/kiosk' ? '进入游客菜单后，本次修改会丢失，后台也会锁定。' : '离开后，本次修改会丢失。'}
      confirmText={leaving === '/kiosk' ? '放弃并进入游客菜单' : '放弃并离开'}
      onCancel={() => setLeaving(null)} onConfirm={() => navigate(leaving)} />}
  </>;
}

function ProductPriceDialog({ rows, scope, batch, products, currency, rules, onClose, onApply, onRestore }: {
  rows: EventConfigRow[]; products: Map<string, Awaited<ReturnType<typeof listProducts>>[number]>; currency: Currency; rules: PromotionRules;
  scope: string; batch: boolean;
  onClose: () => void; onApply: (adjustment: PriceAdjustment) => void; onRestore: () => void;
}) {
  const single = rows.length === 1;
  const first = rules.prices[rows[0]?.variant_id];
  const existing = first && rows.every(c => {
    const price = rules.prices[c.variant_id];
    return price?.kind === first.kind && price.value === first.value;
  }) ? first : undefined;
  const [kind, setKind] = useState<'price' | 'rate'>(existing?.kind ?? (batch ? 'rate' : 'price'));
  const [values, setValues] = useState({
    price: existing?.kind === 'price' ? minorToInput(existing.value, currency) : '',
    rate: existing?.kind === 'rate' ? String(existing.value / 1000) : ''
  });
  const value = values[kind];
  const setValue = (next: string) => setValues(previous => ({ ...previous, [kind]: next }));
  const inputId = useId();
  const normalizedRate = value.trim().replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10)).replace(/．/g, '.');
  const validRate = /^(?:10|[0-9])(?:\.\d{1,2})?$/.test(normalizedRate) && Number(normalizedRate) <= 10;
  const stepRate = !value.trim() ? 10 : validRate ? Number(normalizedRate) : null;
  const changeRate = (delta: number) => {
    if (stepRate !== null) setValue(String(Math.max(0, Math.min(1000, Math.round(stepRate * 100) + delta * 100)) / 100));
  };
  let adjustment: PriceAdjustment | null = null, error: string | null = null;
  if (value.trim()) try {
    if (kind === 'rate' && !validRate) throw new Error('请输入 0 至 10 折，最多两位小数');
    adjustment = { kind, value: kind === 'rate' ? Math.round(Number(normalizedRate) * 1000) : parseAmountToMinor(value, currency) };
    for (const c of rows) { if (c.event_price_minor === null) throw new Error(`「${c.product_name}」需要先设置本场价格`); try { adjustedUnit(c.event_price_minor, adjustment); } catch (e) { throw new Error(`「${c.product_name}」：${errorMessage(e)}`); } }
  } catch (e) { error = errorMessage(e); }
  return <Modal title={batch ? '批量设置优惠' : '设置商品优惠'} onClose={onClose} className="promotion-price-dialog" actions={<><button className="ghost" onClick={onClose}>取消</button><button className="primary" disabled={!!error || !adjustment || !rows.length} onClick={() => adjustment && onApply(adjustment)}>应用优惠</button></>}>
    {batch && <div className="promotion-target-summary"><span className="tiny muted">优惠商品</span><strong>{scope}</strong></div>}
    {single && !batch ? <div className="promotion-dialog-product"><AssetImage assetId={products.get(rows[0].product_id)?.cover_asset_id} alt={rows[0].product_name}/><div><strong>{rows[0].product_name}</strong><p className="small muted">{rows[0].variant_name === '默认规格' ? '' : rows[0].variant_name}</p><span className="small">本场原价 {formatMoney(rows[0].event_price_minor ?? 0, currency)}</span></div></div> : <p className="small muted">{kind === 'rate' ? '各款商品按自己的本场原价打折。' : '所选商品将使用同一个优惠单价。'}</p>}
    <div className="seg promotion-price-method" aria-label="优惠方式"><button className={`seg-item${kind === 'price' ? ' active' : ''}`} aria-pressed={kind === 'price'} onClick={() => setKind('price')}>优惠单价</button><button className={`seg-item${kind === 'rate' ? ' active' : ''}`} aria-pressed={kind === 'rate'} onClick={() => setKind('rate')}>打几折</button></div>
    <div className="field">
      <label htmlFor={inputId}>{kind === 'price' ? `优惠后单价（${currency === 'CNY' ? '元' : '日元'}）` : '折扣（折）'}</label>
      <div className={kind === 'rate' ? 'qty promotion-rate-stepper' : undefined}>
        {kind === 'rate' && <button type="button" aria-label="减少一折" disabled={stepRate === null || stepRate <= 0} onClick={() => changeRate(-1)}>−</button>}
        <input id={inputId} autoFocus aria-label="活动优惠值" inputMode="decimal" value={value} onFocus={e => e.currentTarget.select()} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !error && adjustment) { e.preventDefault(); onApply(adjustment); } }} placeholder={kind === 'rate' ? '如 8.5 表示八五折' : currency === 'CNY' ? '如 19.90' : '如 1000'}/>
        {kind === 'rate' && <button type="button" aria-label="增加一折" disabled={stepRate === null || stepRate >= 10} onClick={() => changeRate(1)}>+</button>}
      </div>
    </div>
    <ErrorBox message={error}/>
    {!error && adjustment && <div className="promotion-price-preview" aria-label="优惠价格预览">{rows.map(c => { const price = adjustedUnit(c.event_price_minor!, adjustment!); return <div key={c.variant_id}><div><strong className="small">{c.product_name}</strong><span className="tiny muted">{c.variant_name}</span></div><div><del className="tiny muted">原价 {formatMoney(c.event_price_minor!, currency)}</del><strong className="price">→ {formatMoney(price, currency)}</strong><span className="tiny muted">每件省 {formatMoney(c.event_price_minor! - price, currency)}</span></div></div>; })}</div>}
    <button className="small ghost" onClick={onRestore}>恢复本场原价</button><p className="tiny muted">点「应用优惠」后，记得在优惠页点「保存本场优惠」。</p>
  </Modal>;
}

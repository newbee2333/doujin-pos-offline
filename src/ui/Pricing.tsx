import { useState } from 'react';
import { Icon } from './Icon';
import { newId } from '../domain/ids';
import { formatMoney, minorToInput, parseAmountToMinor } from '../domain/money';
import { adjustedUnit, priceOrder, type OrderAdjustment, type PriceLine, type PromotionRules, type Quote } from '../domain/pricing';
import type { Currency } from '../domain/types';
import { requiresAdjustmentPin } from '../services/promotions';
import { errorMessage } from '../store';
import { ErrorBox, Modal, useAsync } from './components';

export function PriceSummary({ quote, currency, compact = false }: { quote: Quote | null | undefined; currency: Currency; compact?: boolean }) {
  if (!quote || !quote.discount) return null;
  const itemDiscount = Math.max(0, quote.listTotal - quote.subtotal);
  if (compact) return (
    <div className="price-summary compact">
      <div className="strong"><span>共优惠</span><span>{formatMoney(quote.discount, currency)}</span></div>
    </div>
  );
  return <div className="price-summary">
    <div><span>原价合计</span><span>{formatMoney(quote.listTotal, currency)}</span></div>
    {!!itemDiscount && <div><span>商品优惠</span><span>−{formatMoney(itemDiscount, currency)}</span></div>}
    {!!quote.thresholdDiscount && <div><span>满减</span><span>−{formatMoney(quote.thresholdDiscount, currency)}</span></div>}
    {!!quote.orderDiscount && <div><span>整单优惠</span><span>−{formatMoney(quote.orderDiscount, currency)}</span></div>}
    <div className="strong"><span>共优惠</span><span>{formatMoney(quote.discount, currency)}</span></div>
  </div>;
}

function offerAmount(amount: number, currency: Currency) {
  const value = minorToInput(amount, currency).replace(/\.00$/, '');
  return `${value} ${currency === 'JPY' ? '日元' : '元'}`;
}

export function PromotionHint({ rules, currency, filtered, onToggle }: {
  rules?: PromotionRules; currency: Currency; filtered?: boolean; onToggle?: () => void;
}) {
  if (!rules?.tiers.length || rules.eligible?.length === 0) return null;
  return (
    <div className={'promotion-hint small' + (rules.tiers.length === 1 && !rules.eligible ? ' simple' : '')}>
      <Icon name="coupon" size={17} />
      <div className="promotion-offers">
        {rules.tiers.map(t => (
          <strong key={t.threshold}>满 {offerAmount(t.threshold, currency)} 减 {offerAmount(t.reduction, currency)}</strong>
        ))}
        <span>按折后价算{rules.tiers.length > 1 && '，只减最高一档'}</span>
      </div>
      {rules.eligible && onToggle && (
        <button className="small" aria-pressed={filtered} onClick={onToggle}>{filtered ? '显示全部' : '只看满减商品'}</button>
      )}
    </div>
  );
}

export interface ThresholdStatus {
  reached: boolean;
  text: string;
  compactText: string;
  percent: number;
}

export type CartQuote = Quote & { rules?: PromotionRules };

/** 计算当前购物车距离满减档位的实时进度，供侧栏、购物车页和底部条共用。 */
export function getThresholdStatus(
  quote: CartQuote | null | undefined,
  currency: Currency,
  rulesOverride?: PromotionRules
): ThresholdStatus | null {
  const tiers = rulesOverride?.tiers ?? quote?.rules?.tiers;
  if (!quote || !tiers?.length || (rulesOverride ?? quote.rules)?.eligible?.length === 0) return null;
  const sorted = [...tiers].sort((a, b) => a.threshold - b.threshold);
  const base = quote.eligibleBase;
  const reached = [...sorted].filter((t) => base >= t.threshold).pop() ?? null;
  const next = sorted.find((t) => base < t.threshold) ?? null;

  const saved = offerAmount(quote.thresholdDiscount, currency);
  if (next) {
    const gap = offerAmount(next.threshold - base, currency);
    const reduction = offerAmount(next.reduction, currency);
    const percent = Math.min(99, Math.floor((base / next.threshold) * 100));
    if (!reached) {
      const text = `还差 ${gap}，可减 ${reduction}`;
      return { reached: false, text, compactText: text, percent };
    }
    const text = `已减 ${saved}，再买 ${gap} 共可减 ${reduction}`;
    return { reached: true, text, compactText: `再买 ${gap}，共减 ${reduction}`, percent };
  }
  if (reached) {
    const text = `满减已省 ${saved}`;
    return { reached: true, text, compactText: text, percent: 100 };
  }
  return null;
}

export function ThresholdProgress({
  quote,
  currency,
  rules
}: {
  quote: CartQuote | null | undefined;
  currency: Currency;
  rules?: PromotionRules;
}) {
  const status = getThresholdStatus(quote, currency, rules);
  if (!status || status.percent === 100) return null;
  return (
    <div className={`threshold-progress${status.reached ? ' reached' : ''}`} role="status">
      <strong>{status.text}</strong>
      <div className="threshold-bar" aria-hidden="true">
        <span style={{ width: `${status.percent}%` }} />
      </div>
    </div>
  );
}
export interface EditablePriceLine extends PriceLine { name: string; sourceItemId?: string }
export function AdjustmentEditor({ initialLines, initialManual, rules, currency, closing = false, onClose, onSave }: {
  initialLines: EditablePriceLine[]; initialManual?: OrderAdjustment; rules: PromotionRules; currency: Currency;
  closing?: boolean;
  onClose: () => void;
  onSave: (lines: EditablePriceLine[], manual: OrderAdjustment | undefined, reason: string, pin: string) => Promise<void>;
}) {
  const [lines, setLines] = useState(initialLines);
  const [target, setTarget] = useState(initialLines[0]?.lineId ?? '');
  const [quantity, setQuantity] = useState('1');
  const [kind, setKind] = useState<'price' | 'rate'>('price');
  const [value, setValue] = useState('');
  const [orderKind, setOrderKind] = useState<'total' | 'rate'>(() => initialManual?.kind ?? 'total');
  const [orderValue, setOrderValue] = useState(() =>
    initialManual
      ? initialManual.kind === 'rate'
        ? String(initialManual.value / 1000)
        : minorToInput(initialManual.value, currency)
      : ''
  );
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const security = useAsync(requiresAdjustmentPin, []);
  let quote: Quote | null = null, quoteError: string | null = null;
  let effectiveManual: OrderAdjustment | undefined = undefined;
  const parseDiscount = (text: string, rate: boolean) => {
    if (rate) {
      if (!/^(?:10|[0-9])(?:\.\d{1,2})?$/.test(text.trim())) throw new Error('请输入 0 至 10 折，最多两位小数');
      const number = Math.round(Number(text) * 1000);
      if (number > 10000) throw new Error('折扣不能超过 10 折');
      return number;
    }
    return parseAmountToMinor(text, currency);
  };
  try {
    if (orderValue.trim()) effectiveManual = { kind: orderKind, value: parseDiscount(orderValue, orderKind === "rate") };
    quote = priceOrder(lines, rules.tiers, effectiveManual);
  } catch (e) { quoteError = errorMessage(e); }
  function applyLine() {
    try {
      const original = lines.find(l => l.lineId === target);
      if (!original) throw new Error('请选择商品');
      const qty = Number(quantity);
      if (!Number.isInteger(qty) || qty <= 0 || qty > original.quantity) throw new Error('优惠件数不能少于 1 件，也不能超过已选数量');
      const adjustment = { kind, value: parseDiscount(value, kind === 'rate') };
      adjustedUnit(original.autoUnit, adjustment);
      const changed = { ...original, quantity: qty, manual: adjustment };
      const next = qty === original.quantity ? lines.map(l => l.lineId === target ? changed : l)
        : lines.flatMap(l => l.lineId === target ? [{ ...l, quantity: l.quantity - qty }, { ...changed, lineId: newId(), sourceItemId: original.sourceItemId ?? original.lineId }] : [l]);
      setLines(next); setOrderValue(''); setValue(''); setError(null);
    } catch (e) { setError(errorMessage(e)); }
  }
  const locked = busy || closing;
  const pendingLine = value.trim() !== '';
  const changed = lines.length !== initialLines.length || lines.some((line, i) =>
    line.manual?.kind !== initialLines[i]?.manual?.kind || line.manual?.value !== initialLines[i]?.manual?.value
  ) || effectiveManual?.kind !== initialManual?.kind || effectiveManual?.value !== initialManual?.value;
  return <Modal title="改应收" onClose={locked ? undefined : onClose} className="pricing-dialog" actions={<>
    <button disabled={locked} onClick={onClose}>取消</button>
    <button className="primary" disabled={locked || !changed || pendingLine || !quote || security.loading || !!security.error || (!!security.data && !/^\d{4,8}$/.test(pin))} onClick={async () => {
      setBusy(true); setError(null);
      try { await onSave(lines, effectiveManual, reason.trim(), pin); } catch (e) { setError(errorMessage(e)); }
      finally { setBusy(false); }
    }}>{busy && <span className="spinner" />}保存优惠</button>
  </>}>
    <fieldset><legend>整单改价</legend><div className="pricing-inputs">
      <select aria-label="整单优惠方式" value={orderKind} onChange={e => { setOrderKind(e.target.value as typeof orderKind); setOrderValue(''); }}><option value="total">设置最终应收</option><option value="rate">满减后再打折</option></select>
      <input aria-label="整单优惠值" inputMode="decimal" placeholder={orderKind === 'rate' ? '如 9.5，表示九五折' : '输入最终应收金额'} value={orderValue} onChange={e => setOrderValue(e.target.value)} />
    </div>{orderValue.trim() && <button className="small" onClick={() => setOrderValue('')}>取消整单优惠</button>}</fieldset>
    <details>
      <summary>按商品改价</summary>
      <p className="small muted">改价后，满减仍按活动价计算，整单优惠需要重新填。</p>
    <div className="pricing-lines">{lines.map(l => <div className="pricing-line" key={l.lineId}>
      <div><strong>{l.name}</strong><div className="small muted">{l.quantity} 件 · 活动单价 {formatMoney(l.autoUnit, currency)}{l.manual ? ` → ${formatMoney(adjustedUnit(l.autoUnit, l.manual), currency)}` : ''}</div></div>
      {l.manual && <button className="small" onClick={() => { setLines(lines.map(v => v.lineId === l.lineId ? { ...v, manual: undefined } : v)); setOrderValue(''); }}>恢复活动价</button>}
    </div>)}</div>
    <fieldset><legend>单品优惠</legend>
      <label>选择商品<select aria-label="调价商品" value={target} onChange={e => { setTarget(e.target.value); setQuantity('1'); setValue(''); }}>{lines.map(l => <option key={l.lineId} value={l.lineId}>{l.name} ×{l.quantity}{l.manual ? '（已调价）' : ''}</option>)}</select></label>
      <div className="pricing-inputs"><label>优惠件数<input aria-label="优惠件数" type="number" min="1" value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
        <label>方式<select value={kind} onChange={e => { setKind(e.target.value as typeof kind); setValue(''); }}><option value="price">设置单价</option><option value="rate">打折</option></select></label>
        <label>{kind === 'rate' ? '折扣（8 表示八折）' : '每件优惠价'}<input aria-label="单品优惠值" inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} /></label>
      </div><button onClick={applyLine}>应用单品优惠</button>
    </fieldset>
    </details>
    <PriceSummary quote={quote} currency={currency} />
    {pendingLine && !error && <div className="small muted">单品优惠还没生效。请先应用优惠，或清空刚填的数值。</div>}
    <div className="row"><strong>最终应收</strong><span className="spacer"/><strong className="big-price">{quote ? formatMoney(quote.total, currency) : '请检查优惠'}</strong></div>
    <label>调价原因（选填）<input value={reason} maxLength={200} onChange={e => setReason(e.target.value)} placeholder="如封面有折痕，少收 5 元" /></label>
    {security.data && <label>输入后台密码确认<input aria-label="调价确认密码" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} /></label>}
    <ErrorBox message={error ?? quoteError ?? security.error} />
  </Modal>;
}

import { counterAmount, minorToInput, parseAmountToMinor } from '../domain/money';
import type { Currency } from '../domain/types';

// 按常见面额向上凑整。正好付款有单独的按键，快捷金额只列比应收多的选项。
function cashSuggestions(totalMinor: number, currency: Currency) {
  const steps = currency === 'CNY' ? [1000, 2000, 5000, 10000] : [1000, 5000, 10000];
  const amounts = steps.map(step => totalMinor + (step - totalMinor % step));
  if (new Set(amounts).size === 1) amounts.push(amounts[0] + 5000);
  return Array.from(new Set(amounts.filter(Number.isSafeInteger)))
    .sort((a, b) => a - b)
    .slice(0, 3)
    .map(minor => ({
      minor,
      label: `¥${(currency === 'CNY' ? minor / 100 : minor).toLocaleString('zh-CN')}`
    }));
}

/** 找零提示与两个收款入口共用同一份校验结果。 */
export function checkTender(value: string, totalMinor: number, currency: Currency) {
  if (!value.trim()) return { valid: false, label: '应找零', amount: '—' };
  try {
    const diff = parseAmountToMinor(value, currency) - totalMinor;
    if (diff < 0) return { valid: false, label: '实收不足', amount: `还差 ${counterAmount(-diff, currency)}` };
    return diff > 0
      ? { valid: true, label: '应找零', amount: counterAmount(diff, currency) }
      : { valid: true, label: '金额正好', amount: '无需找零' };
  } catch (e) {
    return { valid: false, label: '输入有误', amount: e instanceof Error ? e.message : '金额格式不正确' };
  }
}

export default function CashTenderControl({
  totalMinor,
  currency,
  value,
  onChange,
  disabled = false
}: {
  totalMinor: number;
  currency: Currency;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const change = checkTender(value, totalMinor, currency);
  const suggestions = cashSuggestions(totalMinor, currency);

  const hasInput = !!value.trim();
  const invalid = hasInput && !change.valid;
  const options = [{ minor: totalMinor, label: '刚好' }, ...suggestions];
  const entered = change.valid ? parseAmountToMinor(value, currency) : null;

  return (
    <div className="cash-tender">
      <label className="cash-entry">
        <strong>实收金额 <small>{currency === 'CNY' ? '¥' : '日元'}</small></strong>
        <input type="text" inputMode={currency === 'JPY' ? 'numeric' : 'decimal'}
          disabled={disabled} value={value} autoComplete="off"
          onFocus={e => e.currentTarget.select()}
          onChange={e => onChange(e.target.value)}
          placeholder="0" aria-label="实收金额" aria-invalid={invalid} />
      </label>
      <div className="cash-quick-row" role="group" aria-label="快速填写实收金额">
        {options.map(d => (
          <button key={d.minor} type="button" disabled={disabled} aria-pressed={entered === d.minor}
            onClick={() => onChange(minorToInput(d.minor, currency).replace(/\.00$/, ''))}>
            {d.label}
          </button>
        ))}
      </div>
      <div className={'cash-change-banner' + (invalid ? ' invalid' : hasInput ? ' filled' : '')} role="status">
        <span>{change.label}</span>
        <strong>{change.amount}</strong>
      </div>
    </div>
  );
}

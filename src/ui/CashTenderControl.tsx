import { formatMoney, minorToInput, parseAmountToMinor } from '../domain/money';
import type { Currency } from '../domain/types';

const QUICK_DENOMS: Record<Currency, { minor: number; label: string }[]> = {
  CNY: [
    { minor: 1000, label: '¥10' },
    { minor: 2000, label: '¥20' },
    { minor: 5000, label: '¥50' },
    { minor: 10000, label: '¥100' }
  ],
  JPY: [
    { minor: 1000, label: '¥1,000' },
    { minor: 5000, label: '¥5,000' },
    { minor: 10000, label: '¥10,000' }
  ]
};

/** 找零提示与两个收款入口共用同一份校验结果。 */
export function checkTender(value: string, totalMinor: number, currency: Currency) {
  if (!value.trim()) return { valid: false, label: '请填写实收金额', amount: '' };
  try {
    const diff = parseAmountToMinor(value, currency) - totalMinor;
    if (diff < 0) return { valid: false, label: '实收不足', amount: `还差 ${formatMoney(-diff, currency)}` };
    return diff > 0
      ? { valid: true, label: '应找零', amount: formatMoney(diff, currency) }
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
  onChange: (next: string, isAuto: boolean) => void;
  disabled?: boolean;
}) {
  const change = checkTender(value, totalMinor, currency);
  const denoms = QUICK_DENOMS[currency];

  return (
    <div className="cash-tender">
      <div className="field-label">
        <span>实收金额（{currency === 'CNY' ? '元' : '日元'}）</span>
        <button
          type="button"
          className="link-btn"
          disabled={disabled || totalMinor <= 0}
          onClick={() => {
            if (totalMinor <= 0) return;
            onChange(minorToInput(totalMinor, currency), true);
          }}
        >
          按应收填入
        </button>
      </div>

      <input
        type="text"
        inputMode={currency === 'JPY' ? 'numeric' : 'decimal'}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value, false)}
        placeholder={currency === 'CNY' ? '0.00' : '0'}
        aria-label="实收金额"
        aria-invalid={!change.valid}
      />

      <div className="cash-quick-row" role="group" aria-label="快捷面额">
        {denoms.map((d) => (
          <button
            key={d.minor}
            type="button"
            className="cash-quick-btn"
            disabled={disabled}
            onClick={() => onChange(minorToInput(d.minor, currency), false)}
          >
            {d.label}
          </button>
        ))}
      </div>

      <div className={`cash-change-banner${change.valid ? '' : ' danger'}`} role="status">
        <span>{change.label}</span>
        <strong>{change.amount}</strong>
      </div>
    </div>
  );
}

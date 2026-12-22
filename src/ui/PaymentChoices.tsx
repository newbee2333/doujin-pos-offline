import type { PaymentMethod } from '../domain/types';
import { Icon } from './Icon';

export type Choice = Pick<PaymentMethod, 'id' | 'name' | 'type'>;

/** 只有收款方式很多时才收起列表，避免挤掉购物车或确认按钮。 */
export default function PaymentChoices({ methods, value, onChange, disabled = false, label = '付款方式' }: {
  methods: Choice[]; value: string; onChange: (id: string) => void; disabled?: boolean; label?: string;
}) {
  if (!methods.length) return null;
  if (methods.length > 3) {
    return <select aria-label={label} className="method-select" disabled={disabled}
      value={value} onChange={e => onChange(e.target.value)}>
      {!value && <option value="">请选择{label}</option>}
      {methods.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select>;
  }
  return (
    <div className="payment-choices" role="group" aria-label={label}>
      {methods.map(m => <button type="button" key={m.id} aria-pressed={m.id === value}
        disabled={disabled} onClick={() => onChange(m.id)} title={m.name}>
        <Icon name={m.type} size={19} /><span>{m.name}</span>
      </button>)}
    </div>
  );
}

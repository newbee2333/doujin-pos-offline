import type { PaymentMethod } from '../domain/types';
import { Icon } from './Icon';

export type Choice = Pick<PaymentMethod, 'id' | 'name' | 'type'>;

// 现金有独立的收款类型，扫码渠道则由摊主命名。聚合码保留通用样式。
function paymentTone(method?: Choice) {
  if (!method) return;
  if (method.type === 'cash') return 'cash';
  const name = method.name.replace(/\s+/g, '');
  const alipay = /支付[宝寶]|alipay/i.test(name);
  const wechat = /微信|wechat|weixin/i.test(name);
  if (alipay !== wechat) return alipay ? 'alipay' : 'wechat';
}

/** 只有收款方式很多时才收起列表，避免挤掉购物车或确认按钮。 */
export default function PaymentChoices({ methods, value, onChange, disabled = false, label = '付款方式' }: {
  methods: Choice[]; value: string; onChange: (id: string) => void; disabled?: boolean; label?: string;
}) {
  if (!methods.length) return null;
  if (methods.length > 3) {
    return <select aria-label={label} className="method-select" disabled={disabled}
      data-payment={paymentTone(methods.find(m => m.id === value))}
      value={value} onChange={e => onChange(e.target.value)}>
      {!value && <option value="">请选择{label}</option>}
      {methods.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select>;
  }
  return (
    <div className="payment-choices" role="group" aria-label={label}>
      {methods.map(m => <button type="button" key={m.id} aria-pressed={m.id === value} data-payment={paymentTone(m)}
        disabled={disabled} onClick={() => onChange(m.id)} title={m.name}>
        <Icon name={m.id === value ? 'checked' : m.type} size={19} /><span>{m.name}</span>
      </button>)}
    </div>
  );
}

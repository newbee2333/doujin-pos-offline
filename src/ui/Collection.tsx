import { useEffect, useState } from 'react';
import type { Order, Payment, PaymentMethod } from '../domain/types';
import { counterAmount } from '../domain/money';
import { Icon } from './Icon';
import { Amount } from './OrderItems';
import { useAssetUrl } from './components';
import PaymentChoices, { type Choice } from './PaymentChoices';
import CashTenderControl from './CashTenderControl';

export function boothCurrency(order: Order) {
  return order.currency === 'CNY' ? '人民币' : '日元';
}

// 保留原订单的收款信息。另选方式时，名称、说明和二维码需要一起切换。
export function methodInfo(order: Order, method?: PaymentMethod | null) {
  if (method && method.id !== order.planned_payment_method_id) {
    return { name: method.name, instruction: method.instruction, type: method.type, qrId: method.qr_asset_id };
  }
  return {
    name: order.planned_method_name_snapshot, instruction: order.planned_instruction_snapshot,
    type: order.planned_method_type_snapshot, qrId: order.planned_qr_asset_id
  };
}

export function PayCode({ assetId }: { assetId: string }) {
  const url = useAssetUrl(assetId);
  const [delayed, setDelayed] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string>();
  useEffect(() => {
    if (url) return;
    const timer = setTimeout(() => setDelayed(true), 2400);
    return () => clearTimeout(timer);
  }, [url]);
  return <div className="qr-box">
    {url && url !== failedUrl ? <img src={url} alt="收款二维码" onError={() => setFailedUrl(url)} />
      : <span role="status">{failedUrl || delayed ? '收款码暂时无法显示，请联系摊主。' : '正在打开收款码…'}</span>}
  </div>;
}

export function Collect({
  order, methods, selected, changeMethod, tendered, onTender, disabled, onEdit, showCode = false
}: {
  order: Order; methods: Choice[]; selected?: PaymentMethod | null;
  changeMethod: (id: string) => void; tendered: string; onTender: (v: string) => void;
  disabled: boolean; onEdit?: () => void; showCode?: boolean;
}) {
  const free = !order.total_minor;
  const planned = order.planned_payment_method_id;
  const choices = methods.slice();
  const info = methodInfo(order, selected);
  if (planned && !choices.some(m => m.id === planned)) {
    choices.unshift({ id: planned, type: order.planned_method_type_snapshot ?? 'other',
      name: (order.planned_method_name_snapshot || '原付款方式') + '（已停用）' });
  }
  return (
    <div className="collect">
      <div className="collect-title">
        <h2>{free ? '无需付款' : '本单应收'}<small>{boothCurrency(order)}</small></h2>
        {onEdit && <button type="button" className="edit-price" onClick={onEdit} disabled={disabled}>
          <Icon name="edit" size={17} />改应收
        </button>}
      </div>
      <Amount minor={order.total_minor} currency={order.currency} />
      {free ? <p>请核对要发放的商品和数量。</p> : <>
        <PaymentChoices methods={choices} value={selected?.id ?? ''} disabled={disabled}
          label="实际收款方式" onChange={changeMethod} />
        {selected?.type === 'cash' ? (
          <CashTenderControl totalMinor={order.total_minor} currency={order.currency}
            value={tendered} disabled={disabled} onChange={onTender} />
        ) : selected && (
          <div className="collect-verify">
            {showCode && info.type === 'qr_payment' && info.qrId &&
              <PayCode key={info.qrId} assetId={info.qrId} />}
            {info.instruction && <p>{info.instruction}</p>}
            <p>{selected.type === 'qr_payment' ? '请在收款账户里核对到账金额。' : '请核对实际收到的金额。'}</p>
          </div>
        )}
      </>}
    </div>
  );
}

export function Collected({ order, payment }: {
  order: Order; payment?: Pick<Payment, 'method_name_snapshot' | 'tendered_minor' | 'change_minor'> | null;
}) {
  const free = !order.total_minor;
  return (
    <div className="collected">
      <h2><Icon name="checked" size={29} />{free ? '已发放' : '已收款'}</h2>
      <div className="payment-line">
        <span>订单金额 · {boothCurrency(order)}</span>
        <b>{counterAmount(order.total_minor, order.currency)}</b>
      </div>
      {payment?.tendered_minor != null ? <>
        <div className="payment-line"><span>现金实收</span><b>{counterAmount(payment.tendered_minor, order.currency)}</b></div>
        {payment.change_minor != null && <div className="change-due">
          {payment.change_minor ? <><strong>应找零</strong>
            <Amount minor={payment.change_minor} currency={order.currency} /></> : <strong>无需找零</strong>}
        </div>}
      </> : payment && !free && <div className="payment-line"><span>收款方式</span><b>{payment.method_name_snapshot}</b></div>}
    </div>
  );
}

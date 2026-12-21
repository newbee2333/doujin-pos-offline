export const ORDER_STATUS_LABEL: Record<string, string> = {
  pending_payment: '待付款', completed: '已完成', voided: '已取消', refunded: '已退款', corrected: '已撤销'
};

/** 领货和收款共用待处理队列，零元订单只需要发放。 */
export function orderStatusLabel(status: string, totalMinor: number) {
  if (status === 'pending_payment' && totalMinor === 0) return '待发放';
  return ORDER_STATUS_LABEL[status] ?? status;
}

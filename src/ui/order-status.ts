export { ORDER_STATUS_LABEL, orderStatusLabel } from '../domain/order-status';

export function orderStatusClass(status: string) {
  return status === 'completed' ? 'ok' : status === 'pending_payment' ? 'warn' : status === 'voided' ? '' : 'danger';
}

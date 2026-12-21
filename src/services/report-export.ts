import type { Workbook } from 'exceljs';
import { layoutDetailSheet, layoutOverview } from './report-layout';
import type { Event } from '../domain/types';
import { ORDER_STATUS_LABEL, orderStatusLabel } from '../domain/order-status';
import { ex } from './context';
import { getEvent } from './events';
import { TX_TYPE_LABEL } from './inventory';
import { getDashboard, getExpectedCash, getPaymentSummary, getProductRanking, listCashMovements, listSettlements } from './reports';
import { label, localDate, majorAmount, PRESENCE_COLUMNS, reportFilename, stockPresence, unitLabel } from './report-format';

type Value = string | number | Date | null;
type Kind = 'text' | 'number' | 'money' | 'date';
interface Column { title: string; width: number; kind?: Kind }
export interface ReportTable { name: string; note: string; columns: Column[]; rows: Value[][] }
export interface ReportData { event: Event; generatedAt: Date; revision: string; tables: ReportTable[] }
type Row = Record<string, string | number | null>;
const text = (value: unknown) => String(value ?? '');
const col = (title: string, width = 22, kind: Kind = 'text'): Column => ({ title, width, kind });

/** 不同查询之间若发生写入，拒绝生成不一致的跨工作表报表。 */
export async function collectReport(eventId: string): Promise<ReportData> {
  const revision = async () => text((await ex().readOne<{ value: string }>("SELECT value FROM metadata WHERE key='revision'"))?.value);
  const before = await revision();
  const event = await getEvent(eventId);
  if (!event) throw new Error('展会不存在');
  const [dashboard, cash, ranking, payments, movements, settlements, orders, items, inventory, transactions] = await Promise.all([
    getDashboard(eventId), getExpectedCash(eventId), getProductRanking(eventId), getPaymentSummary(eventId),
    listCashMovements(eventId), listSettlements(eventId),
    ex().read<Row>(`SELECT o.*, p.method_name_snapshot, p.amount_minor AS paid_minor,
      r.amount_minor AS refund_minor, r.reason AS refund_reason, oc.reason AS correction_reason
      FROM orders o LEFT JOIN payments p ON p.order_id=o.id
      LEFT JOIN refunds r ON r.order_id=o.id LEFT JOIN order_corrections oc ON oc.order_id=o.id
      WHERE o.event_id=? ORDER BY o.human_readable_number`, [eventId]),
    ex().read<Row>(`SELECT o.human_readable_number, o.status, o.total_minor AS order_total_minor, oi.* FROM order_items oi
      JOIN orders o ON o.id=oi.order_id WHERE o.event_id=? ORDER BY o.human_readable_number, oi.rowid`, [eventId]),
    ex().read<Row>(`SELECT p.name AS product_name, v.name AS variant_name, v.sku, ${PRESENCE_COLUMNS},
        i.* FROM inventory i
      JOIN product_variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id
      WHERE i.event_id=? ORDER BY p.name,v.name`, [eventId]),
    ex().read<Row>(`SELECT t.*, p.name AS product_name, v.name AS variant_name, o.human_readable_number
      FROM inventory_transactions t JOIN product_variants v ON v.id=t.variant_id
      JOIN products p ON p.id=v.product_id LEFT JOIN orders o ON o.id=t.order_id
      WHERE t.event_id=? ORDER BY t.created_at,t.rowid`, [eventId])
  ]);
  if (before !== await revision()) throw new Error('导出期间数据发生变化，请等待当前操作完成后重新导出');
  const generatedAt = new Date();
  const money = (value: unknown) => majorAmount(Number(value ?? 0), event.currency);
  const date = (value: unknown) => localDate(value, event.timezone);
  const unit = unitLabel(event.currency);
  const moneyCol = (title: string) => col(`${title}（${event.currency === 'CNY' ? '元' : '日元'}）`, 18, 'money');
  const currentSettlement = settlements.find(s => !s.superseded);
  const overview: ReportTable = {
    name: '营业总览', note: '本表汇总导出时的销售、退款和现金记录。净销售额尚未扣除成本。',
    columns: [col('指标', 28), col('数值', 25, 'number'), col('单位', 18), col('说明', 76)],
    rows: [
      ['销售额', money(dashboard.salesMinor), unit, '包含已退款订单的原金额。待付款、已取消和已撤销的订单不计入。'],
      ['本场原价金额', money(dashboard.listSalesMinor), unit, '按下单时本场的原价计算，未扣优惠。'],
      ['优惠合计', money(dashboard.discountMinor), unit, '包括活动价、满减和摊主改价省下的金额。'],
      ['退款额', money(dashboard.refundMinor), unit, '实际退款金额'],
      ['净销售额', money(dashboard.netSalesMinor), unit, '销售额减退款额，未扣成本'],
      ['已撤销金额', money(dashboard.correctionMinor), unit, '误记后撤销的金额，不计入销售额或退款额。'],
      ['销售件数', dashboard.unitsSold, '件', '含已退款订单的件数，套装按套计，赠品另算。'],
      ['赠品发放', dashboard.giftUnits, '件', '含已退款订单原发放件数'],
      ...Object.entries(dashboard.counts).map(([status, count]): Value[] => [label(status, ORDER_STATUS_LABEL), count, '单', '导出时订单状态']),
      ['开场备用金', money(cash.openingMinor), unit, ''],
      ['有效现金收款', money(cash.cashSalesMinor), unit, '含退款前收到的现金，已撤销的订单不计入。'],
      ['实际现金退款', money(cash.cashRefundMinor), unit, ''],
      ['现金存入', money(cash.depositMinor), unit, '加入钱箱的现金'],
      ['现金取出', money(cash.withdrawalMinor), unit, '从钱箱取走的现金'],
      ['账面现金', money(cash.expectedMinor), unit, '备用金＋有效现金收款－现金退款＋存入－取出'],
      ['最近盘点现金', currentSettlement ? money(currentSettlement.actual_cash_minor) : null, unit, currentSettlement ? '最近一次保存结算的盘点值' : '还没保存过结算。'],
      ['最近结算差额', currentSettlement ? money(currentSettlement.difference_minor) : null, unit, '实盘现金减账面现金。正数表示多出，负数表示短少。'],
      ['最近结算时间', currentSettlement ? date(currentSettlement.settled_at) : null, event.timezone, '结算后继续记账会改变账面现金。']
    ]
  };
  return { event, generatedAt, revision: before, tables: [
    overview,
    { name: '商品销售', note: '销售额和件数包含已退款的订单。套装按套计，赠品金额为零。',
      columns: [col('商品', 36), col('规格', 20), col('商品编号', 16), col('销售件数', 14, 'number'), moneyCol('销售额'), col('退款单数', 18, 'number')],
      rows: ranking.map(r => [r.product_name, r.variant_name, r.sku, r.units, money(r.amount_minor), r.refund_order_count]) },
    { name: '收款汇总', note: '净流入等于收款减去退款。已撤销的订单不计入收款。',
      columns: [col('收款方式'), col('方式类型'), moneyCol('有效收款'), moneyCol('实际退款'), moneyCol('净流入'), col('收款单数', 16, 'number')],
      rows: payments.map(r => [r.method_name, label(r.method_type), money(r.received_minor), money(r.refunded_minor), money(r.net_minor), r.order_count]) },
    { name: '订单', note: '汇总销售额请用「有效销售额」一列。已退款订单保留原销售额，退款另列。',
      columns: [col('取货号', 14, 'number'), col('状态', 15), moneyCol('订单金额'), moneyCol('有效销售额'), moneyCol('退款额'), col('收款方式'), col('来源', 18), col('创建时间', 24, 'date'), col('成交时间', 24, 'date'), col('退款原因', 35), col('撤销原因', 35), moneyCol('本场原价金额'), moneyCol('优惠合计')],
      rows: orders.map(r => { const q = r.pricing_json ? JSON.parse(String(r.pricing_json)) : null; return [Number(r.human_readable_number), orderStatusLabel(text(r.status), Number(r.total_minor)), money(r.total_minor), ['completed','refunded'].includes(text(r.status)) ? money(r.total_minor) : 0, money(r.refund_minor), text(r.method_name_snapshot), label(r.source), date(r.created_at), date(r.completed_at), text(r.refund_reason), text(r.correction_reason), money(q?.listTotal ?? r.total_minor), money(q?.discount ?? 0)]; }) },
    { name: '订单明细', note: '商品名和规格按下单时的记录显示。统计销售额请筛选「已完成」和「已退款」，再合计「优惠后金额」。',
      columns: [col('取货号', 12, 'number'), col('订单状态', 14), col('商品', 36), col('规格', 20), col('商品编号', 16), col('商品类型', 14), moneyCol('调价后单价'), col('数量', 12, 'number'), moneyCol('调价后小计'), moneyCol('本场原价单价'), moneyCol('满减分摊'), moneyCol('整单优惠分摊'), moneyCol('优惠后金额'), col('单品人工优惠', 18)],
      rows: items.map(r => { const q = r.pricing_json ? JSON.parse(String(r.pricing_json)) : null; return [Number(r.human_readable_number), orderStatusLabel(text(r.status), Number(r.order_total_minor)), text(r.product_name_snapshot), text(r.variant_name_snapshot), text(r.sku_snapshot), label(r.product_type_snapshot), money(r.unit_price_minor), Number(r.quantity), money(r.subtotal_minor), money(q?.listUnit ?? r.unit_price_minor), money(q?.thresholdDiscount ?? 0), money(q?.orderDiscount ?? 0), money(r.net_minor ?? r.subtotal_minor), q?.manual ? '是' : '否']; }) },
    { name: '库存', note: '可用库存＝实际库存－预留。套装和单品共用库存。查看「在场状态」能分辨哪些商品只用于套装、哪些已移出本场。',
      columns: [col('商品', 36), col('规格', 20), col('商品编号', 16), col('在场状态', 18), col('初始入库', 14, 'number'), col('实际库存', 14, 'number'), col('待付款预留', 16, 'number'), col('可用库存', 14, 'number')],
      rows: inventory.map(r => [text(r.product_name), text(r.variant_name), text(r.sku), stockPresence(r), Number(r.initial_stock), Number(r.physical_stock), Number(r.reserved_stock), Number(r.physical_stock) - Number(r.reserved_stock)]) },
    { name: '库存流水', note: '正数表示增加，负数表示减少。取消订单时只解除预留，实际库存不变。',
      columns: [col('时间', 24, 'date'), col('变动类型', 20), col('商品', 38), col('规格', 28), col('实际库存增减', 16, 'number'), col('预留增减', 16, 'number'), col('原因', 42), col('取货号', 14, 'number')],
      rows: transactions.map(r => [date(r.created_at), label(r.type, TX_TYPE_LABEL), text(r.product_name), text(r.variant_name), Number(r.delta_physical), Number(r.delta_reserved), text(r.reason), r.human_readable_number === null ? null : Number(r.human_readable_number)]) },
    { name: '现金流水', note: '备用金、存入和取出记录。销售收款与退款请看收款汇总。',
      columns: [col('时间', 24, 'date'), col('类型', 22), moneyCol('金额'), col('备注', 60)],
      rows: movements.map(r => [date(r.created_at), label(r.type), money(r.amount_minor), r.reason]) }
  ] };
}

export async function createReportWorkbook(data: ReportData): Promise<Workbook> {
  // Vite 将其打成独立分块；PWA 预缓存也包含该分块，断网可以首次导出。
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  book.creator = 'Doujin POS';
  book.created = data.generatedAt;
  for (const table of data.tables) {
    if (table.rows.length > 1048570) throw new Error('报表超过 Excel 行数限制，请使用 CSV 导出');
    const sheet = book.addWorksheet(table.name);
    if (table.name === '营业总览') layoutOverview(sheet, table, data);
    else layoutDetailSheet(sheet, table, data);
  }
  return book;
}

export async function exportEventWorkbook(eventId: string) {
  const data = await collectReport(eventId);
  const book = await createReportWorkbook(data);
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  return { bytes, filename: reportFilename(data.event.name, '营业报表', 'xlsx', data.generatedAt) };
}

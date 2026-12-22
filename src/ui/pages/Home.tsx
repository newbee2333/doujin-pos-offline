import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Event, MenuItem } from '../../domain/types';
import { counterAmount } from '../../domain/money';
import { checkEventReady, getEventPaymentMethods, listEventConfigs, listEvents } from '../../services/events';
import { getKioskMenu, listOrderSummaries } from '../../services/orders';
import { getDashboard, listSettlements } from '../../services/reports';
import { setCurrentEventId } from '../../services/system';
import { listStockOverview, needsStock, type StockOverview } from '../../services/inventory';
import { errorMessage, useApp } from '../../store';
import { AssetImage, ErrorBox, Spinner, useAsync } from '../components';
import { BookMark, Icon, type IconName } from '../Icon';
import { confirmEnterKiosk } from '../kiosk-entry';
import { orderStatusLabel, orderStatusClass } from '../order-status';

function phase(event: Event) {
  return event.status === 'active' ? '营业中' : event.status === 'closed' ? '已收摊' : '准备中';
}

function dates(event: Event) {
  const { start_date: start, end_date: end } = event;
  if (start && end && start !== end) return start + ' 至 ' + end;
  return start || end || '还没定日期';
}

/** 展会封面直接取本场菜单，不用示例作品代替摊主的商品。 */
function CoverStack({ menu = [] }: { menu?: MenuItem[] | null }) {
  const covers = [...new Set(menu?.map(item => item.cover_asset_id).filter(Boolean))].slice(0, 3);
  return <div className="cover-stack" aria-hidden="true">
    {[2, 1, 0].map(index => (
      <div key={index} className="book-cover">
        {covers[index] ? <AssetImage assetId={covers[index]} alt="" /> :
          <><BookMark /><span /><span /></>}
      </div>
    ))}
  </div>;
}

function Jump({ icon, title, hint, path }: { icon: IconName; title: string; hint?: string; path: string }) {
  const navigate = useNavigate();
  return (
    <button className="desk-jump" onClick={() => navigate(path)}>
      <Icon name={icon} size={21} />
      <span><strong>{title}</strong>{hint && <small>{hint}</small>}</span>
      <Icon name="next" size={17} />
    </button>
  );
}

function StockNotes({ rows }: { rows: StockOverview[] }) {
  const navigate = useNavigate();
  const available = (r: StockOverview) => (r.physical_stock ?? 0) - (r.reserved_stock ?? 0);
  const low = rows.filter(needsStock).sort((a, b) => available(a) - available(b));
  return <section className="desk-section">
    <div className="section-heading">
      <h2>库存提醒</h2>
      <button className="small ghost" onClick={() => navigate(low.length ? '/staff/inventory?low=1' : '/staff/inventory')}>
        查看库存<Icon name="next" size={15} />
      </button>
    </div>
    {!low.length ? <p className="muted">{rows.length ? '目前没有需要补货的商品。' : '本场没有要盘点的商品。'}</p> :
      <div className="stock-notes">
        {low.slice(0, 4).map(r => (
          <button key={r.variant_id}
            onClick={() => navigate('/staff/inventory?low=1&q=' + encodeURIComponent(r.sku || r.product_name))}>
            <span>{r.product_name}{r.variant_name !== '默认规格' && ' · ' + r.variant_name}</span>
            <strong>{r.physical_stock == null ? '未填库存' : available(r) <= 0 ? '售罄' : '剩 ' + available(r) + ' 件'}</strong>
          </button>
        ))}
        {low.length > 4 && <p className="small muted">还有 {low.length - 4} 项需要查看</p>}
      </div>}
  </section>;
}

export default function HomePage() {
  const navigate = useNavigate();
  const currentEventId = useApp(s => s.currentEventId);
  const dataVersion = useApp(s => s.dataVersion);
  const events = useAsync(() => listEvents(), [dataVersion, currentEventId]);
  const current = events.data?.find(event => event.id === currentEventId)
    ?? events.data?.find(event => event.status === 'active') ?? events.data?.[0];
  const [switching, setSwitching] = useState(false);
  const [reload, setReload] = useState(0);

  async function switchEvent(id: string) {
    const state = useApp.getState();
    if (state.cart.length && !window.confirm('切换展会会清空当前购物车，确定切换？')) return;
    setSwitching(true);
    try {
      await setCurrentEventId(id);
      state.setCurrentEvent(id);
    } catch (e) {
      state.showToast(errorMessage(e));
    } finally {
      setSwitching(false);
    }
  }

  if (events.loading && !events.data) return <div className="center-page"><Spinner label="读取展会…" /></div>;
  if (events.error) return <><ErrorBox message={events.error} /><button onClick={events.reload}>重新加载</button></>;
  if (!current) return (
    <div className="page home-workspace">
      <section className="desk-lead desk-welcome">
        <CoverStack />
        <div>
          <h1>从一场展会开始</h1>
          <p>建好展会后，就能选商品、定价和备货。</p>
          <button className="primary" onClick={() => navigate('/staff/events?new=1')}><Icon name="plus" />新建展会</button>
        </div>
      </section>
      <div className="desk-section welcome-links">
        <Jump icon="book" title="整理商品" hint="添加封面、规格和套装" path="/staff/products" />
        <Jump icon="backup" title="恢复备份" hint="从原设备接着用" path="/staff/backup" />
        <Jump icon="help" title="查看说明书" hint="从开场到收摊" path="/help" />
      </div>
    </div>
  );

  return (
    <div className="page home-workspace">
      <div className="page-head">
        <h1>{current.status === 'draft' ? '开场准备' : current.status === 'closed' ? '收摊对账' : '正在营业'}</h1>
        <span className="spacer" />
        {(events.data?.length ?? 0) > 1 && (
          <select aria-label="切换展会" value={current.id} disabled={switching}
            onChange={e => void switchEvent(e.target.value)}>
            {events.data?.map(event => <option key={event.id} value={event.id}>{event.name}（{phase(event)}）</option>)}
          </select>
        )}
        <button className="ghost" aria-label="刷新数据" title="刷新数据" disabled={events.loading || switching}
          onClick={() => { events.reload(); setReload(n => n + 1); }}><Icon name="refresh" size={19} /></button>
      </div>
      <EventDesk key={current.id} event={current} reload={reload} />
    </div>
  );
}

function EventDesk({ event, reload }: { event: Event; reload: number }) {
  const navigate = useNavigate();
  const [visible, setVisible] = useState(false);
  const { id, status } = event;
  const draft = status === 'draft';
  const closed = status === 'closed';
  const active = status === 'active';
  const version = useApp(s => s.dataVersion);
  const deps = [id, status, reload, version];
  const menu = useAsync(() => getKioskMenu(id), deps);
  const stock = useAsync(() => listStockOverview(id), deps);
  const recent = useAsync(() => !draft ? listOrderSummaries({ eventId: id, limit: 5 }) : Promise.resolve([]), deps);
  const dash = useAsync(() => !draft ? getDashboard(id) : Promise.resolve(null), deps);
  const settlements = useAsync(() => closed ? listSettlements(id) : Promise.resolve([]), deps);
  const preparation = useAsync(async () => {
    if (!draft) return null;
    const [issues, methods, configs] = await Promise.all([checkEventReady(id), getEventPaymentMethods(id), listEventConfigs(id)]);
    return { issues, methods, configs };
  }, deps);
  const state = preparation.data;
  const pending = dash.data?.counts.pending_payment ?? 0;
  const stockIssues = stock.data?.filter(needsStock).length ?? 0;
  const settlement = settlements.data?.find(s => !s.superseded);
  const ready = draft && state && !state.issues.length && !!menu.data?.length;
  const amount = (n?: number) => n == null ? '—' : visible ? counterAmount(n, event.currency) : '••••';
  return <>
    <section className="desk-lead" aria-label="当前展会">
      <div className="desk-intro">
        <div className="desk-stamp">
          {event.booth_number && <span className="booth-stamp">{event.booth_number}</span>}
          <span>{dates(event)} · {event.currency === 'CNY' ? '人民币' : '日元'}</span>
        </div>
        <div className="desk-name">
          <h2>{event.name}</h2>
          <button className="ghost" aria-label="修改展会信息" title="修改展会信息"
            onClick={() => navigate('/staff/events?edit=1')}><Icon name="edit" size={18} /></button>
        </div>
        <div className="desk-actions">
          {active ? (
            <button className="primary" onClick={() => confirmEnterKiosk(navigate)}>进入游客菜单<Icon name="arrow" /></button>
          ) : draft ? (
            <button className="primary" onClick={() => navigate('/staff/events')}>
              {ready ? '去开场' : '展会配置'}<Icon name="arrow" />
            </button>
          ) : (
            <button className="primary" onClick={() => navigate('/staff/reports')}>查看本场报表<Icon name="arrow" /></button>
          )}
          {active && pending > 0 && <button onClick={() => navigate('/staff/pending')}>处理待付款 · {pending}</button>}
          {closed ? <button onClick={() => navigate('/staff/backup')}><Icon name="backup" size={18} />备份数据</button> :
            <button onClick={() => navigate('/preview')}>菜单预览</button>}
        </div>
      </div>
      <CoverStack menu={menu.data} />
    </section>
    <ErrorBox message={dash.error ?? menu.error ?? stock.error ?? preparation.error ?? settlements.error} />
    {active && (
      <div className="workspace-metrics">
        <button className={pending ? 'needs-attention' : ''} onClick={() => navigate('/staff/pending')}>
          <span>待付款订单<Icon name="next" size={15} /></span>
          <strong>{dash.loading ? '…' : dash.data ? pending : '—'}<small> 笔</small></strong>
        </button>
        <button onClick={() => navigate('/staff/orders')}>
          <span>已完成订单<Icon name="next" size={15} /></span>
          <strong>{dash.loading ? '…' : dash.data?.counts.completed ?? '—'}<small> 笔</small></strong>
        </button>
        <button onClick={() => navigate('/preview')}>
          <span>菜单商品<Icon name="next" size={15} /></span>
          <strong>{menu.loading ? '…' : menu.data?.length ?? '—'}<small> 项规格</small></strong>
        </button>
        <button className={stockIssues ? 'stock-attention' : ''}
          onClick={() => navigate(stockIssues ? '/staff/inventory?low=1' : '/staff/inventory')}>
          <span>库存提醒<Icon name="next" size={15} /></span>
          <strong>{stock.loading ? '…' : stock.error ? '—' : stockIssues}<small> 项规格</small></strong>
        </button>
      </div>
    )}

    <div className="desk-columns">
      <div className="desk-main">
        {draft && (
          <section className="desk-section" aria-label="开场准备">
            <div className="section-heading">
              <h2>开场检查</h2>
              {state && !menu.loading && <span className={'badge ' + (ready ? 'ok' : 'warn')}>
                {ready ? '准备就绪' : '还有项目未完成'}
              </span>}
            </div>
            {preparation.loading ? <Spinner label="正在检查…" /> : state && <>
              {state.issues.length ? <ul className="readiness-list">
                {state.issues.map(issue => <li key={issue}>{issue}</li>)}
              </ul> : menu.data && !menu.data.length &&
                <p className="notice">菜单里还没有商品，请检查上架状态和分类是否可见。</p>}
              <Jump icon="book" title="参展商品与价格"
                hint={state.configs.length ? '已加入 ' + state.configs.length + ' 项规格' : '选择要带去的商品，填写本场价格'}
                path="/staff/events?section=roster" />
              <Jump icon="box" title="初始库存" hint={stock.data?.some(row => row.physical_stock == null)
                ? '还有商品没填库存' : '核对单品和套装里的备货数量'} path="/staff/events?section=roster" />
              <Jump icon="cash" title="收款方式"
                hint={state.methods.map(m => m.name).join('、') || '选择现金或添加收款码'} path="/staff/events?section=payment" />
            </>}
          </section>
        )}
        {closed && (
          <section className="desk-section">
            <div className="section-heading">
              <h2>本场账目 · {event.currency === 'CNY' ? '人民币' : '日元'}</h2>
              <button className="small" aria-pressed={visible} onClick={() => setVisible(v => !v)}>
                <Icon name="preview" size={17} />{visible ? '隐藏金额' : '显示金额'}
              </button>
            </div>
            <div className="desk-balance">
              <div><span>净销售额</span><strong>{amount(dash.data?.netSalesMinor)}</strong></div>
              <div><span>退款</span><strong>{amount(dash.data?.refundMinor)}</strong></div>
              <div><span>现金差额</span><strong>{settlement ? amount(settlement.difference_minor) : '未结算'}</strong></div>
            </div>
            <Jump icon="report" title={settlement ? '查看结算记录' : '核对现金并结算'} path={settlement ? '/staff/reports?tab=cash' : '/staff/reports?section=count'} />
          </section>
        )}
        {!draft && (
          <section className="desk-section" aria-label="最近订单">
            <div className="section-heading">
              <h2>最近订单</h2>
              <button className="small ghost" onClick={() => navigate('/staff/orders')}>查看全部订单<Icon name="next" size={15} /></button>
            </div>
            {recent.loading ? <Spinner label="读取订单…" /> : recent.error ? <ErrorBox message={recent.error} /> :
              recent.data?.length ? <div className="recent-orders">
                <table>
                  <thead><tr><th scope="col">取货号</th><th scope="col">商品明细</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
                  <tbody>{recent.data.map(order => (
                    <tr key={order.id}>
                      <th scope="row">#{order.human_readable_number}</th>
                      <td>
                        <div className="recent-order-summary">{order.item_summary || '查看商品明细'}</div>
                        <div className="tiny muted">{new Date(order.created_at).toLocaleString('zh-CN')} · {order.source === 'kiosk' ? '顾客下单' : '摊主开单'}</div>
                      </td>
                      <td><span className={'badge ' + orderStatusClass(order.status)}>{orderStatusLabel(order.status, order.total_minor)}</span></td>
                      <td>{order.status === 'pending_payment' ?
                        <button className="small" onClick={() => navigate('/staff/pending?order=' + order.id)}>{order.total_minor ? '去收款' : '去发放'}</button> :
                        <button className="small ghost" onClick={() => navigate('/staff/orders?order=' + order.id)}>查看详情</button>}
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div> : <p className="muted">本场还没有订单。</p>}
          </section>
        )}
      </div>
      <div className="desk-aside">
        {active && stock.data && <StockNotes rows={stock.data} />}
        <section className="desk-section">
          <div className="section-heading"><h2>{draft ? '菜单设置' : closed ? '收摊后' : '常用操作'}</h2></div>
          {draft ? <>
            <Jump icon="book" title="添加商品" hint="在商品库里录入新作品" path="/staff/products" />
            <Jump icon="coupon" title="优惠活动" hint="设置单品优惠和满减" path="/staff/promotions" />
            <Jump icon="list" title="调整菜单顺序" path="/preview" />
          </> : closed ? <>
            <Jump icon="box" title="核对剩余库存" path="/staff/inventory" />
            <Jump icon="backup" title="备份与恢复" path="/staff/backup" />
            <Jump icon="calendar" title="管理展会" hint="复制本场设置，准备下一场" path="/staff/events" />
          </> : <>
            <Jump icon="calendar" title="展会配置" path="/staff/events" />
            <Jump icon="coupon" title="优惠活动" path="/staff/promotions" />
            <Jump icon="report" title="报表与收摊" path="/staff/reports" />
          </>}
        </section>
      </div>
    </div>
  </>;
}

import { Link, useSearchParams } from 'react-router-dom';
import { getEvent } from '../../services/events';
import { useApp } from '../../store';
import { ErrorBox, Spinner, useAsync } from '../components';
import { Icon } from '../Icon';
import { NoEvent } from '../Workspace';
import { PromotionWorkspace } from '../PromotionSettings';

export default function StaffPromotionsPage() {
  const [params] = useSearchParams();
  const currentEventId = useApp(s => s.currentEventId);
  const eventId = params.get('event') || currentEventId;
  const state = useAsync(() => eventId ? getEvent(eventId) : Promise.resolve(null), [eventId]);
  if (state.loading) return <Spinner label="读取展会…"/>;
  if (!state.data) return <><ErrorBox message={state.error}/><NoEvent /></>;
  const event = state.data;
  return <div className="page promotion-page" key={event.id}>
    <div className="page-head">
      <h1>优惠活动</h1>
      {eventId !== currentEventId && <span className="badge">{event.name}</span>}
      <span className="spacer" />
      <Link className="btn" to="/staff/events?section=offers"><Icon name="calendar" size={18} />返回展会配置</Link>
    </div>
    <PromotionWorkspace eventId={event.id} currency={event.currency} disabled={event.status === 'closed'}/>
  </div>;
}

import { useNavigate } from 'react-router-dom';
import { Icon } from './Icon';

export function NoEvent() {
  const navigate = useNavigate();
  return <div className="empty-action">
    <Icon name="calendar" size={36} />
    <h2>请先选择展会</h2>
    <button className="primary" onClick={() => navigate('/staff/events')}>前往展会配置<Icon name="arrow" size={19} /></button>
  </div>;
}

export function DeskSearch({ label, placeholder, value, onChange }: {
  label: string; placeholder: string; value: string; onChange: (value: string) => void;
}) {
  return <div className="desk-search">
    <Icon name="search" size={18} />
    <input type="search" aria-label={label} placeholder={placeholder} value={value}
      onChange={e => onChange(e.target.value)} />
  </div>;
}

export function Filters({ label, options, value, onChange }: {
  label: string; options: [string, string, number?][]; value: string; onChange: (value: string) => void;
}) {
  return <div className="desk-filters" role="group" aria-label={label}>
    {options.map(([id, name, count]) => (
      <button type="button" key={id} aria-pressed={value === id} onClick={() => onChange(id)}>
        {name}{count != null && <span>{count}</span>}
      </button>
    ))}
  </div>;
}

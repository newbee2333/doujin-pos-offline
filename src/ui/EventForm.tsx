import { useState } from 'react';
import { EVENT_DATE_MAX, EVENT_DATE_MIN, validateEventDates } from '../domain/event-dates';
import type { Currency, Event } from '../domain/types';
import { createEvent, updateEvent } from '../services/events';
import { errorMessage } from '../store';
import { ErrorBox, Field, Modal } from './components';

export default function EventForm({ event, onClose, onSaved }: {
  event?: Event;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState(event?.name ?? '');
  const [booth, setBooth] = useState(event?.booth_number ?? '');
  const [currency, setCurrency] = useState<Currency>(event?.currency ?? 'CNY');
  const [start, setStart] = useState(event?.start_date ?? '');
  const [end, setEnd] = useState(event?.end_date ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changingCurrency = event && currency !== event.currency;
  const fixedCurrency = event && event.status !== 'draft';

  async function submit() {
    if (busy || !name.trim()) return;
    const dateError = validateEventDates(start || null, end || null);
    if (dateError) {
      setError(dateError);
      return;
    }
    if (changingCurrency && !window.confirm('更改币种会重设本场价格并清除本场优惠。确定保存吗？')) return;
    setBusy(true);
    setError(null);
    try {
      const values = { name: name.trim(), booth_number: booth.trim() || null, currency, start_date: start || null, end_date: end || null };
      if (event) {
        await updateEvent(event.id, values);
        onSaved(event.id);
      } else {
        onSaved(await createEvent(values));
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={event ? '修改展会信息' : '新建展会'}
      onClose={busy ? undefined : onClose}
      actions={<>
        <button onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" form="event-form" className="primary" disabled={busy || !name.trim()}>
          {busy && <span className="spinner" />}{event ? '保存修改' : '创建'}
        </button>
      </>}
    >
      <form id="event-form" className="col" noValidate onSubmit={e => { e.preventDefault(); void submit(); }}>
        <Field label="展会名称">
          <input value={name} onChange={e => setName(e.target.value)} placeholder="例如 夏日同人展" required />
        </Field>
        <div className="grid cols-2">
          <Field label="摊位号（选填）">
            <input value={booth} onChange={e => setBooth(e.target.value)} placeholder="例如 A12" />
          </Field>
          <Field label={fixedCurrency ? '币种（开场后固定）' : '币种'}>
            <select disabled={fixedCurrency} value={currency} onChange={e => setCurrency(e.target.value as Currency)}>
              <option value="CNY">人民币 / CNY</option>
              <option value="JPY">日元 / JPY</option>
            </select>
          </Field>
          <Field label="开始日期（选填）">
            <input type="date" min={EVENT_DATE_MIN} max={EVENT_DATE_MAX} value={start} onChange={e => setStart(e.target.value)} />
          </Field>
          <Field label="结束日期（选填）">
            <input type="date" min={EVENT_DATE_MIN} max={EVENT_DATE_MAX} value={end} onChange={e => setEnd(e.target.value)} />
          </Field>
        </div>
        {start && !end && <button type="button" className="small ghost" onClick={() => setEnd(start)}>仅一天</button>}
        {changingCurrency && <div className="notice" role="status">
          商品会改用新币种的默认价，没有默认价的需重新定价。优惠会清空，库存不变。
        </div>}
        <ErrorBox message={error} />
      </form>
    </Modal>
  );
}

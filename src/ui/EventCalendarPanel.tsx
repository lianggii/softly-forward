import { useEffect, useState, type FormEvent } from 'react';
import type { CalendarEvent } from '../data/domain';
import { calendarEventsRepository } from '../data/repositories';
import { TimeSelect } from './TimeSelect';
import { AppIcon } from './AppIcon';

type Props = { onError: (error: unknown) => void; onNotice: (message: string) => void; weekStartsOn: 'sunday' | 'monday' };
type EventDraft = { title: string; localDate: string; endLocalDate: string; startTime: string; endTime: string; location: string; notes: string };

function localDateToday(): string {
  const date = new Date();
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function localDateValue(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dateFromLocalDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setFullYear(year!, month! - 1, day!);
  date.setHours(12, 0, 0, 0);
  return date;
}

function shiftDate(value: string, amount: number): string {
  const date = dateFromLocalDate(value);
  date.setDate(date.getDate() + amount);
  return localDateValue(date);
}

function monthOf(value: string): string {
  return value.slice(0, 7);
}

function emptyDraft(localDate: string): EventDraft {
  return { title: '', localDate, endLocalDate: localDate, startTime: '', endTime: '', location: '', notes: '' };
}

function formatDay(value: string, options: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' }): string {
  return new Intl.DateTimeFormat(undefined, options).format(dateFromLocalDate(value));
}

function eventIncludesDate(event: CalendarEvent, date: string): boolean {
  return event.localDate <= date && (event.endLocalDate ?? event.localDate) >= date;
}

function eventTimeLabel(event: CalendarEvent, date: string): string {
  if (!event.startTime) return date > event.localDate ? 'Continues · all day' : 'All day';
  if (date > event.localDate) return `Continues · until ${event.endTime ?? 'end of day'}`;
  const range = event.endTime ? `${event.startTime}–${event.endTime}` : event.startTime;
  const endDate = event.endLocalDate ?? event.localDate;
  return endDate > event.localDate ? `${range} · ends ${formatDay(endDate, { weekday: 'short', month: 'short', day: 'numeric' })}` : range;
}

export function EventCalendarPanel({ onError, onNotice, weekStartsOn }: Props) {
  const today = localDateToday();
  const [selectedDate, setSelectedDate] = useState(today);
  const [visibleMonth, setVisibleMonth] = useState(monthOf(today));
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<EventDraft>(emptyDraft(today));
  const [editingId, setEditingId] = useState<string>();
  const [formOpen, setFormOpen] = useState(false);

  async function refresh() {
    const nextEvents = await calendarEventsRepository.list();
    setEvents(nextEvents.sort((left, right) => left.localDate.localeCompare(right.localDate) || (left.startTime ?? '').localeCompare(right.startTime ?? '') || left.title.localeCompare(right.title)));
    setLoading(false);
  }

  useEffect(() => {
    void refresh().catch((error: unknown) => { setLoading(false); onError(error); });
  }, []);

  const monthStart = dateFromLocalDate(`${visibleMonth}-01`);
  const startDay = weekStartsOn === 'monday' ? 1 : 0;
  const gridStart = shiftDate(`${visibleMonth}-01`, -((monthStart.getDay() - startDay + 7) % 7));
  const monthDays = Array.from({ length: 42 }, (_, index) => shiftDate(gridStart, index));
  const monthHeading = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(monthStart);
  const dayEvents = events.filter((event) => eventIncludesDate(event, selectedDate));
  const weekdays = weekStartsOn === 'monday' ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] : ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

  function selectDate(date: string) {
    setSelectedDate(date);
    setVisibleMonth(monthOf(date));
    if (formOpen && !editingId) setDraft((current) => ({ ...current, localDate: date, endLocalDate: current.endLocalDate === current.localDate || current.endLocalDate < date ? date : current.endLocalDate }));
  }

  function startNewEvent() {
    setEditingId(undefined);
    setDraft(emptyDraft(selectedDate));
    setFormOpen(true);
  }

  useEffect(() => {
    const jumpToToday = () => selectDate(today);
    window.addEventListener('softly-forward:agenda-today', jumpToToday);
    return () => window.removeEventListener('softly-forward:agenda-today', jumpToToday);
  }, [today, formOpen, editingId]);

  function editEvent(event: CalendarEvent) {
    setEditingId(event.id);
    setSelectedDate(event.localDate);
    setVisibleMonth(monthOf(event.localDate));
    setDraft({ title: event.title, localDate: event.localDate, endLocalDate: event.endLocalDate ?? event.localDate, startTime: event.startTime ?? '', endTime: event.endTime ?? '', location: event.location ?? '', notes: event.notes ?? '' });
    setFormOpen(true);
  }

  function cancelForm() {
    setEditingId(undefined);
    setFormOpen(false);
  }

  async function saveEvent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const endLocalDate = draft.endLocalDate || draft.localDate;
    if (endLocalDate < draft.localDate) {
      onError(new Error('Tanggal selesai harus sama atau setelah tanggal mulai.'));
      return;
    }
    if (draft.endTime && !draft.startTime) {
      onError(new Error('Pilih waktu mulai sebelum mengisi waktu selesai.'));
      return;
    }
    if (draft.startTime && draft.endTime && endLocalDate === draft.localDate && draft.endTime <= draft.startTime) {
      onError(new Error('Untuk acara yang melewati tengah malam, ubah tanggal selesai ke hari berikutnya.'));
      return;
    }
    const values = {
      title: draft.title.trim(),
      localDate: draft.localDate,
      ...(endLocalDate !== draft.localDate ? { endLocalDate } : {}),
      ...(draft.startTime ? { startTime: draft.startTime } : {}),
      ...(draft.endTime ? { endTime: draft.endTime } : {}),
      ...(draft.location.trim() ? { location: draft.location.trim() } : {}),
      ...(draft.notes.trim() ? { notes: draft.notes.trim() } : {}),
    };
    try {
      if (editingId) await calendarEventsRepository.update(editingId, values);
      else await calendarEventsRepository.create(values);
      setSelectedDate(draft.localDate);
      setVisibleMonth(monthOf(draft.localDate));
      cancelForm();
      await refresh();
      onNotice(editingId ? 'Event updated.' : 'Event saved to your calendar.');
    } catch (error) { onError(error); }
  }

  async function deleteEvent(event: CalendarEvent) {
    if (!window.confirm(`Delete “${event.title}” from your calendar?`)) return;
    try {
      await calendarEventsRepository.delete(event.id);
      await refresh();
      onNotice('Event deleted.');
    } catch (error) { onError(error); }
  }

  return <section className="content-section event-calendar-section" aria-labelledby="calendar-heading">
    <div className="section-heading">
      <div><p className="eyebrow">Plans with a date</p><h2 id="calendar-heading">Agenda</h2></div>
      <button className="button primary" type="button" onClick={startNewEvent}>+ Add event</button>
    </div>
    <p className="section-intro">Keep appointments, outings, and other dated plans here. Recurring routines stay on Today.</p>

    <div className="event-calendar-layout">
      <section className="month-card" aria-label="Choose a date">
        <div className="calendar-heading">
          <div><p className="eyebrow">Your plans</p><h3>{monthHeading}</h3></div>
          <div className="calendar-month-actions">
            <button type="button" aria-label="Previous month" onClick={() => setVisibleMonth((current) => shiftDate(`${current}-01`, -1).slice(0, 7))}><AppIcon name="chevron-left" size={17} /></button>
            <button type="button" aria-label="Next month" onClick={() => setVisibleMonth((current) => shiftDate(`${current}-01`, 32).slice(0, 7))}><AppIcon name="chevron-right" size={17} /></button>
          </div>
        </div>
        <div className="calendar-weekdays" aria-hidden="true">{weekdays.map((day) => <span key={day}>{day}</span>)}</div>
        <div className="calendar-days">
          {monthDays.map((date) => {
            const eventCount = events.filter((event) => eventIncludesDate(event, date)).length;
            return <button key={date} type="button" className={`calendar-day ${monthOf(date) === visibleMonth ? '' : 'outside-month'} ${date === selectedDate ? 'selected-day' : ''} ${date === today ? 'today-marker' : ''} ${eventCount ? 'has-reminders' : ''}`} aria-label={`${formatDay(date)}${eventCount ? `, ${eventCount} ${eventCount === 1 ? 'event' : 'events'}` : ', no events'}`} aria-pressed={date === selectedDate} onClick={() => selectDate(date)}>
              <span>{Number(date.slice(-2))}</span>{eventCount > 0 && <i aria-hidden="true">{eventCount > 1 ? eventCount : '•'}</i>}
            </button>;
          })}
        </div>
        <button className="text-button today-link" type="button" onClick={() => selectDate(today)}>Jump to today</button>
      </section>

      <section className="event-day-panel" aria-labelledby="selected-day-heading">
        <header className="event-day-heading">
          <div><p className="eyebrow">Agenda</p><h3 id="selected-day-heading">{formatDay(selectedDate)}</h3><p>{dayEvents.length ? `${dayEvents.length} ${dayEvents.length === 1 ? 'plan' : 'plans'}` : 'Nothing planned'}</p></div>
        </header>
        {loading ? <p className="empty-state compact-empty">Loading calendar…</p> : dayEvents.length === 0 && !formOpen ? <div className="event-empty"><span aria-hidden="true">◷</span><p>Your events, outings, and appointments for this date will show here.</p></div> : <div className="event-list">
          {dayEvents.map((event) => <article className={`event-card ${selectedDate > event.localDate ? 'continuing-event' : ''}`} key={event.id}>
            <div className="event-time">{eventTimeLabel(event, selectedDate)}</div>
            <div className="event-copy"><h4>{event.title}</h4>{event.location && <p className="event-location">⌖ {event.location}</p>}{event.notes && <p className="event-notes">{event.notes}</p>}<div className="event-actions"><button className="text-button" type="button" onClick={() => editEvent(event)}>Edit</button><button className="text-button danger-text" type="button" onClick={() => void deleteEvent(event)}>Delete</button></div></div>
          </article>)}
        </div>}
        {formOpen && <form className="event-form" onSubmit={(event) => void saveEvent(event)}>
          <div className="form-heading"><div><p className="eyebrow">{editingId ? 'Update your plan' : 'Add to your calendar'}</p><h3>{editingId ? 'Edit event' : 'New event'}</h3></div><button className="text-button" type="button" onClick={cancelForm}>Cancel</button></div>
          <label className="event-form-field">What is happening?
            <input autoFocus value={draft.title} onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))} maxLength={200} placeholder="Dinner with a friend, outing…" required />
          </label>
          <div className="event-date-fields">
            <label>Starts on<input type="date" value={draft.localDate} onChange={(event) => setDraft((current) => ({ ...current, localDate: event.target.value, endLocalDate: current.endLocalDate === current.localDate || current.endLocalDate < event.target.value ? event.target.value : current.endLocalDate }))} required /></label>
            <label>Ends on<input type="date" min={draft.localDate} value={draft.endLocalDate} onChange={(event) => setDraft((current) => ({ ...current, endLocalDate: event.target.value }))} required /></label>
          </div>
          <details className="advanced-details event-extra-fields" open={Boolean(draft.startTime || draft.location || draft.notes)}>
            <summary>Time, place, and notes <span>optional</span></summary>
            <div className="event-time-fields"><label>Starts at<TimeSelect label="Event starts at" value={draft.startTime} onChange={(startTime) => setDraft((current) => ({ ...current, startTime }))} /></label><label>Ends at<TimeSelect label="Event ends at" value={draft.endTime} onChange={(endTime) => setDraft((current) => ({ ...current, endTime }))} disabled={!draft.startTime} /></label></div>
            {draft.startTime && draft.endTime && draft.endLocalDate === draft.localDate && draft.endTime <= draft.startTime && <p className="form-hint">This looks like an overnight event. Set “Ends on” to the next day.</p>}
            <label className="event-form-field">Place<input value={draft.location} onChange={(event) => setDraft((current) => ({ ...current, location: event.target.value }))} maxLength={300} placeholder="Where are you going?" /></label>
            <label className="event-form-field">Notes<textarea value={draft.notes} onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))} maxLength={4000} rows={3} placeholder="Anything to remember…" /></label>
          </details>
          <div className="form-actions"><button className="button primary" type="submit">{editingId ? 'Save changes' : 'Save event'}</button></div>
        </form>}
      </section>
    </div>
  </section>;
}

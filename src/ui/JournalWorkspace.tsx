import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { DayReview } from '../data/domain';
import { dayReviewsRepository } from '../data/repositories';
import { MoodFaceIcon } from './MoodTracker';
import { RichMarkdownEditor, RichMarkdownToolbar } from './RichMarkdownEditor';
import { SidebarResizeHandle } from './SidebarResizeHandle';

type Props = { localDate: string; onDateChange: (date: string) => void; onError: (error: unknown) => void; onNotice: (message: string) => void; sidebarWidth: number; onSidebarWidthChange: (width: number) => void; showStats: boolean };
type BrowseMode = { kind: 'all' } | { kind: 'month'; value: string } | { kind: 'memories'; value: string };

function dateAtNoon(date: string): Date { return new Date(`${date}T12:00:00`); }
function localDate(date: Date): string { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
function todayDate(): string { return localDate(new Date()); }
function monthLabel(value: string): string {
  const [year, month] = value.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(year!, month! - 1, 1, 12));
}
function dateHeading(value: string): string {
  const date = dateAtNoon(value);
  const day = date.getDate();
  const suffix = day % 100 >= 11 && day % 100 <= 13 ? 'th' : day % 10 === 1 ? 'st' : day % 10 === 2 ? 'nd' : day % 10 === 3 ? 'rd' : 'th';
  return `${new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long' }).format(date)} ${day}${suffix}`;
}
function shiftDate(value: string, days: number): string { const date = dateAtNoon(value); date.setDate(date.getDate() + days); return localDate(date); }
function monthDates(value: string): string[] {
  const [year, month] = value.split('-').map(Number);
  const first = new Date(year!, month! - 1, 1, 12);
  const start = new Date(year!, month! - 1, 1 - first.getDay(), 12);
  return Array.from({ length: 42 }, (_, index) => { const day = new Date(start); day.setDate(start.getDate() + index); return localDate(day); });
}
function monthKey(date: string): string { return date.slice(0, 7); }
type Draft = { reflection: string; mood?: DayReview['mood']; energy?: number; stress?: number; happyMemory?: boolean };

export function JournalWorkspace({ localDate: selectedDate, onDateChange, onError, onNotice, sidebarWidth, onSidebarWidthChange, showStats }: Props) {
  const today = todayDate();
  const [reviews, setReviews] = useState<DayReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Draft>({ reflection: '' });
  const [loadedDate, setLoadedDate] = useState('');
  const [month, setMonth] = useState(monthKey(selectedDate));
  const [browse, setBrowse] = useState<BrowseMode>({ kind: 'all' });
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateDraft, setTemplateDraft] = useState('');
  const editorRef = useRef<HTMLDivElement>(null);
  const templateEditorRef = useRef<HTMLDivElement>(null);
  const dirtyRef = useRef(false);
  const draftRef = useRef(draft);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveRef = useRef<() => void>(() => undefined);
  draftRef.current = draft;

  useEffect(() => {
    let active = true;
    void dayReviewsRepository.list().then((items) => { if (active) setReviews(items); }).catch(onError).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const refresh = () => { void dayReviewsRepository.list().then((items) => { if (active) setReviews(items); }).catch(onError); };
    window.addEventListener('softly-forward:day-review-changed', refresh);
    return () => { active = false; window.removeEventListener('softly-forward:day-review-changed', refresh); };
  }, []);

  useEffect(() => {
    const openTemplateEditor = () => {
      setTemplateDraft(window.localStorage.getItem('softly-forward-journal-template') ?? '');
      setTemplateOpen(true);
    };
    window.addEventListener('softly-forward:journal-edit-template', openTemplateEditor);
    return () => window.removeEventListener('softly-forward:journal-edit-template', openTemplateEditor);
  }, []);

  const reviewByDate = useMemo(() => new Map(reviews.map((review) => [review.localDate, review])), [reviews]);
  const template = window.localStorage.getItem('softly-forward-journal-template') ?? '';

  useEffect(() => {
    if (dirtyRef.current && loadedDate === selectedDate) { setMonth(monthKey(selectedDate)); return; }
    if (dirtyRef.current && loadedDate && loadedDate !== selectedDate) saveRef.current();
    const review = reviewByDate.get(selectedDate);
    setDraft({
      reflection: review?.reflection ?? template,
      mood: review?.mood,
      energy: review?.energy,
      stress: review?.stress,
      happyMemory: review?.happyMemory,
    });
    setLoadedDate(selectedDate);
    setMonth(monthKey(selectedDate));
  }, [selectedDate, reviews]);

  function saveCurrent() {
    if (!dirtyRef.current || !loadedDate) return;
    const date = loadedDate;
    const snapshot = { ...draftRef.current };
    dirtyRef.current = false;
    setSaving(true);
    saveQueueRef.current = saveQueueRef.current.catch(() => undefined).then(async () => {
      const review = await dayReviewsRepository.saveReflection({
        localDate: date,
        reflection: snapshot.reflection,
        mood: snapshot.mood ?? null,
        energy: snapshot.energy ?? null,
        stress: snapshot.stress ?? null,
        happyMemory: Boolean(snapshot.happyMemory),
      });
      setReviews((items) => [...items.filter((item) => item.localDate !== review.localDate), review]);
      window.dispatchEvent(new Event('softly-forward:day-review-changed'));
      setSaving(false);
    }).catch((error: unknown) => {
      dirtyRef.current = true;
      setSaving(false);
      onError(error);
    });
  }
  saveRef.current = saveCurrent;

  useEffect(() => {
    if (!dirtyRef.current || loadedDate !== selectedDate) return;
    const timer = window.setTimeout(saveCurrent, 650);
    return () => window.clearTimeout(timer);
  }, [draft, loadedDate, selectedDate]);

  useEffect(() => () => { if (dirtyRef.current) saveRef.current(); }, []);

  function updateDraft(changes: Partial<Draft>) {
    dirtyRef.current = true;
    setDraft((value) => ({ ...value, ...changes }));
  }

  function selectDate(date: string) {
    if (date > today) return;
    saveCurrent();
    setBrowse({ kind: 'all' });
    onDateChange(date);
  }

  const entries = useMemo(() => reviews.filter((review) => review.reflection.trim().length > 0).sort((left, right) => right.localDate.localeCompare(left.localDate)), [reviews]);
  const memories = useMemo(() => reviews.filter((review) => review.happyMemory).sort((left, right) => right.localDate.localeCompare(left.localDate)), [reviews]);
  const monthOptions = useMemo(() => [...new Set(entries.map((review) => monthKey(review.localDate)))].sort((a, b) => b.localeCompare(a)), [entries]);
  const yearOptions = useMemo(() => [...new Set(memories.map((review) => review.localDate.slice(0, 4)))].sort((a, b) => b.localeCompare(a)), [memories]);
  const journalDates = useMemo(() => new Set(entries.map((review) => review.localDate)), [entries]);
  const streak = useMemo(() => {
    const dates = new Set(entries.map((review) => review.localDate));
    let cursor = dates.has(today) ? today : dates.has(shiftDate(today, -1)) ? shiftDate(today, -1) : '';
    let count = 0;
    while (cursor && dates.has(cursor)) { count += 1; cursor = shiftDate(cursor, -1); }
    return count;
  }, [entries, today]);
  const shownEntries = browse.kind === 'month'
    ? entries.filter((review) => monthKey(review.localDate) === browse.value)
    : browse.kind === 'memories' ? memories.filter((review) => review.localDate.startsWith(`${browse.value}-`)) : entries;
  const calendarDays = useMemo(() => monthDates(month), [month]);
  const moodLabel = draft.mood ?? reviewByDate.get(selectedDate)?.mood;
  const visibleReview = reviewByDate.get(selectedDate);
  const displayedReflection = loadedDate === selectedDate ? draft.reflection : visibleReview?.reflection ?? template;
  const entryCount = entries.length;
  const memoryCount = memories.length;
  const monthCount = monthOptions.length;

  function stepMonth(offset: number) {
    const [year, monthNumber] = month.split('-').map(Number);
    const shifted = new Date(year!, monthNumber! - 1 + offset, 1, 12);
    setMonth(monthKey(localDate(shifted)));
  }

  function browseMonth(value: string) {
    setBrowse({ kind: 'month', value });
    const latest = entries.find((entry) => monthKey(entry.localDate) === value);
    if (latest) { saveCurrent(); onDateChange(latest.localDate); }
    setMonth(value);
  }

  function browseMemoryYear(value: string) {
    setBrowse({ kind: 'memories', value });
    const latest = memories.find((entry) => entry.localDate.startsWith(`${value}-`));
    if (latest) { saveCurrent(); onDateChange(latest.localDate); }
  }

  function editTemplate() {
    setTemplateDraft(template);
    setTemplateOpen(true);
  }
  function saveTemplate() {
    window.localStorage.setItem('softly-forward-journal-template', templateDraft);
    setTemplateOpen(false);
    onNotice('Journal template saved.');
  }

  return <div className="journal-workspace" style={{ '--journal-sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
    <main className="journal-main-pane">
      <div className="journal-center-column">
        {browse.kind === 'month' && <h2 className="journal-archive-heading">{monthLabel(browse.value)}</h2>}
        {browse.kind === 'memories' && <h2 className="journal-archive-heading">{browse.value}</h2>}
        {browse.kind === 'memories' && !shownEntries.length ? <div className="journal-empty-memory"><span aria-hidden="true">▤</span><h2>Your Memories Timeline is Empty</h2><p>No happy memories yet in {browse.value}</p></div> : <article className="journal-entry-card">
          <header className="journal-entry-heading">
            <div className="journal-entry-date-mark"><span>{new Intl.DateTimeFormat(undefined, { month: 'short' }).format(dateAtNoon(selectedDate)).toUpperCase()}</span><strong>{Number(selectedDate.slice(-2))}</strong></div>
            <h1>{dateHeading(selectedDate)}</h1>
            <div className="journal-entry-actions">
              <button className={`journal-memory-button${draft.happyMemory ? ' active' : ''}`} type="button" title={draft.happyMemory ? 'Remove from happy memories' : 'Save as a happy memory'} aria-label={draft.happyMemory ? 'Remove from happy memories' : 'Save as a happy memory'} aria-pressed={Boolean(draft.happyMemory)} onClick={() => updateDraft({ happyMemory: !draft.happyMemory })}>✦</button>
              <button className="journal-entry-mood" type="button" title={moodLabel ? `Mood: ${moodLabel}` : 'Track mood'} aria-label="Open mood tracker" onClick={() => window.dispatchEvent(new Event('softly-forward:open-mood-tracker'))}><MoodFaceIcon mood={moodLabel} selected={Boolean(moodLabel)} /></button>
            </div>
          </header>
          <div className="journal-entry-editor">
            <RichMarkdownEditor key={selectedDate} editorRef={editorRef} value={displayedReflection} disabled={loading || loadedDate !== selectedDate} onChange={(reflection) => updateDraft({ reflection })} placeholder="Write something beautiful…" />
          </div>
          <footer className="journal-entry-footer"><span>{loading ? 'Loading journal…' : saving ? 'Saving…' : 'Saved'}</span><span>{draft.energy !== undefined ? `Energy ${draft.energy}%` : ''}{draft.stress !== undefined ? `${draft.energy !== undefined ? ' · ' : ''}Stress ${draft.stress}%` : ''}</span></footer>
          <RichMarkdownToolbar editorRef={editorRef} label="Journal formatting" />
        </article>}
      </div>
    </main>
    <aside className="journal-sidebar" aria-label="Journal calendar and history">
      <SidebarResizeHandle value={sidebarWidth} min={210} max={360} side="right" label="journal sidebar" cssVariable="--journal-sidebar-width" variableTarget=".journal-workspace" onChange={onSidebarWidthChange} />
      <section className="journal-calendar" aria-label="Calendar">
        <header><h2>{monthLabel(month)}</h2><div className="journal-sidebar-controls"><div className="journal-month-controls"><button type="button" aria-label="Previous month" onClick={() => stepMonth(-1)}>‹</button><button type="button" aria-label="Next month" onClick={() => stepMonth(1)}>›</button></div></div></header>
        <div className="journal-calendar-grid journal-calendar-weekdays" aria-hidden="true">{['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((day) => <span key={day}>{day}</span>)}</div>
        <div className="journal-calendar-grid">{calendarDays.map((day) => {
          const isInMonth = monthKey(day) === month;
          const hasEntry = journalDates.has(day);
          return <button key={day} type="button" className={`journal-calendar-day${!isInMonth ? ' other-month' : ''}${selectedDate === day ? ' selected' : ''}${hasEntry ? ' has-entry' : ''}${day > today ? ' future' : ''}`} aria-label={`${dateHeading(day)}${hasEntry ? ', journal entry' : ''}`} aria-pressed={selectedDate === day} disabled={day > today} onClick={() => selectDate(day)}><span>{Number(day.slice(-2))}</span>{hasEntry && <i />}</button>;
        })}</div>
      </section>
      <button className="journal-template-button" type="button" onClick={editTemplate}>Edit template</button>
      {showStats && <dl className="journal-stat-list"><div><dt>Total entries</dt><dd>{entryCount}</dd></div><div><dt>Total memories</dt><dd>{memoryCount}</dd></div><div><dt>Current streak</dt><dd>{streak}</dd></div><div><dt>Months journaling</dt><dd>{monthCount}</dd></div></dl>}
      <section className="journal-browse-section"><h3>Browse journal</h3><button type="button" className={browse.kind === 'all' ? 'active' : ''} onClick={() => setBrowse({ kind: 'all' })}>All time</button></section>
      {monthOptions.length > 0 && <section className="journal-browse-section"><h3>Browse by month</h3>{monthOptions.map((value) => <button type="button" key={value} className={browse.kind === 'month' && browse.value === value ? 'active' : ''} onClick={() => browseMonth(value)}><span>{monthLabel(value)}</span><small>{entries.filter((entry) => monthKey(entry.localDate) === value).length}</small></button>)}</section>}
      {yearOptions.length > 0 && <section className="journal-browse-section"><h3>Happy memories by year</h3>{yearOptions.map((value) => <button type="button" key={value} className={browse.kind === 'memories' && browse.value === value ? 'active' : ''} onClick={() => browseMemoryYear(value)}>{value}</button>)}</section>}
    </aside>
    {templateOpen && <div className="journal-template-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) setTemplateOpen(false); }}>
      <section className="journal-template-dialog" role="dialog" aria-modal="true" aria-labelledby="journal-template-title">
        <div className="journal-template-info"><span aria-hidden="true">ⓘ</span><p>Customize the template for new journal entries. Add questions you want to reflect on or reminders for what matters to you.</p></div>
        <label id="journal-template-title" className="journal-template-label">Your template for new entries</label>
        <RichMarkdownEditor editorRef={templateEditorRef} value={templateDraft} onChange={setTemplateDraft} placeholder="Write something beautiful…" />
        <RichMarkdownToolbar editorRef={templateEditorRef} label="Template formatting" />
        <footer><button type="button" className="text-button" onClick={() => setTemplateOpen(false)}>Cancel</button><button type="button" className="button primary" onClick={saveTemplate}>Save template</button></footer>
      </section>
    </div>}
  </div>;
}

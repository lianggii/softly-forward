import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DayReview } from '../data/domain';
import { dayReviewsRepository } from '../data/repositories';
import { RichMarkdownEditor, RichMarkdownToolbar } from './RichMarkdownEditor';
import { AppIcon, type IconName } from './AppIcon';

const moodChoices: Array<{ value: NonNullable<DayReview['mood']>; label: string }> = [
  { value: 'rough', label: 'Rough' }, { value: 'low', label: 'Low' }, { value: 'okay', label: 'Okay' },
  { value: 'good', label: 'Good' }, { value: 'great', label: 'Great' },
];
const scaleSteps = [0, 20, 40, 60, 80, 100];

function localDateToday(): string {
  const date = new Date();
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function MoodFaceIcon({ mood, selected = false }: { mood?: DayReview['mood']; selected?: boolean }) {
  const expression = mood ?? 'okay';
  return <svg className={`mood-face${selected ? ' selected' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="10" />
    {expression === 'rough' ? <g className="mood-face-features" strokeLinecap="round"><path d="m7.7 8 2 2m0-2-2 2m6.6-2 2 2m0-2-2 2" /><path d="M8 17q4-5 8 0" /></g>
      : <g className="mood-face-features" strokeLinecap="round"><circle cx="8.3" cy="9" r=".8" fill="currentColor" stroke="none" /><circle cx="15.7" cy="9" r=".8" fill="currentColor" stroke="none" />{expression === 'low' ? <path d="M8 17q4-4 8 0" /> : expression === 'okay' ? <path d="M8.5 15.8h7" /> : expression === 'great' ? <><path d="M7.2 14q4.8 6 9.6 0" /><path d="M9 15.8h6" /></> : <path d="M7.5 14q4.5 5 9 0" />}</g>}
  </svg>;
}

type Draft = { reflection: string; mood?: DayReview['mood']; energy?: number; stress?: number };

function TrackerScale({ label, icon, value, onChange, disabled }: {
  label: string;
  icon: IconName;
  value?: number;
  onChange: (value: number | undefined) => void;
  disabled: boolean;
}) {
  return <fieldset className="mood-tracker-scale" disabled={disabled}>
    <legend><AppIcon name={icon} size={14} />{label}</legend>
    <div className="mood-scale-options">
      <button className={`mood-scale-unset${value === undefined ? ' selected' : ''}`} type="button" aria-pressed={value === undefined} onClick={() => onChange(undefined)}>Not set</button>
      <div className="mood-scale-values">
        <div className="mood-scale-track" aria-label={label}>
          <span className="mood-scale-line" />
          {scaleSteps.map((step) => <button key={step} className={`mood-scale-point${value === step ? ' selected' : ''}`} style={{ left: `${step}%` }} type="button" aria-label={`${step}%`} aria-pressed={value === step} onClick={() => onChange(step)}><span /></button>)}
        </div>
        <div className="mood-scale-labels" aria-hidden="true">{scaleSteps.map((step) => <span key={step}>{step}%</span>)}</div>
      </div>
    </div>
  </fieldset>;
}

export function MoodTracker({ onError }: { onError: (error: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'mood' | 'journal'>('mood');
  const [draft, setDraft] = useState<Draft>({ reflection: '' });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [position, setPosition] = useState({ top: 56, left: 8 });
  const anchorRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const today = localDateToday();
  const dirtyRef = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const saveRef = useRef<() => Promise<void>>(async () => undefined);

  saveRef.current = async () => {
    if (!dirtyRef.current) return;
    const snapshot = draftRef.current;
    dirtyRef.current = false;
    setSaving(true);
    try {
      await dayReviewsRepository.saveReflection({
        localDate: today,
        reflection: snapshot.reflection,
        mood: snapshot.mood ?? null,
        energy: snapshot.energy ?? null,
        stress: snapshot.stress ?? null,
      });
      window.dispatchEvent(new Event('softly-forward:day-review-changed'));
      setSaving(false);
    } catch (error) {
      dirtyRef.current = true;
      setSaving(false);
      onError(error);
    }
  };

  function close() {
    void saveRef.current();
    setOpen(false);
  }

  function updatePopoverPosition() {
    const anchorRect = anchorRef.current?.getBoundingClientRect();
    if (!anchorRect) return;
    const panelRect = popoverRef.current?.getBoundingClientRect();
    const panelHeight = panelRect?.height ?? Math.min(460, window.innerHeight - 16);
    const top = Math.max(8, Math.min(anchorRect.bottom + 8, window.innerHeight - panelHeight - 8));
    setPosition({ top, left: 8 });
  }

  function openTracker() {
    setMobilePane('mood');
    updatePopoverPosition();
    setOpen(true);
  }

  useEffect(() => {
    const openFromJournal = () => openTracker();
    window.addEventListener('softly-forward:open-mood-tracker', openFromJournal);
    return () => window.removeEventListener('softly-forward:open-mood-tracker', openFromJournal);
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    dirtyRef.current = false;
    void dayReviewsRepository.list().then((reviews) => {
      if (!active) return;
      const existing = reviews.find((review) => review.localDate === today);
      setDraft({
        reflection: existing?.reflection ?? window.localStorage.getItem('softly-forward-journal-template') ?? '',
        mood: existing?.mood,
        energy: existing?.energy,
        stress: existing?.stress,
      });
    }).catch(onError).finally(() => { if (active) setLoading(false); });
    updatePopoverPosition();
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!anchorRef.current?.contains(target) && !popoverRef.current?.contains(target)) close();
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('resize', updatePopoverPosition);
    document.addEventListener('pointerdown', closeOutside);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      active = false;
      window.removeEventListener('resize', updatePopoverPosition);
      document.removeEventListener('pointerdown', closeOutside);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [open, today]);

  useEffect(() => {
    if (!open || loading || !dirtyRef.current) return;
    const timer = window.setTimeout(() => { void saveRef.current(); }, 550);
    return () => window.clearTimeout(timer);
  }, [open, loading, draft]);

  function updateDraft(changes: Partial<Draft>) {
    dirtyRef.current = true;
    setDraft((current) => ({ ...current, ...changes }));
  }

  const selected = moodChoices.find(({ value }) => value === draft.mood);
  return <>
    <button ref={anchorRef} className={`global-action-button mood-tracker-trigger${open || selected ? ' active' : ''}`} type="button" title={selected ? `Mood: ${selected.label}` : 'Track today’s mood'} aria-label={selected ? `Mood tracker, today: ${selected.label}` : 'Open mood tracker'} aria-haspopup="dialog" aria-expanded={open} onClick={() => open ? close() : openTracker()}>{draft.mood ? <MoodFaceIcon mood={draft.mood} selected /> : <MoodFaceIcon />}</button>
    {open && createPortal(<>
      <div className="mood-tracker-backdrop" aria-hidden="true" onPointerDown={close} />
      <section ref={popoverRef} className="mood-tracker-popover" role="dialog" aria-modal="true" aria-label="Daily journal and mood tracker" data-mobile-pane={mobilePane} style={{ top: position.top, left: position.left }}>
        <header className="mood-tracker-mobile-header">
          <div><small>Daily check-in</small><strong>{new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${today}T12:00:00`))}</strong></div>
          <button className="mood-tracker-close" type="button" aria-label="Close mood tracker" onClick={close}><AppIcon name="close" size={18} /></button>
        </header>
        <div className="mood-tracker-mobile-tabs" role="tablist" aria-label="Check-in sections">
          <button type="button" role="tab" aria-controls="mood-panel" aria-selected={mobilePane === 'mood'} onClick={() => setMobilePane('mood')}>Mood</button>
          <button type="button" role="tab" aria-controls="mood-journal-panel" aria-selected={mobilePane === 'journal'} onClick={() => setMobilePane('journal')}>Journal</button>
        </div>
        <div className="mood-journal-pane" id="mood-journal-panel" role="tabpanel" aria-label="Journal">
          <header className="mood-journal-heading"><span>{new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${today}T12:00:00`))}</span><span className="mood-save-state" role="status">{loading ? 'Loading…' : saving ? 'Saving…' : 'Saved'}</span></header>
          <RichMarkdownEditor editorRef={editorRef} value={draft.reflection} onChange={(reflection) => updateDraft({ reflection })} placeholder="Write something beautiful…" />
          <RichMarkdownToolbar editorRef={editorRef} label="Journal formatting" />
        </div>
        <div className="mood-tracker-pane" id="mood-panel" role="tabpanel" aria-label="Mood">
          <fieldset className="mood-picker"><legend><span>How was your day?</span><button className="mood-tracker-close" type="button" aria-label="Close mood tracker" onClick={close}><AppIcon name="close" size={16} /></button></legend><div className="mood-options">{moodChoices.map(({ value, label }) => <button key={value} type="button" className={`mood-option${draft.mood === value ? ' selected' : ''}`} aria-label={label} title={label} aria-pressed={draft.mood === value} disabled={loading} onClick={() => updateDraft({ mood: draft.mood === value ? undefined : value })}><MoodFaceIcon mood={value} selected={draft.mood === value} /><small>{label}</small></button>)}</div></fieldset>
          <TrackerScale label="What was your energy level?" icon="habit" value={draft.energy} disabled={loading} onChange={(energy) => updateDraft({ energy })} />
          <TrackerScale label="How overwhelmed or stressed were you?" icon="target" value={draft.stress} disabled={loading} onChange={(stress) => updateDraft({ stress })} />
        </div>
      </section>
    </>, document.body)}
  </>;
}

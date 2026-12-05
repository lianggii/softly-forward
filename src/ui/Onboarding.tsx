import { useState, type FormEvent } from 'react';
import { initializeFreshWorkspace } from '../data/repositories';
import { TimeSelect } from './TimeSelect';

type BlockDraft = { name: string; startTime: string; endTime: string };

type Props = {
  localDate: string;
  onComplete: () => void;
  onError: (error: unknown) => void;
  onNotice: (message: string) => void;
};

const areaSuggestions = ['Work', 'Health', 'Creative', 'Learning', 'Personal'];

function uniqueNames(values: string[]): string[] {
  return [...new Map(values.map((value) => value.trim()).filter(Boolean).map((value) => [value.toLocaleLowerCase(), value])).values()];
}

export function Onboarding({ localDate, onComplete, onError, onNotice }: Props) {
  const [step, setStep] = useState(0);
  const [areas, setAreas] = useState<string[]>([]);
  const [areaDraft, setAreaDraft] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [habits, setHabits] = useState<string[]>([]);
  const [habitDraft, setHabitDraft] = useState('');
  const [blocks, setBlocks] = useState<BlockDraft[]>([
    { name: 'Morning', startTime: '', endTime: '' },
    { name: 'Afternoon', startTime: '', endTime: '' },
    { name: 'Evening', startTime: '', endTime: '' },
  ]);
  const [saving, setSaving] = useState(false);
  const [setupError, setSetupError] = useState('');

  function addArea(value = areaDraft) {
    const name = value.trim();
    if (name && !areas.some((area) => area.toLocaleLowerCase() === name.toLocaleLowerCase())) setAreas((current) => [...current, name]);
    setAreaDraft('');
  }

  function addHabit(value = habitDraft) {
    const name = value.trim();
    if (name && !habits.some((habit) => habit.toLocaleLowerCase() === name.toLocaleLowerCase())) setHabits((current) => [...current, name]);
    setHabitDraft('');
  }

  function completeWithoutSetup() {
    onComplete();
    onNotice('Softly Forward is ready. You can set up your areas, routines, and habits whenever you want.');
  }

  async function finish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const configuredBlocks = blocks.filter((block) => block.startTime || block.endTime);
    if (configuredBlocks.some((block) => !block.startTime || !block.endTime)) {
      const error = new Error('Choose both a start and end time for each block, or leave all three blocks empty for now.');
      setSetupError(error.message);
      onError(error);
      return;
    }
    setSaving(true);
    setSetupError('');
    try {
      await initializeFreshWorkspace({
        lifeAreas: uniqueNames(areas),
        independentHabits: uniqueNames(habits),
        ...(taskTitle.trim() ? { todayTask: { title: taskTitle.trim(), localDate } } : {}),
        routineBlocks: configuredBlocks,
      });
      onComplete();
      onNotice('Your Softly Forward workspace is ready. Add recurring routines when you are ready to plan your first block.');
    } catch (cause) {
      setSetupError(cause instanceof Error ? cause.message : 'Softly Forward could not save this setup. Your data was not reported as saved.');
      onError(cause);
    } finally {
      setSaving(false);
    }
  }

  const title = ['Choose your Life Areas', 'Pick one important task', 'Choose habits to track', 'Set your day blocks'][step]!;

  return <div className="onboarding-backdrop">
    <section className="onboarding-modal" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
      <header className="onboarding-header">
        <img className="brand-mark" src="/softly-forward.svg" alt="" aria-hidden="true" />
        <button className="text-button" type="button" onClick={completeWithoutSetup}>Skip setup</button>
      </header>
      <p className="eyebrow">A gentle start · Step {step + 1} of 4</p>
      <div className="onboarding-progress" aria-hidden="true"><span style={{ width: `${((step + 1) / 4) * 100}%` }} /></div>
      <h2 id="onboarding-title">{title}</h2>
      <p className="onboarding-intro">
        {step === 0 && 'Name the parts of life you want Softly Forward to help you care for. You can rename them or add more later.'}
        {step === 1 && 'Drop in one concrete thing you want to move forward today. It will be saved in your Inbox and shown on Today.'}
        {step === 2 && 'Habits are independent from Life Areas and routines. Start with only what feels manageable.'}
        {step === 3 && 'Softly Forward adapts the remaining routines inside the active block. Set your own time windows here; you can change them later.'}
      </p>

      <form onSubmit={step === 3 ? finish : (event) => { event.preventDefault(); setStep((current) => Math.min(3, current + 1)); }}>
        {step === 0 && <div className="onboarding-step-content">
          <div className="onboarding-suggestions" aria-label="Suggested Life Areas">
            {areaSuggestions.map((name) => <button className={`choice${areas.some((area) => area.toLocaleLowerCase() === name.toLocaleLowerCase()) ? ' selected' : ''}`} type="button" aria-pressed={areas.some((area) => area.toLocaleLowerCase() === name.toLocaleLowerCase())} key={name} onClick={() => areas.some((area) => area.toLocaleLowerCase() === name.toLocaleLowerCase()) ? setAreas((current) => current.filter((area) => area.toLocaleLowerCase() !== name.toLocaleLowerCase())) : setAreas((current) => [...current, name])}>{name}</button>)}
          </div>
          <div className="onboarding-add-row"><label className="sr-only" htmlFor="onboarding-area">Add a Life Area</label><input id="onboarding-area" value={areaDraft} onChange={(event) => setAreaDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addArea(); } }} placeholder="Or name your own…" maxLength={100} /><button className="button" type="button" onClick={() => addArea()}>Add area</button></div>
          {areas.length > 0 && <ul className="onboarding-chips" aria-label="Selected Life Areas">{areas.map((name) => <li key={name}><span>{name}</span><button type="button" aria-label={`Remove ${name}`} onClick={() => setAreas((current) => current.filter((area) => area !== name))}>×</button></li>)}</ul>}
        </div>}

        {step === 1 && <div className="onboarding-step-content"><label className="onboarding-label" htmlFor="onboarding-task">Today's most important task <span>optional</span></label><input id="onboarding-task" value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} placeholder="One concrete thing to finish…" maxLength={240} /><p className="muted">It starts in your Inbox. You can place it in a Life Area or goal when you're ready.</p></div>}

        {step === 2 && <div className="onboarding-step-content"><div className="onboarding-add-row"><label className="sr-only" htmlFor="onboarding-habit">Add a habit</label><input id="onboarding-habit" value={habitDraft} onChange={(event) => setHabitDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addHabit(); } }} placeholder="A small behavior you want to track…" maxLength={160} /><button className="button" type="button" onClick={() => addHabit()}>Add habit</button></div>{habits.length > 0 && <ul className="onboarding-chips" aria-label="Habits to track">{habits.map((name) => <li key={name}><span>{name}</span><button type="button" aria-label={`Remove ${name}`} onClick={() => setHabits((current) => current.filter((habit) => habit !== name))}>×</button></li>)}</ul>}<p className="muted">You can choose count or time tracking for each habit later.</p></div>}

        {step === 3 && <div className="onboarding-step-content onboarding-blocks">{blocks.map((block, index) => <div className="onboarding-block-row" key={block.name}><strong>{block.name}</strong><label>Starts<TimeSelect label={`${block.name} block start`} value={block.startTime} onChange={(startTime) => setBlocks((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, startTime } : item))} /></label><label>Ends<TimeSelect label={`${block.name} block end`} value={block.endTime} onChange={(endTime) => setBlocks((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, endTime } : item))} /></label></div>)}<p className="muted">Leave every time empty to set up blocks later. Blocks cannot overlap.</p></div>}

        {setupError && <p className="onboarding-error" role="alert">{setupError}</p>}
        <footer className="onboarding-actions">
          {step > 0 ? <button className="button" type="button" disabled={saving} onClick={() => setStep((current) => Math.max(0, current - 1))}>Back</button> : <span />}
          {step < 3 ? <button className="button primary" type="submit">Continue <span aria-hidden="true">→</span></button> : <button className="button primary" type="submit" disabled={saving}>{saving ? 'Setting up…' : 'Create my Softly Forward'}</button>}
        </footer>
      </form>
    </section>
  </div>;
}

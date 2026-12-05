import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Habit, HabitLog } from '../data/domain';
import { habitLogsRepository, habitsRepository, scheduleRulesRepository } from '../data/repositories';
import { habitIconLabel, habitIconKey } from './habitIcons';
import { HabitIcon } from './HabitIcon';
import { playSoundCue } from './soundCues';

export const habitCollectionChangedEvent = 'softly-forward:habits-changed';
export const habitLogChangedEvent = 'softly-forward:habit-log-changed';

type Props = { onError: (error: unknown) => void; onNotice: (message: string) => void; onOpenHabits: () => void };

function todayLocalDate(): string {
  const date = new Date();
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function QuickHabitAccess({ onError, onNotice, onOpenHabits }: Props) {
  const [openHabitId, setOpenHabitId] = useState<string>();
  const [habits, setHabits] = useState<Habit[]>([]);
  const [logs, setLogs] = useState<HabitLog[]>([]);
  const [minutes, setMinutes] = useState<Record<string, string>>({});
  const pendingWrites = useRef(new Set<string>());
  const [busyHabitIds, setBusyHabitIds] = useState<Set<string>>(() => new Set());

  function setBusy(habitId: string, busy: boolean) {
    if (busy) pendingWrites.current.add(habitId);
    else pendingWrites.current.delete(habitId);
    setBusyHabitIds(new Set(pendingWrites.current));
  }

  async function refresh() {
    const [allHabits, rules, allLogs] = await Promise.all([
      habitsRepository.list(), scheduleRulesRepository.list(), habitLogsRepository.list(),
    ]);
    const routineIds = new Set(rules.flatMap((rule) => rule.habitId ? [rule.habitId] : []));
    const independentHabits = allHabits
      .filter((habit) => habit.kind !== 'routine' && !routineIds.has(habit.id))
      .sort((a, b) => a.name.localeCompare(b.name));
    setHabits(independentHabits);
    setLogs(allLogs);
    setOpenHabitId((current) => current && independentHabits.some(({ id }) => id === current) ? current : undefined);
  }

  useEffect(() => {
    const handleChange = () => { void refresh().catch(onError); };
    void refresh().catch(onError);
    window.addEventListener(habitCollectionChangedEvent, handleChange);
    return () => window.removeEventListener(habitCollectionChangedEvent, handleChange);
  }, []);

  const date = todayLocalDate();
  const todaysLogs = new Map(logs.filter((log) => log.localDate === date).map((log) => [log.habitId, log]));

  async function updateCount(habit: Habit) {
    if (pendingWrites.current.has(habit.id)) return;
    setBusy(habit.id, true);
    const current = todaysLogs.get(habit.id);
    try {
      await habitLogsRepository.upsert({
        habitId: habit.id,
        localDate: date,
        status: 'completed',
        count: (current?.count ?? 0) + 1,
        durationMinutes: current?.durationMinutes ?? 0,
      });
      playSoundCue('habit');
      window.dispatchEvent(new Event(habitLogChangedEvent));
      await refresh();
      setOpenHabitId(undefined);
      onNotice(`${habit.name}: count updated.`);
    } catch (error) { onError(error); }
    finally { setBusy(habit.id, false); }
  }

  async function addTime(event: FormEvent<HTMLFormElement>, habit: Habit) {
    event.preventDefault();
    const amount = Number(minutes[habit.id]);
    const current = todaysLogs.get(habit.id);
    if (!Number.isInteger(amount) || amount < 1 || (current?.durationMinutes ?? 0) + amount > 1440) {
      onError(new Error('Enter minutes that keep today’s total at or below 1,440.'));
      return;
    }
    if (pendingWrites.current.has(habit.id)) return;
    setBusy(habit.id, true);
    try {
      await habitLogsRepository.upsert({
        habitId: habit.id,
        localDate: date,
        status: 'completed',
        count: current?.count ?? 0,
        durationMinutes: (current?.durationMinutes ?? 0) + amount,
      });
      playSoundCue('habit');
      window.dispatchEvent(new Event(habitLogChangedEvent));
      setMinutes((currentMinutes) => ({ ...currentMinutes, [habit.id]: '' }));
      await refresh();
      setOpenHabitId(undefined);
      onNotice(`${habit.name}: ${amount} minutes saved.`);
    } catch (error) { onError(error); }
    finally { setBusy(habit.id, false); }
  }

  if (habits.length === 0) return null;

  return <div className="quick-habits" aria-label="Quick habit logging">
    {habits.map((habit) => {
      const log = todaysLogs.get(habit.id);
      const mode = habit.trackingMode ?? 'both';
      const isOpen = openHabitId === habit.id;
      const isBusy = busyHabitIds.has(habit.id);
      const icon = habitIconKey(habit.icon);
      return <div className="quick-habit-entry" key={habit.id}>
        <button
          className={`quick-habit-icon-button${isOpen ? ' active' : ''}`}
          type="button"
          title={`${habit.name} · ${habitIconLabel(habit.icon)}`}
          aria-label={`Quick log ${habit.name}`}
          aria-expanded={isOpen}
          aria-controls={`quick-habit-panel-${habit.id}`}
          aria-busy={isBusy}
          disabled={isBusy}
          onClick={() => mode === 'count' ? void updateCount(habit) : setOpenHabitId((current) => current === habit.id ? undefined : habit.id)}
        ><HabitIcon icon={icon} size={18} /></button>
        {isOpen && <section className="quick-habits-panel quick-habit-panel" id={`quick-habit-panel-${habit.id}`} aria-label={`Quick log ${habit.name}`}>
          <header>
            <div className="quick-habit-panel-title"><span aria-hidden="true"><HabitIcon icon={icon} size={20} /></span><div><p className="eyebrow">Quick log</p><h2>{habit.name}</h2></div></div>
            <button className="text-button" type="button" onClick={() => setOpenHabitId(undefined)} aria-label={`Close ${habit.name} quick log`}>Close</button>
          </header>
          <p className="quick-habit-today">Today · {log?.count ?? 0} count · {log?.durationMinutes ?? 0} min</p>
          <div className="quick-habit-actions">
            {mode !== 'time' && <button disabled={isBusy} className="button small" type="button" onClick={() => void updateCount(habit)}>{isBusy ? 'Saving…' : '+1 count'}</button>}
            {mode !== 'count' && <form onSubmit={(event) => void addTime(event, habit)}>
              <label className="sr-only" htmlFor={`quick-minutes-${habit.id}`}>Minutes for {habit.name}</label>
              <input disabled={isBusy} id={`quick-minutes-${habit.id}`} type="number" min="1" max="1440" step="1" required placeholder="min" value={minutes[habit.id] ?? ''} onChange={(event) => setMinutes((current) => ({ ...current, [habit.id]: event.target.value }))} />
              <button disabled={isBusy} className="button small" type="submit">{isBusy ? 'Saving…' : 'Add time'}</button>
            </form>}
          </div>
          <button className="text-button quick-habits-link" type="button" onClick={() => { setOpenHabitId(undefined); onOpenHabits(); }}>Open habit history →</button>
        </section>}
      </div>;
    })}
  </div>;
}

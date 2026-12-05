import { useEffect, useState, type FormEvent } from 'react';
import type { LifeArea } from '../data/domain';
import {
  dayReviewsRepository,
  habitLogsRepository,
  habitsRepository,
  lifeAreasRepository,
  scheduleRulesRepository,
  taskOccurrencesRepository,
  tasksRepository,
  projectsRepository,
} from '../data/repositories';

type Props = { onError: (error: unknown) => void; onNotice: (message: string) => void; searchQuery?: string; onOpenArea?: (areaId: string) => void };

function localTimeOf(timestamp: string): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function LifeAreasPanel({ onError, onNotice, searchQuery = '', onOpenArea }: Props) {
  const [areas, setAreas] = useState<LifeArea[]>([]);
  const [projects, setProjects] = useState<Awaited<ReturnType<typeof projectsRepository.list>>>([]);
  const [tasks, setTasks] = useState<Awaited<ReturnType<typeof tasksRepository.list>>>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editingAreaId, setEditingAreaId] = useState<string>();
  const [areaNameDraft, setAreaNameDraft] = useState('');
  const [areaDescriptionDraft, setAreaDescriptionDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();

  async function refresh() {
    const [nextAreas, nextProjects, nextTasks] = await Promise.all([
      lifeAreasRepository.list(), projectsRepository.list(), tasksRepository.list(),
    ]);
    setAreas([...nextAreas].sort((left, right) => left.name.localeCompare(right.name)));
    setProjects(nextProjects);
    setTasks(nextTasks);
    setLoading(false);
  }

  useEffect(() => { void refresh().catch((error: unknown) => { setLoading(false); onError(error); }); }, []);

  async function addArea(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await lifeAreasRepository.create({ name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}) });
      window.dispatchEvent(new Event('softly-forward:life-areas-changed'));
      setName('');
      setDescription('');
      await refresh();
      onNotice('Life Area saved.');
    } catch (error) { onError(error); }
  }

  async function removeArea(area: LifeArea) {
    try {
      await lifeAreasRepository.delete(area.id);
      window.dispatchEvent(new Event('softly-forward:life-areas-changed'));
      await refresh();
      onNotice('Life Area deleted.');
    } catch (error) { onError(error); }
  }

  async function saveArea(area: LifeArea) {
    const nextName = areaNameDraft.trim();
    if (!nextName) { onError(new Error('Life Area name cannot be empty.')); return; }
    try {
      await lifeAreasRepository.update(area.id, { name: nextName, description: areaDescriptionDraft.trim() || undefined });
      window.dispatchEvent(new Event('softly-forward:life-areas-changed'));
      setEditingAreaId(undefined);
      await refresh();
      onNotice('Life Area updated.');
    } catch (error) { onError(error); }
  }

  return <section className="content-section" aria-labelledby="areas-heading">
    <div className="section-heading"><div><p className="eyebrow">Your work, by area</p><h2 id="areas-heading">Life Areas</h2></div></div>
    <p className="section-intro">Each area has its own goals and tasks. Open an area to work inside it; routines are planned separately.</p>
    <form className="create-row area-create-row" onSubmit={(event) => void addArea(event)}>
      <label className="sr-only" htmlFor="new-area-name">Life Area name</label>
      <input id="new-area-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} placeholder="Name an area…" required />
      <label className="sr-only" htmlFor="new-area-description">Description (optional)</label>
      <input id="new-area-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} placeholder="Description (optional)" />
      <button className="button primary" type="submit">Add area</button>
    </form>
    {loading ? <p className="empty-state">Loading Life Areas…</p> : areas.length === 0 ? <div className="empty-state"><span className="empty-icon" aria-hidden="true">◇</span><h3>No Life Areas yet</h3><p>Start with one or two areas you care about. Existing records can stay unassigned until you organize them.</p></div> : <div className="area-grid">
      {[...areas].sort((left, right) => left.name.localeCompare(right.name)).filter((area) => !normalizedSearch || `${area.name} ${area.description ?? ''}`.toLocaleLowerCase().includes(normalizedSearch)).map((area) => {
        const areaProjects = projects.filter((project) => project.lifeAreaId === area.id).sort((left, right) => left.name.localeCompare(right.name));
        const projectIds = new Set(areaProjects.map((project) => project.id));
        const areaTasks = tasks.filter((task) => task.lifeAreaId === area.id || (task.projectId && projectIds.has(task.projectId)));
        return <article className="area-card" key={area.id}>
          <header><div className="area-card-main"><p className="eyebrow">Life Area</p>{editingAreaId === area.id
            ? <form className="area-inline-edit" onSubmit={(event) => { event.preventDefault(); void saveArea(area); }}><label className="sr-only" htmlFor={`edit-area-name-${area.id}`}>Life Area name</label><input id={`edit-area-name-${area.id}`} value={areaNameDraft} onChange={(event) => setAreaNameDraft(event.target.value)} maxLength={100} required autoFocus /><label className="sr-only" htmlFor={`edit-area-description-${area.id}`}>Description (optional)</label><textarea id={`edit-area-description-${area.id}`} value={areaDescriptionDraft} onChange={(event) => setAreaDescriptionDraft(event.target.value)} maxLength={1000} rows={2} placeholder="Description (optional)" /><div><button className="button small primary" type="submit">Save</button><button className="button small" type="button" onClick={() => setEditingAreaId(undefined)}>Cancel</button></div></form>
            : <><h3>{area.name}</h3>{area.description && <p className="muted">{area.description}</p>}</>}</div><div className="entity-actions">{onOpenArea && <button className="text-button" type="button" onClick={() => onOpenArea(area.id)}>Open area</button>}{editingAreaId !== area.id && <button className="text-button" type="button" onClick={() => { setEditingAreaId(area.id); setAreaNameDraft(area.name); setAreaDescriptionDraft(area.description ?? ''); }}>Edit</button>}<button className="text-button danger-text" type="button" onClick={() => void removeArea(area)}>Delete</button></div></header>
          <button className="area-open-row" type="button" onClick={() => onOpenArea?.(area.id)}><span>{areaProjects.length} goals</span><span>{areaTasks.length} tasks</span><span className="area-open-arrow" aria-hidden="true">→</span></button>
      </article>;
      })}
    </div>}
    <p className="inline-note">Independent habits stay in Habits. Scheduled routines stay in Plan Your Days.</p>
  </section>;
}

export function ArchivePanel({ onError }: Props) {
  const [reviews, setReviews] = useState<Awaited<ReturnType<typeof dayReviewsRepository.list>>>([]);
  const [logs, setLogs] = useState<Awaited<ReturnType<typeof habitLogsRepository.list>>>([]);
  const [habits, setHabits] = useState<Awaited<ReturnType<typeof habitsRepository.list>>>([]);
  const [rules, setRules] = useState<Awaited<ReturnType<typeof scheduleRulesRepository.list>>>([]);
  const [tasks, setTasks] = useState<Awaited<ReturnType<typeof tasksRepository.list>>>([]);
  const [occurrences, setOccurrences] = useState<Awaited<ReturnType<typeof taskOccurrencesRepository.list>>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void Promise.all([
      dayReviewsRepository.list(), habitLogsRepository.list(), habitsRepository.list(),
      scheduleRulesRepository.list(), tasksRepository.list(), taskOccurrencesRepository.list(),
    ]).then(([nextReviews, nextLogs, nextHabits, nextRules, nextTasks, nextOccurrences]) => {
      setReviews(nextReviews); setLogs(nextLogs); setHabits(nextHabits); setRules(nextRules);
      setTasks(nextTasks); setOccurrences(nextOccurrences); setLoading(false);
    }).catch((error: unknown) => { setLoading(false); onError(error); });
  }, []);

  const routineIds = new Set([
    ...habits.filter((habit) => habit.kind === 'routine').map((habit) => habit.id),
    ...rules.flatMap((rule) => rule.habitId ? [rule.habitId] : []),
  ]);
  const names = new Map(habits.map((habit) => [habit.id, habit.name]));
  const taskNames = new Map(tasks.map((task) => [task.id, task.title]));
  const dates = [...new Set([
    ...reviews.map((review) => review.localDate),
    ...logs.map((log) => log.localDate),
    ...occurrences.map((occurrence) => occurrence.localDate),
  ])].sort((a, b) => b.localeCompare(a));

  return <section className="content-section" aria-labelledby="archive-heading">
    <div className="section-heading"><div><p className="eyebrow">Nothing gets lost</p><h2 id="archive-heading">Archive</h2></div><span className="date-chip">Daily history</span></div>
    <p className="section-intro">Past routine logs, completed or skipped task occurrences, and saved reflections stay here as a read-only history.</p>
    {loading ? <p className="empty-state">Loading your history…</p> : dates.length === 0 ? <div className="empty-state"><span className="empty-icon" aria-hidden="true">◷</span><h3>Your archive will grow over time</h3><p>Saved day reviews and tracked work will appear here automatically.</p></div> : <div className="archive-list">
      {dates.map((date) => {
        const review = reviews.find((item) => item.localDate === date);
        const dayLogs = logs.filter((log) => log.localDate === date);
        const dayTasks = occurrences.filter((item) => item.localDate === date);
        return <article className="archive-day" key={date}>
          <header><div><p className="eyebrow">Day</p><h3>{new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${date}T12:00:00`))}</h3></div>{review?.mood && <span className="mood-chip">Mood: {review.mood}</span>}</header>
          {review?.reflection && <p className="archive-reflection">{review.reflection}</p>}
          {review?.missedActivities.length ? <div className="archive-subsection"><h4>Activities that didn’t happen</h4>{review.missedActivities.map((item, index) => <p key={`${item.taskId ?? item.habitId ?? item.activity}-${index}`}><strong>{item.activity}</strong> · {item.reason}</p>)}</div> : null}
          {review?.lateActivities?.length ? <div className="archive-subsection"><h4>Completed late</h4>{review.lateActivities.map((item, index) => <p key={`${item.taskId ?? item.habitId ?? item.activity}-${index}`}><strong>{item.activity}</strong> · {item.reason}</p>)}</div> : null}
          {dayLogs.filter((log) => routineIds.has(log.habitId)).length > 0 && <div className="archive-subsection"><h4>Routine tracker</h4>{dayLogs.filter((log) => routineIds.has(log.habitId)).map((log) => <p key={log.id}><strong>{names.get(log.habitId) ?? 'Routine'}</strong> · {log.status}{log.completedAt ? ` · checked ${localTimeOf(log.completedAt)}` : ''}{log.reason ? ` — ${log.reason}` : ''}</p>)}</div>}
          {dayLogs.filter((log) => !routineIds.has(log.habitId)).length > 0 && <div className="archive-subsection"><h4>Habit tracker</h4>{dayLogs.filter((log) => !routineIds.has(log.habitId)).map((log) => <p key={log.id}><strong>{names.get(log.habitId) ?? 'Habit'}</strong>{typeof log.count === 'number' ? ` · ${log.count} count` : ''}{typeof log.durationMinutes === 'number' ? ` · ${log.durationMinutes} min` : ''}</p>)}</div>}
          {dayTasks.length > 0 && <div className="archive-subsection"><h4>Task history</h4>{dayTasks.map((item) => <p key={item.id}><strong>{taskNames.get(item.taskId) ?? 'Task'}</strong> · {item.status}{item.completedAt ? ` · checked ${localTimeOf(item.completedAt)}` : ''}{item.reason ? ` — ${item.reason}` : ''}</p>)}</div>}
          {!review && !dayLogs.length && !dayTasks.length && <p className="muted">No saved activity details for this date.</p>}
        </article>;
      })}
    </div>}
  </section>;
}

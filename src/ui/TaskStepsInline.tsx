import { useEffect, useState, type FormEvent } from 'react';
import type { Task } from '../data/domain';
import { tasksRepository } from '../data/repositories';
import { playSoundCue } from './soundCues';
import { AppIcon } from './AppIcon';

export function TaskStepsInline({ task, onError }: { task: Task; onError: (error: unknown) => void }) {
  const [items, setItems] = useState(task.subtasks ?? []);
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setItems(task.subtasks ?? []); }, [task.id, task.updatedAt, task.subtasks]);

  async function save(next: NonNullable<Task['subtasks']>, cue = false) {
    setItems(next);
    setBusy(true);
    try {
      await tasksRepository.update(task.id, { subtasks: next });
      window.dispatchEvent(new Event('softly-forward:project-data-changed'));
      if (cue) playSoundCue('task');
    } catch (error) {
      setItems(task.subtasks ?? []);
      onError(error);
    } finally { setBusy(false); }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = draft.trim();
    if (!title || busy) return;
    setDraft('');
    void save([...items, { id: globalThis.crypto.randomUUID(), title, completed: false }]);
  }

  const completed = items.filter((item) => item.completed).length;
  return <div className="plan-task-steps">
    <button type="button" className="plan-task-steps-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <AppIcon name={open ? 'chevron-down' : 'chevron-right'} size={13} />
      <span>{items.length ? `Next steps · ${completed}/${items.length}` : 'Add a small step'}</span>
    </button>
    {open && <div className="plan-task-steps-content">
      {items.length > 0 && <ul aria-label={`Subtasks for ${task.title}`}>{items.map((item) => <li key={item.id} className={item.completed ? 'is-complete' : ''}>
        <label><input type="checkbox" checked={item.completed} disabled={busy} onChange={(event) => {
          const next = items.map((current) => current.id === item.id ? { ...current, completed: event.target.checked } : current);
          void save(next, event.target.checked);
        }} /><span>{item.title}</span></label>
      </li>)}</ul>}
      <form onSubmit={add}>
        <label className="sr-only" htmlFor={`plan-step-${task.id}`}>Add a small step to {task.title}</label>
        <input id={`plan-step-${task.id}`} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={240} placeholder="One small next step…" disabled={busy} />
        <button type="submit" aria-label="Add step" title="Add step" disabled={busy || !draft.trim()}><AppIcon name="plus" size={14} /><span>Add step</span></button>
      </form>
    </div>}
  </div>;
}

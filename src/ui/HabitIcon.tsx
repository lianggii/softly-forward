import { useRef, type ReactNode } from 'react';
import { habitIconKey, habitIcons, habitIconLabel } from './habitIcons';

const drawings: Record<string, ReactNode> = {
  spark: <><path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z" /><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" /></>,
  water: <path d="M12 3s6 6.4 6 11a6 6 0 0 1-12 0c0-4.6 6-11 6-11Z" />,
  book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5v-16Z" /><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20M8 7h8M8 10h7" /></>,
  learn: <><path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z" /><path d="M7 10v5c2.5 2.4 7.5 2.4 10 0v-5M21 8v6" /></>,
  spirit: <><path d="M7 20c-2-2-2-4 0-6l3-3 2 2-3 4" /><path d="M17 20c2-2 2-4 0-6l-3-3-2 2 3 4" /><path d="M9 7c1-2 5-2 6 0l-3 3-3-3ZM5 4l1 2M19 4l-1 2M12 2v2" /></>,
  run: <><circle cx="15.5" cy="5" r="2" /><path d="m13 9-3 4 4 2 2 5M10 13l-4 1-2 4M13 9l4 2 3 3" /></>,
  strength: <><path d="M4 9v6M7 7v10M17 7v10M20 9v6M7 12h10" /></>,
  art: <><path d="M12 3a9 9 0 1 0 0 18h1.2a2 2 0 0 0 1.5-3.3 1.8 1.8 0 0 1 1.4-3h.9A4.9 4.9 0 0 0 22 9.8C22 6 17.5 3 12 3Z" /><circle cx="7.5" cy="10" r=".8" /><circle cx="11" cy="7" r=".8" /><circle cx="16" cy="8" r=".8" /></>,
  music: <><path d="M14 5v12.5a3 3 0 1 1-2-2.8V7l8-2v10.5a3 3 0 1 1-2-2.8V3" /></>,
  speak: <><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
  meditate: <><circle cx="12" cy="5" r="2" /><path d="M12 8v5M8 21l4-6 4 6M5 12l7 2 7-2M5 12l-2 3M19 12l2 3" /></>,
  rest: <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5 8.5 8.5 0 1 0 20.5 14.5Z" />,
  scroll: <><rect x="6" y="3" width="12" height="18" rx="2" /><path d="M9 7h6M9 11h6M9 15h4" /></>,
  write: <><path d="m4 16-.8 4.8L8 20l11.4-11.4a2 2 0 0 0-2.8-2.8L4 16Z" /><path d="m14.8 6.4 2.8 2.8M4 21h16" /></>,
  grow: <><path d="M12 21v-9" /><path d="M12 15C6 15 4 11 4 6c5 0 9 2 9 7M12 11c0-5 3-8 8-8 0 5-2 9-8 9" /></>,
  heart: <path d="M20.8 8.7c0 5.4-8.8 11.1-8.8 11.1S3.2 14.1 3.2 8.7a4.6 4.6 0 0 1 8.8-1.8 4.6 4.6 0 0 1 8.8 1.8Z" />,
};

export function HabitIcon({ icon, size = 18 }: { icon?: string; size?: number }) {
  const key = habitIconKey(icon);
  return <svg className="habit-icon-svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{drawings[key] ?? drawings.spark}</svg>;
}

export function HabitIconPicker({ value, onChange, label }: { value?: string; onChange: (icon: string) => void; label: string }) {
  const details = useRef<HTMLDetailsElement>(null);
  const current = habitIconKey(value);
  return <details className="habit-icon-picker" ref={details}>
    <summary title={`Icon: ${habitIconLabel(current)}`} aria-label={`${label}. Current icon: ${habitIconLabel(current)}`}><HabitIcon icon={current} /><span className="sr-only">Choose icon</span></summary>
    <div className="habit-icon-picker-options" role="group" aria-label={label}>
      {habitIcons.map((option) => <button key={option.icon} type="button" title={option.label} aria-label={option.label} aria-pressed={current === option.icon} className={current === option.icon ? 'selected' : ''} onClick={() => { onChange(option.icon); if (details.current) details.current.open = false; }}><HabitIcon icon={option.icon} /></button>)}
    </div>
  </details>;
}

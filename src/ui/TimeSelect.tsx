import type { ChangeEvent } from 'react';

type Props = {
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
  label: string;
};

const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));
const minutes = Array.from({ length: 60 }, (_, minute) => String(minute).padStart(2, '0'));

/** Native select controls are predictable in the Linux desktop build and never require typing a time. */
export function TimeSelect({ value, onChange, required = false, disabled = false, label }: Props) {
  const [hour = '', minute = ''] = value.split(':');

  function changeHour(event: ChangeEvent<HTMLSelectElement>) {
    const nextHour = event.target.value;
    onChange(nextHour ? `${nextHour}:${minute || '00'}` : '');
  }

  function changeMinute(event: ChangeEvent<HTMLSelectElement>) {
    const nextMinute = event.target.value;
    if (!nextMinute) return;
    onChange(`${hour || '00'}:${nextMinute}`);
  }

  return <div className="time-select-control" role="group" aria-label={label}>
    <select aria-label={`${label} hour`} value={hour} onChange={changeHour} required={required} disabled={disabled}>
      {!required && <option value="">—</option>}
      {hours.map((item) => <option key={item} value={item}>{item}</option>)}
    </select>
    <span aria-hidden="true">:</span>
    <select aria-label={`${label} minute`} value={minute} onChange={changeMinute} required={required && Boolean(hour)} disabled={disabled || !hour}>
      {!hour && <option value="">--</option>}
      {minutes.map((item) => <option key={item} value={item}>{item}</option>)}
    </select>
  </div>;
}

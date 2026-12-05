import { useRef, type PointerEvent, type KeyboardEvent } from 'react';

type Props = {
  value: number;
  min: number;
  max: number;
  side?: 'left' | 'right';
  label: string;
  cssVariable: string;
  variableTarget: string;
  onChange: (value: number) => void;
};

export function SidebarResizeHandle({ value, min, max, side = 'left', label, cssVariable, variableTarget, onChange }: Props) {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; width: number } | null>(null);
  const clamp = (next: number) => Math.min(max, Math.max(min, next));

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: value, width: value };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const direction = side === 'left' ? 1 : -1;
    const nextWidth = clamp(current.startWidth + (event.clientX - current.startX) * direction);
    current.width = nextWidth;
    currentTargetStyle(event.currentTarget, variableTarget)?.setProperty(cssVariable, `${nextWidth}px`);
    event.currentTarget.setAttribute('aria-valuenow', String(Math.round(nextWidth)));
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (current?.pointerId === event.pointerId) {
      drag.current = null;
      onChange(current.width);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const direction = side === 'left' ? 1 : -1;
    if (event.key === 'ArrowRight') { event.preventDefault(); onChange(clamp(value + 12 * direction)); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); onChange(clamp(value - 12 * direction)); }
    else if (event.key === 'Home') { event.preventDefault(); onChange(min); }
    else if (event.key === 'End') { event.preventDefault(); onChange(max); }
  }

  return <div
    className={`sidebar-resize-handle${side === 'right' ? ' is-right-sidebar' : ''}`}
    role="separator"
    aria-orientation="vertical"
    aria-label={`Resize ${label}`}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={Math.round(value)}
    aria-valuetext={`${Math.round(value)} pixels`}
    tabIndex={0}
    onPointerDown={onPointerDown}
    onPointerMove={onPointerMove}
    onPointerUp={endDrag}
    onPointerCancel={endDrag}
    onKeyDown={onKeyDown}
  />;
}

function currentTargetStyle(handle: HTMLDivElement, selector: string): CSSStyleDeclaration | null {
  return handle.closest<HTMLElement>(selector)?.style ?? null;
}

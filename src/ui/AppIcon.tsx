import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'search' | 'settings' | 'calendar' | 'planner' | 'more' | 'plus'
  | 'chevron-left' | 'chevron-right' | 'chevron-down' | 'check'
  | 'close' | 'arrow-right' | 'tag' | 'expand' | 'share' | 'edit'
  | 'today' | 'inbox' | 'archive' | 'clock' | 'home' | 'target'
  | 'notes' | 'book' | 'eye' | 'list' | 'pin' | 'habit' | 'journal'
  | 'link' | 'image' | 'table' | 'quote' | 'code' | 'divider';

const drawings: Record<IconName, ReactNode> = {
  search: <><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.5 15.5 4.3 4.3" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1a1.8 1.8 0 1 1-2.6 2.6l-.1-.1a1.8 1.8 0 0 0-3 .9v.2a1.8 1.8 0 1 1-3.6 0v-.2a1.8 1.8 0 0 0-3-.9l-.1.1a1.8 1.8 0 1 1-2.6-2.6l.1-.1a1.8 1.8 0 0 0-.9-3h-.2a1.8 1.8 0 1 1 0-3.6h.2a1.8 1.8 0 0 0 .9-3l-.1-.1a1.8 1.8 0 1 1 2.6-2.6l.1.1a1.8 1.8 0 0 0 3-.9v-.2a1.8 1.8 0 1 1 3.6 0v.2a1.8 1.8 0 0 0 3 .9l.1-.1a1.8 1.8 0 1 1 2.6 2.6l-.1.1a1.8 1.8 0 0 0 .9 3h.2a1.8 1.8 0 1 1 0 3.6h-.2a1.8 1.8 0 0 0-.9 3Z" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="16" rx="2" /><path d="M7.5 3v4M16.5 3v4M3.5 9.5h17" /></>,
  planner: <><rect x="3.5" y="5" width="17" height="16" rx="2" /><path d="M7.5 3v4M16.5 3v4M3.5 9.5h17M12 12.5v5M9.5 15h5" /></>,
  more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  'chevron-left': <path d="m15 18-6-6 6-6" />,
  'chevron-right': <path d="m9 18 6-6-6-6" />,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  check: <path d="m5 12 4.5 4.5L19 7" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  'arrow-right': <path d="M4 12h15m-6-6 6 6-6 6" />,
  tag: <><path d="M20 13 13 20 4 11V4h7z" /><circle cx="8" cy="8" r="1" /></>,
  expand: <><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" /><path d="m3 8 6-5m12 5-6-5M3 16l6 5m12-5-6 5" /></>,
  share: <><path d="M14 4h6v6M20 4 11 13" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></>,
  edit: <><path d="m14 5 5 5M4 20l4.5-1 11-11a2.1 2.1 0 0 0-3-3l-11 11z" /></>,
  today: <><circle cx="12" cy="12" r="9" /><path d="M8 12h8m-3.5-3.5L16 12l-3.5 3.5" /></>,
  inbox: <><path d="M4 4.5h16v12h-4l-2 3h-4l-2-3H4z" /><path d="M4 12h4l1.5 2h5L16 12h4" /></>,
  archive: <><circle cx="12" cy="12" r="9" /><path d="m8.5 12 2.3 2.3 4.8-5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></>,
  home: <><path d="m3 10 9-7 9 7" /><path d="M5.5 9v11h13V9M9.5 20v-6h5v6" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  notes: <><path d="M6 3.5h9l4 4V20.5H6z" /><path d="M15 3.5v5h4M9 12h7M9 16h7" /></>,
  book: <><path d="M5 4.5h14v16H5a2 2 0 0 1-2-2v-12a2 2 0 0 1 2-2Z" /><path d="M7 4.5v16M10 8h6M10 12h6" /></>,
  eye: <><path d="M2.5 12s3.3-6 9.5-6 9.5 6 9.5 6-3.3 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.7" /></>,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6h.01M4 12h.01M4 18h.01" /></>,
  pin: <><path d="m16 3 5 5-3 1-4 4v4l-2 2-2-6-6-2 2-2h4l4-4z" /><path d="m9 15-5 5" /></>,
  habit: <><path d="M3 12h4l2.5-6 4.5 12 2.5-6H21" /></>,
  journal: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 1 4 17.5z" /><path d="M4 17.5A2.5 2.5 0 0 1 6.5 15H20M8 7h8m-8 4h7" /></>,
  link: <><path d="M10 13.5 14 9.5" /><path d="M7.5 15.5 5 18a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0M16.5 8.5 19 6a3.5 3.5 0 0 1 5 5l-4 4a3.5 3.5 0 0 1-5 0" transform="translate(0 -1)" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9" r="1.5" /><path d="m21 15-5-5L5 20" /></>,
  table: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 4v16M15 4v16" /></>,
  quote: <><path d="M10 11H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5v7Zm11 0h-5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5v7ZM3 11v1a6 6 0 0 0 6 6M14 11v1a6 6 0 0 0 6 6" /></>,
  code: <><path d="m8 8-4 4 4 4m8-8 4 4-4 4m-2-11-4 14" /></>,
  divider: <path d="M4 12h16M8 6v12m8-12v12" />,
};

export function AppIcon({ name, size = 18, ...props }: SVGProps<SVGSVGElement> & { name: IconName; size?: number }) {
  return <svg
    aria-hidden="true"
    className={`softly-forward-icon${props.className ? ` ${props.className}` : ''}`}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    focusable="false"
    {...props}
  >{drawings[name]}</svg>;
}

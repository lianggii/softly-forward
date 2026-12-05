export const habitIcons = [
  { icon: 'spark', label: 'General' },
  { icon: 'water', label: 'Water' },
  { icon: 'book', label: 'Reading' },
  { icon: 'learn', label: 'Learning' },
  { icon: 'spirit', label: 'Spiritual practice' },
  { icon: 'run', label: 'Movement' },
  { icon: 'strength', label: 'Strength' },
  { icon: 'art', label: 'Art' },
  { icon: 'music', label: 'Music' },
  { icon: 'speak', label: 'Speaking' },
  { icon: 'meditate', label: 'Meditation' },
  { icon: 'rest', label: 'Rest' },
  { icon: 'scroll', label: 'Less scrolling' },
  { icon: 'write', label: 'Writing' },
  { icon: 'grow', label: 'Growth' },
  { icon: 'heart', label: 'Wellbeing' },
] as const;

const legacyIcons: Record<string, string> = {
  '✳️': 'spark', '✳': 'spark', '💧': 'water', '📖': 'book', '🧠': 'learn', '🤲': 'spirit',
  '🏃': 'run', '🏋️': 'strength', '🎨': 'art', '🎵': 'music', '🎙️': 'speak', '🧘': 'meditate',
  '🌙': 'rest', '📵': 'scroll', '📝': 'write', '🌱': 'grow', '❤️': 'heart',
};

export function habitIconKey(icon: string | undefined): string {
  if (!icon) return 'spark';
  const normalized = legacyIcons[icon] ?? icon;
  return habitIcons.some((option) => option.icon === normalized) ? normalized : 'spark';
}

export function habitIconLabel(icon: string | undefined): string {
  const key = habitIconKey(icon);
  return habitIcons.find((option) => option.icon === key)?.label ?? 'General';
}

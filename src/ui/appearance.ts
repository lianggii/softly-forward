export const paletteOptions = [
  { id: 'sage', name: 'Sage', light: '#47705d', dark: '#83bd98' },
  { id: 'ocean', name: 'Ocean', light: '#286b84', dark: '#74c7df' },
  { id: 'lavender', name: 'Lavender', light: '#7659a6', dark: '#c4a7f2' },
  { id: 'rose', name: 'Rose', light: '#a34f70', dark: '#f09ab6' },
  { id: 'amber', name: 'Amber', light: '#94621d', dark: '#e9b85d' },
] as const;

export type PaletteId = typeof paletteOptions[number]['id'];
export type CustomTheme = 'light' | 'dark' | 'dracula';

export type AppearanceSettings = {
  mode: 'system' | 'custom';
  customTheme: CustomTheme;
  lightPalette: PaletteId;
  darkPalette: PaletteId;
};

export const appearanceStorageKey = 'softly-forward-appearance';

export const defaultAppearance: AppearanceSettings = {
  mode: 'system',
  customTheme: 'light',
  lightPalette: 'sage',
  darkPalette: 'sage',
};

const paletteIds = new Set<string>(paletteOptions.map(({ id }) => id));

export function readAppearanceSettings(): AppearanceSettings {
  try {
    const saved = window.localStorage.getItem(appearanceStorageKey);
    if (saved) {
      const value: unknown = JSON.parse(saved);
      if (value && typeof value === 'object') {
        const item = value as Record<string, unknown>;
        if ((item.mode === 'system' || item.mode === 'custom')
          && (item.customTheme === 'light' || item.customTheme === 'dark' || item.customTheme === 'dracula')
          && typeof item.lightPalette === 'string' && paletteIds.has(item.lightPalette)
          && typeof item.darkPalette === 'string' && paletteIds.has(item.darkPalette)) {
          return item as AppearanceSettings;
        }
      }
    }

    // Preserve the simple light/dark preference saved by earlier Softly Forward builds.
    const legacyTheme = window.localStorage.getItem('softly-forward-theme');
    if (legacyTheme === 'dark') return { ...defaultAppearance, mode: 'custom', customTheme: 'dark' };
  } catch {
    // A malformed preference should never prevent Softly Forward from opening.
  }
  return defaultAppearance;
}

export function resolveTheme(settings: AppearanceSettings, systemDark: boolean): CustomTheme {
  return settings.mode === 'custom' ? settings.customTheme : systemDark ? 'dark' : 'light';
}

export function resolvePalette(settings: AppearanceSettings, theme: CustomTheme): PaletteId {
  return theme === 'dark' ? settings.darkPalette : settings.lightPalette;
}

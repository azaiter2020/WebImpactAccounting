/** How the settings screen shows its icons, as in the Windows Control Panel: the choices of its "View by" list, in order. */
export const SETTINGS_VIEWS = ['category', 'extra-large', 'large', 'small', 'details'] as const;
export type SettingsView = (typeof SETTINGS_VIEWS)[number];

/** Where the browser keeps the chosen view. */
export const SETTINGS_VIEW_KEY = 'impact.settingsView';

/** The view kept in the browser: anything else means by category. */
export const settingsViewOr = (value: string | null | undefined): SettingsView =>
  SETTINGS_VIEWS.find((view) => view === value) ?? 'category';

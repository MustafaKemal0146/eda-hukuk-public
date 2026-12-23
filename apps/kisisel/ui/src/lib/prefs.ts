// Arayüz tercihi (tema): kişisel uygulamada çerez yerine yerel depolama. Durumun tek kaynağı kök
// öğenin `data-theme` özniteliğidir; HTML `system` ile başlar, böylece ilk boyamada yanıp sönme olmaz.
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

const KEY = 'eda.kisisel.tema';

export function parseTheme(raw: string | null): Theme {
  return (THEMES as readonly string[]).includes(raw ?? '') ? (raw as Theme) : 'system';
}

export function readTheme(): Theme {
  try {
    return parseTheme(window.localStorage.getItem(KEY));
  } catch {
    return 'system';
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // özel gezinme: tercih yalnız bu oturumda geçerli
  }
}

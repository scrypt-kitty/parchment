/** Preferences live in the webview's localStorage — no config file, no network,
 *  nothing to sync. */

export type Theme = "system" | "light" | "dark";

const ZOOM_KEY = "parchment.zoom";
const THEME_KEY = "parchment.theme";
const TOC_KEY = "parchment.toc";

const ZOOM_STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2, 2.4];
const DEFAULT_STEP = ZOOM_STEPS.indexOf(1);

let zoomStep = clampStep(Number(localStorage.getItem(ZOOM_KEY) ?? DEFAULT_STEP));
let theme = (localStorage.getItem(THEME_KEY) as Theme | null) ?? "system";

function clampStep(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_STEP;
  return Math.min(ZOOM_STEPS.length - 1, Math.max(0, Math.round(value)));
}

/** Re-reads zoom and theme from storage. Another window may have changed them,
 *  and the cached values here only reflect this window's own changes. */
export function reloadFromStorage(): void {
  zoomStep = clampStep(Number(localStorage.getItem(ZOOM_KEY) ?? DEFAULT_STEP));
  theme = (localStorage.getItem(THEME_KEY) as Theme | null) ?? "system";
}

export function applyZoom(): void {
  document.documentElement.style.setProperty("--zoom", String(ZOOM_STEPS[zoomStep]));
}

export function zoomIn(): void {
  zoomStep = clampStep(zoomStep + 1);
  localStorage.setItem(ZOOM_KEY, String(zoomStep));
  applyZoom();
}

export function zoomOut(): void {
  zoomStep = clampStep(zoomStep - 1);
  localStorage.setItem(ZOOM_KEY, String(zoomStep));
  applyZoom();
}

export function zoomReset(): void {
  zoomStep = DEFAULT_STEP;
  localStorage.setItem(ZOOM_KEY, String(zoomStep));
  applyZoom();
}

export function getTheme(): Theme {
  return theme;
}

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
darkQuery.addEventListener("change", () => {
  if (theme === "system") applyTheme();
});

/** "system" is resolved to a concrete value here rather than in CSS, so the
 *  stylesheets only ever have to express two themes instead of four states. */
export function applyTheme(): void {
  const resolved = theme === "system" ? (darkQuery.matches ? "dark" : "light") : theme;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePref = theme;
}

export function setTheme(next: Theme): void {
  theme = next;
  localStorage.setItem(THEME_KEY, next);
  applyTheme();
}

const RELOAD_KEY = "parchment.autoReload";

/** On unless explicitly turned off, matching the update check. */
export function autoReloadEnabled(): boolean {
  return localStorage.getItem(RELOAD_KEY) !== "0";
}

export function setAutoReload(enabled: boolean): void {
  localStorage.setItem(RELOAD_KEY, enabled ? "1" : "0");
}

const CHECKBOX_EDIT_KEY = "parchment.allowCheckboxEdit";

/** Off unless explicitly turned on — this is the one preference that lets
 *  Parchment write back to a document at all, so unlike the others here it
 *  defaults to the conservative choice rather than the convenient one. */
export function checkboxEditEnabled(): boolean {
  return localStorage.getItem(CHECKBOX_EDIT_KEY) === "1";
}

export function setCheckboxEdit(enabled: boolean): void {
  localStorage.setItem(CHECKBOX_EDIT_KEY, enabled ? "1" : "0");
}

export function tocEnabled(): boolean {
  return localStorage.getItem(TOC_KEY) === "1";
}

export function setTocEnabled(enabled: boolean): void {
  localStorage.setItem(TOC_KEY, enabled ? "1" : "0");
}

const WIDE_KEY = "parchment.wide";

/** Off by default. The measured column is the better default for prose; wide
 *  view is for documents that are mostly tables and code, where the column
 *  wraps things that should not wrap. */
export function wideEnabled(): boolean {
  return localStorage.getItem(WIDE_KEY) === "1";
}

/** Set on the root element rather than toggled per-rule, so the exported HTML
 *  can carry the same attribute and render the way the window did. */
export function applyWide(): void {
  document.documentElement.dataset.wide = wideEnabled() ? "1" : "0";
}

export function setWideEnabled(enabled: boolean): void {
  localStorage.setItem(WIDE_KEY, enabled ? "1" : "0");
  applyWide();
}

const COPY_KEY = "parchment.copyFormat";

export type CopyFormat = "styled" | "markdown";

/** Styled by default: the window shows rendered text, so that is what a plain
 *  Copy should hand to a rich-text target. Markdown is one menu item away. */
export function copyFormat(): CopyFormat {
  return localStorage.getItem(COPY_KEY) === "markdown" ? "markdown" : "styled";
}

export function setCopyFormat(format: CopyFormat): void {
  localStorage.setItem(COPY_KEY, format);
}

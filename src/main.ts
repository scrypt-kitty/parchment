import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

import { render, resolveAnchor } from "./render";
import * as toc from "./toc";
import * as find from "./find";
import * as prefs from "./prefs";
import * as recent from "./recent";
import * as update from "./update";
import { clampToRoot, copyPayload } from "./copy";
import type { CopyFormat } from "./prefs";
import "./styles/app.css";
import "./styles/markdown.css";
import "./styles/code.css";

interface Document {
  path: string;
  dir: string;
  name: string;
  content: string;
}

const doc = document.getElementById("doc") as HTMLElement;
const empty = document.getElementById("empty") as HTMLElement;
const scroller = document.getElementById("scroller") as HTMLElement;
const dropOverlay = document.getElementById("drop-overlay") as HTMLElement;
const recentList = document.getElementById("recent") as HTMLElement;
const updateBar = document.getElementById("update-bar") as HTMLElement;
const updateText = document.getElementById("update-text") as HTMLElement;
const reloadBar = document.getElementById("reload-bar") as HTMLElement;
const reloadText = document.getElementById("reload-text") as HTMLElement;

const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkd", "mdx", "txt"];

let currentPath: string | null = null;
let currentSource = "";

/* ---------------------------------------------------------------- documents */

async function openPath(path: string, preserveScroll = false): Promise<void> {
  let payload: Document;
  try {
    payload = await invoke<Document>("load_document", { path });
  } catch (error) {
    // A file that has been moved or deleted should leave the history, not sit
    // in it failing forever.
    await syncRecent(recent.forget(path));
    showError(String(error));
    return;
  }

  const ratio =
    preserveScroll && scroller.scrollHeight > scroller.clientHeight
      ? scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight)
      : 0;

  currentSource = payload.content;
  const { html, headings } = render(payload.content, payload.dir);
  doc.innerHTML = html;
  clearError();
  if (!preserveScroll) hideReloadBar();
  empty.hidden = true;
  doc.hidden = false;

  currentPath = payload.path;
  await getCurrentWindow().setTitle(payload.name);
  await syncRecent(recent.remember(payload.path, payload.name));
  toc.build(headings, scroller);

  // Restore the reading position after a live reload; jump to top on a new file.
  requestAnimationFrame(() => {
    scroller.scrollTop = preserveScroll ? ratio * (scroller.scrollHeight - scroller.clientHeight) : 0;
    find.refresh();
  });
}

/** Opens a file requested from inside this window: Open, Open Recent, a
 *  dropped file, and a relative link all go through this.
 *
 *  This window has nothing open yet — fill it. Seeing the request from an
 *  empty window, that is the obvious place for the file to land, not a new
 *  window beside it. (An external open, e.g. a Finder double-click or
 *  another app's "Open With", has no window to be "from" in this sense, so it
 *  never takes this path — see `deliver` on the Rust side.)
 *
 *  Otherwise, Rust decides: focus wherever the file is already open, or a new
 *  window. Never this window — it already shows something else. */
async function openInNewWindow(path: string): Promise<void> {
  if (!currentPath) {
    await openPath(path);
    return;
  }
  // The destination window surfaces its own load errors; a canonicalize
  // failure here (a moved/deleted file) has nowhere of its own to show, so it
  // is logged rather than disturbing whatever this window is showing.
  await invoke("open_in_new_window", { path }).catch((error) => console.error(error));
}

const emptyHint = empty.querySelector("p") as HTMLElement;
const emptyHintHtml = emptyHint.innerHTML;

function showError(message: string): void {
  doc.hidden = true;
  empty.hidden = false;
  emptyHint.textContent = message;
  emptyHint.classList.add("error");
}

function clearError(): void {
  emptyHint.innerHTML = emptyHintHtml;
  emptyHint.classList.remove("error");
}

/* ------------------------------------------------------------ recent files */

/** Keeps the native Open Recent submenu in step with the stored list. */
async function syncRecent(entries: recent.RecentFile[]): Promise<void> {
  recent.render(recentList, (path) => void openInNewWindow(path));
  await invoke("set_recent_files", {
    files: entries.map((entry) => ({ path: entry.path, name: entry.name })),
  }).catch(() => undefined);
}

/* ----------------------------------------------------------------- updates */

function showUpdate(latest: string): void {
  updateText.textContent = `Parchment ${latest} is available`;
  updateBar.hidden = false;
  updateBar.dataset.version = latest;
}

async function runUpdateCheck(manual: boolean): Promise<void> {
  const outcome = await update.check(manual);
  if (outcome.status === "available") {
    showUpdate(outcome.latest);
  } else if (manual && outcome.status === "up-to-date") {
    updateText.textContent = `Parchment ${outcome.current} is the latest version`;
    updateBar.hidden = false;
    delete updateBar.dataset.version;
    window.setTimeout(() => (updateBar.hidden = true), 4000);
  } else if (manual && outcome.status === "failed") {
    updateText.textContent = `Update check failed — ${outcome.reason}`;
    updateBar.hidden = false;
    delete updateBar.dataset.version;
  }
}

document.getElementById("update-download")!.addEventListener("click", () => {
  void update.openReleasePage();
});

document.getElementById("update-dismiss")!.addEventListener("click", () => {
  const version = updateBar.dataset.version;
  if (version) update.dismiss(version);
  updateBar.hidden = true;
});

async function pickFile(): Promise<void> {
  const selected = await openDialog({
    multiple: false,
    directory: false,
    filters: [{ name: "Markdown", extensions: MARKDOWN_EXTENSIONS }],
  });
  if (typeof selected === "string") await openInNewWindow(selected);
}

function looksLikeMarkdown(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return MARKDOWN_EXTENSIONS.includes(ext);
}

/* ------------------------------------------------------------------- export */

async function exportHtml(): Promise<void> {
  if (!currentPath) return;
  const suggested = (currentPath.split(/[\\/]/).pop() ?? "document").replace(/\.[^.]+$/, "");
  const target = await saveDialog({
    defaultPath: `${suggested}.html`,
    filters: [{ name: "HTML", extensions: ["html"] }],
  });
  if (!target) return;

  // Inline every stylesheet so the exported file renders standalone, offline.
  const css = [...document.styleSheets]
    .flatMap((sheet) => {
      try {
        return [...sheet.cssRules].map((rule) => rule.cssText);
      } catch {
        return [];
      }
    })
    .join("\n");

  const body = doc.cloneNode(true) as HTMLElement;
  for (const button of body.querySelectorAll(".copy-code")) button.remove();
  for (const el of body.querySelectorAll("[data-sl], [data-el]")) {
    el.removeAttribute("data-sl");
    el.removeAttribute("data-el");
  }

  const page = `<!doctype html>
<html lang="en" data-theme="${prefs.getTheme()}" data-wide="${prefs.wideEnabled() ? "1" : "0"}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(suggested)}</title>
<style>${css}</style>
</head>
<body class="exported"><article class="markdown-body">${body.innerHTML}</article></body>
</html>`;

  try {
    await invoke("write_text_file", { path: target, contents: page });
  } catch (error) {
    showError(String(error));
  }
}

function escapeHtml(value: string): string {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

/* ------------------------------------------------------------ file changed */

let reloadTimer: number | undefined;

function hideReloadBar(): void {
  window.clearTimeout(reloadTimer);
  reloadBar.hidden = true;
  reloadBar.classList.remove("transient", "fading");
}

/** Shown after an automatic reload: informational, fades on its own. */
function showReloaded(): void {
  window.clearTimeout(reloadTimer);
  reloadText.textContent = "Reloaded from disk";
  reloadBar.classList.add("transient");
  reloadBar.classList.remove("fading");
  reloadBar.hidden = false;
  reloadTimer = window.setTimeout(() => {
    reloadBar.classList.add("fading");
    reloadTimer = window.setTimeout(hideReloadBar, 450);
  }, 1800);
}

/** Shown when automatic reloading is off: waits to be acted on. */
function showFileChanged(): void {
  window.clearTimeout(reloadTimer);
  reloadText.textContent = "File changed on disk";
  reloadBar.classList.remove("transient", "fading");
  reloadBar.hidden = false;
}

/** A failed checkbox write is a small, recoverable thing — unlike showError,
 *  which hides the whole document, this leaves it exactly as it was and only
 *  says so in passing. */
function showCheckboxError(message: string): void {
  window.clearTimeout(reloadTimer);
  reloadText.textContent = `Can't update checkbox: ${message}`;
  reloadBar.classList.add("transient");
  reloadBar.classList.remove("fading");
  reloadBar.hidden = false;
  reloadTimer = window.setTimeout(() => {
    reloadBar.classList.add("fading");
    reloadTimer = window.setTimeout(hideReloadBar, 450);
  }, 3000);
}

/** Set right before/after a checkbox toggle writes the open document itself.
 *  The watcher's own debounce is 120ms; this window is deliberately wider so
 *  its one notification for that write is treated as already handled rather
 *  than shown again — the user just watched it happen from their own click,
 *  an "automatic reload" message or a stale "file changed" bar would both be
 *  noise about something they already know. */
let lastSelfWriteAt = 0;
const SELF_WRITE_WINDOW_MS = 400;

async function handleDocumentChanged(path: string): Promise<void> {
  if (path !== currentPath) return;
  if (Date.now() - lastSelfWriteAt < SELF_WRITE_WINDOW_MS) return;
  if (prefs.autoReloadEnabled()) {
    await openPath(path, true);
    showReloaded();
  } else {
    showFileChanged();
  }
}

document.getElementById("reload-action")!.addEventListener("click", () => {
  hideReloadBar();
  if (currentPath) void openPath(currentPath, true);
});

document.getElementById("reload-dismiss")!.addEventListener("click", hideReloadBar);

/* -------------------------------------------------------------- menu wiring */

async function handleMenu(action: string): Promise<void> {
  if (action.startsWith("recent:")) {
    await openInNewWindow(action.slice("recent:".length));
    return;
  }

  switch (action) {
    case "open":
      await pickFile();
      break;
    case "reload":
      if (currentPath) await openPath(currentPath, true);
      break;
    case "export-html":
      await exportHtml();
      break;
    case "print":
      window.print();
      break;
    case "find":
      find.open();
      break;
    case "find-next":
      find.next();
      break;
    case "find-previous":
      find.previous();
      break;
    case "zoom-in":
      prefs.zoomIn();
      break;
    case "zoom-out":
      prefs.zoomOut();
      break;
    case "zoom-reset":
      prefs.zoomReset();
      break;
    case "theme-system":
    case "theme-light":
    case "theme-dark": {
      const next = action.slice("theme-".length) as prefs.Theme;
      prefs.setTheme(next);
      await invoke("set_theme_checked", { theme: next }).catch(() => undefined);
      break;
    }
    case "check-updates":
      await runUpdateCheck(true);
      break;
    case "toggle-auto-reload": {
      const enabled = !prefs.autoReloadEnabled();
      prefs.setAutoReload(enabled);
      await invoke("set_auto_reload_checked", { enabled }).catch(() => undefined);
      // Leaving a stale "File changed" bar up after switching to automatic
      // would be confusing, and the document is about to be current anyway.
      if (enabled) hideReloadBar();
      break;
    }
    case "toggle-auto-update": {
      const enabled = !update.isEnabled();
      update.setEnabled(enabled);
      await invoke("set_auto_update_checked", { enabled }).catch(() => undefined);
      break;
    }
    case "toggle-checkbox-edit": {
      const enabled = !prefs.checkboxEditEnabled();
      prefs.setCheckboxEdit(enabled);
      await invoke("set_checkbox_edit_checked", { enabled }).catch(() => undefined);
      break;
    }
    case "clear-recent":
      recent.clear();
      await syncRecent([]);
      break;
    case "toggle-toc": {
      const next = !toc.isVisible();
      toc.setVisible(next);
      prefs.setTocEnabled(next);
      break;
    }
    case "copy-markdown":
      copyAs("markdown");
      break;
    case "copy-styled":
      copyAs("styled");
      break;
    case "toggle-copy-markdown": {
      const next = prefs.copyFormat() === "markdown" ? "styled" : "markdown";
      prefs.setCopyFormat(next);
      await invoke("set_copy_markdown_checked", { enabled: next === "markdown" }).catch(() => undefined);
      break;
    }
    case "toggle-wide":
      prefs.setWideEnabled(!prefs.wideEnabled());
      break;
  }
}

/* --------------------------------------------------------------------- copy */

/** Set for the duration of a menu-driven copy that overrides the preference. */
let copyOverride: CopyFormat | null = null;

function selectedRange(): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  return clampToRoot(selection.getRangeAt(0), doc);
}

/** Handles Cmd/Ctrl+C and the context-menu Copy alike. Anything outside the
 *  document (the find box, for instance) keeps the native behaviour. */
document.addEventListener("copy", (event) => {
  const range = selectedRange();
  if (!range || !event.clipboardData) return;
  const format = copyOverride ?? prefs.copyFormat();
  const payload = copyPayload(format, range, doc, currentSource);
  event.clipboardData.setData("text/plain", payload.text);
  if (payload.html) event.clipboardData.setData("text/html", payload.html);
  event.preventDefault();
});

/** The native WebKit menu cannot be extended, so the document gets its own
 *  right-click menu from Rust. Everywhere else keeps the native one. */
doc.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  void invoke("show_context_menu", { hasSelection: selectedRange() !== null });
});

/** Keeps the Edit menu's copy variants in step with whether anything is
 *  selected. Debounced, and only sent when the answer changes (or this window
 *  regains focus, since the menu is shared by every window). Every window
 *  reports; Rust ignores any that is not the focused one. */
let reportedSelection: boolean | null = null;
let selectionTimer: number | undefined;

function reportSelection(force = false): void {
  const has = selectedRange() !== null;
  if (!force && has === reportedSelection) return;
  reportedSelection = has;
  void invoke("set_has_selection", { hasSelection: has }).catch(() => undefined);
}

document.addEventListener("selectionchange", () => {
  window.clearTimeout(selectionTimer);
  selectionTimer = window.setTimeout(() => reportSelection(), 120);
});
window.addEventListener("focus", () => reportSelection(true));

function copyAs(format: CopyFormat): void {
  copyOverride = format;
  try {
    document.execCommand("copy");
  } finally {
    copyOverride = null;
  }
}

/* ------------------------------------------------------------ document links */

doc.addEventListener("click", async (event) => {
  const target = event.target as HTMLElement;

  const copy = target.closest(".copy-code");
  if (copy) {
    const code = copy.parentElement?.querySelector("code")?.textContent ?? "";
    await navigator.clipboard.writeText(code);
    copy.textContent = "Copied";
    window.setTimeout(() => (copy.textContent = "Copy"), 1200);
    return;
  }

  if (target.matches(".task-list-item-checkbox")) {
    // Blocking happens here, on click: calling preventDefault on a checkbox's
    // click event cancels its native toggle before it happens. Letting an
    // allowed click proceed and handling the actual write on "change" (below)
    // means reading target.checked there always reflects the real new state,
    // rather than this handler having to assume a click always flips it.
    if (!prefs.checkboxEditEnabled()) event.preventDefault();
    return;
  }

  const link = target.closest("a");
  if (!link) return;
  const href = link.getAttribute("href") ?? "";

  if (href.startsWith("#")) {
    event.preventDefault();
    resolveAnchor(href.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }

  event.preventDefault();
  const relative = link.getAttribute("data-relative");
  if (relative) {
    // A link to a sibling Markdown file opens in-app. Anything else is handed
    // to the OS to open with whatever program is associated with it — which,
    // for an executable, a script, or a shortcut, means running it. A
    // document can carry an innocuous-looking link to a sibling file an
    // attacker placed alongside it, so this confirms first rather than
    // launching silently on a click.
    if (looksLikeMarkdown(relative)) await openInNewWindow(relative);
    else if (await confirmLocalFileOpen(relative)) await openUrl(`file://${relative}`).catch(() => undefined);
    return;
  }
  if (/^https?:|^mailto:|^tel:/i.test(href)) await openUrl(href).catch(() => undefined);
});

/** Persists a checkbox toggle back to the exact source line it came from.
 *  Only reachable when the preference is on — an off click never reaches
 *  here, since its native toggle (and so this "change" event) was cancelled
 *  at the click handler above. */
doc.addEventListener("change", async (event) => {
  const target = event.target as HTMLElement;
  if (!target.matches(".task-list-item-checkbox")) return;

  const item = target.closest(".task-list-item");
  const line = Number(item?.getAttribute("data-line"));
  const checked = (target as HTMLInputElement).checked;
  if (!currentPath || !Number.isInteger(line)) return;

  try {
    await invoke("toggle_checkbox", { path: currentPath, line, checked });
  } catch (error) {
    // The write didn't happen; the checkbox must not silently disagree with
    // what's actually on disk.
    (target as HTMLInputElement).checked = !checked;
    showCheckboxError(String(error));
    return;
  }
  lastSelfWriteAt = Date.now();
  await openPath(currentPath, true);
});

/** The name only, not the full path — the dialog is about recognizing what's
 *  being opened, not auditing a filesystem location. */
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

async function confirmLocalFileOpen(path: string): Promise<boolean> {
  return ask(`This link opens “${baseName(path)}” with whatever program your system has set for it — which, for an executable or a script, means running it.`, {
    title: "Open this file?",
    kind: "warning",
    okLabel: "Open",
    cancelLabel: "Cancel",
  });
}

/* ------------------------------------------------------------------ keyboard */

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && find.isOpen()) {
    event.preventDefault();
    find.close();
    return;
  }
  // Ctrl/Cmd+scroll-free zoom shortcuts are also menu accelerators, but the
  // numeric-keypad variants never reach the menu, so handle them here too.
  const accel = event.metaKey || event.ctrlKey;
  if (accel && (event.key === "=" || event.key === "+")) {
    event.preventDefault();
    prefs.zoomIn();
  } else if (accel && event.key === "-") {
    event.preventDefault();
    prefs.zoomOut();
  } else if (accel && event.key === "0") {
    event.preventDefault();
    prefs.zoomReset();
  }
});

/* --------------------------------------------------------------- drag & drop */

async function initDragDrop(): Promise<void> {
  await getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "over") {
      dropOverlay.hidden = false;
    } else if (event.payload.type === "drop") {
      dropOverlay.hidden = true;
      const file = event.payload.paths.find(looksLikeMarkdown) ?? event.payload.paths[0];
      if (file) void openInNewWindow(file);
    } else {
      dropOverlay.hidden = true;
    }
  });
}

/* ---------------------------------------------------------------- bootstrap */

/** Per-window listener: with several windows open, a bare `listen` would also
 *  receive events addressed to the others. */
const me = getCurrentWebviewWindow();

// Preferences and the recent list live in localStorage, shared by every window;
// the storage event is how a change in one reaches the rest.
window.addEventListener("storage", (event) => {
  prefs.reloadFromStorage();
  if (event.key === "parchment.zoom") prefs.applyZoom();
  else if (event.key === "parchment.theme") prefs.applyTheme();
  else if (event.key === "parchment.wide") prefs.applyWide();
  else if (event.key === "parchment.recent") recent.render(recentList, (path) => void openInNewWindow(path));
});

async function main(): Promise<void> {
  prefs.applyZoom();
  prefs.applyTheme();
  prefs.applyWide();
  toc.setVisible(prefs.tocEnabled());

  await me.listen<string>("menu-action", (event) => void handleMenu(event.payload));
  // Sent when this window is the one a requested-again file is already open
  // in: Rust focused it, and this is "load it fresh" rather than a reload
  // in place, since the request was an explicit open, not a disk change.
  await me.listen<string>("reopen-file", (event) => void openPath(event.payload));
  await me.listen<string>("document-changed", (event) => {
    void handleDocumentChanged(event.payload);
  });

  await initDragDrop();

  await syncRecent(recent.list());
  await invoke("set_auto_update_checked", { enabled: update.isEnabled() }).catch(() => undefined);
  await invoke("set_auto_reload_checked", { enabled: prefs.autoReloadEnabled() }).catch(() => undefined);
  await invoke("set_copy_markdown_checked", { enabled: prefs.copyFormat() === "markdown" }).catch(() => undefined);
  await invoke("set_theme_checked", { theme: prefs.getTheme() }).catch(() => undefined);
  await invoke("set_checkbox_edit_checked", { enabled: prefs.checkboxEditEnabled() }).catch(
    () => undefined,
  );

  // Rust holds any path passed via CLI args or a macOS "Open With" launch that
  // arrived before the webview finished loading.
  const pending = await invoke<string | null>("take_pending_file");
  if (pending) await openPath(pending);

  reportSelection(true);
  await getCurrentWindow().show();

  // After the window is up, so a slow or unreachable network never delays the
  // first paint.
  void runUpdateCheck(false);
}

void main();

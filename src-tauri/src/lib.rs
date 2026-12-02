mod assets;
#[cfg(target_os = "macos")]
mod dock;
mod menu;
mod watcher;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

/// Everything the Rust side needs to remember between calls. Deliberately small:
/// the document itself is never cached, it is re-read from disk on every load so
/// what you see is always what is on disk.
#[derive(Default)]
pub struct AppState {
    /// Directory of the document open in each window, keyed by window label.
    /// The custom asset protocol refuses to serve anything outside the
    /// requesting window's own directory.
    doc_dir: Mutex<HashMap<String, PathBuf>>,
    /// The exact file open in each window, keyed by window label. Used only to
    /// find a window that already has a given path open; `doc_dir` above is
    /// the one the asset protocol actually trusts.
    doc_path: Mutex<HashMap<String, PathBuf>>,
    /// A file the OS asked us to open before the webview was listening. Only
    /// used while the app is still starting; see `started`.
    pending: Mutex<Option<PathBuf>>,
    /// A file waiting for a specific, newly created window to start — one per
    /// window opened via `open_in_new_window` or `deliver`, keyed by that
    /// window's label.
    window_pending: Mutex<HashMap<String, PathBuf>>,
    /// Set once any window has finished loading. Before that, a file the OS
    /// hands over is parked rather than given a window of its own, because the
    /// configured first window has not been created yet.
    started: AtomicBool,
    /// One live-reload watcher per window.
    watchers: Mutex<HashMap<String, watcher::Watch>>,
    /// Source of unique labels for windows opened with File > New Window.
    window_seq: AtomicUsize,
    /// Mirrors the frontend's recent-files list so the native Open Recent
    /// submenu can be rebuilt from it. Paths only — never contents.
    recent: Mutex<Vec<RecentFile>>,
    /// Whether the automatic update check is enabled, reflected as the checked
    /// state of the corresponding menu item.
    auto_update: AtomicBool,
    /// Whether a document that changes on disk reloads by itself, or waits to
    /// be reloaded from the prompt.
    auto_reload: AtomicBool,
    /// Whether clicking a rendered checkbox is allowed to write the toggle
    /// back to the document. Off by default — this is the one preference that
    /// lets Parchment write to a document at all.
    checkbox_edit: AtomicBool,
    /// Whether a plain Copy puts Markdown source on the clipboard instead of
    /// styled text.
    copy_markdown: AtomicBool,
    /// Whether the focused window has text selected, which decides whether the
    /// Edit menu's copy variants are enabled.
    has_selection: AtomicBool,
    /// Mirrors the frontend's theme preference ("system", "light", or "dark")
    /// so the native Appearance submenu can show which one is checked.
    theme: Mutex<String>,
}

/// One entry of the Open Recent submenu.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RecentFile {
    pub path: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct Document {
    path: String,
    dir: String,
    name: String,
    content: String,
}

/// Read a Markdown file and start watching it for external changes.
#[tauri::command]
fn load_document(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    path: String,
) -> Result<Document, String> {
    let requested = PathBuf::from(path);
    let path = requested
        .canonicalize()
        .map_err(|e| format!("Can't open {}: {e}", requested.display()))?;

    let bytes = std::fs::read(&path).map_err(|e| format!("Can't read {}: {e}", path.display()))?;

    const MAX_BYTES: usize = 32 * 1024 * 1024;
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "{} is {} MB — too large to render.",
            path.display(),
            bytes.len() / 1_048_576
        ));
    }

    // Markdown is text, but files in the wild carry stray bytes; lossy decoding
    // shows the document rather than refusing it.
    let content = strip_bom(&String::from_utf8_lossy(&bytes));

    let dir = path
        .parent()
        .unwrap_or_else(|| Path::new("/"))
        .to_path_buf();
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Untitled".into());

    let label = window.label().to_string();
    state
        .doc_dir
        .lock()
        .unwrap()
        .insert(label.clone(), dir.clone());
    state
        .doc_path
        .lock()
        .unwrap()
        .insert(label.clone(), path.clone());
    state
        .watchers
        .lock()
        .unwrap()
        .entry(label.clone())
        .or_default()
        .watch(app, &label, &path);

    Ok(Document {
        path: path.to_string_lossy().into_owned(),
        dir: dir.to_string_lossy().into_owned(),
        name,
        content,
    })
}

fn strip_bom(text: &str) -> String {
    text.strip_prefix('\u{feff}').unwrap_or(text).to_owned()
}

/// Used by File > Export as HTML. The path always comes from a native save
/// dialog, so the user has already chosen the destination.
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| format!("Can't write {path}: {e}"))
}

/// Flips a single `[ ]`/`[x]` on one line of `path`, otherwise leaving the
/// file untouched byte-for-byte — same indentation, list marker, trailing
/// text, and each line's own CRLF-or-not. `line` is 0-indexed, matching the
/// `data-line` the frontend stamped from markdown-it's own token.map.
///
/// Refuses if that line no longer looks like a checkbox item, rather than
/// guessing — the render the click came from may be stale if something else
/// changed the file first.
#[tauri::command]
fn toggle_checkbox(path: String, line: usize, checked: bool) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let bytes = std::fs::read(&p).map_err(|e| format!("Can't read {}: {e}", p.display()))?;
    let text = String::from_utf8_lossy(&bytes).into_owned();

    let mut out = String::with_capacity(text.len());
    let mut found = false;
    for (idx, raw) in text.split_inclusive('\n').enumerate() {
        if idx != line {
            out.push_str(raw);
            continue;
        }
        found = true;
        let (body, eol) = match raw.strip_suffix("\r\n") {
            Some(b) => (b, "\r\n"),
            None => match raw.strip_suffix('\n') {
                Some(b) => (b, "\n"),
                None => (raw, ""),
            },
        };
        let pos = checkbox_char_index(body)
            .ok_or_else(|| format!("Line {} is no longer a checkbox item", line + 1))?;
        let mut new_body = body.to_string();
        new_body.replace_range(pos..pos + 1, if checked { "x" } else { " " });
        out.push_str(&new_body);
        out.push_str(eol);
    }
    if !found {
        return Err(format!("Line {} is out of range", line + 1));
    }
    std::fs::write(&p, out).map_err(|e| format!("Can't write {}: {e}", p.display()))
}

/// Byte index, within `line`, of the single character inside the `[ ]`/`[x]`
/// at the start of a list item — `"  - [ ] text"` or `"1. [x] text"`. `None`
/// if the line isn't shaped like one. ASCII-only (the marker, brackets and
/// checkbox character always are), so a byte index here is also a safe char
/// boundary to slice on.
fn checkbox_char_index(line: &str) -> Option<usize> {
    let after_indent = line.trim_start();
    let indent_len = line.len() - after_indent.len();
    let bytes = after_indent.as_bytes();
    let mut i = 0;

    if i < bytes.len() && matches!(bytes[i], b'-' | b'*' | b'+') {
        i += 1;
    } else {
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == start || i >= bytes.len() || !matches!(bytes[i], b'.' | b')') {
            return None;
        }
        i += 1;
    }

    let after_marker = i;
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t') {
        i += 1;
    }
    if i == after_marker || i >= bytes.len() || bytes[i] != b'[' {
        return None;
    }
    i += 1;

    let char_pos = i;
    if char_pos >= bytes.len() || !matches!(bytes[char_pos], b' ' | b'x' | b'X') {
        return None;
    }
    if char_pos + 1 >= bytes.len() || bytes[char_pos + 1] != b']' {
        return None;
    }
    Some(indent_len + char_pos)
}

/// Called once per window at startup. Doubles as the signal that the app has
/// finished starting, which is why it flips `started`. A window created for a
/// specific file (via `open_in_new_window` or `deliver`) takes that one;
/// otherwise, the window that is starting the whole app takes whatever the OS
/// handed over before any webview existed.
#[tauri::command]
fn take_pending_file(window: tauri::WebviewWindow, state: State<'_, AppState>) -> Option<String> {
    let label = window.label().to_string();
    state.started.store(true, Ordering::SeqCst);

    let mine = state.window_pending.lock().unwrap().remove(&label);
    mine.or_else(|| state.pending.lock().unwrap().take())
        .map(|p| p.to_string_lossy().into_owned())
}

/// Replaces the Open Recent submenu contents. Called by the frontend, which
/// owns the list; Rust only mirrors it for the native menu.
#[tauri::command]
fn set_recent_files(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    files: Vec<RecentFile>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    dock::sync_recents(&app, files.iter().map(|f| f.path.clone()).collect());
    *state.recent.lock().unwrap() = files;
    rebuild_menu(&app, &state)
}

/// Tells the menu whether the focused window has a selection. The menu is only
/// rebuilt when the answer changes, since a rebuild replaces the whole menu bar.
#[tauri::command]
fn set_has_selection(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    has_selection: bool,
) -> Result<(), String> {
    // The menu is shared, so only the focused window may speak for it. A
    // background window's selection is cleared by an auto-reload, for one.
    if !window.is_focused().unwrap_or(false) {
        return Ok(());
    }
    if state.has_selection.swap(has_selection, Ordering::SeqCst) == has_selection {
        return Ok(());
    }
    rebuild_menu(&app, &state)
}

/// Right-click menu for the document, with the copy variants the native
/// WebKit menu cannot offer.
#[tauri::command]
fn show_context_menu(window: tauri::Window, has_selection: bool) -> Result<(), String> {
    menu::popup_context(&window, has_selection).map_err(|e| format!("Can't show the menu: {e}"))
}

/// Syncs the checked state of "Check Automatically" with the stored preference.
#[tauri::command]
fn set_auto_update_checked(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    state.auto_update.store(enabled, Ordering::SeqCst);
    rebuild_menu(&app, &state)
}

/// Syncs the checked state of "Reload Automatically" with the stored preference.
#[tauri::command]
fn set_auto_reload_checked(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    state.auto_reload.store(enabled, Ordering::SeqCst);
    rebuild_menu(&app, &state)
}

/// Syncs the checked state of "Copy as Markdown by Default" with the stored preference.
#[tauri::command]
fn set_copy_markdown_checked(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    state.copy_markdown.store(enabled, Ordering::SeqCst);
    rebuild_menu(&app, &state)
}

/// Syncs which Appearance item is checked with the stored preference. Called
/// whenever the frontend's theme changes — on the owner's choice, or on a
/// "system" document whose resolved value followed the OS live — so the menu
/// never lags behind what the window actually shows.
#[tauri::command]
fn set_theme_checked(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    theme: String,
) -> Result<(), String> {
    *state.theme.lock().unwrap() = theme;
    rebuild_menu(&app, &state)
}

/// Syncs the checked state of "Allow Checking Boxes" with the stored preference.
#[tauri::command]
fn set_checkbox_edit_checked(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    state.checkbox_edit.store(enabled, Ordering::SeqCst);
    rebuild_menu(&app, &state)
}

fn rebuild_menu(app: &tauri::AppHandle, state: &State<'_, AppState>) -> Result<(), String> {
    let recent = state.recent.lock().unwrap().clone();
    let auto_update = state.auto_update.load(Ordering::SeqCst);
    let auto_reload = state.auto_reload.load(Ordering::SeqCst);
    let copy_markdown = state.copy_markdown.load(Ordering::SeqCst);
    let has_selection = state.has_selection.load(Ordering::SeqCst);
    let theme = state.theme.lock().unwrap().clone();
    let checkbox_edit = state.checkbox_edit.load(Ordering::SeqCst);
    menu::install(
        app,
        &recent,
        menu::MenuState {
            auto_update,
            auto_reload,
            copy_markdown,
            has_selection,
            theme: &theme,
            checkbox_edit,
        },
    )
    .map_err(|e| format!("Can't rebuild the menu: {e}"))
}

/// The window that menu actions and opened files belong to: the focused one,
/// else the original, else whichever exists.
pub(crate) fn target_window<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .map(|w| w.label().to_string())
        .or_else(|| windows.contains_key("main").then(|| "main".to_string()))
        .or_else(|| {
            windows
                .keys()
                .min_by_key(|k| (k.len(), k.as_str()))
                .cloned()
        })
}

/// How far each new window is offset from the one it opens over, in logical
/// pixels, so the stack is visibly more than one window.
const CASCADE: f64 = 28.0;

/// Opens an additional, empty window showing the start screen, staggered down
/// and to the left of the focused one. With no window to follow it is
/// centered; if the offset would push it off the screen it restarts near the
/// top-right corner.
pub(crate) fn new_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    new_window_with_file(app, None)
}

/// As `new_window`, optionally carrying a file for the window to load as soon
/// as it starts, via `take_pending_file`.
fn new_window_with_file<R: Runtime>(
    app: &AppHandle<R>,
    file: Option<PathBuf>,
) -> tauri::Result<()> {
    const WIDTH: f64 = 1000.0;
    const HEIGHT: f64 = 760.0;

    let state = app.state::<AppState>();
    let n = state.window_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let label = format!("w{n}");
    if let Some(path) = file {
        state
            .window_pending
            .lock()
            .unwrap()
            .insert(label.clone(), path);
    }
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("Parchment")
        .inner_size(WIDTH, HEIGHT)
        .min_inner_size(420.0, 320.0)
        .visible(false);

    let anchor = target_window(app).and_then(|label| app.get_webview_window(&label));
    builder = match anchor.and_then(|w| cascade_origin(&w, WIDTH, HEIGHT)) {
        Some((x, y)) => builder.position(x, y),
        None => builder.center(),
    };
    builder.build()?;
    Ok(())
}

/// The window already showing this exact file, if any.
fn window_with_path<R: Runtime>(app: &AppHandle<R>, path: &Path) -> Option<String> {
    app.state::<AppState>()
        .doc_path
        .lock()
        .unwrap()
        .iter()
        .find(|(_, p)| p.as_path() == path)
        .map(|(label, _)| label.clone())
}

/// Brings a window forward and tells it to load `path` again — used when the
/// file was already open somewhere, so opening it again means "take me there
/// and make sure it's current," not "load it into a different window too."
fn refocus_with<R: Runtime>(app: &AppHandle<R>, label: &str, path: &Path) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let _ = app.emit_to(label, "reopen-file", path.to_string_lossy());
}

/// Opens a file the user chose from inside a running window (the Open dialog,
/// Open Recent, a dropped file, or a relative link).
///
/// Already open somewhere — focus that window rather than opening it a second
/// time. Otherwise, a window of its own, never replacing what the current
/// window shows. (A request from a window with nothing open yet is handled in
/// the frontend, which loads straight into that window without calling this
/// at all — seeing it from there, filling the window you're looking at is the
/// obvious thing to happen, not spawning a second one beside it.)
#[tauri::command]
fn open_in_new_window(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let requested = PathBuf::from(path);
    let path = requested
        .canonicalize()
        .ok()
        .filter(|p| p.is_file())
        .ok_or_else(|| format!("Can't open {}: no such file", requested.display()))?;

    if let Some(label) = window_with_path(&app, &path) {
        refocus_with(&app, &label, &path);
        return Ok(());
    }
    new_window_with_file(&app, Some(path)).map_err(|e| format!("Can't open a window: {e}"))
}

/// Logical top-left for a window opening over `anchor`.
fn cascade_origin<R: Runtime>(
    anchor: &tauri::WebviewWindow<R>,
    width: f64,
    height: f64,
) -> Option<(f64, f64)> {
    let scale = anchor.scale_factor().ok()?;
    let pos = anchor.outer_position().ok()?.to_logical::<f64>(scale);
    let (x, y) = (pos.x - CASCADE, pos.y + CASCADE);

    let monitor = anchor.current_monitor().ok().flatten()?;
    let origin = monitor.position().to_logical::<f64>(scale);
    let size = monitor.size().to_logical::<f64>(scale);
    let fits = x >= origin.x && y + height <= origin.y + size.height;

    Some(if fits {
        (x, y)
    } else {
        (
            origin.x + (size.width - width - CASCADE).max(0.0),
            origin.y + CASCADE * 2.0,
        )
    })
}

/// Routes a file the OS handed over (a cold launch, a double-click while
/// already running, a second `Parchment <file>` invocation, or another app's
/// "Open With"/"Open in External App") to a window.
///
/// Already open somewhere — focus that window; an external open is still just
/// an open. Otherwise, while the app is still starting (`!started`), the
/// declared initial window has not called `take_pending_file` yet, so the
/// file is parked for it — spawning a second window here would race the
/// startup window and leave the user with an empty extra one. Once the app is
/// up, an external open always gets its own window, even over one that is
/// currently empty: unlike an in-app Open, there is no window this request
/// can be said to have come "from".
fn deliver(app: &AppHandle, path: PathBuf) {
    let path = path.canonicalize().unwrap_or(path);
    if let Some(label) = window_with_path(app, &path) {
        refocus_with(app, &label, &path);
        return;
    }
    let state = app.state::<AppState>();
    if state.started.load(Ordering::SeqCst) {
        let _ = new_window_with_file(app, Some(path));
    } else {
        *state.pending.lock().unwrap() = Some(path);
    }
}

/// First real file among the process arguments, skipping argv[0].
fn file_from_args<I: IntoIterator<Item = String>>(args: I) -> Option<PathBuf> {
    args.into_iter()
        .skip(1)
        .map(PathBuf::from)
        .find(|p| p.is_file())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // Must be registered before any other plugin. Without it, double-clicking a
    // second .md file on Windows or Linux launches a whole second copy of the
    // app instead of opening the file in the one already running.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(path) = file_from_args(argv) {
                // deliver opens a window of its own, which takes focus when
                // shown; bringing the existing window forward too would just
                // flash it before the new one appears on top.
                deliver(app, path);
            } else if let Some(window) = target_window(app).and_then(|l| app.get_webview_window(&l))
            {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .register_uri_scheme_protocol("mdasset", assets::serve)
        .invoke_handler(tauri::generate_handler![
            load_document,
            write_text_file,
            take_pending_file,
            open_in_new_window,
            set_recent_files,
            set_auto_update_checked,
            set_auto_reload_checked,
            set_copy_markdown_checked,
            set_theme_checked,
            set_checkbox_edit_checked,
            toggle_checkbox,
            show_context_menu,
            set_has_selection
        ])
        .setup(|app| {
            // Built empty; the frontend repopulates it once it has read its
            // stored list, which happens before the window is shown.
            menu::install(
                app.handle(),
                &[],
                menu::MenuState {
                    auto_update: true,
                    auto_reload: true,
                    copy_markdown: false,
                    has_selection: false,
                    theme: "system",
                    checkbox_edit: false,
                },
            )?;
            app.handle()
                .on_menu_event(|app, event| menu::on_event(app, event.id().0.as_str()));
            if let Some(path) = file_from_args(std::env::args()) {
                *app.state::<AppState>().pending.lock().unwrap() = Some(path);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                let state = window.state::<AppState>();
                let label = window.label();
                state.doc_dir.lock().unwrap().remove(label);
                state.doc_path.lock().unwrap().remove(label);
                state.watchers.lock().unwrap().remove(label);
                // A window closed before it got around to calling
                // take_pending_file (e.g. closed while still loading) would
                // otherwise leak its slot forever.
                state.window_pending.lock().unwrap().remove(label);
                // A closed window's selection is gone with it; without this the
                // copy items would stay enabled on an app with no windows.
                if state.has_selection.swap(false, Ordering::SeqCst) {
                    let _ = rebuild_menu(window.app_handle(), &window.state::<AppState>());
                }
            }
            // Closing the last window quits on Windows and Linux; on macOS the
            // app stays in the Dock, which is the platform convention.
            #[cfg(not(target_os = "macos"))]
            if let WindowEvent::CloseRequested { .. } = event {
                if window.app_handle().webview_windows().len() <= 1 {
                    window.app_handle().exit(0);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start Parchment");

    app.run(|_app, _event| {
        // macOS delivers double-clicked and "Open With" files as an Opened event.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &_event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    deliver(_app, path);
                }
            }
        }
        // Closing the last window must not quit: the app stays in the Dock so
        // its recent documents remain reachable. An explicit quit (Cmd+Q, or
        // `exit()`) carries an exit code and is left alone.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::ExitRequested {
            api, code: None, ..
        } = &_event
        {
            api.prevent_exit();
        }
        // Clicking the Dock icon after the last window was closed.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } = &_event
        {
            // Minimized or hidden windows also report as not visible; only a
            // truly empty app gets a fresh window.
            if _app.webview_windows().is_empty() {
                let _ = new_window(_app);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::checkbox_char_index;

    #[test]
    fn unordered_markers() {
        assert_eq!(checkbox_char_index("- [ ] todo"), Some(3));
        assert_eq!(checkbox_char_index("* [x] done"), Some(3));
        assert_eq!(checkbox_char_index("+ [X] done"), Some(3));
    }

    #[test]
    fn ordered_markers() {
        assert_eq!(checkbox_char_index("1. [ ] todo"), Some(4));
        assert_eq!(checkbox_char_index("12) [x] done"), Some(5));
    }

    #[test]
    fn indentation_is_preserved_in_the_index() {
        assert_eq!(checkbox_char_index("    - [ ] nested"), Some(7));
        assert_eq!(checkbox_char_index("\t- [x] tab-indented"), Some(4));
    }

    #[test]
    fn tab_between_marker_and_bracket() {
        assert_eq!(checkbox_char_index("-\t[ ] todo"), Some(3));
    }

    #[test]
    fn not_a_checkbox_item() {
        for line in [
            "plain text",
            "- not a checkbox",
            "- [ missing close bracket",
            "- []no space inside",
            "- [y] not a valid mark",
            "-[ ] no space after marker",
            "",
            "   ",
        ] {
            assert_eq!(
                checkbox_char_index(line),
                None,
                "unexpectedly matched: {line:?}"
            );
        }
    }

    #[test]
    fn trailing_text_after_the_checkbox_is_irrelevant_to_the_index() {
        let short = checkbox_char_index("- [ ] x").unwrap();
        let long = checkbox_char_index("- [ ] a whole lot more text after it").unwrap();
        assert_eq!(short, long);
    }
}

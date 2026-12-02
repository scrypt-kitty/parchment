# Parchment: business logic and design decisions

Written for whoever plans a change to Parchment (a person, or the `parchment-dev` skill): what the product is for, the
decisions already made, why, and what to check before changing one. "Business logic" means the rules about what Parchment
does for the reader, not how the code does it. A change that makes or reverses a decision edits this file in the same PR.
"Unverified" means not yet seen working in a real build; say so instead of claiming it works.

## 1. What Parchment is for

Open a Markdown file and read it. No editor, no account, no sync, no telemetry. It is the open-source answer to closed
viewers in the same category, so "you can read every line that runs on your machine" is part of the product. Targets:
macOS, Windows, Linux. Releases are unsigned by design (no revenue to pay for certificates).

## 2. Vocabulary

| Term | Meaning |
|---|---|
| Document | The Markdown file open in a window. Re-read from disk on every load; never cached. |
| Start screen | A window with no document: drop zone plus the recent list. |
| Styled copy | A copy that puts clean HTML and rendered plain text on the clipboard. |
| Markdown copy | A copy that puts Markdown source on the clipboard. |
| Dev build | `Parchment Dev.app`, a separately named and identified build used for QA (section 8). |

## 3. Privacy and the document boundary

**D1. A document is untrusted input.** HTML in it is sanitized (DOMPurify); script, style, iframe, object, embed and form are
forbidden. Why: Parchment renders files the user did not write.

**D2. Images and media load only from the document's own folder (subfolders included), per window.** The `mdasset://` scheme
resolves a request against the directory of the document open in the window that asked, canonicalizes both sides, and refuses
anything outside. A window with
no document is served nothing. Why: a document must not read arbitrary files, and one window must not read another's folder.

**D3. The only network host is `api.github.com`, for the update check.** It reads the latest release tag and offers a link;
Parchment never downloads or installs anything. The check can be turned off. Why: no networking libraries in the binary and one
auditable CSP line.

**D4. Capabilities stay minimal.** Windows are `main` plus `w*` (windows opened by File > New Window); the extra windows load the
same bundled page and get exactly the same permissions. A new permission needs a reason written in the PR.

**D24. A relative link to a non-Markdown sibling file asks before opening it.** `opener:allow-open-url` covers `file://*` with no
scope beyond the scheme, so nothing at the capability level stops a document from launching whatever its OS-default handler is
for a sibling file — for an executable, script, or shortcut, that means running it. A document carrying an innocuous-looking
link to such a file, shipped alongside it, launched it silently on click before this. `dialog:allow-message` (the permission
behind `ask`/`confirm` — `allow-ask`/`allow-confirm` are both deprecated aliases to it) backs a native warning naming the file,
required before the open proceeds. A relative link to a sibling Markdown file is unaffected — it already opens in-app, in its
own window, same as any other document (D21), never handed to the OS at all.

## 4. Copying

**D5. A plain Copy gives styled text by default.** The window shows rendered text, so Cmd/Ctrl+C and the right-click Copy hand a
rich-text target formatted content with a clean plain-text fallback. Why: pasting `#` and "Copy" into a rich editor was the
complaint that started this.

**D6. Interface chrome is never copied.** The heading permalink glyph and the code-block "Copy" button are not selectable.

**D7. Copy as Markdown is exact for whole blocks, plain text for partial ones.** Top-level blocks carry the source line range
they came from; a fully selected block copies its exact source lines. A block selected only in part copies the selected rendered
text, because inline syntax cannot be recovered for half a paragraph, and copying the whole block would copy more than was
selected. Indentation inside code is preserved either way.

**D8. The user picks the default.** Edit > "Copy as Markdown by Default" switches what a plain Copy does; "Copy as Markdown"
(Cmd/Ctrl+Shift+C) and "Copy as Styled Text" always do their own format.

**D8a. The Edit menu's copy variants follow the selection.** "Copy as Markdown" and "Copy as Styled Text" are disabled when the
focused window has nothing selected, like the native Copy. The window reports selection changes (debounced) and regains the
state on focus; the menu is rebuilt only when the answer flips.

**D9. The document gets its own right-click menu.** WebKit's native menu cannot be extended, so inside the document it is
replaced with Copy, Copy as Markdown, Copy as Styled Text and Select All. Cost: Look Up, Translate, Share and Services are not
offered there. Text fields keep the native menu. Do not hide this trade-off.

## 5. Windows

**D10. File > New Window (Cmd/Ctrl+N) opens a start screen,** staggered 28 px down and to the left of the focused window so a
second window is visibly there. If the offset would leave the screen it restarts near the top-right corner.

**D11. Menu actions that act on the current document go to the focused window.** Find, zoom, Reload and the like. Zoom, theme,
wide view and the recent list are shared through local storage, so a change in one window reaches the others. This does **not**
cover opening a different document — see D21.

**D12. One click, one action.** Menu handlers are registered once at startup. Registering them on each menu rebuild runs an
action once per rebuild (one New Window click opened six windows).

**D21. Opening a file follows three rules, in order: already open wins, then where the request came from, then a new window.**
File → Open, Open Recent, a dropped file, and a relative link to a sibling document never silently replace a document that
is not the one being asked for. Reloading the *same* document (an external change, the Reload action) is not "opening a file"
and is unaffected by any of this.

1. **Already open somewhere → focus that window and load the file there, fresh.** Opening a file that is already open in
   another window takes you to it rather than opening a second copy. This is a reload in the sense that it re-reads the file
   (an explicit open should always reflect what's on disk, unlike the Reload action's auto-reload preference, which an
   explicit open ignores), but it is not a "sync my scroll position" reload — treat it as a fresh open of that window.
2. **Not already open, and the request came from inside a window with nothing open yet → load into that window.** Clicking a
   Recent entry on an empty window's own start screen, or File → Open from the menu while that empty window is focused,
   fills the window you're looking at — the owner's correction, 2026-11-30, of the first cut of this rule (which always
   opened a new window, even here). Seeing the request from that window, filling it is the obvious outcome, not spawning a
   second one beside it. This only applies to a request that can be said to come *from* a specific window, which is why it's
   checked in the frontend (`main.ts`'s `openInNewWindow`, against the window's own `currentPath`) rather than added as
   another case in Rust's `open_in_new_window`: the window already knows locally whether it has anything open, so there's no
   reason to make a round trip to ask.
3. **Otherwise → a new window.** Either the request came from a window that already shows something else (the original bug,
   found live on v1.3.0: opening a second document replaced the first instead of opening beside it), or it has no window to
   be "from" at all — a Finder double-click, another app's "Open With"/"Open in External App", `open -a`, or a second
   `Parchment <file>` invocation. These external opens get a new window even over a window that is currently empty: unlike
   an in-app Open, there's no window the request came "from" in rule 2's sense, so rule 2 never applies to them.

A file the OS hands over before any webview exists (a cold launch with a file, or `file_from_args` on Windows/Linux) is an
implementation detail, not a fourth rule: the declared startup window takes it directly rather than racing a second window
into existence, gated on `AppState.started` (set once any window's frontend finishes bootstrapping). Once the app is up, an
external open is rule 3 or rule 1, same as any other. Verified 2026-11-30: a cold launch with one file opens exactly one
window; opening a second file while running opens a second window with the first untouched.

**D13. Closing the last window keeps the app alive on macOS,** which is what keeps recent documents reachable from the Dock;
Cmd+Q still quits. On Windows and Linux closing the last window quits.

## 6. Recents

**D14. Recents are paths only, never contents,** kept in local storage and mirrored to the native Open Recent submenu.

**D15. On macOS the list is also handed to the system** so it appears in the Dock menu. Clicking one arrives as an ordinary
open-file event. An empty list clears the system's list; a non-empty list is only added to (clearing first raced and left the
list empty).

## 7. Releases

**D16. The version lives in four files that must agree** (`package.json`, `tauri.conf.json`, `Cargo.toml`, `Cargo.lock`);
`scripts/check-versions.sh` gates it and the Bump version workflow changes it. The tag build refuses to run on a mismatch.

**D17. Advisory checks gate every PR** (`npm audit`, `cargo audit`, `cargo deny`). A new advisory fails unrelated PRs; fix it with
a lockfile-only commit.

**D19. Every release ships with real release notes — never a bare tag or an empty body.** State what changed in terms a user
feels (what broke, what's new, what to do differently), not a commit-log dump. Users compare the running version against what
GitHub shows as latest to decide whether to update; a tag with no notes leaves them guessing whether a jump is worth it or
even stable. Found 2026-11-30 while tracing why the v1.2.0 update banner's Download button silently did nothing (fixed in
v1.3.0 by #24 — the `opener` capability had no URL scope, so every `open_url` call failed silently, swallowed by a `.catch`):
the release notes format already in use (Downloads table, verification steps, a dated changelog section) is correct and
should stay the template for every release going forward, filled in even for a small patch.

**D20. The macOS bundle sets `bundle.macOS.signingIdentity: "-"` (tauri.conf.json) and must keep doing so.** Rust's linker
already stamps a bare ad-hoc signature on the raw executable at compile time on Apple Silicon (arm64 requires at least that to
run anything at all), but that stamp only covers the binary — nothing then sealed the assembled `.app`'s Resources. The result
was "'Parchment' is damaged and can't be opened" on Apple Silicon (not the softer "unidentified developer" warning the README
describes — that's what unsigned bundles show on Intel, which doesn't mandate signing). `signingIdentity: "-"` makes Tauri's
own bundler deep-sign the finished bundle with a proper ad-hoc identity and a matching Resources seal, which is free (no
Apple account) and is not the same thing as the real paid-certificate signing the `APPLE_*` secrets comment in
`release.yml` refers to — don't conflate removing this with "we don't want to pay for signing."

## 8. Testing and QA include the Dev build

**D18. Before a change is called done, the Dev build is installed next to the release and exercised.** `npm test` proves the
renderer; it does not prove windows, menus, the clipboard, Dock recents or quitting. `Parchment Dev` has its own name and
identifier (`io.parchment.viewer.dev`) so it never touches the real install's settings, recents or single-instance lock.
Build and install steps are in `CONTRIBUTING.md`; the checklist is `docs/manual-qa.md`. A claim that something works on
Windows or Linux needs a run there; CI only compiles them.

See D19 under Releases (above) for the release-notes requirement.

## 9. Appearance

**D22. Every preference with more than two states gets a menu item per state, not a cycle through
one item.** The View menu's theme control was a single "Switch Appearance" item silently cycling
system → light → dark → system, with no indication of which one was active — the owner found this
directly: the OS-following "Auto" mode existed and worked, but wasn't a selectable, visible option,
just the implicit state you'd cycle past with no feedback. Replaced with an "Appearance" submenu:
three checkable items (Auto/Light/Dark), each selectable directly, the active one checked. The
underlying `prefs.setTheme`/`getTheme` were already there; only the menu's presentation was wrong.
A preference like this with 2 states (on/off) is still fine as a single checkable item — this rule
is about anything with 3+.

## 10. Checking a box in the document

**D23. Parchment can write exactly one thing: flipping `[ ]`/`[x]` on a task-list item, and only
when "Allow Checking Boxes" (Edit menu, off by default) is on.** Every other promise in this file
about never touching the document still holds — this is one narrow, explicit exception, not the
start of becoming an editor. The owner asked for checkboxes specifically and said so directly:
"not like a full preview editor."

- The write is a single-line, verify-then-replace operation (`toggle_checkbox` in `lib.rs`): it
  confirms the target line still looks like a checkbox item before touching it, and changes
  nothing else on that line — same indentation, marker style (`-`/`*`/`+`/`1.`), and the rest of
  the text, byte for byte. A line that no longer matches (the file changed underneath the click)
  fails loudly rather than guessing.
- Off by default, unlike every other preference in this file, which defaults to the convenient
  choice. This is the first one that lets Parchment write to a document at all, so the
  conservative default is the deliberate one here.
- Gating happens at click time, not at render time: the checkbox markup itself is never
  `disabled`, whether the preference is on or off — see D11's own reasoning about cycles vs.
  direct state applied one level down, same instinct, different mechanism. An off click calls
  `preventDefault()` on the native toggle before it happens, rather than letting the DOM flip
  and silently failing to persist it.
- The write goes through the same live-reload path external edits already use, with one addition:
  the window that caused the write suppresses the next file-changed notification for ~400ms
  (`lastSelfWriteAt` in `main.ts`) and reloads immediately regardless of the auto-reload
  preference — the user just watched their own click happen, so neither "file changed, reload?"
  nor a silent wait for the general watcher would make sense here, even with auto-reload off.

## 11. Known gaps

- Open With on several files at once opens only the last one.

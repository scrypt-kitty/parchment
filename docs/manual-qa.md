# Manual QA

Most of Parchment is covered by `npm test` and the Rust jobs in CI. This file
lists what is left: behaviour that only appears in a built app, driving a real
webview against a real OS. Run it before tagging a release.

Build and install the **Dev build** first, next to your normal install (own name
and identifier, so it never touches real settings or recents):

```
npx tauri build --bundles app --config '{"productName":"Parchment Dev","identifier":"io.parchment.viewer.dev"}'
cp -R "src-tauri/target/release/bundle/macos/Parchment Dev.app" /Applications/
xattr -dr com.apple.quarantine "/Applications/Parchment Dev.app"
```

QA is run against that install. `npm start` is for quick iteration only: it is not
a bundle, so Dock recents and file associations do not appear. Details are in
`CONTRIBUTING.md`; the decisions behind the behaviour are in `docs/BUSINESS_LOGIC.md`.

## Things CI cannot check at all

CI builds the app on three platforms but never launches it, so nothing below is
exercised by a green pipeline.

### Outbound links

The capability scope is asserted in `test/capabilities.test.mjs`, but only the
static JSON. That the plugin then honours it is not observable without a window.

- [ ] Open a document containing an `https://` link. Click it. **A browser
      opens.** If nothing happens, the opener scope is denying the URL — that is
      the 1.1.0/1.2.0 bug, and it fails silently because every call site ends in
      `.catch(() => undefined)`.
- [ ] Click a `mailto:` link. A mail client opens.
- [ ] Put a non-Markdown sibling file next to a document (say `diagram.png`),
      link to it, click it. It opens in the OS viewer, via a `file://` URL.
- [ ] Link to a sibling `.md` file. It opens **in Parchment**, not the browser.

### The update banner

- [ ] *Check for Updates…* while on an older version. The banner appears.
- [ ] Click **Download**. The releases page opens in a browser. This is the
      exact button that was dead in 1.1.0 and 1.2.0.
- [ ] Click the **✕**. The banner dismisses and does not return for that version.
- [ ] Turn *Check for Updates Automatically* off, restart. No network request is
      made — verify with a proxy or `netstat` if you want to be sure.

### Wide view

- [ ] *View → Wide View* (<kbd>⇧⌘\</kbd> / <kbd>Ctrl+Shift+\</kbd>). The column
      cap drops and the document uses the window width; side padding remains.
- [ ] Toggle it back. The 900px column returns.
- [ ] Restart. The setting survived.
- [ ] Turn it on, then *File → Export as HTML…*. Open the export in a browser —
      it renders wide, matching the window it was exported from.
- [ ] With the table of contents open, wide view still lays out correctly beside
      the sidebar.

### Appearance

- [ ] *View → Appearance* shows a submenu with Auto, Light, and Dark, exactly one
      checked at a time, matching what the window actually shows.
- [ ] Pick Light, then Dark, then Auto. The window follows each choice immediately
      and the checkmark moves with it.
- [ ] With Auto selected, change the OS appearance (System Settings). The window
      follows live, and Auto stays the checked item — it does not silently become
      checked on Light or Dark just because the resolved color changed.
- [ ] Restart with a non-Auto choice selected. It's still selected, and still the
      one checked.

### Checking a box in the document

- [ ] *Edit → Allow Checking Boxes* off (the default): clicking a rendered checkbox does
      nothing at all — it does not even visually flip before reverting.
- [ ] Turn it on. Click an unchecked box: it checks, the document reloads (scroll
      position holds), and the source file on disk now has `[x]` on that exact line
      — nothing else on the line changed.
- [ ] Click a checked box: same, in reverse, back to `[ ]`.
- [ ] With *Reload Automatically* off, toggle a checkbox: no "File changed on disk"
      bar appears afterward — the click's own reload is the only thing you see.
- [ ] Edit the file in another app to remove that checkbox's brackets entirely, then
      click where it used to be before Parchment re-reads it: the write fails with a
      visible message, and the file is not corrupted.
- [ ] Try an ordered-list task item (`1. [ ] like this`) and an indented/nested one —
      both toggle correctly.

### Platform integration

- [ ] Double-click a `.md` file in the file manager — it opens in Parchment.
- [ ] Launch with a path argument: `parchment README.md`.
- [ ] On macOS, "Open With → Parchment" on a file while the app is closed.
- [ ] Drag a file onto the window.
- [ ] Print (<kbd>⌘P</kbd>) — the preview shows the document at full width with
      no chrome, no copy buttons.

### Live reload

- [ ] Open a document, edit it in another editor, save. The view updates, scroll
      position holds, a brief notice appears.
- [ ] Repeat with an editor that writes-then-renames (vim, VS Code). Still works
      — this is the case the watcher watches the parent directory to catch.
- [ ] *View → Reload Automatically* off: a "File changed on disk" bar appears
      instead and the document does not move until Reload is clicked.

### Copying

- [ ] Select a heading, a paragraph and a code block, then Cmd/Ctrl+C and paste
      into Notes or Mail: formatting survives, with no `#` glyph and no "Copy".
- [ ] Paste the same copy into a terminal: clean plain text, no Markdown syntax.
- [ ] *Edit → Copy as Markdown* (Cmd/Ctrl+Shift+C) then paste into a plain-text
      editor: the original source, `**bold**` and fences included.
- [ ] *Edit → Copy as Markdown by Default* on: a plain Cmd/Ctrl+C and the
      right-click Copy now paste Markdown. *Copy as Styled Text* still pastes
      formatted.
- [ ] With nothing selected, *Edit → Copy as Markdown* and *Copy as Styled Text* are greyed out;
      select text and they enable. Switch to a window with no selection: greyed again.
      With text selected in one window, let a file change on disk in another (auto-reload):
      the menu must not go grey. Close a window that has a selection: greyed again.
- [ ] Select All then copy: whole source in Markdown mode, whole document in styled.
- [ ] Copy inside the find box is unaffected.

### Windows and the Dock

- [ ] *File → New Window* (Cmd/Ctrl+N) opens a second window on the start screen
      with the recent list. Opening a file in it leaves the first window alone.
- [ ] With a document already open, *File → Open*, *Open Recent*, a relative link to
      a sibling Markdown file, and a dropped file each open in a brand-new window —
      none of them replace what the current window is showing.
- [ ] With an *empty* window focused (its own start screen), clicking a Recent entry
      or using *File → Open* loads into that same window instead of opening another.
- [ ] Open a file that's already open in another window (Open Recent, or double-click
      it again in Finder): focuses the existing window instead of opening a duplicate.
- [ ] Double-click a second `.md` file in Finder (or `open -a Parchment file.md`,
      or "Open in External App" from another editor) while Parchment is already
      running: it always gets its own window — even if the currently focused window
      is empty — never the one you already have open. A cold launch with one file
      still opens exactly one window (no stray empty one).
- [ ] Menu actions (Find, zoom, Reload) affect only the focused window.
- [ ] Edit a file open in window A: only window A reloads. Images next to each
      document still load in their own window.
- [ ] Change theme or zoom in one window: the other follows.
- [ ] Windows and Linux: closing one of two windows keeps the app; closing the
      last quits.
- [ ] macOS: right-click the Dock icon. Recently opened files are listed, newest
      first, and choosing one opens it. *Clear Menu* empties the Dock list too.
- [ ] macOS: close every window; the app stays in the Dock. Then Cmd+Q from the menu
      actually quits it (an explicit quit must not be swallowed by the keep-alive).
- [ ] macOS: close every window, click the Dock icon. A new window opens.
      (Recents in the Dock need the bundled `.app`; the raw dev binary has no
      document types.)

## After a release

- [ ] `gh attestation verify <asset> --repo scrypt-kitty/parchment` resolves.
- [ ] The winget manifest's `InstallerSha256` matches the published
      `SHA256SUMS`. `packaging/README.md` covers the update flow.

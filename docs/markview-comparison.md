# What should Parchment take from markview?

**Decision: one real fix, one cheap addition, two tracked-but-not-committed ideas, one explicit
non-goal.** Compared 2026-11-30 against [szdytom/markview](https://github.com/szdytom/markview),
a similar-purpose Markdown reader, after it came up as a reference point.

## The comparison isn't apples to apples, and that matters

markview is a native `wgpu`-rendered app with its own CommonMark parser, layout engine, and
renderer as separate crates (`markview-layout`, `markview-render`, `markview-commonmark`, …) —
a from-scratch typesetting engine, not a webview wrapper. That's how it gets ~100ms startup and
~50MB RSS against Electron-class readers at 1-3s and 700MB+. Parchment is a Tauri + WebView app
by design (see `rendering-engine-comparison.md` for the adjacent decision to keep the JS
rendering pipeline rather than move it into the Rust core) — chasing markview's performance
profile would mean rewriting Parchment as a different kind of project, not improving this one.
**Not recommended, and not on this list below for that reason.**

## 1. Fix: local-file-open has no confirmation (security)

markview's README states: *"links that could launch a local program ask for your
confirmation."* Parchment's equivalent path doesn't do this.

- `src-tauri/capabilities/default.json` allows the `opener` plugin on `file://*` with no scope
  restriction beyond the scheme.
- `main.ts`'s relative-link handler calls `openUrl('file://${relative}')` for any non-Markdown
  sibling file with no confirmation at all.

A `.md` shared alongside a `run_me.command` or `.exe`, with an innocuous-looking link to it,
launches that file on click — no dialog, no warning. **Status: not yet fixed.** Fix shape: a
native confirm dialog (`tauri-plugin-dialog`'s `ask`) before opening a non-Markdown local file
link, or narrow the capability's scope to exclude executable extensions.

## 2. Add: `THIRD_PARTY.md`

markview ships one, listing every bundled dependency's license. Parchment bundles a comparable
tree (Tauri plus the npm/cargo dependencies `src-tauri/deny.toml` already license-checks in CI)
and has no equivalent notices file. Cheap, mechanical, standard practice for a distributed
GPL-3.0-or-later binary that bundles MIT/Apache/BSD dependencies. **Status: not started.**

## 3. Idea, not committed: PDF export

markview does native PDF export preserving paragraphs, math, and highlighted code with real
page breaks. Parchment only has Export-as-HTML. A real feature gap, but a large one — this is
a roadmap idea, not a near-term task.

## 4. Reinforces an existing backlog item, doesn't create a new one

markview ships via winget, Scoop, AUR, Homebrew, and `cargo install` all at once. Parchment's
own backlog already has "submit winget packaging" sitting unaddressed — this is evidence it's
worth doing, not a new idea on top of it.

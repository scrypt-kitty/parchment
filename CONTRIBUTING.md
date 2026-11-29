# Contributing

Thanks for looking. This is a small, deliberately boring program, and the goal
is to keep it that way.

## Getting set up

Requires [Node 20.19+ or 22+](https://nodejs.org) and [Rust](https://rustup.rs).
On Linux you also need `libwebkit2gtk-4.1-dev` and `libgtk-3-dev`.

```sh
npm install
npm start          # run the app in development
npm run validate   # everything CI will check
```

`npm run validate` runs the renderer tests with coverage thresholds, the
TypeScript type check, `cargo fmt --check`, and `cargo clippy -D warnings`. If
it passes locally, CI should agree. If it does not, that is a bug in the setup
and worth reporting on its own.

## Testing and QA include installing the Dev build

`npm run validate` does not prove the app: windows, menus, the clipboard, Dock
recents and quitting only show up in a real bundle. Before a change is called
done, install the Dev build next to your normal install and exercise it. It has
its own name and identifier, so it never touches your real settings or recents.

```sh
. ~/.cargo/env                      # if cargo is not on your PATH
npx tauri build --bundles app --config '{"productName":"Parchment Dev","identifier":"io.parchment.viewer.dev"}'
cp -R "src-tauri/target/release/bundle/macos/Parchment Dev.app" /Applications/
xattr -dr com.apple.quarantine "/Applications/Parchment Dev.app"
```

Then work through the relevant sections of [`docs/manual-qa.md`](docs/manual-qa.md).
`npm start` is fine for quick iteration but is not a bundle, so it has no Dock
recents or file associations. Delete the Dev app once the release it was testing
has shipped. The product decisions behind the behaviour are in
[`docs/BUSINESS_LOGIC.md`](docs/BUSINESS_LOGIC.md).

To eyeball a rendering change without launching the app:

```sh
node preview.mjs path/to/doc.md preview.html --dark
```

## Where things live

| Layer | What it does |
|---|---|
| `src-tauri/src/lib.rs` | Commands, state, file-open plumbing |
| `src-tauri/src/menu.rs` | Native menu; forwards ids to the webview |
| `src-tauri/src/watcher.rs` | Live reload; watches the parent directory so an atomic-rename save is not missed |
| `src-tauri/src/assets.rs` | The `mdasset://` scheme |
| `src/render.ts` | markdown-it → highlight.js → DOMPurify → path resolution |
| `src/main.ts` | Menu events, drag-drop, links, export |
| `src/toc.ts`, `src/find.ts`, `src/prefs.ts` | Sidebar, search, preferences |

All rendering happens in the webview; all file and OS access happens in Rust.
The two talk over three commands and four events. Keeping that boundary narrow
is the main architectural constraint — if a change widens it, say so in the PR
and explain why it has to.

## Tests

The renderer is the part that handles untrusted input, so it is the part with
tests. `test/render.test.mjs` runs `src/render.ts` against jsdom — Node strips
the types on import, so there is no build step and coverage maps onto the real
source.

Coverage thresholds are enforced at 95% lines, 95% functions, 80% branches.

`test/capabilities.test.mjs` asserts the Tauri capability against the call
sites in `src/`. That file is JSON read by Rust, so a mistake in it is invisible
to both the TypeScript suite and `cargo`; the one that shipped in 1.1.0 left the
opener with an empty URL scope and made every outbound link a silent dead click.
Adding a scheme to the link handler without scoping it fails there.

Neither suite launches the app. `docs/manual-qa.md` lists what only a built
window can show — outbound links, the update banner, file associations — and is
worth a pass before tagging a release.

**Any change to sanitization needs a test.** That code is the boundary between a
document someone sent you and script running on your machine. The existing
sanitization tests are the model to follow.

There is a hand-rolled test runner at the bottom of the test file rather than
`node:test`. That is deliberate, and the reason is in the comment: `node:test`
silently dropped suites registered after a top-level `await` on some Node
versions, running four of the tests while reporting success. The custom runner
prints its own totals, so a silent drop is visible.

## Dependencies

Be reluctant. Eighteen npm packages ship inside the released binary and every
one of them parses or sanitizes untrusted input; the rest of the tree is
build-time only. A new runtime dependency needs a justification in the PR. A new
dev dependency needs a reason too, just a smaller one.

Dependabot proposes updates weekly. Patch and minor bumps auto-merge once CI
passes; major bumps wait for a human.

Rust dependencies are additionally checked by `cargo deny`, configured in
`src-tauri/deny.toml`: permissive licences only, crates.io only, no git
dependencies.

## Pull requests

- One change per PR.
- Match the surrounding style. Comments explain *why*, not *what* — the code
  already says what.
- Note anything you could not verify. "Tested on macOS, not on Windows" is
  useful; silence is not.

## Releasing

The version appears in four files that must agree. Don't edit them by hand —
run the **Bump version** workflow from the Actions tab, which applies the bump
everywhere and opens a PR.

If the generated PR shows no checks, close and reopen it once. GitHub refuses
to trigger workflows from events created by `GITHUB_TOKEN`, so a PR the bot
opened starts with none — reopening it is a human event and starts them. Adding
a `RELEASE_TOKEN` secret avoids the dance entirely.

Once that PR is merged:

```sh
git checkout main && git pull
git tag -a v1.2.3 -m "Parchment 1.2.3"
git push origin v1.2.3
```

The tag triggers the release build for macOS (Apple Silicon and Intel), Windows,
and Linux. It refuses to build if the tag and the committed version disagree, so
a mismatched tag fails loudly instead of producing installers whose metadata
contradicts the release they sit under.

`scripts/check-versions.sh` runs the same check locally.

## Licensing of contributions

The project is GPL-3.0-or-later. By opening a pull request you agree your
contribution ships under that licence.

## Reporting security issues

Do not open a public issue. See [SECURITY.md](SECURITY.md).

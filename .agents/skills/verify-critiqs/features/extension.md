# Chrome extension: Critiqs on the page

The Critiqs extension (`packages/extension`) draws Critiqs's own interface (toolbar, comment box, thread window,
sidebar, Mockup mode) on any page a reviewer opens, as an install draws it, with nothing installed in the
prototype. The extension's worker holds the sign-in; the page shows a sign-in card and the project steps first.

## Sub-features

- `on-page`: click the icon on a page, sign in on the card, start a site or add it to a project.
- `comment`: comment on an element of the page, as installed.
- `access`: the project panel's "Who has access" card, in the sidebar on the page.

## How to get to it (user POV)

Load the built extension (not yet in the Chrome Web Store), open a site, click the Critiqs icon.

## Driving it with walk.sh

Not driven by `walk.sh`. The repository has its own real-Chrome acceptance run, `bun run check:acceptance` in
`packages/extension` (cases A1 to A13 by number; the person's cases are in `packages/extension/MANUAL_TEST.md`).
Run that against this instance instead of writing a second one: set `CRITIQS_BACKEND=http://127.0.0.1:<BASE>`,
`CHROME_PATH` to `chrome_path` from `scripts/env.sh`, `PLAYWRIGHT_CORE` to
`~/.cache/verify-critiqs/tools/node_modules/playwright-core`, `CRITIQS_EVIDENCE_DIR` to your evidence folder,
and fixed ports with `CRITIQS_SITES_PORT` and `CRITIQS_DEVTOOLS_PORT`. Build `packages/critiqs` first for the
page with Critiqs installed. Read the extension README's Checks section first.

## Gotchas

- The extension must be loaded into Chromium (`--load-extension`), with the sandbox off where AppArmor blocks
  Chromium's user-namespace sandbox.
- The development extension ID must be in the deployment's allowed list (`CRITIQS_EXTENSION_IDS`), and the
  instance needs `CRITIQS_WEB_URL` for the website's thread links (A6.1).
- Critiqs draws into a closed shadow root: read it only from the content script's world, as the run's kit does.

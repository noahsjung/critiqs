# Critiqs for Chrome

The Critiqs extension lets a reviewer comment on any page they can open,
including logged-in apps, `localhost`, and VPN-only staging, without the team
installing anything. It runs in Chromium browsers (Chrome, Edge, Brave, Arc).
This workspace is private: it isn't published to npm. It ships through the
Chrome Web Store (see [Publishing](#publishing-to-the-chrome-web-store)).

## How it works

Critiqs draws its own interface on the page you review: the same toolbar,
Comment mode, comment box and thread window beside the element, sidebar and
Mockup mode a team gets by installing the Critiqs package, here added by the
extension instead.

- **No site access at install.** The extension asks only for `activeTab`,
  `scripting`, and `storage`. Every site is optional and asked for one at a
  time.
- **Clicking the icon** (or Alt+Shift+C) runs the worker's `action.onClicked`,
  which adds Critiqs to the page as a content script (`overlay.js`). Chrome
  grants the page to the extension for that click (`activeTab`) and keeps the
  grant while the tab stays on the site. Clicking again hides Critiqs; once
  more shows it as it was.
- **Signed out**, Critiqs shows its toolbar on the page and, above it, the
  sign-in card: the extension's own sign-in page, `signin.html`, framed
  exactly where the card sits, which asks for an email, the code sent to it,
  and a name on a first sign-in, with no popup. The page can't hear or read
  what you type there, or reach the frame. Only that frame, or the Critiqs window when it shows the sign-in, may
  ask the worker to sign in; the worker accepts the frame only from the frame
  document it issued a one-time address for in that tab, and the window only
  in the window it opened. If something makes the frame show another page, the card comes down at
  once and says **Sign-in interrupted**; if something on the page covers the
  card, it says so above it and offers **Sign in in a window**. Then it finds
  the page's project by its origin among the projects the reviewer can reach:
  the project, a choice between several, or **Start reviewing this site** and
  **Add to a project**. Then it shows Critiqs's own interface for that project,
  drawn in a closed shadow root on a plain element, which the page's code
  can't open.
- **Keys and tokens are entered in the Critiqs window,** never on the page.
  **Use your own API key** in Your AI or in Tags and AI, a saved key's row, and
  a tracker's token page in Your trackers open the Critiqs window
  (`secrets.html`): a popup window of the extension's own, which no page can
  open or reach. The dialog on the page says **Finish in the Critiqs window**
  until the person saves or closes it, then shows the saved key or the
  connected tracker by itself. There is one Critiqs window: the same row again
  brings it forward, another key row shows that screen in it. Everything else
  in those dialogs stays on the page, as installed: Critiqs AI, models, Remove
  key, Disconnect, and connecting a tracker by its own sign-in window.
- **The worker holds the sign-in.** Sign-in, the refresh token, renewals, the
  project lookup (from Chrome's own address for the tab, never from the page)
  and screenshots run in the extension's worker. The page gets 15-minute
  access tokens by message and keeps the live connection to Critiqs itself, so
  new comments arrive while Chrome stops the worker. The worker closes
  extension storage to content scripts at every start, before anything else.
- **When a sign-in ends, every open tab shows the sign-in card,** at a time
  that depends on how it ended. When the session reaches its own end, within
  seconds: each tab knows when that is and asks the worker then. Signed out on
  this browser, the card shows at once. Ended from elsewhere (signed out on
  another device, or ended by Critiqs), a tab shows it when it next renews its
  token, at most the token's lifetime: 15 minutes on Critiqs Cloud. A request
  the service refuses before then makes the tab renew at once. A comment being
  written comes back, with C, when the same reviewer signs in again in that
  tab, and never for anyone else; it is kept only while the page stays loaded.
- **When Critiqs can't reach its service** (offline, the service failing or
  limiting requests, its settings not loading, or something in the way, such as
  a company proxy, answering instead of it), Critiqs keeps the sign-in and
  never asks to sign in again for it. Only Critiqs's own answer that the
  session has ended signs the person out. The page says "Critiqs can't reach
  its service. Trying again." once it next needs the worker or the settings:
  when it next renews its token, at most the token's lifetime, when the worker
  has to read its settings again, or when the page draws Critiqs again (after
  coming back from a fault, or a reload) and reads the settings itself. Until
  then the page keeps showing what it showed, and a comment sent meanwhile
  shows "Saving…" and saves once the service is back. While the words show,
  the page tries again by itself: every 5 seconds, every 30 seconds after a
  minute, or as long as a rate limit asks, at most 2 minutes.
- **Screenshots** use `chrome.tabs.captureVisibleTab`, which Chrome allows
  after the click on the icon on that page, so frames, canvases and video show
  as on screen. Critiqs's own toolbar and windows aren't in them.
- **After a reload** Critiqs comes back by itself, unless it was hidden. On
  another site in the tab it needs a click there, and again when the tab comes
  back to the first site, since Chrome's grant ended. A page Chrome brings back
  with Back or Forward (from its back-forward cache) still holds the Critiqs it
  had, which then leaves; text the person hadn't sent is shown as it goes. On a
  site whose comments show automatically, it stays.
- **Show comments here automatically**, in the account menu behind your
  picture on the toolbar, opens a small card with **Allow Critiqs on this
  site**: an extension page framed in it, since Chrome asks for a site only
  from one (`allow.html`, which, like `signin.html`, is web-accessible only at
  an address Chrome changes each session). Chrome asks for that one site; then
  Critiqs shows on its pages with no click. Choosing the item again turns it
  off, with no prompt. The site's script is registered for one browser session
  at a time, and the worker registers it again at its first start in the next,
  after closing storage, so no Critiqs script ever runs before that lock.
- **Pages Chrome protects** (`chrome://` pages, the Chrome Web Store, the PDF
  viewer): the icon's badge shows `!` and its popup says **Critiqs can't open
  here**.
- **Sites with Critiqs installed** get nothing from the extension; the icon's
  badge shows ✓ and its title says **Built in**.
- **Critiqs's website asks whether the extension is here**, to offer it only
  to people without it. The manifest's `externally_connectable` lists only
  Critiqs Cloud's website (`https://critiqs.app`), so other extensions can't
  message the extension, and Chrome passes on messages only from pages on that
  host (on any port). The worker answers only a sender whose origin is exactly
  one the manifest lists, and only `{ type: "critiqs:presence" }`, with
  `{ present: true, version }`: nothing about the session, the person, or
  sites. The website's side is `apps/web/src/extension.ts`.
- **Sharing a comment:** **⋯ → Copy link** in a comment copies its page on
  Critiqs's website (`<website>/t/<key>`) where the deployment has one, as on
  Critiqs Cloud. That page opens for people without the extension once they
  sign in. Without a website, the link is the page's own address with the
  comment in it (`?critiqs=`), which Critiqs opens once it is on that page.
- **When the extension updates or reloads**, Critiqs on open pages says so and
  removes itself; the next click starts the new version.
- **What the page can see:** Critiqs draws inside the page you review. That
  page can read what Critiqs shows on it (comments, names, email addresses),
  most easily anything you click or select, and can see what you type or
  paste into Critiqs's comments and other fields there. Not the sign-in or a
  key: you sign in in `signin.html`, an extension page framed in Critiqs's
  card, which the page can't read or hear, and you enter API keys and tracker
  tokens only in the Critiqs window, the extension's own. Critiqs keeps its
  interface in a closed root, ignores
  clicks and keys the page makes up, keeps its text unselectable when you are
  not selecting it, and keeps its fields to what you entered, as
  hardening against the simple ways, not a guarantee. The page can't read your
  sign-in, call Critiqs as you, or reach projects that don't list its site.
  But it is the page's own document: it can cover or move what you see there
  and so steer a click. Don't review a site you think is trying to trick you.

| File | Runs in |
| --- | --- |
| `src/worker.ts`, `src/overlay-router.ts` | The background service worker: the icon, the sign-in, the project lookup, screenshots |
| `src/overlay.tsx`, `src/overlay/` | The page, as a content script: Critiqs's interface, the frame the sign-in card is drawn in, and the project steps |
| `src/overlay-protocol.ts` | The messages between the two |
| `src/signin.tsx`, `src/signin/`, `static/signin.html` | The sign-in page, framed in Critiqs's card on the page |
| `src/card-protocol.ts`, `src/sign-in-cards.ts` | The sign-in frame's messages and ports, and the worker's keeper of each tab's frame |
| `src/secrets.tsx`, `static/secrets.html` | The Critiqs window, where keys and tokens are entered (and the sign-in, when something covers the card) |
| `src/window-protocol.ts`, `src/secrets-window.ts` | The window's messages, and the worker's keeper of the one window |
| `src/allow.ts`, `static/allow.html` | The frame in Critiqs's card that asks Chrome for a site |
| `src/notice.ts`, `static/notice.html` | The icon's popup on pages Chrome protects |

## Build and load it unpacked

```sh
bun run build                                        # Critiqs Cloud
CRITIQS_BACKEND=http://127.0.0.1:3210 bun run build  # a local Convex deployment
```

A local website asks a build that names it: `CRITIQS_WEBSITE` takes exact
origins, HTTPS or HTTP on this computer, separated by commas, such as
`CRITIQS_WEBSITE=http://127.0.0.1:5173`. The website asks the development ID
below when it runs against another backend than Critiqs Cloud; set
`VITE_CRITIQS_EXTENSION_ID` there to ask another.

Then open `chrome://extensions`, turn on **Developer mode**, choose **Load
unpacked**, and pick `packages/extension/dist`. Pin Critiqs to the toolbar
from the puzzle-piece menu.

The manifest's `key` gives the development build a stable ID:
`pfdpnmmiemejphfghkalofichdcoandg`. The sign-in service accepts the
extension only when its deployment lists that ID:

```sh
bunx convex env set CRITIQS_EXTENSION_IDS pfdpnmmiemejphfghkalofichdcoandg
```

List the development ID only on local and development deployments: its key
is in this repository, so anyone can load an extension with that ID.

Every build takes the Critiqs packages' shared version from the `critiqs`
package (`packages/critiqs/package.json`), which each release moves. Nothing
in this folder holds a version.

A public page under review against a Convex deployment on your own computer
(`127.0.0.1`) needs Chrome's local network prompt answered with **Allow**:
Chrome's Local Network Access blocks a public page's requests to this
computer, Critiqs's included, until then. Critiqs Cloud and other hosted
deployments are public addresses, so this never applies to them.

### Trying a build against Critiqs Cloud

Critiqs Cloud accepts only the extension IDs it lists. Until the Chrome Web
Store's ID exists, Cloud lists one more for trying unpacked builds. The
operator keeps the public key that gives that ID with Cloud's settings; it
isn't in this repository, since anyone with the key can load an extension
with that ID. Build with it, and load `dist` unpacked:

```sh
CRITIQS_EXTENSION_KEY='<public key, base64, one line>' bun run build
```

Chrome shows the ID in `chrome://extensions`; it is the one Cloud lists.

## Publishing to the Chrome Web Store

```sh
bun run package
```

builds the store's version (Critiqs Cloud, no development `key`) and zips it
as `release/critiqs-extension-<version>.zip`, with the manifest at the zip's
root. The same files give the same zip, byte for byte. It prints the files it
holds.

Publishing is by hand, by the account that owns the listing: upload the zip
in the Chrome Web Store's developer dashboard and fill in the listing, the
permission justifications, and the data use from
[store/listing.md](store/listing.md). That file also lists what the first
upload needs, such as the privacy policy's address.

The store assigns the published extension its own ID, a fixed 32-letter ID
shown in the dashboard once the item is created. Until Critiqs Cloud lists it,
the published extension's sign-in is refused. Once it exists, the operator
sets it once on the Cloud deployment, in place of the development ID:

```sh
bunx convex env set CRITIQS_EXTENSION_IDS <store ID> --prod
```

Critiqs Cloud's website asks the published extension whether it is here
only once the website's build sets `VITE_CRITIQS_EXTENSION_ID` to that ID;
until then it takes the extension as absent. A store version without
`externally_connectable` doesn't answer, so Cloud users get the answer only
once the listing is republished with this manifest.

Only Critiqs Cloud lists the store's ID. The published extension can reach
no other deployment: the store's build has Cloud's address built in and
refuses `CRITIQS_BACKEND`, so listing its ID elsewhere does nothing. A team
that runs its own Convex deployment builds the extension for it
(`CRITIQS_BACKEND=<its address> bun run build`), loads that build unpacked,
and lists that build's ID there: the development ID, with the caution above.
`CRITIQS_EXTENSION_IDS` takes several IDs separated by commas or spaces.

## Checks

```sh
bun run test             # unit tests, with a fake chrome API
bun run typecheck
bun run check:acceptance # every acceptance case a script can drive (below)
bun run check:checklist  # A1 to A7, A9, A10 in real Chrome
bun run check:overlay    # A8, A11, A12 in real Chrome
bun run check:documents  # A13
```

`check:acceptance` runs every case of the acceptance contract for Critiqs on
the page that a script can drive, each named by its number: `check:checklist`
(A1 to A7, A9, A10), `check:overlay` (A8, A11, A12: the strict and hostile
pages, the token hunt, storage closed to the content script, also after the
whole browser restarts, made-up events, the worker stopped while a second
reviewer comments, bundle size and click-to-toolbar timing) and
`check:documents` (A13). The Chrome checks load the real build (no test
hooks, no site access at install) in Chrome for Testing; only the browser
restart case (A8.9) adds a test build (`CRITIQS_TEST=1`), which is granted the
run's sites at install, since a script can't answer Chrome's prompt for one. Chrome DevTools' `Extensions.triggerAction` runs the extension's
action the way the toolbar icon does, so Chrome grants the page for that
click (`activeTab`). Critiqs draws into a closed shadow root, so the run reads
it only through the content script's own world (DevTools `Runtime.evaluate`
in the extension's isolated world, with `chrome.dom.openOrClosedShadowRoot`),
and acts only with the real mouse and keyboard. Each writes `results.md`, with
pass, fail, "not run" or "not automatable" and the reason for every case, and a
screenshot per case, to `CRITIQS_EVIDENCE_DIR`. They need `CRITIQS_BACKEND`, a
local Convex deployment with development sign-in (`bun run setup:local` in
`packages/backend`) and `CRITIQS_EXTENSION_IDS` set, and the `critiqs`
package built (`bun run build` in `packages/critiqs`) for the page with
Critiqs installed. `CHROME_PATH` defaults to the newest Chromium Playwright
installed; branded Chrome no longer loads unpacked extensions from the command
line. `CRITIQS_EXTENSION_DIR` runs them against an extension built elsewhere;
`CRITIQS_CASES` picks cases (`A4.3,A8`). Opt-in: `CRITIQS_LIVE_MINUTES=17`
for the 10- and 17-minute idle runs (A11.2, A11.3), `CRITIQS_REAL_SITES=1`
for github.com and accounts.google.com (A8.2).

What they can't do: answer Chrome's own prompt for a site's access, or press
Chrome's keyboard shortcut. Those cases are in [the manual test](MANUAL_TEST.md).

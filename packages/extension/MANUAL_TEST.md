# Manual test in real Chrome

`bun run check:acceptance` runs every acceptance case a script can drive in
Chrome for Testing and reports each one by its number (see the
[README](README.md#checks)). Three cases need a person, because a script can't
press Chrome's own keyboard shortcuts or answer Chrome's own permission
prompt. They take about five minutes. Two more, for sign-in and the Critiqs
window, are at the end.

## Before you start

1. Build for the backend to test against. For Critiqs Cloud: `bun run build`
   in `packages/extension`. For a local backend:
   `CRITIQS_BACKEND=http://127.0.0.1:<port> bun run build`.
2. Make sure that backend lists the extension ID
   `pfdpnmmiemejphfghkalofichdcoandg` in `CRITIQS_EXTENSION_IDS`.
3. In Chrome, open `chrome://extensions`, turn on **Developer mode**, choose
   **Load unpacked**, and pick `packages/extension/dist`.
4. Pin Critiqs to the toolbar (puzzle-piece menu → pin).
5. Pick a page to review that a project of yours lists, and sign in to
   Critiqs on it once (click the Critiqs icon and follow the card).

Page address: ________________

## Steps

| Case | Do | Expect | Result |
| --- | --- | --- | --- |
| A1.4 | Open the page in a new tab. Don't click anything. Press **Alt+Shift+C** (on a Mac, **Option+Shift+C**). If nothing happens, check `chrome://extensions/shortcuts`: Critiqs's shortcut may be unassigned, so assign it and try again. | Exactly what clicking the Critiqs icon does: Critiqs's toolbar appears at the bottom of the page. Pressing it again hides Critiqs; once more shows it again. | |
| A7.5 | With Critiqs showing on the page, open the menu behind your picture on the toolbar and choose **Show comments here automatically: Off**. A card appears above the toolbar; choose **Allow Critiqs on this site** in it. | Chrome asks whether Critiqs may read and change this one site (it names the site). Choose **Allow**. The card closes, and the menu says **Show comments here automatically: On**. | |
| A7.5 | Open the same page in a new tab. Don't click the icon. | Critiqs's toolbar and the comment pins appear by themselves within 3 seconds. | |
| A7.6 | In that new tab, choose **Show comments here automatically: On** in the menu to turn it off. Reload the tab. | Nothing of Critiqs appears until you click the Critiqs icon. Chrome doesn't ask anything. | |
| A7.6 | Open `chrome://extensions`, find Critiqs, choose **Details**, and look at **Site access**. | The page's site is no longer listed. | |

## Sign-in and the Critiqs window (tier 2)

Sign-in is drawn in its own frame (`CRITIQS_CASES=T bun run check:acceptance`
runs the rest of its cases). One case needs a person: Chrome's saved addresses
and a password manager live in your own Chrome profile. T4.6, the Critiqs
window where keys are entered, comes with the change that adds that window;
skip it on a build without it. Use your everyday Chrome profile, with the
build loaded as above. For T1.6, sign out first (menu behind your picture →
**Sign out**). About five minutes.

| Case | Do | Expect | Result |
| --- | --- | --- | --- |
| T1.6 | Signed out, click the Critiqs icon on the page. Click the **Email** field in the sign-in card. | Chrome offers the email addresses it saved for you under the field, as it does on other sites. Choosing one fills the field. | |
| T1.6 | If you use 1Password, Bitwarden or another password manager, look at the **Email** field, then copy your email from the manager's own window and paste it into the field. | Write down whether the manager's icon shows in the field and whether its fill works. Expected: its icon doesn't show inside the card; copying and pasting from the manager works. | |
| T4.6 | Signed in, open **Your AI…** from the menu behind your picture and choose **Use your own API key**. | A separate window of about 480 × 640 opens over the tab, fully on screen. Its title bar or address shows the Critiqs extension (not the site you were on). The page's dialog says "Finish in the Critiqs window." Close the window. | |
| T4.6 | Make the browser window narrow (about half the screen), and if you can, set the display to 1280 × 720. Do the step above again. | The Critiqs window still opens fully on screen, not cut off at any edge. Close it. | |
| T4.6 | On a Mac only: put the tab in full screen (**View → Enter Full Screen**) and do the step above again. | Write down where the window opens: over the full-screen tab, or in another desktop space. | |

Write down any case whose result differs, with a screenshot of the page.

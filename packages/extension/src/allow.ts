import { chromeApi } from "./chrome.ts";
import { pageOrigin } from "./lookup.ts";
import { showAutomatically } from "./site-access.ts";

// "Show comments here automatically", turned on: an extension page framed
// inside Critiqs's card on the reviewed page, since Chrome asks for a site's
// access only from an extension page, straight from the person's click. The
// site is the page this frame is in, as Chrome reports it
// (`location.ancestorOrigins`), never anything in this page's address, so a
// page that frames it can only ever ask for itself. When it works, the worker
// tells the page, which shows the setting as on.

// Only straight inside a tab's top page, where Critiqs draws its card: framed deeper, the site asked for wouldn't be the tab's.
const ancestors = location.ancestorOrigins;
const site = ancestors?.length === 1 ? pageOrigin(ancestors[0]) : null;
const button = document.getElementById("allow") as HTMLButtonElement;
const status = document.getElementById("status")!;
if (site === null || window.parent === window || window.parent !== window.top) {
  button.disabled = true;
  status.textContent = "Open this from Critiqs on a web page.";
} else {
  button.addEventListener("click", () => {
    button.disabled = true;
    status.textContent = "";
    void showAutomatically(chromeApi(), site).then(
      (on) => {
        button.disabled = on;
        status.textContent = on ? "Critiqs now shows on this site by itself." : "Chrome didn't allow Critiqs on this site.";
      },
      () => {
        button.disabled = false;
        status.textContent = "Chrome didn't allow Critiqs on this site.";
      },
    );
  });
}

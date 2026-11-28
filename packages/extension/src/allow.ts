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

const site = pageOrigin(location.ancestorOrigins?.[0]);
const button = document.getElementById("allow") as HTMLButtonElement;
const status = document.getElementById("status")!;
if (site === null || window.parent === window) {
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

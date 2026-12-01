import { type MouseEvent, type ReactNode, useContext, useRef, useState } from "react";
import { copy } from "../copy.ts";
import { useExtensionPresence } from "../extension.ts";
import { Dialog, DialogHeader } from "../shared.ts";
import { ReviewHostContext } from "./ReviewPage.tsx";
import { EXTENSION_GUIDE, projectSetupUrl } from "./Ways.tsx";
import { useInertBehind } from "./Workspace.tsx";

// Opening one of a project's sites live, in a new tab, where people browse
// and comment through installed Critiqs or the extension. Where neither is
// known to be there, a small dialog says what Critiqs needs first.

/** A live page to open: its address, and whether Critiqs is installed on its site. */
export interface LiveTarget {
  url: URL;
  installed: boolean;
}

/** What opening live pages gives a page: a link's props, an open for menu items, and the dialog to draw. */
export interface OpenSite {
  /** Props for an `<a>` that opens `target` in a new tab, or the dialog first when Critiqs may not be there. */
  link(target: LiveTarget): { href: string; target: "_blank"; rel: string; onClick: (event: MouseEvent<HTMLAnchorElement>) => void };
  /** Opens `target`, or the dialog first; call it from a click or a key press, so the browser allows the new tab. */
  open(target: LiveTarget): void;
  dialog: ReactNode;
}

const NEW_TAB = "noopener noreferrer";

/**
 * Opens live pages of `projectId`'s sites. A site with Critiqs installed, or
 * a browser with the extension, opens at once; otherwise (the extension's
 * presence unknown counts as absent) a dialog offers the extension, the
 * project's setup page for its owners (`isOwner`), and Open site anyway.
 */
export function useOpenSite(projectId: string, isOwner: boolean): OpenSite {
  const presence = useExtensionPresence();
  const [asking, setAsking] = useState<URL | null>(null);
  const direct = (target: LiveTarget) => target.installed || presence === "present";
  return {
    link: (target) => ({
      href: target.url.href,
      target: "_blank",
      rel: NEW_TAB,
      onClick: (event) => {
        if (direct(target)) return;
        event.preventDefault();
        setAsking(target.url);
      },
    }),
    open: (target) => {
      if (direct(target)) window.open(target.url.href, "_blank", NEW_TAB);
      else setAsking(target.url);
    },
    dialog: asking === null ? null : <SetupDialog url={asking} setupUrl={isOwner ? projectSetupUrl(projectId) : null} onClose={() => setAsking(null)} />,
  };
}

/**
 * "Comment on <host>": Critiqs needs to be on the page. Get the extension
 * (the page's one primary action), Install on the site for owners (`setupUrl`),
 * and, quieter, under them, Open site anyway.
 */
function SetupDialog({ url, setupUrl, onClose }: { url: URL; setupUrl: string | null; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null);
  const extensionUrl = useContext(ReviewHostContext)?.extensionUrl ?? EXTENSION_GUIDE;
  useInertBehind(layer);
  const title = copy.openSite.title(url.host);
  return (
    <div ref={layer}>
      <Dialog label={title} onClose={onClose}>
        <DialogHeader title={title} onClose={onClose} />
        <p className="open-site-lead">{copy.openSite.lead}</p>
        <div className="ds-actions open-site-actions">
          {setupUrl !== null && (
            <a className="btn" href={setupUrl}>
              {copy.openSite.install}
            </a>
          )}
          <a className="btn primary" href={extensionUrl} target="_blank" rel={NEW_TAB}>
            {copy.openSite.getExtension}
          </a>
        </div>
        <a className="quiet open-site-anyway" href={url.href} target="_blank" rel={NEW_TAB} onClick={onClose}>
          {copy.openSite.anyway}
        </a>
      </Dialog>
    </div>
  );
}

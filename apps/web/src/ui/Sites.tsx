import { type ReactNode, type Ref, useEffect, useId, useRef, useState } from "react";
import { failureMessage, type ReviewLinkSummary, useAuth, useBackend } from "../backend.ts";
import { copyPending } from "../clipboard.ts";
import { copy } from "../copy.ts";
import { newCreateKey } from "../flow.ts";
import { BackIcon, Dialog, DialogHeader, Menu, MenuItem, MoreIcon, useMenu } from "../shared.ts";
import { type SiteRow, type SiteStatus, siteAddress, siteRows, siteStatus } from "../sites.ts";
import { originOf, type RequestKeys, requestKeys, reviewUrlFor, siteName } from "../workspace.ts";
import { CopyButton, Heading, SignInButton } from "./parts.tsx";
import { ShareBuildPanel } from "./Ways.tsx";
import { useInertBehind } from "./Workspace.tsx";

// A project's Sites page, at /sites/<project ID> (and /review-links/<project
// ID>, its first address), for the people who manage it: the places the
// project runs, one of them the default, each with its review link. Owners add
// a site (its review link and its name), copy its review link, rename it, make
// it the default, hide it from Open review, or remove it. Sharing a build sits
// below, folded away, with the builds already shared. The backend allows each
// of these only to the project's owners and never returns a link's key in a
// list; Copy review link asks for one key each time.

export function SitesPage({ projectId }: { projectId: string }) {
  const auth = useAuth();
  if (auth.reviewer === null || !auth.ready) {
    return (
      <>
        <BackLink />
        <Heading title={copy.sites.title} lead={copy.sites.signIn} />
        <SignInButton />
      </>
    );
  }
  return <Sites projectId={projectId} />;
}

function BackLink() {
  return (
    <a className="quiet sites-back" href="/projects">
      <BackIcon />
      {copy.sites.back}
    </a>
  );
}

/** What a site's row asks of the page: each change, made for the project, throwing when it fails. */
interface SiteActions {
  /** The site's review link, one key: its link for the site, or a new one. */
  copyLink(row: SiteRow): Promise<string>;
  rename(row: SiteRow, name: string): Promise<void>;
  setHidden(row: SiteRow, hidden: boolean): Promise<void>;
  makeDefault(row: SiteRow): Promise<void>;
  remove(row: SiteRow): Promise<void>;
}

function Sites({ projectId }: { projectId: string }) {
  const backend = useBackend();
  const offered = backend.reviewLinks?.live === true || backend.reviewLinks?.builds === true;
  const links = backend.useReviewLinks(offered ? projectId : null);
  // The rest loads only once the owner-only review-links query succeeds, so outsiders never see the project's name or sites.
  const owner = links.status === "ready";
  const project = backend.useProject(owner ? projectId : null);
  const sites = backend.useSites(owner ? projectId : null);
  const entries = backend.useAddressEntries(owner ? projectId : null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const keys = useRef<RequestKeys | null>(null);
  keys.current ??= requestKeys(newCreateKey);
  const requestKey = keys.current;
  const live = backend.reviewLinks?.live === true;

  if (!offered) return <Header lead={copy.sites.notOffered} />;
  if (links.status === "error") return <Header lead={links.message} />;
  for (const query of [project, sites, entries]) if (query.status === "error") return <Header lead={query.message} />;
  if (links.status === "loading" || project.status !== "ready" || sites.status !== "ready" || entries.status !== "ready") {
    return (
      <>
        <Header />
        <p className="note">{copy.loading}</p>
      </>
    );
  }

  const reviewUrl = project.data.reviewUrl;
  const rows = siteRows({ sites: sites.data, entries: entries.data, links: links.data, reviewUrl });
  const builds = links.data.filter((link) => link.build !== null);
  const entriesKnown = entries.data !== null;

  /** A site's entry on the address list, adding it there when only the review address names it, so it can be named or hidden. */
  const listed = async (row: SiteRow): Promise<string> => {
    if (row.entry !== null) return row.entry;
    await backend.addProjectAddress(projectId, row.origin);
    return row.origin;
  };
  const actions: SiteActions = {
    copyLink: (row) => requestKey(`link ${row.origin}`, (key) => reviewUrlFor(backend, projectId, siteAddress(row.origin, reviewUrl), key)),
    rename: async (row, name) => backend.updateAddress(projectId, await listed(row), name, row.hidden),
    setHidden: async (row, hidden) => backend.updateAddress(projectId, await listed(row), row.name, hidden),
    makeDefault: async (row) => {
      // The old default stays a site: until it is on the address list, it is one only as the review address.
      const current = rows.find((other) => other.primary);
      if (current !== undefined) await listed(current);
      // Reviews open on the default, so Open review offers it again.
      if (row.hidden) await backend.updateAddress(projectId, await listed(row), row.name, false);
      await backend.setReviewUrl(projectId, siteAddress(row.origin, reviewUrl).href);
    },
    remove: async (row) => {
      for (const link of row.links) await backend.revokeReviewLink(link.linkId);
      if (row.entry !== null) await backend.removeProjectAddress(projectId, row.entry);
    },
  };
  /**
   * Add site: the address's review link, then its name. The add keeps one
   * request key until both are done, so a retry returns the link the first
   * try made. Once the link exists the site is added, so a name that fails
   * doesn't fail the add: the notice says so, and Rename can try again.
   */
  const add = async (address: string, name: string) => {
    const origin = originOf(address);
    const host = origin === null ? address : new URL(origin).host;
    let created = false;
    try {
      await requestKey(`add ${address}`, async (key) => {
        await backend.createReviewLink(projectId, address, key);
        created = true;
        if (name !== "" && origin !== null) await backend.updateAddress(projectId, origin, name, false);
      });
    } catch (failure) {
      if (!created) throw failure;
      setNotice(copy.sites.addedUnnamed(host));
      return;
    }
    setNotice(copy.sites.added(name !== "" ? name : host));
  };

  return (
    <>
      <Header project={project.data.name} onAdd={live ? () => setAdding(true) : undefined} />
      {adding && <AddSiteDialog named={backend.sites} onAdd={add} onClose={() => setAdding(false)} />}
      {rows.length === 0 ? (
        <p className="note">{copy.sites.none}</p>
      ) : (
        <ul className="site-list">
          {rows.map((row) => (
            <SiteItem key={row.origin} row={row} reviewUrl={reviewUrl} status={siteStatus(row, entriesKnown)} manageable={backend.sites && (row.entry !== null || row.primary)} live={live} actions={actions} />
          ))}
        </ul>
      )}
      <p className="note sites-notice" role="status">
        {notice}
      </p>
      {(backend.reviewLinks?.builds === true || builds.length > 0) && (
        <details className="share-build">
          <summary>
            {copy.sites.shareBuild}
            {builds.length > 0 && <span className="note"> · {copy.sites.builds(builds.length)}</span>}
          </summary>
          <div className="stacked">
            {backend.reviewLinks?.builds === true && <ShareBuildPanel projectId={projectId} titled={false} />}
            {builds.length > 0 && (
              <ul className="review-links">
                {builds.map((link) => (
                  <BuildRow key={link.linkId} link={link} />
                ))}
              </ul>
            )}
          </div>
        </details>
      )}
    </>
  );
}

/** The back link, the title (with the project's name once it is known), the page's one line, and Add site where links can be made. */
function Header({ project, lead = copy.sites.lead, onAdd }: { project?: string; lead?: string; onAdd?: () => void }) {
  return (
    <>
      <BackLink />
      <div className="sites-header">
        <Heading title={project === undefined ? copy.sites.title : `${copy.sites.title} · ${project}`} lead={lead} />
        {onAdd !== undefined && (
          <button type="button" className="btn primary" onClick={onAdd}>
            {copy.sites.add}
          </button>
        )}
      </div>
    </>
  );
}

/** What a site's row is doing: a copy or a change in flight, a copy's result, or a failure. */
type RowState =
  | { status: "idle" }
  | { status: "busy"; action: "copy" | "change" }
  | { status: "copied" }
  /** The browser refused the clipboard: the link, selected in a field, to copy by hand. */
  | { status: "copy-refused"; url: string }
  | { status: "failed"; message: string };

/**
 * One site: its name (else host) with Default on the primary one, its
 * address, Hidden when its owners hid it, its link's status in words when it
 * isn't serving, Copy review link, and More. `manageable`: the site can be
 * renamed, hidden, and made the default (a backend with sites, and a site on
 * the address list or the review address's).
 */
function SiteItem({ row, reviewUrl, status, manageable, live, actions }: { row: SiteRow; reviewUrl: string | null; status: SiteStatus; manageable: boolean; live: boolean; actions: SiteActions }) {
  const [state, setState] = useState<RowState>({ status: "idle" });
  const [renaming, setRenaming] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const refusedField = useRef<HTMLInputElement>(null);
  const name = siteName(row);
  const busy = state.status === "busy";
  useEffect(() => {
    if (state.status === "copy-refused") refusedField.current?.select();
    if (state.status !== "copied") return;
    const timer = setTimeout(() => setState({ status: "idle" }), 2000);
    return () => clearTimeout(timer);
  }, [state.status]);

  const change = async (run: () => Promise<void>) => {
    setState({ status: "busy", action: "change" });
    try {
      await run();
      setState({ status: "idle" });
    } catch (failure) {
      setState({ status: "failed", message: failureMessage(failure, copy.sites.failed) });
    }
  };
  const copyLink = async () => {
    setState({ status: "busy", action: "copy" });
    try {
      const result = await copyPending(actions.copyLink(row));
      setState(result.copied ? { status: "copied" } : { status: "copy-refused", url: result.text });
    } catch (failure) {
      setState({ status: "failed", message: failureMessage(failure, copy.sites.failed) });
    }
  };

  const items: MenuAction[] = [
    ...(manageable ? [{ label: copy.sites.rename, run: () => setRenaming(true) }] : []),
    ...(manageable && !row.primary ? [{ label: copy.sites.makeDefault, run: () => void change(() => actions.makeDefault(row)) }] : []),
    ...(manageable ? [{ label: row.hidden ? copy.sites.show : copy.sites.hide, run: () => void change(() => actions.setHidden(row, !row.hidden)) }] : []),
    // The default site is the review address's: another becomes the default before it can go.
    ...(!row.primary
      ? [
          {
            label: copy.sites.remove,
            danger: true,
            run: () => {
              if (window.confirm(copy.sites.removeConfirm(name))) void change(() => actions.remove(row));
            },
          },
        ]
      : []),
  ];
  // A link that isn't on the address list doesn't open; anywhere else, Copy finds the site's link or makes one where links can be made.
  const copyable = status !== "unlisted" && (live || row.links.length > 0);
  const address = row.primary && reviewUrl !== null ? reviewUrl : row.origin;
  const details = [address, row.hidden ? copy.sites.hidden : null, status === null ? null : copy.sites.status[status]].filter((part) => part !== null);
  return (
    <li className="site-row">
      <div className="site-row-text">
        <span className="site-row-name">
          <strong>{name}</strong>
          {row.primary && <span className="site-default">{copy.sites.default}</span>}
        </span>
        <span className="note">{details.join(" · ")}</span>
      </div>
      <div className="site-row-actions">
        {copyable && (
          <button type="button" className={state.status === "copied" ? "btn small copied" : "btn small"} disabled={busy} onClick={() => void copyLink()}>
            <span aria-live="polite">{state.status === "busy" && state.action === "copy" ? copy.sites.copying : state.status === "copied" ? copy.sites.copied : copy.sites.copy}</span>
          </button>
        )}
        <SiteMenu ref={more} site={name} actions={items} disabled={busy} />
      </div>
      {state.status === "copy-refused" && (
        <div className="copy-fallback" role="alert">
          <span className="note">{copy.selectBelowToCopy}</span>
          <input ref={refusedField} className="field" readOnly value={state.url} aria-label={copy.sites.copy} onFocus={(event) => event.currentTarget.select()} />
        </div>
      )}
      {state.status === "failed" && (
        <p className="error site-row-error" role="alert">
          {state.message}
        </p>
      )}
      {renaming && (
        <FormDialog
          title={copy.sites.renameTitle(name)}
          submitLabel={copy.sites.save}
          busyLabel={copy.sites.saving}
          failed={copy.sites.failed}
          returnFocus={more.current}
          onSubmit={(values) => actions.rename(row, values.name ?? "")}
          onClose={() => setRenaming(false)}
          fields={[{ key: "name", label: copy.sites.name, initial: row.name ?? "", placeholder: copy.sites.namePlaceholder, hint: copy.sites.optional }]}
        />
      )}
    </li>
  );
}

/** One item of a site's More menu. */
type MenuAction = { label: string; danger?: boolean; run: () => void };

/** A site's More (⋯) menu: everything besides copying its review link. */
function SiteMenu({ ref, site, actions, disabled }: { ref: Ref<HTMLButtonElement>; site: string; actions: readonly MenuAction[]; disabled: boolean }) {
  const menu = useMenu();
  if (actions.length === 0) return null;
  return (
    <>
      <button ref={ref} type="button" className="icon-btn site-row-more" aria-label={copy.sites.more(site)} aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled} onClick={menu.toggle}>
        <MoreIcon />
      </button>
      {menu.open && (
        <Menu anchor={menu.anchor!} onClose={menu.close}>
          {actions.map((action) => (
            <MenuItem
              key={action.label}
              danger={action.danger}
              onSelect={() => {
                menu.close();
                action.run();
              }}
            >
              {action.label}
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
}

/** Add site: its address, which gets a review link, and a name for it where the backend keeps sites' names. */
function AddSiteDialog({ named, onAdd, onClose }: { named: boolean; onAdd: (address: string, name: string) => Promise<void>; onClose: () => void }) {
  return (
    <FormDialog
      title={copy.sites.add}
      submitLabel={copy.sites.add}
      busyLabel={copy.sites.adding}
      failed={copy.sites.addFailed}
      onSubmit={(values) => onAdd(values.address!.trim(), (values.name ?? "").trim())}
      onClose={onClose}
      fields={[
        { key: "address", label: copy.sites.address, type: "url", required: true, placeholder: copy.sites.addressPlaceholder },
        ...(named ? [{ key: "name", label: copy.sites.name, placeholder: copy.sites.namePlaceholder, hint: copy.sites.optional }] : []),
      ]}
    />
  );
}

interface FormField {
  key: string;
  label: string;
  initial?: string;
  type?: "text" | "url";
  required?: boolean;
  placeholder?: string;
  /** Quiet text beside the label, such as "Optional". */
  hint?: string;
}

/**
 * A small dialog with a form: its fields, one primary action, and the error
 * when it fails. It closes once `onSubmit` succeeds, and keeps the page
 * behind it inert while open.
 */
function FormDialog({
  title,
  submitLabel,
  busyLabel,
  failed,
  fields,
  returnFocus,
  onSubmit,
  onClose,
}: {
  title: string;
  submitLabel: string;
  busyLabel: string;
  failed: string;
  fields: readonly FormField[];
  returnFocus?: HTMLElement | null;
  onSubmit: (values: Record<string, string>) => Promise<void>;
  onClose: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.key, field.initial ?? ""])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useInertBehind(layer);
  // The dialog first focuses its first control, Close; this runs after, so the first field takes focus.
  useEffect(() => layer.current?.querySelector<HTMLInputElement>("input")?.focus(), []);
  const ready = fields.every((field) => !field.required || (values[field.key] ?? "").trim() !== "");
  return (
    <div ref={layer}>
      <Dialog label={title} onClose={onClose} returnFocus={returnFocus}>
        <DialogHeader title={title} onClose={onClose} />
        <form
          className="site-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || !ready) return;
            setBusy(true);
            setError(null);
            onSubmit(values).then(onClose, (failure: unknown) => {
              setError(failureMessage(failure, failed));
              setBusy(false);
            });
          }}
        >
          {fields.map((field) => (
            <Field key={field.key} field={field} value={values[field.key] ?? ""} onChange={(value) => setValues((now) => ({ ...now, [field.key]: value }))} />
          ))}
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="ds-actions">
            <button type="submit" className="btn primary" disabled={busy || !ready}>
              {busy ? busyLabel : submitLabel}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

function Field({ field, value, onChange }: { field: FormField; value: string; onChange: (value: string) => void }) {
  const id = useId();
  const label: ReactNode = field.hint === undefined ? field.label : (
    <>
      {field.label} <span className="hint">{field.hint}</span>
    </>
  );
  return (
    <div className="site-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="field" type={field.type ?? "text"} required={field.required} placeholder={field.placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

/** A shared build's link: what it is, Copy (one key, asked for in the click), Open once copied, and Remove. */
function BuildRow({ link }: { link: ReviewLinkSummary }) {
  const backend = useBackend();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const build = link.build!;
  const copyLink = async () => {
    setError(null);
    let result: { text: string; copied: boolean };
    try {
      result = await copyPending(backend.copyReviewLink(link.linkId));
    } catch (failure) {
      setError(failureMessage(failure, copy.sites.failed));
      return;
    }
    setUrl(result.text);
    setCopied(result.copied ? "copied" : "failed");
    if (result.copied) setTimeout(() => setCopied("idle"), 2000);
  };
  return (
    <li className="review-link-row">
      <div className="review-link-text">
        <strong>{copy.sites.build(build.fileCount, build.bytes, build.expiresAt)}</strong>
        <span className="note">
          {[copy.sites.linkStatus[link.status] ?? link.status, link.paused ? copy.sites.status.paused : null, copy.sites.usage(link.usageToday.requests), copy.sites.createdBy(link.createdByName)].filter(Boolean).join(" · ")}
        </span>
        {error !== null && <span className="error">{error}</span>}
      </div>
      <div className="review-link-actions">
        {url === null || copied !== "failed" ? (
          <button type="button" className={copied === "copied" ? "btn small copied" : "btn small"} onClick={() => void copyLink()}>
            <span aria-live="polite">{copied === "copied" ? copy.sites.copied : copy.sites.copyBuild}</span>
          </button>
        ) : (
          // The browser refused the clipboard: the usual button, which offers the address to select.
          <CopyButton text={url} label={copy.sites.copyBuild} copiedLabel={copy.sites.copied} className="btn small" />
        )}
        {url !== null && (
          <a className="btn small" href={url} target="_blank" rel="noreferrer noopener">
            {copy.sites.open}
          </a>
        )}
        <button
          type="button"
          className="btn small"
          onClick={() => {
            if (window.confirm(copy.sites.removeBuildConfirm)) void backend.revokeReviewLink(link.linkId).catch((failure) => setError(failureMessage(failure, copy.sites.failed)));
          }}
        >
          {copy.sites.remove}
        </button>
      </div>
    </li>
  );
}

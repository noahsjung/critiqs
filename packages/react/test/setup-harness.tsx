import type { ProjectInfo, TicketsConfig } from "@critiqs/core";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { TransportContext } from "../src/transport.ts";
import { OpenBillingContext } from "../src/ui/BillingDialog.tsx";
import { Setup } from "../src/ui/Setup.tsx";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export const DEFAULT_SETUP_PROJECT: ProjectInfo = {
  _id: "project",
  name: "Pilot",
  tags: [],
  createdAt: 1,
  reviewUrl: null,
  isOwner: true,
};

export const DEFAULT_SETUP_REVIEWER = {
  id: "u_dana",
  name: "Dana",
  email: "dana@example.com",
  pictureUrl: null,
};

type SetupProps = ComponentProps<typeof Setup>;

export interface RenderSetupOptions {
  project?: ProjectInfo;
  billing?: ((organizationId?: string) => void) | null;
  billingOrganizationId?: string;
  configured?: boolean;
  addressEdits?: boolean;
  addressNotes?: boolean;
  sites?: boolean;
  reviewLinksAt?: SetupProps["reviewLinksAt"];
  trackers?: { offered: TicketsConfig; onOpen: () => void };
}

export interface SetupRerenderOptions {
  backend?: Partial<FakeBackend>;
  trackers?: { offered: TicketsConfig; onOpen: () => void } | undefined;
}

/**
 * State-isolated harness for `<Setup>` panel tests.
 * Each call owns its own host element, React root, backend state, call log, and toasts.
 */
export async function renderSetupHarness(
  backend: Partial<FakeBackend> = {},
  options: RenderSetupOptions = {},
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const calls: { name: string; args: unknown }[] = backend.calls ?? [];
  const notes: string[] = [];
  const project = options.project ?? DEFAULT_SETUP_PROJECT;
  const data: FakeBackend = { project, threads: [], calls, ...backend };
  const configured = options.configured ?? true;
  const billing = options.billing ?? null;
  let currentTrackers = options.trackers;

  const render = async (next?: SetupRerenderOptions) => {
    if (next?.backend !== undefined) Object.assign(data, next.backend);
    if (next !== undefined && "trackers" in next) currentTrackers = next.trackers;
    const setupElement = (
      <Setup
        backLabel="Back to comments"
        reviewer={DEFAULT_SETUP_REVIEWER}
        signedIn
        onSignIn={() => {}}
        configuredProjectId={configured ? "project" : null}
        browserProjectId={configured ? null : "project"}
        onUseProject={() => {}}
        onDone={() => {}}
        notify={(message) => void notes.push(message)}
        {...(options.addressEdits === undefined ? {} : { addressEdits: options.addressEdits })}
        {...(options.addressNotes === undefined ? {} : { addressNotes: options.addressNotes })}
        {...(options.sites === undefined ? {} : { sites: options.sites })}
        {...(options.reviewLinksAt === undefined ? {} : { reviewLinksAt: options.reviewLinksAt })}
        {...(currentTrackers === undefined ? {} : { trackers: currentTrackers })}
      />
    );
    const wrapped =
      billing === null ? (
        setupElement
      ) : (
        <OpenBillingContext.Provider value={{ open: billing, organizationId: options.billingOrganizationId ?? "acme" }}>
          {setupElement}
        </OpenBillingContext.Provider>
      );
    await act(async () => root.render(<TransportContext.Provider value={fakeTransport(data)}>{wrapped}</TransportContext.Provider>));
  };

  await render();

  const button = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (entry) => (entry.getAttribute("aria-label") ?? entry.textContent?.trim()) === label || entry.textContent?.trim() === label,
    );

  const setInputValue = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  return {
    host,
    data,
    calls,
    notes,
    render,
    button,
    setInputValue,
    click: async (target: HTMLElement | null | undefined) => await act(async () => target!.click()),
    done: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

import type { ProjectInfo } from "@critiqs/core";
import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CritiqsRequestError, TransportContext } from "../src/transport.ts";
import { Setup } from "../src/ui/Setup.tsx";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

// The project's address list in project setup, as its Sites where no website
// manages them (such as a self-hosted server): its owners see the addresses the
// browser extension finds the project at, remove one, and add an origin or a
// pattern, one change at a time, on backends that take single edits.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const owned: ProjectInfo = { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true };

async function renderSetup(
  backend: Partial<FakeBackend>,
  { addressEdits = true, addressNotes = true, sites = false, project = owned }: { addressEdits?: boolean; addressNotes?: boolean; sites?: boolean; project?: ProjectInfo } = {},
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const calls: { name: string; args: unknown }[] = [];
  const notes: string[] = [];
  const data = { project, threads: [], calls, ...backend } as FakeBackend;
  const render = async () =>
    await act(async () =>
      root.render(
        <TransportContext.Provider value={fakeTransport(data)}>
          <Setup
            backLabel="Back to comments"
            reviewer={{ id: "u_dana", name: "Dana", email: "dana@example.com", pictureUrl: null }}
            signedIn
            addressEdits={addressEdits}
            addressNotes={addressNotes}
            sites={sites}
            onSignIn={() => {}}
            configuredProjectId="project"
            browserProjectId={null}
            onUseProject={() => {}}
            onDone={() => {}}
            notify={(message) => void notes.push(message)}
          />
        </TransportContext.Provider>,
      ),
    );
  await render();
  const section = () => host.querySelector<HTMLElement>("[aria-label='Sites']");
  const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((entry) => (entry.getAttribute("aria-label") ?? entry.textContent?.trim()) === label);
  const input = () => host.querySelector<HTMLInputElement>("input[aria-label='Address or pattern to add']");
  return {
    host,
    calls,
    notes,
    data,
    section,
    button,
    input,
    rows: () => Array.from(section()?.querySelectorAll("li code") ?? []).map((code) => code.textContent),
    // The fake's list changes as a live query would: render again to read it.
    render,
    type: async (value: string) =>
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input()!, value);
        input()!.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    submit: async () => await act(async () => input()!.form!.requestSubmit()),
    click: async (target: HTMLElement | undefined) => await act(async () => target!.click()),
    done: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("an owner sees the list, removes an address, and adds a pattern; each saves at once", async () => {
  const view = await renderSetup({ addresses: ["https://pilot.example", "http://localhost:5173"] });
  expect(view.section()?.textContent).toContain("The Critiqs extension finds this project at these addresses.");
  expect(view.rows()).toEqual(["https://pilot.example", "http://localhost:5173"]);
  await view.click(view.button("Remove http://localhost:5173"));
  await view.render();
  expect(view.calls.filter((call) => call.name === "removeProjectAddress").map((call) => call.args)).toEqual([{ projectId: "project", address: "http://localhost:5173" }]);
  expect(view.rows()).toEqual(["https://pilot.example"]);
  // A pattern, typed loosely, is saved as the list holds it.
  await view.type("  https://*-pilot.vercel.app/ ");
  await view.submit();
  await view.render();
  expect(view.calls.filter((call) => call.name === "addProjectAddress").map((call) => call.args)).toEqual([{ projectId: "project", address: "https://*-pilot.vercel.app" }]);
  expect(view.rows()).toEqual(["https://pilot.example", "https://*-pilot.vercel.app"]);
  expect(view.notes).toEqual(["http://localhost:5173 removed", "Address added"]);
  expect(view.input()?.value).toBe("");
  await view.done();
});

test("an address the list can't hold says why and sends nothing; the server's refusal shows too", async () => {
  const view = await renderSetup({
    addresses: [],
    changeAddresses: async () => Promise.reject(Object.assign(new Error("x"), { data: { code: "forbidden", message: "Only the project's owners can change or see its address list." } })),
  });
  expect(view.section()?.textContent).toContain("None yet.");
  await view.type("http://pilot.example");
  await view.submit();
  expect(view.section()?.querySelector("[role='alert']")?.textContent).toContain("must start with https://");
  await view.type("https://pilot.example/path");
  await view.submit();
  expect(view.section()?.querySelector("[role='alert']")?.textContent).toContain("without a path");
  expect(view.calls.filter((call) => call.name === "addProjectAddress")).toEqual([]);
  await view.type("https://pilot.example");
  await view.submit();
  expect(view.section()?.querySelector("[role='alert']")?.textContent).toBe("Only the project's owners can change or see its address list.");
  await view.done();
});

test("a full list offers no field; people who aren't owners, and backends without single edits, can't edit the list", async () => {
  const full = await renderSetup({ addresses: Array.from({ length: 20 }, (_, index) => `https://site-${index}.example`) });
  expect(full.input()).toBeNull();
  expect(full.section()?.textContent).toContain("A project can list up to 20 addresses. Remove one to add another.");
  await full.done();
  const reviewer = await renderSetup({ addresses: ["https://pilot.example"] }, { project: { ...owned, isOwner: false } });
  expect(reviewer.rows()).toEqual([]);
  expect(reviewer.input()).toBeNull();
  await reviewer.done();
  const older = await renderSetup({ addresses: ["https://pilot.example"] }, { addressEdits: false });
  expect(older.section()).toBeNull();
  await older.done();
});

test("a pattern listed before a rule refused it is shown as matching no site, with what to do; older backends show the list as it is", async () => {
  const note = "This matches no site now: it would match every site on vercel.app, a domain shared by many sites, so it could match someone else's. Remove it. Put * beside your site's own name, such as https://*-acme.vercel.app, or use your own domain, such as https://*.acme.com.";
  const backend = { addresses: ["https://pilot.example", "https://*.vercel.app"], addressNotes: [{ address: "https://*.vercel.app", note }] };
  const view = await renderSetup(backend);
  const rows = Array.from(view.section()!.querySelectorAll("li"));
  expect(rows.map((row) => row.querySelector(".address-note")?.textContent ?? null)).toEqual([null, note]);
  expect(rows.map((row) => row.className.includes("inert"))).toEqual([false, true]);
  expect(view.button("Remove https://*.vercel.app")).toBeDefined();
  await view.done();
  const older = await renderSetup(backend, { addressNotes: false });
  expect(older.section()!.querySelectorAll(".address-note").length).toBe(0);
  await older.done();
});

test("the field's example is a pattern the list accepts", async () => {
  const view = await renderSetup({ addresses: [] });
  expect(view.input()?.placeholder).toBe("https://*-acme.vercel.app");
  await view.done();
});

/** The Name field and the Hide box under one address in the list. */
function siteFields(view: Awaited<ReturnType<typeof renderSetup>>, address: string) {
  const row = Array.from(view.section()?.querySelectorAll("li") ?? []).find((item) => item.querySelector("code")?.textContent === address)!;
  const name = () => {
    const label = Array.from(row.querySelectorAll("label")).find((entry) => entry.textContent === "Name");
    return label === undefined ? null : row.querySelector<HTMLInputElement>(`#${CSS.escape(label.htmlFor)}`);
  };
  const hide = () =>
    Array.from(row.querySelectorAll("label")).find((entry) => entry.textContent?.trim() === "Hide from Open review")?.querySelector<HTMLInputElement>("input") ?? null;
  return {
    name,
    hide,
    type: async (value: string) =>
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name()!, value);
        name()!.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    leave: async () => await act(async () => name()!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))),
    enter: async () => await act(async () => name()!.form!.requestSubmit()),
  };
}

test("with sites, an owner names a public https address and hides it from Open review; each saves at once", async () => {
  const view = await renderSetup(
    {
      addresses: ["https://pilot.example", "http://localhost:5173"],
      addressEntries: [
        { address: "https://pilot.example", name: null, hidden: false, site: true },
        { address: "http://localhost:5173", name: null, hidden: false, site: false },
      ],
    },
    { sites: true },
  );
  const pilot = siteFields(view, "https://pilot.example");
  expect(pilot.name()?.placeholder).toBe("Production");
  // Local addresses are never sites, so they get neither.
  expect(siteFields(view, "http://localhost:5173").name()).toBeNull();
  expect(siteFields(view, "http://localhost:5173").hide()).toBeNull();

  await pilot.type("  Production ");
  await pilot.leave();
  expect(view.calls.filter((call) => call.name === "updateProjectAddress")).toEqual([
    { name: "updateProjectAddress", args: { projectId: "project", address: "https://pilot.example", name: "Production", hidden: false } },
  ]);
  expect(view.notes).toEqual(["https://pilot.example named Production"]);
  expect(pilot.name()?.value).toBe("Production");
  // Leaving the field again without a change saves nothing.
  await pilot.leave();
  expect(view.calls.filter((call) => call.name === "updateProjectAddress")).toHaveLength(1);

  await view.click(pilot.hide()!);
  expect(view.calls.at(-1)).toEqual({ name: "updateProjectAddress", args: { projectId: "project", address: "https://pilot.example", name: "Production", hidden: true } });
  expect(pilot.hide()?.checked).toBe(true);

  // Enter saves too, and an empty name clears it.
  await pilot.type("");
  await pilot.enter();
  expect(view.calls.at(-1)).toEqual({ name: "updateProjectAddress", args: { projectId: "project", address: "https://pilot.example", name: null, hidden: true } });
  expect(view.notes.at(-1)).toBe("https://pilot.example name removed");
  await view.done();
});

test("a refused name says why and puts the saved name back", async () => {
  const view = await renderSetup(
    {
      addresses: ["https://pilot.example"],
      addressEntries: [{ address: "https://pilot.example", name: "Production", hidden: false, site: true }],
      updateAddress: async () => {
        throw new CritiqsRequestError("invalid", "A site's name can have at most 60 characters.");
      },
    },
    { sites: true },
  );
  const pilot = siteFields(view, "https://pilot.example");
  expect(pilot.name()?.value).toBe("Production");
  await pilot.type("x".repeat(61));
  await pilot.enter();
  expect(view.section()?.querySelector("[role='alert']")?.textContent).toBe("A site's name can have at most 60 characters.");
  expect(pilot.name()?.value).toBe("Production");
  expect(pilot.name()?.getAttribute("aria-invalid")).toBe("true");
  await view.done();
});

test("without sites on the backend, addresses have no name or Hide", async () => {
  const view = await renderSetup({ addresses: ["https://pilot.example"] });
  expect(siteFields(view, "https://pilot.example").name()).toBeNull();
  expect(siteFields(view, "https://pilot.example").hide()).toBeNull();
  expect(view.section()?.textContent).not.toContain("Hide from Open review");
  await view.done();
});

test("typing a name and then ticking Hide saves both, and the tick stays", async () => {
  const address = "https://pilot.example";
  const sent: unknown[] = [];
  const releases: (() => void)[] = [];
  const view = await renderSetup(
    {
      addresses: [address],
      addressEntries: [{ address, name: null, hidden: false, site: true }],
      updateAddress: async (args) => {
        sent.push(args);
        await new Promise<void>((resolve) => releases.push(resolve));
        return { address: args.address, name: args.name, hidden: args.hidden, site: true };
      },
    },
    { sites: true },
  );
  const pilot = siteFields(view, address);
  await pilot.type("Production");
  // A click on the box: the field loses focus first, which saves the name, then the box changes while that save runs.
  await pilot.leave();
  await view.click(pilot.hide()!);
  expect(pilot.hide()?.checked).toBe(true);
  for (let index = 0; index < 4; index++) await act(async () => releases.shift()?.());
  expect(sent).toEqual([
    { projectId: "project", address, name: "Production", hidden: false },
    { projectId: "project", address, name: "Production", hidden: true },
  ]);
  expect(pilot.hide()?.checked).toBe(true);
  expect(pilot.name()?.value).toBe("Production");
  await view.done();
});

test("another owner's change while one owner types keeps the typed name", async () => {
  const address = "https://pilot.example";
  const view = await renderSetup({ addresses: [address], addressEntries: [{ address, name: "Old", hidden: false, site: true }] }, { sites: true });
  const pilot = siteFields(view, address);
  await pilot.type("New name");
  view.data.addressEntries = [{ address, name: "Old", hidden: true, site: true }];
  await view.render();
  expect(pilot.hide()?.checked).toBe(true);
  expect(pilot.name()?.value).toBe("New name");
  await pilot.leave();
  expect(view.calls.filter((call) => call.name === "updateProjectAddress").at(-1)?.args).toEqual({ projectId: "project", address, name: "New name", hidden: true });
  await view.done();
});

test("a reply to an older name save never clears a newer draft, even one with the same text", async () => {
  const address = "https://pilot.example";
  const releases: (() => void)[] = [];
  const view = await renderSetup(
    {
      addresses: [address],
      addressEntries: [{ address, name: "Old", hidden: false, site: true }],
      updateAddress: async (args) => {
        await new Promise<void>((resolve) => releases.push(resolve));
        return { address: args.address, name: args.name, hidden: args.hidden, site: true };
      },
    },
    { sites: true },
  );
  const pilot = siteFields(view, address);
  await pilot.type("QA");
  await pilot.enter();
  await pilot.type("Preview");
  await pilot.enter();
  await pilot.type("QA");
  for (let index = 0; index < 4; index++) await act(async () => releases.shift()?.());
  expect(pilot.name()?.value).toBe("QA");
  await view.done();
});

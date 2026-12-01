import type { ProjectInfo } from "@critiqs/core";
import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CritiqsRequestError, TransportContext } from "../src/transport.ts";
import { Setup } from "../src/ui/Setup.tsx";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

// Who can review: a section in project setup. The project's owners choose only
// their organization or anyone signed in with the link, and it saves at once;
// everyone else sees the choice; backends before the setting show no row.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const organization = { id: "org", name: "Acme", role: "admin" as const };
const project: ProjectInfo = { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true, organization, reviewAccess: "anyone" };

async function renderSetup(backend: Partial<FakeBackend>) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const calls: { name: string; args: unknown }[] = [];
  const toasts: string[] = [];
  const data: FakeBackend = { project, threads: [], calls, ...backend };
  const render = async () =>
    await act(async () =>
      root.render(
        <TransportContext.Provider value={fakeTransport(data)}>
          <Setup
            backLabel="Back to comments"
            reviewer={{ id: "u_dana", name: "Dana", email: "dana@example.com", pictureUrl: null }}
            signedIn
            onSignIn={() => {}}
            configuredProjectId="project"
            browserProjectId={null}
            onUseProject={() => {}}
            onDone={() => {}}
            notify={(message) => void toasts.push(message)}
          />
        </TransportContext.Provider>,
      ),
    );
  await render();
  const row = () => host.querySelector<HTMLElement>('section[aria-label="Who can review"]');
  return {
    host,
    data,
    calls,
    toasts,
    row,
    render,
    select: () => row()?.querySelector<HTMLButtonElement>(".ds-select") ?? null,
    choose: async (label: string) => {
      await act(async () => row()!.querySelector<HTMLButtonElement>(".ds-select")!.click());
      const item = [...host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((entry) => entry.textContent?.replace("✓", "").startsWith(label));
      await act(async () => item!.click());
    },
    done: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("the project's owner chooses who can review under its name, and each choice saves at once", async () => {
  const setup = await renderSetup({});
  const select = setup.select()!;
  expect(setup.row()!.querySelector("strong")!.textContent).toBe("Who can review");
  expect(select.textContent).toBe("Anyone signed in with the link");
  // The button is named by the row's label and its value.
  const [labelId] = select.getAttribute("aria-labelledby")!.split(" ");
  expect(setup.host.querySelector(`#${CSS.escape(labelId!)}`)!.textContent).toBe("Who can review");
  // One line says the organization's members can review either way.
  expect(setup.row()!.querySelector(".note")!.textContent).toBe("Members of Acme can always review its projects.");

  await setup.choose("Your organization only");
  expect(setup.calls).toEqual([{ name: "setReviewAccess", args: { projectId: "project", reviewAccess: "organization" } }]);
  expect(setup.toasts).toEqual(["Only members of Acme can review now"]);

  setup.data.project = { ...project, reviewAccess: "organization" };
  await setup.render();
  expect(setup.select()!.textContent).toBe("Your organization only");
  await setup.choose("Anyone signed in with the link");
  expect(setup.calls.at(-1)).toEqual({ name: "setReviewAccess", args: { projectId: "project", reviewAccess: "anyone" } });
  expect(setup.toasts.at(-1)).toBe("Anyone signed in with the link can review now");
  await setup.done();
});

test("the menu says what each choice means, naming the organization", async () => {
  const setup = await renderSetup({});
  await act(async () => setup.select()!.click());
  const items = [...setup.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((item) => item.textContent);
  // The chosen option is marked.
  expect(items).toEqual(["Your organization onlyMembers of Acme", "✓Anyone signed in with the link"]);
  await setup.done();
});

test("a refused change says why in words and leaves the setting as it was", async () => {
  const setup = await renderSetup({
    setReviewAccess: async () => {
      throw new CritiqsRequestError("forbidden", "Only the project's owners can change who can review it.");
    },
  });
  await setup.choose("Your organization only");
  expect(setup.row()!.querySelector(".error")!.textContent).toBe("Only the project's owners can change who can review it.");
  expect(setup.select()!.textContent).toBe("Anyone signed in with the link");
  expect(setup.select()!.disabled).toBe(false);
  expect(setup.toasts).toEqual([]);
  await setup.done();
});

test("someone who doesn't manage the project sees who can review, without a control", async () => {
  const setup = await renderSetup({ project: { ...project, isOwner: false, organization: { ...organization, role: "member" }, reviewAccess: "organization" } });
  expect(setup.select()).toBeNull();
  const shown = setup.row()!.querySelector(".review-access")!;
  expect(shown.textContent).toBe("Your organization only");
  expect(setup.host.querySelector(`#${CSS.escape(shown.getAttribute("aria-labelledby")!)}`)!.textContent).toBe("Who can review");
  await setup.done();
});

test("without the project's organization known, the menu still says who and no line names it", async () => {
  const { organization: _, ...unknown } = project;
  const setup = await renderSetup({ project: unknown });
  expect(setup.row()!.querySelector(".note")).toBeNull();
  await act(async () => setup.select()!.click());
  const items = [...setup.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((item) => item.textContent);
  expect(items).toEqual(["Your organization onlyMembers of its organization", "✓Anyone signed in with the link"]);
  await setup.done();
});

test("a backend from before the setting shows no row", async () => {
  const { reviewAccess: _, ...older } = project;
  const setup = await renderSetup({ project: older });
  expect(setup.row()).toBeNull();
  await setup.done();
});

test("someone outside an organization the project is limited to is told so, not that it doesn't exist", async () => {
  const message = "This project is limited to members of its organization. Ask one of its admins to invite you.";
  const setup = await renderSetup({ projectError: { code: "forbidden", message } });
  expect(setup.host.querySelector("h3")!.textContent).toBe("No access to this project");
  expect(setup.host.textContent).toContain(message);
  expect(setup.host.textContent).not.toContain("Project not found");
  await setup.done();
});

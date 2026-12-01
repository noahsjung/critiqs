import { expect, test } from "bun:test";
import { within, withoutCritiqs } from "../src/overlay/conceal.ts";

const painted = async () => undefined;

test("Critiqs's own element is unpainted while the tab's screenshot is taken, then shown again as it was", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const seen = await withoutCritiqs(host, async () => getComputedStyle(host).opacity, painted);
  expect(seen).toBe("0");
  expect(host.style.getPropertyValue("opacity")).toBe("");
  host.remove();
});

test("an inline opacity of its own comes back, with its priority, even when the screenshot fails", async () => {
  const host = document.createElement("div");
  host.style.setProperty("opacity", "0.5", "important");
  await expect(
    withoutCritiqs(
      host,
      async () => {
        expect(host.style.getPropertyValue("opacity")).toBe("0");
        throw new Error("Chrome refused");
      },
      painted,
    ),
  ).rejects.toThrow("Chrome refused");
  expect(host.style.getPropertyValue("opacity")).toBe("0.5");
  expect(host.style.getPropertyPriority("opacity")).toBe("important");
});

test("the screenshot waits until the page has painted without Critiqs", async () => {
  const host = document.createElement("div");
  const order: string[] = [];
  await withoutCritiqs(
    host,
    async () => void order.push(`take ${host.style.getPropertyValue("opacity")}`),
    async () => void order.push(`painted ${host.style.getPropertyValue("opacity")}`),
  );
  expect(order).toEqual(["painted 0", "take 0"]);
});

test("overlapping captures keep Critiqs out of both pictures and show it again only after the last, as it was", async () => {
  const host = document.createElement("div");
  host.style.setProperty("opacity", "initial", "important");
  let endFirst!: () => void;
  const first = withoutCritiqs(host, () => new Promise<void>((resolve) => (endFirst = resolve)), painted);
  let seenBySecond = "";
  let endSecond!: () => void;
  const second = withoutCritiqs(
    host,
    () =>
      new Promise<void>((resolve) => {
        endSecond = resolve;
      }),
    painted,
  );
  await Promise.resolve();
  await Promise.resolve();
  // The first ends while the second is still being taken: Critiqs stays out of the second.
  endFirst();
  await first;
  seenBySecond = host.style.getPropertyValue("opacity");
  expect(seenBySecond).toBe("0");
  endSecond();
  await second;
  expect(host.style.getPropertyValue("opacity")).toBe("initial");
  expect(host.style.getPropertyPriority("opacity")).toBe("important");
  // And a later capture starts from that again.
  await withoutCritiqs(host, async () => expect(host.style.getPropertyValue("opacity")).toBe("0"), painted);
  expect(host.style.getPropertyValue("opacity")).toBe("initial");
});

test("a screenshot that doesn't come in time gives none, so Critiqs isn't held out of sight", async () => {
  expect(await within(new Promise(() => {}), 20)).toBeNull();
  expect(await within(Promise.resolve("picture"), 20)).toBe("picture");
  await expect(within(Promise.reject(new Error("refused")), 20)).rejects.toThrow("refused");
});

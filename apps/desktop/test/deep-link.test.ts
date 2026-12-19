import { describe, expect, test } from "bun:test";
import { DeepLinkQueue, extractDeepLinkFromArgv, parseDeepLink } from "../src/main/deep-link.ts";
import type { DeepLinkTarget } from "../src/shared/types.ts";

describe("parseDeepLink", () => {
  test("parses valid critiqs://open URLs with url, projectId, and threadId", () => {
    expect(
      parseDeepLink("critiqs://open?url=https%3A%2F%2Fapp.example.com%2Fpricing&projectId=p_0123456789abcdef0123456789abcdef&threadId=thread_42-ab"),
    ).toEqual({
      url: "https://app.example.com/pricing",
      projectId: "p_0123456789abcdef0123456789abcdef",
      threadId: "thread_42-ab",
    });
  });

  test("supports uppercase scheme/host and empty-host /open path", () => {
    expect(parseDeepLink("CRITIQS://OPEN?url=http%3A%2F%2Flocalhost%3A3000")).toEqual({
      url: "http://localhost:3000/",
      projectId: null,
      threadId: null,
    });
    expect(parseDeepLink("critiqs:///open?projectId=abcdefghijklmnopqrst")).toEqual({
      url: null,
      projectId: "abcdefghijklmnopqrst",
      threadId: null,
    });
  });

  test("rejects wrong schemes, hosts, paths, and empty targets", () => {
    expect(parseDeepLink("https://open?url=https://example.com")).toBeNull();
    expect(parseDeepLink("critiqs://settings?url=https://example.com")).toBeNull();
    expect(parseDeepLink("critiqs://open/extra?url=https://example.com")).toBeNull();
    expect(parseDeepLink("critiqs://open")).toBeNull();
    expect(parseDeepLink("critiqs://open?threadId=abc")).toBeNull();
    expect(parseDeepLink("not a url")).toBeNull();
  });

  test("rejects unsafe url schemes and embedded credentials", () => {
    expect(parseDeepLink("critiqs://open?url=javascript%3Aalert(1)")).toBeNull();
    expect(parseDeepLink("critiqs://open?url=file%3A%2F%2F%2Fetc%2Fpasswd")).toBeNull();
    expect(parseDeepLink("critiqs://open?url=data%3Atext%2Fhtml%2C%3Cscript%3E")).toBeNull();
    expect(parseDeepLink("critiqs://open?url=https%3A%2F%2Fuser%3Apass%40example.com")).toBeNull();
  });

  test("validates projectId and sanitizes threadId", () => {
    expect(parseDeepLink("critiqs://open?projectId=bad")).toBeNull();
    expect(parseDeepLink("critiqs://open?projectId=p_nothex")).toBeNull();
    expect(
      parseDeepLink("critiqs://open?url=https%3A%2F%2Fexample.com&threadId=bad%20id!"),
    ).toEqual({
      url: "https://example.com/",
      projectId: null,
      threadId: null,
    });
    expect(
      parseDeepLink(`critiqs://open?url=https%3A%2F%2Fexample.com&threadId=${"a".repeat(129)}`),
    ).toEqual({
      url: "https://example.com/",
      projectId: null,
      threadId: null,
    });
  });
});

describe("extractDeepLinkFromArgv", () => {
  test("returns the first valid deep link in argv", () => {
    const argv = [
      "/Applications/Critiqs.app/Contents/MacOS/Critiqs",
      "--allow-file-access",
      "critiqs://settings?url=https://ignored.example.com",
      "critiqs://open?url=https%3A%2F%2Flocalhost%3A5173",
      "critiqs://open?projectId=abcdefghijklmnopqrst",
    ];
    expect(extractDeepLinkFromArgv(argv)).toEqual({
      url: "https://localhost:5173/",
      projectId: null,
      threadId: null,
    });
    expect(extractDeepLinkFromArgv(["node", "index.js"])).toBeNull();
  });
});

describe("DeepLinkQueue", () => {
  test("buffers links before listeners subscribe and delivers live after subscription", () => {
    const queue = new DeepLinkQueue();
    expect(queue.push("critiqs://open?url=javascript:alert(1)")).toBeNull();
    expect(queue.push("critiqs://open?projectId=abcdefghijklmnopqrst")).not.toBeNull();
    expect(queue.consumePending()).toEqual([
      { url: null, projectId: "abcdefghijklmnopqrst", threadId: null },
    ]);
    expect(queue.consumePending()).toEqual([]);

    const received: DeepLinkTarget[] = [];
    const unsubscribe = queue.onTarget((target) => received.push(target));
    queue.push("critiqs://open?url=https%3A%2F%2Fdemo.example.com");
    expect(received).toEqual([{ url: "https://demo.example.com/", projectId: null, threadId: null }]);
    expect(queue.consumePending()).toEqual([]);

    unsubscribe();
    queue.push("critiqs://open?url=https%3A%2F%2Fqueued.example.com");
    expect(received).toHaveLength(1);
    expect(queue.consumePending()).toEqual([{ url: "https://queued.example.com/", projectId: null, threadId: null }]);
  });
});

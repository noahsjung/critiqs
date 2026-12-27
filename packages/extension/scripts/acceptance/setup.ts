import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratchRoot } from "./sites.ts";

export async function prepareExtension(suite: "checklist" | "tier2" | "overlay") {
  const here = fileURLToPath(new URL("../../", import.meta.url));
  const backend = process.env.CRITIQS_BACKEND ?? "";
  if (backend === "") throw new Error("Set CRITIQS_BACKEND to a local Convex deployment with development sign-in.");
  const scratch = await mkdtemp(join(scratchRoot(), `critiqs-${suite}-`));
  process.once("exit", () => void rm(scratch, { recursive: true, force: true }));
  const evidence = process.env.CRITIQS_EVIDENCE_DIR ?? join(scratch, "evidence");
  await mkdir(evidence, { recursive: true });

  let extensionDir = process.env.CRITIQS_EXTENSION_DIR ?? "";
  if (extensionDir === "") {
    extensionDir = join(scratch, "extension");
    const built = Bun.spawn(["bun", "scripts/build.ts"], { cwd: here, env: { ...process.env, CRITIQS_TEST: "", CRITIQS_EXTENSION_OUT: extensionDir }, stderr: "inherit" });
    if ((await built.exited) !== 0) throw new Error("The extension didn't build.");
  }
  const manifest = await Bun.file(join(extensionDir, "manifest.json")).json();
  return { here, backend, scratch, evidence, extensionDir, manifest };
}

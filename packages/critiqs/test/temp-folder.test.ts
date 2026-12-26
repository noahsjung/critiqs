import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("removes scratch folders from every file in a non-isolated multi-file bun test run", async () => {
  const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "critiqs-temp-folder-test-"));
  const out = join(scratch, "tmp");
  const helper = join(import.meta.dir, "temp-folder.ts");
  try {
    mkdirSync(out, { recursive: true });
    const body = (label: string) =>
      `import { test } from "bun:test";\nimport { tempFolders } from ${JSON.stringify(helper)};\nconst tempFolder = tempFolders();\ntest(${JSON.stringify(label)}, () => { tempFolder("probe-${label}-"); });\n`;
    const fileA = join(scratch, "a.test.ts");
    const fileB = join(scratch, "b.test.ts");
    writeFileSync(fileA, body("a"));
    writeFileSync(fileB, body("b"));
    const child = Bun.spawn([process.execPath, "test", fileA, fileB], {
      cwd: scratch,
      env: { ...process.env, TMPDIR: out },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(code, `${stdout}\n${stderr}`).toBe(0);
    expect(readdirSync(out)).toEqual([]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

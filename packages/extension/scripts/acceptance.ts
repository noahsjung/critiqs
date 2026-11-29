// Every acceptance case for Critiqs on the page, in one command: the
// checklist (A1 to A7, A9, A10), the strict and hostile pages, the worker and
// injection (A8, A11, A12), each in real Chrome, and the documents (A13).
// Results go to CRITIQS_EVIDENCE_DIR/checklist, /overlay and /documents.txt;
// a summary prints at the end. Exits with 1 when anything fails.
//
//   CRITIQS_BACKEND=http://127.0.0.1:3210 bun run check:acceptance
//
// Tier 2's cases (T1 to T8, check-tier2.ts: sign-in in its own frame, keys in
// the Critiqs window) run when asked for, with CRITIQS_CASES naming any T case
// (`CRITIQS_CASES=T` runs them all, and only them) or CRITIQS_TIER2=1 beside
// the A cases, until tier 2 is built: then TIER2_BY_DEFAULT below turns true
// and the plain command runs them too.
//
// Settings are the two scripts' (see checklist.ts and check-overlay.ts).
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratchRoot } from "./acceptance/sites.ts";

const here = fileURLToPath(new URL("../", import.meta.url));
const evidence = process.env.CRITIQS_EVIDENCE_DIR ?? join(scratchRoot(), `critiqs-acceptance-${Date.now()}`);
await mkdir(evidence, { recursive: true });

/** Whether the plain command runs tier 2's cases too: false until sign-in and the Critiqs window are built. */
const TIER2_BY_DEFAULT = false;
const picked = (process.env.CRITIQS_CASES ?? "").split(",").map((part) => part.trim()).filter(Boolean);
const tierA = picked.length === 0 || picked.some((part) => !part.startsWith("T"));
const tier2 = picked.some((part) => part.startsWith("T")) || (picked.length === 0 && (TIER2_BY_DEFAULT || process.env.CRITIQS_TIER2 === "1"));

const summary: string[] = [];
let failed = false;
const scripts = [
  ...(tierA ? ([["checklist", ["bun", "scripts/checklist.ts"]], ["overlay", ["bun", "scripts/check-overlay.ts"]]] as const) : []),
  ...(tier2 ? ([["tier2", ["bun", "scripts/check-tier2.ts"]]] as const) : []),
];
for (const [name, command] of scripts) {
  const child = Bun.spawn([...command], { cwd: here, env: { ...process.env, CRITIQS_EVIDENCE_DIR: join(evidence, name) }, stdout: "inherit", stderr: "inherit" });
  const code = await child.exited;
  failed ||= code !== 0;
  const results = await Bun.file(join(evidence, name, "results.md")).text().catch(() => "");
  summary.push(`${name}: ${/^Result: .*$/m.exec(results)?.[0] ?? `no results (exit ${code})`}`);
}
if (tierA) await documentsCase();
console.log(`\n${summary.join("\n")}\nEvidence: ${evidence}`);
process.exit(failed ? 1 : 0);

/** The documents (A13), each case's outcome from Bun's JUnit report: its console output lists passing tests only in some terminals. */
async function documentsCase() {
  const report = join(evidence, "documents.xml");
  const documents = Bun.spawn(["bun", "test", "./test/documents.test.ts", "--reporter=junit", `--reporter-outfile=${report}`], { cwd: here, stdout: "pipe", stderr: "pipe" });
  const output = (await new Response(documents.stdout).text()) + (await new Response(documents.stderr).text());
  const documentsCode = await documents.exited;
  failed ||= documentsCode !== 0;
  await Bun.write(join(evidence, "documents.txt"), output);
  const xml = await Bun.file(report).text().catch(() => "");
  const outcomes = [...xml.matchAll(/<testcase name="(A13\.\d+)[^"]*"[^>]*?(\/?)>/g)].map((match) => `(${match[2] === "/" || !/^\s*<(failure|error|skipped)\b/.test(xml.slice((match.index ?? 0) + match[0].length)) ? "pass" : "fail"}) ${match[1]}`);
  summary.push(`documents (A13): ${outcomes.join("; ") || `no report (exit ${documentsCode})`}`);
}

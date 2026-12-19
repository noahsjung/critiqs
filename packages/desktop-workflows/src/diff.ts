// Pure unified diff builder for Critiqs Desktop install previews.
// Zero Node imports so it runs safely in both Node and browser environments.

import type { UnifiedFileDiff } from "./client.ts";

export interface BuildUnifiedFileDiffInput {
  filePath: string;
  relativePath: string;
  original: string | null;
  updated: string;
  kind: UnifiedFileDiff["kind"];
  contextLines?: number;
}

interface ParsedContent {
  lines: string[];
  hasTrailingNewline: boolean;
}

type EditOp =
  | { kind: "equal"; oldIndex: number; newIndex: number; text: string }
  | { kind: "delete"; oldIndex: number; newIndex: number; text: string }
  | { kind: "insert"; oldIndex: number; newIndex: number; text: string };

const MAX_LCS_CELLS = 2000 * 2000;
const NO_NEWLINE_MARKER = "\\ No newline at end of file";

function parseContent(text: string): ParsedContent {
  if (text === "") {
    return { lines: [], hasTrailingNewline: false };
  }
  const hasTrailingNewline = text.endsWith("\n");
  const normalized = hasTrailingNewline ? text.slice(0, -1) : text;
  const rawLines = normalized.split(/\r?\n/);
  // When text ended with "\r\n", strip the trailing "\r" left by slice(0, -1).
  if (hasTrailingNewline && rawLines.length > 0) {
    const lastIdx = rawLines.length - 1;
    const last = rawLines[lastIdx];
    if (last !== undefined && last.endsWith("\r")) {
      rawLines[lastIdx] = last.slice(0, -1);
    }
  }
  return { lines: rawLines, hasTrailingNewline };
}

function toPosixHeaderPath(relativePath: string): string {
  return relativePath.replaceAll("\\", "/").replace(/^\.?\//, "");
}

function buildMiddleOps(oldLines: readonly string[], newLines: readonly string[], startOffset: number, newStartOffset: number): EditOp[] {
  const m = oldLines.length;
  const n = newLines.length;

  if (m === 0 && n === 0) return [];
  if (m === 0) {
    const ops: EditOp[] = [];
    for (let j = 0; j < n; j++) {
      ops.push({ kind: "insert", oldIndex: startOffset, newIndex: newStartOffset + j, text: newLines[j] ?? "" });
    }
    return ops;
  }
  if (n === 0) {
    const ops: EditOp[] = [];
    for (let i = 0; i < m; i++) {
      ops.push({ kind: "delete", oldIndex: startOffset + i, newIndex: newStartOffset, text: oldLines[i] ?? "" });
    }
    return ops;
  }

  // Bound quadratic LCS table memory/time on very large edits by emitting one replace block.
  if (m * n > MAX_LCS_CELLS) {
    const ops: EditOp[] = [];
    for (let i = 0; i < m; i++) {
      ops.push({ kind: "delete", oldIndex: startOffset + i, newIndex: newStartOffset, text: oldLines[i] ?? "" });
    }
    for (let j = 0; j < n; j++) {
      ops.push({ kind: "insert", oldIndex: startOffset + m, newIndex: newStartOffset + j, text: newLines[j] ?? "" });
    }
    return ops;
  }

  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);

  for (let i = m - 1; i >= 0; i--) {
    const oldLine = oldLines[i];
    const rowOffset = i * stride;
    const nextRowOffset = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (oldLine === newLines[j]) {
        dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRowOffset + j] ?? 0;
        const right = dp[rowOffset + j + 1] ?? 0;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const ops: EditOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const oldLine = oldLines[i] ?? "";
    const newLine = newLines[j] ?? "";
    if (oldLine === newLine) {
      ops.push({ kind: "equal", oldIndex: startOffset + i, newIndex: newStartOffset + j, text: oldLine });
      i++;
      j++;
    } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + (j + 1)] ?? 0)) {
      ops.push({ kind: "delete", oldIndex: startOffset + i, newIndex: newStartOffset + j, text: oldLine });
      i++;
    } else {
      ops.push({ kind: "insert", oldIndex: startOffset + i, newIndex: newStartOffset + j, text: newLine });
      j++;
    }
  }
  while (i < m) {
    ops.push({ kind: "delete", oldIndex: startOffset + i, newIndex: newStartOffset + j, text: oldLines[i] ?? "" });
    i++;
  }
  while (j < n) {
    ops.push({ kind: "insert", oldIndex: startOffset + i, newIndex: newStartOffset + j, text: newLines[j] ?? "" });
    j++;
  }
  return ops;
}

function buildEditOps(oldParsed: ParsedContent, newParsed: ParsedContent): EditOp[] {
  const oldLines = oldParsed.lines;
  const newLines = newParsed.lines;
  const minLen = Math.min(oldLines.length, newLines.length);

  let prefix = 0;
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  // If trailing newline differs on a non-empty file, pull back the last line
  // from the shared suffix/prefix so the hunk carries the no-newline marker.
  const trailingNewlineDiff =
    oldLines.length > 0 &&
    newLines.length > 0 &&
    oldParsed.hasTrailingNewline !== newParsed.hasTrailingNewline;
  const trailingNewlineOnlyDiff =
    trailingNewlineDiff &&
    prefix + suffix === oldLines.length &&
    prefix + suffix === newLines.length;
  let forceLastLineReplace = false;
  if (trailingNewlineDiff) {
    if (suffix > 0) {
      suffix--;
      forceLastLineReplace = true;
    } else if (trailingNewlineOnlyDiff && prefix > 0) {
      prefix--;
      forceLastLineReplace = true;
    }
  }

  const ops: EditOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ kind: "equal", oldIndex: i, newIndex: i, text: oldLines[i] ?? "" });
  }

  const midTailTrim = forceLastLineReplace ? 1 : 0;
  const oldMidEnd = oldLines.length - suffix - midTailTrim;
  const newMidEnd = newLines.length - suffix - midTailTrim;
  const oldMid = oldLines.slice(prefix, oldMidEnd);
  const newMid = newLines.slice(prefix, newMidEnd);
  ops.push(...buildMiddleOps(oldMid, newMid, prefix, prefix));
  if (forceLastLineReplace) {
    ops.push({
      kind: "delete",
      oldIndex: oldMidEnd,
      newIndex: newMidEnd,
      text: oldLines[oldMidEnd] ?? "",
    });
    ops.push({
      kind: "insert",
      oldIndex: oldMidEnd + 1,
      newIndex: newMidEnd,
      text: newLines[newMidEnd] ?? "",
    });
  }

  const oldSuffixStart = oldLines.length - suffix;
  const newSuffixStart = newLines.length - suffix;
  for (let k = 0; k < suffix; k++) {
    ops.push({
      kind: "equal",
      oldIndex: oldSuffixStart + k,
      newIndex: newSuffixStart + k,
      text: oldLines[oldSuffixStart + k] ?? "",
    });
  }

  return ops;
}

interface HunkRange {
  start: number;
  end: number;
}

function groupHunkRanges(ops: readonly EditOp[], contextLines: number): HunkRange[] {
  const ranges: HunkRange[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op === undefined || op.kind === "equal") continue;
    const start = Math.max(0, i - contextLines);
    const end = Math.min(ops.length, i + contextLines + 1);
    const prev = ranges[ranges.length - 1];
    if (prev !== undefined && start <= prev.end) {
      prev.end = end;
    } else {
      ranges.push({ start, end });
    }
  }
  return ranges;
}

/** Builds a standard unified diff for a single file without touching disk or Node APIs. */
export function buildUnifiedFileDiff(input: BuildUnifiedFileDiffInput): UnifiedFileDiff {
  const isNewFile = input.original === null;
  const headerPath = toPosixHeaderPath(input.relativePath);
  const oldHeader = isNewFile ? "--- /dev/null" : `--- a/${headerPath}`;
  const newHeader = `+++ b/${headerPath}`;

  if (!isNewFile && input.original === input.updated) {
    return {
      filePath: input.filePath,
      relativePath: input.relativePath,
      isNewFile: false,
      unifiedDiff: "",
      additions: 0,
      deletions: 0,
      kind: input.kind,
    };
  }

  const oldParsed = parseContent(input.original ?? "");
  const newParsed = parseContent(input.updated);

  if (oldParsed.lines.length === 0 && newParsed.lines.length === 0) {
    return {
      filePath: input.filePath,
      relativePath: input.relativePath,
      isNewFile,
      unifiedDiff: isNewFile ? `${oldHeader}\n${newHeader}` : "",
      additions: 0,
      deletions: 0,
      kind: input.kind,
    };
  }

  const contextLines = Math.max(0, input.contextLines ?? 3);
  const ops = buildEditOps(oldParsed, newParsed);
  const ranges = groupHunkRanges(ops, contextLines);

  if (ranges.length === 0) {
    return {
      filePath: input.filePath,
      relativePath: input.relativePath,
      isNewFile,
      unifiedDiff: isNewFile ? `${oldHeader}\n${newHeader}` : "",
      additions: 0,
      deletions: 0,
      kind: input.kind,
    };
  }

  let additions = 0;
  let deletions = 0;
  const outLines: string[] = [oldHeader, newHeader];
  const oldLastIndex = oldParsed.lines.length - 1;
  const newLastIndex = newParsed.lines.length - 1;

  for (const range of ranges) {
    const hunkOps = ops.slice(range.start, range.end);
    let oldCount = 0;
    let newCount = 0;
    const firstOp = hunkOps[0];
    let oldStart = firstOp ? firstOp.oldIndex + 1 : 0;
    let newStart = firstOp ? firstOp.newIndex + 1 : 0;

    for (const op of hunkOps) {
      if (op.kind === "equal") {
        oldCount++;
        newCount++;
      } else if (op.kind === "delete") {
        oldCount++;
        deletions++;
      } else {
        newCount++;
        additions++;
      }
    }

    if (oldCount === 0) oldStart = firstOp ? firstOp.oldIndex : 0;
    if (newCount === 0) newStart = firstOp ? firstOp.newIndex : 0;

    outLines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);

    for (const op of hunkOps) {
      if (op.kind === "equal") {
        outLines.push(` ${op.text}`);
        if (
          op.oldIndex === oldLastIndex &&
          op.newIndex === newLastIndex &&
          !oldParsed.hasTrailingNewline &&
          !newParsed.hasTrailingNewline
        ) {
          outLines.push(NO_NEWLINE_MARKER);
        }
      } else if (op.kind === "delete") {
        outLines.push(`-${op.text}`);
        if (op.oldIndex === oldLastIndex && !oldParsed.hasTrailingNewline) {
          outLines.push(NO_NEWLINE_MARKER);
        }
      } else {
        outLines.push(`+${op.text}`);
        if (op.newIndex === newLastIndex && !newParsed.hasTrailingNewline) {
          outLines.push(NO_NEWLINE_MARKER);
        }
      }
    }
  }

  return {
    filePath: input.filePath,
    relativePath: input.relativePath,
    isNewFile,
    unifiedDiff: outLines.join("\n"),
    additions,
    deletions,
    kind: input.kind,
  };
}

/** Joins non-empty per-file unified diffs into one combined patch string. */
export function formatCombinedUnifiedDiff(diffs: readonly UnifiedFileDiff[]): string {
  return diffs
    .map((diff) => diff.unifiedDiff)
    .filter((text) => text.trim() !== "")
    .join("\n");
}

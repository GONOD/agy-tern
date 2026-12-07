import type { TspDiffHunk } from "@oh-my-pi/pi-wire";

/**
 * Builds compact unified diff hunks between `oldText` and `newText`.
 * Falls back cleanly to a single hunk for very large inputs to keep rendering instant.
 */
export function buildDiffHunks(
  oldText: string | null | undefined,
  newText: string,
  contextLines = 3,
): TspDiffHunk[] {
  const oldLines = oldText == null || oldText === "" ? [] : splitLines(oldText);
  const newLines = newText === "" ? [] : splitLines(newText);

  if (oldLines.length === 0 && newLines.length === 0) return [];
  if (oldLines.length === 0) {
    return [
      {
        oldStart: 0,
        newStart: 1,
        lines: newLines.map(line => `+${line}`),
      },
    ];
  }
  if (newLines.length === 0) {
    return [
      {
        oldStart: 1,
        newStart: 0,
        lines: oldLines.map(line => `-${line}`),
      },
    ];
  }

  // Fast guard for huge files so TUI frame times stay <16ms
  if (oldLines.length * newLines.length > 160_000) {
    return [
      {
        oldStart: 1,
        newStart: 1,
        lines: [...oldLines.map(l => `-${l}`), ...newLines.map(l => `+${l}`)],
      },
    ];
  }

  // LCS matrix for clean line-level hunks
  const m = oldLines.length;
  const n = newLines.length;
  const dp = new Int32Array((m + 1) * (n + 1));
  const stride = n + 1;
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)]! + 1;
      } else {
        const a = dp[(i + 1) * stride + j]!;
        const b = dp[i * stride + (j + 1)]!;
        dp[i * stride + j] = a >= b ? a : b;
      }
    }
  }

  type Op = { kind: " " | "-" | "+"; text: string; oldLine: number; newLine: number };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  let oldNum = 1;
  let newNum = 1;

  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: " ", text: oldLines[i]!, oldLine: oldNum, newLine: newNum });
      i += 1;
      j += 1;
      oldNum += 1;
      newNum += 1;
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
      ops.push({ kind: "-", text: oldLines[i]!, oldLine: oldNum, newLine: newNum });
      i += 1;
      oldNum += 1;
    } else {
      ops.push({ kind: "+", text: newLines[j]!, oldLine: oldNum, newLine: newNum });
      j += 1;
      newNum += 1;
    }
  }
  while (i < m) {
    ops.push({ kind: "-", text: oldLines[i]!, oldLine: oldNum, newLine: newNum });
    i += 1;
    oldNum += 1;
  }
  while (j < n) {
    ops.push({ kind: "+", text: newLines[j]!, oldLine: oldNum, newLine: newNum });
    j += 1;
    newNum += 1;
  }

  const changedIndices: number[] = [];
  for (let k = 0; k < ops.length; k += 1) {
    if (ops[k]!.kind !== " ") changedIndices.push(k);
  }
  if (changedIndices.length === 0) return [];

  const hunks: TspDiffHunk[] = [];
  let idx = 0;
  while (idx < changedIndices.length) {
    const startChange = changedIndices[idx]!;
    let endChange = startChange;
    while (
      idx + 1 < changedIndices.length &&
      changedIndices[idx + 1]! - endChange <= contextLines * 2 + 1
    ) {
      idx += 1;
      endChange = changedIndices[idx]!;
    }
    const start = Math.max(0, startChange - contextLines);
    const end = Math.min(ops.length, endChange + contextLines + 1);
    const slice = ops.slice(start, end);
    const first = slice[0]!;
    hunks.push({
      oldStart: first.oldLine,
      newStart: first.newLine,
      lines: slice.map(op => `${op.kind}${op.text}`),
    });
    idx += 1;
  }

  return hunks;
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

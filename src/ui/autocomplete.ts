import * as fs from "node:fs";
import * as path from "node:path";
import type { AvailableCommand } from "@agentclientprotocol/sdk/unstable";

export interface CompletionItem {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly kind: "command" | "file" | "dir";
  readonly icon?: string;
}

export interface LocalCommandDef {
  readonly name: string;
  readonly description: string;
}

export const LOCAL_COMMANDS: readonly LocalCommandDef[] = [
  { name: "model", description: "Switch model & thinking level (Ctrl+P)" },
  { name: "mode", description: "Switch execution mode (Shift+Tab)" },
  { name: "usage", description: "Show plan tier & session context usage" },
  { name: "resume", description: "Resume a previous session" },
  { name: "sessions", description: "Browse and resume sessions" },
  { name: "new", description: "Start a fresh Antigravity session" },
  { name: "clear", description: "Clear current transcript view" },
  { name: "quit", description: "Exit agy-tern" },
];

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
]);

export interface WorkspaceFileEntry {
  readonly path: string;
  readonly isDir: boolean;
}

export function scanWorkspaceFiles(rootDir: string, limit = 2000): WorkspaceFileEntry[] {
  const entries: WorkspaceFileEntry[] = [];
  const queue: string[] = [""];

  while (queue.length > 0 && entries.length < limit) {
    const rel = queue.shift()!;
    const abs = rel ? path.join(rootDir, rel) : rootDir;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }

    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const d of dirents) {
      if (entries.length >= limit) break;
      if (d.name.startsWith(".") && d.name !== ".env" && d.name !== ".github") continue;
      if (d.isDirectory() && IGNORED_DIRS.has(d.name)) continue;

      const itemRel = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        entries.push({ path: `${itemRel}/`, isDir: true });
        queue.push(itemRel);
      } else if (d.isFile()) {
        entries.push({ path: itemRel, isDir: false });
      }
    }
  }

  return entries;
}

export function subsequenceScore(query: string, candidate: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  if (c === q) return 10_000;
  if (c.startsWith(q)) return 5_000 - c.length;
  const idx = c.indexOf(q);
  if (idx !== -1) return 2_000 - idx * 5 - c.length;

  let qi = 0;
  let score = 100;
  let streak = 0;
  for (let ci = 0; ci < c.length && qi < q.length; ci += 1) {
    if (c[ci] === q[qi]) {
      qi += 1;
      streak += 1;
      score += streak * 10;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score - c.length : -1;
}

export interface CompletionContext {
  readonly kind: "slash" | "file";
  readonly from: number;
  readonly to: number;
  readonly query: string;
  readonly items: readonly CompletionItem[];
}

export function computeCompletion(
  text: string,
  cursor: number,
  acpCommands: readonly AvailableCommand[],
  workspaceFiles: readonly WorkspaceFileEntry[],
): CompletionContext | null {
  const before = text.slice(0, cursor);

  // Slash command completion only at start of input (single word before first space)
  const slashMatch = /^\/([^\s]*)$/.exec(before);
  if (slashMatch) {
    const query = slashMatch[1] ?? "";
    const merged = new Map<string, CompletionItem>();
    for (const cmd of LOCAL_COMMANDS) {
      merged.set(cmd.name, {
        value: `/${cmd.name}`,
        label: `/${cmd.name}`,
        description: cmd.description,
        kind: "command",
        icon: "command",
      });
    }
    for (const cmd of acpCommands) {
      if (!merged.has(cmd.name)) {
        merged.set(cmd.name, {
          value: `/${cmd.name}`,
          label: `/${cmd.name}`,
          description: cmd.description,
          kind: "command",
          icon: "command",
        });
      }
    }

    const scored = [...merged.values()]
      .map(item => ({ item, score: subsequenceScore(query, item.label.slice(1)) }))
      .filter(entry => entry.score >= 0)
      .sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label))
      .slice(0, 12)
      .map(entry => entry.item);

    if (scored.length === 0) return null;
    return { kind: "slash", from: 0, to: cursor, query, items: scored };
  }

  // @file completion anywhere after whitespace or start of string
  const atMatch = /(?:^|\s)@([^\s]*)$/.exec(before);
  if (atMatch) {
    const query = atMatch[1] ?? "";
    const tokenStart = cursor - query.length - 1; // points to '@'
    const scored = workspaceFiles
      .map(entry => ({
        item: {
          value: `@${entry.path}`,
          label: entry.path,
          kind: entry.isDir ? ("dir" as const) : ("file" as const),
          icon: entry.isDir ? "folder" : "file",
        },
        score: subsequenceScore(query, entry.path),
      }))
      .filter(entry => entry.score >= 0)
      .sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label))
      .slice(0, 15)
      .map(entry => entry.item);

    if (scored.length === 0) return null;
    return { kind: "file", from: tokenStart, to: cursor, query, items: scored };
  }

  return null;
}

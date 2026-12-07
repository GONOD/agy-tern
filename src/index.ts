import * as path from "node:path";
import { runApp } from "./app";

function printHelp(): void {
  process.stdout.write(`agy-tern — Thin interactive OMP/Tern Surface Protocol frontend for agy acp

Usage:
  agy-tern [options]

Options:
  --dangerously-skip-permissions  Pass --dangerously-skip-permissions to agy acp
  --sandbox                       Pass --sandbox to agy acp
  --add-dir <dir>                 Add workspace directory (repeatable)
  -c, --continue                  Resume the most recent session for this cwd
  -r, --resume [sessionId]        Resume a specific session ID (or open picker if omitted)
  --cwd <dir>                     Working directory (default: current directory)
  -h, --help                      Show this help

Shortcuts:
  Ctrl+P / Alt+M   Model & thinking level picker
  Shift+Tab        Cycle execution mode (Default / Accept edits / Plan)
  Ctrl+T           Expand / collapse thinking sections
  Ctrl+O           Expand / collapse tool cards
  Ctrl+C           Cancel running turn (or exit when idle)
`);
}

function parseArgs(argv: readonly string[]) {
  let cwd = process.cwd();
  const acpArgs: string[] = [];
  const additionalDirectories: string[] = [];
  let continueLast = false;
  let resumeSessionId: string | undefined;
  let openResumePicker = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--dangerously-skip-permissions" || arg === "--sandbox") {
      acpArgs.push(arg);
    } else if (arg === "--add-dir") {
      const dir = argv[i + 1];
      if (!dir) throw new Error("--add-dir requires a directory argument");
      i += 1;
      const abs = path.resolve(dir);
      acpArgs.push("--add-dir", abs);
      additionalDirectories.push(abs);
    } else if (arg === "-c" || arg === "--continue") {
      continueLast = true;
    } else if (arg === "-r" || arg === "--resume") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        i += 1;
        resumeSessionId = next;
      } else {
        openResumePicker = true;
      }
    } else if (arg === "--cwd") {
      const dir = argv[i + 1];
      if (!dir) throw new Error("--cwd requires a directory argument");
      i += 1;
      cwd = path.resolve(dir);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { help, cwd, acpArgs, additionalDirectories, continueLast, resumeSessionId, openResumePicker };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  await runApp({
    cwd: opts.cwd,
    acpArgs: opts.acpArgs,
    additionalDirectories: opts.additionalDirectories,
    continueLast: opts.continueLast,
    resumeSessionId: opts.resumeSessionId,
    openResumePicker: opts.openResumePicker,
  });
}

main().catch(err => {
  process.stderr.write(`agy-tern error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});

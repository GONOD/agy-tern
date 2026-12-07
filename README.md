# agy-tern

A [Tern](https://tern.sh) plugin and native **Tern Surface Protocol (TSP)** frontend for the **Antigravity CLI** (`agy acp`).

It connects directly to the unmodified official `agy acp` subprocess over the [Agent Client Protocol (ACP)](https://agentclientprotocol.com) — keeping `agy` in full control of authentication, prompts, tools, and session state — while rendering a rich, native Tern UI inside Tern Agent blocks (or standalone in any terminal).

## Features

- **Drop-in Tern Agent block integration**: hooks Tern's `spawn` event so new Agent blocks automatically launch `agy-tern` instead of `omp` (while leaving explicit commands like `omp --resume ...` untouched).
- **Native Tern Surface Protocol UI**: built on `@oh-my-pi/pi-tui`, with Tern OSC 7 working-directory sync, OSC 7501 agent status & completion notifications (`working` / `done` / `idle` / `blocked` / `error`), live tab titles, and OSC 52 clipboard copy.
- **Full ACP session workflow**:
  - Model & thinking effort picker (`Ctrl+P` / `Alt+M`, `/model`)
  - Execution mode switcher (`Shift+Tab`, `/mode`)
  - Session browser & resume (`-c`/`--continue`, `-r`/`--resume`, `/sessions`, `/resume`, `/new`)
  - Plan HUD, context meter, permission prompts (`1-9`, `Enter`, `Esc`), collapsible thinking sections (`Ctrl+T`), and tool cards with unified diffs (`Ctrl+O`)
  - Slash commands (`/model`, `/mode`, `/usage`, `/resume`, `/sessions`, `/new`, `/clear`, `/quit`) + server-advertised ACP commands and `@file` workspace autocomplete

## Prerequisites

- **Linux or macOS**
- **[Tern](https://tern.sh)** terminal multiplexer (for plugin usage)
- **[Antigravity CLI](https://antigravity.google)** (`agy` on `PATH`, authenticated)
- **[Bun](https://bun.sh)** `>= 1.4.4`

## Installation

### Option 1: Install directly as a Tern plugin (recommended)

```bash
tern plugin install github.com/GONOD/agy-tern
```

Open a new Agent block in Tern — on the first run, `bin/agy-tern` will automatically run `bun install` inside the plugin directory and start `agy-tern`.

*(Optional)* To also make `agy-tern` available as a standalone CLI command in `~/.local/bin`:

```bash
"$(tern plugin dir)/agy-tern/install.sh" --cli-only
```

### Option 2: Clone and install locally (for development or customization)

```bash
git clone https://github.com/GONOD/agy-tern.git
cd agy-tern
./install.sh
```

`./install.sh` installs Bun dependencies, symlinks `~/.local/bin/agy-tern`, and registers the repo with `tern plugin link`. Run `./install.sh --help` for options (`--cli-only`, `--plugin-only`, `--copy`, `--bin-dir`).

## Configuration

By default, Tern Agent blocks launch `agy-tern` with `--dangerously-skip-permissions`.

You can override or disable this in your shell profile (`~/.bashrc`, `~/.zshrc`, `~/.config/fish/config.fish`, etc.) via `AGY_TERN_ARGS`:

```bash
# Disable default flags (enable interactive permission prompts)
export AGY_TERN_ARGS=""

# Or pass custom flags to agy-tern
export AGY_TERN_ARGS="--sandbox"
```

## Standalone CLI Usage

```bash
agy-tern [options]
```

| Option | Description |
| --- | --- |
| `--dangerously-skip-permissions` | Pass `--dangerously-skip-permissions` to `agy acp` |
| `--sandbox` | Pass `--sandbox` to `agy acp` |
| `--add-dir <dir>` | Add workspace directory (repeatable) |
| `-c`, `--continue` | Resume the most recent session for the current directory |
| `-r`, `--resume [sessionId]` | Resume a specific session ID (or open the sessions picker) |
| `--cwd <dir>` | Working directory (defaults to current directory) |
| `-h`, `--help` | Show help |

## Shortcuts & Slash Commands

| Shortcut | Action |
| --- | --- |
| `Ctrl+P` / `Alt+M` | Open model & thinking effort picker |
| `Shift+Tab` | Cycle execution mode (Default / Accept edits / Plan) |
| `Ctrl+T` | Expand / collapse thinking sections |
| `Ctrl+O` | Expand / collapse tool cards |
| `Ctrl+C` | Cancel active turn (or clear input / exit when idle) |
| `Esc` | Close picker or cancel active turn |

Slash commands: `/model`, `/mode`, `/usage`, `/resume [id]`, `/sessions`, `/new`, `/clear`, `/quit`.

## Repository Layout

```text
.
├── plugin.toml          # Tern plugin manifest (id: agy-tern)
├── host.luau            # Tern host hook rewriting bare `omp` spawns
├── bin/agy-tern         # Portable POSIX launcher (auto-installs Bun deps on first run)
├── install.sh           # Helper for local clone installs & CLI symlink
├── src/
│   ├── index.ts         # CLI entry point & argument parser
│   ├── app.tsx          # Main TSP surface, keybindings & Tern OSC integration
│   ├── acp/client.ts    # Thin ACP client over `agy acp`
│   ├── state/store.ts   # Reactive session state store
│   └── ui/              # Composer, transcript, pickers, diff, dock, permissions
└── tests/
    ├── store.test.tsx   # Unit & surface mounting tests
    └── acp-smoke.test.ts# Live integration smoke test against `agy acp`
```

## Development

```bash
bun install
bun run typecheck
bun run test            # Unit tests (no live `agy` required)
bun run test:smoke      # Live smoke test against `agy acp`
```

To reload the plugin after editing `host.luau` or `plugin.toml`:

```bash
tern plugin reload agy-tern
```

## License

[MIT](LICENSE)

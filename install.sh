#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH="" cd -- "$(dirname "$0")" && pwd)"
BIN_DIR="$HOME/.local/bin"
INSTALL_CLI=1
INSTALL_PLUGIN=1
COPY_PLUGIN=0

usage() {
  cat <<'EOF'
Usage: ./install.sh [options]

Installs agy-tern dependencies, links the CLI launcher, and registers the Tern plugin.

Options:
  --cli-only        Only install dependencies and link the `agy-tern` CLI command
  --plugin-only     Only install dependencies and register the Tern plugin
  --copy            Copy plugin into Tern's plugin dir (`tern plugin install --force`)
                    instead of linking this directory (`tern plugin link`)
  --bin-dir <dir>   Directory for the `agy-tern` symlink (default: ~/.local/bin)
  -h, --help        Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --cli-only)
      INSTALL_PLUGIN=0
      ;;
    --plugin-only)
      INSTALL_CLI=0
      ;;
    --copy)
      COPY_PLUGIN=1
      ;;
    --bin-dir)
      shift
      if [ "$#" -eq 0 ]; then
        printf 'install.sh: --bin-dir requires a directory argument\n' >&2
        exit 2
      fi
      BIN_DIR="$1"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'install.sh: unknown option: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

find_bun() {
  if command -v bun >/dev/null 2>&1; then
    command -v bun
    return 0
  fi
  for candidate in \
    "${BUN_INSTALL:-}/bin/bun" \
    "$HOME/.bun/bin/bun" \
    "/opt/homebrew/bin/bun" \
    "/usr/local/bin/bun"
  do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

if ! BUN="$(find_bun)"; then
  printf 'Error: bun (>= 1.4.4) is required. Install it from https://bun.sh\n' >&2
  exit 1
fi

chmod +x "$SCRIPT_DIR/bin/agy-tern"

printf 'Installing dependencies with bun...\n'
(
  cd "$SCRIPT_DIR"
  "$BUN" install --frozen-lockfile || "$BUN" install
)

if [ "$INSTALL_CLI" -eq 1 ]; then
  mkdir -p "$BIN_DIR"
  ln -sfn "$SCRIPT_DIR/bin/agy-tern" "$BIN_DIR/agy-tern"
  printf 'Linked CLI: %s/agy-tern -> %s/bin/agy-tern\n' "$BIN_DIR" "$SCRIPT_DIR"
  case ":${PATH:-}:" in
    *":$BIN_DIR:"*) ;;
    *)
      printf 'Note: %s is not currently in your PATH. Add it to your shell profile.\n' "$BIN_DIR"
      ;;
  esac
fi

if [ "$INSTALL_PLUGIN" -eq 1 ]; then
  if command -v tern >/dev/null 2>&1; then
    if [ "$COPY_PLUGIN" -eq 1 ]; then
      printf 'Installing Tern plugin (copy)...\n'
      tern plugin install "$SCRIPT_DIR" --force
    else
      printf 'Linking Tern plugin...\n'
      tern plugin link "$SCRIPT_DIR"
    fi
    tern plugin list
  else
    printf 'Note: `tern` was not found on PATH; skipped Tern plugin registration.\n' >&2
    printf 'Run `tern plugin link "%s"` once Tern is installed.\n' "$SCRIPT_DIR" >&2
  fi
fi

printf 'Done!\n'

/** @jsxImportSource @oh-my-pi/pi-tui */
import {
  batch,
  computed,
  For,
  Show,
  signal,
  type JSXNode,
  type KeyEvent,
  type PasteEvent,
  type TextEdit,
  type UiNode,
} from "@oh-my-pi/pi-tui";
import type { AppStore } from "../state/store";
import { computeCompletion, type WorkspaceFileEntry } from "./autocomplete";

export interface ComposerCallbacks {
  readonly onSubmit: (text: string) => void;
  readonly onCancel: () => void;
  readonly onBarAction: (act: string) => void;
  readonly onEditorRef?: (node: UiNode) => void;
}

export class ComposerController {
  readonly text = signal<string>("");
  readonly cursor = signal<number>(0);
  readonly selectedCompletion = signal<number>(0);
  readonly workspaceFiles = signal<readonly WorkspaceFileEntry[]>([]);

  #undoStack: Array<{ text: string; cursor: number }> = [];
  #historyIdx = -1;
  #draftBeforeHistory = "";
  readonly #dismissedCompletionKey = signal<string | null>(null);

  readonly completion = computed(() => {
    const t = this.text();
    const c = this.cursor();
    const ctx = computeCompletion(
      t,
      c,
      this.#store.availableCommands(),
      this.workspaceFiles(),
    );
    if (!ctx) {
      return null;
    }
    const key = `${ctx.kind}:${ctx.from}:${ctx.query}`;
    if (this.#dismissedCompletionKey() === key) return null;
    return ctx;
  });

  readonly #store: AppStore;
  readonly callbacks: ComposerCallbacks;
  editorNode: UiNode | null = null;

  constructor(store: AppStore, callbacks: ComposerCallbacks) {
    this.#store = store;
    this.callbacks = callbacks;
  }

  setWorkspaceFiles(files: readonly WorkspaceFileEntry[]): void {
    this.workspaceFiles.set(files);
  }

  applyEdit(event: TextEdit): void {
    const prevText = this.text.peek();
    const prevCursor = this.cursor.peek();
    if (event.len !== prevText.length) return;

    this.#undoStack.push({ text: prevText, cursor: prevCursor });
    if (this.#undoStack.length > 200) this.#undoStack.shift();

    const nextText = prevText.slice(0, event.from) + event.text + prevText.slice(event.to);
    batch(() => {
      this.text.set(nextText);
      this.cursor.set(Math.max(0, Math.min(nextText.length, event.cursor)));
      this.selectedCompletion.set(0);
      this.#historyIdx = -1;
      this.#dismissedCompletionKey.set(null);
    });
  }

  undo(): void {
    const snap = this.#undoStack.pop();
    if (!snap) return;
    batch(() => {
      this.text.set(snap.text);
      this.cursor.set(snap.cursor);
      this.selectedCompletion.set(0);
    });
  }

  insertText(inserted: string): void {
    const prevText = this.text.peek();
    const pos = this.cursor.peek();
    this.applyEdit({
      from: pos,
      to: pos,
      text: inserted,
      cursor: pos + inserted.length,
      len: prevText.length,
    });
  }

  acceptCompletion(itemValue?: string): boolean {
    const ctx = this.completion();
    if (!ctx) return false;
    const items = ctx.items;
    const idx = Math.max(0, Math.min(items.length - 1, this.selectedCompletion.peek()));
    const chosen = itemValue ? items.find(i => i.value === itemValue) : items[idx];
    if (!chosen) return false;

    const prevText = this.text.peek();
    const suffix = chosen.kind === "dir" ? "" : " ";
    const replacement = chosen.value + suffix;
    const nextText = prevText.slice(0, ctx.from) + replacement + prevText.slice(ctx.to);
    const nextCursor = ctx.from + replacement.length;

    this.#undoStack.push({ text: prevText, cursor: this.cursor.peek() });
    batch(() => {
      this.text.set(nextText);
      this.cursor.set(nextCursor);
      this.selectedCompletion.set(0);
      this.#dismissedCompletionKey.set(null);
    });
    return true;
  }

  submit(rawText?: string): void {
    const value = (rawText ?? this.text.peek()).trim();
    if (!value) return;
    batch(() => {
      this.text.set("");
      this.cursor.set(0);
      this.selectedCompletion.set(0);
      this.#historyIdx = -1;
      this.#draftBeforeHistory = "";
      this.#dismissedCompletionKey.set(null);
    });
    this.callbacks.onSubmit(value);
  }

  handleKey(key: KeyEvent): boolean {
    if (key.kind === "release") return false;
    const comp = this.completion();

    if (comp) {
      if (key.id === "up") {
        this.selectedCompletion.update(i => (i <= 0 ? comp.items.length - 1 : i - 1));
        return true;
      }
      if (key.id === "down") {
        this.selectedCompletion.update(i => (i + 1 >= comp.items.length ? 0 : i + 1));
        return true;
      }
      if (key.id === "tab") {
        return this.acceptCompletion();
      }
      if (key.id === "enter") {
        if (comp.kind === "slash") {
          const item = comp.items[this.selectedCompletion.peek()] ?? comp.items[0];
          if (item) {
            this.acceptCompletion(item.value);
            this.submit();
            return true;
          }
        }
        return this.acceptCompletion();
      }
      if (key.id === "escape") {
        this.#dismissedCompletionKey.set(`${comp.kind}:${comp.from}:${comp.query}`);
        this.selectedCompletion.set(0);
        return true;
      }
    }

    if (key.id === "enter") {
      if (this.#store.running()) {
        return true;
      }
      this.submit();
      return true;
    }

    // History navigation on empty prompt or while browsing history
    const history = this.#store.promptHistory.peek();
    const curText = this.text.peek();
    const curPos = this.cursor.peek();
    const onFirstLine = curText.slice(0, curPos).indexOf("\n") === -1;
    const onLastLine = curText.slice(curPos).indexOf("\n") === -1;

    if (key.id === "up" && onFirstLine && (curText === "" || this.#historyIdx >= 0) && history.length > 0) {
      if (this.#historyIdx === -1) {
        this.#draftBeforeHistory = curText;
        this.#historyIdx = history.length - 1;
      } else if (this.#historyIdx > 0) {
        this.#historyIdx -= 1;
      }
      const item = history[this.#historyIdx] ?? "";
      batch(() => {
        this.text.set(item);
        this.cursor.set(item.length);
      });
      return true;
    }

    if (key.id === "down" && onLastLine && this.#historyIdx >= 0) {
      if (this.#historyIdx + 1 < history.length) {
        this.#historyIdx += 1;
        const item = history[this.#historyIdx] ?? "";
        batch(() => {
          this.text.set(item);
          this.cursor.set(item.length);
        });
      } else {
        this.#historyIdx = -1;
        batch(() => {
          this.text.set(this.#draftBeforeHistory);
          this.cursor.set(this.#draftBeforeHistory.length);
        });
      }
      return true;
    }

    return false;
  }

  handlePaste(paste: PasteEvent): boolean {
    if (!paste.text) return false;
    this.insertText(paste.text);
    return true;
  }
}

export function ComposerView(props: {
  readonly store: AppStore;
  readonly controller: ComposerController;
}): JSXNode {
  const sendable = computed(
    () =>
      !props.store.running() &&
      props.controller.completion() === null &&
      props.controller.text().trim().length > 0,
  );

  const modeTone = computed(() => {
    const mode = props.store.currentModeId();
    if (mode === "plan") return "info" as const;
    if (mode === "accept-edits") return "warning" as const;
    return undefined;
  });

  return (
    <col
      key="composer-root"
      role="omp.editor"
      tone={() => (props.store.running() ? "pending" : undefined)}
      onAction={act => {
        if (act === "submit") {
          props.controller.submit();
        } else if (act === "cancel") {
          props.controller.callbacks.onCancel();
        } else {
          props.controller.callbacks.onBarAction(act);
        }
      }}
    >
      <Show when={() => props.store.usage()}>
        {u => {
          const share = u.size > 0 ? Math.min(1, u.used / u.size) : null;
          const pct = u.size > 0 ? `${Math.round((u.used / u.size) * 100)}%` : undefined;
          return (
            <meter
              key="context-meter"
              role="omp.composer.context"
              style="bar"
              value={share}
              thresholds={{ warn: 0.5, bad: 0.9 }}
              label={pct}
              total={u.size > 0 ? `${Math.round(u.size / 1000)}k` : undefined}
              title={`Context: ${u.used.toLocaleString()} / ${u.size.toLocaleString()} tokens`}
            />
          );
        }}
      </Show>

      <row key="line" role="omp.composer.line" align="start" gap="sm">
        <editor
          key="input"
          ref={node => {
            props.controller.editorNode = node;
            props.controller.callbacks.onEditorRef?.(node);
          }}
          text={() => props.controller.text()}
          cursor={() => props.controller.cursor()}
          placeholder={() =>
            props.controller.text() === ""
              ? "Message Antigravity… (/ commands, @ files)"
              : undefined
          }
          sendable={sendable}
          maxLines={8}
          onEdit={event => props.controller.applyEdit(event)}
          onUndo={() => props.controller.undo()}
          onKey={key => props.controller.handleKey(key)}
          onPaste={paste => props.controller.handlePaste(paste)}
          onSend={text => props.controller.submit(text)}
        />
      </row>

      <row key="bar" role="omp.composer.bar" align="center" gap="sm">
        <row
          key="model"
          role="omp.composer.model"
          align="center"
          gap="xs"
          title="Switch model (Ctrl+P)"
          actions={{ click: "status.model" }}
        >
          <Show
            when={() => props.store.currentThoughtLevel()}
            fallback={<icon key="model-icon" name="model" />}
          >
            {level => (
              <effort
                key="effort"
                level={level}
                role="omp.composer.model.effort"
                title={`Thinking effort: ${level}`}
                actions={{ click: "thinking.cycle" }}
              />
            )}
          </Show>
          <text key="model-name" text={() => props.store.currentModelName()} wrap="none" />
          <icon key="chev" name="chev" />
        </row>

        <status key="extras" role="omp.composer.extras" transparent grow={1}>
          <seg
            key="mode"
            role="omp.composer.fact"
            side="left"
            priority={1001}
            spans={() => [{ t: props.store.currentModeName() }]}
            tone={modeTone}
            title="Switch mode (Shift+Tab)"
            actions={{ click: "status.mode" }}
          />
        </status>

        <Show
          when={() => props.store.running()}
          fallback={
            <kbd
              key="send"
              actions={{ click: "submit" }}
              keys={["enter"]}
              role="omp.composer.send"
              tone={() => (props.controller.text().trim().length === 0 ? "muted" : undefined)}
              title="Send  ⏎"
            />
          }
        >
          <text
            key="stop"
            actions={{ click: "cancel" }}
            role="omp.composer.stop"
            text="Stop"
            title="Stop  esc"
            tone="error"
          />
        </Show>
      </row>

      <Show when={() => props.controller.completion()}>
        {comp => {
          const selectedIdx = Math.max(
            0,
            Math.min(comp.items.length - 1, props.controller.selectedCompletion()),
          );
          const selectedValue = comp.items[selectedIdx]?.value ?? null;
          const mark = comp.query;
          return (
            <overlay
              key="complete"
              role="omp.autocomplete"
              anchor={{ caret: "line/input" }}
            >
              <col role="omp.select">
                <list
                  key="list"
                  empty="No items"
                  max={{ lines: 10 }}
                  selected={selectedValue}
                  onSelect={val => {
                    const i = comp.items.findIndex(x => x.value === val);
                    if (i >= 0) props.controller.selectedCompletion.set(i);
                  }}
                  onActivate={val => {
                    props.controller.acceptCompletion(val);
                    if (comp.kind === "slash") props.controller.submit();
                  }}
                >
                  <For each={() => comp.items}>
                    {item => {
                      const raw = item.label;
                      const matchTarget = comp.kind === "slash" ? raw.slice(1) : raw;
                      const matchOffset = comp.kind === "slash" ? 1 : 0;
                      const marked =
                        mark !== "" && matchTarget.toLowerCase().startsWith(mark.toLowerCase())
                          ? mark.length + matchOffset
                          : 0;
                      const spans =
                        marked === 0
                          ? [{ t: raw }]
                          : marked < raw.length
                            ? [{ s: "mark", t: raw.slice(0, marked) }, { t: raw.slice(marked) }]
                            : [{ s: "mark", t: raw }];
                      return (
                        <item
                          key={item.value}
                          icon={item.icon}
                          label={spans}
                          detail={item.description ? [{ t: item.description, s: "muted" }] : undefined}
                        />
                      );
                    }}
                  </For>
                </list>
              </col>
            </overlay>
          );
        }}
      </Show>
    </col>
  );
}

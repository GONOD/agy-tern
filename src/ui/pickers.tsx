/** @jsxImportSource @oh-my-pi/pi-tui */
import { batch, computed, Show, signal, type JSXNode, type KeyEvent, type UiNode } from "@oh-my-pi/pi-tui";
import type { TspPickerItem, TspPickerLevel } from "@oh-my-pi/pi-wire";
import type { AppStore } from "../state/store";
import { subsequenceScore } from "./autocomplete";

export interface PickerCallbacks {
  readonly onSelectModel: (modelId: string) => void;
  readonly onSelectThoughtLevel: (level: string) => void;
  readonly onSelectMode: (modeId: string) => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onClose: () => void;
  readonly onPickerRef: (node: UiNode | null) => void;
}

function handlePickerSearchKey(
  key: KeyEvent,
  querySig: ReturnType<typeof signal<string>>,
  cursorSig: ReturnType<typeof signal<number>>,
): boolean {
  if (key.kind === "release") return false;
  const q = querySig.peek();
  const c = cursorSig.peek();

  if (key.id === "backspace") {
    if (c > 0) {
      batch(() => {
        querySig.set(q.slice(0, c - 1) + q.slice(c));
        cursorSig.set(c - 1);
      });
    }
    return true;
  }
  if (key.id === "ctrl+u") {
    batch(() => {
      querySig.set("");
      cursorSig.set(0);
    });
    return true;
  }
  const txt = key.text;
  if (txt && txt.length > 0 && !key.id.startsWith("ctrl+") && !key.id.startsWith("alt+")) {
    batch(() => {
      querySig.set(q.slice(0, c) + txt + q.slice(c));
      cursorSig.set(c + txt.length);
    });
    return true;
  }
  return false;
}

export function PickerLayer(props: {
  readonly store: AppStore;
  readonly callbacks: PickerCallbacks;
}): JSXNode {
  const query = signal<string>("");
  const cursor = signal<number>(0);
  const selected = signal<string | null>(null);
  const sessionScope = signal<"folder" | "all" | null>(null);

  const resetSearch = () => {
    batch(() => {
      query.set("");
      cursor.set(0);
      selected.set(null);
      sessionScope.set(null);
    });
  };

  const closePicker = () => {
    resetSearch();
    props.callbacks.onClose();
  };

  const filteredModels = computed(() => {
    const models = props.store.availableModels();
    const q = query().trim();
    if (!q) return models;
    return models
      .map(m => ({ m, score: Math.max(subsequenceScore(q, m.name), subsequenceScore(q, m.value)) }))
      .filter(x => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map(x => x.m);
  });

  const activeSessionTab = computed<"folder" | "all">(() => {
    const chosen = sessionScope();
    if (chosen) return chosen;
    const cwd = props.store.cwd();
    const hasFolderMatches = props.store.sessionsList().some(s => s.cwd === cwd);
    return hasFolderMatches ? "folder" : "all";
  });

  const scopedSessions = computed(() => {
    const list = props.store.sessionsList();
    if (activeSessionTab() === "all") return list;
    const cwd = props.store.cwd();
    return list.filter(s => s.cwd === cwd);
  });

  const filteredSessions = computed(() => {
    const list = scopedSessions();
    const q = query().trim();
    if (!q) return list;
    return list
      .map(s => ({
        s,
        score: Math.max(
          subsequenceScore(q, s.title ?? ""),
          subsequenceScore(q, s.sessionId),
          subsequenceScore(q, s.cwd),
        ),
      }))
      .filter(x => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map(x => x.s);
  });

  const modelItems = computed<TspPickerItem[]>(() => {
    const currentModel = props.store.currentModelId();
    return props.store.availableModels().map(m => ({
      id: m.value,
      label: m.name,
      detail: m.value,
      mono: true,
      dot: m.value === currentModel ? "success" : undefined,
    }));
  });

  const modelLevel = computed<TspPickerLevel | null>(() => {
    const thoughtLevels = props.store.availableThoughtLevels();
    const currentThought = props.store.currentThoughtLevel();
    if (thoughtLevels.length === 0 || !currentThought) return null;
    return {
      label: "Thinking",
      icon: "brain",
      steps: thoughtLevels.map(t => ({ id: t.value, label: t.name })),
      value: currentThought,
      keys: ["left", "right"],
    };
  });

  const selectedModelId = computed(() => {
    const f = filteredModels();
    const cur = selected() ?? props.store.currentModelId();
    if (cur && f.some(m => m.value === cur)) return cur;
    return f[0]?.value ?? null;
  });

  const modeItems = computed<TspPickerItem[]>(() => {
    const currentMode = props.store.currentModeId();
    return props.store.availableModes().map(m => ({
      id: m.value,
      label: m.name,
      detail: m.description ?? m.value,
      dot: m.value === currentMode ? "success" : undefined,
    }));
  });

  const selectedModeId = computed(() => {
    const modes = props.store.availableModes();
    const cur = selected() ?? props.store.currentModeId();
    if (cur && modes.some(m => m.value === cur)) return cur;
    return modes[0]?.value ?? null;
  });

  const sessionItems = computed<TspPickerItem[]>(() => {
    const currentSid = props.store.sessionId();
    return scopedSessions().map(s => ({
      id: s.sessionId,
      label: s.title?.trim() || s.sessionId.slice(0, 12),
      detail: s.cwd,
      facts: s.updatedAt ? { when: s.updatedAt } : undefined,
      dot: s.sessionId === currentSid ? "success" : undefined,
    }));
  });

  const selectedSessionId = computed(() => {
    const f = filteredSessions();
    const cur = selected() ?? props.store.sessionId();
    if (cur && f.some(s => s.sessionId === cur)) return cur;
    return f[0]?.sessionId ?? null;
  });

  return (
    <Show when={() => props.store.activePicker()}>
      {kind => {
        if (kind === "model") {
          return (
            <picker
              key="model-picker"
              ref={node => props.callbacks.onPickerRef(node)}
              icon="cpu"
              noun="models"
              size="md"
              anchor="composer"
              search="list"
              density="snug"
              layout="rows"
              preview="none"
              query={() => query()}
              cursor={() => cursor()}
              placeholder="Search models…"
              items={modelItems}
              order={() => filteredModels().map(m => m.value)}
              selected={selectedModelId}
              current={() => {
                const cur = props.store.currentModelId();
                return cur ? [cur] : undefined;
              }}
              total={() => props.store.availableModels().length}
              level={modelLevel}
              actions={[
                { id: "select", label: "Select", keys: ["enter"], primary: true },
                { id: "close", label: "Close", keys: ["esc"], end: true },
              ]}
              onSelect={item => selected.set(item)}
              onActivate={item => {
                props.callbacks.onSelectModel(item);
                closePicker();
              }}
              onAction={(act, event) => {
                if (act === "close") closePicker();
                else if (act === "select") {
                  const chosen = selectedModelId();
                  if (chosen) {
                    props.callbacks.onSelectModel(chosen);
                    closePicker();
                  }
                } else if (act === "level" && event.value) {
                  props.callbacks.onSelectThoughtLevel(event.value);
                }
              }}
              onKey={key => {
                if (key.id === "escape") {
                  closePicker();
                  return true;
                }
                const thoughtLevels = props.store.availableThoughtLevels();
                const currentThought = props.store.currentThoughtLevel();
                const stepThought =
                  key.id === "alt+left" ||
                  key.id === "alt+right" ||
                  ((key.id === "left" || key.id === "right") && query.peek() === "");
                if (stepThought && thoughtLevels.length > 0) {
                  const idx = thoughtLevels.findIndex(t => t.value === currentThought);
                  const delta = key.id === "right" || key.id === "alt+right" ? 1 : -1;
                  const next =
                    thoughtLevels[(idx + delta + thoughtLevels.length) % thoughtLevels.length];
                  if (next) props.callbacks.onSelectThoughtLevel(next.value);
                  return true;
                }
                return handlePickerSearchKey(key, query, cursor);
              }}
            />
          );
        }

        if (kind === "mode") {
          return (
            <picker
              key="mode-picker"
              ref={node => props.callbacks.onPickerRef(node)}
              icon="sliders"
              title="Execution Mode"
              noun="modes"
              size="md"
              anchor="composer"
              density="snug"
              layout="rows"
              preview="none"
              query={null}
              items={modeItems}
              selected={selectedModeId}
              current={() => [props.store.currentModeId()]}
              total={() => props.store.availableModes().length}
              actions={[
                { id: "select", label: "Switch", keys: ["enter"], primary: true },
                { id: "close", label: "Close", keys: ["esc"], end: true },
              ]}
              onSelect={item => selected.set(item)}
              onActivate={item => {
                props.callbacks.onSelectMode(item);
                closePicker();
              }}
              onAction={act => {
                if (act === "close") closePicker();
                else if (act === "select") {
                  const chosen = selectedModeId();
                  if (chosen) {
                    props.callbacks.onSelectMode(chosen);
                    closePicker();
                  }
                }
              }}
              onKey={key => {
                if (key.id === "escape") {
                  closePicker();
                  return true;
                }
                return false;
              }}
            />
          );
        }

        // Sessions picker
        return (
          <picker
            key="sessions-picker"
            ref={node => props.callbacks.onPickerRef(node)}
            icon="history"
            title="Resume Session"
            noun="sessions"
            size="lg"
            anchor="composer"
            layout="cards"
            preview="none"
            tabs={() => {
              const cwd = props.store.cwd();
              const allList = props.store.sessionsList();
              const folderCount = allList.filter(s => s.cwd === cwd).length;
              return [
                { id: "folder", label: "Current folder", count: folderCount },
                { id: "all", label: "All projects", count: allList.length },
              ];
            }}
            tab={activeSessionTab}
            columns={[{ id: "when", format: "time" }]}
            query={() => query()}
            cursor={() => cursor()}
            placeholder="Search sessions…"
            items={sessionItems}
            order={() => filteredSessions().map(s => s.sessionId)}
            selected={selectedSessionId}
            current={() => {
              const sid = props.store.sessionId();
              return sid ? [sid] : undefined;
            }}
            total={() => scopedSessions().length}
            state={() =>
              props.store.sessionsLoading()
                ? "loading"
                : props.store.sessionsError()
                  ? "error"
                  : "ready"
            }
            message={() => props.store.sessionsError() ?? undefined}
            empty={() =>
              activeSessionTab() === "all"
                ? "No saved sessions yet"
                : "No sessions in this folder yet (Tab for all projects)"
            }
            actions={[
              { id: "select", label: "Resume", keys: ["enter"], primary: true },
              { id: "close", label: "Close", keys: ["esc"], end: true },
            ]}
            onSelect={item => selected.set(item)}
            onActivate={item => {
              props.callbacks.onSelectSession(item);
              closePicker();
            }}
            onAction={(act, event) => {
              if (act === "close") closePicker();
              else if (act === "tab" && (event.value === "folder" || event.value === "all")) {
                sessionScope.set(event.value);
                selected.set(null);
              } else if (act === "select") {
                const chosen = selectedSessionId();
                if (chosen) {
                  props.callbacks.onSelectSession(chosen);
                  closePicker();
                }
              }
            }}
            onKey={key => {
              if (key.id === "escape") {
                closePicker();
                return true;
              }
              if (key.id === "tab") {
                sessionScope.set(activeSessionTab() === "folder" ? "all" : "folder");
                selected.set(null);
                return true;
              }
              return handlePickerSearchKey(key, query, cursor);
            }}
          />
        );
      }}
    </Show>
  );
}

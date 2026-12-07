/** @jsxImportSource @oh-my-pi/pi-tui */
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createSurface,
  effect,
  Show,
  startHost,
  untrack,
  type Host,
  type KeyEvent,
  type Surface,
  type UiNode,
} from "@oh-my-pi/pi-tui";
import { currentTheme, ThemeController } from "@oh-my-pi/pi-tui/theme/runtime";
import "@oh-my-pi/pi-tui/term/painters/index";
import { AgyAcpClient } from "./acp/client";
import { AppStore, formatFallbackTitle } from "./state/store";
import { scanWorkspaceFiles } from "./ui/autocomplete";
import { ComposerController, ComposerView } from "./ui/composer";
import { PlanHud, WorkingRow } from "./ui/dock";
import { PermissionPrompt } from "./ui/permission";
import { PickerLayer } from "./ui/pickers";
import { Transcript } from "./ui/transcript";

export interface AppLaunchOptions {
  readonly cwd: string;
  readonly acpArgs: string[];
  readonly additionalDirectories: string[];
  readonly continueLast: boolean;
  readonly resumeSessionId?: string;
  readonly openResumePicker?: boolean;
}

export async function runApp(options: AppLaunchOptions): Promise<void> {
  const store = new AppStore();
  store.cwd.set(options.cwd);

  const themeController = new ThemeController();
  themeController.initSync();

  let host: Host | null = null;
  let surface: Surface | null = null;
  let editorNode: UiNode | null = null;
  let pickerNode: UiNode | null = null;
  let lastCtrlCAt = 0;
  let quitting = false;

  const client = new AgyAcpClient({
    args: options.acpArgs,
    handlers: {
      onSessionUpdate: notification => {
        store.applySessionUpdate(notification.update);
      },
      onRequestPermission: async request => {
        return await store.requestPermission(request);
      },
      onExit: (code, sig) => {
        if (!quitting) {
          store.status.set("closed");
          store.errorMessage.set(
            `agy acp exited (${code !== null ? `code ${code}` : `signal ${sig}`})`,
          );
        }
      },
    },
  });

  const focusDefault = () => {
    if (!surface) return;
    if (pickerNode) {
      surface.focus(pickerNode);
    } else if (editorNode) {
      surface.focus(editorNode);
    }
  };

  const openSessionsPicker = async () => {
    store.activePicker.set("sessions");
    store.sessionsLoading.set(true);
    store.sessionsError.set(null);
    try {
      const res = await client.listSessions();
      store.sessionsList.set(res.sessions);
    } catch (err) {
      store.sessionsError.set(err instanceof Error ? err.message : String(err));
    } finally {
      store.sessionsLoading.set(false);
    }
  };

  const switchModel = async (modelId: string) => {
    const sid = store.sessionId.peek();
    if (!sid) return;
    try {
      const res = await client.setConfigOption(sid, "model", modelId);
      store.configOptions.set(res.configOptions);
    } catch (err) {
      store.errorMessage.set(err instanceof Error ? err.message : String(err));
    }
  };

  const switchThoughtLevel = async (level: string) => {
    const sid = store.sessionId.peek();
    if (!sid) return;
    try {
      const res = await client.setConfigOption(sid, "thought_level", level);
      store.configOptions.set(res.configOptions);
    } catch (err) {
      store.errorMessage.set(err instanceof Error ? err.message : String(err));
    }
  };

  const switchMode = async (modeId: string) => {
    const sid = store.sessionId.peek();
    if (!sid) return;
    try {
      const modeOpt = untrack(() => store.modeOption());
      if (modeOpt) {
        const res = await client.setConfigOption(sid, modeOpt.id, modeId);
        store.configOptions.set(res.configOptions);
      } else {
        await client.setMode(sid, modeId);
        store.modes.update(prev => (prev ? { ...prev, currentModeId: modeId } : prev));
      }
    } catch (err) {
      store.errorMessage.set(err instanceof Error ? err.message : String(err));
    }
  };

  const cycleMode = async () => {
    const modes = untrack(() => store.availableModes());
    if (modes.length === 0) return;
    const current = untrack(() => store.currentModeId());
    const idx = modes.findIndex(m => m.value === current);
    const next = modes[(idx + 1) % modes.length];
    if (next) await switchMode(next.value);
  };

  const startFreshSession = async () => {
    const prevSid = store.sessionId.peek();
    if (prevSid) {
      await client.closeSession(prevSid);
    }
    store.clearTurns();
    const res = await client.newSession(store.cwd.peek(), options.additionalDirectories);
    store.setSessionMetadata(res.sessionId, res);
  };

  const refreshSessionTitle = async (sessionId: string) => {
    try {
      const listed = await client.listSessions();
      store.sessionsList.set(listed.sessions);
      const found = listed.sessions.find(s => s.sessionId === sessionId);
      if (found?.title?.trim() && store.sessionId.peek() === sessionId) {
        store.sessionTitle.set(found.title.trim());
      }
    } catch {
      // best-effort title sync
    }
  };

  const resumeExistingSession = async (sessionId: string) => {
    const prevSid = store.sessionId.peek();
    const match = store.sessionsList.peek().find(s => s.sessionId === sessionId);
    const targetCwd = match?.cwd ?? store.cwd.peek();
    if (prevSid && prevSid !== sessionId) {
      await client.closeSession(prevSid);
    }
    store.clearTurns();
    if (match?.title?.trim()) {
      store.sessionTitle.set(match.title.trim());
    }
    if (targetCwd !== store.cwd.peek()) {
      store.cwd.set(targetCwd);
    }
    try {
      let res;
      try {
        res = await client.loadSession(
          sessionId,
          targetCwd,
          options.additionalDirectories,
        );
      } catch {
        res = await client.resumeSession(
          sessionId,
          targetCwd,
          options.additionalDirectories,
        );
      }
      store.finalizeReplayedTurns();
      store.setSessionMetadata(sessionId, res);
      if (!store.sessionTitle.peek()) {
        void refreshSessionTitle(sessionId);
      }
    } catch (err) {
      store.errorMessage.set(err instanceof Error ? err.message : String(err));
    }
  };

  const shutdown = async () => {
    if (quitting) return;
    quitting = true;
    const sid = store.sessionId.peek();
    try {
      host?.driver.writeRaw("\x1b]7501;state=clear\x1b\\");
      await host?.stop();
    } catch {
      // ignore
    }
    await client.close(sid);
    process.exit(0);
  };

  const handleSlashCommand = async (raw: string): Promise<boolean> => {
    if (!raw.startsWith("/")) return false;
    const parts = raw.slice(1).trim().split(/\s+/);
    const cmdName = parts[0] ?? "";
    const arg = parts.slice(1).join(" ").trim();
    switch (cmdName) {
      case "model":
        store.activePicker.set("model");
        return true;
      case "mode":
        store.activePicker.set("mode");
        return true;
      case "usage": {
        const tier = store.tier.peek();
        const usage = store.usage.peek();
        const thought = untrack(() => store.currentThoughtLevel());
        const modelStr = thought
          ? `${untrack(() => store.currentModelName())} (${thought})`
          : untrack(() => store.currentModelName());
        let contextStr = "No usage reported yet";
        if (usage && usage.size > 0) {
          const pct = Math.round((usage.used / usage.size) * 100);
          contextStr = `${usage.used.toLocaleString()} / ${usage.size.toLocaleString()} tokens (${pct}%)`;
        }
        const items: Array<{ k: string; v: string }> = [
          { k: "Plan", v: tier?.name ?? "Unknown" },
          { k: "Model", v: modelStr },
          { k: "Mode", v: untrack(() => store.currentModeName()) },
          { k: "Context", v: contextStr },
        ];
        if (usage?.cost) {
          items.push({ k: "Cost", v: `${usage.cost.amount} ${usage.cost.currency}` });
        }
        store.addNotice(
          "Usage & Plan",
          items,
          "Per-model quota bars are not exposed by agy acp; run /usage directly in agy to inspect remaining model quotas.",
        );
        return true;
      }
      case "resume":
        if (arg) {
          await resumeExistingSession(arg);
        } else {
          await openSessionsPicker();
        }
        return true;
      case "sessions":
        await openSessionsPicker();
        return true;
      case "new":
        await startFreshSession();
        return true;
      case "clear":
        store.clearTurns();
        return true;
      case "quit":
      case "exit":
        await shutdown();
        return true;
      default:
        return false;
    }
  };

  const sendPrompt = async (text: string) => {
    if (await handleSlashCommand(text)) return;

    const sid = store.sessionId.peek();
    if (!sid) {
      store.errorMessage.set("Session is not ready yet.");
      return;
    }

    store.addUserTurn(text);
    store.startAssistantTurn();
    try {
      const res = await client.prompt(sid, text);
      store.finishAssistantTurn(res.stopReason);
      if (!store.sessionTitle.peek()) {
        void refreshSessionTitle(sid);
        const timer = setTimeout(() => {
          if (!quitting && store.sessionId.peek() === sid && !store.sessionTitle.peek()) {
            void refreshSessionTitle(sid);
          }
        }, 2500);
        timer.unref?.();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      store.finishAssistantTurn("error", message);
    }
  };

  const composer = new ComposerController(store, {
    onSubmit: text => {
      void sendPrompt(text);
    },
    onCancel: () => {
      const sid = store.sessionId.peek();
      if (sid && untrack(() => store.running())) {
        void client.cancel(sid);
      }
    },
    onBarAction: act => {
      if (act === "status.model") {
        store.activePicker.set("model");
      } else if (act === "status.mode") {
        store.activePicker.set("mode");
      } else if (act === "thinking.cycle") {
        const levels = untrack(() => store.availableThoughtLevels());
        if (levels.length > 0) {
          const cur = untrack(() => store.currentThoughtLevel());
          const idx = levels.findIndex(l => l.value === cur);
          const next = levels[(idx + 1) % levels.length];
          if (next) void switchThoughtLevel(next.value);
        }
      }
    },
    onEditorRef: node => {
      editorNode = node;
      if (!store.activePicker.peek()) {
        surface?.focus(node);
      }
    },
  });

  // Populate @file autocomplete in background
  queueMicrotask(() => {
    composer.setWorkspaceFiles(scanWorkspaceFiles(options.cwd));
  });

  const copyToClipboard = (text: string) => {
    const b64 = Buffer.from(text, "utf8").toString("base64");
    host?.driver.writeRaw(`\x1b]52;c;${b64}\x07`);
  };

  const mountedSurface = createSurface(() => ({
    main: <Transcript store={store} onCopy={copyToClipboard} />,
    dock: (
      <col gap="sm">
        <Show when={() => store.errorMessage()}>
          {err => (
            <card key="err-banner" role="omp.error" tone="error">
              <row key="head" gap="sm">
                <text spans={[{ t: "Request failed", s: "error strong" }]} />
              </row>
              <text propKey="message" role="omp.error.message" spans={[{ t: err, s: "mono" }]} wrap="word" />
            </card>
          )}
        </Show>
        <WorkingRow
          store={store}
          onInterrupt={() => {
            const sid = store.sessionId.peek();
            if (sid && untrack(() => store.running())) void client.cancel(sid);
          }}
        />
        <PlanHud store={store} />
        <PermissionPrompt store={store} />
        <ComposerView store={store} controller={composer} />
      </col>
    ),
    layer: (
      <PickerLayer
        store={store}
        callbacks={{
          onSelectModel: id => {
            void switchModel(id);
          },
          onSelectThoughtLevel: level => {
            void switchThoughtLevel(level);
          },
          onSelectMode: id => {
            void switchMode(id);
          },
          onSelectSession: id => {
            void resumeExistingSession(id);
          },
          onClose: () => {
            pickerNode = null;
            store.activePicker.set(null);
            if (editorNode) surface?.focus(editorNode);
          },
          onPickerRef: node => {
            pickerNode = node;
            if (node) {
              surface?.focus(node);
            } else if (editorNode) {
              surface?.focus(editorNode);
            }
          },
        }}
      />
    ),
  }));
  surface = mountedSurface;
  focusDefault();

  effect(() => {
    const picker = store.activePicker();
    if (!picker) pickerNode = null;
    if (picker && pickerNode) surface?.focus(pickerNode);
    else if (!picker && editorNode) surface?.focus(editorNode);
  });

  const onGlobalKey = (key: KeyEvent): boolean => {
    if (key.kind === "release") return false;

    const pendingPerm = store.pendingPermission.peek();
    if (pendingPerm) {
      if (key.id === "escape") {
        store.cancelPermission();
        return true;
      }
      if (/^[1-9]$/.test(key.id)) {
        const opt = pendingPerm.request.options[Number(key.id) - 1];
        if (opt) {
          store.resolvePermissionOption(opt.optionId);
          return true;
        }
      }
      if (key.id === "enter") {
        const allowOpt =
          pendingPerm.request.options.find(o => o.kind === "allow_once") ??
          pendingPerm.request.options[0];
        if (allowOpt) {
          store.resolvePermissionOption(allowOpt.optionId);
          return true;
        }
      }
    }

    if (key.id === "ctrl+c") {
      if (store.activePicker.peek()) {
        store.activePicker.set(null);
        focusDefault();
        return true;
      }
      if (store.pendingPermission.peek()) {
        store.cancelPermission();
        return true;
      }
      if (untrack(() => store.running())) {
        const sid = store.sessionId.peek();
        if (sid) void client.cancel(sid);
        return true;
      }
      const now = Date.now();
      if (composer.text.peek() === "" || now - lastCtrlCAt < 1200) {
        void shutdown();
        return true;
      }
      lastCtrlCAt = now;
      composer.text.set("");
      composer.cursor.set(0);
      return true;
    }

    if (key.id === "escape") {
      if (store.activePicker.peek()) {
        store.activePicker.set(null);
        focusDefault();
        return true;
      }
      if (untrack(() => store.running())) {
        const sid = store.sessionId.peek();
        if (sid) void client.cancel(sid);
        return true;
      }
    }

    if (key.id === "ctrl+p" || key.id === "alt+m") {
      store.activePicker.update(cur => (cur === "model" ? null : "model"));
      return true;
    }

    if (key.id === "shift+tab") {
      void cycleMode();
      return true;
    }

    if (key.id === "ctrl+t") {
      store.toggleThinkingExpanded();
      return true;
    }

    if (key.id === "ctrl+o") {
      store.toggleToolsExpanded();
      return true;
    }

    return false;
  };

  host = await startHost({
    surface: mountedSurface,
    theme: currentTheme,
    role: "omp.session",
    title: "agy",
    surfaceTitle: "agy",
    version: "0.1.0",
    onKey: onGlobalKey,
  });

  if (host.driver.capabilities) {
    void themeController.applyCapabilities(host.driver.capabilities);
  }
  focusDefault();

  const runningInTern = process.env.TERM_PROGRAM?.toLowerCase() === "tern";
  let lastTitle = "agy";
  let lastReportedCwd = "";
  let lastRunStatus = "";

  effect(() => {
    if (quitting) return;
    const explicit = store.sessionTitle()?.trim();
    let nextTitle = explicit;
    if (!nextTitle) {
      const firstUser = store.turns().find(t => t.kind === "user");
      nextTitle = firstUser ? formatFallbackTitle(firstUser.text) : "agy";
    }
    if (nextTitle !== lastTitle) {
      lastTitle = nextTitle;
      host?.driver.setTitle(nextTitle);
    }
  });

  if (runningInTern) {
    effect(() => {
      if (quitting) return;
      const cwd = path.resolve(store.cwd());
      if (cwd !== lastReportedCwd) {
        lastReportedCwd = cwd;
        host?.driver.writeRaw(`\x1b]7;file://${os.hostname()}${pathToFileURL(cwd).pathname}\x07`);
      }
    });

    effect(() => {
      if (quitting) return;
      let body: string;
      if (store.pendingPermission()) {
        body = "state=blocked:kind=permission:app=agy";
      } else if (store.running()) {
        body = "state=working:app=agy";
      } else if (store.errorMessage()) {
        body = "state=error:app=agy";
      } else {
        body = "state=idle:app=agy";
      }
      if (body !== lastRunStatus) {
        lastRunStatus = body;
        host?.driver.writeRaw(`\x1b]7501;${body}\x1b\\`);
      }
    });
  }

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });

  try {
    await client.connect();
    if (options.resumeSessionId) {
      await resumeExistingSession(options.resumeSessionId);
    } else if (options.continueLast) {
      const listed = await client.listSessions(options.cwd);
      const latest = listed.sessions[0];
      if (latest) {
        await resumeExistingSession(latest.sessionId);
      } else {
        const res = await client.newSession(options.cwd, options.additionalDirectories);
        store.setSessionMetadata(res.sessionId, res);
      }
    } else {
      const res = await client.newSession(options.cwd, options.additionalDirectories);
      store.setSessionMetadata(res.sessionId, res);
      if (options.openResumePicker) {
        await openSessionsPicker();
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const tail = client.stderrTail.slice(-5).join("\n");
    store.status.set("error");
    store.errorMessage.set(tail ? `${msg}\n${tail}` : msg);
  }
}

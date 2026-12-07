import { batch, computed, signal } from "@oh-my-pi/pi-tui";
import type { RunStatus } from "../tern/run-status";
import type {
  AvailableCommand,
  ContentBlock,
  Cost,
  LoadSessionResponse,
  NewSessionResponse,
  PlanEntry,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionResponse,
  SessionConfigOption,
  SessionConfigSelectOption,
  SessionInfo,
  SessionModeState,
  SessionUpdate,
  ToolCallContent,
  ToolCallLocation,
  ToolCallStatus,
  ToolKind,
} from "@agentclientprotocol/sdk/unstable";

export type AppStatus = "connecting" | "ready" | "running" | "error" | "closed";
export type ActivePicker = "model" | "mode" | "sessions" | null;

export interface ThinkingBlock {
  readonly id: string;
  readonly kind: "thinking";
  readonly text: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly collapsedOverride?: boolean;
}

export interface TextBlock {
  readonly id: string;
  readonly kind: "text";
  readonly text: string;
  readonly streaming: boolean;
}

export interface ToolBlock {
  readonly id: string;
  readonly kind: "tool";
  readonly toolCallId: string;
  readonly title: string;
  readonly name?: string | null;
  readonly toolKind?: ToolKind;
  readonly status: ToolCallStatus;
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
  readonly content: readonly ToolCallContent[];
  readonly locations: readonly ToolCallLocation[];
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly collapsedOverride?: boolean;
}

export type AssistantBlock = ThinkingBlock | TextBlock | ToolBlock;

export interface UserTurn {
  readonly id: string;
  readonly kind: "user";
  readonly text: string;
  readonly timestamp: number;
}

export interface AssistantTurn {
  readonly id: string;
  readonly kind: "assistant";
  readonly blocks: readonly AssistantBlock[];
  readonly finalized: boolean;
  readonly stopReason?: string;
  readonly error?: string;
}

export interface NoticeTurn {
  readonly id: string;
  readonly kind: "notice";
  readonly title: string;
  readonly items: readonly { readonly k: string; readonly v: string }[];
  readonly note?: string;
}

export type Turn = UserTurn | AssistantTurn | NoticeTurn;

export interface TierInfo {
  readonly id?: string;
  readonly name?: string;
}

export interface UsageState {
  readonly used: number;
  readonly size: number;
  readonly cost?: Cost | null;
}

export interface PendingPermission {
  readonly request: RequestPermissionRequest;
  readonly resolve: (response: RequestPermissionResponse) => void;
}

export interface SelectOptionItem {
  readonly value: string;
  readonly name: string;
  readonly description?: string | null;
  readonly group?: string;
}

function flattenConfigSelectOptions(opt: SessionConfigOption): SelectOptionItem[] {
  if (opt.type !== "select") return [];
  const out: SelectOptionItem[] = [];
  for (const entry of opt.options) {
    if ("group" in entry) {
      for (const item of entry.options) {
        out.push({
          value: item.value,
          name: item.name,
          description: item.description,
          group: entry.name,
        });
      }
    } else {
      const item = entry as SessionConfigSelectOption;
      out.push({
        value: item.value,
        name: item.name,
        description: item.description,
      });
    }
  }
  return out;
}

function extractTextFromContent(content: ContentBlock): string {
  if (content.type === "text") return content.text;
  if (content.type === "resource_link") return `[${content.name}](${content.uri})`;
  if (content.type === "resource") {
    if ("text" in content.resource) return content.resource.text;
    return `[blob resource: ${content.resource.uri}]`;
  }
  if (content.type === "image") return `[image: ${content.mimeType}]`;
  if (content.type === "audio") return `[audio: ${content.mimeType}]`;
  return "";
}

export function formatFallbackTitle(text: string, maxChars = 48): string {
  const firstLine = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(Boolean);
  if (!firstLine) return "agy";
  const single = firstLine.replace(/\s+/g, " ");
  if (single.length <= maxChars) return single;
  return `${single.slice(0, maxChars - 1).trimEnd()}…`;
}

export class AppStore {
  readonly status = signal<AppStatus>("connecting");
  readonly sessionId = signal<string | null>(null);
  readonly sessionTitle = signal<string | null>(null);
  readonly cwd = signal<string>(process.cwd());
  readonly errorMessage = signal<string | null>(null);
  readonly tier = signal<TierInfo | null>(null);

  readonly turns = signal<readonly Turn[]>([]);
  readonly plan = signal<readonly PlanEntry[]>([]);
  readonly usage = signal<UsageState | null>(null);

  readonly configOptions = signal<readonly SessionConfigOption[]>([]);
  readonly modes = signal<SessionModeState | null>(null);
  readonly availableCommands = signal<readonly AvailableCommand[]>([]);

  readonly pendingPermission = signal<PendingPermission | null>(null);
  readonly activePicker = signal<ActivePicker>(null);

  readonly sessionsList = signal<readonly SessionInfo[]>([]);
  readonly sessionsLoading = signal<boolean>(false);
  readonly sessionsError = signal<string | null>(null);

  readonly expandThinking = signal<boolean>(false);
  readonly expandTools = signal<boolean>(false);
  readonly turnStartedAt = signal<number>(0);
  readonly runStatus = signal<RunStatus>({ state: "idle" });

  readonly promptHistory = signal<readonly string[]>([]);

  #seq = 0;

  readonly running = computed(() => this.status() === "running");

  readonly effectiveRunStatus = computed<RunStatus>(() => {
    const perm = this.pendingPermission();
    if (perm) {
      return {
        state: "blocked",
        kind: "permission",
        msg: perm.request.toolCall.title ?? undefined,
      };
    }
    const base = this.runStatus();
    if (base.state === "working") return base;
    const err = this.errorMessage();
    if (err) {
      return { state: "error", msg: err };
    }
    return base;
  });

  readonly workingLabel = computed<string>(() => {
    const turns = this.turns();
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i]!;
      if (turn.kind !== "assistant" || turn.finalized) continue;
      for (let j = turn.blocks.length - 1; j >= 0; j -= 1) {
        const block = turn.blocks[j]!;
        if (block.kind === "tool" && (block.status === "in_progress" || block.status === "pending")) {
          return block.title;
        }
        if (block.kind === "thinking" && block.finishedAt === undefined) {
          return "Thinking…";
        }
      }
      return "Working…";
    }
    return "Working…";
  });

  readonly modelOption = computed(() =>
    this.configOptions().find(opt => opt.id === "model" || opt.category === "model") ?? null,
  );

  readonly thoughtLevelOption = computed(() =>
    this.configOptions().find(opt => opt.id === "thought_level" || opt.category === "thought_level") ?? null,
  );

  readonly modeOption = computed(() =>
    this.configOptions().find(opt => opt.id === "mode" || opt.category === "mode") ?? null,
  );

  readonly availableModels = computed<SelectOptionItem[]>(() => {
    const opt = this.modelOption();
    return opt ? flattenConfigSelectOptions(opt) : [];
  });

  readonly currentModelId = computed<string | null>(() => {
    const opt = this.modelOption();
    return opt && opt.type === "select" ? opt.currentValue : null;
  });

  readonly currentModelName = computed<string>(() => {
    const id = this.currentModelId();
    if (!id) return "Antigravity";
    const found = this.availableModels().find(m => m.value === id);
    return found?.name ?? id;
  });

  readonly availableThoughtLevels = computed<SelectOptionItem[]>(() => {
    const opt = this.thoughtLevelOption();
    return opt ? flattenConfigSelectOptions(opt) : [];
  });

  readonly currentThoughtLevel = computed<string | null>(() => {
    const opt = this.thoughtLevelOption();
    return opt && opt.type === "select" ? opt.currentValue : null;
  });

  readonly availableModes = computed<SelectOptionItem[]>(() => {
    const opt = this.modeOption();
    if (opt && opt.type === "select") {
      return flattenConfigSelectOptions(opt);
    }
    const modeState = this.modes();
    if (!modeState) return [];
    return modeState.availableModes.map(m => ({
      value: m.id,
      name: m.name,
      description: m.description,
    }));
  });

  readonly currentModeId = computed<string>(() => {
    const opt = this.modeOption();
    if (opt && opt.type === "select") return opt.currentValue;
    return this.modes()?.currentModeId ?? "default";
  });

  readonly currentModeName = computed<string>(() => {
    const id = this.currentModeId();
    const found = this.availableModes().find(m => m.value === id);
    return found?.name ?? id;
  });

  #nextId(prefix: string): string {
    this.#seq += 1;
    return `${prefix}-${this.#seq}`;
  }

  setSessionMetadata(
    sessionId: string,
    meta: Pick<NewSessionResponse | LoadSessionResponse | ResumeSessionResponse, "modes" | "configOptions" | "_meta">,
  ): void {
    batch(() => {
      this.sessionId.set(sessionId);
      if (meta.modes !== undefined) {
        this.modes.set(meta.modes ?? null);
      }
      if (meta.configOptions !== undefined) {
        this.configOptions.set(meta.configOptions ?? []);
      }
      const rawTier =
        meta._meta &&
        typeof meta._meta === "object" &&
        "antigravity" in meta._meta &&
        meta._meta.antigravity &&
        typeof meta._meta.antigravity === "object" &&
        "tier" in meta._meta.antigravity
          ? meta._meta.antigravity.tier
          : undefined;
      if (rawTier && typeof rawTier === "object") {
        const t = rawTier as { id?: unknown; name?: unknown };
        this.tier.set({
          id: typeof t.id === "string" ? t.id : undefined,
          name: typeof t.name === "string" ? t.name : undefined,
        });
      }
      this.errorMessage.set(null);
      if (this.status.peek() === "connecting") {
        this.status.set("ready");
      }
    });
  }

  addNotice(
    title: string,
    items: readonly { readonly k: string; readonly v: string }[],
    note?: string,
  ): NoticeTurn {
    const turn: NoticeTurn = {
      id: this.#nextId("notice"),
      kind: "notice",
      title,
      items,
      note,
    };
    this.turns.update(prev => [...prev, turn]);
    return turn;
  }

  addUserTurn(text: string): UserTurn {
    const turn: UserTurn = {
      id: this.#nextId("user"),
      kind: "user",
      text,
      timestamp: Date.now(),
    };
    batch(() => {
      this.turns.update(prev => [...prev, turn]);
      this.promptHistory.update(prev => (prev[prev.length - 1] === text ? prev : [...prev, text]));
    });
    return turn;
  }

  startAssistantTurn(): AssistantTurn {
    const now = Date.now();
    const turn: AssistantTurn = {
      id: this.#nextId("assistant"),
      kind: "assistant",
      blocks: [],
      finalized: false,
    };
    batch(() => {
      this.turnStartedAt.set(now);
      this.status.set("running");
      this.runStatus.set({ state: "working" });
      this.errorMessage.set(null);
      this.turns.update(prev => [...prev, turn]);
    });
    return turn;
  }

  finishAssistantTurn(stopReason?: string, error?: string): void {
    const now = Date.now();
    batch(() => {
      this.turns.update(prev => this.#finalizeAssistantTurns(prev, now, stopReason, error));
      if (error || stopReason === "error") {
        if (error) {
          this.errorMessage.set(error);
        }
        this.runStatus.set({ state: "error", msg: error ?? "Request failed" });
      } else if (stopReason === "cancelled" || stopReason === "aborted") {
        this.runStatus.set({ state: "idle" });
      } else {
        this.runStatus.set({ state: "done" });
      }
      if (this.status.peek() === "running") {
        this.status.set("ready");
      }
    });
  }

  finalizeReplayedTurns(): void {
    const now = Date.now();
    this.turns.update(prev => this.#finalizeAllOpenAssistantTurns(prev, now));
  }

  clearTurns(): void {
    batch(() => {
      this.turns.set([]);
      this.plan.set([]);
      this.sessionTitle.set(null);
      this.errorMessage.set(null);
      this.runStatus.set({ state: "idle" });
    });
  }

  applySessionUpdate(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        const text = extractTextFromContent(update.content);
        if (!text) return;
        const now = Date.now();
        this.turns.update(prev => {
          const last = prev[prev.length - 1];
          if (last && last.kind === "user") {
            const next = [...prev];
            next[next.length - 1] = { ...last, text: last.text + text };
            return next;
          }
          const finalized =
            last && last.kind === "assistant" && !last.finalized
              ? this.#finalizeAssistantTurns(prev, now)
              : prev;
          return [
            ...finalized,
            { id: this.#nextId("user"), kind: "user", text, timestamp: now },
          ];
        });
        return;
      }

      case "agent_thought_chunk": {
        const chunk = extractTextFromContent(update.content);
        if (!chunk) return;
        this.#mutateActiveAssistant(blocks => {
          const last = blocks[blocks.length - 1];
          if (last && last.kind === "thinking" && last.finishedAt === undefined) {
            const next = [...blocks];
            next[next.length - 1] = { ...last, text: last.text + chunk };
            return next;
          }
          return [
            ...blocks,
            {
              id: this.#nextId("thinking"),
              kind: "thinking",
              text: chunk,
              startedAt: Date.now(),
            },
          ];
        });
        return;
      }

      case "agent_message_chunk": {
        const chunk = extractTextFromContent(update.content);
        if (!chunk) return;
        const now = Date.now();
        this.#mutateActiveAssistant(blocks => {
          const next = blocks.map((b, i) =>
            i === blocks.length - 1 && b.kind === "thinking" && b.finishedAt === undefined
              ? { ...b, finishedAt: now }
              : b,
          );
          const last = next[next.length - 1];
          if (last && last.kind === "text") {
            next[next.length - 1] = { ...last, text: last.text + chunk, streaming: true };
            return next;
          }
          next.push({
            id: this.#nextId("text"),
            kind: "text",
            text: chunk,
            streaming: true,
          });
          return next;
        });
        return;
      }

      case "tool_call": {
        const now = Date.now();
        this.#mutateActiveAssistant(blocks => {
          const next = blocks.map(b => {
            if (b.kind === "text" && b.streaming) return { ...b, streaming: false };
            if (b.kind === "thinking" && b.finishedAt === undefined) return { ...b, finishedAt: now };
            return b;
          });
          const existingIdx = next.findIndex(
            b => b.kind === "tool" && b.toolCallId === update.toolCallId,
          );
          const rawInput =
            update.rawInput !== undefined
              ? update.rawInput
              : (update as { args?: unknown }).args;
          const toolBlock: ToolBlock = {
            id: existingIdx >= 0 ? next[existingIdx]!.id : this.#nextId("tool"),
            kind: "tool",
            toolCallId: update.toolCallId,
            title: update.title,
            name: update.name,
            toolKind: update.kind,
            status: update.status ?? "pending",
            rawInput,
            rawOutput: update.rawOutput,
            content: update.content ?? [],
            locations: update.locations ?? [],
            startedAt: existingIdx >= 0 ? (next[existingIdx] as ToolBlock).startedAt : now,
            finishedAt:
              update.status === "completed" || update.status === "failed" ? now : undefined,
          };
          if (existingIdx >= 0) {
            next[existingIdx] = toolBlock;
          } else {
            next.push(toolBlock);
          }
          return next;
        });
        return;
      }

      case "tool_call_update": {
        const now = Date.now();
        this.#mutateActiveAssistant(blocks => {
          const idx = blocks.findIndex(
            b => b.kind === "tool" && b.toolCallId === update.toolCallId,
          );
          const rawInputUpdate =
            update.rawInput !== undefined
              ? update.rawInput
              : (update as { args?: unknown }).args;
          if (idx === -1) {
            const created: ToolBlock = {
              id: this.#nextId("tool"),
              kind: "tool",
              toolCallId: update.toolCallId,
              title: update.title ?? update.name ?? update.toolCallId,
              name: update.name ?? null,
              toolKind: update.kind ?? undefined,
              status: update.status ?? "in_progress",
              rawInput: rawInputUpdate,
              rawOutput: update.rawOutput,
              content: update.content ?? [],
              locations: update.locations ?? [],
              startedAt: now,
              finishedAt:
                update.status === "completed" || update.status === "failed" ? now : undefined,
            };
            return [...blocks, created];
          }
          const prev = blocks[idx] as ToolBlock;
          const nextStatus = update.status ?? prev.status;
          const finished =
            nextStatus === "completed" || nextStatus === "failed"
              ? (prev.finishedAt ?? now)
              : prev.finishedAt;
          const updated: ToolBlock = {
            ...prev,
            title: update.title ?? prev.title,
            name: update.name !== undefined ? update.name : prev.name,
            toolKind: update.kind !== undefined && update.kind !== null ? update.kind : prev.toolKind,
            status: nextStatus,
            rawInput: rawInputUpdate !== undefined ? rawInputUpdate : prev.rawInput,
            rawOutput: update.rawOutput !== undefined ? update.rawOutput : prev.rawOutput,
            content: update.content !== undefined && update.content !== null ? update.content : prev.content,
            locations:
              update.locations !== undefined && update.locations !== null
                ? update.locations
                : prev.locations,
            finishedAt: finished,
          };
          const next = [...blocks];
          next[idx] = updated;
          return next;
        });
        return;
      }

      case "plan": {
        this.plan.set(update.entries);
        return;
      }

      case "plan_update": {
        if (update.plan.type === "items") {
          this.plan.set(update.plan.entries);
        }
        return;
      }

      case "plan_removed": {
        this.plan.set([]);
        return;
      }

      case "usage_update": {
        this.usage.set({
          used: update.used,
          size: update.size,
          cost: update.cost,
        });
        return;
      }

      case "available_commands_update": {
        this.availableCommands.set(update.availableCommands);
        return;
      }

      case "current_mode_update": {
        batch(() => {
          this.modes.update(prev =>
            prev ? { ...prev, currentModeId: update.currentModeId } : prev,
          );
          this.configOptions.update(prev =>
            prev.map(opt =>
              (opt.id === "mode" || opt.category === "mode") && opt.type === "select"
                ? { ...opt, currentValue: update.currentModeId }
                : opt,
            ),
          );
        });
        return;
      }

      case "config_option_update": {
        this.configOptions.set(update.configOptions);
        return;
      }

      case "session_info_update": {
        if (update.title !== undefined) {
          this.sessionTitle.set(update.title ?? null);
        }
        return;
      }

      default:
        return;
    }
  }

  requestPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    return new Promise<RequestPermissionResponse>(resolve => {
      const prev = this.pendingPermission.peek();
      if (prev) {
        prev.resolve({ outcome: { outcome: "cancelled" } });
      }
      this.pendingPermission.set({ request, resolve });
    });
  }

  resolvePermissionOption(optionId: string): void {
    const pending = this.pendingPermission.peek();
    if (!pending) return;
    this.pendingPermission.set(null);
    pending.resolve({ outcome: { outcome: "selected", optionId } });
  }

  cancelPermission(): void {
    const pending = this.pendingPermission.peek();
    if (!pending) return;
    this.pendingPermission.set(null);
    pending.resolve({ outcome: { outcome: "cancelled" } });
  }

  toggleThinkingExpanded(): void {
    this.expandThinking.update(v => !v);
  }

  toggleToolsExpanded(): void {
    this.expandTools.update(v => !v);
  }

  toggleBlockCollapsed(turnId: string, blockId: string, collapsed: boolean): void {
    this.turns.update(prev =>
      prev.map(turn => {
        if (turn.id !== turnId || turn.kind !== "assistant") return turn;
        return {
          ...turn,
          blocks: turn.blocks.map(block => {
            if (block.id !== blockId || block.kind === "text") return block;
            return { ...block, collapsedOverride: collapsed };
          }),
        };
      }),
    );
  }

  #closeAssistantTurn(
    turn: AssistantTurn,
    now: number,
    stopReason?: string,
    error?: string,
  ): AssistantTurn {
    const blocks = turn.blocks.map(block => {
      if (block.kind === "text" && block.streaming) {
        return { ...block, streaming: false };
      }
      if (block.kind === "thinking" && block.finishedAt === undefined) {
        return { ...block, finishedAt: now };
      }
      if (block.kind === "tool" && (block.status === "pending" || block.status === "in_progress")) {
        return {
          ...block,
          status: error ? ("failed" as const) : ("completed" as const),
          finishedAt: block.finishedAt ?? now,
        };
      }
      return block;
    });
    return { ...turn, blocks, finalized: true, stopReason, error };
  }

  #finalizeAssistantTurns(
    turns: readonly Turn[],
    now: number,
    stopReason?: string,
    error?: string,
  ): readonly Turn[] {
    const idx = this.#findLastAssistantIndex(turns);
    if (idx === -1) return turns;
    const next = [...turns];
    next[idx] = this.#closeAssistantTurn(turns[idx] as AssistantTurn, now, stopReason, error);
    return next;
  }

  #finalizeAllOpenAssistantTurns(turns: readonly Turn[], now: number): readonly Turn[] {
    let changed = false;
    const next = turns.map(t => {
      if (t.kind === "assistant" && !t.finalized) {
        changed = true;
        return this.#closeAssistantTurn(t, now);
      }
      return t;
    });
    return changed ? next : turns;
  }

  #findLastAssistantIndex(turns: readonly Turn[]): number {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i]!;
      if (t.kind === "assistant" && !t.finalized) return i;
    }
    return -1;
  }

  #mutateActiveAssistant(fn: (blocks: readonly AssistantBlock[]) => readonly AssistantBlock[]): void {
    this.turns.update(prev => {
      const last = prev[prev.length - 1];
      if (!last || last.kind !== "assistant" || last.finalized) {
        const turn: AssistantTurn = {
          id: this.#nextId("assistant"),
          kind: "assistant",
          blocks: fn([]),
          finalized: false,
        };
        return [...prev, turn];
      }
      const next = [...prev];
      next[next.length - 1] = { ...last, blocks: fn(last.blocks) };
      return next;
    });
  }
}

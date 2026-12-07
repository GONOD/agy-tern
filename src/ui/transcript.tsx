/** @jsxImportSource @oh-my-pi/pi-tui */
import { pathToFileURL } from "node:url";
import { For, Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { TspCardStatus, TspToolProps } from "@oh-my-pi/pi-wire";
import type { ToolCallContent, ToolCallStatus, ToolKind } from "@agentclientprotocol/sdk/unstable";
import type {
  AppStore,
  AssistantBlock,
  AssistantTurn,
  NoticeTurn,
  ThinkingBlock,
  ToolBlock,
  Turn,
  UserTurn,
} from "../state/store";
import { buildDiffHunks } from "./diff";

function mapToolStatus(status: ToolCallStatus): TspCardStatus {
  switch (status) {
    case "pending":
      return "pending";
    case "in_progress":
      return "running";
    case "completed":
      return "done";
    case "failed":
      return "error";
  }
}

function mapToolIconName(block: ToolBlock): string {
  const raw = (block.name ?? "").toLowerCase();
  if (raw.includes("bash") || raw.includes("command") || raw.includes("shell")) return "bash";
  if (raw.includes("edit") || raw.includes("replace") || raw.includes("write")) return "edit";
  if (raw.includes("read") || raw.includes("view")) return "read";
  if (raw.includes("grep") || raw.includes("search") || raw.includes("find")) return "grep";
  if (raw.includes("glob") || raw.includes("list")) return "find";
  if (raw.includes("web") || raw.includes("fetch")) return "fetch";

  const kind: ToolKind | undefined = block.toolKind;
  switch (kind) {
    case "read":
      return "read";
    case "edit":
    case "delete":
    case "move":
      return "edit";
    case "search":
      return "grep";
    case "execute":
      return "bash";
    case "fetch":
      return "fetch";
    default:
      return raw || "tool";
  }
}

function extractTarget(block: ToolBlock): {
  target?: string;
  targetKind?: TspToolProps["targetKind"];
  href?: string;
  command?: string;
} {
  const loc = block.locations[0];
  const input =
    block.rawInput && typeof block.rawInput === "object"
      ? (block.rawInput as Record<string, unknown>)
      : null;

  if (input) {
    const cmd = input.command ?? input.CommandLine ?? input.cmd;
    if (typeof cmd === "string" && cmd.trim()) {
      return { target: cmd, targetKind: "command", command: cmd };
    }
    const p = input.path ?? input.file_path ?? input.TargetFile ?? input.AbsolutePath ?? loc?.path;
    if (typeof p === "string" && p.trim()) {
      let href: string | undefined;
      try {
        if (p.startsWith("/")) href = pathToFileURL(p).href;
      } catch {
        // ignore invalid path URL
      }
      return { target: p, targetKind: "path", href };
    }
    const pattern = input.pattern ?? input.Query ?? input.query;
    if (typeof pattern === "string" && pattern.trim()) {
      return {
        target: pattern,
        targetKind: block.toolKind === "search" ? "pattern" : "query",
      };
    }
    const url = input.url ?? input.Url;
    if (typeof url === "string" && url.trim()) {
      return { target: url, targetKind: "text", href: url };
    }
  }

  if (loc?.path) {
    let href: string | undefined;
    try {
      if (loc.path.startsWith("/")) href = pathToFileURL(loc.path).href;
    } catch {
      // ignore
    }
    return {
      target: loc.line ? `${loc.path}:${loc.line}` : loc.path,
      targetKind: "path",
      href,
    };
  }
  return {};
}

function formatContentItem(item: ToolCallContent, key: string): JSXNode {
  if (item.type === "diff") {
    const hunks = buildDiffHunks(item.oldText, item.newText);
    return <diff key={key} path={item.path} hunks={hunks} mode="auto" />;
  }
  if (item.type === "content") {
    const c = item.content;
    if (c.type === "text") {
      return <ansi key={key} text={c.text} preview={{ lines: 12 }} />;
    }
    if (c.type === "resource" && "text" in c.resource) {
      return <code key={key} text={c.resource.text} path={c.resource.uri} preview={{ lines: 12 }} />;
    }
    if (c.type === "resource_link") {
      return <text key={key} text={`${c.name}: ${c.uri}`} />;
    }
  }
  if (item.type === "terminal") {
    return <text key={key} spans={[{ t: `Terminal ${item.terminalId}`, s: "muted" }]} />;
  }
  return null;
}

function formatRawFallback(block: ToolBlock): JSXNode {
  if (block.content.length > 0) return null;
  if (typeof block.rawOutput === "string" && block.rawOutput.trim()) {
    return <ansi key="raw-out" text={block.rawOutput} preview={{ lines: 12 }} />;
  }
  if (block.rawOutput != null && typeof block.rawOutput === "object") {
    return <json key="raw-json" value={block.rawOutput} open={0} />;
  }
  return null;
}

function formatThoughtLabel(tookMs: number | undefined): string {
  if (tookMs === undefined) return "Thought";
  if (tookMs < 1000) return `Thought for ${tookMs}ms`;
  const secs = Math.round(tookMs / 1000);
  if (secs < 60) return `Thought for ${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem > 0 ? `Thought for ${mins}m ${rem}s` : `Thought for ${mins}m`;
}

function timeOf(at: number): { short: string; full: string } {
  const date = new Date(at);
  return {
    short: date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    full: date.toLocaleString(),
  };
}

function ThinkingView(props: {
  readonly turnId: string;
  readonly block: ThinkingBlock;
  readonly store: AppStore;
}): JSXNode {
  const running = () => props.block.finishedAt === undefined;
  const collapsed = () => {
    if (props.block.collapsedOverride !== undefined) return props.block.collapsedOverride;
    if (running()) return false;
    return !props.store.expandThinking();
  };
  const took = () =>
    props.block.finishedAt !== undefined
      ? Math.max(0, props.block.finishedAt - props.block.startedAt)
      : undefined;

  return (
    <section
      key={props.block.id}
      role={() => (running() ? "omp.thinking.live" : "omp.thinking")}
      collapsible
      collapsed={collapsed}
      took={took}
      onToggle={nextCollapsed =>
        props.store.toggleBlockCollapsed(props.turnId, props.block.id, nextCollapsed)
      }
    >
      {() =>
        running() ? (
          <row key="head" gap="sm">
            <spinner style="starburst" role="omp.thinking.spin" />
            <text spans={[{ t: "Thinking…", s: "muted" }]} />
            <elapsed age={Math.max(0, Date.now() - props.block.startedAt)} format="short" />
          </row>
        ) : (
          <text key="head" spans={[{ t: formatThoughtLabel(took()), s: "muted" }]} />
        )
      }
      <md key="body" text={props.block.text} stream={running() ? true : undefined} />
    </section>
  );
}

function ToolView(props: {
  readonly turnId: string;
  readonly block: ToolBlock;
  readonly store: AppStore;
}): JSXNode {
  const targetInfo = extractTarget(props.block);
  const status = mapToolStatus(props.block.status);
  const hasDiff = props.block.content.some(c => c.type === "diff");
  const collapsed = () => {
    if (props.block.collapsedOverride !== undefined) return props.block.collapsedOverride;
    if (status === "running" || status === "pending") return false;
    if (hasDiff) return false;
    return !props.store.expandTools();
  };
  const took =
    props.block.finishedAt !== undefined
      ? Math.max(0, props.block.finishedAt - props.block.startedAt)
      : undefined;
  const age = status === "running" ? Math.max(0, Date.now() - props.block.startedAt) : undefined;

  return (
    <tool
      key={props.block.id}
      name={mapToolIconName(props.block)}
      title={props.block.title}
      target={targetInfo.target}
      targetKind={targetInfo.targetKind}
      command={targetInfo.command}
      href={targetInfo.href}
      status={status}
      age={age}
      took={took}
      frame="card"
      collapsible
      collapsed={collapsed}
      preview="children"
      onToggle={nextCollapsed =>
        props.store.toggleBlockCollapsed(props.turnId, props.block.id, nextCollapsed)
      }
    >
      {props.block.content.map((item, idx) => formatContentItem(item, `${props.block.id}-c-${idx}`))}
      {formatRawFallback(props.block)}
    </tool>
  );
}

function renderAssistantBlock(turnId: string, block: AssistantBlock, store: AppStore): JSXNode {
  switch (block.kind) {
    case "thinking":
      return <ThinkingView key={block.id} turnId={turnId} block={block} store={store} />;
    case "text":
      return <md key={block.id} text={block.text} stream={block.streaming} />;
    case "tool":
      return <ToolView key={block.id} turnId={turnId} block={block} store={store} />;
  }
}

function UserTurnView(props: {
  readonly turn: UserTurn;
  readonly onCopy?: (text: string) => void;
}): JSXNode {
  const times = timeOf(props.turn.timestamp);
  return (
    <card
      key={props.turn.id}
      role="omp.user"
      tone="user"
      onAction={act => {
        if (act === "copy-message") props.onCopy?.(props.turn.text);
      }}
    >
      <row key="tools" gap="xs" align="center" role="omp.user.tools">
        <icon
          key="copy"
          name="copy"
          role="omp.user.tool"
          title="Copy message"
          aria="Copy message"
          actions={{ click: "copy-message" }}
        />
        <text key="dot" text="·" />
        <text
          role="omp.user.time"
          spans={[{ t: times.short, s: "dim mono" }]}
          title={times.full}
        />
      </row>
      <md text={props.turn.text} />
    </card>
  );
}

function AssistantTurnView(props: { readonly turn: AssistantTurn; readonly store: AppStore }): JSXNode {
  return (
    <col key={props.turn.id} role="omp.assistant" gap="sm">
      <For each={() => props.turn.blocks}>
        {block => renderAssistantBlock(props.turn.id, block, props.store)}
      </For>
      {props.turn.error ? (
        <card propKey="error" role="omp.error" tone="error">
          <row key="head" gap="sm">
            <text spans={[{ t: "Request failed", s: "error strong" }]} />
          </row>
          <text
            propKey="message"
            role="omp.error.message"
            spans={[{ t: props.turn.error, s: "mono" }]}
            wrap="word"
          />
        </card>
      ) : null}
    </col>
  );
}

function WelcomeCard(props: { readonly store: AppStore }): JSXNode {
  return (
    <card key="welcome-card" role="omp.welcome">
      <row key="lockup" role="omp.welcome.lockup" align="center" gap="md">
        <image key="logo" role="omp.welcome.logo" builtin="omp" alt="omp" w={128} />
        <col key="mark" role="omp.welcome.mark">
          <text
            key="omp.welcome.wordmark"
            role="omp.welcome.wordmark"
            spans={[{ t: "agy", s: "strong" }]}
            wrap="none"
          />
          <text
            key="omp.welcome.version"
            role="omp.welcome.version"
            spans={() => [{ t: `v0.1.0 · ${props.store.currentModelName()}`, s: "dim mono" }]}
            wrap="none"
          />
        </col>
      </row>
      <row key="tip" role="omp.welcome.tip" align="start" gap="sm">
        <icon role="omp.welcome.tip-icon" name="lightbulb" />
        <text
          role="omp.welcome.tip-text"
          spans={[
            { t: "Ctrl+P", s: "key" },
            { t: " switch model · ", s: "muted" },
            { t: "Shift+Tab", s: "key" },
            { t: " cycle mode · ", s: "muted" },
            { t: "Ctrl+T", s: "key" },
            { t: " thinking · ", s: "muted" },
            { t: "Ctrl+O", s: "key" },
            { t: " tools · ", s: "muted" },
            { t: "/sessions", s: "key" },
            { t: " resume", s: "muted" },
          ]}
          wrap="word"
        />
      </row>
    </card>
  );
}

function NoticeTurnView(props: { readonly turn: NoticeTurn }): JSXNode {
  return (
    <card key={props.turn.id} role="omp.notice" head={[{ t: props.turn.title, s: "accent strong" }]}>
      <col gap="sm">
        <kv layout="grid" items={props.turn.items} />
        {props.turn.note ? <text spans={[{ t: props.turn.note, s: "muted" }]} wrap="word" /> : null}
      </col>
    </card>
  );
}

export function Transcript(props: {
  readonly store: AppStore;
  readonly onCopy?: (text: string) => void;
}): JSXNode {
  return (
    <col gap="md">
      <Show when={() => props.store.turns().length === 0}>
        <WelcomeCard store={props.store} />
      </Show>
      <For each={() => props.store.turns()}>
        {(turn: Turn) => {
          if (turn.kind === "user") return <UserTurnView turn={turn} onCopy={props.onCopy} />;
          if (turn.kind === "notice") return <NoticeTurnView turn={turn} />;
          return <AssistantTurnView turn={turn} store={props.store} />;
        }}
      </For>
    </col>
  );
}

/** @jsxImportSource @oh-my-pi/pi-tui */
import { describe, expect, test } from "bun:test";
import { createSurface, type Surface, type UiNode } from "@oh-my-pi/pi-tui";
import { AppStore, formatFallbackTitle, type AssistantTurn, type ToolBlock } from "../src/state/store";
import { formatOsc7501, OSC_7501_CLEAR } from "../src/tern/run-status";
import { computeCompletion } from "../src/ui/autocomplete";
import { ComposerController, ComposerView } from "../src/ui/composer";
import { buildDiffHunks } from "../src/ui/diff";
import { PlanHud, WorkingRow } from "../src/ui/dock";
import { PermissionPrompt } from "../src/ui/permission";
import { PickerLayer } from "../src/ui/pickers";
import { Transcript } from "../src/ui/transcript";

describe("AppStore ACP updates", () => {
  test("streams thinking, text, and tool call updates into an assistant turn", () => {
    const store = new AppStore();
    store.addUserTurn("Explain src/index.ts");
    store.startAssistantTurn();

    store.applySessionUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Reading file..." },
    });
    store.applySessionUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "Read src/index.ts",
      name: "read_file",
      kind: "read",
      status: "in_progress",
      rawInput: { path: "/tmp/src/index.ts" },
    });
    store.applySessionUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-1",
      status: "completed",
      content: [
        {
          type: "diff",
          path: "/tmp/src/index.ts",
          oldText: "const a = 1;\n",
          newText: "const a = 2;\n",
        },
      ],
    });
    store.applySessionUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Updated `a` to 2." },
    });
    store.finishAssistantTurn("end_turn");

    const turns = store.turns();
    expect(turns).toHaveLength(2);
    const assistant = turns[1] as AssistantTurn;
    expect(assistant.finalized).toBe(true);
    expect(assistant.stopReason).toBe("end_turn");
    expect(assistant.blocks).toHaveLength(3);
    expect(assistant.blocks[0]!.kind).toBe("thinking");
    const tool = assistant.blocks[1] as ToolBlock;
    expect(tool.kind).toBe("tool");
    expect(tool.status).toBe("completed");
    expect(tool.content).toHaveLength(1);
    expect(assistant.blocks[2]!.kind).toBe("text");
    expect((assistant.blocks[2] as { text: string }).text).toBe("Updated `a` to 2.");
  });

  test("handles plan, usage, config options, available commands, and permission resolution", async () => {
    const store = new AppStore();

    store.applySessionUpdate({
      sessionUpdate: "plan",
      entries: [
        { content: "Inspect code", priority: "high", status: "completed" },
        { content: "Write tests", priority: "medium", status: "in_progress" },
      ],
    });
    expect(store.plan()).toHaveLength(2);

    store.applySessionUpdate({
      sessionUpdate: "usage_update",
      used: 2048,
      size: 1048576,
    });
    expect(store.usage()?.used).toBe(2048);

    store.applySessionUpdate({
      sessionUpdate: "config_option_update",
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
            { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
          ],
        },
        {
          id: "thought_level",
          name: "Thinking Level",
          category: "thought_level",
          type: "select",
          currentValue: "high",
          options: [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
          ],
        },
      ],
    });
    expect(store.currentModelId()).toBe("gemini-4-neon");
    expect(store.currentModelName()).toBe("Gemini 4 Neon");
    expect(store.currentThoughtLevel()).toBe("high");

    store.applySessionUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "plan", description: "Plan carefully" }],
    });
    expect(store.availableCommands()).toHaveLength(1);

    const permPromise = store.requestPermission({
      sessionId: "s-1",
      toolCall: { toolCallId: "tc-9", title: "Run tests" },
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Deny", kind: "reject_once" },
      ],
    });
    expect(store.pendingPermission()?.request.toolCall.toolCallId).toBe("tc-9");
    store.resolvePermissionOption("allow_once");
    const res = await permPromise;
    expect(res.outcome).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(store.pendingPermission()).toBeNull();
  });

  test("replays multi-turn history without merging assistant turns", () => {
    const store = new AppStore();
    store.applySessionUpdate({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "First prompt" },
    });
    store.applySessionUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Thinking 1" },
    });
    store.applySessionUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Answer 1" },
    });
    store.applySessionUpdate({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "Second prompt" },
    });
    store.applySessionUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Answer 2" },
    });
    store.finalizeReplayedTurns();

    const turns = store.turns();
    expect(turns).toHaveLength(4);
    expect(turns[0]!.kind).toBe("user");
    expect(turns[1]!.kind).toBe("assistant");
    expect((turns[1] as AssistantTurn).finalized).toBe(true);
    expect(turns[2]!.kind).toBe("user");
    expect(turns[3]!.kind).toBe("assistant");
    expect((turns[3] as AssistantTurn).finalized).toBe(true);
    expect((turns[3] as AssistantTurn).blocks[0]).toMatchObject({ kind: "text", text: "Answer 2" });
  });

  test("tracks session_info_update title, clears it on clearTurns, and formats fallback titles", () => {
    const store = new AppStore();
    store.applySessionUpdate({
      sessionUpdate: "session_info_update",
      title: "Fix Tern Tab Titles",
    });
    expect(store.sessionTitle()).toBe("Fix Tern Tab Titles");

    store.clearTurns();
    expect(store.sessionTitle()).toBeNull();

    expect(formatFallbackTitle("\n  Hello   world  \nsecond line")).toBe("Hello world");
    expect(formatFallbackTitle("   ")).toBe("agy");
    expect(formatFallbackTitle("a".repeat(60), 20)).toBe(`${"a".repeat(19)}…`);
  });
});

describe("Autocomplete & Diff helpers", () => {
  test("computes slash command and @file completions", () => {
    const acpCmds = [{ name: "plan", description: "Plan mode" }];
    const files = [
      { path: "src/", isDir: true },
      { path: "src/index.ts", isDir: false },
      { path: "package.json", isDir: false },
    ];

    const slash = computeCompletion("/mo", 3, acpCmds, files);
    expect(slash?.kind).toBe("slash");
    expect(slash?.items.some(i => i.value === "/model")).toBe(true);
    expect(slash?.items.some(i => i.value === "/mode")).toBe(true);

    const usageSlash = computeCompletion("/usa", 4, acpCmds, files);
    expect(usageSlash?.kind).toBe("slash");
    expect(usageSlash?.items.some(i => i.value === "/usage")).toBe(true);

    const resumeSlash = computeCompletion("/res", 4, acpCmds, files);
    expect(resumeSlash?.kind).toBe("slash");
    expect(resumeSlash?.items.some(i => i.value === "/resume")).toBe(true);

    const fileComp = computeCompletion("check @ind", 10, acpCmds, files);
    expect(fileComp?.kind).toBe("file");
    expect(fileComp?.items[0]?.value).toBe("@src/index.ts");
  });

  test("builds unified diff hunks for modified files", () => {
    const hunks = buildDiffHunks("line 1\nline 2\nline 3\n", "line 1\nline TWO\nline 3\n");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.lines).toContain("-line 2");
    expect(hunks[0]!.lines).toContain("+line TWO");
  });
});

describe("Surface mounting", () => {
  test("mounts Transcript, ComposerView, PermissionPrompt, and PickerLayer without TDZ errors", () => {
    const store = new AppStore();
    let surface: Surface | null = null;
    let editorNode: UiNode | null = null;

    const composer = new ComposerController(store, {
      onSubmit: () => {},
      onCancel: () => {},
      onBarAction: () => {},
      onEditorRef: node => {
        editorNode = node;
        surface?.focus(node);
      },
    });

    const mountedSurface = createSurface(() => ({
      main: <Transcript store={store} />,
      dock: (
        <col gap="sm">
          <WorkingRow store={store} onInterrupt={() => {}} />
          <PlanHud store={store} />
          <PermissionPrompt store={store} />
          <ComposerView store={store} controller={composer} />
        </col>
      ),
      layer: (
        <PickerLayer
          store={store}
          callbacks={{
            onSelectModel: () => {},
            onSelectThoughtLevel: () => {},
            onSelectMode: () => {},
            onSelectSession: () => {},
            onClose: () => {
              store.activePicker.set(null);
            },
            onPickerRef: node => {
              if (node) surface?.focus(node);
            },
          }}
        />
      ),
    }));
    surface = mountedSurface;
    if (editorNode) surface.focus(editorNode);

    expect(mountedSurface.main().length).toBeGreaterThan(0);
    expect(mountedSurface.dock().length).toBeGreaterThan(0);
    expect(mountedSurface.layer()).toEqual([]);
    expect(mountedSurface.focused()).toBe(editorNode);

    store.startAssistantTurn();
    expect(store.workingLabel()).toBe("Working…");
    store.applySessionUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Planning..." },
    });
    expect(store.workingLabel()).toBe("Thinking…");
    store.applySessionUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "tc-live",
      title: "Running grep",
      kind: "search",
      status: "in_progress",
    });
    expect(store.workingLabel()).toBe("Running grep");
    store.finishAssistantTurn("end_turn");
    expect(store.workingLabel()).toBe("Working…");

    store.setSessionMetadata("s-meta", {
      _meta: { antigravity: { tier: { id: "g1-pro-tier", name: "Google AI Pro" } } },
    });
    expect(store.tier()?.name).toBe("Google AI Pro");

    store.addNotice("Usage & Plan", [{ k: "Plan", v: "Google AI Pro" }], "Info note");
    expect(mountedSurface.main().length).toBeGreaterThan(0);

    store.activePicker.set("sessions");
    const pickerBefore = mountedSurface.layer()[0];
    expect(pickerBefore).toBeDefined();
    expect((pickerBefore!.props() as { total?: number }).total).toBe(0);

    store.sessionsList.set([
      { sessionId: "sess-1", cwd: store.cwd.peek(), title: "Test session", updatedAt: "2026-11-28T13:00:00Z" },
    ]);
    const pickerPropsAfter = pickerBefore!.props() as { total?: number; items?: unknown[] };
    expect(pickerPropsAfter.total).toBe(1);
    expect(pickerPropsAfter.items).toHaveLength(1);

    mountedSurface.dispose();
  });
});

describe("Tern OSC 7501 run status & notifications", () => {
  test("transitions idle -> working -> blocked -> working -> done and formats OSC 7501 sequences", async () => {
    const store = new AppStore();
    expect(store.effectiveRunStatus()).toEqual({ state: "idle" });
    expect(formatOsc7501(store.effectiveRunStatus())).toBe("\x1b]7501;state=idle:app=agy\x1b\\");

    store.startAssistantTurn();
    expect(store.effectiveRunStatus()).toEqual({ state: "working" });
    expect(formatOsc7501(store.effectiveRunStatus())).toBe("\x1b]7501;state=working:app=agy\x1b\\");

    const permPromise = store.requestPermission({
      sessionId: "s-1",
      toolCall: { toolCallId: "tc-perm", title: "Run rm -rf build" },
      options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
    });
    expect(store.effectiveRunStatus()).toEqual({
      state: "blocked",
      kind: "permission",
      msg: "Run rm -rf build",
    });
    const blockedSeq = formatOsc7501(store.effectiveRunStatus());
    expect(blockedSeq).toBe(
      `\x1b]7501;state=blocked:kind=permission:app=agy:msg=${Buffer.from("Run rm -rf build").toString("base64")}\x1b\\`,
    );

    store.resolvePermissionOption("allow");
    await permPromise;
    expect(store.effectiveRunStatus()).toEqual({ state: "working" });

    store.finishAssistantTurn("end_turn");
    expect(store.effectiveRunStatus()).toEqual({ state: "done" });
    expect(formatOsc7501(store.effectiveRunStatus())).toBe("\x1b]7501;state=done:app=agy\x1b\\");

    // Cancelled turns go back to idle without emitting `done`
    store.startAssistantTurn();
    store.finishAssistantTurn("cancelled");
    expect(store.effectiveRunStatus()).toEqual({ state: "idle" });

    // Error turns emit `error` with base64 message
    store.startAssistantTurn();
    store.finishAssistantTurn("error", "API quota exceeded");
    expect(store.effectiveRunStatus()).toEqual({ state: "error", msg: "API quota exceeded" });
    expect(formatOsc7501(store.effectiveRunStatus())).toBe(
      `\x1b]7501;state=error:app=agy:msg=${Buffer.from("API quota exceeded").toString("base64")}\x1b\\`,
    );

    // Clearing or switching sessions resets status to idle
    store.clearTurns();
    expect(store.effectiveRunStatus()).toEqual({ state: "idle" });
    expect(OSC_7501_CLEAR).toBe("\x1b]7501;state=clear\x1b\\");
  });
});

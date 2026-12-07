import { describe, expect, test } from "bun:test";
import { AgyAcpClient } from "../src/acp/client";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";

describe("AgyAcpClient live smoke test", () => {
  test("connects to agy acp, creates a session, switches config options, and closes cleanly", async () => {
    const updates: SessionUpdate[] = [];
    const client = new AgyAcpClient({
      handlers: {
        onSessionUpdate: note => {
          updates.push(note.update);
        },
        onRequestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      },
    });

    let sessionId: string | null = null;
    try {
      const init = await client.connect();
      expect(init.protocolVersion).toBe(1);
      expect(init.agentInfo?.name).toContain("Antigravity");

      const session = await client.newSession("/tmp");
      sessionId = session.sessionId;
      expect(session.sessionId.length).toBeGreaterThan(0);
      expect(session.configOptions?.length ?? 0).toBeGreaterThan(0);

      const modeRes = await client.setConfigOption(sessionId, "mode", "plan");
      const modeOpt = modeRes.configOptions.find(o => o.id === "mode");
      expect(modeOpt?.type).toBe("select");
      if (modeOpt?.type === "select") {
        expect(modeOpt.currentValue).toBe("plan");
      }

      const resetRes = await client.setConfigOption(sessionId, "mode", "default");
      const resetOpt = resetRes.configOptions.find(o => o.id === "mode");
      if (resetOpt?.type === "select") {
        expect(resetOpt.currentValue).toBe("default");
      }

      const listed = await client.listSessions();
      expect(Array.isArray(listed.sessions)).toBe(true);
      expect(listed.sessions.length).toBeGreaterThan(0);

      const target = listed.sessions[0]!;
      const loaded = await client.loadSession(target.sessionId, target.cwd);
      expect(loaded).toBeDefined();
    } finally {
      await client.close(sessionId);
    }
  }, 15_000);
});

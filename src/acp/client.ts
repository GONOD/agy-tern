import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Readable, Writable } from "node:stream";
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
  type ClientConnection,
  type InitializeResponse,
  type ListSessionsResponse,
  type LoadSessionResponse,
  type NewSessionResponse,
  type PromptResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ResumeSessionResponse,
  type SessionNotification,
  type SetSessionConfigOptionResponse,
} from "@agentclientprotocol/sdk/unstable";

export interface AcpClientHandlers {
  onSessionUpdate: (notification: SessionNotification) => void;
  onRequestPermission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
  onStderr?: (line: string) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
}

export interface AcpClientOptions {
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  handlers: AcpClientHandlers;
}

/**
 * Thin interactive ACP client over the unmodified official `agy acp` subprocess.
 * Keeps `agy` in full control of auth, prompts, tools, and session state.
 */
export class AgyAcpClient {
  #proc: ChildProcessWithoutNullStreams | null = null;
  #conn: ClientConnection | null = null;
  #stderrRing: string[] = [];
  #closed = false;
  #handlers: AcpClientHandlers;
  #command: string;
  #args: string[];
  #env?: NodeJS.ProcessEnv;

  constructor(options: AcpClientOptions) {
    this.#command = options.command ?? "agy";
    this.#args = ["acp", ...(options.args ?? [])];
    this.#env = options.env;
    this.#handlers = options.handlers;
  }

  get stderrTail(): readonly string[] {
    return this.#stderrRing;
  }

  get isConnected(): boolean {
    return this.#conn !== null && !this.#closed;
  }

  async connect(): Promise<InitializeResponse> {
    if (this.#conn) {
      throw new Error("AcpClient is already connected");
    }

    const proc = spawn(this.#command, this.#args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: this.#env ?? process.env,
    });
    this.#proc = proc;

    let stderrRemainder = "";
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk: string) => {
      stderrRemainder += chunk;
      const lines = stderrRemainder.split(/\r?\n/);
      stderrRemainder = lines.pop() ?? "";
      for (const line of lines) {
        if (!line) continue;
        this.#pushStderr(line);
      }
    });

    proc.on("exit", (code, sig) => {
      if (stderrRemainder) {
        this.#pushStderr(stderrRemainder);
        stderrRemainder = "";
      }
      if (!this.#closed) {
        this.#handlers.onExit?.(code, sig);
      }
    });

    const writable = Writable.toWeb(proc.stdin) as unknown as WritableStream<Uint8Array>;
    const readable = Readable.toWeb(proc.stdout) as unknown as ReadableStream<Uint8Array>;
    const stream = ndJsonStream(writable, readable);

    const app = client({ name: "agy-tern" })
      .onNotification(CLIENT_METHODS.session_update, ({ params }) => {
        this.#handlers.onSessionUpdate(params);
      })
      .onRequest(CLIENT_METHODS.session_request_permission, async ({ params }) => {
        return await this.#handlers.onRequestPermission(params);
      });

    const conn = app.connect(stream);
    this.#conn = conn;

    return await conn.agent.request(AGENT_METHODS.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: {
          readTextFile: false,
          writeTextFile: false,
        },
      },
      clientInfo: {
        name: "agy-tern",
        version: "0.1.0",
      },
    });
  }

  async newSession(cwd: string, additionalDirectories?: string[]): Promise<NewSessionResponse> {
    const agent = this.#requireAgent();
    return await agent.request(AGENT_METHODS.session_new, {
      cwd,
      mcpServers: [],
      ...(additionalDirectories && additionalDirectories.length > 0 ? { additionalDirectories } : {}),
    });
  }

  async listSessions(cwd?: string): Promise<ListSessionsResponse> {
    const agent = this.#requireAgent();
    return await agent.request(AGENT_METHODS.session_list, cwd ? { cwd } : {});
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    additionalDirectories?: string[],
  ): Promise<LoadSessionResponse> {
    const agent = this.#requireAgent();
    return await agent.request(AGENT_METHODS.session_load, {
      sessionId,
      cwd,
      mcpServers: [],
      ...(additionalDirectories && additionalDirectories.length > 0 ? { additionalDirectories } : {}),
    });
  }

  async resumeSession(
    sessionId: string,
    cwd: string,
    additionalDirectories?: string[],
  ): Promise<ResumeSessionResponse> {
    const agent = this.#requireAgent();
    return await agent.request(AGENT_METHODS.session_resume, {
      sessionId,
      cwd,
      ...(additionalDirectories && additionalDirectories.length > 0 ? { additionalDirectories } : {}),
    });
  }

  async closeSession(sessionId: string): Promise<void> {
    if (!this.#conn || this.#closed) return;
    try {
      await this.#conn.agent.request(AGENT_METHODS.session_close, { sessionId });
    } catch {
      // Ignore close errors during shutdown
    }
  }

  async prompt(sessionId: string, text: string): Promise<PromptResponse> {
    const agent = this.#requireAgent();
    return await agent.request(AGENT_METHODS.session_prompt, {
      sessionId,
      prompt: [{ type: "text", text }],
    });
  }

  async cancel(sessionId: string): Promise<void> {
    if (!this.#conn || this.#closed) return;
    await this.#conn.agent.notify(AGENT_METHODS.session_cancel, { sessionId });
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<SetSessionConfigOptionResponse> {
    const agent = this.#requireAgent();
    return await agent.request(AGENT_METHODS.session_set_config_option, {
      sessionId,
      configId,
      value,
    });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    const agent = this.#requireAgent();
    await agent.request(AGENT_METHODS.session_set_mode, {
      sessionId,
      modeId,
    });
  }

  async close(sessionId?: string | null): Promise<void> {
    if (this.#closed) return;
    if (sessionId) {
      await this.closeSession(sessionId);
    }
    this.#closed = true;
    try {
      this.#conn?.close();
    } catch {
      // ignore
    }
    this.#conn = null;
    const proc = this.#proc;
    this.#proc = null;
    if (proc && proc.exitCode === null && !proc.killed) {
      proc.kill("SIGTERM");
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          if (proc.exitCode === null && !proc.killed) {
            proc.kill("SIGKILL");
          }
          resolve();
        }, 1200);
        proc.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  #requireAgent() {
    if (!this.#conn || this.#closed) {
      throw new Error("ACP connection is not active");
    }
    return this.#conn.agent;
  }

  #pushStderr(line: string): void {
    this.#stderrRing.push(line);
    if (this.#stderrRing.length > 200) {
      this.#stderrRing.shift();
    }
    this.#handlers.onStderr?.(line);
  }
}

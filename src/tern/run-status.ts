export type RunStatus =
  | { readonly state: "idle" }
  | { readonly state: "working" }
  | { readonly state: "done" }
  | { readonly state: "blocked"; readonly kind: "permission" | "input"; readonly msg?: string }
  | { readonly state: "error"; readonly msg?: string };

const OSC_7501_PREFIX = "\x1b]7501;";
const ST = "\x1b\\";
const MAX_MSG_BYTES = 2048;

export const OSC_7501_CLEAR = `${OSC_7501_PREFIX}state=clear${ST}`;

export function encodeRunStatusMsg(msg?: string): string | undefined {
  if (!msg) return undefined;
  const normalized = msg.replace(/\s+/g, " ").trim();
  if (!normalized) return undefined;
  let truncated = normalized;
  while (Buffer.byteLength(truncated, "utf8") > MAX_MSG_BYTES) {
    truncated = truncated.slice(0, Math.max(1, Math.floor(truncated.length * 0.8)));
  }
  return Buffer.from(truncated, "utf8").toString("base64");
}

/**
 * Formats a Tern/OMP Program Status (OSC 7501) escape sequence.
 * Tern posts system notifications on `blocked`, `done`, and `error`.
 */
export function formatOsc7501(status: RunStatus, app = "agy"): string {
  let body = `state=${status.state}`;
  if (status.state === "blocked") {
    body += `:kind=${status.kind}`;
  }
  body += `:app=${app}`;
  if (status.state === "blocked" || status.state === "error") {
    const encoded = encodeRunStatusMsg(status.msg);
    if (encoded) body += `:msg=${encoded}`;
  }
  return `${OSC_7501_PREFIX}${body}${ST}`;
}

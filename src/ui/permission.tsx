/** @jsxImportSource @oh-my-pi/pi-tui */
import { Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { AppStore } from "../state/store";

function summarizePermissionDetail(toolCall: {
  title?: string | null;
  rawInput?: unknown;
  locations?: Array<{ path: string; line?: number | null }> | null;
}): string | undefined {
  if (toolCall.rawInput && typeof toolCall.rawInput === "object") {
    const input = toolCall.rawInput as Record<string, unknown>;
    for (const key of ["command", "cmd", "path", "file_path", "url", "pattern"]) {
      const val = input[key];
      if (typeof val === "string" && val.trim()) return val;
    }
  }
  const loc = toolCall.locations?.[0];
  if (loc) {
    return loc.line ? `${loc.path}:${loc.line}` : loc.path;
  }
  return undefined;
}

export function PermissionPrompt(props: { readonly store: AppStore }): JSXNode {
  return (
    <Show when={() => props.store.pendingPermission()}>
      {pending => {
        const title = pending.request.toolCall.title ?? pending.request.toolCall.name ?? "Permission required";
        const detail = summarizePermissionDetail(pending.request.toolCall);
        const allowOpt =
          pending.request.options.find(o => o.kind === "allow_once") ?? pending.request.options[0];
        return (
          <card
            key="permission-card"
            role="omp.approval"
            tone="warning"
            onAction={act => {
              if (act === "deny") {
                props.store.cancelPermission();
              } else if (act === "approve" && allowOpt) {
                props.store.resolvePermissionOption(allowOpt.optionId);
              } else if (act.startsWith("opt:")) {
                props.store.resolvePermissionOption(act.slice(4));
              }
            }}
          >
            <col gap="sm">
              <text key="title" role="omp.approval.title" tone="accent" text={title} />
              {detail ? (
                <col key="details" role="omp.approval.details">
                  <code text={detail} />
                </col>
              ) : null}
              <list
                key="choices"
                role="omp.approval.choices"
                selected={allowOpt?.optionId ?? null}
                onActivate={id => props.store.resolvePermissionOption(id)}
              >
                {pending.request.options.map((opt, idx) => (
                  <item
                    key={opt.optionId}
                    role="omp.approval.choice"
                    tone={opt.kind.startsWith("reject") ? "error" : "accent"}
                    label={opt.name}
                    hint={idx < 9 ? [String(idx + 1)] : undefined}
                  />
                ))}
              </list>
              <row key="actions" role="omp.actions" align="center" gap="sm">
                <spacer grow={1} />
                <button
                  key="deny"
                  role="omp.btn"
                  text="Deny"
                  keys={["escape"]}
                  variant="danger"
                  tone="error"
                  actions={{ click: "deny" }}
                />
                {allowOpt ? (
                  <button
                    key="approve"
                    role="omp.btn"
                    text={allowOpt.name}
                    keys={["enter"]}
                    variant="primary"
                    tone="accent"
                    actions={{ click: "approve" }}
                  />
                ) : null}
              </row>
            </col>
          </card>
        );
      }}
    </Show>
  );
}

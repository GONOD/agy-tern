/** @jsxImportSource @oh-my-pi/pi-tui */
import { Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { TspChecklistItem, TspSpan } from "@oh-my-pi/pi-wire";
import type { AppStore } from "../state/store";

export function WorkingRow(props: {
  readonly store: AppStore;
  readonly onInterrupt: () => void;
}): JSXNode {
  return (
    <Show when={() => props.store.running()}>
      {() => (
        <row
          key="working"
          role="omp.working"
          align="center"
          gap="sm"
          onAction={act => {
            if (act === "interrupt") props.onInterrupt();
          }}
        >
          <spinner key="spinner" style="starburst" tone="accent" />
          <elapsed
            key="elapsed"
            age={() => Math.max(0, Date.now() - props.store.turnStartedAt())}
            format="short"
          />
          <text key="sep" text="·" role="omp.working.sep" />
          <shimmer
            key="label"
            spans={(): TspSpan[] => [{ t: props.store.workingLabel(), s: "muted" }]}
            mode="classic"
            palette={{ low: "dim", mid: "muted", high: "accent" }}
            role="omp.working.label"
          />
          <row key="fill" grow={1} />
          <row
            key="stop"
            role="omp.working.stop"
            gap="xs"
            align="center"
            title="Stop  esc"
            actions={{ click: "interrupt" }}
          >
            <kbd keys={["escape"]} />
            <text text="Stop" />
          </row>
        </row>
      )}
    </Show>
  );
}

export function PlanHud(props: { readonly store: AppStore }): JSXNode {
  return (
    <Show when={() => props.store.plan().length > 0}>
      {() => {
        const items: TspChecklistItem[] = props.store.plan().map((entry, idx) => ({
          id: `plan-${idx}`,
          text: entry.content,
          status:
            entry.status === "completed"
              ? "done"
              : entry.status === "in_progress"
                ? "active"
                : "pending",
        }));
        return <checklist key="plan-hud" phases={[{ id: "plan", title: "Plan", items }]} mode="hud" />;
      }}
    </Show>
  );
}

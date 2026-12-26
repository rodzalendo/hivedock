import { useEffect, useRef } from "react";
import type { StackAction } from "../api";
import { useI18n } from "../i18n";
import {
  loadMissedOutput,
  startStackAction,
  useDeployState,
  type DeployPhase,
} from "../deployStore";
import {
  DownloadIcon,
  PlayIcon,
  RestartIcon,
  SpinnerIcon,
  StopIcon,
} from "./icons";
import { useOperations } from "../operations";
import { PhaseLabel, PullBar } from "./UpdateProgress";

const actions: {
  id: StackAction;
  labelKey: string;
  titleKey: string;
  Icon: (p: { className?: string }) => JSX.Element;
}[] = [
  {
    id: "up",
    labelKey: "stacks.deploy",
    titleKey: "stacks.help.up",
    Icon: PlayIcon,
  },
  {
    id: "pull",
    labelKey: "stacks.pull",
    titleKey: "stacks.help.pull",
    Icon: DownloadIcon,
  },
  {
    id: "restart",
    labelKey: "stacks.restart",
    titleKey: "stacks.help.restart",
    Icon: RestartIcon,
  },
  {
    id: "stop",
    labelKey: "stacks.stop",
    titleKey: "stacks.help.stop",
    Icon: StopIcon,
  },
  // "down" (stop AND remove containers) was dropped from the UI: Stop covers
  // pausing, and Delete covers removal. The backend action remains available.
];

// DeployActions renders the lifecycle buttons for a managed stack. The output
// they produce is rendered by DeployOutput, which lives in the Logs card — both
// read the same deployStore entry, so neither owns the operation's state and
// unmounting either one (by navigating away) loses nothing.
export function DeployActions({ stack, host = "local" }: { stack: string; host?: string }) {
  const { t } = useI18n();
  const { phase } = useDeployState(host, stack);
  const running = phase === "running";

  return (
    <div className="flex flex-wrap gap-2 px-5 py-4">
      {actions.map((a) => (
        <button
          key={a.id}
          onClick={() => void startStackAction(host, stack, a.id)}
          disabled={running}
          title={t(a.titleKey)}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition disabled:opacity-40 ${
            a.id === "up"
              ? "bg-accent-600 text-zinc-950 hover:bg-accent-500"
              : "border border-zinc-700 text-zinc-300 hover:bg-zinc-800"
          }`}
        >
          <a.Icon className="h-3.5 w-3.5" />
          {t(a.labelKey)}
        </button>
      ))}
      {running && (
        <span className="flex items-center gap-1.5 self-center text-xs text-zinc-500">
          <SpinnerIcon className="h-3.5 w-3.5" />
          {t("stacks.opRunning")}
        </span>
      )}
    </div>
  );
}

// DeployOutput is the terminal-style pane for the current/last operation on a
// stack. It reads deployStore, so output that arrived while the user was on
// another page is all still here when they come back.
export function DeployOutput({ stack, host = "local" }: { stack: string; host?: string }) {
  const { t } = useI18n();
  const { phase, action, lines, error, opId } = useDeployState(host, stack);
  const { operations } = useOperations();
  const op = operations.find((o) => o.host === host && o.stack === stack);
  const paneRef = useRef<HTMLDivElement>(null);
  const running = phase === "running";

  // Fill in output from before a reload, or that the socket dropped.
  useEffect(() => {
    if (opId) void loadMissedOutput(host, stack);
  }, [host, stack, opId, phase]);

  // Auto-scroll to the latest line, including on remount (returning to the
  // page mid-operation should land at the tail, not the top).
  useEffect(() => {
    const el = paneRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  if (phase === "idle" && lines.length === 0) {
    return <p className="px-5 py-4 text-xs text-zinc-600">{t("stacks.runOp")}</p>;
  }

  return (
    <div className="px-5 py-4">
      <div className="mb-1.5 flex items-center gap-2 text-xs">
        <StatusPill phase={phase} />
        {action && (
          <span className="font-mono text-zinc-500">docker compose {action}</span>
        )}
        {running && op && op.id === opId && <PhaseLabel op={op} />}
      </div>
      {running && op && op.id === opId && (
        <div className="mb-2">
          <PullBar op={op} />
        </div>
      )}
      <div
        ref={paneRef}
        className="h-96 overflow-auto rounded-lg bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-300"
      >
        {lines.length === 0 && running && (
          <span className="text-zinc-600">{t("stacks.starting")}</span>
        )}
        {lines.map((l, i) => (
          <div key={i} className="whitespace-pre-wrap break-all">
            {l}
          </div>
        ))}
        {error && <div className="mt-1 text-red-400">✗ {error}</div>}
      </div>
    </div>
  );
}

function StatusPill({ phase }: { phase: DeployPhase }) {
  const map: Record<DeployPhase, { key: string; cls: string }> = {
    idle: { key: "idle", cls: "bg-zinc-700/40 text-zinc-400" },
    running: { key: "running", cls: "bg-amber-500/15 text-amber-400" },
    ok: { key: "ok", cls: "bg-green-500/15 text-green-400" },
    error: { key: "error", cls: "bg-red-500/15 text-red-400" },
  };
  const { t } = useI18n();
  const { key, cls } = map[phase];
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${cls}`}>
      {t(`op.status.${key}`)}
    </span>
  );
}

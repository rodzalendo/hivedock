import { useState } from "react";
import { dismissOperations, retryUpdate, type Operation } from "../api";
import { useQueryClient } from "@tanstack/react-query";
import { useI18n } from "../i18n";
import { isActive, isFailed } from "../operations";
import { navigate } from "../useHashRoute";
import { SpinnerIcon } from "./icons";

// PhaseLabel is the one-word state of an operation, with its download
// percentage while pulling.
export function PhaseLabel({ op }: { op: Operation }) {
  const { t } = useI18n();
  const cls = isFailed(op)
    ? "text-red-400"
    : op.phase === "ok"
      ? "text-green-400"
      : op.phase === "waiting"
        ? "text-zinc-500"
        : "text-hive-500";
  return (
    <span className={`flex items-center gap-1.5 text-xs font-medium ${cls}`}>
      {isActive(op) && op.phase !== "waiting" && <SpinnerIcon className="h-3 w-3" />}
      {t(`op.phase.${op.phase}`)}
      {op.phase === "pulling" && op.percent !== undefined && (
        <span className="font-mono tabular-nums">{op.percent}%</span>
      )}
    </span>
  );
}

export function PullBar({ op }: { op: Operation }) {
  const { t } = useI18n();
  if (op.phase !== "pulling" || op.percent === undefined) return null;
  return (
    <div
      role="progressbar"
      aria-label={t("op.phase.pulling")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={op.percent}
      className="h-1 overflow-hidden rounded-full bg-zinc-800"
    >
      <div
        className="h-full rounded-full bg-hive-500 transition-[width] duration-700"
        style={{ width: `${op.percent}%` }}
      />
    </div>
  );
}

// UpdateProgress lists every stack in the current batch. It renders purely from
// server state, so it looks the same after a reload or on another device.
// Failures stay until they are retried or dismissed.
export default function UpdateProgress({ ops }: { ops: Operation[] }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  if (ops.length === 0) return null;

  const active = ops.filter(isActive).length;
  const failed = ops.filter(isFailed).length;
  const done = ops.length - active - failed;

  async function run(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.wentWrong"));
    }
    await qc.invalidateQueries({ queryKey: ["operations"] });
  }

  return (
    <section
      aria-label={t("updates.progress")}
      className="rounded-xl border border-zinc-800 bg-zinc-900/40"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-zinc-800 px-4 py-2.5">
        <h3 className="text-sm font-medium text-zinc-100">
          {t("updates.progressDone", { done, total: ops.length })}
          {failed > 0 && (
            <span className="text-red-400">
              {", "}
              {t("updates.progressFailed", { n: failed })}
            </span>
          )}
        </h3>
        {active === 0 && (
          <button
            onClick={() => void run(dismissOperations)}
            className="ml-auto rounded-lg px-2 py-1 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            {t("updates.dismiss")}
          </button>
        )}
      </div>
      <ul className="divide-y divide-zinc-800/60">
        {ops.map((op) => (
          <li key={op.id} className="space-y-1.5 px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-sm text-zinc-100">{op.stack}</span>
              <span className="min-w-0 max-w-full flex-1 truncate font-mono text-[11px] text-zinc-500">
                {(op.images ?? []).join(", ")}
              </span>
              <PhaseLabel op={op} />
              {isFailed(op) && op.retryable && (
                <button
                  onClick={() => void run(() => retryUpdate(op.stack))}
                  className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 transition hover:bg-zinc-800"
                >
                  {t("updates.retry")}
                </button>
              )}
              {op.phase !== "waiting" && (
                <button
                  onClick={() => navigate("stacks", op.stack)}
                  className="text-xs text-accent-500 hover:underline"
                >
                  {t("updates.viewLog")}
                </button>
              )}
            </div>
            <PullBar op={op} />
            {isFailed(op) && (
              <p className="break-words text-xs text-red-400">
                {op.error ?? t("updates.interruptedHelp")}
              </p>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p className="border-t border-zinc-800 px-4 py-2 text-xs text-red-400">{error}</p>
      )}
    </section>
  );
}

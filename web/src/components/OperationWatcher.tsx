import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Operation } from "../api";
import { syncOperations } from "../deployStore";
import { useI18n } from "../i18n";
import { isActive, isFailed, useOperations, wentBack } from "../operations";
import { navigate } from "../useHashRoute";

type Toast = { id: string; text: string; failed: boolean; go: () => void };

// OperationWatcher turns the server's operation list into app-wide effects: it
// keeps the operation panes in step, refreshes data when something finishes,
// and pops up a short notice whichever page is open.
export default function OperationWatcher() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { operations, loaded, fetchedAt } = useOperations();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seen = useRef<Set<string> | null>(null);
  const batch = useRef<Operation[]>([]);

  useEffect(() => {
    if (!loaded) return;
    syncOperations(operations, fetchedAt);

    const done = operations.filter((o) => !isActive(o));
    // The first answer describes the past; only later changes are news.
    if (seen.current === null) {
      seen.current = new Set(done.map((o) => o.id));
      return;
    }
    const fresh = done.filter((o) => !seen.current!.has(o.id));
    fresh.forEach((o) => seen.current!.add(o.id));
    if (fresh.length > 0) {
      void qc.invalidateQueries({ queryKey: ["stacks"] });
      void qc.invalidateQueries({ queryKey: ["updates"] });
      void qc.invalidateQueries({ queryKey: ["home"] });
    }

    const next: Toast[] = fresh
      .filter((o) => o.kind === "action")
      .map((o) => ({
        id: o.id,
        text: t(isFailed(o) ? "toast.failed" : "toast.done", {
          stack: o.service ? `${o.stack} / ${o.service}` : o.stack,
          action: t(`op.action.${o.action}`),
        }),
        failed: isFailed(o),
        go: () => navigate("stacks", o.stack),
      }));
    // A batch gets one notice at the end rather than one per stack.
    // Going back replaces the failed update it follows, so a stack counts once.
    const updated = fresh.filter((o) => o.kind === "update");
    batch.current = batch.current.filter((b) => !updated.some((o) => o.stack === b.stack));
    batch.current.push(...updated);
    const stillUpdating = operations.some((o) => o.kind === "update" && isActive(o));
    if (batch.current.length > 0 && !stillUpdating) {
      const failed = batch.current.filter((o) => isFailed(o) || wentBack(o)).length;
      next.push({
        id: batch.current[0].id,
        text: t(failed > 0 ? "toast.updatesFailed" : "toast.updatesDone", {
          ok: batch.current.length - failed,
          failed,
        }),
        failed: failed > 0,
        go: () => navigate("updates"),
      });
      batch.current = [];
    }
    if (next.length > 0) setToasts((prev) => [...prev, ...next].slice(-4));
  }, [operations, loaded, fetchedAt, qc, t]);

  const drop = (id: string) => setToasts((prev) => prev.filter((x) => x.id !== id));

  return (
    <div
      className="pointer-events-none fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-end gap-2 md:bottom-4"
      role="status"
    >
      {toasts.map((x) => (
        <ToastCard key={x.id} toast={x} onClose={() => drop(x.id)} />
      ))}
    </div>
  );
}

function ToastCard({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const { t } = useI18n();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const timer = window.setTimeout(() => close.current(), toast.failed ? 15_000 : 6_000);
    return () => window.clearTimeout(timer);
  }, [toast.failed]);
  return (
    <div className="pointer-events-auto flex max-w-sm items-center gap-3 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2.5 text-sm shadow-xl">
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${toast.failed ? "bg-red-500" : "bg-green-500"}`}
        aria-hidden
      />
      <button
        onClick={() => {
          toast.go();
          onClose();
        }}
        className="text-left text-zinc-200 hover:underline"
      >
        {toast.text}
      </button>
      <button
        onClick={onClose}
        aria-label={t("common.close")}
        className="ml-1 text-zinc-500 hover:text-zinc-200"
      >
        ✕
      </button>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import type { Origin, StackStatus } from "../api";
import { useI18n } from "../i18n";

const statusColor: Record<StackStatus, string> = {
  running: "bg-green-500",
  partial: "bg-amber-500",
  stopped: "bg-zinc-500",
  unknown: "bg-zinc-600",
};

export function StatusDot({ status }: { status: StackStatus }) {
  return (
    <span
      className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${statusColor[status]}`}
      title={status}
      aria-label={status}
    />
  );
}

// A per-service state dot (running/exited/absent/...). A failing or still-
// starting health check overrides the color so a running-but-unhealthy
// container doesn't read as a healthy green.
export function ServiceDot({
  state,
  health,
}: {
  state: string;
  health?: string;
}) {
  const color =
    health === "unhealthy"
      ? "bg-red-500"
      : health === "starting"
        ? "bg-amber-500"
        : state === "running"
          ? "bg-green-500"
          : state === "absent"
            ? "bg-zinc-700"
            : "bg-amber-500";
  const label = health ? `${state} (${health})` : state;
  return (
    <span
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${color}`}
      title={label}
      aria-label={label}
    />
  );
}

// HealthBadge surfaces a container's health-check result. It renders nothing for
// healthy containers or ones without a health check — only the states worth
// flagging (a running-but-failing container, or one still warming up).
export function HealthBadge({ health }: { health?: string }) {
  const { t } = useI18n();
  if (health !== "unhealthy" && health !== "starting") return null;
  const unhealthy = health === "unhealthy";
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
        unhealthy ? "bg-red-500/15 text-red-400" : "bg-amber-500/15 text-amber-400"
      }`}
      title={
        unhealthy
          ? t("stacks.unhealthyHelp")
          : t("stacks.healthStartingHelp")
      }
    >
      {unhealthy ? t("stacks.badge.unhealthy") : t("stacks.badge.starting")}
    </span>
  );
}

export function DriftBadge() {
  const { t } = useI18n();
  return (
    <span
      className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-400"
      title={t("drift.short")}
    >
      {t("drift.badge")}
    </span>
  );
}

// DriftInfo is the clickable version of the drift badge: it opens a popover
// explaining what drift means, which services drifted, and how to resolve it.
// Use it anywhere that isn't nested inside another button (detail header,
// table cells); lists keep the plain DriftBadge.
export function DriftInfo({
  services,
  onForceRecreate,
}: {
  services?: string[];
  onForceRecreate?: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div ref={ref} className="relative inline-block">
      <button
        onClick={() => setOpen((v) => !v)}
        className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-400 transition hover:bg-amber-500/25"
        title={t("drift.short")}
      >
        {t("drift.badge")}
      </button>
      {open && (
        <div className="absolute left-0 z-20 mt-1.5 w-80 rounded-lg border border-zinc-700 bg-zinc-900 p-4 text-left shadow-xl">
          <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-amber-400">
            {t("drift.title")}
          </h4>
          <p className="text-xs leading-relaxed text-zinc-300">
            {t("drift.explain")}
          </p>
          {services && services.length > 0 && (
            <p className="mt-2 text-xs text-zinc-400">
              {t("drift.services")}{" "}
              <span className="font-mono text-zinc-200">{services.join(", ")}</span>
            </p>
          )}
          <p className="mt-2 text-xs leading-relaxed text-zinc-500">
            {t("drift.fix")}
          </p>
          {onForceRecreate && (
            <button
              onClick={() => {
                setOpen(false);
                onForceRecreate();
              }}
              className="mt-3 rounded-lg border border-amber-500/40 px-2.5 py-1 text-xs font-medium text-amber-400 transition hover:bg-amber-500/10"
            >
              {t("drift.recreate")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// HelpTip is a round "?" next to a section header that reveals the section's
// explanation in a popover — keeps the page clean without losing the docs.
export function HelpTip({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <span ref={ref} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={t("common.whatIsThis")}
        title={t("common.whatIsThis")}
        className="flex h-4 w-4 items-center justify-center rounded-full border border-zinc-600 text-[10px] font-semibold leading-none text-zinc-500 transition hover:border-zinc-400 hover:text-zinc-200"
      >
        ?
      </button>
      {open && (
        <span className="absolute left-0 top-5 z-20 block w-72 rounded-lg border border-zinc-700 bg-zinc-900 p-3 text-left text-[11px] font-normal normal-case leading-relaxed tracking-normal text-zinc-400 shadow-xl">
          {children}
        </span>
      )}
    </span>
  );
}

// WrapToggle is the "wrap long lines" checkbox shown above the code editors.
export function WrapToggle({
  wrap,
  onChange,
}: {
  wrap: boolean;
  onChange: (v: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-500">
      <input
        type="checkbox"
        checked={wrap}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-accent-500"
      />
      {t("common.wrap")}
    </label>
  );
}

export function OriginBadge({ origin }: { origin: Origin }) {
  const { t } = useI18n();
  const managed = origin === "managed";
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
        managed
          ? "bg-hive-600/20 text-hive-500"
          : "bg-zinc-700/40 text-zinc-400"
      }`}
      title={
        managed
          ? t("stacks.managedHelp")
          : t("stacks.externalHelp")
      }
    >
      {managed ? t("stacks.managed") : t("stacks.external")}
    </span>
  );
}

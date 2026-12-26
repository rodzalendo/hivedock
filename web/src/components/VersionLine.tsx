import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchAppUpdate, fetchHealth, selfUpdate } from "../api";
import { useI18n } from "../i18n";
import { timeAgo } from "../timeAgo";

const RELEASES = "https://github.com/rodzalendo/hivedock/releases";
const linkClass = "inline-block text-[11px] text-accent-500 hover:underline";

// VersionLine shows the running version. Clicking it opens a panel that says
// when HiveDock last looked for its own update and can look again; when a newer
// release exists the version becomes an amber pill with a one-click update.
// `drop` opens the panel downwards (phone header) instead of upwards (sidebar).
export default function VersionLine({ drop = false }: { drop?: boolean }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["app-update"],
    queryFn: () => fetchAppUpdate(),
    staleTime: 60_000,
    refetchInterval: 15 * 60_000, // a tab left open still learns about releases
    retry: false,
  });
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [phase, setPhase] = useState<"idle" | "updating" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || phase === "updating") return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, phase]);

  async function checkNow() {
    setChecking(true);
    setError(null);
    try {
      qc.setQueryData(["app-update"], await fetchAppUpdate(true));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  }

  async function startUpdate() {
    setPhase("updating");
    setError(null);
    try {
      await selfUpdate();
    } catch (err) {
      setPhase("failed");
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    // The server is about to be replaced: poll health until the new version
    // answers, then reload. Fetch errors are expected mid-swap.
    const current = data?.current;
    const started = Date.now();
    const timer = window.setInterval(async () => {
      try {
        const h = await fetchHealth();
        if (h.version && h.version !== current) {
          window.clearInterval(timer);
          window.location.reload();
        }
      } catch {
        /* server restarting */
      }
      if (Date.now() - started > 240_000) {
        window.clearInterval(timer);
        setPhase("failed");
        setError(t("self.stuck", { cmd: "docker logs hivedock-self-update" }));
      }
    }, 3000);
  }

  if (!data) return null;
  // Release builds report a number ("0.2.0" -> "v0.2.0"); dev builds a word.
  const label = /^\d/.test(data.current) ? `v${data.current}` : data.current;
  if (!data.checkable) {
    return (
      <span className="px-1 text-[11px] text-zinc-600" title={t("self.notCheckable")}>
        {label}
      </span>
    );
  }

  const pill = data.hasUpdate
    ? "rounded-full border border-hive-500/40 bg-hive-500/10 px-2 py-0.5 font-medium text-hive-500 hover:bg-hive-500/20"
    : data.verifyFailed
      ? "rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 font-medium text-red-400 hover:bg-red-500/20"
      : "rounded-full border border-zinc-800 px-2 py-0.5 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300";

  return (
    <div ref={ref} className="relative px-1">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={
          data.hasUpdate
            ? t("self.available", { version: data.candidate ?? "" })
            : data.verifyFailed
              ? t("self.unverified")
              : t("self.hint")
        }
        className={`flex items-center gap-1.5 whitespace-nowrap text-[11px] transition ${pill}`}
      >
        {label}
        {data.hasUpdate && (
          <>
            <span aria-hidden>→</span>
            {data.candidate}
          </>
        )}
        {(data.verifyFailed || data.checkError) && (
          <span
            className={`inline-block h-1.5 w-1.5 rounded-full ${data.verifyFailed ? "bg-red-500" : "bg-amber-500"}`}
            aria-hidden
          />
        )}
      </button>

      {open && (
        <div
          className={`absolute z-40 w-64 rounded-lg border border-zinc-700 bg-zinc-900 p-3 text-[11px] leading-relaxed text-zinc-400 shadow-xl ${
            drop ? "right-0 top-7" : "bottom-7 left-0"
          }`}
        >
          <h4 className="text-xs font-semibold text-zinc-100">
            {data.hasUpdate
              ? t("self.updateTitle")
              : data.verifyFailed
                ? t("self.unverifiedTitle")
                : `HiveDock ${label}`}
          </h4>

          {data.hasUpdate ? (
            <p className="mt-1">
              {data.current} → {data.candidate}. {t("self.updateBody")}
            </p>
          ) : data.verifyFailed ? (
            <p className="mt-1 text-red-400">{t("self.unverifiedBody")}</p>
          ) : data.checkError ? (
            <p className="mt-1 break-words text-amber-400">
              {t("self.checkFailed")} {data.checkError}
            </p>
          ) : (
            <p className="mt-1 text-green-400">{t("self.newest")}</p>
          )}
          {data.checkedAt && (
            <p className="mt-0.5 text-zinc-500">
              {t("updates.lastChecked", { ago: timeAgo(new Date(data.checkedAt), t) })}
            </p>
          )}

          {data.hasUpdate && data.mode === "check-only" && (
            <p className="mt-2 rounded-md bg-zinc-800/60 px-2 py-1.5">
              {t("self.checkOnly")}
              <code className="mt-1 block font-mono text-[10px] text-zinc-300">
                docker compose pull &amp;&amp; docker compose up -d
              </code>
            </p>
          )}

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {data.hasUpdate && data.mode !== "check-only" && (
              <button
                onClick={() => void startUpdate()}
                disabled={phase === "updating"}
                className="rounded-lg bg-hive-500 px-2.5 py-1 text-xs font-medium text-zinc-950 transition hover:bg-hive-400 disabled:opacity-60"
              >
                {phase === "updating" ? t("self.updating") : t("self.updateNow")}
              </button>
            )}
            {phase !== "updating" && (
              <button
                onClick={() => void checkNow()}
                disabled={checking}
                className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-60"
              >
                {checking ? t("updates.checking") : t("updates.checkNow")}
              </button>
            )}
            <a
              href={data.notesUrl ?? (data.verifyFailed ? RELEASES : `${RELEASES}/tag/v${data.current}`)}
              target="_blank"
              rel="noreferrer"
              className={linkClass}
            >
              {t("self.notes")} ↗
            </a>
          </div>
          {phase === "updating" && <p className="mt-2 text-zinc-500">{t("self.swapping")}</p>}
          {error && <p className="mt-2 break-words text-red-400">{error}</p>}
        </div>
      )}
    </div>
  );
}

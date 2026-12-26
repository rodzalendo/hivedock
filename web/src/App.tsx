import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Stacks from "./views/Stacks";
import Dashboard from "./views/Dashboard";
import Updates from "./views/Updates";
import Settings from "./views/Settings";
import Hosts from "./views/Hosts";
import ErrorBoundary from "./components/ErrorBoundary";
import OperationWatcher from "./components/OperationWatcher";
import { isActive, useOperations } from "./operations";
import { confirmLeave, setLeaveQuestion } from "./unsaved";
import { useLiveUpdates } from "./useLiveUpdates";
import { useHashRoute, navigate } from "./useHashRoute";
import { useI18n } from "./i18n";
import {
  fetchAppUpdate,
  fetchAuthStatus,
  fetchHealth,
  fetchHosts,
  fetchUpdates,
  logout,
  selfUpdate,
  type AuthStatus,
} from "./api";
import {
  LogoMark,
  HomeIcon,
  StacksIcon,
  UpdatesIcon,
  SettingsIcon,
  HostsIcon,
  SpinnerIcon,
} from "./components/icons";

type View = "home" | "stacks" | "updates" | "settings" | "hosts";

type NavItem = {
  id: View;
  labelKey: string;
  Icon: (p: { className?: string }) => JSX.Element;
};

const nav: NavItem[] = [
  { id: "home", labelKey: "nav.home", Icon: HomeIcon },
  { id: "stacks", labelKey: "nav.stacks", Icon: StacksIcon },
  { id: "updates", labelKey: "nav.updates", Icon: UpdatesIcon },
  { id: "settings", labelKey: "nav.settings", Icon: SettingsIcon },
];

// The Hosts tab appears only once a remote agent is connected — single-host
// users never see multi-host chrome (docs/MULTIHOST.md).
const hostsNav: NavItem = { id: "hosts", labelKey: "nav.hosts", Icon: HostsIcon };

export default function App() {
  // The URL hash is the router (#/stacks, #/updates, …), so a refresh stays
  // on the current page. Unknown/empty hashes land on Home.
  const route = useHashRoute();
  const view: View = ["home", "stacks", "updates", "settings", "hosts"].includes(
    route[0] ?? "",
  )
    ? (route[0] as View)
    : "home";
  const qc = useQueryClient();
  const { t } = useI18n();
  useLiveUpdates();
  useEffect(() => setLeaveQuestion(t("stacks.leaveUnsaved")), [t]);
  const { operations } = useOperations();
  const updating = operations.some((o) => o.kind === "update" && isActive(o));

  const { data: auth } = useQuery({
    queryKey: ["auth-status"],
    queryFn: fetchAuthStatus,
    staleTime: 60_000,
  });

  // Drives the nav badge; shares the cache with the Updates view.
  const { data: updates } = useQuery({
    queryKey: ["updates"],
    queryFn: fetchUpdates,
    staleTime: 30_000,
  });
  // Ignored (keep-pinned) updates don't count toward the badge.
  const updateCount =
    updates?.filter((u) => u.hasUpdate && !u.ignored).length ?? 0;

  // Multi-host: show the Hosts tab only when a remote agent is connected (more
  // than just the local host).
  const { data: hosts } = useQuery({
    queryKey: ["hosts"],
    queryFn: fetchHosts,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
  const navItems = (hosts?.length ?? 0) > 1 ? [...nav, hostsNav] : nav;

  async function handleLogout() {
    if (!confirmLeave()) return;
    try {
      await logout();
    } finally {
      await qc.invalidateQueries({ queryKey: ["auth-status"] });
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-zinc-950 text-zinc-100 md:flex-row">
      {/* Sticky full-viewport column: without md:h-screen the aside stretches to
          the page height, so mt-auto pins the footer (version pill, backend
          status, sign-out) to the bottom of a long page — off-screen on tall
          views like Updates until you scroll all the way down. */}
      <aside className="flex shrink-0 flex-col border-zinc-800 md:sticky md:top-0 md:h-screen md:w-52 md:border-r">
        <div className="flex items-center justify-between border-b border-zinc-800 py-3 pl-6 pr-3 md:border-b-0 md:py-4">
          <button
            onClick={() => navigate("home")}
            className="flex items-center gap-2.5 rounded-lg transition hover:opacity-80"
            title="Home"
          >
            <LogoMark />
            <span className="brand-wordmark font-mono text-[14.5px] font-semibold tracking-[0.02em] text-zinc-50">
              hivedock
            </span>
          </button>
          <div className="md:hidden">
            <SessionControls auth={auth} onLogout={handleLogout} />
          </div>
        </div>

        {/* Phones get a fixed tab bar at the bottom, in thumb reach. */}
        <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-zinc-800 bg-zinc-950 pb-[env(safe-area-inset-bottom)] md:static md:flex-col md:space-y-0.5 md:border-t-0 md:bg-transparent md:px-3 md:pb-0">
          {navItems.map(({ id, labelKey, Icon }) => (
            <button
              key={id}
              onClick={() => navigate(id)}
              aria-current={view === id ? "page" : undefined}
              className={`relative flex min-w-0 flex-1 flex-col items-center gap-1 px-1 py-2.5 text-[11px] font-medium transition md:flex-none md:flex-row md:gap-2.5 md:whitespace-nowrap md:rounded-lg md:px-3 md:py-2 md:text-sm ${
                view === id
                  ? "text-hive-500 md:bg-zinc-800 md:text-zinc-50"
                  : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              }`}
            >
              <Icon className="h-5 w-5 shrink-0 md:h-[15px] md:w-[15px]" />
              <span className="max-w-full truncate">{t(labelKey)}</span>
              {id === "updates" && updating && (
                <SpinnerIcon className="absolute left-1/2 top-1.5 ml-3 h-3.5 w-3.5 text-hive-500 md:static md:ml-auto" />
              )}
              {id === "updates" && !updating && updateCount > 0 && (
                <span className="absolute left-1/2 top-1 ml-2 rounded-full border border-hive-500/30 bg-hive-500/[0.14] px-1.5 py-0.5 font-mono text-[10.5px] font-medium leading-none text-hive-500 md:static md:ml-auto">
                  {updateCount}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="mt-auto hidden space-y-2 p-3 md:block">
          <VersionLine />
          <BackendStatus />
          <SessionControls auth={auth} onLogout={handleLogout} />
        </div>
      </aside>

      <main className="min-w-0 flex-1 overflow-x-hidden px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-5 sm:px-6 md:pb-5 lg:px-8">
        <SystemBanner />
        <ErrorBoundary resetKey={view}>
          {view === "home" && <Dashboard />}
          {view === "stacks" && <Stacks />}
          {view === "updates" && <Updates />}
          {view === "settings" && <Settings />}
          {view === "hosts" && <Hosts />}
        </ErrorBoundary>
      </main>
      <OperationWatcher />
    </div>
  );
}

// SystemBanner surfaces boot-time environment problems (§6.3/§6.4): a STACKS_DIR
// bind mismatch (which puts HiveDock in read-only mode) or an unsupported runtime
// (Podman / rootless Docker). Shares the health query with the sidebar footer.
function SystemBanner() {
  const { data } = useQuery({
    queryKey: ["health"],
    queryFn: fetchHealth,
    refetchInterval: 30_000,
  });
  const warnings = data?.warnings ?? [];
  if (warnings.length === 0) return null;
  const readOnly = !!data?.readOnly;
  return (
    <div
      role="alert"
      className={`mb-4 rounded-lg border px-4 py-3 text-sm ${
        readOnly
          ? "border-red-500/40 bg-red-500/10 text-red-200"
          : "border-amber-500/40 bg-amber-500/10 text-amber-200"
      }`}
    >
      <p className="font-medium">
        {readOnly ? "Read-only mode — action needed" : "Heads up"}
      </p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-[13px] leading-relaxed">
        {warnings.map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    </div>
  );
}

// VersionLine pins the running version to the sidebar bottom. It checks for
// a newer HiveDock release on every page load; when one exists the version
// becomes an amber pill that opens the update panel — release notes link and
// a one-click "Update now" that swaps the container and reloads the page.
function VersionLine() {
  const { data } = useQuery({
    queryKey: ["app-update"],
    queryFn: fetchAppUpdate,
    staleTime: Infinity, // one check per page load
    refetchOnWindowFocus: false,
    retry: false,
  });
  const [open, setOpen] = useState(false);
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

  async function startUpdate() {
    setPhase("updating");
    setError(null);
    try {
      await selfUpdate();
    } catch (err) {
      setPhase("failed");
      setError(err instanceof Error ? err.message : "Update failed to start.");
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
        setError(
          "Still on the old version. Check the server: docker logs hivedock-self-update",
        );
      }
    }, 3000);
  }

  if (!data) return null;
  // Release builds report a number ("0.2.0" -> "v0.2.0"); edge/dev builds
  // report a word — show it as-is, with a hint that update checks need a
  // release build.
  const label = /^\d/.test(data.current) ? `v${data.current}` : data.current;
  return (
    <div ref={ref} className="relative px-1">
      {data.hasUpdate ? (
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 rounded-full border border-hive-500/40 bg-hive-500/10 px-2 py-0.5 text-[11px] font-medium text-hive-500 transition hover:bg-hive-500/20"
          title={`HiveDock ${data.candidate} is available`}
        >
          {label}
          <span aria-hidden>→</span>
          {data.candidate}
        </button>
      ) : data.verifyFailed ? (
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-400 transition hover:bg-red-500/20"
          title="A newer HiveDock tag exists but its signature could not be verified"
        >
          {label}
          <span
            className="inline-block h-1.5 w-1.5 rounded-full bg-red-500"
            aria-hidden
          />
        </button>
      ) : data.checkable ? (
        <button
          onClick={() => setOpen((v) => !v)}
          className="text-[11px] text-zinc-600 transition hover:text-zinc-400"
          title="HiveDock version — click for update status"
        >
          {label}
        </button>
      ) : (
        <span
          className="text-[11px] text-zinc-600"
          title={`Rolling ${data.current} build — update checks and one-click updates need a release build (the :latest image)`}
        >
          {label}
        </span>
      )}

      {open && (
        <div className="absolute bottom-7 left-0 z-30 w-64 rounded-lg border border-zinc-700 bg-zinc-900 p-3 shadow-xl">
          {data.hasUpdate ? (
            <>
              <h4 className="text-xs font-semibold text-zinc-100">
                Update HiveDock
              </h4>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                {data.current} → {data.candidate}. Pulls the new image and
                recreates the container; this page reconnects by itself
                (~30&nbsp;seconds).
              </p>
              {data.notesUrl && (
                <a
                  href={data.notesUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1.5 inline-block text-[11px] text-accent-500 hover:underline"
                >
                  Release notes ↗
                </a>
              )}
              {data.mode === "check-only" ? (
                <p className="mt-2.5 rounded-md bg-zinc-800/60 px-2 py-1.5 text-[11px] leading-relaxed text-zinc-400">
                  One-click update is off (check-only mode). Update from a shell:
                  <code className="mt-1 block font-mono text-[10px] text-zinc-300">
                    docker compose pull &amp;&amp; docker compose up -d
                  </code>
                  or switch to Full in Settings.
                </p>
              ) : (
                <>
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      onClick={() => void startUpdate()}
                      disabled={phase === "updating"}
                      className="rounded-lg bg-hive-500 px-2.5 py-1 text-xs font-medium text-zinc-950 transition hover:bg-hive-400 disabled:opacity-60"
                    >
                      {phase === "updating" ? "Updating…" : "Update now"}
                    </button>
                    {phase !== "updating" && (
                      <button
                        onClick={() => setOpen(false)}
                        className="rounded-lg px-2 py-1 text-xs text-zinc-500 hover:text-zinc-300"
                      >
                        Later
                      </button>
                    )}
                  </div>
                  {phase === "updating" && (
                    <p className="mt-2 text-[11px] text-zinc-500">
                      Swapping containers — waiting for the new version…
                    </p>
                  )}
                  {error && (
                    <p className="mt-2 text-[11px] text-red-400">{error}</p>
                  )}
                </>
              )}
            </>
          ) : data.verifyFailed ? (
            <>
              <h4 className="text-xs font-semibold text-zinc-100">
                Signature check failed
              </h4>
              <p className="mt-1 flex items-start gap-1.5 text-[11px] leading-relaxed text-red-400">
                <span
                  className="mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-red-500"
                  aria-hidden
                />
                A newer tag was published, but its signature could not be
                verified — so it will not be offered. This can mean a release is
                still publishing, or a tampered image. Check the server logs and
                update only from a trusted source.
              </p>
              <a
                href="https://github.com/rodzalendo/hivedock/releases"
                target="_blank"
                rel="noreferrer"
                className="mt-1.5 inline-block text-[11px] text-accent-500 hover:underline"
              >
                All releases ↗
              </a>
            </>
          ) : (
            <>
              <h4 className="text-xs font-semibold text-zinc-100">
                HiveDock {label}
              </h4>
              <p className="mt-1 flex items-center gap-1.5 text-[11px] text-green-400">
                <span
                  className="inline-block h-1.5 w-1.5 rounded-full bg-green-500"
                  aria-hidden
                />
                Up to date — newest release. Checked on page load.
              </p>
              <a
                href={`https://github.com/rodzalendo/hivedock/releases/tag/v${data.current}`}
                target="_blank"
                rel="noreferrer"
                className="mt-1.5 inline-block text-[11px] text-accent-500 hover:underline"
              >
                Release notes ↗
              </a>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// BackendStatus is the compact health line at the bottom of the sidebar
// (replaces the old Status page). Hover for details.
function BackendStatus() {
  const { data, isError } = useQuery({
    queryKey: ["health"],
    queryFn: fetchHealth,
    refetchInterval: 30_000,
  });
  const ok = !!data && !isError && data.status === "ok";
  const { t } = useI18n();
  return (
    <div
      className="flex items-center gap-2 px-1 text-[11px] text-zinc-500"
      title={
        data
          ? `Stacks dir: ${data.stacksDir}\nServer time: ${data.time}`
          : t("sidebar.backendDown")
      }
    >
      <span
        className={`inline-block h-2 w-2 shrink-0 rounded-full ${
          ok ? "bg-green-500" : "bg-red-500"
        }`}
      />
      {ok ? t("sidebar.backendOk") : t("sidebar.backendDown")}
    </div>
  );
}

function SessionControls({
  auth,
  onLogout,
}: {
  auth: AuthStatus | undefined;
  onLogout: () => void;
}) {
  const { t } = useI18n();
  if (!auth) return null;
  // Trusted-proxy (forward-auth) sessions have no local session to end — the
  // proxy owns sign-out — so show the user with an SSO tag and no button.
  if (auth.viaProxy) {
    return (
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-zinc-500">
          {auth.username ?? "admin"}
        </span>
        <span className="text-[10px] text-zinc-600" title="Authenticated by your reverse proxy">
          SSO
        </span>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="truncate text-xs text-zinc-500">
        {auth.username ?? "admin"}
      </span>
      <button
        onClick={onLogout}
        className="rounded-md px-2 py-1 text-xs text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-200"
      >
        {t("sidebar.signOut")}
      </button>
    </div>
  );
}

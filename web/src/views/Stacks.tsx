import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchStacks,
  fetchHosts,
  createStack,
  deleteStack,
  renameStack,
  restartService,
  fetchUpdates,
  type Stack,
  type Service,
  fetchSettings,
  setAutoUndo,
} from "../api";
import { useHost, setHost } from "../hostStore";
import {
  DriftBadge,
  DriftInfo,
  HealthBadge,
  OriginBadge,
  ServiceDot,
  StatusDot,
  HelpTip,
} from "../components/ui";
import { useI18n } from "../i18n";
import { dockerRunToCompose } from "../dockerRun";
import { PencilIcon, RestartIcon, SpinnerIcon, TerminalIcon, TrashIcon } from "../components/icons";
import ContainerTerminal from "../components/ContainerTerminal";
import HostStrip from "../components/HostStrip";
import { useHashRoute, navigate } from "../useHashRoute";
import LogsPanel from "../components/LogsPanel";
import { DeployActions, DeployOutput } from "../components/DeployConsole";
import { startStackAction, useDeployState } from "../deployStore";
import { isActive, useOperations } from "../operations";
import { clearUnsaved, useIsUnsaved } from "../unsaved";
import ComposeEditor from "../components/ComposeEditor";
import EnvEditor from "../components/EnvEditor";

export default function Stacks() {
  const { t } = useI18n();
  // The selected host drives which backend the whole view talks to; "local" is
  // the manager's own host (docs/MULTIHOST.md).
  const host = useHost();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["stacks", host],
    queryFn: () => fetchStacks(host),
    // WebSocket push (useLiveUpdates) drives freshness; this slow interval is a
    // fallback for when the socket is down.
    refetchInterval: 30_000,
  });

  // The selected stack lives in the URL (#/stacks/<name>), so a refresh or a
  // shared link reopens the same stack.
  const route = useHashRoute();
  const selected = route[0] === "stacks" ? (route[1] ?? null) : null;
  const setSelected = (name: string | null): boolean =>
    name ? navigate("stacks", name) : navigate("stacks");
  const qc = useQueryClient();

  // Image-update badges come from the local update checker, which is local-only
  // (the Updates page stays scoped to the manager's host); don't show them on a
  // remote host where they wouldn't apply.
  const { data: updates } = useQuery({
    queryKey: ["updates"],
    queryFn: fetchUpdates,
    staleTime: 30_000,
    enabled: host === "local",
  });
  const stacksWithUpdate = useMemo(() => {
    const set = new Set<string>();
    if (host !== "local") return set;
    for (const u of updates ?? []) {
      if (u.hasUpdate) u.usedBy.forEach((x) => set.add(x.stack));
    }
    return set;
  }, [updates, host]);

  const stacks = useMemo(() => data ?? [], [data]);
  const selectedStack = useMemo(
    () => stacks.find((s) => s.name === selected) ?? null,
    [stacks, selected],
  );

  // Search and quick filters narrow the list only; the open stack stays open.
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<StackFilter | null>(null);
  const matches: Record<StackFilter, (s: Stack) => boolean> = {
    updates: (s) => stacksWithUpdate.has(s.name),
    drift: (s) => !!s.drifted,
    stopped: (s) => s.status !== "running",
  };
  const needle = search.trim().toLowerCase();
  const visible = stacks.filter(
    (s) =>
      (!filter || matches[filter](s)) &&
      (!needle ||
        s.name.toLowerCase().includes(needle) ||
        s.services.some(
          (v) =>
            v.name.toLowerCase().includes(needle) || v.image.toLowerCase().includes(needle),
        )),
  );
  const managed = visible.filter((s) => s.origin === "managed");
  const external = visible.filter((s) => s.origin === "external");

  async function handleCreate(name: string, compose?: string) {
    const created = await createStack(name, compose, host);
    await qc.invalidateQueries({ queryKey: ["stacks", host] });
    setSelected(created.name);
  }

  return (
    <div className="space-y-5">
      <HostStrip />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,22rem)_1fr]">
      {/* Phones show either the list or the open stack, never one far below the other. */}
      <div className={selectedStack ? "hidden lg:block" : undefined}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-medium uppercase tracking-wide text-zinc-400">
            {t("nav.stacks")}
          </h2>
          <div className="relative flex items-center gap-2">
            <HostSwitcher
              value={host}
              onChange={(h) => {
                // The previous host's stack won't exist here.
                if (setSelected(null)) setHost(h);
              }}
            />
            <span className="text-xs text-zinc-600">{stacks.length}</span>
            <NewStack onCreate={handleCreate} existing={stacks.map((s) => s.name)} />
          </div>
        </div>

        {isLoading && <p className="text-sm text-zinc-500">{t("common.loading")}</p>}
        {isError && (
          <p className="text-sm text-red-400">
            {t("stacks.loadFailed")} {(error as Error).message}
          </p>
        )}

        {!isLoading && !isError && stacks.length === 0 && (
          <div className="rounded-lg border border-dashed border-zinc-800 p-6 text-sm text-zinc-500">
            {t("stacks.empty")}
          </div>
        )}

        {stacks.length > 0 && (
          <div className="mb-4 space-y-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("stacks.search")}
              aria-label={t("stacks.search")}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm outline-none focus:border-accent-500"
            />
            <div className="flex flex-wrap gap-1.5">
              {(["updates", "drift", "stopped"] as const)
                .filter((f) => f !== "updates" || host === "local")
                .map((f) => {
                  const on = filter === f;
                  return (
                    <button
                      key={f}
                      onClick={() => setFilter(on ? null : f)}
                      aria-pressed={on}
                      className={`rounded-full border px-2.5 py-0.5 text-xs transition ${
                        on
                          ? "border-accent-500/60 bg-accent-500/10 text-accent-500"
                          : "border-zinc-700 text-zinc-400 hover:bg-zinc-800"
                      }`}
                    >
                      {t(`stacks.filter.${f}`)} {stacks.filter(matches[f]).length}
                    </button>
                  );
                })}
            </div>
            {visible.length === 0 && (
              <p className="pt-2 text-sm text-zinc-500">{t("stacks.noMatch")}</p>
            )}
          </div>
        )}

        {managed.length > 0 && (
          <Group title={t("stacks.managed")}>
            {managed.map((s) => (
              <StackRow
                key={s.name}
                stack={s}
                active={s.name === selected}
                hasUpdate={stacksWithUpdate.has(s.name)}
                onClick={() => setSelected(s.name)}
              />
            ))}
          </Group>
        )}

        {external.length > 0 && (
          <Group title={t("stacks.external")}>
            {external.map((s) => (
              <StackRow
                key={s.name}
                stack={s}
                active={s.name === selected}
                onClick={() => setSelected(s.name)}
              />
            ))}
          </Group>
        )}
      </div>

      <div className={selectedStack ? "min-w-0" : "hidden lg:block"}>
        {selectedStack && (
          <button
            onClick={() => setSelected(null)}
            className="mb-3 flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-200 lg:hidden"
          >
            <span aria-hidden>←</span>
            {t("stacks.back")}
          </button>
        )}
        {selectedStack ? (
          <StackDetail
            key={selectedStack.name}
            stack={selectedStack}
            host={host}
            onDeleted={async () => {
              clearUnsaved(); // its files are gone, nothing left to save
              setSelected(null);
              await qc.invalidateQueries({ queryKey: ["stacks", host] });
            }}
            onRenamed={async (newName) => {
              setSelected(newName);
              await qc.invalidateQueries({ queryKey: ["stacks", host] });
            }}
          />
        ) : (
          <div className="flex h-full min-h-40 items-center justify-center rounded-xl border border-zinc-800 text-sm text-zinc-600">
            {t("stacks.selectOne")}
          </div>
        )}
      </div>
      </div>
    </div>
  );
}

type StackFilter = "updates" | "drift" | "stopped";

// HostSwitcher lets the Stacks view target a connected agent instead of the
// local host (docs/MULTIHOST.md). It only appears once at least one agent is
// connected; an offline host stays selectable (its actions then fail cleanly with
// a clear "host is offline" message).
function HostSwitcher({
  value,
  onChange,
}: {
  value: string;
  onChange: (host: string) => void;
}) {
  const { data: hosts } = useQuery({
    queryKey: ["hosts"],
    queryFn: fetchHosts,
    refetchInterval: 15_000,
  });
  if (!hosts || hosts.length <= 1) return null;
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      title="Host"
      className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 outline-none focus:border-accent-500"
    >
      {hosts.map((h) => (
        <option key={h.name} value={h.name}>
          {h.local ? `${h.name} (this host)` : h.name}
          {h.online ? "" : " — offline"}
        </option>
      ))}
    </select>
  );
}

// NewStack scaffolds a stack: name → dir + compose.yaml. Two modes — a blank
// starter template, or "From docker run" which converts a pasted `docker run`
// command into the compose file (client-side, see dockerRun.ts). On success the
// caller selects the new stack on its Compose tab.
function NewStack({
  onCreate,
  existing,
}: {
  onCreate: (name: string, compose?: string) => Promise<void>;
  existing: string[];
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"blank" | "run">("blank");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [runCmd, setRunCmd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Live conversion while typing a docker run command.
  const conv = useMemo(
    () => (runCmd.trim() ? dockerRunToCompose(runCmd) : null),
    [runCmd],
  );
  // Suggest the parsed service name until the user types their own.
  useEffect(() => {
    if (mode === "run" && !nameEdited && conv?.serviceName) setName(conv.serviceName);
  }, [mode, nameEdited, conv?.serviceName]);

  function reset() {
    setOpen(false);
    setMode("blank");
    setName("");
    setNameEdited(false);
    setRunCmd("");
    setError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    if (existing.includes(trimmed)) {
      setError(t("stacks.nameTaken"));
      return;
    }
    const compose = mode === "run" ? conv?.yaml : undefined;
    if (mode === "run" && !compose) {
      setError(t("stacks.pasteFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(trimmed, compose);
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.wentWrong"));
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800"
      >
        + {t("stacks.new")}
      </button>
    );
  }

  const nameInput = (
    <input
      value={name}
      onChange={(e) => {
        setName(e.target.value);
        setNameEdited(true);
      }}
      placeholder="stack-name"
      onKeyDown={(e) => e.key === "Escape" && reset()}
      className="w-32 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs outline-none focus:border-accent-500"
    />
  );

  // Blank mode keeps the original compact inline form.
  if (mode === "blank") {
    return (
      <form onSubmit={submit} className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setMode("run")}
          title={t("stacks.fromRun")}
          className="rounded-md border border-zinc-700 px-1.5 py-1 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
        >
          {t("stacks.fromRun")}
        </button>
        {nameInput}
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-accent-600 px-2 py-1 text-xs font-medium text-zinc-950 transition hover:bg-accent-500 disabled:opacity-40"
        >
          {t("stacks.create")}
        </button>
        <button
          type="button"
          onClick={reset}
          className="rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:text-zinc-300"
        >
          ✕
        </button>
        {error && (
          <span className="ml-1 max-w-40 truncate text-[11px] text-red-400" title={error}>
            {error}
          </span>
        )}
      </form>
    );
  }

  // "From docker run" mode: a wider panel with a command box, live preview, and
  // any conversion warnings.
  return (
    <form
      onSubmit={submit}
      className="absolute right-0 z-20 mt-2 w-[26rem] max-w-[90vw] space-y-2 rounded-lg border border-zinc-700 bg-zinc-900 p-3 shadow-2xl"
    >
      <div className="flex items-center gap-1 text-[11px]">
        <button
          type="button"
          onClick={() => setMode("blank")}
          className="rounded-md px-2 py-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
        >
          {t("stacks.blank")}
        </button>
        <span className="rounded-md bg-zinc-800 px-2 py-1 text-zinc-200">
          {t("stacks.fromRun")}
        </span>
        <button
          type="button"
          onClick={reset}
          className="ml-auto rounded-md px-1.5 py-1 text-zinc-500 hover:text-zinc-300"
        >
          ✕
        </button>
      </div>
      <textarea
        autoFocus
        value={runCmd}
        onChange={(e) => setRunCmd(e.target.value)}
        placeholder={t("stacks.runPlaceholder")}
        rows={3}
        spellCheck={false}
        className="w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 font-mono text-[11px] outline-none focus:border-accent-500"
      />
      {conv && (
        <>
          <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-600">
            {t("stacks.runPreview")}
          </div>
          <pre className="max-h-48 overflow-auto rounded-md border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] leading-relaxed text-zinc-300">
            {conv.yaml}
          </pre>
          {conv.warnings.length > 0 && (
            <ul className="space-y-0.5 text-[11px] text-amber-400">
              {conv.warnings.map((w, i) => (
                <li key={i}>• {w}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="flex items-center gap-2">
        {nameInput}
        <button
          type="submit"
          disabled={busy || !conv}
          className="rounded-md bg-accent-600 px-2.5 py-1 text-xs font-medium text-zinc-950 transition hover:bg-accent-500 disabled:opacity-40"
        >
          {t("stacks.create")}
        </button>
        {error && (
          <span className="max-w-40 truncate text-[11px] text-red-400" title={error}>
            {error}
          </span>
        )}
      </div>
    </form>
  );
}

// imageTag extracts the tag from an image reference, guarding against the
// registry-port colon (registry:5000/app) and digests (app@sha256:…).
function imageTag(image: string): string | null {
  const ref = image.split("@")[0];
  const lastColon = ref.lastIndexOf(":");
  const lastSlash = ref.lastIndexOf("/");
  if (lastColon > lastSlash) return ref.slice(lastColon + 1);
  return null; // no tag → implicit :latest
}

// A version-looking tag starts with a digit or a "v" + digit ("5.1.2",
// "v1.135.0", "11.4.12"); "latest", "stable", "alpine" don't qualify.
const isVersionTag = (tag: string) => /^v?\d/.test(tag);

// stackVersion summarizes a stack's version for the header: the primary
// service's tag (name matching the stack, e.g. immich-server → immich) when
// there is one, else a single version shared by every service, else null.
function stackVersion(stack: Stack): string | null {
  const tagged = stack.services
    .map((s) => ({ name: s.name.toLowerCase(), tag: imageTag(s.resolvedImage ?? s.image) }))
    .filter((s): s is { name: string; tag: string } => !!s.tag && isVersionTag(s.tag));
  if (tagged.length === 0) return null;
  const slug = stack.name.toLowerCase();
  const primary =
    tagged.find((s) => s.name === slug) ??
    tagged.find((s) => s.name.startsWith(slug));
  if (primary) return primary.tag;
  const distinct = new Set(tagged.map((s) => s.tag));
  return distinct.size === 1 ? tagged[0].tag : null;
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-5">
      <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-600">
        {title}
      </h3>
      <ul className="space-y-1">{children}</ul>
    </div>
  );
}

function StackRow({
  stack,
  active,
  hasUpdate,
  onClick,
}: {
  stack: Stack;
  active: boolean;
  hasUpdate?: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  const running = stack.services.filter((s) => s.state === "running").length;
  const unhealthy = stack.services.some((s) => s.health === "unhealthy");
  return (
    <li>
      <button
        onClick={onClick}
        className={`flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition ${
          active
            ? "border-accent-500/40 bg-zinc-800/60"
            : "border-transparent hover:bg-zinc-900"
        }`}
      >
        <StatusDot status={stack.status} />
        <span className="truncate text-sm text-zinc-100">{stack.name}</span>
        <span className="ml-auto flex items-center gap-2">
          {hasUpdate && (
            <span
              className="rounded bg-hive-600/20 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-hive-500"
              title={t("stacks.updateHelp")}
            >
              {t("stacks.badge.update")}
            </span>
          )}
          {unhealthy && (
            <span
              className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-red-400"
              title={t("stacks.unhealthyHelp")}
            >
              {t("stacks.badge.unhealthy")}
            </span>
          )}
          {stack.drifted && <DriftBadge />}
          <span className="text-xs text-zinc-500">
            {running}/{stack.services.length}
          </span>
        </span>
      </button>
    </li>
  );
}

type ActionMode = "idle" | "rename" | "delete";

function StackDetail({
  stack,
  host,
  onDeleted,
  onRenamed,
}: {
  stack: Stack;
  host: string;
  onDeleted: () => void | Promise<void>;
  onRenamed: (newName: string) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const managed = stack.origin === "managed";
  const services = stack.services ?? [];
  const driftedServices = services.filter((s) => s.drifted).map((s) => s.name);
  const version = stackVersion(stack);
  const key = stack.name;

  return (
    <div className="space-y-4">
      {/* Header card: name + manage actions, deploy buttons, containers. */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
        <div className="flex flex-wrap items-center gap-3 px-5 py-4">
          <StatusDot status={stack.status} />
          <div className="flex flex-col">
            <h2 className="text-base font-semibold leading-tight text-zinc-100">
              {stack.name}
            </h2>
            {version && (
              <span
                className="font-mono text-[11px] text-zinc-500"
                title={t("stacks.versionHelp")}
              >
                {version}
              </span>
            )}
          </div>
          <OriginBadge origin={stack.origin} />
          {stack.drifted && (
            <DriftInfo
              services={driftedServices}
              onForceRecreate={
                managed ? () => void startStackAction(host, stack.name, "recreate") : undefined
              }
            />
          )}
          <span className="text-xs text-zinc-500">{t(`stacks.status.${stack.status}`)}</span>
          {services.some((s) => s.health === "unhealthy") && (
            <span
              className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-red-400"
              title={t("stacks.unhealthyHelp")}
            >
              {t("stacks.badge.unhealthy")}
            </span>
          )}
          {managed && (
            <div className="ml-auto">
              <StackActions
                stack={stack}
                host={host}
                onDeleted={onDeleted}
                onRenamed={onRenamed}
              />
            </div>
          )}
        </div>

        {stack.composeFile && (
          <div className="border-t border-zinc-800 px-5 py-2 font-mono text-[11px] text-zinc-500">
            {stack.composeFile}
          </div>
        )}

        {managed && (
          <div className="border-t border-zinc-800">
            {/* Buttons only — their output renders in the Logs card below, so
                it survives navigating away mid-operation (deployStore). */}
            <DeployActions stack={stack.name} host={host} />
            {host === "local" && <AutoUndoToggle stack={stack.name} />}
          </div>
        )}

        <div className="border-t border-zinc-800 px-5 py-4">
          <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            {t("stacks.containers")}
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-zinc-500">
                  <th className="pb-2 pr-4 font-medium">{t("stacks.col.service")}</th>
                  <th className="pb-2 pr-4 font-medium">{t("stacks.col.image")}</th>
                  <th className="pb-2 pr-4 font-medium">{t("stacks.col.state")}</th>
                  <th className="pb-2 font-medium">{t("stacks.col.ports")}</th>
                  {managed && <th className="pb-2" />}
                </tr>
              </thead>
              <tbody className="align-top">
                {services.map((svc) => (
                  <ServiceRow
                    key={svc.name}
                    svc={svc}
                    stack={managed ? stack.name : undefined}
                    host={host}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Below: Compose/Env (toggled) on the left, always-on Logs right. */}
      <div className={`grid grid-cols-[minmax(0,1fr)] gap-4 ${managed ? "xl:grid-cols-[repeat(2,minmax(0,1fr))]" : ""}`}>
        {managed && <ConfigCard key={`cfg-${key}`} stack={stack.name} host={host} />}

        <OutputCard
          key={`out-${key}`}
          stack={stack.name}
          host={host}
          services={services.map((s) => s.name)}
          managed={managed}
        />
      </div>
    </div>
  );
}

// AutoUndoToggle opts one stack into going back by itself after a bad update.
function AutoUndoToggle({ stack }: { stack: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { autoUndo, loaded } = useOperations();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle(on: boolean) {
    setBusy(true);
    setError(null);
    try {
      await setAutoUndo(stack, on);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.wentWrong"));
    }
    await qc.invalidateQueries({ queryKey: ["operations"] });
    setBusy(false);
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-5 pb-3 text-xs text-zinc-400">
      <label className="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={autoUndo.includes(stack)}
          disabled={busy || !loaded}
          onChange={(e) => void toggle(e.target.checked)}
          className="accent-accent-600"
        />
        {t("stacks.autoUndo")}
      </label>
      <HelpTip>{t("stacks.autoUndoHelp")}</HelpTip>
      {error && <span className="text-red-400">{error}</span>}
    </div>
  );
}

// OutputCard holds the two output streams for a stack behind one set of tabs:
// container Logs, and the Operation pane for compose actions. They stay
// separate because they aren't the same kind of stream — logs carry a service
// and stdout/stderr and support follow/filter, compose output is a flat
// transcript — but they belong in the same place, since both answer "what is
// this stack doing right now".
function OutputCard({
  stack,
  host,
  services,
  managed,
}: {
  stack: string;
  host: string;
  services: string[];
  managed: boolean;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"logs" | "operation">("logs");
  const { phase } = useDeployState(host, stack);

  // Jump to the Operation tab when one starts: the user pressed a button and
  // expects to watch it. Only on the transition into "running", so it never
  // fights a deliberate switch back to Logs while the operation finishes.
  useEffect(() => {
    if (phase === "running") setTab("operation");
  }, [phase]);

  if (!managed) {
    return (
      <div className="self-start rounded-xl border border-zinc-800 bg-zinc-900/40">
        <div className="border-b border-zinc-800 px-5 py-3 text-xs font-medium uppercase tracking-wide text-zinc-400">
          {t("stacks.logs")}
        </div>
        <LogsPanel stack={stack} services={services} host={host} />
      </div>
    );
  }

  return (
    <div className="self-start rounded-xl border border-zinc-800 bg-zinc-900/40">
      <div className="flex items-center gap-1 border-b border-zinc-800 px-4 py-2">
        {(["logs", "operation"] as const).map((id) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium uppercase tracking-wide transition ${
              tab === id
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            {id === "logs" ? t("stacks.logs") : t("stacks.operation")}
            {/* A running op stays visible from the Logs tab too. */}
            {id === "operation" && phase === "running" && (
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500" />
            )}
          </button>
        ))}
      </div>
      {/* LogsPanel stays mounted while hidden so its stream and scrollback
          survive a trip to the Operation tab. */}
      <div className={tab === "logs" ? undefined : "hidden"}>
        <LogsPanel stack={stack} services={services} host={host} />
      </div>
      <div className={tab === "operation" ? undefined : "hidden"}>
        <DeployOutput stack={stack} host={host} />
      </div>
    </div>
  );
}

// ConfigCard holds the stack's editable files — the compose file and its
// .env — in one card with a small toggle between them.
function ConfigCard({ stack, host }: { stack: string; host: string }) {
  const { t } = useI18n();
  const [file, setFile] = useState<"compose" | "env">("compose");
  // Once opened, an editor stays mounted while hidden: switching tabs must not
  // throw away unsaved text.
  const [envOpened, setEnvOpened] = useState(false);
  const unsaved = {
    compose: useIsUnsaved(`${host}/${stack}/compose`),
    env: useIsUnsaved(`${host}/${stack}/env`),
  };
  return (
    <div className="self-start rounded-xl border border-zinc-800 bg-zinc-900/40">
      <div className="flex items-center gap-1 border-b border-zinc-800 px-4 py-2">
        {(["compose", "env"] as const).map((f) => (
          <button
            key={f}
            onClick={() => {
              setFile(f);
              if (f === "env") setEnvOpened(true);
            }}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium uppercase tracking-wide transition ${
              file === f
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            {f === "compose" ? "Compose" : "Env"}
            {unsaved[f] && (
              <span
                className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500"
                title={t("stacks.unsaved")}
              />
            )}
          </button>
        ))}
      </div>
      <div className={file === "compose" ? undefined : "hidden"}>
        <ComposeEditor key={stack} stack={stack} host={host} />
      </div>
      {envOpened && (
        <div className={file === "env" ? undefined : "hidden"}>
          <EnvEditor key={stack} stack={stack} host={host} />
        </div>
      )}
    </div>
  );
}

// StackActions holds the rename + delete controls for a managed stack. Rename
// is blocked while the stack is running (its compose project name can't change
// without orphaning containers); delete stops it first, then removes the dir.
function StackActions({
  stack,
  host,
  onDeleted,
  onRenamed,
}: {
  stack: Stack;
  host: string;
  onDeleted: () => void | Promise<void>;
  onRenamed: (newName: string) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<ActionMode>("idle");
  const [newName, setNewName] = useState(stack.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteVolumes, setDeleteVolumes] = useState(false);
  const running = stack.status === "running" || stack.status === "partial";

  function reset() {
    setMode("idle");
    setError(null);
    setNewName(stack.name);
    setDeleteVolumes(false); // never carry a destructive opt-in across dialogs
  }

  async function doRename(e: React.FormEvent) {
    e.preventDefault();
    const target = newName.trim();
    if (!target || target === stack.name) return reset();
    setBusy(true);
    setError(null);
    try {
      await renameStack(stack.name, target, host);
      await onRenamed(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.wentWrong"));
      setBusy(false);
    }
  }

  async function doDelete() {
    setBusy(true);
    setError(null);
    try {
      await deleteStack(stack.name, deleteVolumes, host);
      await onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.wentWrong"));
      setBusy(false);
    }
  }

  if (mode === "rename") {
    return (
      <form onSubmit={doRename} className="flex flex-col items-end gap-1">
        <div className="flex items-center gap-1.5">
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && reset()}
            className="w-40 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs outline-none focus:border-accent-500"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-accent-600 px-2 py-1 text-xs font-medium text-zinc-950 transition hover:bg-accent-500 disabled:opacity-40"
          >
            {busy ? "…" : t("common.save")}
          </button>
          <button
            type="button"
            onClick={reset}
            className="rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:text-zinc-300"
          >
            ✕
          </button>
        </div>
        {error && <span className="max-w-64 text-right text-[11px] text-red-400">{error}</span>}
      </form>
    );
  }

  if (mode === "delete") {
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="flex items-center gap-2">
          <span className="text-xs text-zinc-400">
            {t("stacks.deleteAsk", { name: stack.name })}
            {running && ` ${t("stacks.deleteStops")}`}
          </span>
          <button
            onClick={doDelete}
            disabled={busy}
            className="rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1 text-xs font-medium text-red-400 transition hover:bg-red-500/20 disabled:opacity-40"
          >
            {busy ? t("stacks.deleting") : t("stacks.delete")}
          </button>
          <button
            onClick={reset}
            disabled={busy}
            className="rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:text-zinc-300"
          >
            {t("common.cancel")}
          </button>
        </div>
        <label className="flex items-center gap-1.5 text-[11px] text-zinc-400">
          <input
            type="checkbox"
            checked={deleteVolumes}
            onChange={(e) => setDeleteVolumes(e.target.checked)}
            disabled={busy}
            className="h-3 w-3 accent-red-500"
          />
          {t("stacks.deleteVolumes")}
        </label>
        <span className="max-w-72 text-right text-[11px] text-zinc-600">
          {error ? (
            <span className="text-red-400">{error}</span>
          ) : deleteVolumes ? (
            <span className="text-red-400">{t("stacks.deleteVolumesHelp")}</span>
          ) : (
            t("stacks.deleteHelp")
          )}
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={() => setMode("rename")}
        disabled={running}
        title={running ? t("stacks.renameStopFirst") : t("stacks.rename")}
        className="flex items-center gap-1.5 rounded-lg border border-accent-500/40 px-3 py-1.5 text-sm font-medium text-accent-500 transition hover:bg-accent-500/10 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <PencilIcon className="h-3.5 w-3.5" />
        {t("stacks.rename")}
      </button>
      <button
        onClick={() => setMode("delete")}
        title={t("stacks.delete")}
        className="flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-sm font-medium text-red-400 transition hover:bg-red-500/10"
      >
        <TrashIcon className="h-3.5 w-3.5" />
        {t("stacks.delete")}
      </button>
    </div>
  );
}

// ServiceRow is one container line; managed stacks (stack prop set) get a
// per-service restart button, whose spinner follows the server's operation.
function ServiceRow({
  svc,
  stack,
  host = "local",
}: {
  svc: Service;
  stack?: string;
  host?: string;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { operations } = useOperations();
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shell, setShell] = useState(false);
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: fetchSettings });
  const canShell = settings?.containerShell !== false && svc.state === "running" && !!svc.containerId;

  const op = operations.find((o) => o.host === host && o.stack === stack && isActive(o));
  const busy = posting || op?.service === svc.name;

  async function onRestart() {
    if (!stack || busy) return;
    setPosting(true);
    setError(null);
    try {
      await restartService(stack, svc.name, host);
      await qc.invalidateQueries({ queryKey: ["operations"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.wentWrong"));
    }
    setPosting(false);
  }

  return (
    <tr className="border-t border-zinc-800/60">
      <td className="py-2 pr-4 text-zinc-200">
        <span className="inline-flex items-center gap-2">
          {svc.name}
          {svc.drifted && <DriftBadge />}
        </span>
      </td>
      <td className="py-2 pr-4 font-mono text-xs text-zinc-400" title={svc.image}>
        {svc.resolvedImage ?? svc.image}
      </td>
      <td className="py-2 pr-4">
        <span className="inline-flex items-center gap-1.5 text-xs text-zinc-300">
          <ServiceDot state={svc.state} health={svc.health} />
          {svc.state}
          <HealthBadge health={svc.health} />
        </span>
      </td>
      <td className="py-2 pr-4 text-xs text-zinc-400">
        {svc.ports && svc.ports.length > 0
          ? svc.ports
              .filter((p) => p.public)
              .map((p) => `${p.public}:${p.private}/${p.type}`)
              .join(", ") || "—"
          : "—"}
      </td>
      {stack && (
        <td className="py-1.5 text-right">
          <span className="inline-flex items-center gap-2">
            {error && (
              <span className="max-w-40 truncate text-[11px] text-red-400" title={error}>
                {error}
              </span>
            )}
            {canShell && (
              <button
                onClick={() => setShell(true)}
                title={t("stacks.openShell", { name: svc.name })}
                className="rounded-md border border-zinc-700 p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
              >
                <TerminalIcon className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              onClick={onRestart}
              disabled={busy || !!op}
              title={`${t("stacks.restart")}: ${svc.name}`}
              className="rounded-md border border-zinc-700 p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
            >
              {busy ? (
                <SpinnerIcon className="h-3.5 w-3.5" />
              ) : (
                <RestartIcon className="h-3.5 w-3.5" />
              )}
            </button>
          </span>
          {shell && svc.containerId && (
            <ContainerTerminal
              containerId={svc.containerId}
              title={stack ? `${stack} / ${svc.name}` : svc.name}
              host={host}
              onClose={() => setShell(false)}
            />
          )}
        </td>
      )}
    </tr>
  );
}

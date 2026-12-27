import { timeAgo } from "../timeAgo";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchUpdates,
  checkUpdates,
  previewUpdate,
  applyUpdates,
  setImageIgnore,
  type Operation,
  type StackUpdate,
  type UpdateEntry,
} from "../api";
import { SpinnerIcon } from "../components/icons";
import { HelpTip } from "../components/ui";
import { useI18n } from "../i18n";
import { isActive, isFailed, useOperations } from "../operations";
import UpdateProgress, { PhaseLabel, UndoButton } from "../components/UpdateProgress";

// One planned compose rewrite awaiting the user's confirmation in the review
// modal — the diff to show and the base hash to lock the apply to (§5.2).
type PlannedEdit = {
  stack: string;
  service: string;
  image: string;
  tag: string;
  diff: string;
  sha256: string;
};

// A digest update planned into the same review: no file rewrite, just a
// pull-always redeploy of every stack that uses the image.
type DigestPlan = {
  image: string;
  stacks: string[];
};

// The pending review bundles both kinds so one confirmation covers the whole
// "Update all" batch — semver rewrites (with diffs) and digest redeploys.
type PlannedReview = {
  edits: PlannedEdit[];
  digests: DigestPlan[];
};

const diffColor: Record<string, string> = {
  major: "bg-red-500/15 text-red-400",
  minor: "bg-amber-500/15 text-amber-400",
  patch: "bg-sky-500/15 text-sky-400",
};

export default function Updates() {
  const { t } = useI18n();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["updates"],
    queryFn: fetchUpdates,
  });
  // What is running comes from the server, never from this page's own memory.
  const { operations, undo, checking: serverChecking } = useOperations();
  const [startingCheck, setStartingCheck] = useState(false);
  const checking = serverChecking || startingCheck;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const updateOps = useMemo(
    () => operations.filter((o) => o.kind === "update"),
    [operations],
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // The pending review: semver diffs + digest redeploys to confirm before
  // anything is written or redeployed.
  const [review, setReview] = useState<PlannedReview | null>(null);

  const qc = useQueryClient();
  const entries = useMemo(() => data ?? [], [data]);

  // Most recent check across all images (drives "Last checked X ago").
  const lastChecked = useMemo(() => {
    let max = "";
    for (const e of entries) {
      if (e.checkedAt && e.checkedAt > max) max = e.checkedAt;
    }
    return max ? new Date(max) : null;
  }, [entries]);
  // "Up to date" may only be claimed for images that were really checked.
  const uncheckedCount = entries.filter((e) => e.kind === "unchecked" || e.kind === "error").length;
  const { available, ignored, current, other } = useMemo(() => {
    const available: UpdateEntry[] = [];
    const ignored: UpdateEntry[] = [];
    const current: UpdateEntry[] = [];
    const other: UpdateEntry[] = [];
    for (const e of entries) {
      if (e.hasUpdate && e.ignored) ignored.push(e);
      else if (e.hasUpdate) available.push(e);
      else if (e.kind === "uptodate") current.push(e);
      else other.push(e);
    }
    return { available, ignored, current, other };
  }, [entries]);

  async function toggleIgnore(e: UpdateEntry) {
    await setImageIgnore(e.image, !e.ignored);
    await qc.invalidateQueries({ queryKey: ["updates"] });
  }

  // Semver updates apply as a compose tag rewrite (with a reviewable diff);
  // digest updates apply as a pull-always redeploy (same tag, moved digest).
  // Both are actionable and selectable — "Update all" covers the two together.
  const applicableSemver = useMemo(
    () => available.filter((e) => e.kind === "semver" && e.candidate && literalUses(e).length > 0),
    [available],
  );
  // A pull refreshes the whole stack. Where that would also move an app whose
  // version is set in .env, it needs its own review and stays out of the batch.
  const envMoving = useMemo(
    () => new Set(entries.filter((e) => usesEnv(e) && tagMoved(e)).flatMap(stacksOf)),
    [entries],
  );
  const applicableDigest = useMemo(
    () => available.filter((e) => e.kind === "digest" && !stacksOf(e).some((s) => envMoving.has(s))),
    [available, envMoving],
  );
  const actionable = useMemo(
    () => [...applicableSemver, ...applicableDigest],
    [applicableSemver, applicableDigest],
  );
  const activeStacks = useMemo(
    () => new Set(operations.filter((o) => o.host === "local" && isActive(o)).map((o) => o.stack)),
    [operations],
  );
  const updating = updateOps.some(isActive);
  const busy = submitting || updating;
  const failedCount = updateOps.filter(isFailed).length;

  async function onCheck() {
    setStartingCheck(true);
    setNote(null);
    try {
      await checkUpdates();
    } catch (err) {
      // A 409 just means a check is already running, which the page will show.
      const msg = err instanceof Error ? err.message : t("common.wentWrong");
      if (!/already running/i.test(msg)) setNote(msg);
    }
    await qc.invalidateQueries({ queryKey: ["operations"] });
    setStartingCheck(false);
  }

  function toggle(image: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(image)) next.delete(image);
      else next.add(image);
      return next;
    });
  }

  function toggleSelect(image: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(image)) next.delete(image);
      else next.add(image);
      return next;
    });
  }

  const allSelected =
    actionable.length > 0 && actionable.every((e) => selected.has(e.image));
  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(actionable.map((e) => e.image)));
  }

  // submit hands the batch to the server; from there progress is read back via
  // useOperations, so nothing about it lives in this component.
  async function submit(stacks: StackUpdate[]) {
    setSubmitting(true);
    setNote(null);
    try {
      await applyUpdates(stacks);
      setSelected(new Set());
    } catch (err) {
      setNote(err instanceof Error ? err.message : t("common.wentWrong"));
    }
    await qc.invalidateQueries({ queryKey: ["operations"] });
    setSubmitting(false);
  }

  function applyDigest(e: UpdateEntry) {
    if (submitting) return;
    if (stacksOf(e).some((s) => envMoving.has(s))) {
      void reviewMany([e]);
      return;
    }
    void submit(planStacks([], [{ image: e.image, stacks: stacksOf(e) }]));
  }

  // Step 1: gather the exact compose diffs for every selected semver update
  // WITHOUT writing anything, plus the redeploy plan for every digest update,
  // and open the review modal (§5.2). Nothing touches disk until the user
  // confirms.
  async function reviewMany(list: UpdateEntry[]) {
    const semverTargets = list.filter(
      (e) => e.kind === "semver" && e.candidate && literalUses(e).length > 0,
    );
    const digestTargets = list.filter((e) => !semverTargets.includes(e) && tagMoved(e));
    if ((semverTargets.length === 0 && digestTargets.length === 0) || submitting) return;
    setNote(null);
    try {
      const edits: PlannedEdit[] = [];
      for (const e of semverTargets) {
        for (const u of literalUses(e)) {
          const p = await previewUpdate(u.stack, u.service, e.candidate!);
          if (p.changed && p.diff) {
            edits.push({
              stack: u.stack,
              service: u.service,
              image: e.image,
              tag: e.candidate!,
              diff: p.diff,
              sha256: p.sha256,
            });
          }
        }
      }
      const digests: DigestPlan[] = digestTargets.map((e) => ({
        image: e.image,
        stacks: stacksOf(e),
      }));
      // Everything else the pull will move in those stacks belongs in the review.
      const pulled = new Set(digests.flatMap((d) => d.stacks));
      for (const e of entries) {
        const stacks = stacksOf(e).filter((s) => pulled.has(s));
        if (tagMoved(e) && stacks.length > 0 && !digests.some((d) => d.image === e.image)) {
          digests.push({ image: e.image, stacks });
        }
      }
      if (edits.length === 0 && digests.length === 0) {
        setNote(t("updates.alreadyAtTarget"));
        return;
      }
      setReview({ edits, digests });
    } catch (err) {
      setNote(err instanceof Error ? err.message : t("common.wentWrong"));
    }
  }

  // Step 2: the user confirmed. Each tag rewrite stays locked to the file hash
  // captured at preview; the server refuses any stack whose file changed since.
  function confirmReview() {
    if (!review || submitting) return;
    const { edits, digests } = review;
    setReview(null);
    void submit(planStacks(edits, digests));
  }

  return (
    <div className="space-y-5">
      {review && (
        <ReviewModal
          edits={review.edits}
          digests={review.digests}
          onCancel={() => setReview(null)}
          onConfirm={confirmReview}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium uppercase tracking-wide text-zinc-400">
            {t("nav.updates")}
          </h2>
          <p
            className={`mt-0.5 flex items-center gap-1.5 text-sm font-medium ${
              failedCount > 0
                ? "text-red-400"
                : available.length > 0
                  ? "text-hive-500"
                  : uncheckedCount > 0
                    ? "text-zinc-400"
                    : "text-green-400"
            }`}
          >
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                failedCount > 0
                  ? "bg-red-500"
                  : available.length > 0
                    ? "bg-hive-500"
                    : uncheckedCount > 0
                      ? "bg-zinc-500"
                      : "bg-green-500"
              }`}
              aria-hidden
            />
            {failedCount > 0
              ? t("updates.failedHeader", { n: failedCount })
              : available.length > 0
              ? available.length === 1
                ? t("updates.oneAvailable")
                : t("updates.manyAvailable", { n: available.length })
              : uncheckedCount > 0
                ? t("updates.someUnchecked", { n: uncheckedCount })
                : t("updates.allUpToDate")}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {note && (
            <span className="text-xs text-amber-400" role="alert">
              {note}
            </span>
          )}
          {!note && lastChecked && (
            <span
              className={`text-xs ${
                Date.now() - lastChecked.getTime() < 60_000
                  ? "text-green-400"
                  : "text-zinc-600"
              }`}
              title={lastChecked.toLocaleString()}
            >
              {t("updates.lastChecked", { ago: timeAgo(lastChecked, t) })}
            </span>
          )}
          <button
            onClick={onCheck}
            disabled={checking}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition ${
              checking
                ? "border-hive-500/60 bg-hive-500/10 text-hive-400"
                : "border-zinc-700 text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800"
            }`}
          >
            {checking && <SpinnerIcon className="h-3.5 w-3.5" />}
            {checking ? t("updates.checking") : t("updates.checkNow")}
          </button>
        </div>
      </div>

      <UpdateProgress ops={updateOps} undo={undo} />

      {isLoading && <p className="text-sm text-zinc-500">{t("common.loading")}</p>}
      {isError && (
        <p className="text-sm text-red-400">
          {t("updates.loadFailed")} {(error as Error).message}
        </p>
      )}

      {!isLoading && !isError && entries.length === 0 && (
        <div className="rounded-lg border border-dashed border-zinc-800 p-6 text-sm text-zinc-500">
          {t("updates.empty")}
        </div>
      )}

      {available.length > 0 && (
        <div>
          <div className="mb-1.5 flex flex-wrap items-center gap-3">
            <h3 className="text-[11px] font-medium uppercase tracking-wider text-zinc-600">
              {t("updates.sectionAvailable")}
            </h3>
            {actionable.length > 0 && (
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-zinc-400">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleSelectAll}
                    disabled={busy}
                    className="accent-accent-500"
                  />
                  {t("updates.selectAll")}
                </label>
                <button
                  onClick={() =>
                    reviewMany(actionable.filter((e) => selected.has(e.image)))
                  }
                  disabled={busy || selected.size === 0}
                  className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                >
                  {t("updates.updateSelected", { n: selected.size })}
                </button>
                <button
                  onClick={() => reviewMany(actionable)}
                  disabled={busy}
                  className="rounded-lg bg-hive-500 px-2.5 py-1 text-xs font-medium text-zinc-950 transition hover:bg-hive-400 disabled:opacity-50"
                >
                  {busy
                    ? t("updates.updating")
                    : t("updates.updateAll", { n: actionable.length })}
                </button>
              </div>
            )}
          </div>
          <ul className="space-y-1">
            {available.map((e) => (
              <UpdateRow
                key={e.image}
                entry={e}
                open={expanded.has(e.image)}
                onToggle={() => toggle(e.image)}
                onApply={
                  e.kind === "semver" && e.candidate && literalUses(e).length > 0
                    ? () => reviewMany([e])
                    : tagMoved(e)
                      ? () => applyDigest(e)
                      : undefined
                }
                op={operationFor(e, updateOps)}
                selectable={actionable.includes(e)}
                checked={selected.has(e.image)}
                onCheck={() => toggleSelect(e.image)}
                onIgnore={() => toggleIgnore(e)}
                disabled={submitting || e.usedBy.some((u) => activeStacks.has(u.stack))}
              />
            ))}
          </ul>
        </div>
      )}

      {undo.length > 0 && (
        <Section
          title={`${t("updates.sectionUndo")} (${undo.length})`}
          storageKey="hivedock-updates-undo-open"
        >
          <li className="pb-1 text-xs text-zinc-500">{t("updates.undoHelp")}</li>
          {undo.map((u) => (
            <li
              key={u.stack}
              className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-zinc-800 bg-zinc-900/40 px-4 py-2.5"
            >
              <span className="text-sm text-zinc-200">{u.stack}</span>
              <span className="min-w-0 flex-1 break-words font-mono text-[11px] text-zinc-500">
                {u.services
                  .map((s) =>
                    s.from === s.to
                      ? `${s.service} (${t("updates.previousBuild")})`
                      : `${s.service} ${s.to.split(":").pop()} → ${s.from.split(":").pop()}`,
                  )
                  .join(", ")}
              </span>
              <span className="text-xs text-zinc-500">{timeAgo(new Date(u.at), t)}</span>
              <UndoButton stack={u.stack} disabled={activeStacks.has(u.stack)} />
            </li>
          ))}
        </Section>
      )}

      {ignored.length > 0 && (
        <div>
          <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-600">
            {t("updates.sectionIgnored")}
            <HelpTip>{t("updates.ignoredHelp")}</HelpTip>
          </h3>
          <ul className="space-y-1">
            {ignored.map((e) => (
              <UpdateRow
                key={e.image}
                entry={e}
                open={expanded.has(e.image)}
                onToggle={() => toggle(e.image)}
                onIgnore={() => toggleIgnore(e)}
              />
            ))}
          </ul>
        </div>
      )}

      {current.length > 0 && (
        <Section
          title={`${t("updates.sectionUpToDate")} (${current.length})`}
          storageKey="hivedock-updates-uptodate-open"
        >
          {current.map((e) => (
            <UpdateRow
              key={e.image}
              entry={e}
              open={expanded.has(e.image)}
              onToggle={() => toggle(e.image)}
              onIgnore={() => toggleIgnore(e)}
            />
          ))}
        </Section>
      )}

      {other.length > 0 && (
        <Section title={t("updates.sectionOther")}>
          {other.map((e) => (
            <UpdateRow
              key={e.image}
              entry={e}
              open={expanded.has(e.image)}
              onToggle={() => toggle(e.image)}
              onIgnore={
                e.kind === "unsupported" ? undefined : () => toggleIgnore(e)
              }
            />
          ))}
        </Section>
      )}
    </div>
  );
}

// Section is a titled list. With a storageKey it is collapsible: closed by
// default, and the choice is remembered in this browser.
function Section({
  title,
  storageKey,
  children,
}: {
  title: string;
  storageKey?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(() => !storageKey || readFlag(storageKey));
  const heading = "text-[11px] font-medium uppercase tracking-wider text-zinc-600";
  return (
    <div>
      {storageKey ? (
        <button
          onClick={() => {
            writeFlag(storageKey, !open);
            setOpen(!open);
          }}
          aria-expanded={open}
          className={`mb-1.5 flex items-center gap-1.5 transition hover:text-zinc-300 ${heading}`}
        >
          <span aria-hidden>{open ? "▾" : "▸"}</span>
          {title}
        </button>
      ) : (
        <h3 className={`mb-1.5 ${heading}`}>{title}</h3>
      )}
      {open && <ul className="space-y-1">{children}</ul>}
    </div>
  );
}

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    /* storage unavailable: the choice just isn't remembered */
  }
}

const stacksOf = (e: UpdateEntry) => [...new Set(e.usedBy.map((u) => u.stack))];

// Uses whose version is written in the compose file, so HiveDock may change it.
// The rest take it from .env, which only the user edits.
const literalUses = (e: UpdateEntry) => e.usedBy.filter((u) => !u.template);
const usesEnv = (e: UpdateEntry) => e.usedBy.some((u) => u.template);

// tagMoved: the same tag now points at a newer build, so pulling is enough.
const tagMoved = (e: UpdateEntry) =>
  e.hasUpdate &&
  (e.kind === "digest" ||
    (!!e.currentDigest && !!e.latestDigest && e.currentDigest !== e.latestDigest));

// envVariable names the variable that holds the whole tag, or null when the tag
// is only partly a variable and the exact line can't be given.
function envVariable(template: string): string | null {
  const m = /:\$(?:\{(\w+)[^{}]*\}|(\w+))$/.exec(template);
  return m ? (m[1] ?? m[2]) : null;
}

// planStacks regroups reviewed changes per stack, so each stack is edited and
// redeployed exactly once however many of its images move.
function planStacks(edits: PlannedEdit[], digests: DigestPlan[]): StackUpdate[] {
  const plan = new Map<string, StackUpdate>();
  const at = (stack: string) => {
    let p = plan.get(stack);
    if (!p) plan.set(stack, (p = { stack, images: [], edits: [], pull: false }));
    return p;
  };
  for (const e of edits) {
    const p = at(e.stack);
    p.edits.push({ service: e.service, tag: e.tag, sha256: e.sha256 });
    if (!p.images.includes(e.image)) p.images.push(e.image);
  }
  for (const d of digests) {
    for (const s of d.stacks) {
      const p = at(s);
      p.pull = true;
      if (!p.images.includes(d.image)) p.images.push(d.image);
    }
  }
  return [...plan.values()];
}

// operationFor picks what an image row should say. Finished operations only
// count until the image has been re-checked; after that the check result rules.
function operationFor(e: UpdateEntry, ops: Operation[]): Operation | undefined {
  const mine = ops.filter((o) => !o.undo && o.images?.includes(e.image));
  return (
    mine.find((o) => isActive(o) && o.phase !== "waiting") ??
    mine.find(isActive) ??
    mine.find((o) => !!o.endedAt && (!e.checkedAt || e.checkedAt < o.endedAt))
  );
}

function UpdateRow({
  entry,
  open,
  onToggle,
  onApply,
  op,
  selectable,
  checked,
  onCheck,
  onIgnore,
  disabled,
}: {
  entry: UpdateEntry;
  open: boolean;
  onToggle: () => void;
  onApply?: () => void;
  op?: Operation;
  selectable?: boolean;
  checked?: boolean;
  onCheck?: () => void;
  onIgnore?: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <li className="rounded-lg border border-zinc-800 bg-zinc-900/40">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 pb-2.5 sm:pb-0 sm:pl-0">
      {selectable && (
        <input
          type="checkbox"
          checked={!!checked}
          onChange={onCheck}
          disabled={disabled}
          aria-label={t("updates.selectImage", { image: entry.image })}
          className="accent-accent-500 sm:ml-3"
        />
      )}
      <button
        onClick={onToggle}
        className="flex min-w-0 flex-1 basis-[80%] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left sm:basis-0"
      >
        <span className="text-zinc-500" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
        <span className="min-w-0 max-w-[calc(100%-2rem)] shrink break-all font-mono text-sm text-zinc-200 sm:max-w-full sm:truncate">
          {entry.image}
        </span>
        <span
          className="hidden max-w-[14rem] shrink-0 truncate text-xs text-zinc-500 sm:inline"
          title={entry.usedBy.map((u) => `${u.stack}/${u.service}`).join(", ")}
        >
          {usageLabel(entry.usedBy)}
        </span>
        <span className="min-w-0 flex-1" />

        {entry.hasUpdate && entry.kind === "semver" && (
          <span className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-zinc-500">{entry.current}</span>
            <span className="text-zinc-600">→</span>
            <span className="font-medium text-zinc-100">{entry.candidate}</span>
            {entry.diff && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${diffColor[entry.diff] ?? "bg-zinc-700/40 text-zinc-300"}`}
              >
                {entry.diff}
              </span>
            )}
          </span>
        )}
        {entry.hasUpdate && entry.kind === "digest" && (
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-sky-400">
            {t("updates.newDigest")}
          </span>
        )}
        {!entry.hasUpdate && <StatusChip entry={entry} />}
      </button>
        {/* On phones the buttons take their own line, at the right. */}
        <span className="ml-3 flex-1 sm:hidden" />
        {op && <PhaseLabel op={op} />}
        {onApply && !(op && (isActive(op) || op.phase === "ok")) && (
          <button
            onClick={onApply}
            disabled={disabled}
            className="flex shrink-0 items-center gap-1.5 rounded-lg bg-hive-500 px-2.5 py-1 text-xs font-medium text-zinc-950 transition hover:bg-hive-400 disabled:opacity-60"
          >
            {entry.kind === "digest" || literalUses(entry).length === 0
              ? t("updates.pullRedeploy")
              : t("updates.updateRedeploy")}
          </button>
        )}
        {onIgnore && (
          <button
            onClick={onIgnore}
            disabled={disabled}
            title={
              entry.ignored ? t("updates.unignoreHelp") : t("updates.ignoreHelp")
            }
            className="shrink-0 rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
          >
            {entry.ignored ? t("updates.unignore") : t("updates.ignore")}
          </button>
        )}
      </div>

      {entry.hasUpdate && !entry.ignored && usesEnv(entry) && <EnvNote entry={entry} />}
      {open && (
        <div className="space-y-2 border-t border-zinc-800 px-4 py-3 text-xs text-zinc-400">
          <div>
            <span className="text-zinc-500">{t("updates.usedBy")}</span>{" "}
            {entry.usedBy.map((u) => `${u.stack}/${u.service}`).join(", ")}
          </div>
          {entry.source && (
            <div>
              <a
                href={entry.source}
                target="_blank"
                rel="noreferrer"
                className="text-accent-500 hover:underline"
              >
                {t("updates.changelog")} ↗
              </a>
            </div>
          )}
          {entry.error && <div className="text-red-400">
              {t("updates.chip.error")}: {entry.error}
            </div>}
          {(entry.currentDigest || entry.latestDigest) && (
            <div className="space-y-0.5 font-mono text-[11px] text-zinc-500">
              {entry.currentDigest && <div>{t("updates.currentDigest")}: {entry.currentDigest}</div>}
              {entry.latestDigest && <div>{t("updates.latestDigest")}: {entry.latestDigest}</div>}
            </div>
          )}
          {entry.checkedAt && (
            <div className="text-[11px] text-zinc-600">
              {t("updates.checkedAt", {
                when: new Date(entry.checkedAt).toLocaleString(),
              })}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

// EnvNote says how to update an app whose version is set in .env.
function EnvNote({ entry }: { entry: UpdateEntry }) {
  const { t } = useI18n();
  const stacks = new Map(
    entry.usedBy.flatMap((u) => (u.template ? [[u.stack, u.template] as const] : [])),
  );
  const tag = entry.current || "latest";
  return (
    <div className="space-y-2 border-t border-zinc-800 px-4 py-3 text-xs text-zinc-400">
      {tagMoved(entry) && (
        <p>{t(/^v?\d/.test(tag) ? "updates.env.moved" : "updates.env.floating", { tag })}</p>
      )}
      {entry.kind === "semver" &&
        entry.candidate &&
        [...stacks].map(([stack, template]) => {
          const name = envVariable(template);
          return (
            <div key={stack} className="space-y-1.5">
              <p>
                {name
                  ? t("updates.env.setLine", { stack, version: entry.candidate! })
                  : t("updates.env.setVersion", { stack, version: entry.candidate! })}
              </p>
              {name && (
                <code className="block w-fit max-w-full select-all break-all rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-zinc-200">
                  {name}={entry.candidate}
                </code>
              )}
              <a
                href={`#/stacks/${encodeURIComponent(stack)}`}
                className="inline-block text-accent-500 hover:underline"
              >
                {t("updates.env.open", { stack })}
              </a>
            </div>
          );
        })}
      {entry.diff === "major" && <p className="text-amber-400">{t("updates.env.major")}</p>}
    </div>
  );
}

// timeAgo renders a compact relative time ("just now", "12m ago", "3h ago"),
// localized via the passed t().

// usageLabel summarizes where an image is used: the distinct stack names, with
// an overflow count when there are more than two.
function usageLabel(usedBy: UpdateEntry["usedBy"]): string {
  const stacks = [...new Set(usedBy.map((u) => u.stack))];
  if (stacks.length === 0) return "";
  if (stacks.length <= 2) return stacks.join(", ");
  return `${stacks[0]}, ${stacks[1]} +${stacks.length - 2}`;
}

function StatusChip({ entry }: { entry: UpdateEntry }) {
  const { t } = useI18n();
  // Compose couldn't fill in the variable, so there is no version to check.
  if (entry.kind === "unsupported" && entry.image.includes("$")) {
    return (
      <span
        title={t("updates.env.unresolved")}
        className="rounded bg-zinc-700/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-400"
      >
        {t("updates.chip.envManaged")}
      </span>
    );
  }
  const map: Record<string, { key: string; cls: string }> = {
    uptodate: { key: "updates.chip.uptodate", cls: "bg-green-500/15 text-green-400" },
    unchecked: { key: "updates.chip.notChecked", cls: "bg-zinc-700/40 text-zinc-400" },
    error: { key: "updates.chip.error", cls: "bg-red-500/15 text-red-400" },
    unsupported: { key: "updates.chip.unsupported", cls: "bg-zinc-700/40 text-zinc-500" },
    digest: { key: "updates.chip.checked", cls: "bg-zinc-700/40 text-zinc-400" },
    semver: { key: "updates.chip.uptodate", cls: "bg-green-500/15 text-green-400" },
  };
  const { key, cls } = map[entry.kind] ?? map.unchecked;
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${cls}`}
    >
      {t(key)}
    </span>
  );
}

// ReviewModal shows the exact compose diffs a batch update will write, plus the
// digest images that will be pulled & redeployed without a file edit, before
// anything touches disk (§5.2). Diffs render as text nodes (no innerHTML).
function ReviewModal({
  edits,
  digests,
  onCancel,
  onConfirm,
}: {
  edits: PlannedEdit[];
  digests: DigestPlan[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const stacks = new Set([
    ...edits.map((e) => e.stack),
    ...digests.flatMap((d) => d.stacks),
  ]).size;
  const total = edits.length + digests.length;
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-zinc-800 px-5 py-3">
          <h3 className="text-sm font-semibold text-zinc-100">
            {t("updates.reviewTitle", { n: total })}
          </h3>
          <p className="mt-0.5 text-xs text-zinc-500">
            {edits.length > 0 && `${t("updates.reviewEdits")} `}
            {digests.length > 0 && `${t("updates.reviewPulls")} `}
            {t("updates.reviewStacks", { n: stacks })}
          </p>
        </div>
        <div className="space-y-3 overflow-auto px-5 py-4">
          {edits.map((e, i) => (
            <div key={`${e.stack}/${e.service}/${i}`}>
              <p className="mb-1 font-mono text-[11px] text-zinc-400">
                {e.stack}/{e.service} → {e.tag}
              </p>
              <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-[11px] leading-relaxed">
                {e.diff.split("\n").map((line, j) => (
                  <div key={j} className={diffLineClass(line)}>
                    {line || " "}
                  </div>
                ))}
              </pre>
            </div>
          ))}
          {digests.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-600">
                {t("updates.reviewNoEdit")}
              </p>
              {digests.map((d) => (
                <div
                  key={d.image}
                  className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2"
                >
                  <p className="truncate font-mono text-[11px] text-zinc-300">
                    {d.image}
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-500">
                    {d.stacks.join(", ")}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-5 py-3">
          <button
            onClick={onCancel}
            className="rounded-lg px-3 py-1.5 text-sm text-zinc-400 transition hover:text-zinc-200"
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={onConfirm}
            className="rounded-lg bg-hive-500 px-3 py-1.5 text-sm font-medium text-zinc-950 transition hover:bg-hive-400"
          >
            {t("updates.applyAll")}
          </button>
        </div>
      </div>
    </div>
  );
}

// diffLineClass colors a unified-diff line: hunk header blue, adds green,
// removes red, context muted. The +++/--- file headers fall through to add/remove.
function diffLineClass(line: string): string {
  if (line.startsWith("@@")) return "text-sky-400";
  if (line.startsWith("+")) return "text-green-400";
  if (line.startsWith("-")) return "text-red-400";
  return "text-zinc-500";
}

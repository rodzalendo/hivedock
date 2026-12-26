import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView } from "@codemirror/view";
import { fetchEnv, saveEnv, type SaveConflict } from "../api";
import { useTheme, isLightTheme } from "../theme";
import { appEditorTheme } from "../editorTheme";
import { useEditorWrap } from "../useEditorWrap";
import { useI18n } from "../i18n";
import { startStackAction, useDeployState } from "../deployStore";
import { useMarkUnsaved } from "../unsaved";
import { WrapToggle } from "./ui";

type Feedback =
  | { kind: "none" }
  | { kind: "saved"; msg: string }
  | { kind: "error"; msg: string };

// EnvEditor edits a managed stack's .env file (plain KEY=VALUE, interpolated by
// compose at deploy time). No `docker compose config` validation is needed here.
// Save only writes the file; Save & Deploy also applies it.
export default function EnvEditor({
  stack,
  host = "local",
}: {
  stack: string;
  host?: string;
}) {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["env", host, stack],
    queryFn: () => fetchEnv(stack, host),
    refetchOnWindowFocus: false,
  });

  const theme = useTheme();
  const { t } = useI18n();
  const [wrap, setWrap] = useEditorWrap();
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [baseSha, setBaseSha] = useState("");
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  const [feedback, setFeedback] = useState<Feedback>({ kind: "none" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (data) {
      setText(data.content);
      setSavedText(data.content);
      setBaseSha(data.sha256);
      setConflict(null);
      setFeedback({ kind: "none" });
    }
  }, [data]);

  const dirty = text !== savedText;
  useMarkUnsaved(`${host}/${stack}/env`, dirty);
  const deploying = useDeployState(host, stack).phase === "running";
  // Remembered across a save conflict, so resolving it still does what was asked.
  const [deployAfter, setDeployAfter] = useState(false);

  async function save(base: string, deploy: boolean) {
    setBusy(true);
    setDeployAfter(deploy);
    setFeedback({ kind: "none" });
    try {
      const res = await saveEnv(stack, text, base, host);
      if (!res.ok) {
        setConflict(res.conflict);
        return;
      }
      setSavedText(res.file.content);
      setText(res.file.content);
      setBaseSha(res.file.sha256);
      setConflict(null);
      setFeedback({ kind: "saved", msg: t(deploy ? "stacks.savedDeploying" : "stacks.saved") });
      if (deploy) void startStackAction(host, stack, "up");
    } catch (err) {
      setFeedback({
        kind: "error",
        msg: err instanceof Error ? err.message : t("common.wentWrong"),
      });
    } finally {
      setBusy(false);
    }
  }

  function loadDiskVersion() {
    if (!conflict) return;
    setText(conflict.content);
    setSavedText(conflict.content);
    setBaseSha(conflict.sha256);
    setConflict(null);
    setFeedback({ kind: "none" });
  }

  if (isLoading) {
    return <p className="px-5 py-4 text-sm text-zinc-500">{t("common.loading")}</p>;
  }
  if (isError) {
    return (
      <p className="px-5 py-4 text-sm text-red-400">
        {t("stacks.fileLoadFailed")} {(error as Error).message}
      </p>
    );
  }

  return (
    <div className="px-5 py-4">
      <div className="mb-2 flex items-center gap-2">
        <span className="font-mono text-[11px] text-zinc-500">{data?.path}</span>
        {data && !data.exists && !dirty && (
          <span className="rounded bg-zinc-700/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-400">
            {t("stacks.newFile")}
          </span>
        )}
        {dirty && (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-400">
            {t("stacks.unsaved")}
          </span>
        )}
        <span className="ml-auto">
          <WrapToggle wrap={wrap} onChange={setWrap} />
        </span>
      </div>

      <div className="overflow-hidden rounded-lg border border-zinc-800">
        <CodeMirror
          value={text}
          height="360px"
          theme={isLightTheme(theme) ? "light" : "dark"}
          extensions={
            wrap ? [EditorView.lineWrapping, appEditorTheme] : [appEditorTheme]
          }
          onChange={(v) => setText(v)}
          basicSetup={{ lineNumbers: true, highlightActiveLine: true }}
          placeholder={"# KEY=value\nPUID=1000\nTZ=Europe/Warsaw"}
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          onClick={() => void save(baseSha, true)}
          disabled={busy || !dirty || deploying}
          className="rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-zinc-950 transition hover:bg-accent-500 disabled:opacity-40"
        >
          {t("stacks.saveDeploy")}
        </button>
        <button
          onClick={() => void save(baseSha, false)}
          disabled={busy || !dirty}
          className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
        >
          {t("common.save")}
        </button>
        <button
          onClick={() => {
            setText(savedText);
            setFeedback({ kind: "none" });
          }}
          disabled={busy || !dirty}
          className="rounded-lg px-3 py-1.5 text-sm text-zinc-400 transition hover:text-zinc-200 disabled:opacity-40"
        >
          {t("stacks.revert")}
        </button>
        <span className="ml-auto text-[11px] text-zinc-600">
          {t("stacks.saveNote")}
        </span>
      </div>

      {conflict && (
        <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <p className="font-medium text-amber-300">{t("stacks.conflictTitle")}</p>
          <p className="mt-1 text-amber-200/80">
            {t("stacks.conflictHelp")}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              onClick={() => void save(conflict.sha256, deployAfter)}
              disabled={busy}
              className="rounded-md bg-amber-500 px-2.5 py-1 font-medium text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
            >
              {t("stacks.overwriteMine")}
            </button>
            <button
              onClick={loadDiskVersion}
              disabled={busy}
              className="rounded-md border border-amber-500/40 px-2.5 py-1 text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
            >
              {t("stacks.loadTheirs")}
            </button>
          </div>
        </div>
      )}

      {feedback.kind !== "none" && (
        <pre
          className={`mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg px-3 py-2 text-xs ${
            feedback.kind === "saved"
              ? "bg-green-500/10 text-green-400"
              : "bg-red-500/10 text-red-400"
          }`}
        >
          {feedback.msg}
        </pre>
      )}
    </div>
  );
}

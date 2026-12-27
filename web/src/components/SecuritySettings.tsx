import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  changePassword,
  disable2FA,
  enable2FA,
  fetchAccount,
  fetchActivity,
  saveSettings,
  start2FA,
  type ActivityEntry,
} from "../api";
import { useI18n } from "../i18n";
import { HelpTip } from "./ui";

const card = "rounded-xl border border-zinc-800 bg-zinc-900/40 p-5";
const heading = "mb-3 flex items-center gap-1.5 text-sm font-medium text-zinc-200";
const input =
  "w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-accent-500";
const primary =
  "rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-zinc-950 transition hover:bg-accent-500 disabled:opacity-50";
const secondary =
  "rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-50";

function Field({
  label,
  value,
  onChange,
  type = "password",
  autoComplete = "current-password",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: "password" | "text";
  autoComplete?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-zinc-400">{label}</span>
      <input
        type={type}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
        className={input}
      />
    </label>
  );
}

// QrCode draws the setup link as an SVG path, in this browser: the secret never
// goes to an image service.
function QrCode({ text }: { text: string }) {
  const { t } = useI18n();
  const [qr, setQr] = useState<{ size: number; path: string } | null>(null);
  useEffect(() => {
    let live = true;
    void import("qrcode-generator").then(({ default: qrcode }) => {
      const code = qrcode(0, "M");
      code.addData(text);
      code.make();
      const size = code.getModuleCount();
      let path = "";
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) if (code.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
      if (live) setQr({ size, path });
    });
    return () => {
      live = false;
    };
  }, [text]);
  if (!qr) return <div className="h-44 w-44" />;
  return (
    <svg
      viewBox={`-3 -3 ${qr.size + 6} ${qr.size + 6}`}
      role="img"
      aria-label={t("account.qr")}
      shapeRendering="crispEdges"
      className="h-44 w-44 rounded-lg"
    >
      <rect x="-3" y="-3" width="100%" height="100%" fill="#fff" />
      <path d={qr.path} fill="#000" />
    </svg>
  );
}

type Step = "idle" | "start" | "scan" | "codes" | "off" | "password";

// AccountSection: two-step login and the password.
export function AccountSection() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["account"], queryFn: fetchAccount });
  const [step, setStep] = useState<Step>("idle");
  const [password, setPassword] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  if (!data) return null;

  function go(to: Step) {
    setStep(to);
    setPassword("");
    setNext("");
    setRepeat("");
    setCode("");
    setError(null);
    if (to !== "scan") setSetup(null);
    if (to !== "codes") setCodes([]);
    if (to !== "idle") setNote(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (step === "password" && next !== repeat) {
      setError(t("auth.mismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (step === "start") {
        const s = await start2FA(password);
        go("scan");
        setSetup(s);
      } else if (step === "scan") {
        const got = await enable2FA(code);
        go("codes");
        setCodes(got);
      } else if (step === "off") {
        await disable2FA(password, code);
        go("idle");
        setNote(t("account.turnedOff"));
      } else if (step === "password") {
        await changePassword(password, next, code);
        go("idle");
        setNote(t("account.passwordChanged"));
      }
      await qc.invalidateQueries({ queryKey: ["account"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.wentWrong"));
    } finally {
      setBusy(false);
    }
  }

  const codeField = (
    <Field
      label={t(step === "scan" ? "account.codeFirst" : "auth.code")}
      value={code}
      onChange={setCode}
      type="text"
      autoComplete="one-time-code"
    />
  );

  return (
    <section className={card}>
      <h3 className={heading}>
        {t("account.title")}
        <HelpTip>{t("account.help")}</HelpTip>
      </h3>
      {data.viaProxy ? (
        <p className="text-sm text-zinc-500">{t("account.viaProxy")}</p>
      ) : step === "idle" ? (
        <>
          <p className="text-sm text-zinc-300">
            {t(data.twoFactor ? "account.isOn" : "account.isOff")}
          </p>
          {data.twoFactor && (
            <p
              className={`mt-1 text-xs ${data.recoveryCodes < 3 ? "text-amber-400" : "text-zinc-500"}`}
            >
              {t("account.codesLeft", { n: data.recoveryCodes })}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {data.twoFactor ? (
              <button onClick={() => go("off")} className={secondary}>
                {t("account.turnOff")}
              </button>
            ) : (
              <button onClick={() => go("start")} className={primary}>
                {t("account.turnOn")}
              </button>
            )}
            <button onClick={() => go("password")} className={secondary}>
              {t("account.changePassword")}
            </button>
          </div>
          {note && <p className="mt-2 text-xs text-green-400">{note}</p>}
        </>
      ) : step === "codes" ? (
        <div className="space-y-3">
          <p className="text-sm text-zinc-300">{t("account.saveCodes")}</p>
          <ul className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg bg-zinc-950 p-3 font-mono text-sm text-zinc-100">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <button onClick={() => go("idle")} className={primary}>
            {t("account.savedThem")}
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="max-w-sm space-y-3">
          {step === "scan" && setup && (
            <>
              <p className="text-sm text-zinc-300">{t("account.scan")}</p>
              <QrCode text={setup.uri} />
              <p className="text-xs text-zinc-500">
                {t("account.typeInstead")}{" "}
                <span className="break-all font-mono text-zinc-300">{setup.secret}</span>
              </p>
            </>
          )}
          {step !== "scan" && (
            <Field label={t("account.currentPassword")} value={password} onChange={setPassword} />
          )}
          {step === "password" && (
            <>
              <Field
                label={t("account.newPassword")}
                value={next}
                onChange={setNext}
                autoComplete="new-password"
              />
              <Field
                label={t("auth.confirm")}
                value={repeat}
                onChange={setRepeat}
                autoComplete="new-password"
              />
            </>
          )}
          {(step === "scan" || (data.twoFactor && step !== "start")) && codeField}
          {error && <p className="text-xs text-red-400">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={primary}>
              {t(
                step === "off"
                  ? "account.turnOff"
                  : step === "password"
                    ? "account.changePassword"
                    : "account.continue",
              )}
            </button>
            <button type="button" onClick={() => go("idle")} className={secondary}>
              {t("common.cancel")}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

// ShellSection turns the in-browser container shell off for everyone.
export function ShellSection({ enabled, onSaved }: { enabled: boolean; onSaved: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle(on: boolean) {
    setBusy(true);
    setError(null);
    try {
      await saveSettings({ containerShell: on });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settings.failedSave"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={card}>
      <h3 className={heading}>{t("shell.title")}</h3>
      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(e) => void toggle(e.target.checked)}
          className="mt-0.5 accent-accent-600"
        />
        <span>
          <span className="text-sm text-zinc-200">{t("shell.toggle")}</span>
          <span className="block text-[11px] leading-relaxed text-zinc-500">{t("shell.help")}</span>
        </span>
      </label>
      {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
    </section>
  );
}

const SHORT = 8;

// ActivitySection lists who did what. Actions without a translation (a newer
// server, or a route nobody named) show as they are rather than disappearing.
export function ActivitySection() {
  const { t, lang } = useI18n();
  const { data, isError, error } = useQuery({
    queryKey: ["activity"],
    queryFn: fetchActivity,
    refetchInterval: 15_000,
  });
  const [all, setAll] = useState(false);
  const when = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });
  const name = (e: ActivityEntry) => {
    const key = `activity.${e.action}`;
    const text = t(key);
    return text === key ? e.action : text;
  };
  const rows = data ?? [];

  return (
    <section className={card}>
      <h3 className={heading}>
        {t("activity.title")}
        <HelpTip>{t("activity.help")}</HelpTip>
      </h3>
      {isError && <p className="text-xs text-red-400">{(error as Error).message}</p>}
      {data && rows.length === 0 && <p className="text-sm text-zinc-500">{t("activity.empty")}</p>}
      <ul className={`divide-y divide-zinc-800/60 ${all ? "max-h-[28rem] overflow-y-auto" : ""}`}>
        {(all ? rows : rows.slice(0, SHORT)).map((e) => (
          <li key={e.id} className="py-1.5 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span
                className={e.error || e.action === "login.failed" ? "text-red-400" : "text-zinc-200"}
              >
                {name(e)}
              </span>
              {e.target && e.action !== "login.failed" && (
                <span className="break-all font-mono text-xs text-zinc-400">{e.target}</span>
              )}
              <time dateTime={e.at} className="ml-auto text-[11px] text-zinc-500">
                {when.format(new Date(e.at))}
              </time>
            </div>
            <p className="break-words text-[11px] text-zinc-500">
              {[e.user, e.ip, e.error].filter(Boolean).join(" · ")}
            </p>
          </li>
        ))}
      </ul>
      {rows.length > SHORT && (
        <button onClick={() => setAll(!all)} className="mt-2 text-xs text-accent-500 hover:underline">
          {t(all ? "activity.less" : "activity.more")}
        </button>
      )}
    </section>
  );
}

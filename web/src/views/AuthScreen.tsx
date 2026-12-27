import { useState } from "react";
import { setupAdmin, login } from "../api";
import { LogoMark } from "../components/icons";
import { useI18n } from "../i18n";

type Mode = "setup" | "login";

// AuthScreen renders the first-run setup form or the login form. On success it
// calls onDone so the gate re-checks auth status and swaps in the app.
export default function AuthScreen({
  mode,
  onDone,
}: {
  mode: Mode;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [askCode, setAskCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isSetup = mode === "setup";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (isSetup && password !== confirm) {
      setError(t("auth.mismatch"));
      return;
    }
    setBusy(true);
    try {
      if (isSetup) {
        await setupAdmin(username.trim(), password, token.trim());
      } else {
        const { needCode } = await login(username.trim(), password, code.trim());
        if (needCode) {
          setAskCode(true);
          setBusy(false);
          return;
        }
      }
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.wentWrong"));
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 text-zinc-100">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900/50 p-8 shadow-xl"
      >
        <div className="mb-6 flex items-center gap-2.5">
          <LogoMark />
          <span className="font-mono text-[15px] font-semibold tracking-[0.02em] text-zinc-50">
            hivedock
          </span>
        </div>

        <h1 className="mb-1 text-base font-medium">
          {isSetup ? t("auth.createTitle") : t("auth.signIn")}
        </h1>
        <p className="mb-6 text-sm text-zinc-500">
          {isSetup
            ? t("auth.createHelp")
            : t("auth.signInHelp")}
        </p>

        <label className="mb-3 block">
          <span className="mb-1 block text-xs font-medium text-zinc-400">
            {t("auth.username")}
          </span>
          <input
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            autoFocus
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-accent-500"
          />
        </label>

        <label className="mb-3 block">
          <span className="mb-1 block text-xs font-medium text-zinc-400">
            {t("auth.password")}
          </span>
          <input
            type="password"
            autoComplete={isSetup ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={isSetup ? 8 : undefined}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-accent-500"
          />
        </label>

        {isSetup && (
          <label className="mb-3 block">
            <span className="mb-1 block text-xs font-medium text-zinc-400">
              {t("auth.confirm")}
            </span>
            <input
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-accent-500"
            />
          </label>
        )}

        {askCode && (
          <label className="mb-3 block">
            <span className="mb-1 block text-xs font-medium text-zinc-400">
              {t("auth.code")}
            </span>
            <input
              type="text"
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              autoFocus
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm outline-none focus:border-accent-500"
            />
            <span className="mt-1 block text-[11px] text-zinc-600">{t("auth.codeHelp")}</span>
          </label>
        )}

        {isSetup && (
          <p className="mb-3 text-[11px] text-zinc-600">
            {t("auth.minLength")}
          </p>
        )}

        {isSetup && (
          <label className="mb-3 block">
            <span className="mb-1 block text-xs font-medium text-zinc-400">
              {t("auth.token")}
            </span>
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              required
              placeholder={t("auth.tokenPlaceholder")}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none focus:border-accent-500"
            />
            <span className="mt-1 block text-[11px] text-zinc-600">
              {t("auth.tokenHelp")}{" "}
              <span className="font-mono text-zinc-500">docker logs hivedock</span>
            </span>
          </label>
        )}

        {error && (
          <p className="mb-3 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="mt-2 w-full rounded-lg bg-accent-600 px-3 py-2 text-sm font-medium text-zinc-950 transition hover:bg-accent-500 disabled:opacity-50"
        >
          {busy
            ? isSetup
              ? t("auth.creating")
              : t("auth.signingIn")
            : isSetup
              ? t("auth.create")
              : t("auth.signIn")}
        </button>
      </form>
    </div>
  );
}

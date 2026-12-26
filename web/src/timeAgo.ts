import type { TFunc } from "./i18n";

// timeAgo renders a past moment as "just now", "5m ago" and so on.
export function timeAgo(d: Date, t: TFunc): string {
  const mins = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (mins < 1) return t("time.justNow");
  if (mins < 60) return t("time.mAgo", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 48) return t("time.hAgo", { n: hours });
  return t("time.dAgo", { n: Math.floor(hours / 24) });
}

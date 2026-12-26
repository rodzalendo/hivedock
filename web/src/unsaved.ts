import { useEffect, useSyncExternalStore } from "react";

// Tracks which editors hold unsaved text, so leaving can ask first. Keys are
// "<host>/<stack>/<file>".
const dirty = new Set<string>();
const listeners = new Set<() => void>();
let question = "You have unsaved changes. Leave without saving?";

function set(key: string, on: boolean) {
  if (dirty.has(key) === on) return;
  if (on) dirty.add(key);
  else dirty.delete(key);
  listeners.forEach((l) => l());
}

export function setLeaveQuestion(text: string) {
  question = text;
}

// confirmLeave returns true when it is fine to leave the page.
export function confirmLeave(): boolean {
  return dirty.size === 0 || window.confirm(question);
}

// clearUnsaved drops every marker: the text is gone on purpose (stack deleted).
export function clearUnsaved() {
  dirty.clear();
  listeners.forEach((l) => l());
}

export function useMarkUnsaved(key: string, on: boolean) {
  useEffect(() => {
    set(key, on);
    return () => set(key, false);
  }, [key, on]);
}

export function useIsUnsaved(key: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => dirty.has(key),
  );
}

// Closing or reloading the tab: browsers show their own wording.
window.addEventListener("beforeunload", (e) => {
  if (dirty.size > 0) e.preventDefault();
});

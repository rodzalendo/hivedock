import { useQuery } from "@tanstack/react-query";
import { fetchOperations, type Operation, type UndoPoint } from "./api";

// Operations are owned by the server (GET /api/operations). The browser polls
// while something is running, so a reload, a second device, or a dropped
// WebSocket message can never leave the UI showing the wrong state.

export const isActive = (o: Operation) =>
  ["waiting", "pulling", "restarting", "checking"].includes(o.phase);

export const isFailed = (o: Operation) =>
  o.phase === "error" || o.phase === "interrupted";

// wentBack: the update failed and HiveDock put the old version back. The app is
// fine, but this must never read as "updated".
export const wentBack = (o: Operation) => o.phase === "ok" && !!o.autoUndo;

const NONE: Operation[] = [];
const NO_UNDO: UndoPoint[] = [];
const NO_STACKS: string[] = [];

export function useOperations() {
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ["operations"],
    queryFn: fetchOperations,
    refetchInterval: (q) => {
      const d = q.state.data;
      return d && (d.checking || d.operations.some(isActive)) ? 1_000 : 10_000;
    },
  });
  return {
    operations: data?.operations ?? NONE,
    undo: data?.undo ?? NO_UNDO,
    autoUndo: data?.autoUndo ?? NO_STACKS,
    checking: data?.checking ?? false,
    loaded: !!data,
    fetchedAt: dataUpdatedAt,
  };
}

import { useQuery } from "@tanstack/react-query";
import { fetchOperations, type Operation } from "./api";

// Operations are owned by the server (GET /api/operations). The browser polls
// while something is running, so a reload, a second device, or a dropped
// WebSocket message can never leave the UI showing the wrong state.

export const isActive = (o: Operation) =>
  o.phase === "waiting" || o.phase === "pulling" || o.phase === "restarting";

export const isFailed = (o: Operation) =>
  o.phase === "error" || o.phase === "interrupted";

const NONE: Operation[] = [];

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
    checking: data?.checking ?? false,
    loaded: !!data,
    fetchedAt: dataUpdatedAt,
  };
}

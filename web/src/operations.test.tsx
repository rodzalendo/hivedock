import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Operation, UpdateEntry } from "./api";
import OperationWatcher from "./components/OperationWatcher";
import { getDeployState, markStarted, syncOperations } from "./deployStore";
import Updates from "./views/Updates";

const op = (o: Partial<Operation>): Operation => ({
  id: "1", host: "local", stack: "media", action: "update", kind: "update",
  images: ["app:latest"], phase: "pulling", startedAt: "2026-01-01T00:00:00Z", ...o,
});
const image = (o: Partial<UpdateEntry>): UpdateEntry => ({
  image: "app:latest", kind: "digest", hasUpdate: true, checkedAt: "2026-01-01T00:00:00Z",
  usedBy: [{ stack: "media", service: "app" }], ...o,
});

let posts: { url: string; body: unknown }[] = [];
function show(ui: React.ReactElement, server: { operations: Operation[]; updates?: UpdateEntry[] }) {
  posts = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== "GET") {
      posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response("{}", { status: 202 });
    }
    const body = url.includes("/operations")
      ? { operations: server.operations, checking: false }
      : (server.updates ?? []);
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
  return qc;
}
afterEach(() => vi.unstubAllGlobals());

it("shows progress of a running batch on a freshly loaded page", async () => {
  show(<Updates />, {
    updates: [image({})],
    operations: [
      op({ percent: 42 }),
      op({ id: "2", stack: "web", phase: "ok" }),
      op({ id: "3", stack: "db", phase: "error", error: "manifest unknown", retryable: true }),
    ],
  });
  expect(await screen.findByText(/1 of 3 done/)).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
  expect(screen.getByText("manifest unknown")).toBeInTheDocument();
  expect(screen.getByText(/Failed updates: 1/)).toBeInTheDocument();
  expect(screen.queryByText("Dismiss")).toBeNull();
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(posts[0]).toEqual({ url: "/api/updates/retry", body: { stack: "db" } }));
});

it("sends one entry per stack, however many of its images moved", async () => {
  show(<Updates />, {
    operations: [],
    updates: [image({}), image({ image: "db:latest", usedBy: [{ stack: "media", service: "db" }] })],
  });
  fireEvent.click(await screen.findByText("Update all (2)"));
  fireEvent.click(await screen.findByText("Apply all & redeploy"));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toEqual({
    stacks: [{ stack: "media", images: ["app:latest", "db:latest"], edits: [], pull: true }],
  });
});

it("announces only what finishes while the page is open", async () => {
  const server = { operations: [op({ id: "old", stack: "web", kind: "action", phase: "ok" }), op({})] };
  const qc = show(<OperationWatcher />, server);
  await waitFor(() => expect(getDeployState("local", "media").phase).toBe("running"));
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  server.operations = [server.operations[0], op({ phase: "ok", endedAt: "2026-01-01T00:01:00Z" })];
  await qc.invalidateQueries({ queryKey: ["operations"] });
  expect(await screen.findByText("Updates finished: 1 done")).toBeInTheDocument();
});

it("recovers a lost finish event but never lets an old result end a new run", () => {
  syncOperations([op({ stack: "lost" })], Date.now());
  syncOperations([op({ stack: "lost", phase: "error", error: "boom" })], Date.now());
  expect(getDeployState("local", "lost")).toMatchObject({ phase: "error", error: "boom" });

  markStarted("local", "again", "up");
  syncOperations([op({ id: "previous", stack: "again", phase: "ok" })], Date.now());
  expect(getDeployState("local", "again").phase).toBe("running");
});

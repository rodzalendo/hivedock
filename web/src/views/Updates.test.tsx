import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import Updates from "./Updates";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderUpdates() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Updates />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.restoreAllMocks());

test("shows an available semver update with candidate and diff", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/updates")) {
        return jsonResponse([
          {
            image: "traefik/whoami:v1.10.0",
            kind: "semver",
            hasUpdate: true,
            current: "v1.10.0",
            candidate: "v1.11.0",
            diff: "minor",
            usedBy: [{ stack: "media", service: "whoami" }],
          },
        ]);
      }
      throw new Error(`unexpected ${String(input)}`);
    }),
  );

  renderUpdates();
  await waitFor(() =>
    expect(screen.getByText("traefik/whoami:v1.10.0")).toBeInTheDocument(),
  );
  expect(screen.getByText("v1.11.0")).toBeInTheDocument();
  expect(screen.getByText("minor")).toBeInTheDocument();
  expect(screen.getByText("1 update available")).toBeInTheDocument();
});

test("Check now posts to the check endpoint", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/updates/check")) {
      return jsonResponse({ images: 2 });
    }
    if (url.includes("/api/updates")) {
      return jsonResponse([]);
    }
    throw new Error(`unexpected ${url} ${init?.method ?? ""}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  renderUpdates();
  await waitFor(() =>
    expect(screen.getByText("Everything up to date")).toBeInTheDocument(),
  );

  fireEvent.click(screen.getByRole("button", { name: /Check now/i }));

  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(
        ([u, i]) =>
          String(u).includes("/api/updates/check") &&
          (i as RequestInit | undefined)?.method === "POST",
      ),
    ).toBe(true),
  );
});

test("a broken update names the reason and can be undone after confirming", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/updates/undo")) {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toMatchObject({ stack: "cache" });
      return jsonResponse({}, 202);
    }
    if (url.includes("/api/operations")) {
      return jsonResponse({
        checking: false,
        operations: [
          {
            id: "1", host: "local", stack: "cache", action: "up", kind: "update",
            phase: "error", error: "redis is running but its health check is failing",
            images: ["redis:7.2.4"], startedAt: new Date().toISOString(), retryable: true,
          },
        ],
        undo: [
          { stack: "cache", at: new Date().toISOString(), services: [{ service: "redis", from: "redis:7.2.4", to: "redis:8.0.0" }] },
        ],
      });
    }
    return jsonResponse([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  const undoCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/updates/undo")).length;

  renderUpdates();
  expect(await screen.findByText(/health check is failing/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: /undo/i })[0]);
  const dialog = await screen.findByRole("alertdialog");
  expect(undoCalls()).toBe(0); // nothing happens before the warning is accepted
  const buttons = dialog.querySelectorAll("button");
  fireEvent.click(buttons[buttons.length - 1]);
  await waitFor(() => expect(undoCalls()).toBe(1));
});

test("does not claim everything is up to date before images were checked", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/api/operations")
        ? jsonResponse({ operations: [], checking: false })
        : jsonResponse([
            { image: "nginx:1.27", kind: "unchecked", hasUpdate: false, usedBy: [{ stack: "web", service: "web" }] },
          ]),
    ),
  );
  renderUpdates();
  expect(await screen.findByText("Not checked: 1")).toBeInTheDocument();
  expect(screen.queryByText("Everything up to date")).not.toBeInTheDocument();
});

// Serves the given rows and collects what gets applied.
function serve(rows: unknown[]) {
  const applied: { stacks: { stack: string; images: string[]; pull: boolean }[] }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/operations")) return jsonResponse({ operations: [], checking: false });
      if (url.includes("/api/updates/apply")) {
        applied.push(JSON.parse(String(init?.body)));
        return jsonResponse({}, 202);
      }
      return jsonResponse(rows);
    }),
  );
  return applied;
}
const env = (service: string) => ({
  stack: "immich", service, template: `immich-${service}:\${IMMICH_VERSION:-release}`,
});

test("an app versioned in .env shows its update and the line to change, but no button", async () => {
  serve([
    { image: "immich-server:v3.3.5", kind: "semver", hasUpdate: true, current: "v3.3.5", candidate: "v4.0.1", diff: "major", usedBy: [env("server")] },
  ]);
  renderUpdates();
  expect(await screen.findByText("IMMICH_VERSION=v4.0.1")).toBeInTheDocument();
  expect(screen.getByText(/big jump/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open immich" })).toHaveAttribute("href", "#/stacks/immich");
  expect(screen.queryByRole("button", { name: /redeploy|Update all/i })).not.toBeInTheDocument();
});

test("a pull that would also move a .env app is kept out of Update all and says so first", async () => {
  const applied = serve([
    { image: "immich-server:release", kind: "digest", hasUpdate: true, current: "release", currentDigest: "a", latestDigest: "b", usedBy: [env("server")] },
    { image: "valkey:9", kind: "digest", hasUpdate: true, currentDigest: "c", latestDigest: "d", usedBy: [{ stack: "immich", service: "redis" }] },
    { image: "app:latest", kind: "digest", hasUpdate: true, currentDigest: "e", latestDigest: "f", usedBy: [{ stack: "other", service: "app" }] },
  ]);
  renderUpdates();
  expect(await screen.findByRole("button", { name: "Update all (1)" })).toBeInTheDocument();
  expect(screen.getByText(/follows “release”/)).toBeInTheDocument();

  const row = screen.getByText("valkey:9").closest("li")!;
  fireEvent.click([...row.querySelectorAll("button")].find((b) => b.textContent === "Pull & redeploy")!);
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("immich-server:release");
  expect(applied).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Apply all & redeploy" }));
  await waitFor(() => expect(applied).toHaveLength(1));
  expect(applied[0].stacks).toEqual([
    { stack: "immich", images: ["valkey:9", "immich-server:release"], edits: [], pull: true },
  ]);
});

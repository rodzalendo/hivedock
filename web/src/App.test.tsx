import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import App from "./App";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function mockApi(appUpdate?: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/host/stats")) {
        return jsonResponse({
          available: false,
          cpuPercent: 0,
          memUsedBytes: 0,
          memTotalBytes: 0,
          numCpu: 0,
        });
      }
      if (url.includes("/api/home")) {
        return jsonResponse([
          {
            stack: "jellyfin",
            service: "jellyfin",
            name: "Jellyfin",
            group: "Media",
            url: "http://host:8096",
            iconSlug: "jellyfin",
            status: "running",
            hidden: false,
          },
        ]);
      }
      if (url.includes("/api/stacks")) {
        return jsonResponse([
          {
            name: "whoami",
            project: "whoami",
            origin: "managed",
            status: "running",
            composeFile: "/srv/stacks/whoami/compose.yaml",
            services: [
              {
                name: "whoami",
                image: "traefik/whoami:v1.10.1",
                state: "running",
                ports: [{ public: 8081, private: 80, type: "tcp" }],
              },
            ],
          },
        ]);
      }
      if (url.includes("/api/operations")) {
        return jsonResponse({ operations: [], checking: false });
      }
      if (url.includes("/api/updates")) {
        return jsonResponse([]);
      }
      if (url.includes("/api/auth/status")) {
        return jsonResponse({
          needsSetup: false,
          authenticated: true,
          username: "admin",
        });
      }
      if (url.includes("/api/app/update")) {
        return jsonResponse(
          appUpdate ?? {
            current: "1.2.3",
            hasUpdate: false,
            checkable: true,
            mode: "full",
          },
        );
      }
      if (url.includes("/api/health")) {
        return jsonResponse({
          status: "ok",
          version: "test",
          stacksDir: "/srv/stacks",
          time: "2026-07-10T00:00:00Z",
        });
      }
      throw new Error(`unexpected url ${url}`);
    }),
  );
}

function renderApp() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("renders the home dashboard by default", async () => {
  mockApi();
  renderApp();

  expect(screen.getByText("hivedock")).toBeInTheDocument();
  // Cards render in a single flat grid (no per-group headers); the card shows
  // the app name and its stack as the subtitle.
  await waitFor(() => expect(screen.getByText("Jellyfin")).toBeInTheDocument());
  expect(screen.getByText("jellyfin")).toBeInTheDocument();
});

test("navigating to Stacks shows the stacks list", async () => {
  mockApi();
  renderApp();

  fireEvent.click(screen.getByRole("button", { name: /Stacks/i }));
  await waitFor(() => expect(screen.getByText("whoami")).toBeInTheDocument());
  // "Managed" now appears both as the section header and the origin badge.
  expect(screen.getAllByText("Managed").length).toBeGreaterThan(0);
});

test("sidebar shows backend health and version", async () => {
  mockApi();
  renderApp();

  // The old Status page moved into the sidebar footer; the version is its
  // own always-visible line (turns into an update pill when one exists).
  await waitFor(() =>
    expect(screen.getByText(/Backend ok/)).toBeInTheDocument(),
  );
  await waitFor(() => expect(screen.getAllByText("v1.2.3").length).toBeGreaterThan(0));
});

test("a failed signature check surfaces the alert state, not an update offer", async () => {
  // A newer tag exists but its signature did not verify: HiveDock must never
  // offer it — it shows the alarm instead (HARDENING.md §3.2).
  mockApi({
    current: "1.2.3",
    hasUpdate: false,
    checkable: true,
    mode: "full",
    verifyFailed: true,
  });
  renderApp();

  const [pill] = await screen.findAllByTitle(/signature could not be verified/i);
  fireEvent.click(pill);
  expect(screen.getByText(/Signature check failed/i)).toBeInTheDocument();
  // Crucially, no apply affordance is offered.
  expect(
    screen.queryByRole("button", { name: /Update now/i }),
  ).not.toBeInTheDocument();
});

test("Check now asks for a fresh answer and turns the version into an update pill", async () => {
  const state = { current: "1.2.3", hasUpdate: false, checkable: true, mode: "full" };
  mockApi(state);
  renderApp();

  fireEvent.click((await screen.findAllByText("v1.2.3"))[0]);
  expect(screen.getByText("You have the newest version.")).toBeInTheDocument();
  Object.assign(state, { hasUpdate: true, candidate: "1.2.4" });
  fireEvent.click(screen.getByRole("button", { name: "Check now" }));
  expect(await screen.findByRole("button", { name: "Update now" })).toBeInTheDocument();
  expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes("refresh=1"))).toBe(true);
});

test("a failed version check is never shown as up to date", async () => {
  mockApi({ current: "1.2.3", hasUpdate: false, checkable: true, mode: "full", checkError: "registry timeout" });
  renderApp();

  fireEvent.click((await screen.findAllByText("v1.2.3"))[0]);
  expect(screen.getByText(/registry timeout/)).toBeInTheDocument();
  expect(screen.queryByText("You have the newest version.")).not.toBeInTheDocument();
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import UpdateProgress from "./components/UpdateProgress";
import { AccountSection, ActivitySection } from "./components/SecuritySettings";
import AuthScreen from "./views/AuthScreen";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const show = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );

afterEach(() => vi.restoreAllMocks());

test("login asks for the code only after the password was accepted", async () => {
  const sent: { password: string; code: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      if (!body.code) return json({ error: "code", needCode: true }, 401);
      return body.code === "123456" ? json({}) : json({ error: "that code is wrong", needCode: true }, 401);
    }),
  );
  const done = vi.fn();
  show(<AuthScreen mode="login" onDone={done} />);
  expect(screen.queryByLabelText(/Login code/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "me" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret-pass" } });
  const button = () => screen.getByRole("button", { name: "Sign in" });
  fireEvent.click(button());
  const code = await screen.findByLabelText(/Login code/);
  fireEvent.change(code, { target: { value: "000000" } });
  fireEvent.click(button());
  expect(await screen.findByText("that code is wrong")).toBeInTheDocument();
  fireEvent.change(code, { target: { value: "123456" } });
  fireEvent.click(button());
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(sent.map((s) => s.code)).toEqual(["", "000000", "123456"]);
});

test("turning on two-step login shows a QR code, then the recovery codes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/start")) return json({ secret: "ABCDEF", uri: "otpauth://totp/HiveDock:me?secret=ABCDEF" });
      if (url.endsWith("/enable")) return json({ recoveryCodes: ["aaaaa-bbbbb", "ccccc-ddddd"] });
      return json({ twoFactor: false, recoveryCodes: 0, viaProxy: false });
    }),
  );
  show(<AccountSection />);
  fireEvent.click(await screen.findByRole("button", { name: "Turn on two-step login" }));
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "x" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("img", { name: /QR code/ })).toBeInTheDocument();
  expect(screen.getByText("ABCDEF")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Code from the app"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByText("aaaaa-bbbbb")).toBeInTheDocument();
});

test("the activity log names actions and still shows ones it doesn't know", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json([
        { id: 2, at: "2026-01-01T10:00:00Z", user: "me", action: "POST /future/thing", target: "x" },
        { id: 1, at: "2026-01-01T09:00:00Z", user: "me", ip: "10.0.0.2", action: "shell.open", target: "web-1" },
      ]),
    ),
  );
  show(<ActivitySection />);
  expect(await screen.findByText("Opened a shell")).toBeInTheDocument();
  expect(screen.getByText("me · 10.0.0.2")).toBeInTheDocument();
  expect(screen.getByText("POST /future/thing")).toBeInTheDocument();
});

test("an automatic undo is never shown as a finished update", () => {
  show(
    <UpdateProgress
      undo={[]}
      ops={[
        {
          id: "1", host: "local", stack: "cache", action: "up", kind: "update", phase: "ok", undo: true,
          autoUndo: "redis keeps crashing", startedAt: new Date().toISOString(),
        },
      ]}
    />,
  );
  expect(screen.getByText("Went back")).toBeInTheDocument();
  expect(screen.getByText(/redis keeps crashing.*old version is running again/)).toBeInTheDocument();
  expect(screen.queryByText("Done")).toBeNull();
  expect(screen.getByText(/0 of 1/)).toBeInTheDocument();
});

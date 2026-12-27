// The online demo: the real UI on made-up data. Only the build made with
// VITE_DEMO=1 contains this file; it replaces fetch and WebSocket so nothing
// ever leaves the visitor's browser, and a reload starts over.
import type {
  ActivityEntry,
  HomeEntry,
  Operation,
  OperationPhase,
  Stack,
  StackAction,
  StackUpdate,
  UndoPoint,
  UpdateEntry,
} from "./api";

type App = { stack: string; group: string; title: string; icon: string; port: number; services: [string, string][] };

const apps: App[] = [
  { stack: "jellyfin", group: "Media", title: "Jellyfin", icon: "jellyfin", port: 8096, services: [["jellyfin", "jellyfin/jellyfin:10.10.3"]] },
  { stack: "immich", group: "Media", title: "Immich", icon: "immich", port: 2283, services: [["server", "ghcr.io/immich-app/immich-server:v1.121.0"], ["machine-learning", "ghcr.io/immich-app/immich-machine-learning:v1.121.0"], ["redis", "valkey/valkey:8-alpine"], ["database", "tensorchord/pgvecto-rs:pg14-v0.2.0"]] },
  { stack: "audiobookshelf", group: "Media", title: "Audiobookshelf", icon: "audiobookshelf", port: 13378, services: [["audiobookshelf", "ghcr.io/advplyr/audiobookshelf:latest"]] },
  { stack: "sonarr", group: "Downloads", title: "Sonarr", icon: "sonarr", port: 8989, services: [["sonarr", "lscr.io/linuxserver/sonarr:4.0.10"]] },
  { stack: "qbittorrent", group: "Downloads", title: "qBittorrent", icon: "qbittorrent", port: 8080, services: [["qbittorrent", "lscr.io/linuxserver/qbittorrent:5.0.2"], ["gluetun", "qmcgaw/gluetun:v3.39.1"]] },
  { stack: "vaultwarden", group: "Home", title: "Vaultwarden", icon: "vaultwarden", port: 8222, services: [["vaultwarden", "vaultwarden/server:1.32.5"]] },
  { stack: "paperless", group: "Home", title: "Paperless-ngx", icon: "paperless-ngx", port: 8000, services: [["webserver", "ghcr.io/paperless-ngx/paperless-ngx:2.13.5"], ["broker", "redis:7-alpine"], ["db", "postgres:16-alpine"]] },
  { stack: "home-assistant", group: "Home", title: "Home Assistant", icon: "home-assistant", port: 8123, services: [["homeassistant", "ghcr.io/home-assistant/home-assistant:stable"]] },
  { stack: "uptime-kuma", group: "System", title: "Uptime Kuma", icon: "uptime-kuma", port: 3001, services: [["uptime-kuma", "louislam/uptime-kuma:1"]] },
  { stack: "gitea", group: "System", title: "Gitea", icon: "gitea", port: 3000, services: [["gitea", "gitea/gitea:1.22.4"]] },
  { stack: "grafana", group: "System", title: "Grafana", icon: "grafana", port: 3002, services: [["grafana", "grafana/grafana:11.3.1"], ["prometheus", "prom/prometheus:v2.55.1"]] },
];

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const files = new Map<string, string>();
// Immich keeps its version in .env, like the real one does.
const template = (image: string) =>
  image.startsWith("ghcr.io/immich-app/") ? image.replace(/:[^:/]+$/, ":${IMMICH_VERSION:-release}") : undefined;
const compose = (a: App) =>
  "services:\n" +
  a.services
    .map(([name, image], i) => `  ${name}:\n    image: ${template(image) ?? image}\n    restart: unless-stopped\n` + (i ? "" : `    ports:\n      - "${a.port}:${a.port}"\n    volumes:\n      - ./data:/data  # keep me\n`))
    .join("");

const stacks: Stack[] = apps.map((a) => {
  files.set(`${a.stack}/compose`, compose(a));
  files.set(`${a.stack}/env`, (a.stack === "immich" ? "IMMICH_VERSION=v1.121.0\n" : "") + "TZ=Europe/Warsaw\nPUID=1000\nPGID=1000\n");
  const stopped = a.stack === "gitea";
  return {
    name: a.stack,
    project: a.stack,
    origin: "managed",
    status: stopped ? "stopped" : "running",
    drifted: a.stack === "sonarr",
    dir: `/opt/stacks/${a.stack}`,
    composeFile: `/opt/stacks/${a.stack}/compose.yaml`,
    services: a.services.map(([name, image], i) => ({
      name,
      image,
      state: stopped ? "exited" : "running",
      drifted: a.stack === "sonarr",
      ports: i ? [] : [{ public: a.port, private: a.port, type: "tcp" }],
    })),
  };
});
stacks.push({
  name: "portainer-agent", project: "portainer-agent", origin: "external", status: "running",
  services: [{ name: "agent", image: "portainer/agent:2.21.4", state: "running", ports: [] }],
});

type Candidate = Pick<UpdateEntry, "kind" | "candidate" | "diff">;
const available = new Map<string, Candidate>([
  ["jellyfin/jellyfin:10.10.3", { kind: "semver", candidate: "10.10.7", diff: "patch" }],
  ["ghcr.io/immich-app/immich-server:v1.121.0", { kind: "semver", candidate: "v1.124.2", diff: "minor" }],
  ["ghcr.io/immich-app/immich-machine-learning:v1.121.0", { kind: "semver", candidate: "v1.124.2", diff: "minor" }],
  ["ghcr.io/advplyr/audiobookshelf:latest", { kind: "digest" }],
  ["vaultwarden/server:1.32.5", { kind: "semver", candidate: "1.33.0", diff: "minor" }],
  ["grafana/grafana:11.3.1", { kind: "semver", candidate: "12.0.0", diff: "major" }],
]);
const ignored = new Set<string>();
const fresh = new Set<string>(); // moved digests already pulled
let checkedAt = ago(12);
let checking = false;
let layout: unknown = { columns: 4, groups: ["Media", "Downloads", "Home", "System"], groupColumns: { Media: 0, Downloads: 1, Home: 2, System: 3 } };
let ops: Operation[] = [];
let undo: UndoPoint[] = [];
let autoUndo: string[] = [];
let containerShell = true;
const activity: ActivityEntry[] = [
  { id: 4, at: ago(9), user: "demo", ip: "192.168.1.20", action: "shell.open", target: "sonarr-sonarr-1" },
  { id: 3, at: ago(31), user: "demo", ip: "192.168.1.20", action: "file.compose", target: "sonarr" },
  { id: 2, at: ago(33), user: "demo", ip: "192.168.1.20", action: "login" },
  { id: 1, at: ago(400), ip: "192.168.1.77", action: "login.failed" },
];
function record(action: string, target: string, error?: string, user = "demo") {
  activity.unshift({ id: activity.length + 1, at: new Date().toISOString(), user, ip: user === "demo" ? "192.168.1.20" : undefined, action, target, error });
}
const logs = new Map<string, string[]>();

function updates(): UpdateEntry[] {
  const rows = new Map<string, UpdateEntry>();
  for (const s of stacks) {
    if (s.origin !== "managed") continue;
    for (const v of s.services) {
      const c = fresh.has(v.image) ? undefined : available.get(v.image);
      const row = rows.get(v.image) ?? {
        image: v.image, kind: c?.kind ?? "uptodate", hasUpdate: !!c, current: v.image.split(":").pop(),
        candidate: c?.candidate, diff: c?.diff, checkedAt, ignored: ignored.has(v.image), usedBy: [],
      };
      row.usedBy.push({ stack: s.name, service: v.name, template: template(v.image) });
      rows.set(v.image, row);
    }
  }
  return [...rows.values()].sort((a, b) => a.image.localeCompare(b.image));
}

const home = (): HomeEntry[] =>
  apps.map((a) => {
    const s = stacks.find((x) => x.name === a.stack);
    return {
      stack: a.stack, service: a.services[0][0], name: a.title, group: a.group, explicitGroup: true, url: `#/stacks/${a.stack}`,
      iconSlug: a.icon, status: s?.status === "running" ? "running" : "exited", hidden: false,
    } as HomeEntry;
  });

// --- fake live events ---

const sockets = new Set<DemoSocket>();
const push = (type: string, payload: unknown = {}) => sockets.forEach((s) => s.emit(type, payload));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

class DemoSocket {
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    sockets.add(this);
    setTimeout(() => this.onopen?.(), 30);
  }
  emit(type: string, payload: unknown) {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify({ type, payload }) });
  }
  async send(raw: string) {
    const msg = JSON.parse(raw) as { type: string; payload: { stack: string } };
    if (msg.type !== "logs:subscribe") return;
    const s = stacks.find((x) => x.name === msg.payload.stack);
    for (let i = 0; this.readyState === 1 && s; i++) {
      const service = s.services[i % s.services.length].name;
      const line = ["Listening on 0.0.0.0", "Health check passed", "GET /api/status 200 3ms", "Scheduled task finished"][i % 4];
      this.emit("logs:line", { stack: s.name, service, stream: "stdout", line: `${new Date().toISOString().slice(11, 19)} INFO ${line}` });
      await wait(i < 12 ? 20 : 2500);
    }
  }
  close() {
    this.readyState = 3;
    sockets.delete(this);
  }
}

function setPhase(op: Operation, phase: OperationPhase, extra: Partial<Operation> = {}) {
  Object.assign(op, { percent: undefined }, extra, { phase });
}
function print(op: Operation, line: string) {
  logs.get(op.stack)?.push(line);
  push("deploy:line", { id: op.id, host: "local", stack: op.stack, line });
}
function begin(stack: string, action: StackAction, kind: Operation["kind"], extra: Partial<Operation> = {}) {
  const op: Operation = {
    id: crypto.randomUUID?.() ?? String(Math.random()), host: "local", stack, action, kind,
    phase: "waiting", startedAt: new Date().toISOString(), ...extra,
  };
  ops = [...ops.filter((o) => o.stack !== stack), op].sort((a, b) => a.stack.localeCompare(b.stack));
  logs.set(stack, []);
  return op;
}
async function run(op: Operation, change: () => void, pull: boolean, broken = false) {
  const s = stacks.find((x) => x.name === op.stack)!;
  setPhase(op, pull ? "pulling" : "restarting");
  push("deploy:start", { id: op.id, host: "local", stack: op.stack, action: op.action });
  if (pull) {
    print(op, ` ${s.services[0].name} Pulling`);
    for (let p = 4; p < 100; p += 7 + Math.random() * 14) {
      op.percent = Math.floor(p);
      await wait(280);
    }
    print(op, ` ${s.services[0].name} Pulled`);
  }
  change();
  setPhase(op, "restarting");
  for (const v of s.services) print(op, ` Container ${op.stack}-${v.name}-1  ${op.action === "stop" ? "Stopping" : "Started"}`);
  await wait(900);
  if (op.kind === "update") {
    setPhase(op, "checking");
    await wait(2200);
  }
  const error = broken ? `${s.services[0].name} is running but its health check is failing` : undefined;
  setPhase(op, broken ? "error" : "ok", { error, retryable: broken, endedAt: new Date().toISOString() });
  checkedAt = new Date().toISOString();
  push("deploy:end", { id: op.id, host: "local", stack: op.stack, ok: !broken, error });
  push("updates:changed");
}
function setImage(stack: string, service: string, image: string) {
  const v = stacks.find((x) => x.name === stack)?.services.find((x) => x.name === service);
  if (!v) return;
  files.set(`${stack}/compose`, (files.get(`${stack}/compose`) ?? "").replace(`  ${service}:\n    image: ${v.image}`, `  ${service}:\n    image: ${image}`));
  v.image = image;
}
const retag = (image: string, tag: string) => image.replace(/:[^:/]+$/, `:${tag}`);

function goBack(point: UndoPoint, reason?: string) {
  const op = begin(point.stack, "up", "update", { undo: true, autoUndo: reason, images: point.services.map((s) => s.from) });
  return run(op, () => {
    for (const s of point.services) {
      if (s.from === s.to) fresh.delete(s.from);
      else setImage(point.stack, s.service, s.from);
    }
    undo = undo.filter((u) => u !== point);
  }, false);
}

async function applyBatch(list: StackUpdate[]) {
  ops = ops.filter((o) => o.phase !== "ok");
  const queue = list.map((u) => ({ u, op: begin(u.stack, u.pull ? "update" : "up", "update", { images: u.images }) }));
  const worker = async () => {
    for (let q = queue.shift(); q; q = queue.shift()) {
      const { u, op } = q;
      const s = stacks.find((x) => x.name === u.stack)!;
      const point: UndoPoint = {
        stack: u.stack, at: new Date().toISOString(),
        services: s.services
          .filter((v) => u.images.includes(v.image))
          .map((v) => {
            const e = u.edits.find((x) => x.service === v.name);
            return { service: v.name, from: v.image, to: e ? retag(v.image, e.tag) : v.image };
          }),
      };
      undo = [point, ...undo.filter((x) => x.stack !== u.stack)];
      await run(op, () => {
        for (const x of point.services) {
          if (x.from === x.to) fresh.add(x.from);
          else setImage(u.stack, x.service, x.to);
        }
      }, true, u.stack === "grafana"); // one release is broken on purpose, to show Undo
      if (op.phase === "error" && autoUndo.includes(u.stack)) {
        record("updates.undo.auto", u.stack, op.error, "HiveDock");
        await goBack(point, op.error);
      }
    }
  };
  await Promise.all([worker(), worker()]);
}

// --- fake API ---

const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const unavailable = () => json({ error: "This is switched off in the demo." }, 409);

async function api(path: string, method: string, body: Record<string, unknown>): Promise<Response> {
  if (path === "/api/auth/status") return json({ needsSetup: false, authenticated: true, username: "demo" });
  if (path === "/api/health") return json({ status: "ok", version: "demo", stacksDir: "/opt/stacks", time: new Date().toISOString() });
  if (path === "/api/app/update") return json({ current: "demo", hasUpdate: false, checkable: false, mode: "off" });
  if (path === "/api/hosts") return json([{ name: "local", local: true, online: true }]);
  if (path === "/api/host/stats") {
    const wobble = Math.sin(Date.now() / 9000);
    return json({ available: true, cpuPercent: 14 + 8 * wobble, memUsedBytes: (9.2 + 0.2 * wobble) * 2 ** 30, memTotalBytes: 32 * 2 ** 30, diskUsedBytes: 412 * 2 ** 30, diskTotalBytes: 930 * 2 ** 30, numCpu: 8 });
  }
  if (path === "/api/home") return json(home());
  if (path === "/api/home/layout") {
    if (method === "PUT") layout = body;
    return json(layout);
  }
  if (path === "/api/settings" && method === "GET")
    return json({ stacksDir: "/opt/stacks", dataDir: "/app/data", checkInterval: "30m", publicHost: "", authMode: "password", updateMode: "full", containerShell, gitAutoCommit: false, gitWorktree: false, apiTokenSet: false, agentTokenSet: false, managerUrl: "", version: "demo" });
  if (path === "/api/settings" && method === "PUT" && Object.keys(body).join() === "containerShell") {
    containerShell = !!body.containerShell;
    record("settings.change", "");
    return json({});
  }
  if (path === "/api/account") return json({ twoFactor: false, recoveryCodes: 0, viaProxy: false });
  if (path === "/api/activity") return json(activity);
  if (path === "/api/updates/auto-undo") {
    autoUndo = autoUndo.filter((s) => s !== body.stack);
    if (body.enabled) autoUndo.push(String(body.stack));
    record("updates.autoundo", String(body.stack));
    return json(null, 204);
  }
  if (path === "/api/settings/registries" && method === "GET") return json([]);

  if (path === "/api/updates") return json(updates());
  if (path === "/api/updates/check") {
    checking = true;
    setTimeout(() => {
      checking = false;
      checkedAt = new Date().toISOString();
      push("updates:changed");
    }, 1800);
    return json({ images: updates().length }, 202);
  }
  if (path === "/api/updates/ignore") {
    if (body.ignored) ignored.add(String(body.image));
    else ignored.delete(String(body.image));
    return json(null, 204);
  }
  if (path === "/api/updates/apply") {
    record("updates.apply", (body.stacks as StackUpdate[]).map((s) => s.stack).join(", "));
    void applyBatch(body.stacks as StackUpdate[]);
    return json({}, 202);
  }
  if (path === "/api/updates/retry") {
    const op = begin(String(body.stack), "up", "update", { images: ops.find((o) => o.stack === body.stack)?.images });
    void run(op, () => {}, false, true);
    return json({}, 202);
  }
  if (path === "/api/updates/undo") {
    const point = undo.find((u) => u.stack === body.stack);
    if (!point) return unavailable();
    record("updates.undo", point.stack);
    void goBack(point);
    return json({}, 202);
  }
  if (path === "/api/operations") {
    if (method === "DELETE") {
      ops = ops.filter((o) => !["ok", "error"].includes(o.phase));
      return json(null, 204);
    }
    return json({ operations: ops, checking, undo, autoUndo });
  }
  if (path.startsWith("/api/operations/log")) {
    const stack = new URLSearchParams(path.split("?")[1]).get("stack") ?? "";
    return json({ id: ops.find((o) => o.stack === stack)?.id, lines: logs.get(stack) ?? [] });
  }

  const m = path.match(/^\/api\/stacks(?:\/([^/]+)(?:\/(.+))?)?$/);
  if (m) {
    const [, name, rest] = m;
    if (!name) return method === "GET" ? json(stacks) : unavailable();
    const s = stacks.find((x) => x.name === decodeURIComponent(name));
    if (!s) return json({ error: "stack not found" }, 404);
    if (!rest) return method === "GET" ? json(s) : unavailable();
    if (rest === "compose/validate") return json({ valid: true });
    if (rest === "compose" || rest === "env") {
      const key = `${s.name}/${rest}`;
      if (method === "PUT") files.set(key, String(body.content));
      const version = method === "PUT" && rest === "env" && /^IMMICH_VERSION=(\S+)/m.exec(String(body.content))?.[1];
      if (version) for (const v of s.services) if (template(v.image)) v.image = retag(v.image, version);
      const path = rest === "env" ? `${s.dir}/.env` : s.composeFile;
      return json({ path, content: files.get(key), sha256: "demo", exists: true });
    }
    const act = rest.match(/^actions\/(\w+)$/);
    const service = rest.match(/^services\/([^/]+)\/(restart|update)$/);
    if (act || service?.[2] === "restart") {
      const action = (act?.[1] ?? "restart") as StackAction;
      const op = begin(s.name, action, "action", { service: service?.[1] });
      void run(op, () => {
        const on = action !== "stop";
        s.status = on ? "running" : "stopped";
        if (action === "up" || action === "recreate") s.drifted = false;
        s.services.forEach((v) => {
          v.state = on ? "running" : "exited";
          if (!s.drifted) v.drifted = false;
        });
      }, action === "pull");
      return json({ id: op.id }, 202);
    }
    if (service) {
      const v = s.services.find((x) => x.name === decodeURIComponent(service[1]))!;
      const tag = String(body.tag);
      return json({
        stack: s.name, service: v.name, tag, changed: true, preview: true, sha256: "demo",
        diff: `@@ ${s.name}/compose.yaml @@\n   ${v.name}:\n-    image: ${v.image}\n+    image: ${retag(v.image, tag)}\n     restart: unless-stopped`,
      });
    }
  }
  return method === "GET" ? json([]) : unavailable();
}

window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
  await wait(60);
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  return api(url.pathname + url.search, init?.method ?? "GET", body);
};
window.WebSocket = DemoSocket as unknown as typeof WebSocket;

const banner = document.createElement("a");
banner.href = "https://github.com/rodzalendo/hivedock";
banner.textContent = "Demo with made-up data. Get HiveDock on GitHub →";
banner.id = "demo-banner";
banner.style.cssText =
  "display:block;padding:6px 12px;text-align:center;font:500 12px 'IBM Plex Sans',sans-serif;background:#d9a13c;color:#09090b;text-decoration:none";
document.body.prepend(banner);
const style = document.createElement("style");
style.textContent =
  "#demo-banner{position:sticky;top:0;z-index:30}@media(min-width:768px){aside{top:28px!important;height:calc(100vh - 28px)!important}}";
document.head.append(style);

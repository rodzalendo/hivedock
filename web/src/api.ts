// Minimal API client. Server state flows through TanStack Query (see main.tsx);
// there is no global state store.

export interface Health {
  status: string;
  version: string;
  stacksDir: string;
  time: string;
  readOnly?: boolean; // a boot check put HiveDock in read-only mode
  warnings?: string[]; // podman/rootless/bind-mismatch notices (§6.3/§6.4)
}

export type Origin = "managed" | "external";
export type StackStatus = "running" | "partial" | "stopped" | "unknown";

export interface Port {
  ip?: string;
  public?: number;
  private: number;
  type: string;
}

export interface Service {
  name: string;
  image: string;
  resolvedImage?: string; // image with its .env variables filled in
  runningImage?: string;
  state: string; // running | exited | created | absent | ...
  status?: string;
  health?: string; // healthy | unhealthy | starting ("" / undefined = no health check)
  drifted?: boolean;
  containerId?: string;
  ports?: Port[];
}

export interface Stack {
  name: string;
  project: string;
  origin: Origin;
  status: StackStatus;
  drifted?: boolean;
  dir?: string;
  composeFile?: string;
  services: Service[];
}

// A 401 from any request means the session lapsed (or never existed): notify the
// auth gate so it re-checks and drops back to the login screen.
function onUnauthorized() {
  window.dispatchEvent(new Event("hivedock:unauthorized"));
}

async function errorMessage(res: Response): Promise<string> {
  let msg = `${res.status} ${res.statusText}`;
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) msg = body.error;
  } catch {
    /* non-JSON error body */
  }
  return msg;
}

async function getJSON<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    if (res.status === 401) onUnauthorized();
    throw new Error(await errorMessage(res));
  }
  return (await res.json()) as T;
}

// csrfToken reads the (non-HttpOnly) CSRF cookie the server set at login; it is
// echoed back in the X-CSRF-Token header on every state-changing request
// (double-submit-cookie CSRF defense).
function csrfToken(): string {
  const m = document.cookie.match(/(?:^|;\s*)hivedock_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

// mutate issues a state-changing request with the CSRF header attached, and maps
// error responses to thrown Errors.
async function mutate(
  url: string,
  method: "POST" | "PUT" | "DELETE",
  body?: unknown,
): Promise<Response> {
  const res = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    if (res.status === 401) onUnauthorized();
    throw new Error(await errorMessage(res));
  }
  return res;
}

// stacksBase builds the stack-route prefix for a host: the unscoped /api/stacks
// for the local host (or omitted host), else the host-scoped mirror
// /api/hosts/{host}/stacks — the same handlers on the server (docs/MULTIHOST.md).
function stacksBase(host?: string): string {
  return host && host !== "local"
    ? `/api/hosts/${encodeURIComponent(host)}/stacks`
    : "/api/stacks";
}

export interface HostStats {
  available: boolean;
  cpuPercent: number;
  memUsedBytes: number;
  memTotalBytes: number;
  diskUsedBytes?: number;
  diskTotalBytes?: number;
  numCpu: number;
  sampledAt?: string;
}

export interface PruneReport {
  imagesDeleted: number;
  spaceReclaimed: number;
}

// pruneSystem removes dangling images and stale build cache. Never touches
// tagged images, containers, volumes, or networks.
export async function pruneSystem(): Promise<PruneReport> {
  const res = await mutate("/api/system/prune", "POST");
  return (await res.json()) as PruneReport;
}

export interface PortLink {
  label: string;
  url: string;
}

export interface HomeEntry {
  stack: string;
  service: string;
  name: string;
  group: string;
  explicitGroup?: boolean; // group came from a compose label, not the stack-name fallback
  url?: string;
  ports?: PortLink[];
  iconSlug?: string;
  stackSlug?: string; // icon fallback when the image slug has no asset
  icon?: string; // explicit icon label (may be a URL or a slug)
  description?: string;
  status: string;
  health?: string; // healthy | unhealthy | starting ("" / undefined = no health check)
  hidden: boolean;
  sidecar?: boolean; // visible helper service rolled up under its stack's primary card
}

export const fetchHome = () => getJSON<HomeEntry[]>("/api/home");

// HomeLayout is the user's dashboard arrangement. All fields optional; the
// server stores it as an opaque JSON object.
export interface HomeLayout {
  columns?: number; // group columns on wide screens (1-4); default 1
  tileSize?: number; // 1 (compact) | 2 (default) | 3 (large)
  sort?: "name" | "status" | "manual";
  groups?: string[]; // user-created group names
  cardGroups?: Record<string, string>; // "stack/service" -> group name ("" = default)
  cardOrder?: Record<string, string[]>; // group name -> card keys (manual sort)
  groupOrder?: string[]; // group names in display order
  groupColumns?: Record<string, number>; // group name -> column index (0-based)
}

export async function fetchHomeLayout(): Promise<HomeLayout> {
  const v = await getJSON<unknown>("/api/home/layout");
  // Tolerate anything non-object (older servers, mocks): fall back to {}.
  if (v && typeof v === "object" && !Array.isArray(v)) return v as HomeLayout;
  return {};
}

export async function saveHomeLayout(layout: HomeLayout): Promise<void> {
  await mutate("/api/home/layout", "PUT", layout);
}

export async function setServiceVisibility(
  stack: string,
  service: string,
  hidden: boolean,
): Promise<void> {
  await mutate(
    `/api/home/${encodeURIComponent(stack)}/${encodeURIComponent(service)}/visibility`,
    "PUT",
    { hidden },
  );
}

// setServiceName persists a custom display name for a service's card; pass an
// empty string to revert to the automatic name.
export async function setServiceName(
  stack: string,
  service: string,
  name: string,
): Promise<void> {
  await mutate(
    `/api/home/${encodeURIComponent(stack)}/${encodeURIComponent(service)}/name`,
    "PUT",
    { name },
  );
}

// setServiceIcon persists a custom icon (URL or dashboard-icons slug) for a
// service; pass an empty string to clear it and revert to the automatic icon.
export async function setServiceIcon(
  stack: string,
  service: string,
  icon: string,
): Promise<void> {
  await mutate(
    `/api/home/${encodeURIComponent(stack)}/${encodeURIComponent(service)}/icon`,
    "PUT",
    { icon },
  );
}

// setServiceUrl persists a custom link URL for a service's card; pass an empty
// string to clear it and revert to the automatic port-derived link.
export async function setServiceUrl(
  stack: string,
  service: string,
  url: string,
): Promise<void> {
  await mutate(
    `/api/home/${encodeURIComponent(stack)}/${encodeURIComponent(service)}/url`,
    "PUT",
    { url },
  );
}

// ---- Auth ----

export interface AuthStatus {
  needsSetup: boolean;
  authenticated: boolean;
  username?: string;
  viaProxy?: boolean; // authenticated by a trusted proxy header (no local session)
}

export const fetchAuthStatus = () => getJSON<AuthStatus>("/api/auth/status");

export async function setupAdmin(
  username: string,
  password: string,
  token: string,
): Promise<void> {
  await mutate("/api/auth/setup", "POST", { username, password, token });
}

export async function login(
  username: string,
  password: string,
  code = "",
): Promise<{ needCode: boolean }> {
  // Not mutate(): a 401 here is an answer to the form, not an expired session.
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, code }),
  });
  if (res.ok) return { needCode: false };
  const body = (await res.json().catch(() => ({}))) as { error?: string; needCode?: boolean };
  if (body.needCode && !code) return { needCode: true };
  throw new Error(body.error ?? `${res.status} ${res.statusText}`);
}

// ---- Account & activity ----

export interface Account {
  twoFactor: boolean;
  recoveryCodes: number; // unused ones left
  viaProxy: boolean;
}

export const fetchAccount = () => getJSON<Account>("/api/account");

export async function changePassword(password: string, newPassword: string, code: string) {
  await mutate("/api/account/password", "POST", { password, newPassword, code });
}

export async function start2FA(password: string): Promise<{ secret: string; uri: string }> {
  return (await mutate("/api/account/2fa/start", "POST", { password })).json();
}

export async function enable2FA(code: string): Promise<string[]> {
  const res = await mutate("/api/account/2fa/enable", "POST", { code });
  return ((await res.json()) as { recoveryCodes: string[] }).recoveryCodes;
}

export async function disable2FA(password: string, code: string) {
  await mutate("/api/account/2fa/disable", "POST", { password, code });
}

export interface ActivityEntry {
  id: number;
  at: string;
  user?: string;
  ip?: string;
  action: string;
  target?: string;
  error?: string;
}

export const fetchActivity = () => getJSON<ActivityEntry[]>("/api/activity");

export async function logout(): Promise<void> {
  await mutate("/api/auth/logout", "POST");
}

// ---- Stack mutations ----

export type StackAction =
  | "up"
  | "down"
  | "restart"
  | "pull"
  | "stop"
  | "recreate"
  | "update"; // up -d --pull always: apply a moved digest on a latest-style tag

export interface DeployAck {
  id: string;
  stack: string;
  action: StackAction;
}

// runStackAction triggers a compose lifecycle operation. It returns as soon as
// the operation is accepted (202); the streamed output arrives over the
// WebSocket as deploy:* messages (see useLiveUpdates → hivedock:deploy events).
export async function runStackAction(
  name: string,
  action: StackAction,
  host?: string,
): Promise<DeployAck> {
  const res = await mutate(
    `${stacksBase(host)}/${encodeURIComponent(name)}/actions/${action}`,
    "POST",
  );
  return (await res.json()) as DeployAck;
}

// restartService restarts a single service of a managed stack. Accepted (202)
// immediately; output streams over the WebSocket like any stack action.
export async function restartService(
  stack: string,
  service: string,
  host?: string,
): Promise<DeployAck> {
  const res = await mutate(
    `${stacksBase(host)}/${encodeURIComponent(stack)}/services/${encodeURIComponent(service)}/restart`,
    "POST",
  );
  return (await res.json()) as DeployAck;
}

// ---- Stack creation ----

export interface CreatedStack {
  name: string;
  dir: string;
  composeFile: string;
}

// createStack scaffolds a new managed stack (directory + compose.yaml). It does
// not deploy — the caller edits on the Compose tab, then deploys. Pass `compose`
// to seed the file with custom content (e.g. the docker-run converter's output)
// instead of the nginx starter template.
export async function createStack(
  name: string,
  compose?: string,
  host?: string,
): Promise<CreatedStack> {
  const body = compose ? { name, compose } : { name };
  const res = await mutate(stacksBase(host), "POST", body);
  return (await res.json()) as CreatedStack;
}

// deleteStack tears down the stack's containers (running or stopped), then
// removes its directory under STACKS_DIR. With volumes=true it also deletes the
// stack's named volumes, destroying application data. Irreversible either way.
export async function deleteStack(
  name: string,
  volumes = false,
  host?: string,
): Promise<void> {
  const query = volumes ? "?volumes=true" : "";
  await mutate(`${stacksBase(host)}/${encodeURIComponent(name)}${query}`, "DELETE");
}

// renameStack renames a managed stack's directory. The stack must be stopped
// first (a running project's name can't change without orphaning containers).
export async function renameStack(
  name: string,
  newName: string,
  host?: string,
): Promise<CreatedStack> {
  const res = await mutate(
    `${stacksBase(host)}/${encodeURIComponent(name)}/rename`,
    "POST",
    { newName },
  );
  return (await res.json()) as CreatedStack;
}

// ---- Compose file editing ----

export interface ComposeFile {
  path: string;
  content: string;
  sha256: string; // hash of content when loaded; echoed on save (optimistic lock)
}

export interface ValidateResult {
  valid: boolean;
  error?: string;
}

// A save was refused because the file changed on disk since it was loaded (§5.1).
// content/sha256 are the current on-disk version, so the UI can reload or overwrite.
export interface SaveConflict {
  message: string;
  content: string;
  sha256: string;
}

export type SaveResult<T> =
  | { ok: true; file: T }
  | { ok: false; conflict: SaveConflict };

// saveWithLock PUTs {content, baseSha256}; a 409 is mapped to a SaveConflict
// (not thrown) so the caller can reconcile. Other non-2xx still throw.
async function saveWithLock<T>(
  url: string,
  content: string,
  baseSha256: string,
): Promise<SaveResult<T>> {
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken() },
    body: JSON.stringify({ content, baseSha256 }),
  });
  if (res.status === 409) {
    const c = (await res.json()) as {
      error?: string;
      content?: string;
      sha256?: string;
    };
    return {
      ok: false,
      conflict: {
        message: c.error ?? "This file changed on disk since you opened it.",
        content: c.content ?? "",
        sha256: c.sha256 ?? "",
      },
    };
  }
  if (!res.ok) {
    if (res.status === 401) onUnauthorized();
    throw new Error(await errorMessage(res));
  }
  return { ok: true, file: (await res.json()) as T };
}

export const fetchCompose = (name: string, host?: string) =>
  getJSON<ComposeFile>(`${stacksBase(host)}/${encodeURIComponent(name)}/compose`);

// validateCompose asks the server to run `docker compose config` on the draft
// without saving it. Always resolves (valid true/false); rejects only on a
// transport/auth error.
export async function validateCompose(
  name: string,
  content: string,
  host?: string,
): Promise<ValidateResult> {
  const res = await mutate(
    `${stacksBase(host)}/${encodeURIComponent(name)}/compose/validate`,
    "POST",
    { content },
  );
  return (await res.json()) as ValidateResult;
}

// saveCompose validates server-side then writes the file (save ≠ deploy). A
// 422 (invalid compose) surfaces as a thrown Error carrying compose's message;
// a 409 (file changed on disk) returns a SaveConflict to reconcile.
export const saveCompose = (
  name: string,
  content: string,
  baseSha256: string,
  host?: string,
) =>
  saveWithLock<ComposeFile>(
    `${stacksBase(host)}/${encodeURIComponent(name)}/compose`,
    content,
    baseSha256,
  );

// ---- Updates ----

export interface UpdateUsage {
  stack: string;
  service: string;
  template?: string; // the image as written, when its version comes from .env
}

export type UpdateKind =
  | "unchecked"
  | "semver"
  | "digest"
  | "uptodate"
  | "error"
  | "unsupported";

export interface UpdateEntry {
  image: string;
  kind: UpdateKind;
  hasUpdate: boolean;
  current?: string;
  candidate?: string;
  diff?: "major" | "minor" | "patch";
  currentDigest?: string;
  latestDigest?: string;
  source?: string;
  error?: string;
  checkedAt?: string;
  ignored?: boolean;
  usedBy: UpdateUsage[];
}

export const fetchUpdates = () => getJSON<UpdateEntry[]>("/api/updates");

// Multi-host (docs/MULTIHOST.md): the local host plus any connected agents.
export interface Host {
  name: string;
  local: boolean;
  online: boolean;
  version?: string;
}
export const fetchHosts = () => getJSON<Host[]>("/api/hosts");

// A read-only container view from a (possibly remote) host.
export interface RemoteContainer {
  name: string;
  image: string;
  state: string;
  status: string;
  health?: string;
  stack?: string;
  service?: string;
}
export const fetchHostContainers = (host: string) =>
  getJSON<RemoteContainer[]>(`/api/hosts/${encodeURIComponent(host)}/containers`);

// setImageIgnore records/clears a user's choice to keep a pinned version and
// hide its update from "Update all". Keyed by the full image reference.
export async function setImageIgnore(
  image: string,
  ignored: boolean,
): Promise<void> {
  await mutate("/api/updates/ignore", "PUT", { image, ignored });
}

export interface UpdateRewrite {
  stack: string;
  service: string;
  tag: string;
  changed: boolean;
  preview?: boolean;
  diff?: string; // unified diff of the compose change (preview only)
  sha256: string; // base hash to lock the apply to (§5.1/§5.2)
}

const updateURL = (stack: string, service: string) =>
  `/api/stacks/${encodeURIComponent(stack)}/services/${encodeURIComponent(service)}/update`;

// previewUpdate computes the compose tag rewrite and returns its unified diff
// without writing anything (§5.2). changed:false means the file is already at tag.
export async function previewUpdate(
  stack: string,
  service: string,
  tag: string,
): Promise<UpdateRewrite> {
  const res = await mutate(updateURL(stack, service), "POST", { tag });
  return (await res.json()) as UpdateRewrite;
}

// checkUpdates triggers a registry check across all managed-stack images. The
// results arrive asynchronously (updates:changed over the WebSocket). Returns
// the number of images queued; a 409 means a check is already running.
export async function checkUpdates(): Promise<{ images: number }> {
  const res = await mutate("/api/updates/check", "POST");
  return (await res.json()) as { images: number };
}

// One reviewed batch entry: every change to make to one stack.
export interface StackUpdate {
  stack: string;
  images: string[];
  edits: { service: string; tag: string; sha256: string }[];
  pull: boolean; // a moved digest: pull even though the tag is unchanged
}

// applyUpdates hands a reviewed batch to the server, which queues and runs it.
// It is all-or-nothing: a 409 means a stack is busy and nothing was started.
export async function applyUpdates(stacks: StackUpdate[]): Promise<void> {
  await mutate("/api/updates/apply", "POST", { stacks });
}

export async function retryUpdate(stack: string): Promise<void> {
  await mutate("/api/updates/retry", "POST", { stack });
}

export async function undoUpdate(stack: string): Promise<void> {
  await mutate("/api/updates/undo", "POST", { stack });
}

// setAutoUndo lets a stack go back to its old version when an update breaks it.
export async function setAutoUndo(stack: string, enabled: boolean): Promise<void> {
  await mutate("/api/updates/auto-undo", "PUT", { stack, enabled });
}

// ---- Operations ----

export type OperationPhase =
  | "waiting"
  | "pulling"
  | "restarting"
  | "checking"
  | "ok"
  | "error"
  | "interrupted";

export interface Operation {
  id: string;
  host: string;
  stack: string;
  action: StackAction;
  service?: string;
  kind: "action" | "update";
  images?: string[];
  phase: OperationPhase;
  percent?: number;
  error?: string;
  note?: string;
  undo?: boolean; // this operation restores the previous version
  autoUndo?: string; // why HiveDock started this undo by itself
  retryable?: boolean;
  startedAt: string;
  endedAt?: string;
}

// UndoPoint is the version a stack ran before its latest update.
export interface UndoPoint {
  stack: string;
  at: string;
  services: { service: string; from: string; to: string }[];
}

export const fetchOperations = () =>
  getJSON<{ operations: Operation[]; checking: boolean; undo?: UndoPoint[]; autoUndo?: string[] }>("/api/operations");

export const fetchOperationLog = (host: string, stack: string) =>
  getJSON<{ id: string; lines: string[] }>(
    `/api/operations/log?host=${encodeURIComponent(host)}&stack=${encodeURIComponent(stack)}`,
  );

export async function dismissOperations(): Promise<void> {
  await mutate("/api/operations", "DELETE");
}

// ---- .env editing ----

export interface EnvFile {
  path: string;
  content: string;
  exists: boolean;
  sha256: string; // hash of content when loaded; echoed on save (optimistic lock)
}

export const fetchEnv = (name: string, host?: string) =>
  getJSON<EnvFile>(`${stacksBase(host)}/${encodeURIComponent(name)}/env`);

// saveEnv writes the stack's .env (creating it if needed). Save ≠ deploy. A 409
// (file changed on disk) returns a SaveConflict to reconcile.
export const saveEnv = (
  name: string,
  content: string,
  baseSha256: string,
  host?: string,
) =>
  saveWithLock<EnvFile>(
    `${stacksBase(host)}/${encodeURIComponent(name)}/env`,
    content,
    baseSha256,
  );

// ---- Settings ----

export type UpdateMode = "full" | "check-only" | "off";

export interface Settings {
  stacksDir: string;
  dataDir: string;
  checkInterval: string;
  publicHost: string;
  authMode: string;
  updateMode: UpdateMode;
  containerShell: boolean; // opening a shell in a container is allowed
  gitAutoCommit: boolean; // §5.4 local audit trail of stack changes
  gitWorktree: boolean; // whether STACKS_DIR is a git repo (else offer to init)
  gitRemote?: string; // origin URL when STACKS_DIR tracks a remote (enables Pull)
  gitBranch?: string;
  gitCommit?: string;
  apiTokenSet: boolean; // whether a read-only API token exists (§6.5)
  agentTokenSet: boolean; // whether agent enrollment is enabled (docs/MULTIHOST.md)
  managerUrl: string; // suggested --manager URL for the enrollment command
  version: string;
}

export const fetchSettings = () => getJSON<Settings>("/api/settings");

// saveSettings patches the editable settings; omit a field to leave it as-is.
// checkInterval: "off", a duration like "30m"/"6h", or "" to revert to env.
// updateMode: "full" | "check-only" | "off" (self-update verification/apply).
export async function saveSettings(patch: {
  checkInterval?: string;
  updateMode?: UpdateMode;
  containerShell?: boolean;
  gitAutoCommit?: boolean;
}): Promise<Settings> {
  const res = await mutate("/api/settings", "PUT", patch);
  return (await res.json()) as Settings;
}

// initGitRepo initializes STACKS_DIR as a git repo so version history can be
// enabled (§5.4). Returns the refreshed settings.
export async function initGitRepo(): Promise<Settings> {
  const res = await mutate("/api/settings/git-init", "POST");
  return (await res.json()) as Settings;
}

// gitPull fast-forwards STACKS_DIR from its git remote (pull-only). Returns the
// git output ("Already up to date." or a summary of what changed).
export async function gitPull(): Promise<string> {
  const res = await mutate("/api/settings/git-pull", "POST");
  return ((await res.json()) as { result: string }).result;
}

// generateApiToken mints a read-only API token (§6.5). The plaintext is returned
// once and never retrievable again; regenerating replaces any previous token.
export async function generateApiToken(): Promise<string> {
  const res = await mutate("/api/settings/api-token", "POST");
  return ((await res.json()) as { token: string }).token;
}

// revokeApiToken deletes the read-only API token.
export async function revokeApiToken(): Promise<void> {
  await mutate("/api/settings/api-token", "DELETE");
}

// ---- Per-registry credentials + TLS (§6.1/§6.2) ----

export interface RegistryConfig {
  host: string;
  username?: string;
  hasPassword: boolean; // password is never echoed, only whether one is set
  caBundlePath?: string;
  insecure?: boolean;
}

export const fetchRegistries = () =>
  getJSON<RegistryConfig[]>("/api/settings/registries");

// saveRegistry upserts one registry's credentials/TLS. Leave password blank to
// keep the stored one.
export async function saveRegistry(cfg: {
  host: string;
  username?: string;
  password?: string;
  caBundlePath?: string;
  insecure?: boolean;
}): Promise<RegistryConfig[]> {
  const res = await mutate("/api/settings/registries", "PUT", cfg);
  return (await res.json()) as RegistryConfig[];
}

export async function deleteRegistry(host: string): Promise<RegistryConfig[]> {
  const res = await mutate(
    `/api/settings/registries?host=${encodeURIComponent(host)}`,
    "DELETE",
  );
  return (await res.json()) as RegistryConfig[];
}

export const fetchHealth = () => getJSON<Health>("/api/health");

// ---- HiveDock self-update ----

export interface AppUpdate {
  current: string;
  candidate?: string;
  hasUpdate: boolean;
  checkable: boolean; // false for dev/edge builds or update mode "off"
  notesUrl?: string;
  mode: UpdateMode; // full | check-only | off
  verifyFailed?: boolean; // a newer tag exists but its signature failed to verify
  checkError?: string; // the check itself failed: we don't know if there is an update
  checkedAt?: string;
}

// fetchAppUpdate reports whether a newer HiveDock release is published
// (server-side cached; refresh asks the registry again).
export const fetchAppUpdate = (refresh = false) =>
  getJSON<AppUpdate>(`/api/app/update${refresh ? "?refresh=1" : ""}`);

// selfUpdate asks the server to replace its own container with the newest
// image (via a detached helper). 202 means the swap started; poll /api/health
// until the version changes.
export async function selfUpdate(): Promise<void> {
  await mutate("/api/app/update", "POST");
}
export const fetchStacks = (host?: string) =>
  getJSON<Stack[]>(stacksBase(host));
export const fetchStack = (name: string, host?: string) =>
  getJSON<Stack>(`${stacksBase(host)}/${encodeURIComponent(name)}`);

// mintAgentToken / revokeAgentTokenReq manage the DB agent-enrollment token used
// to add a remote host from the UI (docs/MULTIHOST.md). The plaintext is returned
// once and never retrievable again.
export async function mintAgentToken(): Promise<string> {
  const res = await mutate("/api/settings/agent-token", "POST");
  return ((await res.json()) as { token: string }).token;
}
export async function revokeAgentToken(): Promise<void> {
  await mutate("/api/settings/agent-token", "DELETE");
}
export const fetchHostStats = () => getJSON<HostStats>("/api/host/stats");

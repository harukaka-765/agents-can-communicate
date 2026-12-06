import { randomBytes } from "node:crypto";
import { mkdir, open, lstat, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultRunner, defineAdapter, projectContext, projectContextResult, resolveExecutable, runExecutable,
  versionOrder } from "@agents-can-communicate/adapter-sdk";
import certification from "../certification.json" with { type: "json" };

const CONTRACT = "pi-loopback-wake-v1";
const TRANSPORT = "pi-loopback";
const LEASE_MS = 120_000;
const PROFILE_DIR = "agents-can-communicate";
const ENDPOINT_NAME = "acc-wake";
const REF = /^pi_[a-f0-9]{32}$/;
const SESSION_ID = /^[A-Za-z0-9-]{16,80}$/;
const WAKE_URL = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/wake$/;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_BYTES = 8_192;

const homeOf = context => context?.home ?? os.homedir();
const profileOf = (home, env = {}) => typeof env.PI_CODING_AGENT_DIR === "string"
  && path.isAbsolute(env.PI_CODING_AGENT_DIR) ? env.PI_CODING_AGENT_DIR : path.join(home, ".pi", "agent");
const endpointsHome = (context, env) => path.join(profileOf(homeOf(context), env), ENDPOINT_NAME);
const pluginHome = (home, env = {}) => path.join(profileOf(home, env), "extensions", PROFILE_DIR);
const runtimeEndpoints = runtimeDir => path.join(runtimeDir, "pi-native-endpoints");
const stableVersion = value => typeof value === "string" && versionOrder(value) !== null;

function participantForSession(event) {
  return typeof event?.sessionId === "string" && event.sessionId !== ""
    ? `pi-${event.sessionId}` : null;
}

function privateStat(info, { directory = false } = {}) {
  if (directory ? !info.isDirectory() : !info.isFile()) return false;
  return typeof process.getuid !== "function"
    || info.uid === process.getuid() && (info.mode & 0o077) === 0;
}

async function readEndpointJson(file, { privateFile = true } = {}) {
  const readable = info => info.isFile() && (!privateFile || privateStat(info))
    && info.size <= MAX_BYTES;
  let handle;
  try {
    const info = await lstat(file);
    if (!readable(info)) return null;
    handle = await open(file, "r");
    const opened = await handle.stat();
    if (!readable(opened) || opened.dev !== info.dev || opened.ino !== info.ino) return null;
    return JSON.parse(await handle.readFile("utf8"));
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function validWakeRecord(value, { sessionId, clientPid } = {}) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && value.version === 1 && typeof value.sessionId === "string" && value.sessionId !== ""
    && (sessionId === undefined || value.sessionId === sessionId)
    && Number.isInteger(value.pid) && value.pid > 0
    && (clientPid === undefined || value.pid === clientPid)
    && typeof value.cwd === "string" && path.isAbsolute(value.cwd)
    && typeof value.url === "string" && typeof value.token === "string"
    && value.token.length >= 32;
}

async function probeWake(record, { timeoutMs = 1_000 } = {}) {
  if (!validWakeRecord(record)) return false;
  const match = WAKE_URL.exec(record.url);
  if (match === null || Number(match[1]) > 65535) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${match[1]}/health`, { redirect: "error",
      headers: { authorization: `Bearer ${record.token}` },
      signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return false;
    const health = await response.json();
    return health?.version === 1 && health.sessionId === record.sessionId && health.pid === record.pid;
  } catch {
    return false;
  }
}

const closed = (clientVersion, reasonCode) => ({ supported: false,
  clientVersion: clientVersion ?? null, protocolContract: CONTRACT, modes: [],
  opaqueEndpointRef: null, leaseUntil: null, reasonCode });
const handshake = (record, now) => ({ supported: true, clientVersion: record.clientVersion,
  protocolContract: CONTRACT, modes: ["livePush"], opaqueEndpointRef: record.endpointId,
  leaseUntil: new Date(now() + LEASE_MS).toISOString(), reasonCode: null });

async function writeBoundEndpoint(runtimeDir, record) {
  if (typeof runtimeDir !== "string" || !path.isAbsolute(runtimeDir)) throw new Error("invalid runtime directory");
  const dir = runtimeEndpoints(runtimeDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!privateStat(info, { directory: true }) || info.isSymbolicLink()) {
    throw new Error("invalid endpoint directory");
  }
  const file = path.join(dir, `${record.endpointId}.json`);
  const handle = await open(file, "wx", 0o600);
  try { await handle.writeFile(`${JSON.stringify(record)}\n`, "utf8"); }
  finally { await handle.close(); }
}

async function readBoundEndpoint(runtimeDir, endpointId) {
  if (typeof runtimeDir !== "string" || !path.isAbsolute(runtimeDir) || !REF.test(endpointId ?? "")) return null;
  const record = await readEndpointJson(path.join(runtimeEndpoints(runtimeDir), `${endpointId}.json`));
  return record?.endpointId === endpointId && record.protocolContract === CONTRACT
    && validWakeRecord(record) && stableVersion(record.clientVersion) ? record : null;
}

async function readServingVersion(realExecutable, timeoutMs) {
  try {
    const result = await runExecutable(realExecutable, ["--version"], { timeout: timeoutMs });
    return /(?:^|\s)(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?:\s|$)/m
      .exec(`${result.stdout}\n${result.stderr}`)?.[1] ?? null;
  } catch { return null; }
}

export async function probeNativeDelivery({ realExecutable, timeoutMs = 1_000 } = {}) {
  if (typeof realExecutable !== "string" || realExecutable === "") {
    return { supported: false, clientVersion: null, protocolContract: CONTRACT,
      executableFingerprint: null, modes: [], reasonCode: "feature_probe_failed" };
  }
  const clientVersion = await readServingVersion(realExecutable, timeoutMs);
  if (!stableVersion(clientVersion)) return { supported: false, clientVersion,
    protocolContract: CONTRACT, executableFingerprint: null, modes: [], reasonCode: "feature_probe_failed" };
  return { supported: true, clientVersion, protocolContract: CONTRACT,
    executableFingerprint: null, modes: ["livePush"], reasonCode: null };
}

export function planNativeActivation({ detection }) {
  if (typeof detection?.realExecutable !== "string" || detection.realExecutable === "") {
    return { eligible: false, reasonCode: "feature_probe_failed", mechanisms: [] };
  }
  return { eligible: true, reasonCode: null, mechanisms: [{ kind: "native-service",
    serviceId: "pi-acc-wake-extension", preExisting: true, applyCommand: null, teardownCommand: null }] };
}

export async function discoverNativeSessions({ env = process.env, timeoutMs = 1_000,
  context = null } = {}) {
  const dir = endpointsHome(context ?? { home: os.homedir() }, env);
  const info = await lstat(dir).catch(() => null);
  if (info === null || !privateStat(info, { directory: true }) || info.isSymbolicLink()) return [];
  let names;
  try { names = await (await import("node:fs/promises")).readdir(dir); }
  catch { return []; }
  const candidates = [];
  for (const name of names.filter(item => /^[A-Za-z0-9-]{16,80}\.json$/.test(item)).slice(0, 128)) {
    const record = await readEndpointJson(path.join(dir, name));
    if (!validWakeRecord(record, { sessionId: name.slice(0, -5) })
      || !await probeWake(record, { timeoutMs })) continue;
    try { process.kill(record.pid, 0); }
    catch (error) { if (error?.code !== "EPERM") continue; }
    candidates.push({ sessionId: record.sessionId, cwd: record.cwd, clientPid: record.pid });
  }
  return candidates;
}

export async function bindNativeSession({ event, clientPid, clientVersion, runtimeDir,
  env = process.env, now = Date.now, context = null } = {}) {
  if (!Number.isInteger(clientPid) || clientPid <= 0) return closed(clientVersion, "client_process_unknown");
  if (!stableVersion(clientVersion)) return closed(clientVersion, "version_unavailable");
  if (typeof event?.sessionId !== "string" || !SESSION_ID.test(event.sessionId)) {
    return closed(clientVersion, "handshake_failed");
  }
  const dir = endpointsHome(context, env);
  const info = await lstat(dir).catch(() => null);
  if (info === null || !privateStat(info, { directory: true })) return closed(clientVersion, "handshake_failed");
  const source = await readEndpointJson(path.join(dir, `${event.sessionId}.json`));
  if (!validWakeRecord(source, { sessionId: event.sessionId, clientPid })
    || source.cwd !== event.cwd || !await probeWake(source)) return closed(clientVersion, "handshake_failed");
  const endpoint = { ...source, clientVersion, endpointId: `pi_${randomBytes(16).toString("hex")}`,
    protocolContract: CONTRACT, leaseUntil: new Date(now() + LEASE_MS).toISOString() };
  try { await writeBoundEndpoint(runtimeDir, endpoint); }
  catch { return closed(clientVersion, "handshake_failed"); }
  return handshake(endpoint, now);
}

export async function refreshNativeSession({ binding, runtimeDir, now = Date.now } = {}) {
  const endpoint = await readBoundEndpoint(runtimeDir, binding?.opaqueEndpointRef);
  if (endpoint === null || !await probeWake(endpoint)) return closed(binding?.clientVersion, "handshake_failed");
  return handshake(endpoint, now);
}

export async function retireNativeSession({ binding, runtimeDir } = {}) {
  const endpointId = binding?.opaqueEndpointRef;
  if (!REF.test(endpointId ?? "") || typeof runtimeDir !== "string" || !path.isAbsolute(runtimeDir)) return;
  await rm(path.join(runtimeEndpoints(runtimeDir), `${endpointId}.json`), { force: true }).catch(() => {});
}

export async function offerMessage({ binding, message, runtimeDir, timeoutMs = 1_500 } = {}) {
  const refused = safeErrorCode => ({ accepted: false, transport: TRANSPORT,
    clientVersion: binding?.clientVersion ?? null, safeErrorCode });
  if (!MESSAGE_ID.test(message?.messageId ?? "")) return refused("transport_rejected");
  const endpoint = await readBoundEndpoint(runtimeDir, binding?.opaqueEndpointRef);
  if (endpoint === null || !await probeWake(endpoint, { timeoutMs })) return refused("recipient_unavailable");
  try {
    const response = await fetch(endpoint.url, { method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
      body: JSON.stringify({ messageId: message.messageId }), signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 202) return refused(response.status === 401 ? "delivery_disabled" : "transport_rejected");
    return { accepted: true, transport: TRANSPORT, clientVersion: endpoint.clientVersion };
  } catch (error) {
    return refused(error?.name === "TimeoutError" ? "transport_error" : "recipient_unavailable");
  }
}

async function isInstalled(home, env = {}) {
  const target = pluginHome(home, env);
  if (!(await lstat(target).catch(() => null))?.isDirectory()) return false;
  const manifest = await readEndpointJson(path.join(target, "package.json"), { privateFile: false });
  return manifest?.name === "agents-can-communicate-pi";
}

const extensionBundle = fileURLToPath(new URL("../extension/", import.meta.url));
const extensionTarget = (home, env = {}) => pluginHome(home, env);

async function detectPi({ home, env = process.env }) {
  const pathEnv = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  const realExecutable = await resolveExecutable("pi", { pathEnv, pathExt: env.PATHEXT,
    platform: process.platform });
  if (realExecutable === null) return { ok: false, realExecutable: null,
    diagnostics: ["pi is not on PATH"] };
  let result;
  try { result = await runExecutable(realExecutable, ["--version"], { timeout: 3_000 }, { env }); }
  catch { return { ok: false, realExecutable, diagnostics: ["pi version probe failed"] }; }
  const text = `${result.stdout}\n${result.stderr}`;
  const version = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/.exec(text)?.[1] ?? null;
  return { ok: true, realExecutable, version,
    diagnostics: ["Pi executable found", `Pi wake extension: ${await isInstalled(home, env) ? "installed" : "not installed"}`] };
}

function planInstall({ home, env = process.env }) { return [{ path: extensionTarget(home, env), kind: "tree" }]; }
async function install({ home, env = process.env, runner = defaultRunner(), dataHome }) {
  const target = extensionTarget(home, env);
  await mkdir(path.dirname(target), { recursive: true });
  const existing = await lstat(target).catch(() => null);
  if (existing && !await isInstalled(home, env)) {
    return { ok: false, changes: [], diagnostics: [`refusing to overwrite existing Pi extension directory: ${target}`] };
  }
  const { cp } = await import("node:fs/promises");
  await rm(target, { recursive: true, force: true });
  await cp(extensionBundle, target, { recursive: true });
  const launcher = { command: process.execPath, entry: path.join(path.dirname(runner), "acc-mcp.mjs"), dataHome };
  await writeFile(path.join(target, "launcher.json"), `${JSON.stringify(launcher)}\n`);
  return { ok: true, changes: [target], diagnostics: ["Pi wake extension installed; reload open Pi sessions"] };
}
async function uninstall({ home, env = process.env, keep = [] }) {
  const target = extensionTarget(home, env);
  if (keep.some(item => item === target || target.startsWith(`${item}${path.sep}`))) {
    return { ok: true, changes: [], diagnostics: [`kept modified Pi extension tree: ${target}`] };
  }
  await rm(target, { recursive: true, force: true });
  return { ok: true, changes: [target], diagnostics: [] };
}

export function createPiAdapter() {
  return defineAdapter({
    id: "pi",
    displayName: "Pi",
    client: { command: "pi", certificationName: "pi", versionArgs: ["--version"] },
    certification,
    capabilities: { delivery: { livePush: true } },
    nativeDelivery: { minimum: "1.8.0", anchors: [{ version: "1.8.0", protocolContract: CONTRACT }],
      knownBad: [], activationKinds: ["native-service"], policySource: "installation-record", offerKind: "wake" },
    deliveryFallback: { diagnostic: "Pi live delivery uses its local ACC wake extension; durable ACC inbox remains available" },
    participantForSession,
    startSession: async () => ({ ok: true, changes: [], diagnostics: [] }),
    endSession: async () => ({ ok: true, changes: [], diagnostics: [] }),
    guardWrite: async () => ({ ok: true, changes: [], diagnostics: [] }),
    guardShell: async () => ({ ok: true, changes: [], diagnostics: [] }),
    planInstall,
    detect: detectPi,
    install,
    uninstall,
    doctor: async context => {
      const result = await detectPi(context);
      return { ok: result.ok, changes: [], diagnostics: result.diagnostics };
    },
    probeNativeDelivery,
    planNativeActivation,
    bindNativeSession,
    refreshNativeSession,
    retireNativeSession,
    offerMessage,
    discoverNativeSessions,
    inboundLoopback: context => ["actionable", "all"].includes(context?.livePolicies?.pi),
    normalizeHook: () => null,
    denyOutcome: () => ({ stdout: "", stderr: "", exitCode: 0 }),
    injectOutcome: () => ({ stdout: "", stderr: "", exitCode: 0 }),
    renderContext: (sync, options) => projectContext(sync, options),
    renderContextResult: (sync, options) => projectContextResult(sync, options),
  });
}

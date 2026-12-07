import { execFile } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { Agent, request } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { openRegularNoFollow, readWindowsAcls } from "@agents-can-communicate/adapter-sdk";

const run = promisify(execFile);
const SECURE_NEW_DIR = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$p = $env:ACC_PI_NEW_DIR
$item = Get-Item -LiteralPath $p -Force
if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'not a regular directory' }
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = Get-Acl -LiteralPath $p
$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
$trusted = @($user.Value, 'S-1-5-18', 'S-1-5-32-544')
if ($owner -notin $trusted -or
    (Get-ChildItem -LiteralPath $p -Force | Select-Object -First 1)) { throw 'not a new owned directory' }
# Hosted Windows can create directories owned by its Administrators group.
# Preserve the owner, remove the old access rules and stop ACL inheritance.
$acl.SetAccessRuleProtection($true, $false)
foreach ($rule in $acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) {
  $acl.RemoveAccessRuleSpecific($rule)
}
foreach ($sid in @($user, [System.Security.Principal.SecurityIdentifier]'S-1-5-18', [System.Security.Principal.SecurityIdentifier]'S-1-5-32-544')) {
  $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $p -AclObject $acl`;

async function createWakeDirectory(dir) {
  try { await mkdir(dir, { mode: 0o700 }); }
  catch (error) { if (error.code === "EEXIST") return; throw error; }
  if (process.platform !== "win32") return;
  // Only modify the ACL of the empty directory created by this invocation.
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
  const shell = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "psmodulepath"));
  await run(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(SECURE_NEW_DIR, "utf16le").toString("base64")],
  { env: { ...env, ACC_PI_NEW_DIR: dir }, timeout: 8_000, windowsHide: true });
}

export const SESSION_ID = /^[A-Za-z0-9-]{16,80}$/;
const FILE = /^([1-9]\d{0,9})-([a-f0-9]{32})_([A-Za-z0-9-]{16,80})\.json$/;
const WAKE_URL = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/wake$/;
const TOKEN = /^[a-f0-9]{64}$/;
const MAX_BYTES = 8_192;
const direct = new Agent({ keepAlive: false });

export function endpointName(name) {
  const match = FILE.exec(name);
  return match && { pid: Number(match[1]), sessionId: match[3] };
}

export const wakeIdentity = token => createHash("sha256").update(token).digest("hex");

// Refuse any grant to another account, conservatively ignoring deny rules.
// SYSTEM and built-in administrators already have privileged filesystem access.
function ownerOnly(acl, user) {
  return typeof user === "string" && acl?.nullDacl === false
    && [user, "S-1-5-18", "S-1-5-32-544"].includes(acl.owner)
    && acl.rules.every(rule => rule.inheritOnly === true || rule.type === "Deny"
      || rule.type === "Allow" && [user, "S-1-5-18", "S-1-5-32-544"].includes(rule.sid));
}

async function privateEntries(dir, files, timeoutMs) {
  if (process.platform !== "win32") {
    const uid = process.getuid();
    const closed = info => info?.uid === uid && (info.mode & 0o077) === 0;
    if (!closed(await lstat(dir).catch(() => null))) return [];
    return (await Promise.all(files.map(async file => closed(await lstat(file).catch(() => null))
      ? file : null))).filter(Boolean);
  }
  const { user, acls } = await readWindowsAcls([dir, ...files], { timeoutMs });
  return ownerOnly(acls.get(dir), user) ? files.filter(file => ownerOnly(acls.get(file), user)) : [];
}

const sameFile = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;
const infoFor = file => lstat(file, { bigint: true }).catch(() => null);

export async function writePrivateEndpoint(file, record) {
  const dir = path.dirname(file);
  await createWakeDirectory(dir);
  const directory = await infoFor(dir);
  if (!directory?.isDirectory()) throw new Error("invalid wake directory");
  const handle = await open(file, "wx", 0o600);
  const created = await handle.stat({ bigint: true });
  const dispose = async () => {
    if (sameFile(directory, await infoFor(dir)) && sameFile(created, await infoFor(file))) {
      await rm(file, { force: true }).catch(() => {});
    }
  };
  try {
    // Verify the empty file's inherited DACL before putting a secret in it.
    if ((await privateEntries(dir, [file], 5_000)).length === 0
      || !sameFile(directory, await infoFor(dir)) || !sameFile(created, await infoFor(file))) {
      throw new Error("wake file is not private");
    }
    await handle.writeFile(`${JSON.stringify(record)}\n`);
    return dispose;
  } catch (error) {
    await handle.close();
    await dispose();
    throw error;
  } finally { await handle.close(); }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
}

export async function findEndpointFiles(dir, { sessionId, pid, limit = 128 } = {}) {
  const names = await readdir(dir).catch(() => []);
  const pids = new Map();
  const candidates = names.filter(name => {
    const key = endpointName(name);
    if (!key || sessionId !== undefined && key.sessionId !== sessionId
      || pid !== undefined && key.pid !== pid) return false;
    if (!pids.has(key.pid)) pids.set(key.pid, alive(key.pid));
    return pids.get(key.pid);
  });
  // PID reuse is possible; a bounded scan must not repeatedly take the same
  // directory prefix when many entries name live or recycled PIDs.
  const start = candidates.length > limit ? randomInt(candidates.length) : 0;
  return Array.from({ length: Math.min(limit, candidates.length) }, (_, index) =>
    path.join(dir, candidates[(start + index) % candidates.length]));
}

export async function readSmallJson(file, expected) {
  let handle;
  try {
    handle = await openRegularNoFollow(file);
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > MAX_BYTES || expected && !sameFile(expected, info)) return null;
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return offset > MAX_BYTES ? null : JSON.parse(buffer.toString("utf8", 0, offset));
  } catch { return null; }
  finally { await handle?.close().catch(() => {}); }
}

export async function readPrivateEndpoints(dir, files, { timeoutMs = 1_500 } = {}) {
  if (files.length === 0) return [];
  const directory = await infoFor(dir);
  if (!directory?.isDirectory()) return [];
  const names = new Map(await Promise.all(files.map(async file => [file, await infoFor(file)])));
  const verified = await privateEntries(dir, files.filter(file => names.get(file)?.isFile()), timeoutMs);
  if (!sameFile(directory, await infoFor(dir))) return [];
  return (await Promise.all(verified.map(async file => {
    const key = path.dirname(file) === dir && endpointName(path.basename(file));
    const record = key && await readSmallJson(file, names.get(file));
    return record?.version === 1 && record.sessionId === key.sessionId && record.pid === key.pid
      && typeof record.cwd === "string" && path.isAbsolute(record.cwd)
      && TOKEN.test(record.token ?? "") && WAKE_URL.test(record.url ?? "") ? { file, record } : null;
  }))).filter(Boolean);
}

// A dedicated node:http agent without proxyEnv is independent of fetch's
// environment proxy configuration. Enforce a single deadline and response cap.
export function loopback(record, route, { token = record.token, body, timeoutMs = 750 } = {}) {
  const port = Number(WAKE_URL.exec(record.url)?.[1]);
  if (!Number.isInteger(port) || port > 65535) return Promise.resolve(null);
  return new Promise(resolve => {
    const req = request({ hostname: "127.0.0.1", port, path: route, agent: direct,
      method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }) } }, res => {
      let text = "", size = 0;
      res.on("error", () => resolve(null));
      res.on("data", chunk => {
        size += chunk.length;
        if (size > MAX_BYTES) { req.destroy(); resolve(null); return; }
        text += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", () => resolve(null));
    req.end(body);
  });
}

export async function probeWake(record, timeoutMs) {
  const response = await loopback(record, "/health", { timeoutMs });
  if (response?.status !== 200) return false;
  try {
    const health = JSON.parse(response.text);
    return health?.version === 1 && health.sessionId === record.sessionId && health.pid === record.pid;
  } catch { return false; }
}

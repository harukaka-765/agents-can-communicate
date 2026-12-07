import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { PROTOCOL_VERSION } from "@agents-can-communicate/mcp-server";
import { createPiAdapter, discoverNativeSessions } from "../src/adapter.mjs";
import { removeFixture } from "../../../tests/helpers/fixture-cleanup.mjs";

test("the Pi extension publishes a discoverable endpoint and removes it on shutdown", async t => {
  // ESM reports the canonical module path (macOS maps /var to /private/var).
  const profile = await realpath(await mkdtemp(path.join(tmpdir(), "acc-pi-extension-")));
  const oldProfile = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = profile;
  const handlers = new Map();
  const prompts = [];
  t.after(async () => {
    if (oldProfile === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldProfile;
    try { await handlers.get("session_shutdown")?.(); }
    finally { await removeFixture(profile); }
  });
  const dataHome = path.join(profile, "acc-data");
  const project = path.join(profile, "workspace");
  await mkdir(project);
  const install = await createPiAdapter().install({ home: profile, dataHome });
  assert.equal(install.ok, true);
  const { default: activate } = await import(pathToFileURL(path.join(install.changes[0], "index.ts")));
  const sessionId = "pi-extension-test-session";
  const clientPid = process.pid;
  let mcp;
  activate({ on: (event, handler) => handlers.set(event, handler),
    registerMcpServer: (name, config) => { mcp = { name, ...config }; },
    sendUserMessage: (prompt, options) => prompts.push({ prompt, options }) });
  const start = () => handlers.get("session_start")({}, { sessionManager: {
    getSessionId: () => sessionId, getCwd: () => project,
  } });
  await start();

  const { skillPaths } = await handlers.get("resources_discover")();
  assert.deepEqual(skillPaths, [path.join(install.changes[0], "skills", "acc")]);
  assert.match(await readFile(path.join(skillPaths[0], "SKILL.md"), "utf8"), /^name: acc$/m);
  assert.equal(mcp.name, "acc");
  assert.equal(mcp.command, process.execPath);
  assert.equal(path.basename(mcp.args[0]), "acc-mcp.mjs");
  assert.equal((await stat(mcp.args[0])).isFile(), true);
  assert.equal(mcp.cwd, project);
  assert.equal(mcp.env.ACC_MCP_PARTICIPANT, `pi-${sessionId}`);
  assert.equal(mcp.env.ACC_DATA_HOME, dataHome);
  const launch = JSON.parse(mcp.env.ACC_PI_LAUNCH);
  const file = path.join(profile, "acc-wake", launch.file);
  const endpoint = JSON.parse(await readFile(file, "utf8"));
  assert.notEqual(launch.credential, endpoint.token);
  const authorized = await createPiAdapter().authorizeMcpSession({ launch, cwd: project,
    clientPid, env: mcp.env });
  assert.equal(authorized?.event.sessionId, sessionId);
  assert.deepEqual(await discoverNativeSessions(), [{ sessionId, cwd: project, clientPid, instance: launch.file }]);

  const child = promisify(execFile)(mcp.command, mcp.args, { cwd: mcp.cwd, timeout: 12_000,
    env: { ...process.env, ...mcp.env, ACC_MCP_WORKSPACE: project, ACC_NO_UPDATE_CHECK: "1" } });
  child.child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "acc_status", arguments: {}, _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  } })}\n`);
  const status = JSON.parse((await child).stdout).result;
  assert.equal(status.isError, undefined, JSON.stringify(status.content));
  const piSession = status.structuredContent.participants.find(p => p.participantId === mcp.env.ACC_MCP_PARTICIPANT);
  assert.equal(piSession?.harness, "pi", "the launched MCP must own the native Pi generation");
  const wake = async token => fetch(endpoint.url, { method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ messageId: "message_extension_test" }),
  });
  assert.equal((await wake("wrong-token")).status, 401);
  assert.equal(prompts.length, 0);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await wake(endpoint.token);
    assert.equal(response.status, 202);
    await response.json();
  }
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].prompt, /message_extension_test/);
  assert.equal(prompts[0].options.deliverAs, "followUp");

  await handlers.get("session_shutdown")();
  await assert.rejects(readFile(file), { code: "ENOENT" });
  // Leave the previous launch's bytes behind, as an interrupted process would.
  await writeFile(file, JSON.stringify(endpoint), { mode: 0o600 });
  await start();
  const resumed = JSON.parse(mcp.env.ACC_PI_LAUNCH);
  assert.notEqual(resumed.file, launch.file);
  const resumedFile = path.join(profile, "acc-wake", resumed.file);
  assert.equal(JSON.parse(await readFile(resumedFile)).sessionId, sessionId);
  await handlers.get("session_shutdown")();
  await assert.rejects(readFile(resumedFile), { code: "ENOENT" });
});

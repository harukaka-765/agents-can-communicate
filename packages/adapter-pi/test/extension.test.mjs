import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createPiAdapter, discoverNativeSessions } from "../src/adapter.mjs";
import { removeFixture } from "../../../tests/helpers/fixture-cleanup.mjs";

test("the Pi extension publishes a discoverable endpoint and removes it on shutdown", async t => {
  const profile = await mkdtemp(path.join(tmpdir(), "acc-pi-extension-"));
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
  const install = await createPiAdapter().install({ home: profile, dataHome });
  assert.equal(install.ok, true);
  const { default: activate } = await import(pathToFileURL(path.join(install.changes[0], "index.ts")));
  const sessionId = "pi-extension-test-session";
  const clientPid = process.pid;
  let mcp;
  activate({ on: (event, handler) => handlers.set(event, handler),
    registerMcpServer: (name, config) => { mcp = { name, ...config }; },
    sendUserMessage: (prompt, options) => prompts.push({ prompt, options }) });
  await handlers.get("session_start")({}, { sessionManager: {
    getSessionId: () => sessionId, getCwd: () => profile,
  } });

  const { skillPaths } = await handlers.get("resources_discover")();
  assert.deepEqual(skillPaths, [path.join(install.changes[0], "skills", "acc")]);
  assert.match(await readFile(path.join(skillPaths[0], "SKILL.md"), "utf8"), /^name: acc$/m);
  assert.equal(mcp.name, "acc");
  assert.equal(mcp.command, process.execPath);
  assert.equal(path.basename(mcp.args[0]), "acc-mcp.mjs");
  assert.equal((await stat(mcp.args[0])).isFile(), true);
  assert.equal(mcp.cwd, profile);
  assert.deepEqual(mcp.env, { ACC_MCP_PARTICIPANT: `pi-${sessionId}`, ACC_DATA_HOME: dataHome });
  const file = path.join(profile, "acc-wake", `${sessionId}.json`);
  const endpoint = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(await discoverNativeSessions(), [{ sessionId, cwd: profile, clientPid }]);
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
});

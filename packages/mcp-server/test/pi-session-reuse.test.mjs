import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { PROTOCOL_VERSION, serve } from "../src/server.mjs";
import { removeFixture } from "../../../tests/helpers/fixture-cleanup.mjs";

async function callStatus(context) {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on("data", chunk => chunks.push(chunk));
  const running = serve({ input, output, log() {}, context });
  input.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "acc_status", arguments: {}, _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  } })}\n`);
  await running;
  return JSON.parse(Buffer.concat(chunks).toString("utf8").trim());
}

async function runtime(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "acc-pi-mcp-reuse-"));
  t.after(() => removeFixture(dir));
  return dir;
}

const owner = { participantId: "pi-session-123456789", workspaceId: "workspace_pi",
  sessionId: "session_pi_native", generation: "generation_pi_native" };

function piContext(t, runtimeDir, resolveNativeOwner) {
  const heartbeat = t.mock.fn(async input => ({ ...owner, ...input, state: "open" }));
  const open = t.mock.fn(async () => { throw new Error("must not create a generic session"); });
  const locate = t.mock.fn(async () => { throw new Error("must not look up a name-keyed session"); });
  return { heartbeat, open, locate,
    context: { participantId: owner.participantId, workspaceId: owner.workspaceId,
      runtimeDir, descriptor: {}, resolveNativeOwner,
      service: { heartbeatSession: heartbeat, openSession: open, locateSession: locate,
        collectStatus: async () => ({ participants: [owner.participantId] }) } } };
}

test("adapter-owned MCP calls heartbeat only the generation returned by the ownership verifier", async t => {
  const verified = t.mock.fn(async () => owner);
  const f = piContext(t, await runtime(t), verified);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await callStatus(f.context);
    assert.deepEqual(response.result.structuredContent.participants, [owner.participantId]);
  }
  assert.equal(verified.mock.callCount(), 2, "the next connection must verify ownership again");
  assert.equal(f.open.mock.callCount(), 0);
  assert.equal(f.locate.mock.callCount(), 0);
  assert.deepEqual(f.heartbeat.mock.calls[0].arguments[0], {
    sessionId: owner.sessionId, generation: owner.generation, workspaceId: owner.workspaceId,
  });
});

test("adapter-owned MCP calls fail closed without an exact workspace and participant match", async t => {
  const runtimeDir = await runtime(t);
  for (const result of [null, { ...owner, workspaceId: "workspace_other" },
    { ...owner, participantId: "other" }]) {
    const f = piContext(t, runtimeDir, async () => result);
    const response = await callStatus(f.context);
    assert.equal(response.result.isError, true);
    assert.match(response.result.content[0].text, /ownership could not be verified/);
    assert.equal(f.heartbeat.mock.callCount(), 0);
    assert.equal(f.open.mock.callCount(), 0);
    assert.equal(f.locate.mock.callCount(), 0);
  }
});

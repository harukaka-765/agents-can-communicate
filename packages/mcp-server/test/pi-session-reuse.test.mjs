import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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

const nativeRecord = (participantId, sessionId, harness = "pi") => ({ sessionId, generation: "generation_pi_native",
  participantId, harness, state: "open" });

test("Pi MCP attaches to the one live native Pi generation without opening another session", async t => {
  const runtimeDir = await runtime(t);
  const record = nativeRecord("pi-pi-session", "session_pi_native", "mcp");
  let opens = 0;
  let heartbeats = 0;
  const context = { participantId: record.participantId, workspaceId: "workspace_pi",
    runtimeDir, descriptor: {}, registerNativeSessions: async () => [],
    service: {
      listLiveSessions: async () => [{ sessionId: record.sessionId, generation: record.generation }],
      listDeliveryBindings: async () => [{ sessionId: record.sessionId, generation: record.generation,
        adapterId: "pi" }],
      locateSession: async () => ({ record }),
      heartbeatSession: async () => { heartbeats += 1; return record; },
      openSession: async () => { opens += 1; throw new Error("duplicate open"); },
      collectStatus: async () => ({ participants: [record.participantId] }),
    } };

  const response = await callStatus(context);
  assert.equal(response.result.structuredContent.participants[0], record.participantId);
  assert.equal(opens, 0);
  assert.equal(heartbeats, 1);

  await callStatus(context);
  assert.equal(opens, 0, "the persisted MCP binding must reuse the same generation on restart");
  assert.equal(heartbeats, 2);
});

test("Pi MCP refuses ambiguous native identity and never adopts an unrelated MCP generation", async t => {
  const runtimeDir = await runtime(t);
  const first = nativeRecord("pi-pi-session", "session_pi_first");
  const second = { ...first, sessionId: "session_pi_second", generation: "generation_pi_second" };
  let opens = 0;
  let heartbeats = 0;
  const context = { participantId: first.participantId, workspaceId: "workspace_pi",
    runtimeDir, descriptor: {}, registerNativeSessions: async () => [],
    service: {
      listLiveSessions: async () => [first, second].map(record => ({
        sessionId: record.sessionId, generation: record.generation })),
      listDeliveryBindings: async () => [first, second].map(record => ({
        sessionId: record.sessionId, generation: record.generation, adapterId: "pi" })),
      locateSession: async sessionId => ({ record: sessionId === first.sessionId ? first : second }),
      heartbeatSession: async () => { heartbeats += 1; return first; },
      openSession: async () => { opens += 1; throw new Error("duplicate participant"); },
      collectStatus: async () => ({}),
    } };

  const response = await callStatus(context);
  assert.equal(response.result.isError, true);
  assert.equal(opens, 1, "multiple native generations must not be selected implicitly");
  assert.equal(heartbeats, 0);
});

test("a pre-existing MCP generation is not mistaken for a native Pi session", async t => {
  const runtimeDir = await runtime(t);
  const record = { ...nativeRecord("pi-pi-session", "session_mcp_old"), harness: "mcp" };
  let opens = 0;
  const context = { participantId: record.participantId, workspaceId: "workspace_pi",
    runtimeDir, descriptor: {}, registerNativeSessions: async () => [],
    service: {
      listLiveSessions: async () => [{ sessionId: record.sessionId, generation: record.generation }],
      listDeliveryBindings: async () => [],
      locateSession: async () => ({ record }),
      heartbeatSession: async () => { throw new Error("must not rebind MCP generation"); },
      openSession: async () => { opens += 1; throw new Error("duplicate participant"); },
      collectStatus: async () => ({}),
    } };

  const response = await callStatus(context);
  assert.equal(response.result.isError, true);
  assert.equal(opens, 1);
});

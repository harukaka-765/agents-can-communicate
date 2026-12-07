import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs, { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { storeSessionBinding } from "@agents-can-communicate/adapter-sdk";
import { publishSessionOwner } from "../src/endpoint-store.mjs";
import { removeFixture } from "../../../tests/helpers/fixture-cleanup.mjs";

async function fixture(t) {
  const dataHome = await mkdtemp(path.join(tmpdir(), "acc-pi-identity-"));
  t.after(() => removeFixture(dataHome));
  const sessionId = "saved-pi-session-123";
  const digest = createHash("sha256").update(sessionId).digest("hex");
  const identity = path.join(dataHome, "acc", "pi-session-identities", `${digest}.json`);
  const publish = (name, reason = "startup") => publishSessionOwner({ dataHome, sessionId,
    pid: process.pid, file: `${process.pid}-${randomBytes(16).toString("hex")}_${sessionId}.json`,
    cwd: dataHome, wakeDir: path.join(dataHome, "wake"), sessionFile: path.join(dataHome, name),
    reason, credential: "c".repeat(64) });
  return { dataHome, identity, publish, sessionId };
}

test("interrupted publication leaves the official identity available for retry", async t => {
  const { dataHome, identity, publish } = await fixture(t);
  const link = t.mock.method(fs, "link", async (temporary, destination) => {
    assert.equal(destination, identity);
    assert.equal(path.dirname(temporary), path.dirname(identity));
    assert.equal(JSON.parse(await readFile(temporary, "utf8")).sessionFile, path.join(dataHome, "saved.jsonl"));
    await assert.rejects(stat(destination), { code: "ENOENT" });
    throw new Error("interrupted before publication");
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(publish("saved.jsonl"), /interrupted before publication/);
    assert.equal(link.mock.callCount(), 1);
  } finally {
    link.mock.restore();
    syncBuiltinESMExports();
  }
  await assert.rejects(stat(identity), { code: "ENOENT" });
  await (await publish("saved.jsonl"))();
  assert.equal(JSON.parse(await readFile(identity, "utf8")).sessionFile, path.join(dataHome, "saved.jsonl"));
});

test("two session files cannot both claim one Pi ID", async t => {
  const { dataHome, identity, publish } = await fixture(t);
  const contenders = ["first.jsonl", "second.jsonl"];
  const results = await Promise.allSettled(contenders.map(name => publish(name, "resume")));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const winner = results.findIndex(result => result.status === "fulfilled");
  await results[winner].value();
  const bytes = await readFile(identity, "utf8");
  assert.equal(JSON.parse(bytes).sessionFile, path.join(dataHome, contenders[winner]));
  for (const reason of ["resume", "startup", "new", "fork", "reload"]) {
    await assert.rejects(publish(contenders[1 - winner], reason));
  }
  await (await publish(contenders[winner], "resume"))();
  assert.equal(await readFile(identity, "utf8"), bytes);
});

test("first enrollment preserves a binding-only inbox in another workspace", async t => {
  const { dataHome, identity, publish, sessionId } = await fixture(t);
  const runtimeDir = path.join(dataHome, "acc", "workspaces", "workspace_legacy");
  await storeSessionBinding({ runtimeDir, harnessSessionId: `mcp:pi-${sessionId}:workspace_legacy`,
    accSessionId: "session_saved", generation: "generation_saved" });
  await assert.rejects(publish("copied.jsonl", "resume"), /identity is not owned/);
  await assert.rejects(stat(identity), { code: "ENOENT" });
});

test("an invalid official identity stays reserved for explicit recovery", async t => {
  const { identity, publish } = await fixture(t);
  // Establish the real platform permissions before emulating an old empty record.
  await (await publish("saved.jsonl"))();
  await writeFile(identity, "");
  for (const reason of ["resume", "startup", "new", "fork", "reload"]) {
    await assert.rejects(publish("copy.jsonl", reason));
  }
  assert.equal(await readFile(identity, "utf8"), "");
});

import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { loadSessionBinding } from "@agents-can-communicate/adapter-sdk";

export async function exists(file) {
  try { await lstat(file); return true; }
  catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// Older installers assigned this address before they recorded a session file.
// Search every workspace because Pi's session identity is data-home-wide. A
// solo session has a binding before it has a durable participant record.
export async function hasLegacyInbox(dataHome, sessionId) {
  const root = path.join(dataHome, "acc", "workspaces");
  const entries = await readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const participantId = `pi-${sessionId}`;
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const runtimeDir = path.join(root, entry.name);
    // This is a presence check for the legacy filesystem layout. An unreadable
    // or malformed record still reserves the address.
    if (await exists(path.join(runtimeDir, "state", "participant", `${participantId}.json`))
      || await loadSessionBinding({ runtimeDir, harnessSessionId: `native:pi:${sessionId}` })
      || await loadSessionBinding({ runtimeDir, harnessSessionId: `mcp:${participantId}:${entry.name}` })) return true;
  }
  return false;
}

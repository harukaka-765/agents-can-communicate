# Experimental Pi native delivery: development evidence

## Development candidate

- Source: clean commit `300356fa9d1ce021e8418c6ce86f70414814cd6f`.
- Archive: `agents-can-communicate-0.16.0.tgz`, 696,546 bytes, 411 entries.
- SHA-256: `c207feaee4404e97a3619d859f48321e6e1a34799f1a436e15a96425f8e415ee`.
- The exact archive passed `scripts/verify-package.mjs` on Windows x64 with
  Node 24.18.0, system `tar.exe`, and `ACC_NO_UPDATE_CHECK=1`. This covers archive
  contents, certification references, links, clean installation, doctor, a
  non-Git workspace and the install/uninstall smoke.
- The same archive installed offline into an isolated consumer and launched Pi
  1.8.0 in RPC mode. The first status query reported a reachable Pi binding.
  MCP ownership used a per-launch credential checked against an independently
  stored registration. The integration test also removed the wake record and
  forced a resume with wake publication unavailable; the original participant
  still read its queued message. An invalid wake token returned HTTP 401, and
  uninstall removed the extension. The RPC capture is at
  `/tmp/acc-pi-owner-recorded.tFUDcE/real-pi-rpc.log`.

## Previous candidates

The package from `ed454f0181860a2a4b5c37cdd1d1075a6e630b8e` was 695,916 bytes
with SHA-256 `682a8536008c2329d5a8b68f8042458d20bf8cd75d18acdf9af49b12c2ccd5f2`.
It passed package verification and the Pi RPC smoke. The second status call
reported a reachable binding. Evidence remains under `/tmp/acc-pi-fork-candidate.0LTY18/`.

The package from `88a33991ce10c0f7aadcec500a3e42ca2b0fb6b1` was 692,048 bytes
with SHA-256 `a4531b011955636a566e15e4bc33e6937dd9570bb418af8e8a70338bac3a5dd3`.
It passed Windows package verification and an isolated Pi RPC smoke. The
archive, verifier log and RPC capture remain under `/tmp/acc-pi-final-candidate.Dh0abN/`.

The package from `e1b43167b3e4011f046981d15caf4c483d6094b4` was 691,954 bytes
with SHA-256 `59ce2e2bc4276a2eb8dfcd9ea0d7b44865f3dafd99348a2031c7489e03668967`.
It passed package verification and the same isolated Pi RPC checks. The
archive, verifier log and RPC capture remain under `/tmp/acc-pi-windows-candidate.bOaced/`.

The earlier package from `b5b059620a4960cecdea2be2af5bd300998995b5` had
SHA-256 `325172368f4e795c2ad8e9f49f8192e5462d3df02010b40ead82225f33872c4e`.
It remains available at `/tmp/acc-pi-candidate.NQvdK6/` with its verifier log.

## Real-client observations

A separate experimental local runtime on Windows x64 was used for the
December 6, 2026 exchange between Pi 1.8.0 and Codex 0.174.0. Codex App Server
accepted a request from Pi, and Codex acknowledged it by returning the requested
check string. Pi read the reply from its durable inbox. A separate actionable
question sent by Codex stayed queued with `recipient_unavailable`, and Pi read
and answered it through the inbox. The contributor subsequently reported
successful bidirectional wake checks for Codex ↔ Pi and Claude Code ↔ Pi; the
archive used in those manual checks was not specified.

## Windows validation

After the ACL and fixture cleanup fixes, an elevated run at `5de76020` passed
3,757 tests and skipped 505. A later pre-push run at that commit failed three
tests. Two failures reproduced when the Windows footer runner killed `taskkill`
while its child tree was still running. The current candidate lets the cleanup
finish after the caller's wait expires. One message acknowledgement test returned
empty hook output during the earlier pre-push run. Focused and concurrent reruns
passed, and the test now reports hook stderr on failure.

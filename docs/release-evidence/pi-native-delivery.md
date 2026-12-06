# Experimental Pi native delivery: development evidence

## Development candidate

- Source: clean commit `e1b43167b3e4011f046981d15caf4c483d6094b4`.
- Archive: `agents-can-communicate-0.16.0.tgz`, 691,954 bytes, 410 entries.
- SHA-256: `59ce2e2bc4276a2eb8dfcd9ea0d7b44865f3dafd99348a2031c7489e03668967`.
- The exact archive passed `scripts/verify-package.mjs` on Windows x64 with
  Node 24.18.0, system `tar.exe`, and `ACC_NO_UPDATE_CHECK=1`. This covers archive
  contents, certification references, links, clean installation, doctor, a
  non-Git workspace and the install/uninstall smoke.
- The same archive installed offline into an isolated consumer and launched Pi
  1.8.0 in RPC mode. ACC registered one reachable Pi delivery binding, the
  endpoint rejected an invalid bearer token, and uninstall removed the
  extension. The capture is at
  `/tmp/acc-pi-windows-candidate.bOaced/real-pi-rpc.log`.

## Previous candidate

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

## Remaining suite status

The full Windows suite previously completed with system `tar.exe`: 3,705 passed,
46 failed, 509 skipped. The focused rerun fixed the PowerShell single-path ACL
reader, installed-package fixture's ambient `LOCALAPPDATA`, cleanup races in
several Windows fixtures, and npm-output-dependent assertions in pre-push tests.
Many other failures require symbolic-link privileges that are unavailable in
the current Windows account. A successful full run remains pending. This is not
a release record.

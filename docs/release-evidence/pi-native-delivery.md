# Experimental Pi native delivery: development evidence

## Development candidate

- Source: clean commit `b5b059620a4960cecdea2be2af5bd300998995b5`.
- Archive: `agents-can-communicate-0.16.0.tgz`, 691,907 bytes, 410 entries.
- SHA-256: `325172368f4e795c2ad8e9f49f8192e5462d3df02010b40ead82225f33872c4e`.
- The exact archive passed `scripts/verify-package.mjs` on Windows x64 with
  Node 24.18.0, `ACC_NO_UPDATE_CHECK=1` and `TAR_OPTIONS=--force-local`.
  This covers archive contents, certification references, links, clean
  installation, doctor, a non-Git workspace, and the verifier's Kimi
  install/uninstall smoke. Pi extension installation and endpoint discovery
  were exercised separately by the targeted tests.

## Real-client observations

A separate experimental local runtime on Windows x64 was used for the
December 6, 2026 exchange between Pi 1.8.0 and Codex 0.174.0. Codex App Server
accepted a request from Pi, and Codex acknowledged it by returning the requested
check string. Pi read the reply from its durable inbox. A separate actionable
question sent by Codex stayed queued with `recipient_unavailable`, and Pi read
and answered it through the inbox. This was not a real-client run of the exact
candidate above, and it does not establish native Codex-to-Pi wake.

Full-suite qualification is still pending. The local Windows run reported
symlink, archive path, and temporary-directory failures, as well as the stale
candidate record before this evidence was added. This is not a release record.

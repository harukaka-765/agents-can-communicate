# Pi compatibility

## Captured environment

- Pi 1.8.0, Windows x64, captured 2026-12-06
- Two independently running interactive sessions in the same ACC workspace
- ACC 0.16.0 local experimental integration

## Delivery behavior

The Pi extension opens an ephemeral loopback HTTP endpoint bound only to `127.0.0.1`. It writes the session id, process id, working directory, port and random bearer token to a per-session file under the Pi profile. On POSIX, the adapter requires a current-user-owned endpoint directory and owner-only directory/file modes, and rejects symlinks. On Windows, Node does not expose ACL ownership or permission checks, so files inherit the Pi profile directory ACL and the adapter rejects non-files and symlinks. ACC verifies the process and authenticated health response before recording a generation-bound delivery binding. The endpoint accepts only a message id; peer bodies remain in the ACC inbox. Shutdown removes the endpoint file only when its stored session id, process id and token still match the extension instance.

The captured Pi-to-Pi exchange completed in both directions without input in the receiving session.

In a separate local experimental run with Pi 1.8.0 and Codex 0.174.0 on
Windows x64, Pi sent a request that Codex App Server accepted. The Codex
session acknowledged it by replying with the requested check string, and Pi
retrieved that reply through its ACC inbox. A separate Codex-to-Pi question
stayed queued with `recipient_unavailable`; Pi retrieved and answered it
through the durable inbox. This verifies cross-client messaging and the
fallback, not a native Codex-to-Pi wake or a run of the packed candidate.

## Limits

- Native delivery is experimental and applies only to Pi sessions that load the ACC extension.
- Offline sessions keep messages in the durable ACC inbox.
- `delivery.replyRoute` is false; replies are ordinary ACC messages.
- This capture does not establish delivery latency, remote-machine transport, or support for Pi versions below 1.8.0.

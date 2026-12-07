# Pi compatibility

## Captured environment

- Pi 1.8.0, Windows x64, captured 2026-12-06
- Two independently running interactive sessions in the same ACC workspace
- ACC 0.16.0 local experimental integration

## Delivery behavior

The Pi extension binds a wake endpoint to `127.0.0.1`. Each launch publishes a distinct private record under the Pi profile, so an old record cannot block a resumed session. Discovery ignores dead process IDs before probing candidates. POSIX requires owner-only directory and file permissions; Windows requires a private access list and verifies it before writing the bearer token. An existing directory that cannot be verified is not modified. The ACC runtime binding refers to that record without storing a second copy of the token. Health and wake use direct loopback HTTP connections rather than a configured proxy.

The MCP process launched for a Pi session proves ownership using a separate per-launch credential and the Pi parent process. ACC binds it to the exact native session and generation, never a participant-name match. If the extension cannot safely publish a wake endpoint, it exposes only a separate durable MCP inbox. Wake carries a message ID, not its body. The endpoint authenticates before reading the body, and shutdown closes its connections and removes its own record.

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

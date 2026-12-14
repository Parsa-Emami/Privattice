# Privattice threat model — C27

## Supported trust boundary

Linux, numeric loopback listener, same-origin web proxy, one trusted OS owner and one tenant. Local-demo is synthetic only. Local-private uses explicit owner-only policy with random bearer credential, bounded lifetime, per-request authorization and fixed tenant root marker. No remote provider, arbitrary file path API, public server, multi-user ACL, SSO, or remote deployment is supported. The OS account, filesystem and browser profile are trusted; equal-privilege local code can read files or memory. Do not publish either listener. No claim of isolation against a compromised browser/OS or stolen active bearer. Replay-resistant/multi-user/public profile remains BLOCKED, not certified. A valid bearer is deliberately reusable until expiry/rotation; replay of expired/revoked credentials is rejected, rebuild capability is one-use, commit retry is idempotent. In-flight admitted operations may complete after revocation. Browser locks on the next rejected or unavailable protected request; not continuous remote revocation. Previously downloaded data cannot be recalled.

## Assets and boundaries

Inventory bytes and immutable receipts, private policy/hash and in-memory credential, source record provenance, graph-derived paths, raw/private and pseudonymized exports, retention ledger, local CLI and static web assets. Each protected API uses gate identity, explicit tenant scope and scoped repository; graph/ticket/hash never grants authority. Proxy forwards only allowlisted engine routes and explicit bearer; forged identity headers are ignored. Deny foreign Origin and nonloopback Host; bounded JSON and no arbitrary path/provider actions. Strict parsing, size/time/degree/cycle limits; no uploaded code execution. UI renders labels as text, uses CSP and no-store; credential invalidation clears data and stale async results. C25 aliases are not anonymity. Offline retention is explicit local OS administration with exclusive lock; not reachable via HTTP. No secure erase or backup removal.

## Acceptance and residual risk

See tests/release/security-matrix.md. Candidate tests are not observed outcomes. Critical/high findings block affected profile; full C27 evidence requires exact-head CI, verified C26 and review. No independent penetration test, public/remote profile, stolen-token resistance or production readiness is claimed. C28 measures actual whole-system resource capacity and C30 proves complete workflow.

# C27 security acceptance matrix

Status: **candidate; exact-head CI and C26 evidence pending**. Run actual Go, Node and Playwright tests. All data is synthetic in temporary directories. Record observed results separately in docs/evidence/C27.json.

| Surface | Required checks | Real evidence |
|---|---|---|
| All protected POST routes (validate, commit, projection, rebuild, paths, simulation, resolve, diff, history, raw and redacted exports) direct and proxied | Missing/wrong/forged credential 401; foreign Origin/cross-tenant 403; expired and rotated credential 401; widened policy 503 | C27 Node matrix |
| Auth session | No forged identity; wrong/expired/rotated token; unavailable identity policy | C19 and C27 Node/browser |
| Object references | Missing ID 404, wrong digest 409, traversal rejected, no provider_path accepted | C27 Node; C07/C19 storage |
| Rebuild | Scope before consumption, ticket cannot replace identity; replay 403 | C12/C27 real API |
| Commit | Idempotent retry and unchanged durable manifest; invalid import no commit | C07/C10/C24/C27 |
| Policy and root | Symlink/mode/unavailable/changed tenant fail closed; marked root cannot open demo | C19/C27 |
| Static web and browser | CSP/no-store/loopback, text-only rendering, no credential in browser storage, keyboard and 360px, lock on rejected protected request, no stale data | workspace, C19/C23/C25/C27 browser |
| Retention | No HTTP deletion, explicit offline process lock, exact plan, expiry/replay and crash recovery | C24 real CLI/Go |
| Unsupported profiles | Stolen active bearer replay resistance, remote/public, multi-user, arbitrary provider: BLOCKED, not supported | Threat model; no release claim |

No authorization decision from a graph. Valid active bearer reuse is not prevented by design; only revoked/expired credential replay and one-use rebuild ticket replay are rejected. Do not label C27 verified for unsupported profiles or before all required scoped tests pass.

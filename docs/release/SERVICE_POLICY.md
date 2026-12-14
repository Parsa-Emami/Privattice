# Local privacy and service policy — C38

Status: local-first preview policy; not a hosted service agreement, certified release, legal compliance opinion or guarantee. Applies to the supported Linux amd64/Chromium candidate described in the [user guide](USER_GUIDE.md). Source and local core remain Apache-2.0, subject to compatible third-party licenses. No required hosted subscription, paid core feature, account, public domain, external provider or telemetry service. Build-time dependency downloads and optional update checks are separate from local runtime.

## Profiles and trust

| Profile | Intended use | Boundary |
| --- | --- | --- |
| Local-demo | Repository-authored synthetic data only | Unauthenticated loopback; never real private inventory |
| Local-private | One trusted Linux OS account, one owner and one tenant | Explicit dedicated owner-only data root and separate owner policy; every protected engine request is checked |
| Static web-only | Preview shell | No engine, durable storage or full workflow claim |

Both listeners stay on numeric loopback (web 4303, engine 4304 by default). No remote/public hosting, multi-user or multi-tenant service, SSO, live external provider, access enforcement, mobile/other-platform certification or protection against an attacker with the same OS-account privileges is claimed. Active stolen bearer credentials are reusable until expiry/revocation. The policy stores a SHA-256 credential digest, tenant and expiry; default 12 hours, maximum 24 hours. The credential is held in browser-tab memory, not browser persistent storage; locking clears protected workspace state but does not revoke the server credential. Rotate/revoke separately using the [owner guide](../security/LOCAL_PRIVATE_OWNER.md).

## Data locations and access

| Data | Location and lifecycle |
| --- | --- |
| Selected JSON preview | Browser tab memory before explicit local validation/save; close/lock/clear preview to discard workspace state |
| Durable inventory | Explicit absolute `--data-dir`; default demo uses absolute `PRIVATTICE_DATA_DIR`, then absolute `XDG_DATA_HOME/privattice`, otherwise `$HOME/.local/share/privattice` |
| Storage internals | Owner-only root; checksummed `manifest.json`, immutable `objects/`, temporary `staging/`, process lock, private-profile binding metadata and, when used, `retention.json` |
| Private owner policy | Explicit separate absolute path supplied by operator; regular owner-only file, not symlink; outside data root and served assets |
| Graph and diagnostics | Derived in-memory graph; bounded redacted in-memory diagnostic codes, no persistent forensic log |
| Downloaded JSON reports | Browser download location selected by operator; outside the managed inventory lifecycle |
| Build output | `dist/` contains application artifacts, not a backup; never store inventory or credentials in web assets |

Keep the root on a supported local filesystem with trusted permissions. Do not share one root across active writers. No built-in encryption-at-rest guarantee; use OS/filesystem protections appropriate to the inventory. The user controls external backups and exports. Do not put raw inventory, policies or reports in Git, public issues, chat or untrusted sync services.

## Export and deletion

The UI exports portable raw analysis and redacted analysis JSON; these are historical derived reports, not a full inventory backup or proof of authorization. Raw exports may contain identifiers and provenance. Redacted exports replace identifiers with report-local aliases but retain potentially identifying structure, permissions and scores; pseudonymization is not guaranteed anonymity. Checksums detect content changes, not signer authenticity. Review before sharing and manage exported files separately.

There is no automatic expiry or destructive HTTP deletion endpoint. Use the offline engine's [safe retention procedure](../engineering/SAFE_RETENTION.md): stop all runtime processes and close tabs, use an existing absolute root and matching owner policy for private mode, preview the exact tenant/canonical UTC cutoff, inspect every candidate and preserve necessary evidence, then apply the exact plan digest. A plan binds the current manifest/ledger and at most 16 candidates. Changed state rejects a stale plan. The ledger is durably published before unreferenced objects are removed. Expired source IDs and operation IDs stay reserved, history omits retired inventory, and future queries/reports cannot recreate authority from a cached graph. Reopen the workspace after maintenance.

Retention is logical retirement and removal of unreferenced object bytes, not secure erasure. Manifest metadata and conservative quotas remain; existing exports, backups, caches outside the application, OS recovery media and shared copies are not recalled or erased. No automatic compaction, universal right-to-erasure certification or deletion guarantee is provided.

## Capacity, backup and recovery

The store is bounded by 256 MiB logical bytes, 10,000 snapshots, 10,000 operations and an 8 MiB manifest; individual snapshots are limited to 15 MiB. These are independent limits, not a promise that all maxima fit simultaneously. The bounded queue can reject work. For a lost acknowledgement or uncertain commit, inspect inventory history and retry manually with the identical operation ID and payload only; no unlimited automatic retry, no new ID to hide uncertainty. Disk/quota failures must not publish partial data.

Before maintenance, stop the application, confirm both listeners are closed, and copy the entire stopped data root to separate protected storage; preserve permissions and separately protect the owner policy or plan to provision a compatible new policy for the same tenant. Include the retirement ledger and binding metadata; never copy just the manifest or objects. Verify the copy's file hashes and keep it separate. This is operator-managed precautionary copying, not a certified backup product, automatic restore, or promised RPO/RTO.

For recovery, reopen the same root with a compatible executable and review readiness/history and the latest accepted receipts. The adapter validates and reconciles staged/orphaned bytes; an uncertain publication may recover a complete prior or complete new revision. Do not manually edit the manifest, object files or ledger. If the root cannot reopen, preserve the original and work on a separate protected copy with a compatible reader; independent backup restoration is not yet certified. Never overwrite newer accepted state with an older backup or lower the release revision floor. The graph is rebuildable and never authoritative.

See [transaction guarantees](../engineering/INVENTORY_TRANSACTIONS.md), [compatible updates](../engineering/COMPATIBLE_UPDATES.md) and [maintenance policy](MAINTENANCE.md). No availability, support response, recovery time or commercial SLA is promised.

## Support and security

Non-sensitive bugs: [GitHub Issues](https://github.com/Parsa-Emami/Privattice/issues) using synthetic reproductions and sanitized error codes. For suspected vulnerabilities follow [SECURITY.md](../../SECURITY.md); the private reporting route is unconfirmed and remains a release blocker. Never post vulnerability details or real private inventory in a public issue. No published v1, hosted processing agreement, security certification or jurisdiction-specific compliance claim.

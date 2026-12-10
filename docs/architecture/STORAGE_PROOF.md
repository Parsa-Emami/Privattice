# C05 — Recoverable local authoritative storage

## Status and scope

C05 adds a durable local snapshot commit boundary to the supervised Go engine. The browser can explicitly submit a previously validated synthetic or user-selected snapshot to the local loopback API. The server validates the typed request again before writing.

The authoritative state is a versioned manifest plus immutable content-addressed snapshot objects. The graph is not stored or created by this phase. A graph projection remains rebuildable and cannot create authority.

The initial supported file adapter is Linux-only and intended for a local filesystem because the process-wide writer exclusion uses Linux `flock` and the durability sequence depends on Linux file and directory `fsync` semantics. Network filesystems, cloud-sync folders and other operating systems are not accepted until separately implemented and tested.

## Layout

```text
$XDG_DATA_HOME/privattice/          (or ~/.local/share/privattice/)
  LOCK                              exclusive process lock
  manifest.json                     single versioned authoritative manifest
  objects/
    <sha256>.json                   immutable canonical snapshot bytes
  staging/
    .stage-*                        temporary files removed during recovery
```

The data root can be explicitly selected by the operator with the absolute `PRIVATTICE_DATA_DIR` environment variable or `--data-dir` engine argument. The browser cannot choose or read this path. New storage directories are created with mode 0700 and flushed; files use mode 0600. An existing data root or storage subdirectory with broader permissions is rejected rather than chmodding a pre-existing user directory. The store does not follow symlinked root, object, manifest or lock entries.

## Commit protocol

1. Decode exactly one JSON request with unknown-field rejection and a 16 MiB request limit.
2. Validate schema/API version, stable operation ID and all C04 snapshot invariants again at the storage boundary.
3. Canonically encode the typed snapshot and compute SHA-256. The snapshot is capped at 15 MiB.
4. Check the tenant-scoped operation ID and immutable tenant/snapshot identity against the current manifest.
5. Write the snapshot to a private staging file, flush the file, close it, and atomically rename it to its content-addressed object name.
6. Flush the objects directory.
7. Build a new manifest revision with the snapshot record and operation/idempotency record in the same transaction.
8. Write and flush a temporary manifest in the data root, atomically rename it over `manifest.json`, then flush the root directory.
9. Acknowledge the commit only after the publication sequence succeeds.

The manifest is the sole authority. An object file without a manifest reference is an orphan and is deleted during recovery. A partially written manifest is never accepted.

## Idempotency and immutability

The idempotency key is the pair `(tenant_id, request_id)`. Tenant scoping prevents accidental cross-tenant lookup or overwrite inside the local store; it is not user authentication or an authorization principal. The loopback product currently has no multi-user authentication boundary. A retry with the same key and the same canonical snapshot digest returns the original revision with `replayed=true`. Reusing the key with different bytes returns `OPERATION_ID_CONFLICT`. A tenant/snapshot identity cannot be replaced with different bytes; that returns `SNAPSHOT_ID_CONFLICT`.

A manifest publication followed by a directory-flush error has an uncertain durability outcome. The store re-reads and compares the on-disk manifest with the last verified in-memory state before every new write, and verifies the referenced object before acknowledging an idempotent replay. The API returns a retryable error and requires the exact same operation ID and payload on retry. Recovery either finds the published manifest and replays the original result, or finds the previous manifest and safely retries the write.

## Bounded resources

| Resource | Limit |
|---|---:|
| Commit request | 16 MiB |
| Canonical snapshot | 15 MiB |
| Total stored snapshot bytes | 256 MiB |
| Snapshot records | 10,000 |
| Idempotency records | 10,000 |
| Pending writer queue | 4 operations |
| Concurrent API write handlers | 5 (one active writer plus four queued) |
| JSON nesting depth | 64 |
| Startup integrity recovery | 30 seconds maximum |
| Writers per process | 1 |
| Writers per data root | 1 process |

A full queue returns a retryable response. Capacity exhaustion fails closed; there is no automatic pruning of accepted snapshots or idempotency records.

## Recovery and integrity

Startup holds the process lock before inspecting the store and enforces a 30-second total integrity-recovery deadline. It validates the canonical manifest encoding and checksum, revision sequence, tenant/snapshot and operation uniqueness, byte counts, every referenced object digest, canonical JSON and the C04 domain contract. It removes leftover staging files, incomplete manifest temporaries and unreferenced object files. Missing or corrupt referenced bytes, symlinks, invalid manifest records or another active writer prevent readiness.

This checksum detects accidental corruption and binds manifest records to object bytes; it is not a signature or protection against a malicious process with the same operating-system account. Snapshot objects and manifests are private to the current OS user but are not encrypted at rest. The local store is not encrypted at rest. Operators must protect the account and filesystem and retain independent backups for valuable data.

## Failure semantics and verification boundary

Tests inject `ENOSPC` at object and manifest write boundaries. This verifies fail-closed handling and retry behavior; it is not a claim that a physical disk was filled. Subprocess tests terminate at object publication and manifest publication boundaries to verify process-interruption recovery. They do not emulate sudden power loss or hardware write-cache failure.

The API reports `persisted=true` only after the manifest publication and directory flush succeed. It always reports `graph_projection_created=false`. C05 does not implement graph queries, effective authorization decisions, path analysis, simulation, remediation, multi-user remote service, encryption at rest, automatic backup or full product readiness. `domainReady=false` and `coreReady=false` remain intentional.

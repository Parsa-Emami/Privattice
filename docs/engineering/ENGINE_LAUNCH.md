# Local engine launch and supervision

C03 established the reproducible Go runtime and process supervisor. C04 adds strict validation of a versioned inventory snapshot. C05 adds a Linux-only local authoritative file store and explicit snapshot commit route. Graph analysis remains unimplemented.

## Setup

- Node.js 24.24.0 and npm 11.21.3 are pinned by the repository toolchain.
- Go 1.27.5 is pinned and verified by setup.
- Run npm ci, npm run setup and npm run doctor.
- Run npm start to launch the Node loopback web server and its supervised Go engine.
- The web and engine listeners bind only to numeric loopback addresses. The browser does not accept a remote engine URL.

## Local routes

| Browser route | Method | Purpose |
|---|---|---|
| /api/engine/v1/health | GET | Same-origin engine health |
| /api/engine/v1/meta | GET | Versioned engine metadata |
| /api/engine/v1/contracts/validate | POST | Validate a v1 inventory snapshot |
| /api/engine/v1/snapshots | POST | Commit a validated snapshot to local authoritative storage |
| /api/engine/v1/snapshots | POST | Commit a validated snapshot to local authoritative storage |

The engine-native validation route is POST /api/v1/contracts/validate; the commit route is POST /api/v1/snapshots. The web server proxies only the explicit same-origin routes above; it does not expose arbitrary engine paths or methods. JSON is required and both layers enforce a 16 MiB request limit.

## Contract validation

The request and response contracts are defined by contracts/input.schema.json, contracts/result.schema.json and contracts/README.md. The validator enforces request/API versions, strict unknown-field rejection, source provenance, entity and relationship semantics, tenant isolation, duplicate IDs, endpoint existence, confidence bounds and UTC timestamps.

The v1 limits are 10,000 entities, 50,000 relationships, a 2,000 ms validation deadline and at most 100 returned errors. Cancellation and deadline failures are typed and retryable. A successful result means accepted for validation only: persisted=false and graph_projection_created=false.

The workspace preview remains in tab memory until the user explicitly validates or saves it. Validation alone does not persist. The “Save validated snapshot locally” action posts a strict commit envelope with a stable operation ID; retry reuses that ID. The engine revalidates before commit and displays the durable revision and SHA-256.

## Readiness semantics

- engineReady=true means the supervised process, health endpoint and versioned metadata contract are healthy.
- storageReady=true means the process lock, manifest and every referenced snapshot object passed startup integrity recovery.
- domainReady=false remains intentional. C05 persists validated snapshots only; graph queries, path analysis, simulation and remediation remain unimplemented.
- coreReady=false remains intentional until the product acceptance gates are complete.
- The web-only package is not a complete engine release artifact.

## Verification

Run npm run test:engine, npm test, npm run test:browser and npm run test:clone. The clone smoke must clone the repository, run setup, start the local runtime, verify health and contract validation through the same-origin route, then shut down the process group cleanly.


## C05 storage boundary

The initial data directory is `$XDG_DATA_HOME/privattice` or `~/.local/share/privattice`; an operator may override it with an absolute `PRIVATTICE_DATA_DIR` or `--data-dir`. The browser never receives the path. The store uses Linux `flock`, private 0700 directories, 0600 files, content-addressed immutable objects and a checksum-protected atomic manifest. Limits and recovery semantics are specified in [STORAGE_PROOF.md](../architecture/STORAGE_PROOF.md).

A successful commit means the manifest is authoritative and durable; it does not mean a graph was built. Same tenant + request_id + same bytes is replay-safe. Reusing the ID with different bytes or replacing a snapshot ID with different bytes is rejected. A full queue, corrupt store or uncertain directory flush fails closed.


## C05 storage boundary

The initial data directory is `$XDG_DATA_HOME/privattice` or `~/.local/share/privattice`; an operator may override it with an absolute `PRIVATTICE_DATA_DIR` or `--data-dir`. The browser never receives the path. The store uses Linux `flock`, private 0700 directories, 0600 files, content-addressed immutable objects and a checksum-protected atomic manifest. Limits and recovery semantics are specified in [STORAGE_PROOF.md](../architecture/STORAGE_PROOF.md).

A successful commit means the manifest is authoritative and durable; it does not mean a graph was built. Same tenant + request_id + same bytes is replay-safe. Reusing the ID with different bytes or replacing a snapshot ID with different bytes is rejected. A full queue, corrupt store or uncertain directory flush fails closed.

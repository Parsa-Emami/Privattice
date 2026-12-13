# Local engine launch and supervision

C03 established the reproducible Go runtime and process supervisor. C04 adds one narrowly scoped domain capability: strict validation of a versioned inventory snapshot. The engine remains a local validation service, not a complete access-analysis product.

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

The engine-native validation route is POST /api/v1/contracts/validate. The web server proxies only the explicit same-origin route above; it does not expose arbitrary engine paths or methods. JSON is required and both layers enforce a 16 MiB request limit.

## Contract validation

The request and response contracts are defined by contracts/input.schema.json, contracts/result.schema.json and contracts/README.md. The validator enforces request/API versions, strict unknown-field rejection, source provenance, entity and relationship semantics, tenant isolation, duplicate IDs, endpoint existence, confidence bounds and UTC timestamps.

The v1 limits are 10,000 entities, 50,000 relationships, a 2,000 ms validation deadline and at most 100 returned errors. Cancellation and deadline failures are typed and retryable. A successful result means accepted for validation only: persisted=false and graph_projection_created=false.

The workspace preview remains in tab memory. A snapshot is sent to the local loopback engine only after the user selects “Validate snapshot with local engine”. The UI displays stable error codes and paths. No data is imported, saved or projected into a graph.

## Readiness semantics

- engineReady=true means the supervised process, health endpoint and versioned metadata contract are healthy.
- domainReady=false remains intentional. Inventory import, durable storage, graph queries, path analysis, simulation and remediation are not implemented by C04.
- coreReady=false remains intentional until the product acceptance gates are complete.
- The web-only package is not a complete engine release artifact.

## Verification

Run npm run test:engine, npm test, npm run test:browser and npm run test:clone. The clone smoke must clone the repository, run setup, start the local runtime, verify health and contract validation through the same-origin route, then shut down the process group cleanly.

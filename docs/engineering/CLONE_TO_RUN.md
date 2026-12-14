# Privattice: clone to run

Follow the [user guide](../release/USER_GUIDE.md) for the complete keyboard reference workflow, private owner setup and recovery. The current supported evidence is Linux amd64 with Chromium; other platforms require separate acceptance.

## Prerequisites and build

Install Git, Node.js 24.24.0 (npm 11.21.3), Go 1.27.5 and verify the official artifacts using [toolchain-lock.json](toolchain-lock.json) and [source-build instructions](RESOURCE_LOCK.md). Setup never installs a global compiler or edits shell profiles. Build requires locked dependency artifacts (normally Internet access); installed local runtime requires no paid/cloud account, domain or external provider.

```sh
git clone https://github.com/Parsa-Emami/Privattice.git
cd Privattice
npm run setup
npm run doctor
npm start
```

Open http://127.0.0.1:4303. Demo is synthetic-only. npm start supervises both the React proxy and Go engine. Ctrl+C stops both. Default ports 4303/4304; for conflicts use `npm start -- --port 4313 --engine-port 4314`. Setup installs exact npm dependencies without lifecycle scripts, builds/type-checks the UI and compiles the standard-library Go engine. `npm run setup -- --check` verifies prerequisites without building; `--skip-install` uses installed exact dependencies.

For local-private, follow [owner setup](../security/LOCAL_PRIVATE_OWNER.md) using a new dedicated root and separate owner-only policy. Never expose either port or store private data under served assets. [Network boundary](../../infra/deployment.md). For the complete extracted candidate use [ARTIFACTS.md](../release/ARTIFACTS.md).

## Runtime capabilities

Typed health/meta, explicit validation and durable import, inventory history, graph projection/rebuild, path and provenance, risk ranking, diff/precedence, non-destructive simulation, raw/redacted export, offline retention and readiness diagnostics are implemented. The graph never becomes authoritative. Browser reads and writes only through fixed same-origin routes; private API operations are tenant-scoped.

- `GET /healthz`: web liveness.
- `GET /readyz`: web plus configured engine/storage/identity readiness.
- `GET /api/diagnostics`: bounded enum-only operational events and readiness.
- `GET /api/engine/v1/meta`: typed engine metadata.
- `POST /api/engine/v1/contracts/validate` and `/api/engine/v1/snapshots`: strict validation and separate durable save.
- Graph/inventory/export routes use exact saved source receipts, not arbitrary paths or upstreams; unimplemented routes return 404.

See [user guide](../release/USER_GUIDE.md#4-limits-and-interpretation) for limits. C28 measured the engine/proxy under 2 CPU / 2 GiB with at least 10 GiB free disk, not whole browser or worst-case topology. C30 clean clone reopened the same durable root after restart; independent backup restoration is not certified. C32 local network acceptance does not authorize remote TLS/public deployment.

## Verification

```sh
npm run validate:plan
npm run verify:reference
npm run verify:resources
npm run verify:c03-fixtures
go mod verify
go test ./...
npm run build
npm test
npx --no-install playwright install --with-deps chromium
npm run test:browser
npm run test:clone
npm run doctor
```

On a full-history checkout, run `npm run test:compatibility` for the pinned previous implementation to current upgrade test. Run `npm run package:full` and `npm run test:package` for the candidate package. Review [C30 evidence](../evidence/C30.json), [C32 evidence](../evidence/C32.json) and [release gates](../../plans/release-gates.json). C33/C34 acceptance and C40 publication remain distinct; no official release status is inferred from a successful setup.

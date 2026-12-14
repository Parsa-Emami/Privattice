# Privattice: clone to run

## Prerequisites

Install Git, Node.js 24.24.0 (npm 11.21.3 bundled) and Go 1.27.5. Exact versions are pinned in .nvmrc, .go-version and go.mod. Install the Go compiler from the official source; setup does not install global tools or change the system environment.

## Run the local web and engine workspace

```sh
git clone https://github.com/Parsa-Emami/Privattice.git
cd Privattice
npm run setup
npm run doctor
npm start
```

Open http://127.0.0.1:4303. npm run setup installs the exact npm lockfile with lifecycle scripts disabled, builds/type-checks the web workspace, and compiles the pinned Go engine using the standard library only. npm start supervises both processes; no second terminal is required. Ctrl+C stops the web listener and engine together.

Ports default to web 4303 and engine 4304. To use different ports:

```sh
npm start -- --port 4313 --engine-port 4314
```

npm run setup -- --check checks prerequisites and planned steps without building. npm run setup -- --skip-install reuses installed npm dependencies but still rebuilds web and engine. npm run doctor reports the actual toolchain, build outputs and project readiness.

## What is implemented

The responsive React workspace, roadmap browser, bounded JSON preview, Go engine, same-origin health/meta, strict v1 validation, and explicit local snapshot commit are available. The Go engine exposes health, contract-validation and snapshot-storage capabilities (storageReady: true; domainReady: false). The browser sends data only after explicit validation or save. Durable snapshot storage does not build a graph, query paths, simulate changes or produce security findings.

Health endpoints:

- GET /healthz: web liveness only.
- GET /readyz: web assets plus supervised engine readiness.
- GET /api/engine/v1/health and GET /api/engine/v1/meta: same-origin, typed Go health responses.
- POST /api/engine/v1/contracts/validate: allowlisted JSON-only proxy to the Go v1 inventory-snapshot validator.
- POST /api/engine/v1/snapshots: allowlisted JSON-only proxy to the durable local snapshot commit adapter.
- Other unimplemented domain endpoints return 404; there is no placeholder success route.

The engine is loopback-only. The browser cannot choose its upstream, bind address, data directory or arbitrary engine route. Both write routes are POST-only, JSON-only and capped at 16 MiB. The file store is Linux-only, uses a process lock, a four-operation queue, five concurrent POST slots, a 64-level JSON depth limit, 256 MiB total snapshot limit, atomic manifest publication and checksum-verified recovery. No database schema, migration, .env, Dockerfile or external provider is introduced.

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
npx --no-install playwright install chromium
npm run test:browser
npm run test:clone
npm run doctor
```

The supported product profile and full clone-to-value workflow remain gated by C30/C33 evidence. Hardware targets (2 vCPU, 2048 MiB RAM, 10 GiB free disk) are planning targets and remain unmeasured until C28. Other host platforms require their own actual acceptance evidence.

## Full-product contract

C30 proves the complete reference workflow, negative cases, restart and restore on a clean supported host. C40 proves the full published OSS v1. C03 is the runtime foundation; C04 adds typed validation; C05 adds durable local snapshot commits. Graph analysis and full product readiness remain gated by later phases. No paid account, cloud service, public domain, sibling clone, customer pilot count or app-store launch is required.

## C32 network boundary

No public domain is needed for the local runtime. Keep both listeners on numeric loopback and private storage/policy outside the web root. See [deployment boundary](../../infra/deployment.md); optional remote TLS ingress remains unsupported and unverified.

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

The responsive React workspace, roadmap browser, bounded JSON preview, Go engine process, same-origin health/meta API and unified process supervisor are available. The browser sends a selected snapshot to the local engine only after the user clicks Validate. The Go engine exposes health and contract-validation capabilities (capabilities: ["health", "contract-validation"], domainReady: false). Validation is strict and tenant-scoped, but it does not import inventory, persist data, query a graph, simulate access changes or produce security findings. A valid snapshot is not a completed security analysis.

Health endpoints:

- GET /healthz: web liveness only.
- GET /readyz: web assets plus supervised engine readiness.
- GET /api/engine/v1/health and GET /api/engine/v1/meta: same-origin, typed Go health responses.
- POST /api/engine/v1/contracts/validate: allowlisted JSON-only proxy to the Go v1 inventory-snapshot validator.
- Other unimplemented domain endpoints return 404; there is no placeholder success route.

The engine is loopback-only. The browser cannot choose its upstream, bind address or arbitrary engine route. The validation route is POST-only, JSON-only and capped at 16 MiB; the engine caps entities, relationships, validation time and returned errors. No authentication, public ingress, general upload API, database or external provider is introduced by C04.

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

C30 proves the complete reference workflow, negative cases, restart and restore on a clean supported host. C40 proves the full published OSS v1. C03 is the runtime foundation; C04 adds validation-only domain contracts. Neither phase is full product readiness. No paid account, cloud service, public domain, sibling clone, customer pilot count or app-store launch is required.

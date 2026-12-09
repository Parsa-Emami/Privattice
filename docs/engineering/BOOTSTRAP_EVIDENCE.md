# C03 bootstrap contract

C03 changes local setup from a web-only build into a reproducible web-plus-Go-engine build. It does not install a system runtime, change PATH, edit shell profiles, modify global trust, download a provider, or create a database.

## Exact prerequisites

- Node.js 24.24.0 and bundled npm 11.21.3, pinned by .nvmrc and package.json.
- Go 1.27.5, pinned by .go-version and go.mod.
- Git for clone-to-run verification.

Install the Go compiler from the official source at https://go.dev/dl/. On Linux x86_64, C02 records the exact binary and source SHA-256 digests in docs/engineering/toolchain-lock.json. The source-build alternative and bootstrap compiler are documented in docs/engineering/RESOURCE_LOCK.md. C03 introduces no third-party Go modules; the engine uses only the Go standard library and go.sum is intentionally empty.

## Setup

From the repository root:

```sh
npm run setup
npm run doctor
npm start
```

Setup performs these steps in order:

1. Check the exact Node 24 line and pinned minimum.
2. Run go version and require the exact 1.27.5 compiler with GOTOOLCHAIN=local; no automatic toolchain download is permitted.
3. Install the committed npm lockfile with lifecycle scripts disabled.
4. Build and type-check the web workspace.
5. Build cmd/privattice into ignored dist/engine/privattice output, embedding the package version.
6. Remove the engine output if compilation fails, so a stale binary cannot be mistaken for a successful setup.

npm run setup -- --check validates prerequisites and reports planned commands without writing output. npm run setup -- --skip-install uses already installed npm dependencies but still rebuilds the web workspace and Go engine. npm run doctor checks pinned toolchains, web output and engine binary.

Setup intentionally fails if Go is missing or has a different version. It does not silently skip the engine, use a placeholder binary, install a compiler globally, or fetch dependencies from an unpinned source.

## Verification commands

```sh
npm run validate:plan
npm run verify:c03-fixtures
go mod verify
go test ./...
npm run build
npm test
npm run test:browser
npm run test:clone
```

The browser suite starts the same supervised runtime used by npm start. The clone smoke test creates an isolated real Git clone, performs setup, starts the web/engine process group, verifies same-origin engine metadata, and sends a graceful shutdown signal.

The current engine reports only health capability and domainReady=false. Successful setup, health response, browser test or web package does not certify inventory import, graph queries, simulation, durable storage, restart/restore or core product readiness. Those remain later C tasks, with the first full local usability gate at C30.

## Evidence boundary

docs/evidence/C03.json is the source-bound record for the actual C03 run. It must identify the exact tested commit, source identity, Go/Node/npm versions, fixture hashes and licenses, command exits, test counts and observed outcomes. This document describes the reproducible procedure; it is not a substitute for that evidence.

# C06 — Engine integration and CI

The runtime workflow builds the actual Go engine and web application from a fresh checkout on Linux amd64 using C02's exact Node and SHA-256-pinned Go toolchain, without external providers or paid services. Existing source, plan, resource and web workflows stay enabled.

## Local verification

Use pinned Node and Go from .nvmrc and .go-version. Run:

```sh
npm ci --ignore-scripts
npm run validate:plan
npm run setup -- --skip-install
npm run doctor
npm run test:engine
npm run test:engine:ci
npm test
npx --no-install playwright install --with-deps chromium
npm run test:browser
npm run test:clone
```

The existing test:engine runs go mod verify and go test ./... unchanged. test:engine:ci runs go test -count=1 -race -json ./... and fails if any required named test or package is missing, skipped or failed. It validates both C06 fixtures before running. Pass an optional new report path after -- to save the source-bound test collection report; it never overwrites a report. CI uploads it as runtime-<commit SHA> only if all preceding steps pass. The current provider is the actual Linux file store; no substitute mock is used for durable acceptance.

## Coverage and boundaries

- cmd/privattice: typed metadata, actual commit route, graceful shutdown.
- internal/contracts: typed validation and negative compatibility cases.
- internal/storage: replay/conflicts, bounded writer, injected ENOSPC, abrupt interruption, integrity and recovery.
- tests: public store API, C06 fixture hash validation, durable reopen, older replay preserving the latest revision, invalid tenant, modified object rejection and orphan reconciliation.
- tests/web and tests/contracts: browser client contracts, signed synthetic evidence negative tests and real loopback engine requests.
- tests/browser and test:clone: actual supervised UI/engine workflow and clean checkout.

The signed evidence test uses ephemeral Ed25519 keys and an explicit trusted public key, proving the verification boundary for modified, missing, untrusted, expired and replayed synthetic evidence. It does not establish production signing, external identity, attestation provenance, or rollback protection against a malicious OS account restoring an entire valid old store. The emitted CI report is unsigned; GitHub's job and source references establish its context. Snapshot checksums are not signatures. C05 storage is Linux-only, ENOSPC is injected, no graph is authoritative, and domainReady/coreReady remain false. C06 must pass its new workflow and all existing workflows on its actual source before progress is verified.

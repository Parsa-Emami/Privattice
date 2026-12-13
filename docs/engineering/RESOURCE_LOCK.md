# Resource lock and reproducible source builds

C02 pins the web/runtime toolchain and records source-build routes. C03 introduces the local Go health engine using only the Go standard library; it does not add external Go modules, providers or container images.

## Current pins

| Component | Exact pin | Role | License |
|---|---:|---|---|
| Node.js | Exact version in toolchain-lock.json | Web shell and local supervisor; Node 24 LTS line | MIT |
| npm | Exact bundled version in toolchain-lock.json | Package manager | Artistic-2.0 |
| Go | 1.27.5 | Local engine compiler | BSD-3-Clause |
| Go bootstrap | 1.26.12 | Only needed to build Go 1.27.5 from source | BSD-3-Clause |
| TypeScript | 7.0.2 | Web type checking | Apache-2.0 |
| Vite | 8.3.4 | Web build | MIT |

The exact binary/source URLs and SHA-256 values are in toolchain-lock.json. The npm package-lock contains exact transitive versions, registry URLs, SHA-512 integrity values and license metadata for all 70 locked packages. C03's Go module has no external requirements; go.mod and the intentionally empty go.sum record that boundary.

## Reproduce the local setup

Use the exact Node.js/npm and Go versions in .nvmrc, package.json and .go-version:

@@FENCE@@sh
npm ci --ignore-scripts
npm run setup -- --skip-install
npm run verify:resources
npm run verify:c03-fixtures
go mod verify
go test ./...
npm test
@@FENCE@@

npm run setup builds the web workspace and cmd/privattice into ignored dist/engine output. npm start supervises the Go process and Node web server. No external provider is required. The engine currently implements health metadata only; domain execution and durable storage are future tasks.

## Verify official Linux artifacts

CI reads Go and Node.js versions, URLs and SHA-256 values from this resource lock. It downloads and verifies both binary and source archives, extracts Go, then probes:

@@FENCE@@sh
node --version
npm --version
go version
node scripts/verify-resources.mjs --probe --artifacts-dir <artifact-directory>
@@FENCE@@

The resource validator also checks package-lock consistency, all npm SHA-512 values and SPDX identifiers, C01/C02 fixture hashes, source URLs, source-build instructions and the explicit absence of mandatory external providers/images/grammars/rulesets/datasets.

## Build Go 1.27.5 from source

The upstream source-build rule requires a bootstrap Go compiler at least 1.24.6 and earlier than 1.27. C02 pins Go 1.26.12 as the bootstrap compiler.

@@FENCE@@sh
curl --fail --location --output go1.26.12.linux-amd64.tar.gz https://go.dev/dl/go1.26.12.linux-amd64.tar.gz
echo '625e6b3f7170876645a980a9c5813c1bba8b3182ba2d06f002b8dcbb599b9f1f  go1.26.12.linux-amd64.tar.gz' | sha256sum --check
mkdir -p /opt
tar -C /opt -xzf go1.26.12.linux-amd64.tar.gz

curl --fail --location --output go1.27.5.src.tar.gz https://go.dev/dl/go1.27.5.src.tar.gz
echo '72b8bac669666b1a72706f0703babf8936f316183afd4cdc479adb2a59b34779  go1.27.5.src.tar.gz' | sha256sum --check
tar -xzf go1.27.5.src.tar.gz
cd go
GOROOT_BOOTSTRAP=/opt/go ./src/make.bash
@@FENCE@@

Official source-build documentation: https://go.dev/doc/install/source

## Build Node.js from source

The optional source-build commands and checksums are versioned in toolchain-lock.json. Use that record as the single source of truth; do not copy an old version or checksum from this guide.

## Security freshness gate

C02 toolchain/security acceptance is VERIFIED. Node.js 24.24.0 is the official 2026-12-09 HIGH-severity 24.x security release. Its immutable release-tag changelog identifies the release and the official distribution index marks it security=true and LTS=Krypton. The PGP-signed SHASUMS manifest was verified against the pinned Node.js release-key ring; CI independently downloaded and SHA-256-verified the Linux binary and source archive and probed Node v24.24.0/npm 11.21.3 and Go 1.27.5.

The updater is scripts/update-node-security-pin.mjs. The advisory is an advance notice and may not be updated immediately. The updater checks the official Node.js 24 changelog, confirms the exact release against the immutable release-tag changelog, requires security=true and LTS=Krypton in the official distribution index, and verifies the signed checksum manifest against the pinned Node.js release keys. It updates the .nvmrc, package metadata, lockfile, toolchain lock, runtime requirements and notices together. The synchronized 24.24.0 pin passed artifact, runtime, regression and strict-security CI; evidence is recorded in docs/evidence/C02.json.

The required resource-lock workflow is fail-closed. It records discovery and strict-gate outcomes, completes independent regression/artifact/runtime probes, then fails the required workflow status if the upstream security patch is still pending or a verified patch has not yet been applied to the repository pins. A green warning-only workflow is not acceptance evidence.

Advisory: https://nodejs.org/en/blog/vulnerability/december-2026-security-releases

## Explicit non-dependencies

- No provider daemon or paid/cloud account.
- No mandatory container image.
- No downloaded grammar, rule pack or dataset.
- The optional report importer is not selected and must never become a required core dependency.
- C03 introduces no third-party Go module.
- The 2 vCPU / 2048 MiB RAM / 10 GiB free-disk target remains unmeasured and must be verified at C28. Full product support and restart/restore are not certified by C03.

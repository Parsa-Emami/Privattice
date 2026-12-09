# Resource lock and reproducible source builds

C02 pins the web/runtime toolchain and records source-build routes. It does not claim that the Go product engine exists yet; engine implementation starts at C03.

## Current pins

| Component | Exact pin | Role | License |
|---|---:|---|---|
| Node.js | 24.23.0 | Current web shell and CI | MIT |
| npm | 11.21.3 | Bundled with Node.js 24.23.0 | Artistic-2.0 |
| Go | 1.27.5 | Pinned compiler for the planned engine | BSD-3-Clause |
| Go bootstrap | 1.26.12 | Only needed to build Go 1.27.5 from source | BSD-3-Clause |
| TypeScript | 7.0.2 | Web type checking | Apache-2.0 |
| Vite | 8.3.4 | Web build | MIT |

The exact binary/source URLs and SHA-256 values are in toolchain-lock.json. The npm package-lock contains exact transitive versions, registry URLs, SHA-512 integrity values and license metadata for all 70 locked packages.

## Reproduce the web build

Use Node.js 24.23.0 and its bundled npm 11.21.3:

```sh
npm ci --ignore-scripts
npm run verify:resources
npm run build
npm test
```

The web shell does not execute the Go engine. Go is pinned now so the upcoming engine work uses a reproducible compiler from its first implementation.

## Verify official Linux artifacts

CI downloads the Go 1.27.5 Linux/amd64 archive and the Node.js 24.23.0 Linux/x64 archive from their official release hosts. It compares each downloaded byte stream with the pinned SHA-256 value, extracts Go, then probes:

```sh
node --version
npm --version
go version
node scripts/verify-resources.mjs --probe --artifacts-dir <artifact-directory>
```

The resource validator also checks package-lock consistency, all npm SHA-512 values and SPDX identifiers, C01/C02 fixture hashes, source URLs, source-build instructions and the explicit absence of mandatory external providers/images/grammars/rulesets/datasets.

## Build Go 1.27.5 from source

The upstream source-build rule requires a bootstrap Go compiler at least 1.24.6 and earlier than 1.27. C02 pins Go 1.26.12 as the bootstrap compiler.

```sh
curl --fail --location --output go1.26.12.linux-amd64.tar.gz https://go.dev/dl/go1.26.12.linux-amd64.tar.gz
echo '625e6b3f7170876645a980a9c5813c1bba8b3182ba2d06f002b8dcbb599b9f1f  go1.26.12.linux-amd64.tar.gz' | sha256sum --check
mkdir -p /opt
tar -C /opt -xzf go1.26.12.linux-amd64.tar.gz

curl --fail --location --output go1.27.5.src.tar.gz https://go.dev/dl/go1.27.5.src.tar.gz
echo '72b8bac669666b1a72706f0703babf8936f316183afd4cdc479adb2a59b34779  go1.27.5.src.tar.gz' | sha256sum --check
tar -xzf go1.27.5.src.tar.gz
cd go
GOROOT_BOOTSTRAP=/opt/go ./src/make.bash
```

Official source-build documentation: https://go.dev/doc/install/source

## Build Node.js 24.23.0 from source

This is an optional toolchain rebuild route, not a requirement for ordinary Privattice development.

```sh
curl --fail --location --output node-v24.23.0.tar.gz https://nodejs.org/dist/v24.23.0/node-v24.23.0.tar.gz
echo '5b45260afda3f73fa69f312ad0dc832884b8ee19b4c2197a84f495db785ad71e  node-v24.23.0.tar.gz' | sha256sum --check
tar -xzf node-v24.23.0.tar.gz
cd node-v24.23.0
./configure
make -j4
```

Official build instructions: https://github.com/nodejs/node/blob/v24.23.0/BUILDING.md

## Security freshness gate

Node.js 24.23.0 is the latest v24 release available in the official release records at the C02 review time and includes npm 11.21.3. However, the Node.js project announced a HIGH-severity security release for the 24.x line on or shortly after 2026-12-09.

Until the patched v24 release is published, update the exact Node version, bundled npm version, binary/source SHA-256 values, .nvmrc, package.json, package-lock root engine, runtime requirements, notices and CI downloads together. Then run:

```sh
npm run verify:resources -- --strict-security
```

The command intentionally exits with code 2 while the official security patch is pending. C02 must remain blocked until it exits successfully. Do not use the current temporary pin as a production security-current assertion.

Advisory: https://nodejs.org/en/blog/vulnerability/december-2026-security-releases

## Explicit non-dependencies

- No provider daemon or paid/cloud account.
- No mandatory container image.
- No downloaded grammar, rule pack or dataset.
- The optional report importer is not selected and must never become a required core dependency.
- No Go module dependency is introduced before the engine exists; later modules must be pinned in go.mod/go.sum and checked with go mod verify.

The 2 vCPU / 2048 MiB RAM / 10 GiB free-disk target remains unmeasured and must be verified at C28. Full product support and restart/restore are not certified by C02.

# Privattice

[![Source](https://github.com/Parsa-Emami/Privattice/actions/workflows/contracts.yml/badge.svg?branch=main)](https://github.com/Parsa-Emami/Privattice/actions/workflows/contracts.yml?query=branch%3Amain) [![Plan](https://github.com/Parsa-Emami/Privattice/actions/workflows/plan.yml/badge.svg?branch=main)](https://github.com/Parsa-Emami/Privattice/actions/workflows/plan.yml?query=branch%3Amain) [![Web](https://github.com/Parsa-Emami/Privattice/actions/workflows/web.yml/badge.svg?branch=main)](https://github.com/Parsa-Emami/Privattice/actions/workflows/web.yml?query=branch%3Amain)

[CI source integrity and dependency updates](docs/engineering/CI_SOURCE_INTEGRITY.md)

Open-source local-first web application under [Apache-2.0](LICENSE). **Current implementation: web foundation plus a supervised loopback Go engine with strict v1 snapshot validation and C05 Linux-only local durable snapshot commits. Graph analysis, path queries, simulation and remediation remain pending.**

## Clone and run the local workspace

Prerequisites: Git, Node.js 24.24.0/npm 11.21.3 and Go 1.27.5. Exact versions and source-build alternatives are documented in the resource lock.

```sh
git clone https://github.com/Parsa-Emami/Privattice.git
cd Privattice
npm run setup
npm start
```

Open http://127.0.0.1:4303. Setup builds the React workspace and the standard-library-only Go engine. Start supervises both processes and shuts them down together; no second terminal is required. The browser reads typed health/meta through a same-origin API. It can validate a selected snapshot and explicitly save it to the local Linux file store through a separate same-origin POST. The store uses immutable content-addressed bytes, an atomic manifest and stable tenant-scoped operation IDs. No graph projection is created; path analysis, simulation and remediation remain pending and domainReady remains false. [Clone guide](docs/engineering/CLONE_TO_RUN.md).

## Full product endpoint

Import synthetic access snapshot -> bounded path query -> inspect provenance -> simulate removing edge -> rebuild graph -> verify identical source hash.

[C30](plans/commits/C30.md) proves the first locally usable supported product from a clean clone, including restart/restore. [C40](plans/commits/C40.md) proves complete published OSS v1. These are future evidence gates, not current engine capability claims. [Runtime resources](ops/runtime-requirements.json).

## Implement the next commit

```sh
npm run plan -- status
npm run plan -- next
npm run plan -- show C05
npm run check
```

Each [work card](plans/COMMIT_ROADMAP.md) specifies paths, actions, resources, fixtures, acceptance, negative tests, command availability and rollback. [AGENTS.md](AGENTS.md) and [execution contract](docs/agents/EXECUTION_CONTRACT.md) let an agent resume from this repository alone. [فارسی](docs/ROADMAP_FA.md).

[Open-source contract](OPEN_SOURCE.md) · [Contributing](CONTRIBUTING.md) · [Third-party inventory](THIRD_PARTY_NOTICES.md) · [Definition of done](docs/release/DEFINITION_OF_DONE.md) · [Security](SECURITY.md). No DB schema, migration, .env or Dockerfile changes are authorized.

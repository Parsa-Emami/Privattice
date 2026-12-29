# Privattice

[![Source](https://github.com/Parsa-Emami/Privattice/actions/workflows/contracts.yml/badge.svg?branch=main)](https://github.com/Parsa-Emami/Privattice/actions/workflows/contracts.yml?query=branch%3Amain) [![Plan](https://github.com/Parsa-Emami/Privattice/actions/workflows/plan.yml/badge.svg?branch=main)](https://github.com/Parsa-Emami/Privattice/actions/workflows/plan.yml?query=branch%3Amain) [![Web](https://github.com/Parsa-Emami/Privattice/actions/workflows/web.yml/badge.svg?branch=main)](https://github.com/Parsa-Emami/Privattice/actions/workflows/web.yml?query=branch%3Amain)

[CI source integrity and dependency updates](docs/engineering/CI_SOURCE_INTEGRITY.md)

Open-source local-first web application under [Apache-2.0](LICENSE). **Local-first inventory access-path analysis preview.** The implemented Linux amd64 runtime supports durable inventory, graph/provenance, bounded path queries, heuristic ranking, simulation, private and redacted reports, restart, and local owner authentication. C30 clean-clone, C32 local network, and C33 accessibility/compatibility evidence are recorded; see the [C34 public guide and reporting evidence](docs/evidence/C34.json) and [official phase status](plans/progress.json). Published OSS v1 remains a separate gate.

## Clone and run the local workspace

Prerequisites: Git, Node.js 24.24.0/npm 11.21.3 and Go 1.27.5. Exact versions and source-build alternatives are documented in the resource lock.

```sh
git clone https://github.com/Parsa-Emami/Privattice.git
cd Privattice
npm run setup
npm start
```

Open http://127.0.0.1:4303. Setup builds the React workspace and the standard-library-only Go engine. Start supervises both processes and shuts them down together; no second terminal is required. The default startup is synthetic-only demo; for real inventory use the explicitly configured local-private profile. Start with the [user guide](docs/release/USER_GUIDE.md), including a licensed synthetic walkthrough, owner setup, keyboard/table interaction, limits, privacy, and recovery. [Clone guide](docs/engineering/CLONE_TO_RUN.md).

## Full product endpoint

Import synthetic access snapshot -> bounded path query -> inspect provenance -> simulate removing edge -> rebuild graph -> verify identical source hash.

[C30 observed clean-clone evidence](docs/evidence/C30.json) records the local workflow and restart. [C28 measurements](docs/evidence/C28.json) cover the constrained engine/proxy. [C40](plans/commits/C40.md) remains the published OSS v1 gate; no published v1 or remote deployment is claimed. [Runtime resources](ops/runtime-requirements.json).

## Implement the next commit

```sh
npm run plan -- status
npm run plan -- next
npm run check
```

Each [work card](plans/COMMIT_ROADMAP.md) specifies paths, actions, resources, fixtures, acceptance, negative tests, command availability and rollback. [AGENTS.md](AGENTS.md) and [execution contract](docs/agents/EXECUTION_CONTRACT.md) let an agent resume from this repository alone. [فارسی](docs/ROADMAP_FA.md).

[Local privacy and service policy](docs/release/SERVICE_POLICY.md) · [Maintenance policy](docs/release/MAINTENANCE.md) · [Open-source contract](OPEN_SOURCE.md) · [Contributing](CONTRIBUTING.md) · [Third-party inventory](THIRD_PARTY_NOTICES.md) · [Definition of done](docs/release/DEFINITION_OF_DONE.md) · [Security](SECURITY.md). No DB schema, migration, .env or Dockerfile changes are authorized.

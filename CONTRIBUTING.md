# Contributing to Privattice

Read [OPEN_SOURCE.md](OPEN_SOURCE.md), [AGENTS.md](AGENTS.md), [roadmap](plans/COMMIT_ROADMAP.md) and the [user guide](docs/release/USER_GUIDE.md). Linux amd64 is the measured target. Follow [pinned setup](docs/engineering/CLONE_TO_RUN.md) and [source builds](docs/engineering/RESOURCE_LOCK.md); use synthetic fixtures only.

1. Fork or create a focused branch from main. Run `npm run plan -- next` and inspect the exact task card and prerequisite evidence.
2. Implement a real dependency-ready change with positive and negative regressions. Keep domain, storage, transport and UI separate. Preserve existing data formats; no unauthorized DB schema, migration, .env or Dockerfile changes.
3. Run `npm run check`, `npm run test:engine:ci` on Linux, `npm run test:browser` for UI changes and `npm run test:clone` for setup/acceptance changes. Browser prerequisites: `npx --no-install playwright install --with-deps chromium`. Full-history compatibility and package changes also run `npm run test:compatibility`, `npm run package:full`, and `npm run test:package` as applicable.
4. Record exact source/fixture identities, tool versions, observed command exits, negative cases, limitations and evidence. Never fabricate success, disable tests or claim release readiness based on mock or shell tests.
5. Preserve Apache-2.0, upstream attribution, source-build instructions and [DCO](DCO.md). Sign off focused Conventional Commits with `git commit -s`. Never include private data, secrets, customer records, credentials, unlicensed fixtures or compiled artifacts in source commits.
6. Open a focused PR with purpose, expected behavior, actual tests, relevant screenshots using synthetic data, rollback and blockers. Do not merge or publish a release before exact-head acceptance.

Non-sensitive bug reports go to [Issues](https://github.com/Parsa-Emami/Privattice/issues). For vulnerabilities follow [SECURITY.md](SECURITY.md); no public vulnerability details. No response SLA is promised.

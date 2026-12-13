# Continue Privattice

Current: local web workspace plus supervised Go health engine. Domain workflow and full product usability remain pending.

Install the exact versions pinned in .nvmrc and .go-version, then:

```sh
npm run setup
npm start
```

Open http://127.0.0.1:4303. The Go engine exposes health metadata only; domainReady remains false. Read docs/engineering/CLONE_TO_RUN.md for prerequisites and current capability limits.

For implementation read AGENTS.md, docs/agents/EXECUTION_CONTRACT.md and ROADMAP.md, then use:

```sh
npm run validate:plan
npm run plan -- status
npm run plan -- next
```

C30 is the first full local usability gate and C40 the complete OSS v1 gate. Each task requires its own source-bound evidence. Do not run historical bootstrap or modify protected files.

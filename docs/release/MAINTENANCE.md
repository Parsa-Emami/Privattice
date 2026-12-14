# Maintenance and dependency policy — C38

Status: candidate operational policy for Privattice local-first preview. It does not grant publication authority or promise a supported release lifetime, security response deadline or commercial SLA.

## Supported baseline

Use only the measured Linux amd64 local profile, one trusted OS account and numeric loopback. Source builds pin Node 24.24.0, npm 11.21.3 and Go 1.27.5; consult the [machine-readable toolchain lock](../engineering/toolchain-lock.json) rather than floating versions. Chromium is the automated browser target. The engine/proxy resource measurement used 2 vCPU / 2048 MiB RAM / at least 10 GiB free disk; it does not cover worst-case graph topology or whole-browser RSS. No external provider daemon is required. Unsupported profiles and dependencies fail closed rather than falling back to a hosted service.

## Change and dependency process

1. Review vulnerability/dependency notices when available and before release. No guaranteed monitoring cadence or response time is claimed.
2. Scope each update to a reviewed change. Verify official source, exact versions, checksums, license compatibility, lockfiles and provenance. No unknown or restricted required component, floating runtime/action pin, unreviewed lifecycle script or untrusted download. Keep [third-party notices](../../THIRD_PARTY_NOTICES.md), [resource lock](../engineering/RESOURCE_LOCK.md) and packaged SBOM consistent.
3. Review the exact commit and run plan, reference, resources, uncached engine, browser, clean-clone, compatibility, package and signed-candidate recovery checks as applicable. Do not bypass required CI, protected files, bounds, privacy or data integrity gates. Record actual source identity and observed results; a previous green run cannot certify a changed tree.
4. Review regressions before ordered merges. Preserve the previous verified executable, latest accepted data, and release revision floor. Candidate production signing requires independently established signer trust; test-only keys are not production trust. No publication without maintainer authorization.
5. Document known limitations, unresolved vulnerabilities and incompatible changes; block release if a required safety, license, recovery or trust condition fails. No promise of indefinite support for old versions.

See [CI source integrity](../engineering/CI_SOURCE_INTEGRITY.md), [artifact verification](ARTIFACTS.md) and [release gates](../../plans/release-gates.json).

## Operator maintenance

Before an update or offline retention, stop both listeners and close workspace tabs. Preserve the full stopped root and separate owner policy as described in [service policy](SERVICE_POLICY.md). Keep protected copies outside served assets and verify hashes. Check free disk, supported filesystem, permissions, current accepted receipt, toolchain and credential expiry. Exercise the candidate first against synthetic data in an isolated root. Do not deliberately crash a real private store or fill the user's disk.

For source-built installations:

```sh
npm run validate:plan
npm run test:engine
npm run test:engine:ci
npm run test:browser
npm run test:clone
npm run test:compatibility
npm run doctor
```

Use a full-history checkout and the locked prerequisites. Full packages and candidate signing use [ARTIFACTS.md](ARTIFACTS.md). An extracted package needs the pinned Node runtime but not Go/npm compilation. Verify independent trust and exact authorized revision before extraction; do not obtain trust solely from the archive.

On a runtime failure, stop other writers, preserve bytes, reopen with a compatible reader and compare inventory history/receipts. On uncertain ACK retry the identical operation only after checking the state; a bounded error remains an error. On disk/quota failure do not retry indefinitely or delete authoritative bytes manually. For confirmed retirement, follow the exact offline plan procedure. On incompatibility, retain the newer reader and repair forward; executable-only rollback is allowed only with demonstrated compatibility and must preserve the latest accepted data and revision floor. No automatic downgrade or stale backup overwrite. Independent backup restore, power-loss recovery beyond tested process crashes, network filesystem behavior, secure erase and measured RPO/RTO are not certified.

## Verification obligations and maintenance records

C38 acceptance requires the policy and real engine regressions for process kill at object/manifest publication boundaries, lost ACK replay, disk/quota rejection, retention interruption, expired source/replay, restart and graph non-authority. The mandatory existing C10/C24 tests are retained; C38 fixtures and tests add policy-specific coverage. Run the exact-source suite; the test list is not evidence of a pass.

Record changes, exact source identity, tools, relevant platform/hardware, licensed fixture hashes, command exits, observed recovery and limitations in [C38 evidence](../evidence/C38.json). C34 private reporting, C35 production signing trust, C36 independent onboarding and C37 acceptance remain prerequisites; no SLA or release readiness inferred. See [security policy](../../SECURITY.md) for reporting and [service policy](SERVICE_POLICY.md) for data handling.

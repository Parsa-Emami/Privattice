# C37 — Acceptance blocker resolution

Status: targeted remediation candidate; C36 dependency and exact-source rerun remain open. No independent human feedback is claimed.

## Observed incident C37-01

- Source: C36 head 0288a223c4d4fbc71f1b3542c461247318100bf3, CI checkout 2574579e0fcc688bbfe5dd42e46831ea584cd261.
- GitHub Actions [run 49237297150](https://github.com/Parsa-Emami/Privattice/actions/runs/49237297150), independent-onboarding job 151475122379. Standard web verify passed (75 Node, 15 browser); independent clean run failed in invalid input after setup, doctor, demo and owner. Full observed JSON retained in C36 evidence.
- Source inspection: importer.Process first invokes contracts.Process; an inventory with missing provenance and a dangling endpoint is semantically rejected before strict column parsing. Direct storage admission separately rejects the missing required column. The former C36 guide expected the latter code in the browser. Prior logs only identify the failing stage, not the exact assertion; this diagnosis requires a fresh run.
- Fix on C36 dependency branch: assert both semantic errors in browser; assert strict commit HTTP 400 and IMPORT_REQUIRED_COLUMN directly; check no Save, malformed input and rejection again after restart. Correct public guide and fixture expectations. No production validation, graph or storage checks relaxed.
- C37 regression: pin identical synthetic positive/negative/analysis fixtures, exercise actual importer and real file store, test explicit errors and byte-equal manifest plus preserved accepted digest after reopening. Mandatory uncached engine test discovery includes both new tests.

## Recheck matrix

| Scope | Evidence required | Status |
| --- | --- | --- |
| C30 core clone/restart | real engine/browser/clone | rerun pending |
| C33 compatible update | previous real source to candidate | rerun pending |
| C35 signed candidate upgrade | actual install/rollback and independent trust scope | rerun pending; production trust still blocked |
| C36 independent guide | exact-source fresh runner, all steps and explicit rejection codes | rerun pending |
| C37 remediation | actual engine regressions, plan, and affected workflows | pending |

C34 private reporting and C35 production signing identity are external acceptance blockers, not resolved by this code. C37 cannot be verified until C36 is verified. Keep unresolved blockers visible and do not claim independent customer feedback, release readiness or publication.

See [C36 observed failure](../evidence/C36.json), [C37 evidence](../evidence/C37.json) and [public guide](../release/USER_GUIDE.md).

## C37-02 — intermittent shutdown observation

Web run 49247819038 job 151510079208 passed 14/15 browser tests; the 360px C33 workflow observed a valid degraded diagnostic response (web ready, engine/storage/identity not ready) where the test required an unavailable diagnostics endpoint after both listeners stopped. The existing shutdown helper incorrectly treated any HTTP error or timeout as proof of listener closure. The new shared probe requires three consecutive ECONNREFUSED observations on both loopback TCP ports; timeouts and resets are inconclusive. The real listener regression accepts no mocked health response, and the original browser outage, lock, restart and manifest assertions remain unchanged. The exact historical timing cause is not proven. Full rerun required.

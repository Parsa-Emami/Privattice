# C36 — Independent clone-to-value

Status: implementation candidate; dependency acceptance and execution pending. No human contributor study, measured effort, or release acceptance is claimed.

## Reproduction

On supported Linux amd64 with the exact pinned Node/npm and Go, Git, Python 3 and Chromium prerequisites, run:

```sh
npm run test:clone -- --guide-only --output /tmp/c36-onboarding.json
```

For an isolated CI runner only, append `--install-browser-deps`. The separate web-foundation job starts without project dependencies, makes a real non-local Git clone of the tested candidate, checks its tree, uses fresh npm/Go caches and a fresh HOME, then follows the public [user guide](../release/USER_GUIDE.md): setup, doctor, demo, private owner CLI, import, analysis, provenance, simulation, both exports, rebuild, actual outage, restart and durable receipt comparison. Test-only read-only API and filesystem observations check that the UI has not altered authoritative data. The positive/negative inputs are the exact guide fixtures, pinned under C36 with Apache-2.0 provenance.

Evidence contains stage durations, command exits, toolchain, source/tree/guide and fixture hashes, failure stages, browser observations and storage/report hashes. No credentials, raw private reports or customer data are logged. Timings are automated elapsed time, not human effort; compiler/browser provisioning is a harness prerequisite. A fresh OS install and other platforms are not certified.

## Observations

The initial exact-source run (GitHub Actions 49237297150, job 151475122379) cloned, installed, passed doctor, launched demo and private owner, and then failed at the invalid-input browser stage. Total automated elapsed 53,979 ms; setup 14,418 ms; browser provisioning 21,367 ms. These are observations of a failed run, not successful onboarding time. Source inspection identifies the validation/commit error-code mismatch; the corrected test checks both endpoints separately and repeats rejection after restart. Exact-source rerun required. C34 reporting and C35 production signing trust remain blocking dependencies, so an automated technical pass alone cannot certify C36. See [acceptance evidence](../evidence/C36.json).

## Subsequent clean-runner failures and remediation

Runs 49244064798, 49244219497 and 49245304856 all failed the independent browser command without a browser observation. Their full structured output is retained in C36 evidence. The simulation UI is a sibling of the path panel within Graph projection; the earlier independent locator incorrectly searched inside the path panel. This is a confirmed locator defect, not proof of the exact historical failing assertion. The corrected test scopes simulation to the graph, bounds navigation/actions/downloads, atomically checkpoints each active stage and completed step before cleanup, preserves failure state, and records child exit/signal/error without raw private data. Existing acceptance assertions remain mandatory. Exact-source rerun required.

## Synchronized candidate

C34 was independently verified and merged. C35 implementation is on main, but release acceptance remains blocked. This branch refreshes the source-based, no-paid-service C36 rehearsal on that base without modifying release gates. Historical test results above do not certify the synchronized candidate. An automated isolated-clone run is not independent human usability evidence.

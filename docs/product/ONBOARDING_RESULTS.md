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

No C36 run has been observed at this commit. Collect the CI JSON before changing the evidence status. C34 reporting and C35 production signing trust remain blocking dependencies, so an automated technical pass alone cannot certify C36. See [acceptance evidence](../evidence/C36.json).

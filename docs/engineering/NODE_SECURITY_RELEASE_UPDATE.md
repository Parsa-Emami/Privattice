# Node.js security release pin update

This runbook covers only the external Node.js 24.x security-release dependency for Privattice C02.

## Trust inputs

- Security advisory: https://nodejs.org/en/blog/vulnerability/december-2026-security-releases
- Official distribution index: https://nodejs.org/dist/index.json
- Release-signing keys: https://github.com/nodejs/release-keys
- Pinned release-key commit: 481637f813e912c4aa3622d7964ab426c97b8e8d

The updater verifies the release checksum manifest with gpgv and the pinned active Node.js release keyring. It does not trust a version string, unsigned checksum, third-party mirror or manually supplied digest.

## Check for the patch

    git clone https://github.com/nodejs/release-keys.git /tmp/nodejs-release-keys
    git -C /tmp/nodejs-release-keys checkout 481637f813e912c4aa3622d7964ab426c97b8e8d
    node scripts/update-node-security-pin.mjs --check --keyring /tmp/nodejs-release-keys/gpg-only-active-keys/pubring.kbx

Exit codes from `--check`:
- 0: no newer patched Node 24 release is listed than the currently pinned version. This alone does not prove the pin is safe; the resource lock's strict security state is authoritative.
- 3: a newer release is listed and its official release metadata and signed checksums verify; apply the synchronized pin update before C02 acceptance.
- 1: source, signature, release metadata or checksum verification failed closed.

The required `resource-lock` workflow captures this result and the strict-security result, completes independent artifact/runtime checks, and then fails its final acceptance step if a release update is required or the current pin remains blocked. It must not turn a pending HIGH-severity release into a successful warning-only check.

## Apply the synchronized pin update

When the check returns 3:

    node scripts/update-node-security-pin.mjs --apply --keyring /tmp/nodejs-release-keys/gpg-only-active-keys/pubring.kbx
    npm ci --ignore-scripts
    npm run verify:resources -- --strict-security
    npm test
    npm run build
    npm run test:browser
    npm run test:clone
    npm run package:web

The updater changes the exact Node/npm pins, binary and source SHA-256 values, package engine range, npm lock root, runtime requirements and third-party notices. It records the verified release signer fingerprint. It deliberately leaves C02 at pending runtime probe and does not update progress to verified.

The resource CI then independently downloads and hashes both Node artifacts, checks Go binary/source artifacts, probes Node/npm/Go, and runs the complete existing C02 regression suite. Only after all required checks pass should the C02 evidence be refreshed and PR #14 be considered for merge.


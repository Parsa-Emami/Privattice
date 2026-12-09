# Node.js security release pin update

This runbook covers the external Node.js 24.x security-release dependency for Privattice C02.

## Trust inputs

- Security advisory: https://nodejs.org/en/blog/vulnerability/december-2026-security-releases
- Official immutable release changelog: https://raw.githubusercontent.com/nodejs/node/v24.24.0/doc/changelogs/CHANGELOG_V24.md
- Official release tag and GitHub signature status: https://github.com/nodejs/node/releases/tag/v24.24.0
- Official distribution index: https://nodejs.org/dist/index.json
- Signed checksum manifest: https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.asc
- Release-signing keys: https://github.com/nodejs/release-keys
- Pinned release-key commit: 481637f813e912c4aa3622d7964ab426c97b8e8d

The December 9 advisory is an advance notice and may not be edited immediately when the release is published. The updater therefore checks the official Node.js v24 changelog on the main branch for a newer stable HIGH-severity security release, then independently fetches the same changelog from the immutable release tag. It verifies the release date, version, HIGH severity and security-release designation match, requires GitHub to show a verified signature for the exact release tag, requires the official distribution index to mark that version security=true and LTS=Krypton, and verifies the PGP-signed SHASUMS256 manifest with gpgv against the pinned active Node.js release keyring. Both Linux x64 and source archive SHA-256 records are mandatory. An unverified tag, mutable/third-party source, unsigned checksum, wrong line, old release, or missing artifact remains a hard failure.

The distribution index's date field can reflect the artifact build date rather than the later release publication date. The release window is therefore checked against the dated entry in the immutable release-tag changelog and the signed release tag; the distribution index is still required to mark the exact version security=true and LTS=Krypton.

## Check for the patch

    git clone https://github.com/nodejs/release-keys.git /tmp/nodejs-release-keys
    git -C /tmp/nodejs-release-keys checkout 481637f813e912c4aa3622d7964ab426c97b8e8d
    node scripts/update-node-security-pin.mjs --check --keyring /tmp/nodejs-release-keys/gpg-only-active-keys/pubring.kbx

Exit codes from \`--check\`:
- 0: no newer stable HIGH-severity v24 security release is published. This alone does not prove the pin is safe; the resource lock's strict security state is authoritative.
- 3: a newer release is published and its immutable changelog, signed GitHub tag and PGP-signed checksums verify; apply the synchronized pin update before C02 acceptance.
- 1: source, tag, signature, release metadata or checksum verification failed closed.

The required \`resource-lock\` workflow captures this result and the strict-security result, completes independent artifact/runtime checks, and then fails its final acceptance step if a release update is required or the current pin remains blocked. It must not turn a pending HIGH-severity release into a successful warning-only check.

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

The updater changes the exact Node/npm pins, binary and source SHA-256 values, package engine range, npm lock root, runtime requirements and third-party notices. It records the immutable changelog URL, release date, GitHub tag verification, release signer fingerprint and distribution-index date. It deliberately leaves C02 at pending runtime probe and does not update progress to verified.

The resource CI then independently downloads and hashes both Node artifacts, checks Go binary/source artifacts, probes Node/npm/Go, and runs the complete existing C02 regression suite. Only after all required checks pass should the C02 evidence be refreshed and PR #14 be considered for merge.

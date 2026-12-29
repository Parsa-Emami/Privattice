# C34/C35 maintainer acceptance runbook

This runbook enables actual owner-side checks. It is not an acceptance receipt. C34 was independently verified and merged in PR #48. The reporting checks below are retained for revalidation. C35 remains blocked until the owner signature and independent verification exist, even if every CI workflow passes.

## C34: confirm a private disclosure route

1. Sign in as repository owner, open [repository security settings](https://github.com/Parsa-Emami/Privattice/settings/security_analysis), and enable private vulnerability reporting if disabled.
2. From a separately authenticated account with normal reporter access, open [the private report form](https://github.com/Parsa-Emami/Privattice/security/advisories/new). Confirm that GitHub presents a functioning private submission form for this repository. Do not submit a fabricated vulnerability or expose real vulnerability details publicly.
3. Record only the date, reporter/owner confirmation, repository, route and observed result in a maintainer PR comment. Keep credentials, private reports and sensitive screenshots out of Git.
4. If unavailable, establish and verify a private alternative through an authenticated maintainer channel before changing SECURITY.md. A URL alone is not proof.

## C35A — inspect an unsigned candidate without a key

Use an independently reviewed checkout at the intended commit. Extract the unsigned GitHub artifact to an empty directory separate from that checkout. Do not run any code from the package. From the checkout, run

```sh
node scripts/inspect-release-candidate.mjs /absolute/package "$(git rev-parse HEAD)" "$(git rev-parse HEAD^{tree})"
```

The inspector reads four regular files, checks the package producer's exact evidence and checksum bytes, and measures the two archives twice. Unexpected entries, symbolic links, a different source or an inconsistent package fail with a nonzero exit. Keep output outside the package. A successful report leaves both `signature_verified` and `publication_authorized` false. It checks consistency only. It cannot identify a publisher or prove a build was reproducible. Preparation and detached verification each repeat the package checks. Never sign a previous run after a source change.

## C35: prepare and sign a real candidate

Use the supported Linux profile and a clean reviewed checkout of the **exact candidate SHA**. Confirm its tree and successful CI before building. Keep key custody offline; never put private keys, passphrases or credentials into Git, chat, CI logs or the package. No key is provisioned by this runbook.

1. On your trusted signing machine, provision an Ed25519 key using your approved encrypted key store or offline OpenSSL. For a new key only, example commands (OpenSSL prompts interactively for the passphrase):

```sh
umask 077
mkdir -m 700 "$HOME/privattice-release-trust"
openssl genpkey -algorithm ED25519 -aes-256-cbc -out "$HOME/privattice-release-trust/signer.pem"
openssl pkey -in "$HOME/privattice-release-trust/signer.pem" -pubout -out "$HOME/privattice-release-trust/public.pem"
openssl pkey -pubin -in "$HOME/privattice-release-trust/public.pem" -outform DER | openssl dgst -sha256
```

Use a fresh directory and never overwrite an existing production key. Record and authenticate the public SPKI fingerprint independently with the maintainer/reviewer; possession of a self-generated key alone does not establish project trust. Keep an encrypted recovery copy under owner control. For established trust use your existing key rather than generating another.

2. Build and test the actual candidate using [ARTIFACTS.md](ARTIFACTS.md), or download the `signing-candidate-<commit>` artifact from the successful runtime-engine run for the exact reviewed C35 head. Do not sign a historical artifact, an archive from a different head, or CI test-signature evidence. Independently obtain its exact Git commit/tree and authorize the candidate channel and prior revision floor. Outside the package, create an independent trust JSON with exactly these keys: public_key (absolute public PEM path), key_sha256 (64 lowercase hexadecimal characters), channel (candidate), source_commit (40 lowercase hexadecimal characters), source_tree (40 lowercase hexadecimal characters), last_accepted_revision (nonnegative safe integer; zero only for initial release). Do not derive trust from the untrusted archive. A candidate must be strictly newer than the accepted floor.

3. On a trusted build/review machine, prepare canonical manifest bytes **without a private key**. Choose a new output path; example revision 1 only if the floor is zero:

```sh
umask 077
set -C
node scripts/prepare-release-signing.mjs /absolute/package /absolute/trust/trust.json 1 24 > /absolute/trust/release.json
```

This read-only preparer validates the independent public key and fingerprint, candidate channel, exact source and package evidence, artifact hashes, revision and expiry (1–720 hours). It does not establish independent trust, sign, install, publish or mark any gate passed. Review the manifest, archive hashes and approved identity on the offline signing machine; transfer only the canonical bytes through a trusted channel.

4. On the offline signing machine, sign exactly the reviewed bytes. OpenSSL 3.x Ed25519 one-shot signing uses raw input; passphrase entry is interactive. Use new files in a protected directory:

```sh
openssl pkeyutl -sign -rawin -inkey /absolute/trust/signer.pem -in /absolute/trust/release.json -out /absolute/trust/release.sig.bin
openssl base64 -A -in /absolute/trust/release.sig.bin > /absolute/trust/release.sig
printf '\n' >> /absolute/trust/release.sig
```

Transfer the manifest and detached signature, not the private key, to the protected candidate package. Refuse to overwrite an existing release.json or release.sig; verify after copying. Never publish a partially signed bundle.

Keep the signed directory read-only during verification and installation. Its six regular files are `SHA256SUMS.txt`, `package-evidence.json`, `privattice-linux-amd64.tar.gz`, `privattice-source.tar.gz`, `release.json` and `release.sig`. Store reviewer notes and verification output elsewhere. The verifier checks this inventory before and after artifact validation and rereads the detached signature and manifest.

5. A reviewer using the independently authenticated public key, authorized exact commit/tree and revision floor runs:

```sh
npm run verify:release -- /absolute/package /absolute/reviewer/trust.json
```

Record the sanitized verification result (public fingerprint, channel, revision, commit/tree, artifact hashes and result), date and independent reviewer confirmation. Preserve the latest accepted revision in protected local state only after authorized acceptance. Repeat the required real install/upgrade/recovery acceptance on the supported profile; preserve newer durable inventory and retain the source-build alternative. No publication or stable channel is authorized here.

## Merge order

Keep the verified C34 evidence intact. Close the C35 external acceptance gate before advancing C36 → C37 → C38. Require all CI jobs and actual evidence, merge in that order, recheck main after each merge. Never substitute test-only signing, an unconfirmed reporting URL, a generated receipt, or green CI for independent trust. C39/C40 remain separate.

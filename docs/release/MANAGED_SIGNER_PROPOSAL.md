# Proposed C35 profile: owner-controlled managed signing

**PROPOSED — not accepted or enabled.** The existing offline path, C35 release
gate, repository permissions, and dependency order remain in force. This is an
optional maintainer path; neither Privattice nor its verifier depends on a
cloud account. This document does not authorize service enrollment, spending,
key creation, a signing operation, or publication.

## Control boundary

Use a signing-only Ed25519 key generated in a provider service that does not
export its private material. Separately identify the provider and tenant or
account, the immutable key identity (and version when applicable), the person
allowed to sign, and the independent reviewer. Verify that the provider
permits use by the actual owner and in the intended location before any
enrollment. Do not substitute a proxy identity or account. A provider’s
documentation or a test signature does not establish account eligibility,
key custody, or production trust.

Only an owner-authorized human signing role may sign, using a short-lived
session with MFA and access limited to the one key. Separate key-policy
administration from signing where feasible and record the separation reviewed.
CI may prepare and test the candidate, but gets neither signing credentials
nor permission to sign, including through federation. Retain provider audit
events for approvals, signing and policy changes. Treat loss of key access
as a recovery/rotation event: stop signing, independently authenticate the
replacement key and preserve the monotonic accepted revision; never lower
the floor to get a new signature accepted.

## Reference interoperability (not a live acceptance result)

[AWS KMS Ed25519](https://docs.aws.amazon.com/kms/latest/developerguide/symm-asymm-choose-key-spec.html)
is a compatible candidate **on paper**: use a provider-generated immutable key
ARN, key spec `ECC_NIST_EDWARDS25519`, usage `SIGN_VERIFY`, and origin
`AWS_KMS`. Confirm these values from the provider, along with account, region,
enabled state and the active policy. [AWS KMS data protection](https://docs.aws.amazon.com/kms/latest/developerguide/data-protection.html)
describes the non-export property; this is not a claim about verified
availability for any particular owner. Record provider eligibility and any
cost approval separately. Do not fall back to a private key file in CI.

1. Export the **public** key as SPKI DER ([AWS `GetPublicKey`](https://docs.aws.amazon.com/kms/latest/APIReference/API_GetPublicKey.html)) (or convert the SPKI to `public.pem`).
   The independent reviewer authenticates its SHA-256 fingerprint with the
   owner through a separate trusted channel. That reviewer also obtains the
   exact candidate commit, tree, approved channel and last accepted revision
   independently of the archive.
2. Follow [the owner runbook](OWNER_ACCEPTANCE.md#c35-prepare-and-sign-a-real-candidate)
   to prepare the same canonical `release.json`: exact artifact hashes,
   candidate channel, source identity, approved next revision and expiry.
   Record the manifest SHA-256 at review. Do not rewrite JSON, canonical
   newline or encoding after review.
3. In the approved owner session, submit the exact, unmodified bytes using
   `ED25519_SHA_512` and `MessageType=RAW`, as documented in
   [KMS Sign](https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html).
   Fail closed if the bytes exceed that API's 4,096-byte limit. Do not switch
   to a digest or Ed25519ph, truncate bytes, or reserialize the manifest.
   Confirm that the returned key ID is the exact approved ARN and the returned
   algorithm is the requested mode. The base64 signature must decode to 64
   bytes; save that base64 as `release.sig`, not the API response envelope.
4. Give only manifest and signature to the reviewer. With independently
   obtained trust, the reviewer runs the unchanged
   `npm run verify:release -- /absolute/package /absolute/reviewer/trust.json`
   on the exact candidate in protected storage. Do not proceed on provider
   success alone: require a successful existing offline verifier, and reject
   a modified manifest, wrong key, changed archive, expired revision and
   replay using separate throwaway copies. Run actual install, upgrade,
   compatible binary-only rollback and forward-recovery acceptance without
   discarding newer data.

## Evidence required before proposing gate acceptance

Record the exact commit and tree, candidate and manifest digests, public SPKI
fingerprint, channel, revision/floor, expiration, owner authorization, and
independent verification result. In the private review record preserve the
provider key identity, applicable access-policy review, approval time and
auditable signing event. Public evidence should omit account identifiers,
access tokens, sensitive operator data and full audit exports. Do not advance
the revision floor until authorized acceptance, and never save private key
material in the package, repository, CI, chat or evidence.

A real provider test must first use a separate disposable signing key and a
non-release fixture: verify the public key, plain Ed25519 raw-message
compatibility, signature format and least-privilege denial from CI. The
production key and independently reviewed candidate are separate later
steps. If an eligible provider account is unavailable, the fallback is an
owner-controlled non-exportable hardware signer with raw Ed25519 support,
subject to the same independent review and acceptance tests. C35 remains
blocked until the chosen profile is maintainer-approved and actual evidence
exists. No later phase may treat the profile proposal as completed evidence.

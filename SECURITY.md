# Security policy

## Supported scope

Privattice is an open-source preview; no published supported v1 or commercial SLA has been certified. The observed local scope is Linux amd64, numeric loopback, one trusted OS account and one tenant. Local-demo is synthetic only. Local-private requires an owner-only policy and dedicated storage; the engine authorizes protected routes per request. Public/remote service, shared/multi-user identity, active stolen-bearer replay resistance and arbitrary providers are not supported. Read [threat model](docs/security/THREAT_MODEL.md) and [local-private owner guide](docs/security/LOCAL_PRIVATE_OWNER.md).

## Report a suspected vulnerability privately

The private route is GitHub's **Security → Advisories → Report a vulnerability**, at [repository private vulnerability reporting](https://github.com/Parsa-Emami/Privattice/security/advisories/new). On 2026-12-15, the active private report form was confirmed open without submitting a test report. Repository settings were rechecked on 2026-12-20 and private reporting remained enabled. Report contents are not public; access is limited to the reporter and authorized maintainers. See [C34 acceptance evidence](docs/evidence/C34.json).

If the private form is unavailable, do not post the vulnerability publicly. Request a private contact through a content-free support issue (e.g. “Private security reporting channel unavailable”) without vulnerability details, affected private system information, reproduction payloads, credentials or personal data. Wait for a verified maintainer-provided private route before disclosing details. No private email address or guaranteed response time is promised.

Once a private channel is confirmed, include the affected commit/version, supported profile, sanitized description, impact, safe synthetic reproducer, expected/actual behavior, and any suggested fix. Do not test against third-party systems or submit real customer data. Keep disclosure coordinated; the maintainer determines remediation and publication timing. Do not commit exploit credentials or private evidence.

## Operating safely

Keep both listeners on loopback and data/policy outside served assets. Use owner-only files, rotate/revoke credentials, preserve the latest accepted storage and avoid unsupported downgrades. A graph path or simulation is not an authorization decision, an export checksum is not an authenticity signature, and pseudonymization is not guaranteed anonymity. No independent penetration test or absence-of-vulnerabilities claim is made.

For non-security bugs only, use [GitHub Issues](https://github.com/Parsa-Emami/Privattice/issues) and synthetic reproduction. [User guide](docs/release/USER_GUIDE.md) covers safe usage and recovery.

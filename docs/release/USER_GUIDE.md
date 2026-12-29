# Privattice user guide — local-first preview

Privattice explains potential access paths from an imported inventory, ranks returned paths heuristically, and simulates relationship removal without changing the source. It is **not an authorization enforcement point**. The durable inventory is authoritative; the graph is derived. This guide describes the implemented local candidate, not a published v1, security certification, or broad platform support claim. Consult [actual acceptance evidence](../evidence/C30.json), [resource measurement](../evidence/C28.json), [network acceptance](../evidence/C32.json), and [release gates](../../plans/release-gates.json). See [C34 acceptance evidence](../evidence/C34.json) and the [official phase status](../../plans/progress.json).

## 1. Install from source

Supported measured target: Linux amd64, one trusted OS account, loopback, Node.js 24.24.0 with npm 11.21.3, Go 1.27.5, Git, 2 CPU quota / 2 GiB RAM / at least 10 GiB free disk for the engine and web proxy. Chromium is the browser used in automated acceptance; other platforms and assistive technologies are not certified. A compiler and dependency download may require Internet access at build time; running the installed core does not require a cloud account, paid entitlement, public domain or provider daemon.

Install the exact toolchains from the official distributions, checking the locked checksums. See [resource lock](../engineering/RESOURCE_LOCK.md), [machine-readable pins](../engineering/toolchain-lock.json), and upstream [Go source build](https://go.dev/doc/install/source). The lock also supplies Node source-build instructions, versioned source archives and license metadata. Do not substitute a floating toolchain or install arbitrary provider software.

```sh
git clone https://github.com/Parsa-Emami/Privattice.git
cd Privattice
npm run setup
npm run doctor
npm start
```

Open http://127.0.0.1:4303 in your browser. The default launch is local-demo, suitable only for repository-authored synthetic data. Ctrl+C stops both listeners. Use a new explicit data root if running a separate session. Use `npm run setup -- --check` to diagnose prerequisites without building, and `npm run setup -- --skip-install` only when the exact dependencies are already installed. See [clone guide](../engineering/CLONE_TO_RUN.md). For the unsigned complete candidate archive, use [artifact instructions](ARTIFACTS.md), including both checksum verifications and the pinned external Node prerequisite; no Go compiler or npm install is necessary to launch the extracted runtime. Source-only and web-only archives are not complete installed products.

## 2. Create an isolated local-private practice workspace

Stop demo first. Run the following from the repository root in a private terminal. Use a new directory; do not reuse or convert a demo root. Keep data and credential policy outside the checkout and web assets. The generated practice tenant matches the synthetic fixture in section 3.

```sh
umask 077
work="$(mktemp -d "${TMPDIR:-/tmp}/privattice-guide.XXXXXX")"
node scripts/private-owner.mjs "$work/owner.json" tenant:demo
npm start -- --data-dir "$work/data" --private-auth-file "$work/owner.json"
```

The owner script prints a random credential once and creates a 0600 policy file with a digest, tenant and 12-hour expiry. Copy the credential only into the **Local owner credential** field and choose **Unlock workspace**. Never put it in a command argument, URL, issue, screenshot, log or Git commit. Browser Lock workspace clears protected tab state but does not revoke a still-valid credential. To rotate, create a new policy file for the same tenant, then atomically rename over the existing policy; do not move data. Close tabs after use. Expired, revoked or missing credentials fail closed on subsequent protected requests. See [local owner documentation](../security/LOCAL_PRIVATE_OWNER.md) and [threat model](../security/THREAT_MODEL.md). This is a single-owner, single-tenant local profile, not SSO, shared access, a public service, or resistance to theft of an active bearer token. Do not expose either listener or enable remote TLS ingress.

## 3. First reference workflow

Use the licensed [positive fixture](../../tests/fixtures/privattice/C34/snapshot-positive.json) and [invalid fixture](../../tests/fixtures/privattice/C34/snapshot-invalid.json). They contain synthetic data only. For keyboard interaction use Tab to reach controls and Enter or Space to activate buttons; use the keyboard table and evidence links. File selection uses the native file picker.

1. Under Runtime diagnostics, select **Refresh diagnostics**. Web shell, engine, authoritative storage and local identity policy should be ready. External providers are not required. Runtime readiness is not release acceptance.
2. Select the invalid fixture with **Choose JSON file**. Select **Validate snapshot with local engine**. Expect **Snapshot rejected**, no save action and no accepted inventory operation. The validation endpoint reports RELATIONSHIP_PROVENANCE_REQUIRED and RELATIONSHIP_ENDPOINT_NOT_FOUND for this fixture. The separate strict save endpoint rejects its missing required column as IMPORT_REQUIRED_COLUMN if submitted directly; the UI never offers Save for rejected validation. Malformed JSON is rejected before engine validation.
3. Choose the positive fixture, validate it, and select **Save validated snapshot locally**. Expect **Snapshot saved locally** with a revision and SHA-256. Validation by itself does not save. The three entities and two relationships are backed by source records. Saving does not build a graph.
4. Select **Build graph projection**. Set **Source entity ID** to `principal:alice` and **Target resource ID** to `resource:payroll`. Leave depth 6, maximum paths 100, expansions 10000 and deadline 2000 ms. Select **Find potential paths**. Expect one potential path: Alice → Finance → Payroll, permission read, confidence 0.98. Choose **Keyboard table**, activate **Path 1 provenance**, and inspect `groups/g-001/members/0` and `acl/acl-001`. Use **Review search coverage** to return to the bounds and completeness statement. Cards and table represent the same results. A complete bounded search is not proof of effective authorization or absence of other access.
5. Under **Non-destructive simulation**, set **Simulation source ID** to `principal:alice`, enter `grant:finance-payroll-read` in **Relationships to remove (comma-separated)** and select **Simulate removal**. Expect **Lost reachable targets: 1** in hypothetical impact. The stored snapshot digest does not change.
6. In **Portable analysis report**, select **Generate analysis report**, then **Download JSON report**. The raw report includes sensitive source-backed labels and provenance. Its checksum detects accidental modification, not authenticity. In **Redacted sharing report**, select **Generate redacted report**, then **Download redacted JSON report**. Report-local aliases omit original identifiers and mapping, but graph topology and scores can still identify people. Review before sharing; neither report is an authorization decision.
7. Select **Discard and rebuild projection**. The same edge-set hash must return, and the old query inputs/results are cleared; enter the source and target again. If a rebuild ticket expires, build a new projection. A ticket is not a credential.
8. Stop with Ctrl+C, restart using the same private data and policy paths (rotate an expired policy separately), open the workspace, and unlock. Under **Inventory and import history**, enter `tenant:demo`, select **Load import history** and compare the receipt. Re-select the same positive fixture if you want to rebuild through the UI; saving identical content can create a new operation receipt without replacing the original snapshot. Do not overwrite newer data. The restart opens the existing durable root, not a backup restoration.

The reference contract and expected semantics are in [reference workflow](../product/REFERENCE_WORKFLOW.md) and the [fixture manifest](../../tests/fixtures/privattice/C34/manifest.json).

## 4. Limits and interpretation

| Boundary | Maximum / behavior |
| --- | --- |
| JSON request | 16 MiB; nesting 64 |
| Durable snapshot | 15 MiB; 10,000 entities / 50,000 relationships |
| Durable store | 256 MiB logical bytes, 10,000 snapshots and operations, 8 MiB manifest |
| Graph | 8 MiB estimated CSR, 4,096 outgoing relationships per vertex |
| Path query | Depth 6, 100 paths, 10,000 expansions, 50,000 examined edges, 2,000 ms engine deadline |
| Report | 4 MiB payload |
| Credentials | 12 hours by default, maximum policy lifetime 24 hours |
| Runtime | Local loopback; bounded queues; overload may return HTTP 429 |

Independent byte/count limits mean not every maximum-count input fits the byte budget. C28 measured a compact synthetic graph under resource limits, not all graph topologies or Chromium RSS. Ranking is a heuristic, not breach probability. Partial searches, cycle evidence and unknown provenance are explicit. Empty search results do not prove absence of access. No arbitrary executable payload, remote provider import, live policy enforcement, multi-user account management or background telemetry is required.

## 5. Troubleshooting and recovery

- Invalid JSON/schema or missing evidence: inspect the displayed code, correct the source and validate again. Do not force-import invalid records.
- Empty result: check the exact saved tenant/source/target and query bounds. The graph is not a permission decision.
- Interrupted query: select **Cancel path query**; no stale report should remain. Retry the bounded query. Cancellation of browser transport does not guarantee interruption of an already admitted commit; inspect history and retry with the same operation ID where using the API.
- Unavailable runtime: check Runtime diagnostics, use `npm run doctor`, check that both loopback ports are free and restart. Do not disable origin/authentication checks. Missing external provider configuration fails startup; the supported configuration requires none.
- Storage error, missing manifest, lock conflict, quota or uncertain commit: stop other processes, preserve bytes, and reopen the same root with a compatible runtime. Do not edit object/manifest/ledger files manually. Copy the stopped root to protected independent storage before maintenance; backup restore is not independently certified yet. Never overwrite newer accepted state with an older backup.
- For explicit offline expiry, use [safe retention](../engineering/SAFE_RETENTION.md) plan first, inspect candidates and exact confirmation. Metadata and logical quota remain conservative, and downloaded reports/backups are not recalled or securely erased.
- For updates, read [compatible updates](../engineering/COMPATIBLE_UPDATES.md). Preserve the latest accepted bytes and use a separate practice root to verify a candidate before using it with private data. Downgrade compatibility is not promised.

## 6. Privacy, licensing and help

See the [local privacy and service policy](SERVICE_POLICY.md) for actual data locations, retention, exports, and stopped-root backup limitations; [maintenance policy](MAINTENANCE.md) defines supported profiles, dependency review, update and recovery requirements.

Use an OS account and browser profile you trust; private mode is not protection against equivalent local filesystem access or stolen active credentials. Do not import real data into demo, share raw exports, upload credentials or attach real inventory to support requests. Diagnostics are bounded in-memory enum codes, not a persistent forensic log. Review [security scope](../../SECURITY.md).

The project is Apache-2.0; upstream components retain their licenses. See [LICENSE](../../LICENSE), [NOTICE](../../NOTICE), [third-party notices](../../THIRD_PARTY_NOTICES.md), [resource lock](../engineering/RESOURCE_LOCK.md) and packaged SBOM. Build/source routes are documented, and optional cloud integrations cannot gate the local core.

For non-sensitive reproducible bugs, use [GitHub Issues](https://github.com/Parsa-Emami/Privattice/issues) with version/commit, Linux/Node/Go/browser details, sanitized error code, minimal synthetic reproduction and expected/actual behavior. Do not include secrets, private data, real incident details or vulnerability exploit details. For vulnerabilities follow [SECURITY.md](../../SECURITY.md) via GitHub's confirmed private reporting form. No guaranteed response SLA or customer support is promised. Contributions follow [CONTRIBUTING.md](../../CONTRIBUTING.md).

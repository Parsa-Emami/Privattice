# Privattice: reference workflow

Status: **C01 specification frozen; domain engine execution has not been performed.** This guide defines the first reproducible, repository-owned synthetic acceptance workflow. It is not a claim that the graph engine, importer, persistence layer, or restart/restore behavior already exists.

## Product boundary

Privattice analyzes a versioned inventory snapshot to explain *potential* access paths and the effect of a proposed relationship change. It is not an authorization enforcement point and a graph path is not proof that a request would be accepted by a live policy engine.

The authoritative data is the imported inventory snapshot. The in-memory graph is a rebuildable projection only. A simulation must never mutate the source snapshot or silently promote an inferred path to an observed grant.

## Domain contract

A snapshot contains:

- `snapshot_id`: stable identity of the captured inventory version.
- `tenant_id`: the isolation boundary for every entity and relationship.
- `source`: source adapter identity, source type and record-set identity.
- `observed_at`: UTC observation time.
- `entities`: principals, groups and resources, each with a stable ID, tenant, display label and source record reference.
- `relationships`: directed `member_of` or `grants` assertions. Each relationship has a stable ID, endpoints, tenant, effect, optional permission, provenance and confidence.

Every relationship must resolve both endpoints inside the same tenant. Provenance binds the assertion to a source ID, source record reference and observation time. Confidence is a finite value from 0 through 1 with an explicit basis and label. Missing provenance, dangling endpoints, duplicate IDs and cross-tenant links are rejected before import.

## Reference workflow

The canonical machine-readable contract is `tests/scenarios/clone-to-value.json`; its repository-owned fixtures live in `tests/fixtures/privattice/C01/`.

1. **Validate and import.** Accept `snapshot-positive.json` as a three-entity/two-relationship snapshot. Reject `snapshot-invalid.json` before committing anything: one relationship lacks provenance and another references a missing resource.
2. **Run a bounded path query.** Query Alice to Payroll. The expected path is Alice → Finance → Payroll, with both relationship IDs, source record references and path confidence equal to the minimum edge confidence (0.98). Label it `potential_access_path`, never an effective authorization decision.
3. **Inspect provenance.** Every path segment must be traceable to its original inventory record and observation time. A missing source record must be visible as a provenance error; it must not be replaced with fabricated evidence.
4. **Simulate a relationship removal.** Remove the Finance-to-Payroll grant from a temporary projection. The target becomes unreachable in the simulation while the authoritative snapshot digest remains unchanged.
5. **Rebuild the projection.** Rebuild from the same authoritative snapshot. The normalized relationship set must reproduce the original edge-set hash.
6. **Restart and restore.** This is a C30 clean-host acceptance, not a C01 runtime test. After restart/restore, the accepted snapshot and rebuilt semantic edge hash must match; recovery must never overwrite newer accepted state with an older backup.

## Query budgets and deterministic behavior

The initial product contract is intentionally bounded:

| Budget | Maximum |
| --- | ---: |
| Vertices | 10,000 |
| Relationships | 50,000 |
| Query depth | 6 |
| Returned paths | 100 |
| Expanded vertices | 10,000 |
| Wall-clock query deadline | 2,000 ms |

A request above a hard limit is rejected. If a valid query exhausts a depth, path, expansion or time budget, it returns a partial result with an explicit stable truncation reason; it must not return a partial result labelled complete or hang indefinitely. Result ordering must be deterministic for identical snapshots and query parameters.

The cyclic fixture defines the expected termination contract. The branching fixture runs with `max_paths=1` and expects a partial result with `PATH_LIMIT`; these files are test vectors, not evidence that the future engine has passed those tests.

## Invariants

1. **No authority only in graph:** the source inventory is authoritative; graph state is rebuildable and cannot create grants.
2. **Bounded traversal and explicit truncation:** every query has depth, path, expansion and deadline limits.
3. **Every edge has provenance and confidence:** source record, source identity, observation time and confidence basis remain inspectable.

## Fixtures, provenance and license

All C01 fixtures are synthetic, authored in this repository, contain no customer data and have no upstream data dependency. They are licensed with the project under Apache-2.0. `manifest.json` records the exact SHA-256 of each UTF-8 fixture file. The expected edge-set hash is SHA-256 over compact canonical JSON of relationship records sorted by relationship ID. The fixture manifest and expected outputs are validated by `scripts/verify-reference.mjs`.

## Reproduction and current limits

On the supported Node toolchain (see `.nvmrc` and `package.json`):

```sh
npm ci --ignore-scripts
npm run validate:plan
node scripts/verify-reference.mjs
npm test
```

The validator checks the contract, fixture hashes, schema invariants, internal references, expected outputs and negative metadata cases. It does **not** execute a domain engine, persist an inventory, run a graph query, perform a real simulation, or prove restart/restore. C01 certifies only the frozen reference specification. The engine/toolchain selection begins at C02; local runtime setup begins at C03; full clone-to-value plus restart/restore is not accepted before C30.

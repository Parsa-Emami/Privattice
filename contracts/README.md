# Privattice domain contract v1

C04 freezes the first executable domain boundary for a versioned inventory snapshot. The contract is strict, tenant-scoped and validation-only. It does not import, persist, authorize, query, score or project a graph.

## Request

The engine accepts one JSON object at POST /api/v1/contracts/validate. The web workspace exposes the same operation through the same-origin route POST /api/engine/v1/contracts/validate.

Required envelope: schema_version=1, api_version=v1, request_id (stable ASCII identifier, 1–64 characters), operation=validate_inventory_snapshot, and a version-1 snapshot.

The snapshot requires snapshot_id, tenant_id, source, UTC observed_at, entities and relationships. Source identity is explicit: source_id, source_type and record_set_id.

Entities are typed as principal, group or resource. Every entity must belong to the snapshot tenant and preserve a source reference. Relationships are typed as member_of or grants, bind both endpoints to entities in the same tenant, and require provenance and confidence.

- member_of: principal/group to group, effect membership, no permission.
- grants: principal/group to resource, effect allow or deny, non-empty permission.
- Provenance source_id must equal the snapshot source_id. Its UTC observation time cannot be later than the snapshot observation time.
- Confidence score is finite and in [0, 1]; label is observed, inferred or derived; basis is a stable identifier.
- Unknown fields, unsupported versions, duplicate identifiers, dangling endpoints and cross-tenant records are rejected. No silent coercion or unknown-field dropping is permitted.

See input.schema.json for the normative JSON Schema 2020-12 definition and the engine validator for semantic invariants.

## Result

The response is a typed v1 envelope with the same request_id, status (accepted or rejected), a nullable result, stable errors and the effective limits.

An accepted result reports snapshot/tenant IDs and entity/relationship counts. accepted_for_validation is true, while persisted and graph_projection_created are always false. Acceptance means only that the input satisfies this contract; it is not proof of a real-world permission, an import, an authoritative stored snapshot or an access-path finding.

A rejected result has result=null and one or more errors. Each error contains a stable code, JSON-pointer-like path, sanitized message and retryable flag. See result.schema.json for the complete error-code vocabulary.

## Limits and cancellation

| Limit | v1 value |
|---|---:|
| Request body | 16 MiB |
| Entities | 10,000 |
| Relationships | 50,000 |
| Validation deadline | 2,000 ms |
| Returned validation errors | 100 |

The engine enforces the body limit before decoding and checks request cancellation/deadline during semantic validation. Size failures return HTTP 413; malformed JSON returns 400; semantic/version failures return 422; deadline/cancellation returns 408. The same-origin web proxy accepts only JSON POSTs on the one validation route and enforces the same body-size limit. It does not expose arbitrary engine paths or methods.

## Compatibility

- schema_version and api_version are explicit major contract versions. Unsupported values fail closed.
- Version 1 rejects unknown fields. A future incompatible shape requires a new schema/API version; v1 readers do not guess or silently reinterpret it.
- Error codes and response fields are stable within v1. Messages are explanatory and must not be used as machine identifiers.
- The input and result schemas are source-controlled and versioned with the engine. Fixtures are repository-authored synthetic data under Apache-2.0.

## Security and product boundary

The engine binds only to numeric loopback. The browser reaches it through a same-origin allowlisted route. No CORS wildcard, remote upstream, provider daemon, database, migration, .env or Dockerfile is introduced. The validator does not treat a graph as authority and does not create or persist a graph. Inventory import, durable storage, path analysis and remediation remain later phases.


## Durable snapshot commit (C05)

The optional local persistence contract is defined by `storage-commit.schema.json` and `storage-result.schema.json`. It accepts a strict v1 envelope containing a stable tenant-scoped `request_id` and the same inventory snapshot contract. It is served only by the loopback engine at `POST /api/v1/snapshots` and through the allowlisted same-origin route `POST /api/engine/v1/snapshots`.

The commit route revalidates all snapshot invariants before writing. A successful response means the immutable snapshot object and versioned authoritative manifest were durably published; `persisted=true` and `graph_projection_created=false`. Reuse the exact same request ID and payload after timeout or uncertain commit. The manifest is authoritative; orphan objects are not. See [STORAGE_PROOF.md](../docs/architecture/STORAGE_PROOF.md).

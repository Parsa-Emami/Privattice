import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLaunchConfig } from './start-local.mjs';

const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);

export function inspectSnapshot(snapshot) {
  const errors = new Set();
  if (!isRecord(snapshot) || snapshot.schema_version !== 1 || typeof snapshot.snapshot_id !== 'string'
    || typeof snapshot.tenant_id !== 'string' || !isRecord(snapshot.source)
    || !Array.isArray(snapshot.entities) || !Array.isArray(snapshot.relationships)) {
    return ['SNAPSHOT_INVALID'];
  }
  const entityIds = new Set();
  for (const entity of snapshot.entities) {
    if (!isRecord(entity) || typeof entity.id !== 'string' || entityIds.has(entity.id)) {
      errors.add('SNAPSHOT_ENTITY_ID_INVALID');
      continue;
    }
    entityIds.add(entity.id);
    if (entity.tenant_id !== snapshot.tenant_id) errors.add('SNAPSHOT_TENANT_MISMATCH');
  }
  const relationshipIds = new Set();
  for (const relationship of snapshot.relationships) {
    if (!isRecord(relationship) || typeof relationship.id !== 'string' || relationshipIds.has(relationship.id)) {
      errors.add('SNAPSHOT_RELATIONSHIP_ID_INVALID');
      continue;
    }
    relationshipIds.add(relationship.id);
    if (!entityIds.has(relationship.from) || !entityIds.has(relationship.to)) errors.add('SNAPSHOT_ENDPOINT_MISSING');
    if (relationship.tenant_id !== snapshot.tenant_id) errors.add('SNAPSHOT_TENANT_MISMATCH');
    if (!isRecord(relationship.provenance)
      || typeof relationship.provenance.source_id !== 'string'
      || typeof relationship.provenance.record_ref !== 'string'
      || typeof relationship.provenance.observed_at !== 'string') {
      errors.add('SNAPSHOT_PROVENANCE_MISSING');
    }
    if (!isRecord(relationship.confidence)
      || typeof relationship.confidence.score !== 'number'
      || !Number.isFinite(relationship.confidence.score)
      || relationship.confidence.score < 0 || relationship.confidence.score > 1) {
      errors.add('SNAPSHOT_CONFIDENCE_INVALID');
    }
  }
  return [...errors].sort();
}

export async function verifyC03Fixtures({ root = REPOSITORY_ROOT, read = readFile, manifest: suppliedManifest } = {}) {
  const manifestPath = resolve(root, 'tests/fixtures/privattice/C03/manifest.json');
  const manifest = suppliedManifest ?? JSON.parse(await read(manifestPath, 'utf8'));
  if (manifest.schema_version !== 1 || manifest.commit !== 'C03'
    || manifest.provenance?.license !== 'Apache-2.0'
    || manifest.provenance?.contains_real_customer_data !== false) {
    throw new Error('C03 fixture manifest identity or license is invalid.');
  }
  if (!Array.isArray(manifest.fixtures) || manifest.fixtures.length !== 6) {
    throw new Error('C03 fixture manifest must contain six versioned fixtures.');
  }
  const expectedIds = new Set(['snapshot-positive', 'snapshot-negative', 'launch-valid', 'launch-invalid-host', 'launch-port-collision', 'launch-provider-unavailable']);
  const observedIds = new Set();
  const results = [];
  for (const fixture of manifest.fixtures) {
    if (!expectedIds.has(fixture.id) || observedIds.has(fixture.id)) throw new Error('Unexpected or duplicate C03 fixture: ' + fixture.id);
    observedIds.add(fixture.id);
    if (fixture.provenance !== 'repository_authored_synthetic' || fixture.license !== 'Apache-2.0') {
      throw new Error('Fixture provenance/license is invalid: ' + fixture.id);
    }
    const bytes = await read(resolve(root, fixture.path));
    if (digest(bytes) !== fixture.sha256) throw new Error('C03 fixture SHA-256 mismatch: ' + fixture.id);
    let value;
    try { value = JSON.parse(bytes.toString('utf8')); }
    catch { throw Object.assign(new Error('C03 fixture contains malformed JSON: ' + fixture.id), { code: 'MALFORMED_FIXTURE_JSON' }); }

    if (fixture.id === 'snapshot-positive' || fixture.id === 'snapshot-negative') {
      const errors = inspectSnapshot(value);
      if (fixture.id === 'snapshot-positive') {
        if (errors.length !== 0 || value.entities.length !== 3 || value.relationships.length !== 2
          || fixture.expected !== 'valid_reference_snapshot') {
          throw new Error('Positive inventory snapshot no longer satisfies the C01 reference contract.');
        }
      } else {
        const expected = [...(fixture.expected_errors ?? [])].sort();
        if (expected.length === 0 || JSON.stringify(errors) !== JSON.stringify(expected)) {
          throw new Error('Negative inventory snapshot returned ' + JSON.stringify(errors) + '; expected ' + JSON.stringify(expected));
        }
      }
    } else {
      const expectedErrors = {
        'launch-valid': null,
        'launch-invalid-host': 'ENGINE_BIND_NOT_LOOPBACK',
        'launch-port-collision': 'ENGINE_WEB_PORT_COLLISION',
        'launch-provider-unavailable': 'REQUIRED_PROVIDER_UNAVAILABLE',
      };
      const expected = expectedErrors[fixture.id];
      if (expected === null) {
        validateLaunchConfig(value);
        if (fixture.expected !== 'launch_configuration_valid') throw new Error('Positive launch fixture is missing its expected result.');
      } else {
        try {
          validateLaunchConfig(value);
          throw new Error('Expected fixture rejection was not raised: ' + fixture.id);
        } catch (error) {
          if (error.code !== expected) throw new Error('Fixture ' + fixture.id + ' returned ' + (error.code || error.message) + '; expected ' + expected);
        }
      }
    }
    results.push({ id: fixture.id, sha256: fixture.sha256, role: fixture.role, expected: fixture.expected ?? fixture.expected_errors });
  }
  if (observedIds.size !== expectedIds.size) throw new Error('C03 fixture manifest is missing required fixtures.');
  return { passed: true, count: results.length, license: 'Apache-2.0', provenance: 'repository_authored_synthetic', results };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await verifyC03Fixtures(), null, 2)); }
  catch (error) { console.error((error.code ? error.code + ': ' : '') + error.message); process.exitCode = 1; }
}

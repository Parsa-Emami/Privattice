import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const SCENARIO_PATH = 'tests/scenarios/clone-to-value.json';
const MANIFEST_PATH = 'tests/fixtures/privattice/C01/manifest.json';
const FIXTURE_PREFIX = 'tests/fixtures/privattice/C01/';
const REQUIRED_INVARIANTS = [
  'No authority only in graph',
  'Bounded traversal and explicit truncation',
  'Every edge has provenance and confidence'
];
const REQUIRED_FIXTURE_IDS = [
  'snapshot-positive',
  'snapshot-invalid',
  'snapshot-cycle',
  'snapshot-branching',
  'expected-analysis',
  'expected-simulation',
  'expected-rebuild',
  'expected-cycle-query',
  'expected-branching-query'
];
const EXPECTED_BOUNDS = {
  max_vertices: 10000,
  max_edges: 50000,
  max_depth: 6,
  max_paths: 100,
  max_expanded_vertices: 10000,
  deadline_ms: 2000
};
const EXPECTED_ROLE_COUNTS = {
  'positive-input': 1,
  'invalid-input': 1,
  'adversarial-input': 2,
  'expected-output': 5
};

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value).sort().map(key => [key, stableValue(value[key])])
    );
  }
  return value;
}

export function stableDigest(value) {
  const canonical = JSON.stringify(stableValue(value));
  return 'sha256:' + createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function compareIds(left, right) {
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function isInside(parent, candidate) {
  const relativePath = relative(parent, candidate);
  return relativePath === '' ||
    (relativePath !== '..' &&
      !relativePath.startsWith('..' + sep) &&
      !isAbsolute(relativePath));
}

function isValidTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function validateSnapshot(snapshot, label = 'snapshot') {
  const errors = [];
  const fail = message => errors.push(label + ': ' + message);

  if (!isRecord(snapshot)) return [label + ': must be an object'];

  if (snapshot.schema_version !== 1) fail('unsupported snapshot schema version');
  if (typeof snapshot.snapshot_id !== 'string' || !snapshot.snapshot_id.trim()) {
    fail('snapshot_id is required');
  }
  if (typeof snapshot.tenant_id !== 'string' || !snapshot.tenant_id.trim()) {
    fail('tenant_id is required');
  }
  if (
    !isRecord(snapshot.source) ||
    typeof snapshot.source.source_id !== 'string' ||
    !snapshot.source.source_id.trim() ||
    typeof snapshot.source.source_type !== 'string' ||
    !snapshot.source.source_type.trim() ||
    typeof snapshot.source.record_set_id !== 'string' ||
    !snapshot.source.record_set_id.trim()
  ) {
    fail('source identity is incomplete');
  }
  if (!isValidTimestamp(snapshot.observed_at)) {
    fail('observed_at must be a valid timestamp');
  }
  if (!Array.isArray(snapshot.entities) || snapshot.entities.length === 0) {
    fail('entities must be a non-empty array');
  }
  if (!Array.isArray(snapshot.relationships)) {
    fail('relationships must be an array');
  }
  if (Array.isArray(snapshot.entities) && snapshot.entities.length > EXPECTED_BOUNDS.max_vertices) {
    fail('vertex limit exceeded');
  }
  if (Array.isArray(snapshot.relationships) && snapshot.relationships.length > EXPECTED_BOUNDS.max_edges) {
    fail('relationship limit exceeded');
  }

  const entities = new Map();
  const entityList = Array.isArray(snapshot.entities) ? snapshot.entities : [];

  for (const [index, entity] of entityList.entries()) {
    if (!isRecord(entity)) {
      fail('entity[' + index + '] must be an object');
      continue;
    }
    if (typeof entity.id !== 'string' || !entity.id.trim()) {
      fail('entity[' + index + '] id is required');
      continue;
    }
    if (entities.has(entity.id)) fail('duplicate entity id ' + entity.id);
    else entities.set(entity.id, entity);

    if (!['principal', 'group', 'resource'].includes(entity.kind)) {
      fail('entity ' + entity.id + ' has unsupported kind');
    }
    if (entity.tenant_id !== snapshot.tenant_id) {
      fail('TENANT_SCOPE_MISMATCH for entity ' + entity.id);
    }
    if (typeof entity.display_name !== 'string' || !entity.display_name.trim()) {
      fail('entity ' + entity.id + ' display_name is required');
    }
    if (typeof entity.source_ref !== 'string' || !entity.source_ref.trim()) {
      fail('entity ' + entity.id + ' source_ref is required');
    }
  }

  const relationshipIds = new Set();
  const relationships = Array.isArray(snapshot.relationships) ? snapshot.relationships : [];

  for (const [index, relationship] of relationships.entries()) {
    if (!isRecord(relationship)) {
      fail('relationship[' + index + '] must be an object');
      continue;
    }

    const id = typeof relationship.id === 'string' && relationship.id.trim()
      ? relationship.id
      : 'at index ' + index;

    if (typeof relationship.id !== 'string' || !relationship.id.trim()) {
      fail('relationship[' + index + '] id is required');
    }
    if (relationshipIds.has(relationship.id)) {
      fail('duplicate relationship id ' + relationship.id);
    }
    relationshipIds.add(relationship.id);

    const from = entities.get(relationship.from);
    const to = entities.get(relationship.to);

    if (!from) {
      fail('RELATIONSHIP_ENDPOINT_NOT_FOUND for ' + id + ' from=' + String(relationship.from));
    }
    if (!to) {
      fail('RELATIONSHIP_ENDPOINT_NOT_FOUND for ' + id + ' to=' + String(relationship.to));
    }
    if (
      relationship.tenant_id !== snapshot.tenant_id ||
      (from && from.tenant_id !== relationship.tenant_id) ||
      (to && to.tenant_id !== relationship.tenant_id)
    ) {
      fail('TENANT_SCOPE_MISMATCH for relationship ' + id);
    }

    if (!['member_of', 'grants'].includes(relationship.kind)) {
      fail('relationship ' + id + ' has unsupported kind');
    }
    if (
      relationship.kind === 'member_of' &&
      (!(from?.kind === 'principal' || from?.kind === 'group') ||
        to?.kind !== 'group' ||
        relationship.effect !== 'membership' ||
        relationship.permission !== null)
    ) {
      fail('relationship ' + id + ' violates member_of semantics');
    }
    if (
      relationship.kind === 'grants' &&
      (!(from?.kind === 'principal' || from?.kind === 'group') ||
        to?.kind !== 'resource' ||
        !['allow', 'deny'].includes(relationship.effect) ||
        typeof relationship.permission !== 'string' ||
        !relationship.permission.trim())
    ) {
      fail('relationship ' + id + ' violates grants semantics');
    }

    const provenance = relationship.provenance;
    if (
      !isRecord(provenance) ||
      provenance.source_id !== snapshot.source?.source_id ||
      typeof provenance.record_ref !== 'string' ||
      !provenance.record_ref.trim() ||
      !isValidTimestamp(provenance.observed_at)
    ) {
      fail('RELATIONSHIP_PROVENANCE_REQUIRED for ' + id);
    }

    const confidence = relationship.confidence;
    if (
      !isRecord(confidence) ||
      typeof confidence.score !== 'number' ||
      !Number.isFinite(confidence.score) ||
      confidence.score < 0 ||
      confidence.score > 1 ||
      !['observed', 'inferred'].includes(confidence.label) ||
      typeof confidence.basis !== 'string' ||
      !confidence.basis.trim()
    ) {
      fail('RELATIONSHIP_CONFIDENCE_INVALID for ' + id);
    }
  }

  return errors;
}

async function readJson(path, label, errors) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    errors.push(label + ' could not be read as JSON: ' + error.message);
    return null;
  }
}

async function resolveFixture(root, fixturePath, errors) {
  if (
    typeof fixturePath !== 'string' ||
    !fixturePath.startsWith(FIXTURE_PREFIX) ||
    isAbsolute(fixturePath) ||
    fixturePath.includes(String.fromCharCode(92)) ||
    fixturePath.split('/').some(part => part === '' || part === '.' || part === '..')
  ) {
    errors.push('unsafe or out-of-repository fixture path: ' + String(fixturePath));
    return null;
  }

  const absolutePath = resolve(root, fixturePath);

  try {
    const rootReal = await realpath(root);
    const fileReal = await realpath(absolutePath);
    const stat = await lstat(absolutePath);

    if (!isInside(rootReal, fileReal) || stat.isSymbolicLink() || !stat.isFile()) {
      errors.push('fixture path escapes repository or is not a regular file: ' + fixturePath);
      return null;
    }
    return absolutePath;
  } catch (error) {
    errors.push('fixture file is unavailable: ' + fixturePath + ' (' + error.message + ')');
    return null;
  }
}

function validateQuery(query, label, errors) {
  if (!isRecord(query)) {
    errors.push(label + ' query is required');
    return;
  }
  if (!Number.isInteger(query.max_depth) || query.max_depth < 1 || query.max_depth > EXPECTED_BOUNDS.max_depth) {
    errors.push(label + ' max_depth is outside 1..' + EXPECTED_BOUNDS.max_depth);
  }
  if (!Number.isInteger(query.max_paths) || query.max_paths < 1 || query.max_paths > EXPECTED_BOUNDS.max_paths) {
    errors.push(label + ' max_paths is outside 1..' + EXPECTED_BOUNDS.max_paths);
  }
  if (!Number.isInteger(query.deadline_ms) || query.deadline_ms < 1 || query.deadline_ms > EXPECTED_BOUNDS.deadline_ms) {
    errors.push(label + ' deadline_ms is outside 1..' + EXPECTED_BOUNDS.deadline_ms);
  }
}

function validateScenario(scenario, fixtures, errors) {
  if (!isRecord(scenario)) {
    errors.push('scenario must be an object');
    return;
  }

  if (scenario.schema_version !== 1) errors.push('unsupported scenario version');
  if (scenario.project !== 'Privattice' || scenario.contract_id !== 'privattice.clone-to-value.v1') {
    errors.push('scenario identity is invalid');
  }
  if (
    scenario.execution_status !== 'not_executed' ||
    scenario.engine_execution !== false ||
    scenario.claims_engine_passed !== false ||
    !String(scenario.status || '').includes('not_executed')
  ) {
    errors.push('scenario must not claim an unimplemented engine passed');
  }

  const provenance = scenario.fixture_provenance;
  if (
    !isRecord(provenance) ||
    provenance.kind !== 'repository_authored_synthetic' ||
    provenance.license !== 'Apache-2.0' ||
    provenance.contains_real_customer_data !== false ||
    !Array.isArray(provenance.upstream_sources) ||
    provenance.upstream_sources.length !== 0
  ) {
    errors.push('scenario fixture provenance/license is missing or invalid');
  }

  const fixtureIds = scenario.fixture_ids;
  if (!isRecord(fixtureIds)) {
    errors.push('scenario fixture_ids are required');
  } else {
    for (const key of [
      'positive_snapshot', 'invalid_snapshot', 'cyclic_snapshot', 'branching_snapshot',
      'analysis', 'simulation', 'rebuild', 'cycle_query', 'branching_query'
    ]) {
      if (typeof fixtureIds[key] !== 'string' || !fixtures.has(fixtureIds[key])) {
        errors.push('scenario fixture reference is missing or unknown: ' + key);
      }
    }
  }

  if (
    !isRecord(scenario.bounds) ||
    Object.entries(EXPECTED_BOUNDS).some(([key, value]) => scenario.bounds?.[key] !== value)
  ) {
    errors.push('scenario bounds do not match the product limits');
  }

  if (!Array.isArray(scenario.invariants)) {
    errors.push('scenario invariants are required');
  } else {
    const rules = scenario.invariants.map(item => isRecord(item) ? item.rule : null);
    for (const required of REQUIRED_INVARIANTS) {
      if (!rules.includes(required)) errors.push('required invariant is missing: ' + required);
    }
    for (const item of scenario.invariants) {
      if (
        !isRecord(item) ||
        typeof item.id !== 'string' || !item.id.trim() ||
        typeof item.rule !== 'string' || !item.rule.trim() ||
        typeof item.acceptance !== 'string' || !item.acceptance.trim()
      ) {
        errors.push('every invariant requires id, rule and acceptance text');
      }
    }
  }

  if (!Array.isArray(scenario.workflow) || scenario.workflow.length !== 6) {
    errors.push('workflow must define all six reference steps');
  } else {
    const seen = new Set();
    const outputRequiredSteps = new Set(['S02', 'S03', 'S04', 'S05', 'S06']);

    for (const step of scenario.workflow) {
      if (!isRecord(step)) {
        errors.push('workflow step must be an object');
        continue;
      }
      if (typeof step.id !== 'string' || !step.id.trim() || seen.has(step.id)) {
        errors.push('workflow step id is missing or duplicated');
      }
      seen.add(step.id);

      if (typeof step.action !== 'string' || !step.action.trim()) {
        errors.push('workflow step ' + String(step.id) + ' is missing an action');
      }
      if (!Array.isArray(step.input_fixture_ids) || step.input_fixture_ids.length === 0) {
        errors.push('workflow step ' + String(step.id) + ' is missing input fixture references');
      } else {
        for (const fixtureId of step.input_fixture_ids) {
          if (!fixtures.has(fixtureId)) {
            errors.push('workflow step ' + String(step.id) + ' references unknown input fixture ' + fixtureId);
          }
        }
      }
      if (
        !isRecord(step.expected_result) ||
        typeof step.expected_result.description !== 'string' ||
        !step.expected_result.description.trim()
      ) {
        errors.push('workflow step ' + String(step.id) + ' is missing its expected result');
      }
      if (!Array.isArray(step.failure_cases) || step.failure_cases.length === 0) {
        errors.push('workflow step ' + String(step.id) + ' is missing failure cases');
      } else {
        for (const failure of step.failure_cases) {
          if (
            !isRecord(failure) ||
            typeof failure.id !== 'string' ||
            typeof failure.when !== 'string' ||
            !failure.when.trim() ||
            (!failure.expected_code && !failure.expected_behavior)
          ) {
            errors.push('workflow step ' + String(step.id) + ' contains an incomplete failure case');
          }
        }
      }

      if (outputRequiredSteps.has(step.id) && !step.expected_output_fixture_id) {
        errors.push('workflow step ' + String(step.id) + ' is missing its expected-output fixture reference');
      }
      if (step.expected_output_fixture_id) {
        const output = fixtures.get(step.expected_output_fixture_id);
        if (!output || output.__role !== 'expected-output') {
          errors.push('workflow step ' + String(step.id) + ' references a missing expected-output fixture');
        }
      }
    }

    for (const requiredStep of ['S01', 'S02', 'S03', 'S04', 'S05', 'S06']) {
      if (!seen.has(requiredStep)) errors.push('required workflow step is missing: ' + requiredStep);
    }
  }

  if (!Array.isArray(scenario.negative_cases) || scenario.negative_cases.length < 4) {
    errors.push('scenario must define invalid, cyclic, branching and bounded-query negative cases');
  } else {
    for (const negative of scenario.negative_cases) {
      if (!isRecord(negative) || typeof negative.id !== 'string') {
        errors.push('negative case is incomplete');
        continue;
      }
      if (negative.input_fixture_id && !fixtures.has(negative.input_fixture_id)) {
        errors.push('negative case references an unknown fixture');
      }
      if (negative.expected_output_fixture_id) {
        const output = fixtures.get(negative.expected_output_fixture_id);
        if (!output || output.__role !== 'expected-output') {
          errors.push('negative case references an unknown expected output');
        }
      }
      if (
        !negative.expected_behavior &&
        !negative.expected_error_codes &&
        !negative.expected_truncation_reason &&
        !negative.query_bounds
      ) {
        errors.push('negative case has no expected failure or bounded behavior');
      }
    }
  }

  if (
    !isRecord(scenario.recovery) ||
    scenario.recovery.status !== 'required_at_C30_not_executed_in_C01' ||
    scenario.recovery.restart_restore_required !== true ||
    scenario.recovery.authoritative_source !== 'versioned_inventory_snapshot'
  ) {
    errors.push('restart/restore contract must remain explicitly deferred to C30');
  }
}

function validateExpectedFixtures(fixtures, errors) {
  const positive = fixtures.get('snapshot-positive');
  const invalid = fixtures.get('snapshot-invalid');
  const cyclic = fixtures.get('snapshot-cycle');
  const branching = fixtures.get('snapshot-branching');

  if (!positive || !invalid || !cyclic || !branching) return;

  for (const [id, snapshot] of [
    ['snapshot-positive', positive],
    ['snapshot-cycle', cyclic],
    ['snapshot-branching', branching]
  ]) {
    for (const error of validateSnapshot(snapshot, id)) errors.push(error);
  }

  const invalidErrors = validateSnapshot(invalid, 'snapshot-invalid');
  if (!invalidErrors.some(error => error.includes('RELATIONSHIP_PROVENANCE_REQUIRED'))) {
    errors.push('invalid fixture does not exercise missing provenance');
  }
  if (!invalidErrors.some(error => error.includes('RELATIONSHIP_ENDPOINT_NOT_FOUND'))) {
    errors.push('invalid fixture does not exercise a dangling endpoint');
  }

  if (!Array.isArray(positive.relationships) ||
      !Array.isArray(cyclic.relationships) ||
      !Array.isArray(branching.relationships)) {
    errors.push('valid snapshot fixtures must contain relationship arrays');
    return;
  }

  const analysis = fixtures.get('expected-analysis');
  const simulation = fixtures.get('expected-simulation');
  const rebuild = fixtures.get('expected-rebuild');
  const cycleOutput = fixtures.get('expected-cycle-query');
  const branchingOutput = fixtures.get('expected-branching-query');

  for (const [id, output] of [
    ['expected-analysis', analysis],
    ['expected-simulation', simulation],
    ['expected-rebuild', rebuild],
    ['expected-cycle-query', cycleOutput],
    ['expected-branching-query', branchingOutput]
  ]) {
    if (!isRecord(output) || output.schema_version !== 1 || output.status !== 'expected_not_executed') {
      errors.push(id + ' must be a versioned expected output, not a runtime pass claim');
    }
  }
  if (!analysis || !simulation || !rebuild || !cycleOutput || !branchingOutput) return;

  const edgeHash = stableDigest([...positive.relationships].sort(compareIds));
  const snapshotHash = stableDigest(positive);
  const positiveEntityIds = new Set(positive.entities.map(entity => entity.id));

  if (
    analysis.snapshot_id !== positive.snapshot_id ||
    analysis.expected?.status !== 'complete' ||
    analysis.expected?.claim !== 'potential_access_path' ||
    analysis.expected?.authoritative_access_decision !== false ||
    analysis.expected?.truncated !== false ||
    analysis.expected?.edge_set_hash !== edgeHash ||
    analysis.expected?.snapshot_digest !== snapshotHash
  ) {
    errors.push('expected analysis output does not match the positive snapshot');
  } else {
    const path = analysis.expected.paths?.[0];
    const relationshipById = new Map(positive.relationships.map(item => [item.id, item]));

    if (
      !path ||
      !Array.isArray(path.relationship_ids) ||
      !Array.isArray(path.entity_ids) ||
      path.relationship_ids.length !== 2 ||
      path.entity_ids.length !== 3 ||
      path.entity_ids[0] !== analysis.query?.source_entity_id ||
      path.entity_ids.at(-1) !== analysis.query?.target_entity_id ||
      path.entity_ids.some(id => !positiveEntityIds.has(id))
    ) {
      errors.push('expected analysis path shape or query endpoints are invalid');
    } else {
      const relationships = path.relationship_ids.map(id => relationshipById.get(id));
      if (relationships.some(item => !item)) {
        errors.push('expected analysis references an unknown relationship');
      } else {
        for (let index = 0; index < relationships.length; index++) {
          if (
            relationships[index].from !== path.entity_ids[index] ||
            relationships[index].to !== path.entity_ids[index + 1]
          ) {
            errors.push('expected analysis path endpoints are not contiguous');
          }
        }
        const confidence = Math.min(...relationships.map(item => item.confidence.score));
        if (path.confidence !== confidence) {
          errors.push('path confidence must be the minimum relationship confidence');
        }
        const provenanceRefs = relationships.map(item => item.provenance.record_ref);
        if (JSON.stringify(path.provenance_record_refs) !== JSON.stringify(provenanceRefs)) {
          errors.push('expected analysis provenance references do not match the path');
        }
      }
    }
  }

  const removedId = simulation.action?.relationship_id;
  const remainingRelationships = positive.relationships.filter(item => item.id !== removedId);
  if (
    simulation.snapshot_id !== positive.snapshot_id ||
    simulation.action?.type !== 'remove_relationship' ||
    !positive.relationships.some(item => item.id === removedId) ||
    simulation.expected?.source_snapshot_unchanged !== true ||
    simulation.expected?.source_snapshot_digest !== snapshotHash ||
    simulation.expected?.reachable !== false ||
    simulation.expected?.paths?.length !== 0 ||
    simulation.expected?.projected_edge_set_hash !== stableDigest(remainingRelationships)
  ) {
    errors.push('expected simulation output must be non-mutating and hash-consistent');
  }

  if (
    rebuild.snapshot_id !== positive.snapshot_id ||
    rebuild.action?.type !== 'rebuild_projection_from_inventory' ||
    rebuild.expected?.source_inventory_authoritative !== true ||
    rebuild.expected?.matches_imported_projection !== true ||
    rebuild.expected?.edge_set_hash !== edgeHash ||
    rebuild.expected?.source_snapshot_digest !== snapshotHash ||
    rebuild.expected?.restart_restore !== 'required_at_C30_not_executed_in_C01'
  ) {
    errors.push('expected rebuild output must reproduce the authoritative snapshot projection');
  }

  const cycleHash = stableDigest([...cyclic.relationships].sort(compareIds));
  if (
    cycleOutput.snapshot_id !== cyclic.snapshot_id ||
    cycleOutput.expected?.edge_set_hash !== cycleHash ||
    cycleOutput.expected?.truncated !== false ||
    !cycleOutput.expected?.cycle_edges_ignored_for_revisit?.includes('cycle:ca')
  ) {
    errors.push('cyclic expected output is invalid or does not assert termination');
  }

  const branchingHash = stableDigest([...branching.relationships].sort(compareIds));
  if (
    branchingOutput.snapshot_id !== branching.snapshot_id ||
    branchingOutput.query?.max_paths !== 1 ||
    branchingOutput.expected?.status !== 'partial' ||
    branchingOutput.expected?.truncated !== true ||
    branchingOutput.expected?.truncation_reason !== 'PATH_LIMIT' ||
    branchingOutput.expected?.edge_set_hash !== branchingHash ||
    JSON.stringify(branchingOutput.expected?.paths?.[0]?.relationship_ids) !==
      JSON.stringify(['membership:branch-a', 'grant:branch-a'])
  ) {
    errors.push('branching expected output must disclose deterministic PATH_LIMIT truncation');
  }

  validateQuery(analysis.query, 'analysis', errors);
  validateQuery(cycleOutput.query, 'cycle query', errors);
  validateQuery(branchingOutput.query, 'branching query', errors);
}

export async function validateReferenceContract(options = {}) {
  const root = resolve(options.root || REPOSITORY_ROOT);
  const errors = [];
  const scenario = options.scenario ||
    await readJson(resolve(root, SCENARIO_PATH), SCENARIO_PATH, errors);
  const manifest = options.manifest ||
    await readJson(resolve(root, MANIFEST_PATH), MANIFEST_PATH, errors);
  const fixtures = new Map();
  const fixtureHashes = {};

  if (!isRecord(manifest)) {
    errors.push('fixture manifest is required');
    return { errors, scenario, manifest, fixtures, fixtureHashes };
  }
  if (
    manifest.schema_version !== 1 ||
    manifest.project !== 'Privattice' ||
    manifest.status !== 'synthetic_fixture_manifest_not_engine_proof'
  ) {
    errors.push('fixture manifest identity or version is invalid');
  }
  if (
    !isRecord(manifest.provenance) ||
    manifest.provenance.kind !== 'repository_authored_synthetic' ||
    manifest.provenance.license !== 'Apache-2.0' ||
    !Array.isArray(manifest.provenance.upstream_sources) ||
    manifest.provenance.upstream_sources.length !== 0 ||
    manifest.provenance.contains_real_customer_data !== false
  ) {
    errors.push('fixture manifest provenance/license is missing or invalid');
  }
  if (
    !isRecord(manifest.hashing) ||
    typeof manifest.hashing.fixture_file !== 'string' ||
    typeof manifest.hashing.edge_set !== 'string'
  ) {
    errors.push('fixture hashing rules are required');
  }
  if (!Array.isArray(manifest.fixtures)) {
    errors.push('manifest fixtures must be an array');
    validateScenario(scenario, fixtures, errors);
    return { errors, scenario, manifest, fixtures, fixtureHashes };
  }

  const seenIds = new Set();
  const seenPaths = new Set();
  const roleCounts = {
    'positive-input': 0,
    'invalid-input': 0,
    'adversarial-input': 0,
    'expected-output': 0
  };

  for (const entry of manifest.fixtures) {
    if (!isRecord(entry)) {
      errors.push('fixture manifest entry must be an object');
      continue;
    }
    if (typeof entry.id !== 'string' || !entry.id.trim() || seenIds.has(entry.id)) {
      errors.push('fixture id is missing or duplicated');
    }
    seenIds.add(entry.id);

    if (typeof entry.path !== 'string' || seenPaths.has(entry.path)) {
      errors.push('fixture path is missing or duplicated');
    }
    seenPaths.add(entry.path);

    if (!Object.hasOwn(roleCounts, entry.role)) {
      errors.push('fixture role is unsupported: ' + String(entry.role));
    } else {
      roleCounts[entry.role]++;
    }
    if (
      entry.provenance !== 'repository_authored_synthetic' ||
      entry.license !== 'Apache-2.0'
    ) {
      errors.push('fixture ' + String(entry.id) + ' is missing provenance/license');
    }
    if (typeof entry.description !== 'string' || !entry.description.trim()) {
      errors.push('fixture ' + String(entry.id) + ' description is required');
    }
    if (typeof entry.sha256 !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(entry.sha256)) {
      errors.push('fixture ' + String(entry.id) + ' has an invalid SHA-256 identity');
    }

    const absolutePath = await resolveFixture(root, entry.path, errors);
    if (!absolutePath) continue;

    try {
      const bytes = await readFile(absolutePath);
      const actualHash = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      fixtureHashes[entry.id] = actualHash;
      if (actualHash !== entry.sha256) errors.push('fixture hash mismatch for ' + entry.id);

      const parsed = JSON.parse(bytes.toString('utf8'));
      if (isRecord(parsed)) {
        Object.defineProperty(parsed, '__role', { value: entry.role, enumerable: false });
      }
      fixtures.set(entry.id, parsed);
    } catch (error) {
      errors.push('fixture ' + String(entry.id) + ' could not be read: ' + error.message);
    }
  }

  for (const [role, count] of Object.entries(EXPECTED_ROLE_COUNTS)) {
    if (roleCounts[role] !== count) errors.push('fixture role count is invalid for ' + role);
  }
  for (const requiredId of REQUIRED_FIXTURE_IDS) {
    if (!fixtures.has(requiredId)) errors.push('required fixture is missing: ' + requiredId);
  }

  validateScenario(scenario, fixtures, errors);
  validateExpectedFixtures(fixtures, errors);

  return { errors, scenario, manifest, fixtures, fixtureHashes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await validateReferenceContract();

  if (result.errors.length) {
    console.error('Privattice reference contract: FAILED');
    for (const error of result.errors) console.error('- ' + error);
    process.exitCode = 1;
  } else {
    console.log('Privattice reference contract: PASS');
    console.log('Validated ' + result.fixtures.size + ' repository-authored synthetic fixtures and all workflow references.');
    console.log('Scope: specification and fixture integrity only; domain engine execution and restart/restore were NOT performed.');
    for (const [id, hash] of Object.entries(result.fixtureHashes)) {
      console.log(id + ' ' + hash);
    }
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { validateReferenceContract, validateSnapshot } from '../../scripts/verify-reference.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('C01 validates repository-owned fixture hashes and all expected outputs', async () => {
  const result = await validateReferenceContract({ root });
  assert.deepEqual(result.errors, []);
  assert.equal(result.fixtures.size, 9);
  assert.equal(result.scenario.execution_status, 'not_executed');
  assert.equal(result.scenario.engine_execution, false);
});

test('positive, cyclic and branching snapshots are valid; invalid snapshot exercises both rejection paths', async () => {
  const result = await validateReferenceContract({ root });

  for (const id of ['snapshot-positive', 'snapshot-cycle', 'snapshot-branching']) {
    assert.deepEqual(validateSnapshot(result.fixtures.get(id), id), []);
  }

  const invalid = validateSnapshot(result.fixtures.get('snapshot-invalid'), 'snapshot-invalid');
  assert.ok(invalid.some(error => error.includes('RELATIONSHIP_PROVENANCE_REQUIRED')));
  assert.ok(invalid.some(error => error.includes('RELATIONSHIP_ENDPOINT_NOT_FOUND')));

  const crossTenant = structuredClone(result.fixtures.get('snapshot-positive'));
  crossTenant.relationships[0].tenant_id = 'tenant:other';
  assert.ok(validateSnapshot(crossTenant).some(error => error.includes('TENANT_SCOPE_MISMATCH')));
});

test('validator rejects missing actions, expected results, output fixtures and invariants', async () => {
  const baseline = await validateReferenceContract({ root });

  const missingAction = structuredClone(baseline.scenario);
  missingAction.workflow[0].action = '';
  assert.ok((await validateReferenceContract({ root, scenario: missingAction })).errors.some(error => error.includes('missing an action')));

  const missingExpected = structuredClone(baseline.scenario);
  delete missingExpected.workflow[1].expected_result;
  assert.ok((await validateReferenceContract({ root, scenario: missingExpected })).errors.some(error => error.includes('missing its expected result')));

  const missingOutput = structuredClone(baseline.scenario);
  delete missingOutput.workflow[1].expected_output_fixture_id;
  assert.ok((await validateReferenceContract({ root, scenario: missingOutput })).errors.some(error => error.includes('missing its expected-output fixture reference')));

  const missingInvariant = structuredClone(baseline.scenario);
  missingInvariant.invariants = missingInvariant.invariants.filter(item => item.id !== 'INV-03');
  assert.ok((await validateReferenceContract({ root, scenario: missingInvariant })).errors.some(error => error.includes('required invariant is missing')));
});

test('validator rejects missing provenance/license and unsafe fixture paths', async () => {
  const baseline = await validateReferenceContract({ root });

  const missingLicense = structuredClone(baseline.manifest);
  delete missingLicense.provenance.license;
  assert.ok((await validateReferenceContract({ root, manifest: missingLicense })).errors.some(error => error.includes('provenance/license')));

  const unsafePath = structuredClone(baseline.manifest);
  unsafePath.fixtures[0].path = '../../package.json';
  assert.ok((await validateReferenceContract({ root, manifest: unsafePath })).errors.some(error => error.includes('unsafe or out-of-repository fixture path')));

  const windowsPath = structuredClone(baseline.manifest);
  windowsPath.fixtures[0].path = 'tests/fixtures/privattice/C01/..\\\\..\\\\package.json';
  assert.ok((await validateReferenceContract({ root, manifest: windowsPath })).errors.some(error => error.includes('unsafe or out-of-repository fixture path')));
});

test('validator rejects unsupported versions, dangling fixture references and false engine-pass claims', async () => {
  const baseline = await validateReferenceContract({ root });

  const unsupported = structuredClone(baseline.scenario);
  unsupported.schema_version = 99;
  assert.ok((await validateReferenceContract({ root, scenario: unsupported })).errors.some(error => error.includes('unsupported scenario version')));

  const missingReference = structuredClone(baseline.scenario);
  missingReference.fixture_ids.analysis = 'not-a-fixture';
  assert.ok((await validateReferenceContract({ root, scenario: missingReference })).errors.some(error => error.includes('fixture reference is missing or unknown')));

  const falsePass = structuredClone(baseline.scenario);
  falsePass.claims_engine_passed = true;
  assert.ok((await validateReferenceContract({ root, scenario: falsePass })).errors.some(error => error.includes('must not claim an unimplemented engine passed')));
});

test('validator rejects tampered fixture hashes', async () => {
  const baseline = await validateReferenceContract({ root });
  const tampered = structuredClone(baseline.manifest);
  tampered.fixtures[0].sha256 = 'sha256:' + '0'.repeat(64);
  assert.ok((await validateReferenceContract({ root, manifest: tampered })).errors.some(error => error.includes('fixture hash mismatch')));
});

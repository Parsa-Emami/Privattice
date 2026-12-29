import { spawnSync } from 'node:child_process';
import { createHash, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const modulePath = 'github.com/Parsa-Emami/Privattice';
export const required = Object.freeze({
  'cmd/privattice': ['TestEngineMetadataAdvertisesContractValidation','TestSnapshotStorageMetadataAndCommitRoute','TestGracefulShutdownClosesTheListener','TestC29RealStorageReadiness'],
  'internal/graph': ['TestC12TicketExpiryReplayScopeAndUnavailable','TestC14ActiveTraversalCancellationAndDeadline','TestC14CycleEvidenceBound'],
  'internal/contracts': ['TestPositiveSnapshotFixtureIsAcceptedForValidationOnly','TestCompatibilityAndSemanticFixtures','TestCancellationAndDeadlineAreTypedAndRetryable'],
  'internal/storage': ['TestFileStoreCommitReplayConflictsAndTenantIsolation','TestDiskFullDoesNotPublishVisibleStateAndRetrySucceeds','TestRecoveryAfterAbruptProcessInterruption','TestCorruptManifestAndObjectsFailClosed','TestC10KillWriterPreservesCompletePriorOrNewRevision','TestC10VisibilityWaitsForDurableManifestAndResolvesLostAck','TestC10DiskAndQuotaFailurePreservePriorRevision','TestC24KillRetentionRecovery','TestC24UncertainRetirementRequiresReopen'],
  'tests': ['TestC05PublicStoreAPICommitsAndRestoresARealSnapshot','TestC06FixtureHashes','TestC06RuntimeRecoveryPreservesAuthority','TestC06ModifiedObjectFailsClosed','TestC06OrphanIsNotAuthority','TestC38PolicyFixtureHashesAndLimits','TestC38RetirementPreservesOtherAuthorityAndRejectsReplayAfterRestart','TestC37FixtureHashes','TestC37ValidationAndCommitRejectionPreserveAuthorityAfterRestart','TestC07FixtureHashes','TestC07VersionedParserRejectsUnsupportedInput','TestC07RejectedAndInterruptedImportPreservesAuthority','TestC07ValidationRouteRejectsDuplicateAndUnsupportedSource','TestC08FixtureHashes','TestC08StableIdentityAndReferenceHash','TestC08NormalizationDoesNotChangeAuthority','TestC08RawLimitAndCancellation','TestC09FixtureHashes','TestC09ConflictsRemainIndividuallyInspectable','TestC09RecoveryAndMissingEvidence','TestC10FixtureHashes','TestC10RepositoryCommitsWholeSnapshotAndRejectsPartial','TestC11FixtureHashes','TestC11ProjectionRebuildAndDeterminism','TestC11LimitsCycleAndCancellation','TestC12FixtureHashes','TestC12DiscardRebuildFromDurableInventory','TestC13FixtureHashes','TestC13ReferencePathsAndDeterminism','TestC13LimitsAndChangedGrant','TestC14FixtureHashes','TestC14HighDegreeAndExactBudgetBoundaries','TestC15FixtureHashes','TestC15ScoringFromDurableFacts','TestC15RankingCyclesAndBoundedCoverage','TestC16FixtureHashes','TestC16ExplicitPrecedenceAndRestart','TestC16MissingMalformedAndUnavailable','TestC17FixtureHashes','TestC17ReferenceRemovalAndAuthority','TestC17AlternatePathsCyclesAndLimits','TestC17HighDegreeBudget','TestC18FixtureHashes','TestC18SemanticDiffReorderEvidenceAndRestart','TestC18MissingMalformedAndUnavailable','TestC19FixtureHashes','TestC19PrivateOwnerBoundary','TestC20FixtureHashes','TestC20DurableHistoryAndInterruptedImport','TestC20HistoryRejectsSymlinkObject','TestC21FixtureHashes','TestC22FixtureHashes','TestC23FixtureHashes','TestC23PortableReportDurableBinding','TestC23PartialAndEmptyReport','TestC24FixtureHashes','TestC24RetentionRejectsReplayAndInvalidatesAuthority','TestC24RejectUnsafeRetentionInputs','TestC25FixtureHashes','TestC25RedactionConsistencyAndNoMapping','TestC25PartialAndEmptyRedaction','TestC26FixtureHashes','TestC26BoundedWorkloadAndSemanticDeterminism','TestC26OverloadCycleAndCancellation'],
});
export function collectEngineTests(output) {
  const packages = new Map();
  for (const line of output.split('\n').filter(Boolean)) {
    const event = JSON.parse(line);
    if (!event.Package) continue;
    if (!packages.has(event.Package)) packages.set(event.Package, { tests: new Set(), passed: false });
    const entry = packages.get(event.Package);
    if (event.Action === 'pass' && event.Test) entry.tests.add(event.Test);
    if (event.Action === 'pass' && !event.Test) entry.passed = true;
    if (event.Action === 'fail') throw new Error('Go test failed: ' + event.Package + ' ' + (event.Test ?? ''));
  }
  for (const [suffix, tests] of Object.entries(required)) {
    const entry = packages.get(modulePath + '/' + suffix);
    if (!entry?.passed || tests.some(name => !entry.tests.has(name))) throw new Error('Missing passed engine tests: ' + suffix);
  }
  return Object.fromEntries([...packages].sort(([a],[b]) => a.localeCompare(b)).map(([name,p]) => [name,{ passed:p.passed, tests:[...p.tests].sort() }]));
}
export function verifyFixtureManifest() {
  const manifest = JSON.parse(readFileSync(resolve(root,'tests/fixtures/privattice/C06/manifest.json'),'utf8'));
  if (manifest.schema_version !== 1 || manifest.license !== 'Apache-2.0' || manifest.provenance?.contains_real_customer_data !== false || manifest.fixtures.length !== 2) throw new Error('Invalid fixture manifest');
  const expected = new Set(['positive','tenant-mismatch']);
  for (const f of manifest.fixtures) {
    if (!expected.delete(f.id) || f.license !== 'Apache-2.0' || !/^tests\/fixtures\/privattice\/C06\/commit-[a-z-]+\.json$/.test(f.path)) throw new Error('Invalid fixture entry');
    const digest = 'sha256:' + createHash('sha256').update(readFileSync(resolve(root,f.path))).digest('hex');
    if (digest !== f.sha256) throw new Error('Fixture integrity mismatch: ' + f.id);
  }
  return manifest.fixtures.map(f => ({id:f.id,sha256:f.sha256,license:f.license}));
}
// Scope: signed CI evidence envelope verification, not production snapshot signing.
export function signEvidence(payload, key) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return { payload: bytes.toString('base64'), signature: sign(null, bytes, key).toString('base64') };
}
export function verifyEvidence(envelope, trustedKey, { source, now, lastRevision }) {
  if (!envelope || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') throw new Error('Missing evidence');
  const bytes = Buffer.from(envelope.payload, 'base64');
  if (!verify(null, bytes, trustedKey, Buffer.from(envelope.signature, 'base64'))) throw new Error('Untrusted evidence signature');
  const payload = JSON.parse(bytes.toString('utf8'));
  if (payload.schema_version !== 1 || payload.source !== source || payload.passed !== true || !Number.isSafeInteger(payload.revision) || payload.revision <= lastRevision ||
    !Number.isSafeInteger(payload.issued_at) || !Number.isSafeInteger(payload.expires_at) || payload.issued_at > now || payload.expires_at <= now || payload.expires_at <= payload.issued_at) throw new Error('Stale, expired or invalid evidence');
  return payload;
}
function main() {
  const lock = JSON.parse(readFileSync(resolve(root,'docs/engineering/toolchain-lock.json'),'utf8'));
  const env = { ...process.env, GOTOOLCHAIN:'local', GOWORK:'off', GOPROXY:'off', GOSUMDB:'off' };
  function run(args) {
    const result = spawnSync('go',args,{cwd:root,env,encoding:'utf8',maxBuffer:32*1024*1024,timeout:240000});
    if (result.error || result.status !== 0) { process.stderr.write(result.stdout ?? ''); process.stderr.write(result.stderr ?? ''); throw result.error ?? new Error('go '+args.join(' ')+' failed'); }
    return result.stdout;
  }
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('C06 runtime acceptance requires Linux amd64');
  if (process.version !== 'v'+lock.runtimes.node.version) throw new Error('Node pin mismatch');
  const go = run(['version']).trim();
  if (go !== 'go version go'+lock.runtimes.go.version+' linux/amd64') throw new Error('Go pin mismatch: '+go);
  const fixtures = verifyFixtureManifest();
  run(['mod','verify']);
  const output = run(['test','-count=1','-race','-json','./...']);
  const packages = collectEngineTests(output);
  const git = spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'});
  if (git.status !== 0 || !/^[a-f0-9]{40}$/.test(git.stdout.trim())) throw new Error('Source commit unavailable');
  const report = { schema_version:1, commit_id:'C06', source:git.stdout.trim(), go, node:process.version, fixtures, packages, passed:true, scope:'actual Linux engine tests; no release or production signer claim' };
  const destination = process.argv[2];
  if (destination) writeFileSync(resolve(destination),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(report,null,2));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

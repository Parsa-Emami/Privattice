import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { collectEngineTests, required, signEvidence, verifyEvidence, verifyFixtureManifest } from '../../scripts/verify-engine-tests.mjs';

test('C06 fixture inventory is licensed and hash-pinned', () => assert.equal(verifyFixtureManifest().length,2));

test('C06 rejects missing, skipped and failed engine test collection', () => {
  const events = Object.entries(required).flatMap(([suffix,names]) => {
    const Package = 'github.com/Parsa-Emami/Privattice/'+suffix;
    return [...names.map(Test=>({Package,Test,Action:'pass'})),{Package,Action:'pass'}];
  });
  const encode = rows => rows.map(row=>JSON.stringify(row)).join('\n');
  assert.deepEqual(Object.keys(collectEngineTests(encode(events))).sort(), Object.keys(required).map(suffix=>'github.com/Parsa-Emami/Privattice/'+suffix).sort());
  for (const [suffix,names] of Object.entries(required)) {
    const pkg = 'github.com/Parsa-Emami/Privattice/'+suffix;
    for (const name of names) {
      assert.throws(()=>collectEngineTests(encode(events.filter(row=>row.Package!==pkg || row.Test!==name))),/Missing passed engine tests/);
    }
  }
  assert.throws(()=>collectEngineTests(encode(events.slice(1))),/Missing passed engine tests/);
  assert.throws(()=>collectEngineTests(encode([{...events[0],Action:'skip'},...events.slice(1)])),/Missing passed engine tests/);
  assert.throws(()=>collectEngineTests(encode([{...events[0],Action:'fail'},...events.slice(1)])),/Go test failed/);
});

test('C06 signed synthetic evidence fails closed on corruption, missing evidence, untrusted signer, expiry and replay', () => {
  const trusted = generateKeyPairSync('ed25519');
  const stranger = generateKeyPairSync('ed25519');
  const payload = {schema_version:1,source:'a'.repeat(40),revision:2,issued_at:100,expires_at:200,passed:true};
  const options = {source:payload.source,now:150,lastRevision:1};
  const envelope = signEvidence(payload,trusted.privateKey);
  assert.deepEqual(verifyEvidence(envelope,trusted.publicKey,options),payload);
  const modified = Buffer.from(envelope.payload,'base64'); modified[0] ^= 1;
  assert.throws(()=>verifyEvidence({...envelope,payload:modified.toString('base64')},trusted.publicKey,options),/Untrusted evidence signature/);
  assert.throws(()=>verifyEvidence(null,trusted.publicKey,options),/Missing evidence/);
  assert.throws(()=>verifyEvidence(signEvidence(payload,stranger.privateKey),trusted.publicKey,options),/Untrusted evidence signature/);
  for (const changed of [{now:200},{lastRevision:2},{source:'b'.repeat(40)},{now:99}]) {
    assert.throws(()=>verifyEvidence(envelope,trusted.publicKey,{...options,...changed}),/Stale, expired or invalid evidence/);
  }
});

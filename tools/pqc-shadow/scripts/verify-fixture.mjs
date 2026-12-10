import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { verifyDetachedShadow, linkToCandidateEvidenceSet, assertNoCanonicalEscalation, PROFILE, BASE_COMMIT } from '../src/core-shadow-bridge.mjs';

const readJson=n=>JSON.parse(readFileSync(new URL(`../fixtures/${n}`,import.meta.url),'utf8'));
const read=n=>readFileSync(new URL(`../fixtures/${n}`,import.meta.url));
export function fixtureInput() {return {
 evidence:readJson('evidence.json'), envelope:readJson('signing-envelope.json'), payload:readJson('payload.json'),
 signedBytes:read('signed-input.bin'),signature:read('signature.bin'),publicPem:read('public.pem').toString('utf8'),publicDer:read('public.spki.der'),
 trust:readJson('trust-store.lab.json'),nowIso:'2026-10-31T20:24:08+00:00',
};}
export function verifyFixture(){
 const x=fixtureInput();const verdict=verifyDetachedShadow(x);
 if(verdict.crypto_integrity!=='PASS')throw Error('G_PQC_3_FAIL_CLOSED:'+verdict.reason_codes.join(','));
 assertNoCanonicalEscalation(verdict);
 const pointer=linkToCandidateEvidenceSet({eventRef:x.evidence.event_ref,artifactSha256:createHash('sha256').update(x.signature).digest('hex'),verified:verdict});
 const source=new URL('../../../src/runtime/platform-core/canonical-payload-hash.ts',import.meta.url);
 const actual=spawnSync('git',['hash-object',source.pathname],{encoding:'utf8'}).stdout.trim();
 const expected='0ac8628d959e3d0e2f9b03e7b2f53637a2c38860';
 if(actual!==expected)throw Error('SOURCE_GIT_BLOB_MISMATCH');
 return {gate:'G-PQC-3',version:'V0.4-CANDIDATE',baseline:BASE_COMMIT,source_blob_sha:actual,crypto_fixture_verdict:verdict.crypto_integrity,
   signed_evt_ref:x.evidence.event_ref,signature_bytes:x.signature.length,signing_preimage_sha256:verdict.signing_input_sha256,
   signature_sha256:verdict.signature_sha256,artifact_pointer_proposal:pointer,
   integration_scope:'PINNED_EXACT_CORE_HASH_SOURCE_IN_LOCAL_LAB',actual_repository_test:'NOT_EXECUTED',
   independent_witness:'NOT_ISSUED',authority:'NOT_VERIFIED',canonical_evt:'NOT_ISSUED',opc:'NOT_ISSUED',
   release:'HOLD',status:'PARTIAL_PASS_LAB_ONLY'};
}
if(process.argv[1]?.endsWith('verify-fixture.mjs')) {
 try{const r=verifyFixture(); console.log(JSON.stringify(r,null,2)); if(process.argv.includes('--write-result'))writeFileSync(new URL('../docs/GATE_RESULT.json',import.meta.url),JSON.stringify(r,null,2)+'\n');}
 catch(e){console.error(JSON.stringify({gate:'G-PQC-3',status:'FAIL_CLOSED',error:String(e.message)}));process.exitCode=1;}
}

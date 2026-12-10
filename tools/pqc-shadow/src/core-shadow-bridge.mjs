/**
 * HBCE-PQC-001 / G-PQC-3 / V0.4 CANDIDATE
 * Read-only cryptographic sidecar for a pinned WP-00 source snapshot.
 * It never calls the canonical append service, dispatch engine or OPC issuer.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  computePlatformCorePayloadSha256,
  canonicalizePlatformCorePayloadPreimage,
} from '../../../src/runtime/platform-core/canonical-payload-hash.ts';

export const BASE_COMMIT = 'e6ffbefbb491b8bc720dd3c926e2fb5cdc3dca90';
export const PROFILE = 'HBCE-PQC-001-MLDSA65-SHADOW-V0.4-CANDIDATE';
export const SIGNING_DOMAIN = 'HBCE/PQC/SHADOW/ML-DSA-65/V0.4';
export const OPENSSL_CONTEXT = 'HBCE-PQC-CORE-V04';
export const LAB_ONLY = 'SHADOW_LAB_ONLY';
const HEX = /^[a-f0-9]{64}$/;
const ROOT_FIELDS = ['profile_id', 'domain', 'baseline_commit', 'event_ref', 'payload_sha256', 'subject_ref', 'purpose', 'nonce_sha256'];
const SIGNING_FIELDS = ['algorithm', 'domain', 'profile_id', 'key_id', 'input_sha256', 'evidence', 'signature_context'];

const hash = x => createHash('sha256').update(x).digest('hex');
const assert = (p, why) => { if (!p) throw Error(why); };
const exact = (x, keys) => assert(x && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype &&
  JSON.stringify(Object.keys(x).sort()) === JSON.stringify([...keys].sort()), 'SCHEMA_DRIFT');
const rejectInvalidUnicode = (s) => {
  assert(typeof s === 'string', 'STRING_REQUIRED');
  // Require well-formed UTF-16. Node JSON.stringify otherwise escapes lone surrogates.
  assert(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(s), 'ILL_FORMED_UNICODE');
};
const walkUnicode = (x) => {
  if (typeof x === 'string') rejectInvalidUnicode(x);
  else if (Array.isArray(x)) x.forEach(walkUnicode);
  else if (x && typeof x === 'object') { for (const k of Object.keys(x)) { rejectInvalidUnicode(k); walkUnicode(x[k]); }}
};

/** Signed evidence is a separate object. Never add fields to canonical EVT / OPC. */
export function createShadowEvidence({eventRef, subjectRef, nonceSha256, payload}) {
  assert(typeof eventRef === 'string' && /^SHADOW-EVT-PQC-[0-9]{4}$/.test(eventRef), 'SHADOW_EVENT_ID_REQUIRED');
  assert(typeof subjectRef === 'string' && subjectRef === 'LAB-ONLY-NON-AUTHORITATIVE', 'NO_HUMAN_AUTHORITY');
  assert(typeof nonceSha256 === 'string' && HEX.test(nonceSha256), 'NONCE_INVALID');
  assert(payload && typeof payload === 'object' && !Array.isArray(payload), 'PAYLOAD_INVALID');
  walkUnicode(payload);
  // Same payload preimage as the exact imported WP-00 source, not a generic RFC8785 claim.
  const payloadSha = computePlatformCorePayloadSha256(payload);
  return {
    profile_id: PROFILE,
    domain: SIGNING_DOMAIN,
    baseline_commit: BASE_COMMIT,
    event_ref: eventRef,
    payload_sha256: payloadSha,
    subject_ref: subjectRef,
    purpose: LAB_ONLY,
    nonce_sha256: nonceSha256,
  };
}

export function makeSignedInput(evidence, keyId) {
  exact(evidence, ROOT_FIELDS);
  assert(evidence.profile_id === PROFILE && evidence.domain === SIGNING_DOMAIN && evidence.baseline_commit === BASE_COMMIT && evidence.purpose === LAB_ONLY && evidence.subject_ref === 'LAB-ONLY-NON-AUTHORITATIVE', 'PROFILE_OR_AUTHORITY_MISMATCH');
  assert(/^SHADOW-EVT-PQC-[0-9]{4}$/.test(evidence.event_ref) && HEX.test(evidence.payload_sha256) && HEX.test(evidence.nonce_sha256), 'INCOMPLETE_BINDING');
  assert(/^sha256-spki:[a-f0-9]{64}$/.test(keyId), 'KEY_ID_INVALID');
  const input = {
    algorithm: 'ML-DSA-65', domain: SIGNING_DOMAIN, profile_id: PROFILE,
    key_id: keyId, input_sha256: evidence.payload_sha256,
    evidence, signature_context: OPENSSL_CONTEXT,
  };
  // Include domain separator and fixed Node/Core preimage. All fields are covered.
  const bytes = Buffer.concat([Buffer.from(SIGNING_DOMAIN + '\0', 'utf8'), Buffer.from(canonicalizePlatformCorePayloadPreimage(input), 'utf8')]);
  return {envelope: input, bytes};
}

export function verifyDetachedShadow({evidence, envelope, payload, signedBytes, signature, publicPem, publicDer, trust, nowIso}) {
  try {
    exact(evidence, ROOT_FIELDS);
    exact(envelope, SIGNING_FIELDS);
    assert(payload && typeof payload === 'object', 'PAYLOAD_MISSING');
    walkUnicode(payload); walkUnicode(evidence); walkUnicode(envelope);
    assert(evidence.profile_id === PROFILE && evidence.baseline_commit === BASE_COMMIT && evidence.domain === SIGNING_DOMAIN && evidence.purpose === LAB_ONLY, 'PROFILE_MISMATCH');
    assert(evidence.subject_ref === 'LAB-ONLY-NON-AUTHORITATIVE', 'AUTHORITY_ESCALATION');
    assert(/^SHADOW-EVT-PQC-[0-9]{4}$/.test(evidence.event_ref), 'NOT_SHADOW_EVENT');
    assert(evidence.payload_sha256 === computePlatformCorePayloadSha256(payload), 'PAYLOAD_BINDING_INVALID');
    assert(envelope.algorithm === 'ML-DSA-65' && envelope.domain === SIGNING_DOMAIN && envelope.signature_context === OPENSSL_CONTEXT && envelope.profile_id === PROFILE && envelope.input_sha256 === evidence.payload_sha256, 'ENVELOPE_PROFILE_INVALID');
    assert(JSON.stringify(envelope.evidence) === JSON.stringify(evidence), 'ENVELOPE_EVIDENCE_MISMATCH');
    const fresh = makeSignedInput(evidence, envelope.key_id);
    assert(Buffer.compare(fresh.bytes, signedBytes) === 0, 'SIGNING_PREIMAGE_MISMATCH');
    assert(Buffer.isBuffer(publicDer) && publicDer.length === 1974, 'PUBLIC_KEY_INVALID');
    assert(Buffer.isBuffer(signature) && signature.length === 3309, 'SIGNATURE_FORMAT_INVALID');
    assert(trust && trust.profile_id === PROFILE && trust.purpose === LAB_ONLY && trust.key_id === envelope.key_id && trust.algorithm === 'ML-DSA-65' && trust.scope === 'NON_CANONICAL_LAB', 'TRUST_PROFILE_UNKNOWN');
    assert(envelope.key_id === 'sha256-spki:' + hash(publicDer) && trust.public_key_sha256 === hash(publicDer), 'KEY_BINDING_MISMATCH');
    assert(typeof nowIso === 'string' && Number.isFinite(Date.parse(nowIso)), 'TIME_UNKNOWN');
    assert(typeof trust.not_before === 'string' && typeof trust.not_after === 'string' && Number.isFinite(Date.parse(trust.not_before)) && Number.isFinite(Date.parse(trust.not_after)) && Date.parse(nowIso) >= Date.parse(trust.not_before) && Date.parse(nowIso) <= Date.parse(trust.not_after), 'KEY_OUTSIDE_VALIDITY');
    assert(trust.revoked_at === null, 'KEY_REVOKED');
    const armored = '-----BEGIN PUBLIC KEY-----\n' + publicDer.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END PUBLIC KEY-----\n';
    assert(typeof publicPem === 'string' && publicPem.replace(/\s/g,'') === armored.replace(/\s/g,''), 'PUBLIC_PEM_DER_MISMATCH');
    const work = mkdtempSync(join(tmpdir(),'hbce-pqc3-'));
    let cryptoValid = false;
    try {
      const inPath = join(work,'input.bin'), sigPath=join(work,'signature.bin'), pubPath=join(work,'public.pem');
      writeFileSync(inPath,signedBytes); writeFileSync(sigPath,signature); writeFileSync(pubPath,armored);
      const p=spawnSync('openssl',['pkeyutl','-verify','-pubin','-inkey',pubPath,'-in',inPath,'-sigfile',sigPath,'-pkeyopt',`context-string:${OPENSSL_CONTEXT}`],{encoding:'utf8',timeout:15000,maxBuffer:128000});
      assert(!p.error, 'OPENSSL_NOT_AVAILABLE');
      cryptoValid = p.status === 0;
    } finally { rmSync(work,{recursive:true,force:true}); }
    assert(cryptoValid, 'SIGNATURE_INVALID');
    return Object.freeze({crypto_integrity:'PASS', reason_codes:[], signature_sha256:hash(signature), signing_input_sha256:hash(signedBytes), payload_sha256:evidence.payload_sha256,
      authority_verdict:'NOT_VERIFIED', official_opc:'NOT_ISSUED', canonical_evt:'NOT_ISSUED', release:'HOLD', provenance:'SELF_LAB_ONLY'});
  } catch(e) {
    const code=String(e?.message??'UNKNOWN');
    return Object.freeze({crypto_integrity:code==='TIME_UNKNOWN'||code==='TRUST_PROFILE_UNKNOWN'||code==='OPENSSL_NOT_AVAILABLE'?'UNKNOWN':'FAIL', reason_codes:[code],
      authority_verdict:'NOT_VERIFIED', official_opc:'NOT_ISSUED', canonical_evt:'NOT_ISSUED', release:'HOLD', provenance:'SELF_LAB_ONLY'});
  }
}

export function linkToCandidateEvidenceSet({eventRef, artifactSha256, verified}) {
  assert(verified?.crypto_integrity === 'PASS', 'NO_CRYPTO_PASS');
  assert(verified.release === 'HOLD' && verified.official_opc === 'NOT_ISSUED' && verified.canonical_evt === 'NOT_ISSUED', 'MUST_REMAIN_SHADOW');
  assert(/^SHADOW-EVT-PQC-[0-9]{4}$/.test(eventRef) && HEX.test(artifactSha256), 'REFERENCE_INVALID');
  // Pointer proposal only; NEVER mutate canonical evidence_set or use evt_reference / opc_reference.
  return Object.freeze({record_class:'NON_CANONICAL_PQC_ARTIFACT_POINTER_PROPOSAL',event_ref:eventRef, artifact_sha256:artifactSha256,
    target_field:'artifact_references', eligible_for_schema_registry:false, eligible_for_persistence:false,
    producer_registered:false, operational_authority:'NONE', release:'HOLD'});
}

export function assertNoCanonicalEscalation(obj) {
  assert(obj && obj.official_opc === 'NOT_ISSUED' && obj.canonical_evt === 'NOT_ISSUED' && obj.release === 'HOLD', 'CANONICAL_ESCALATION_DENIED');
}

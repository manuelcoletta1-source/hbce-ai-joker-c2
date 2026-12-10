/**
 * G-PQC-3 candidate - read-only pure preimage constructor.
 * Imports the unchanged existing Platform Core canonical payload hash code.
 * Does not verify cryptographic signatures or issue any authorization/EVT/OPC.
 * WARNING: NO claim of general RFC 8785 conformance. This is a pinned local profile.
 */
import { createHash } from 'node:crypto';
import {
  canonicalizePlatformCorePayloadPreimage,
  computePlatformCorePayloadSha256,
} from '../canonical-payload-hash';

const BASE = 'e6ffbefbb491b8bc720dd3c926e2fb5cdc3dca90' as const;
const PROFILE = 'HBCE-PQC-001-MLDSA65-SHADOW-V0.4-CANDIDATE' as const;
const DOMAIN = 'HBCE/PQC/SHADOW/ML-DSA-65/V0.4' as const;
const CONTEXT = 'HBCE-PQC-CORE-V04' as const;
const HEX = /^[a-f0-9]{64}$/;

export function createPqcShadowSigningPreimage(input: Readonly<{
  eventRef: string;
  labPayload: Readonly<Record<string, unknown>>;
  nonceSha256: string;
  keyId: string;
}>) {
  if (!/^SHADOW-EVT-PQC-[0-9]{4}$/.test(input.eventRef) ||
      !HEX.test(input.nonceSha256) ||
      !/^sha256-spki:[a-f0-9]{64}$/.test(input.keyId)) {
    throw new Error('HBCE_PQC_SHADOW_SCOPE_INVALID');
  }
  const payloadSha256 = computePlatformCorePayloadSha256(input.labPayload);
  const evidence = {
    profile_id: PROFILE, domain: DOMAIN, baseline_commit: BASE,
    event_ref: input.eventRef, payload_sha256: payloadSha256,
    subject_ref: 'LAB-ONLY-NON-AUTHORITATIVE',
    purpose: 'SHADOW_LAB_ONLY', nonce_sha256: input.nonceSha256,
  };
  const envelope = {
    algorithm: 'ML-DSA-65',domain: DOMAIN,profile_id: PROFILE,
    key_id: input.keyId,input_sha256: payloadSha256,
    evidence,signature_context: CONTEXT,
  };
  const preimage = Buffer.concat([
    Buffer.from(DOMAIN + '\0', 'utf8'),
    Buffer.from(canonicalizePlatformCorePayloadPreimage(envelope), 'utf8'),
  ]);
  return Object.freeze({
    evidence: Object.freeze(evidence),
    envelope: Object.freeze(envelope),
    preimage,
    preimageSha256: createHash('sha256').update(preimage).digest('hex'),
    sourceCommit: BASE,
    canonicalEvt: 'NOT_ISSUED' as const,
    officialOpc: 'NOT_ISSUED' as const,
    release: 'HOLD' as const,
  });
}

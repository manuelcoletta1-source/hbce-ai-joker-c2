/** HBCE G-PQC-3 V0.4. Contract proposal; NOT a canonically registered producer. */
export type PqcIntegrityVerdict = 'PASS' | 'FAIL' | 'UNKNOWN';
export type PqcReleaseState = 'HOLD';
export type ShadowPqcProof = Readonly<{
  kind: 'NON_CANONICAL_SHADOW_CRYPTO_EVIDENCE';
  profile_id: 'HBCE-PQC-001-MLDSA65-SHADOW-V0.4-CANDIDATE';
  baseline_commit: 'e6ffbefbb491b8bc720dd3c926e2fb5cdc3dca90';
  event_ref: string;
  core_payload_sha256: string;
  signing_preimage_sha256: string;
  public_key_sha256: string;
  signature_sha256: string;
  crypto_integrity: PqcIntegrityVerdict;
  authority_verdict: 'NOT_VERIFIED';
  canonical_evt: 'NOT_ISSUED';
  official_opc: 'NOT_ISSUED';
  qualified_signature: false;
  release: PqcReleaseState;
  custody: 'LAB_ONLY_UNATTESTED';
}>;

/** No right to dispatch, append or issue OPC can be derived from this type. */
export type CandidateArtifactReference = Readonly<{
  kind: 'NON_CANONICAL_ARTIFACT_POINTER_PROPOSAL';
  event_ref: string;
  sha256: string;
  registry_approved: false;
  persisted: false;
  release: 'HOLD';
}>;

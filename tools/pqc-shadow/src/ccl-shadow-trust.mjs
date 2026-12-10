/**
 * CCL V0.3 R2 laboratory trust boundary.
 * Ed25519 governance is classical, not PQC.
 * No operational authorization or canonical issuance.
 */

import {
  createHash,
  createPublicKey,
  verify
} from "node:crypto";

import {
  prepareCclShadowBytes
} from "./ccl-shadow-byte-contract.mjs";

import {
  verifyCclLabSignature
} from "./ccl-shadow-signature.mjs";

const hash = bytes =>
  createHash("sha256").update(bytes).digest("hex");

const DOMAIN = Buffer.from(
  "HBCE/CCL/TRUST/LAB/V1\0"
);

const HEX = /^[a-f0-9]{64}$/;

const FIELDS = [
  "algorithm",
  "key_state",
  "not_after",
  "not_before",
  "profile_id",
  "profile_state",
  "public_key_sha256",
  "purpose",
  "tenant_id",
  "version"
].sort().join(",");

function requireCheck(ok, reason) {
  if (!ok) throw new Error(reason);
}

function strictTime(value) {
  requireCheck(
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
      .test(value),
    "CCL_TIME_REQUIRED"
  );

  const t = Date.parse(value);

  requireCheck(
    Number.isFinite(t) &&
    new Date(t).toISOString() === value,
    "CCL_TIME_INVALID"
  );

  return t;
}

export function verifyLabTrustBundle(
  input, external
) {
  requireCheck(
    external &&
    typeof external.rootSha256 === "string" &&
    HEX.test(external.rootSha256) &&
    typeof external.bundleSha256 === "string" &&
    HEX.test(external.bundleSha256),
    "CCL_EXTERNAL_TRUST_REQUIRED"
  );

  requireCheck(
    Buffer.isBuffer(input.rootDer) &&
    input.rootDer.length === 44 &&
    Buffer.isBuffer(input.bundleBytes) &&
    input.bundleBytes.length > 0 &&
    input.bundleBytes.length <= 8192 &&
    Buffer.isBuffer(input.bundleSignature) &&
    input.bundleSignature.length === 64,
    "CCL_TRUST_INPUT_INVALID"
  );

  const rootDer = Buffer.from(input.rootDer);
  const bytes = Buffer.from(input.bundleBytes);
  const signature = Buffer.from(
    input.bundleSignature
  );

  requireCheck(
    hash(rootDer) === external.rootSha256,
    "CCL_GOVERNANCE_ROOT_MISMATCH"
  );

  requireCheck(
    hash(bytes) === external.bundleSha256,
    "CCL_BUNDLE_DIGEST_MISMATCH"
  );

  const root = createPublicKey({
    key: rootDer,
    format: "der",
    type: "spki"
  });

  requireCheck(
    root.asymmetricKeyType === "ed25519",
    "CCL_GOVERNANCE_ALGORITHM_INVALID"
  );

  requireCheck(
    verify(
      null,
      Buffer.concat([DOMAIN, bytes]),
      root,
      signature
    ),
    "CCL_GOVERNANCE_SIGNATURE_INVALID"
  );

  // Reuse canonical byte validation, not its
  // separate CCL evidence signing domain.

  prepareCclShadowBytes(bytes);

  const bundle = JSON.parse(
    bytes.toString("utf8")
  );

  requireCheck(
    Object.keys(bundle).sort().join(",") ===
      FIELDS,
    "CCL_BUNDLE_SCHEMA_INVALID"
  );

  requireCheck(
    bundle.purpose === "SHADOW_LAB_ONLY" &&
    bundle.tenant_id === "HBCE-LAB-TENANT" &&
    bundle.profile_id === "CCL-MLDSA65-LAB" &&
    bundle.version === "LAB-1" &&
    bundle.algorithm === "ML-DSA-65" &&
    typeof bundle.public_key_sha256 === "string" &&
    HEX.test(bundle.public_key_sha256),
    "CCL_BUNDLE_SCOPE_INVALID"
  );

  requireCheck(
    bundle.key_state === "ACTIVE",
    "CCL_KEY_STATE_BLOCKED"
  );

  requireCheck(
    bundle.profile_state === "ACTIVE",
    "CCL_PROFILE_STATE_BLOCKED"
  );

  const now = strictTime(external.nowIso);
  const from = strictTime(bundle.not_before);
  const until = strictTime(bundle.not_after);

  requireCheck(
    from < until && now >= from && now < until,
    "CCL_BUNDLE_OUTSIDE_VALIDITY"
  );

  return Object.freeze({
    kind: "NON_CANONICAL_LAB_TRUST_RESULT",
    governance_signature_verified: true,
    external_bundle_digest_matched: true,
    signer_spki_sha256: bundle.public_key_sha256,
    governance_algorithm: "Ed25519",
    pqc_governance_root: false,
    authenticated_trust_bundle: false,
    trusted_time_verified: false,
    authority: "NOT_VERIFIED",
    operational_status: "BLOCKED",
    release: "HOLD"
  });
}

export function verifyCclGovernedLab(
  input, external
) {
  const trust = verifyLabTrustBundle(
    input, external
  );

  const proof = verifyCclLabSignature(
    input.evidence,
    trust.signer_spki_sha256
  );

  return Object.freeze({
    kind: "NON_CANONICAL_CCL_GOVERNED_LAB",
    trust,
    proof,
    crypto_integrity: proof.crypto_integrity,
    historical_status: "INDETERMINATE",
    authority: "NOT_VERIFIED",
    operational_status: "BLOCKED",
    persisted: false,
    canonical_evt: "NOT_ISSUED",
    opc: "NOT_ISSUED",
    release: "HOLD"
  });
}

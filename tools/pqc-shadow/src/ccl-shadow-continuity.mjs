/**
 * CCL V0.3 R2 continuity laboratory.
 * Restricted final package and hash renewal proposal.
 * No canonical record or operational authority.
 */

import {
  createHash, X509Certificate
} from "node:crypto";

import {
  prepareCclShadowBytes
} from "./ccl-shadow-byte-contract.mjs";

import {
  verifyCclGovernedLab
} from "./ccl-shadow-trust.mjs";

import {
  verifyCclLabTimeProof
} from "./ccl-shadow-time.mjs";

function digest(bytes, algorithm) {
  const allowed = {
    "SHA-256": "sha256",
    "SHA-512": "sha512"
  };

  if (!Object.hasOwn(allowed, algorithm)) {
    throw new Error("CCL_DIGEST_NOT_ALLOWED");
  }

  return Object.freeze({
    algorithm,
    value: createHash(allowed[algorithm])
      .update(bytes).digest("hex")
  });
}

function verifiedPackage(input, external) {

  const governed = verifyCclGovernedLab(
    input, external
  );

  const signerPin =
    governed.trust.signer_spki_sha256;

  const time = verifyCclLabTimeProof(
    input, {
      tsaCertSha256: external.tsaCertSha256,
      querySha256: external.querySha256,
      signerSpkiSha256: signerPin
    }
  );

  if (
    governed.crypto_integrity !== "PASS" ||
    governed.trust.governance_signature_verified
      !== true ||
    time.lab_timestamp_response_verified !== true ||
    governed.release !== "HOLD" ||
    time.release !== "HOLD"
  ) {
    throw new Error("CCL_PACKAGE_BOUNDARY_INVALID");
  }

  const bytes = Buffer.from(JSON.stringify({
    payload: JSON.parse(
      input.evidence.payloadBytes.toString("utf8")
    ),
    signatures: [
      input.evidence.signatureBase64url
    ],
    time_proof: {
      query: input.query.toString("base64url"),
      response: input.response.toString("base64url"),
      tsa_certificate: new X509Certificate(
        input.tsaCertificate
      ).raw.toString("base64url")
    }
  }));

  prepareCclShadowBytes(bytes);

  return {bytes, governed, time};
}

export function verifyCclLabPackage(
  input, external
) {
  const {bytes, governed, time} =
    verifiedPackage(input, external);

  return Object.freeze({
    kind: "NON_CANONICAL_CCL_PACKAGE",
    package_digest: digest(bytes, "SHA-256"),
    package_bytes: bytes.length,
    signature_verified:
      governed.crypto_integrity === "PASS",
    governance_verified_in_lab:
      governed.trust.governance_signature_verified,
    timestamp_verified_in_lab:
      time.lab_timestamp_response_verified,
    historical_status: "INDETERMINATE",
    trusted_time_verified: false,
    authenticated_trust_bundle: false,
    authority: "NOT_VERIFIED",
    operational_status: "BLOCKED",
    canonical_evt: "NOT_ISSUED",
    opc: "NOT_ISSUED",
    persisted: false,
    release: "HOLD"
  });
}

export function prepareCclLabHashRenewal(
  input, external, originalBytes, previousDigest
) {
  if (
    !Buffer.isBuffer(originalBytes) ||
    originalBytes.length === 0 ||
    originalBytes.length > 65536
  ) {
    throw new Error("CCL_ORIGINAL_BYTES_REQUIRED");
  }

  const original = Buffer.from(originalBytes);

  if (
    !previousDigest ||
    previousDigest.algorithm !== "SHA-256" ||
    typeof previousDigest.value !== "string" ||
    !/^[a-f0-9]{64}$/.test(previousDigest.value)
  ) {
    throw new Error("CCL_PREVIOUS_DIGEST_REQUIRED");
  }

  const {bytes} = verifiedPackage(
    input, external
  );

  if (!bytes.equals(original)) {
    throw new Error("CCL_ORIGINAL_PACKAGE_MISMATCH");
  }

  const oldDigest = digest(original, "SHA-256");

  if (oldDigest.value !== previousDigest.value) {
    throw new Error("CCL_PREVIOUS_DIGEST_MISMATCH");
  }

  return Object.freeze({
    kind: "NON_CANONICAL_CCL_HASH_RENEWAL_PROPOSAL",
    renewal_type: "HASH",
    previous_digest: oldDigest,
    proposed_digest: digest(original, "SHA-512"),
    original_bytes_verified: true,
    old_record_modified: false,
    renewal_signed: false,
    renewal_time_proof_issued: false,
    renewal_record_issued: false,
    historical_status: "INDETERMINATE",
    authority: "NOT_VERIFIED",
    operational_status: "BLOCKED",
    persisted: false,
    canonical_evt: "NOT_ISSUED",
    opc: "NOT_ISSUED",
    release: "HOLD"
  });
}

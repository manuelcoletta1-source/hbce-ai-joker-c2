/**
 * HBCE CCL/PQC shadow projection.
 * Candidate baseline: HBCE-CCL-2027-0001 V0.3 R2.
 *
 * Not a CCL-EVIDENCE-1.1 record.
 * No signing, issuance, persistence or authority.
 */

import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";

import {
  verifyFixture
} from "../scripts/verify-fixture.mjs";

const digest = bytes => Object.freeze({
  algorithm: "SHA-256",
  value: createHash("sha256")
    .update(bytes).digest("hex")
});

const fixture = name => readFileSync(
  new URL("../fixtures/" + name, import.meta.url)
);

export function evaluateCclPqcShadow() {
  const receipt = verifyFixture();

  const pointer = receipt.artifact_pointer_proposal;

  if (
    receipt.crypto_fixture_verdict !== "PASS" ||
    receipt.authority !== "NOT_VERIFIED" ||
    receipt.canonical_evt !== "NOT_ISSUED" ||
    receipt.opc !== "NOT_ISSUED" ||
    receipt.release !== "HOLD" ||
    pointer.eligible_for_persistence !== false ||
    pointer.producer_registered !== false ||
    pointer.operational_authority !== "NONE"
  ) {
    throw new Error("CCL_SHADOW_BOUNDARY_INVALID");
  }

  const sourceDigest = digest(fixture("evidence.json"));

  const signatureDigest = digest(
    fixture("signature.bin")
  );

  const preimageDigest = digest(
    fixture("signed-input.bin")
  );

  if (
    signatureDigest.value !== receipt.signature_sha256 ||
    preimageDigest.value !== receipt.signing_preimage_sha256 ||
    pointer.artifact_sha256 !== signatureDigest.value
  ) {
    throw new Error("CCL_SHADOW_DIGEST_MISMATCH");
  }

  return Object.freeze({
    kind: "NON_CANONICAL_CCL_PQC_PROJECTION",
    ccl_baseline: "HBCE-CCL-2027-0001-V0.3-R2",
    pqc_event_ref: receipt.signed_evt_ref,
    pqc_integrity: "PASS",
    source_digest: sourceDigest,
    pqc_signature_digest: signatureDigest,
    pqc_preimage_digest: preimageDigest,
    ccl_historical_assessment: "INDETERMINATE",
    operational_status: "BLOCKED",
    ccl_record_issued: false,
    trusted_time_verified: false,
    authenticated_trust_bundle: false,
    registry_approved: false,
    persisted: false,
    authority: "NOT_VERIFIED",
    canonical_evt: "NOT_ISSUED",
    opc: "NOT_ISSUED",
    release: "HOLD"
  });
}

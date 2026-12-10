/**
 * IOSPACE receiver shadow qualification.
 * Upstream IPR contract preserved byte-for-byte.
 * No session, consumption or access authorization.
 */

import {
  createHash,
  createPublicKey
} from "node:crypto";

import {
  verifyIospaceHandoff
} from "./upstream/ipr-iospace-crypto";

export function preflightIospaceHandoff(
  input: unknown,
  trust: {
    issuerKeyId: string;
    publicDer: Buffer;
    expectedSpkiSha256: string;
    now: Date;
  }
) {
  let signatureVerified = false;

  try {
    if (
      !Buffer.isBuffer(trust.publicDer) ||
      trust.publicDer.length !== 44 ||
      !/^[a-f0-9]{64}$/.test(
        trust.expectedSpkiSha256
      )
    ) {
      throw new Error("TRUST_INVALID");
    }

    const der = Buffer.from(trust.publicDer);

    const fingerprint = createHash("sha256")
      .update(der).digest("hex");

    if (fingerprint !== trust.expectedSpkiSha256) {
      throw new Error("TRUST_PIN_MISMATCH");
    }

    const key = createPublicKey({
      key: der,
      format: "der",
      type: "spki"
    });

    signatureVerified = verifyIospaceHandoff(
      input,
      trust.issuerKeyId,
      key,
      trust.now
    );

  } catch {
    signatureVerified = false;
  }

  return Object.freeze({
    kind: "NON_CANONICAL_IOSPACE_PREFLIGHT",
    signature_verified: signatureVerified,
    persistent_authority_verified: false,
    tenant_binding_verified: false,
    handoff_consumed: false,
    session_created: false,
    runtime_access_granted: false,
    pqc_qualified: false,
    operational_status: "BLOCKED",
    release: "HOLD",
    opc: "NOT_ISSUED"
  } as const);
}

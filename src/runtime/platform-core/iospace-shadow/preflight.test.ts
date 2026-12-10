import {describe, expect, it} from "vitest";

import {
  createHash,
  generateKeyPairSync
} from "node:crypto";

import {
  IOSPACE_PROTOCOL,
  MATRIX_SIX_FRAMEWORKS,
  type IprIospacePayload
} from "./upstream/ipr-iospace-contract";

import {
  signIospaceHandoff
} from "./upstream/ipr-iospace-crypto";

import {
  preflightIospaceHandoff
} from "./preflight";

const hash = (b: Buffer | string) =>
  createHash("sha256")
    .update(b).digest("hex");

function fixture() {
  const keys = generateKeyPairSync("ed25519");

  const publicDer = keys.publicKey.export({
    format: "der",
    type: "spki"
  });

  const payload: IprIospacePayload = {
    protocol: IOSPACE_PROTOCOL,
    handoffId: "LAB-HANDOFF",
    humanIpr: "IPR-LAB000000000001",
    subjectId: "LAB-SUBJECT",
    onboardingId: "LAB-ONBOARDING",
    certificate05Id: "LAB-CERT-05",
    certificate05Sha256: hash("lab-cert-05"),
    certificate06Id: "LAB-CERT-06",
    certificate06Sha256: hash("lab-cert-06"),
    runtimeIpr: "IPR-AI-0001",
    audience: "HBCE-JOKER-C2",
    scope: "JOKER_C2_ACCESS",
    issuedAt: "2026-12-10T12:00:00.000Z",
    expiresAt: "2026-12-10T12:05:00.000Z",
    frameworks: MATRIX_SIX_FRAMEWORKS,
    legalCertification: false
  };

  return {
    handoff: signIospaceHandoff(
      payload,
      "LAB-ISSUER",
      keys.privateKey
    ),
    trust: {
      issuerKeyId: "LAB-ISSUER",
      publicDer,
      expectedSpkiSha256: hash(publicDer),
      now: new Date("2026-12-10T12:01:00.000Z")
    }
  };
}

describe("IOSPACE cross-repository preflight", () => {
  it("verifies the actual upstream signed format", () => {
    const f = fixture();

    expect(preflightIospaceHandoff(
      f.handoff, f.trust
    ).signature_verified).toBe(true);
  });

  it("rejects expired evidence", () => {
    const f = fixture();

    f.trust.now = new Date(
      "2026-12-10T12:05:00.000Z"
    );

    expect(preflightIospaceHandoff(
      f.handoff, f.trust
    ).signature_verified).toBe(false);
  });

  it("rejects a wrong external trust pin", () => {
    const f = fixture();

    f.trust.expectedSpkiSha256 =
      hash("different-lab-key");

    expect(preflightIospaceHandoff(
      f.handoff, f.trust
    ).signature_verified).toBe(false);
  });

  it("rejects modified signed evidence", () => {
    const f = fixture();

    f.handoff.payload.certificate06Id =
      "LAB-OTHER-CERT";

    expect(preflightIospaceHandoff(
      f.handoff, f.trust
    ).signature_verified).toBe(false);
  });

  it("rejects an unexpected issuer", () => {
    const f = fixture();

    f.trust.issuerKeyId = "OTHER-LAB";

    expect(preflightIospaceHandoff(
      f.handoff, f.trust
    ).signature_verified).toBe(false);
  });

  it("never promotes cryptography to runtime access", () => {
    const f = fixture();

    const r = preflightIospaceHandoff(
      f.handoff, f.trust
    );

    expect(r.signature_verified).toBe(true);
    expect(r.persistent_authority_verified).toBe(false);
    expect(r.tenant_binding_verified).toBe(false);
    expect(r.handoff_consumed).toBe(false);
    expect(r.session_created).toBe(false);
    expect(r.runtime_access_granted).toBe(false);
    expect(r.release).toBe("HOLD");
    expect(r.opc).toBe("NOT_ISSUED");
  });
});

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

/* IOSPACE authority reconciliation tests. */

import {
  reconcileIospaceAuthorityShadow
} from "./authority-reconciliation";

function authorityFixture() {
  const f = fixture();
  const p = f.handoff.payload;

  const consumption = "LAB-CONSUMPTION";

  return {
    ...f,
    consumption,
    response: {
      status: "IOSPACE_AUTHORITY_VERIFIED",
      human_ipr: p.humanIpr,
      handoff_id: p.handoffId,
      payload_sha256: f.handoff.payloadSha256,
      consumption_id: consumption,
      certificate05_id: p.certificate05Id,
      certificate06_id: p.certificate06Id,
      certificate05_sha256:
        p.certificate05Sha256,
      scope: p.scope,
      runtime_ipr: p.runtimeIpr,
      authority_verified: true,
      runtime_activation: false,
      legalCertification: false
    } as Record<string, unknown>
  };
}

function reconcile(
  f: ReturnType<typeof authorityFixture>,
  status = 200
) {
  return reconcileIospaceAuthorityShadow(
    f.handoff,
    f.trust,
    f.consumption,
    f.response,
    status
  );
}

describe("IOSPACE authority reconciliation", () => {

  it("A01 matches the exact upstream response", () => {
    const r = reconcile(authorityFixture());

    expect(r.signature_verified).toBe(true);
    expect(r.response_fields_matched).toBe(true);
  });

  it("A02 rejects subject mismatch", () => {
    const f = authorityFixture();

    f.response.human_ipr = "OTHER-SUBJECT";

    expect(reconcile(f).response_fields_matched)
      .toBe(false);
  });

  it("A03 rejects certificate mismatch", () => {
    const f = authorityFixture();

    f.response.certificate05_sha256 =
      hash("different-certificate");

    expect(reconcile(f).response_fields_matched)
      .toBe(false);
  });

  it("A04 rejects handoff digest mismatch", () => {
    const f = authorityFixture();

    f.response.payload_sha256 = hash("other");

    expect(reconcile(f).response_fields_matched)
      .toBe(false);
  });

  it("A05 requires independent consumption binding", () => {
    const f = authorityFixture();

    f.consumption = "OTHER-CONSUMPTION";

    expect(reconcile(f).response_fields_matched)
      .toBe(false);
  });

  it("A06 rejects non-success HTTP responses", () => {
    for (const status of [201, 403, 409, 503]) {
      expect(
        reconcile(authorityFixture(), status)
          .response_fields_matched
      ).toBe(false);
    }
  });

  it("A07 rejects unknown authority fields", () => {
    const f = authorityFixture();

    f.response.runtimeAuthorized = true;

    expect(reconcile(f).response_fields_matched)
      .toBe(false);
  });

  it("A08 rejects expired signed handoff", () => {
    const f = authorityFixture();

    f.trust.now = new Date(
      "2026-12-10T12:06:00.000Z"
    );

    expect(reconcile(f).response_fields_matched)
      .toBe(false);
  });

  it("A09 rejects mismatched scope and runtime", () => {
    for (const field of ["scope", "runtime_ipr"]) {
      const f = authorityFixture();

      f.response[field] = "OTHER";

      expect(reconcile(f).response_fields_matched)
        .toBe(false);
    }
  });

  it("A10 cannot promote a matched response", () => {
    const r = reconcile(authorityFixture());

    expect(r.response_fields_matched).toBe(true);
    expect(r.authenticated_transport_verified)
      .toBe(false);
    expect(r.persistent_authority_verified)
      .toBe(false);
    expect(r.tenant_binding_verified).toBe(false);
    expect(r.revocation_verified).toBe(false);
    expect(r.handoff_consumed).toBe(false);
    expect(r.session_created).toBe(false);
    expect(r.runtime_access_granted).toBe(false);
    expect(r.release).toBe("HOLD");
    expect(r.opc).toBe("NOT_ISSUED");
  });
});

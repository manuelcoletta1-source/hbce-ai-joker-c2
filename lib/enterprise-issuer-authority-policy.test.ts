import { describe, expect, it } from "vitest";

import {
  evaluateEnterpriseIssuerAuthority,
  type EnterpriseIssuerAuthorityInput
} from "./enterprise-issuer-authority-policy";

const baseline: EnterpriseIssuerAuthorityInput = {
  action: "mandate:issue",

  identityVerified: true,
  sessionActive: true,
  certificateActive: true,
  organizationVerified: true,
  tenantActive: true,
  workspaceActive: true,
  issuerMembershipActive: true,
  targetBindingVerified: true,
  authorityGrantActive: true,
  authorityRevocationClear: true,
  sourceProofVerified: true,
  trustedIssuerVerified: true,

  issuerHumanIpr: "IPR-ISSUER-A",
  sessionHumanIpr: "IPR-ISSUER-A",
  authorityHumanIpr: "IPR-ISSUER-A",
  targetHumanIpr: "IPR-OPERATOR-A",

  tenantId: "TENANT-A",
  authorityTenantId: "TENANT-A",
  targetTenantId: "TENANT-A",

  workspaceId: "WORKSPACE-A",
  authorityWorkspaceId: "WORKSPACE-A",
  targetWorkspaceId: "WORKSPACE-A",

  authorityRefHash: "a".repeat(64),
  sourceDigest: "b".repeat(64),

  authorizedActions: ["mandate:issue"],
  requestedMandateScope: "chat:create",
  authorizedMandateScopes: ["chat:create"],

  evaluatedAtMs: 2000,
  authorityNotBeforeMs: 1000,
  authorityExpiresAtMs: 3000
};

function evaluate(
  overrides: Partial<EnterpriseIssuerAuthorityInput> = {}
) {
  return evaluateEnterpriseIssuerAuthority({
    ...baseline,
    ...overrides
  });
}

function deny(
  overrides: Partial<EnterpriseIssuerAuthorityInput>,
  reason: string
) {
  const decision = evaluate(overrides);

  expect(decision.eligible).toBe(false);
  expect(decision.decision).toBe("DENY");
  expect(decision.reasons).toContain(reason);
  expect(decision.databaseWriteAuthorized).toBe(false);
  expect(decision.runtimeAuthorization).toBe(false);
  expect(decision.legalCertification).toBe(false);
}

describe("Enterprise issuer authority candidate", () => {

  it("accepts complete candidate eligibility without granting execution", () => {
    const decision = evaluate();

    expect(decision.eligible).toBe(true);
    expect(decision.decision).toBe("ELIGIBLE");
    expect(decision.reasons).toEqual([]);
    expect(decision.databaseWriteAuthorized).toBe(false);
    expect(decision.runtimeAuthorization).toBe(false);
    expect(decision.legalCertification).toBe(false);
    expect(Object.isFrozen(decision)).toBe(true);
    expect(Object.isFrozen(decision.reasons)).toBe(true);
  });

  it.each([
    ["identityVerified", "IDENTITY_NOT_VERIFIED"],
    ["sessionActive", "SESSION_NOT_ACTIVE"],
    ["certificateActive", "CERTIFICATE_NOT_ACTIVE"],
    ["organizationVerified", "ORGANIZATION_NOT_VERIFIED"],
    ["tenantActive", "TENANT_NOT_ACTIVE"],
    ["workspaceActive", "WORKSPACE_NOT_ACTIVE"],
    ["issuerMembershipActive", "ISSUER_MEMBERSHIP_NOT_ACTIVE"],
    ["targetBindingVerified", "TARGET_BINDING_NOT_VERIFIED"],
    ["authorityGrantActive", "AUTHORITY_GRANT_NOT_ACTIVE"],
    ["authorityRevocationClear", "AUTHORITY_REVOCATION_NOT_CLEAR"],
    ["sourceProofVerified", "SOURCE_PROOF_NOT_VERIFIED"],
    ["trustedIssuerVerified", "TRUSTED_ISSUER_NOT_VERIFIED"]
  ])("denies missing %s", (field, reason) => {
    deny({ [field]: false }, reason);
  });

  it("denies non-boolean verification claims", () => {
    deny({
      identityVerified: "true" as unknown as boolean
    }, "IDENTITY_NOT_VERIFIED");
  });

  it("denies session substitution", () => {
    deny({
      sessionHumanIpr: "IPR-OTHER"
    }, "ISSUER_IPR_BINDING_MISMATCH");
  });

  it("denies authority substitution", () => {
    deny({
      authorityHumanIpr: "IPR-OTHER"
    }, "ISSUER_IPR_BINDING_MISMATCH");
  });

  it("denies self issuance", () => {
    deny({
      targetHumanIpr: baseline.issuerHumanIpr
    }, "SELF_ISSUANCE_DENIED");
  });

  it("denies invalid target", () => {
    deny({
      targetHumanIpr: ""
    }, "TARGET_IPR_INVALID");
  });

  it("denies foreign tenant authority", () => {
    deny({
      authorityTenantId: "TENANT-B"
    }, "TENANT_BINDING_MISMATCH");
  });

  it("denies foreign tenant target", () => {
    deny({
      targetTenantId: "TENANT-B"
    }, "TENANT_BINDING_MISMATCH");
  });

  it("denies foreign workspace authority", () => {
    deny({
      authorityWorkspaceId: "WORKSPACE-B"
    }, "WORKSPACE_BINDING_MISMATCH");
  });

  it("denies foreign workspace target", () => {
    deny({
      targetWorkspaceId: "WORKSPACE-B"
    }, "WORKSPACE_BINDING_MISMATCH");
  });

  it("denies unauthorized revocation", () => {
    deny({
      action: "mandate:revoke"
    }, "ACTION_NOT_AUTHORIZED");
  });

  it("accepts explicitly scoped revocation eligibility", () => {
    expect(evaluate({
      action: "mandate:revoke",
      authorizedActions: ["mandate:revoke"]
    }).eligible).toBe(true);
  });

  it("denies unknown actions", () => {
    deny({
      action: "mandate:delete" as never
    }, "INVALID_ACTION");
  });

  it("denies wildcard actions", () => {
    deny({
      authorizedActions: ["mandate:*"]
    }, "ACTION_NOT_AUTHORIZED");
  });

  it("denies unauthorized mandate scope", () => {
    deny({
      requestedMandateScope: "operations:execute"
    }, "MANDATE_SCOPE_NOT_AUTHORIZED");
  });

  it("denies wildcard mandate scopes", () => {
    deny({
      authorizedMandateScopes: ["chat:*"]
    }, "MANDATE_SCOPE_NOT_AUTHORIZED");
  });

  it("denies malformed additional scopes", () => {
    deny({
      authorizedMandateScopes: ["chat:create", "*"]
    }, "MANDATE_SCOPE_NOT_AUTHORIZED");
  });

  it("denies newline scope ambiguity", () => {
    deny({
      requestedMandateScope: "chat:create\n",
      authorizedMandateScopes: ["chat:create\n"]
    }, "MANDATE_SCOPE_NOT_AUTHORIZED");
  });

  it("denies control characters in identifiers", () => {
    deny({
      tenantId: "TENANT\u0000A",
      authorityTenantId: "TENANT\u0000A",
      targetTenantId: "TENANT\u0000A"
    }, "TENANT_BINDING_MISMATCH");
  });

  it("denies malformed authority digest", () => {
    deny({
      authorityRefHash: "a".repeat(64) + "\n"
    }, "INVALID_EVIDENCE_REFERENCE");
  });

  it("denies malformed source digest", () => {
    deny({
      sourceDigest: "INVALID"
    }, "INVALID_EVIDENCE_REFERENCE");
  });

  it("denies authority before activation", () => {
    deny({
      evaluatedAtMs: 999
    }, "AUTHORITY_OUTSIDE_VALIDITY");
  });

  it("accepts exact activation boundary", () => {
    expect(evaluate({
      evaluatedAtMs: 1000
    }).eligible).toBe(true);
  });

  it("denies exact expiration boundary", () => {
    deny({
      evaluatedAtMs: 3000
    }, "AUTHORITY_OUTSIDE_VALIDITY");
  });

  it("denies invalid time", () => {
    deny({
      evaluatedAtMs: Number.NaN
    }, "INVALID_AUTHORITY_TIME");
  });

  it("denies reversed authority interval", () => {
    deny({
      authorityExpiresAtMs: 999
    }, "INVALID_AUTHORITY_TIME");
  });

  it("denies null input", () => {
    expect(
      evaluateEnterpriseIssuerAuthority(null).eligible
    ).toBe(false);
  });

  it("denies throwing input accessors", () => {
    const malformed = {
      ...baseline,
      get identityVerified(): boolean {
        throw new Error("TEST_INVALID_ACCESSOR");
      }
    };

    expect(
      evaluateEnterpriseIssuerAuthority(malformed).reasons
    ).toEqual(["INVALID_INPUT"]);
  });

  it("does not mistake a valid digest for verified authority", () => {
    deny({
      sourceProofVerified: false,
      trustedIssuerVerified: false
    }, "SOURCE_PROOF_NOT_VERIFIED");
  });

});

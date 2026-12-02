import { describe, expect, it } from "vitest";

import {
  evaluateEnterpriseAuthority,
  type EnterpriseAuthorityInput
} from "./enterprise-authority-policy";

const valid: EnterpriseAuthorityInput = {
  identityVerified: true,
  sessionActive: true,
  certificateActive: true,
  tenantActive: true,
  workspaceActive: true,
  membershipActive: true,
  mandateActive: true,
  revocationClear: true,

  humanIpr: "IPR-TEST-A",
  sessionHumanIpr: "IPR-TEST-A",
  membershipHumanIpr: "IPR-TEST-A",
  mandateHumanIpr: "IPR-TEST-A",

  tenantId: "TENANT-A",
  workspaceTenantId: "TENANT-A",
  membershipTenantId: "TENANT-A",
  mandateTenantId: "TENANT-A",

  workspaceId: "WORKSPACE-A",
  membershipWorkspaceId: "WORKSPACE-A",
  mandateWorkspaceId: "WORKSPACE-A",

  requestedScope: "chat:create",
  authorizedScopes: ["chat:create"]
};

describe("HBCE Enterprise Authority", () => {
  it("allows a fully authorized request", () => {
    const result = evaluateEnterpriseAuthority(valid);

    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("ALLOW");
    expect(result.reasons).toEqual([]);
    expect(result.legalCertification).toBe(false);
  });

  const gates = [
    ["identityVerified", "IDENTITY_NOT_VERIFIED"],
    ["sessionActive", "SESSION_NOT_ACTIVE"],
    ["certificateActive", "CERTIFICATE_NOT_ACTIVE"],
    ["tenantActive", "TENANT_NOT_ACTIVE"],
    ["workspaceActive", "WORKSPACE_NOT_ACTIVE"],
    ["membershipActive", "MEMBERSHIP_NOT_ACTIVE"],
    ["mandateActive", "MANDATE_NOT_ACTIVE"],
    ["revocationClear", "REVOCATION_NOT_CLEAR"]
  ] as const;

  it.each(gates)("denies inactive %s", (key, reason) => {
    const result = evaluateEnterpriseAuthority({
      ...valid,
      [key]: false
    });

    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("DENY");
    expect(result.reasons).toContain(reason);
  });

  const bindings = [
    ["sessionHumanIpr", "IPR_BINDING_MISMATCH"],
    ["membershipHumanIpr", "IPR_BINDING_MISMATCH"],
    ["mandateHumanIpr", "IPR_BINDING_MISMATCH"],
    ["workspaceTenantId", "TENANT_BINDING_MISMATCH"],
    ["membershipTenantId", "TENANT_BINDING_MISMATCH"],
    ["mandateTenantId", "TENANT_BINDING_MISMATCH"],
    ["membershipWorkspaceId", "WORKSPACE_BINDING_MISMATCH"],
    ["mandateWorkspaceId", "WORKSPACE_BINDING_MISMATCH"]
  ] as const;

  it.each(bindings)("denies mismatched %s", (key, reason) => {
    const result = evaluateEnterpriseAuthority({
      ...valid,
      [key]: "FOREIGN-BINDING"
    });

    expect(result.allowed).toBe(false);
    expect(result.reasons).toContain(reason);
  });

  it("denies an unauthorized scope", () => {
    const result = evaluateEnterpriseAuthority({
      ...valid,
      requestedScope: "operations:execute"
    });

    expect(result.allowed).toBe(false);
    expect(result.reasons).toContain("SCOPE_DENIED");
  });

  it("denies wildcard authorization", () => {
    expect(evaluateEnterpriseAuthority({
      ...valid,
      authorizedScopes: ["*"]
    }).allowed).toBe(false);
  });

  it("denies wildcard requests", () => {
    expect(evaluateEnterpriseAuthority({
      ...valid,
      requestedScope: "*",
      authorizedScopes: ["*"]
    }).allowed).toBe(false);
  });

  it("denies empty scopes", () => {
    expect(evaluateEnterpriseAuthority({
      ...valid,
      authorizedScopes: []
    }).allowed).toBe(false);
  });

  it("denies empty identity bindings", () => {
    expect(evaluateEnterpriseAuthority({
      ...valid,
      humanIpr: "",
      sessionHumanIpr: "",
      membershipHumanIpr: "",
      mandateHumanIpr: ""
    }).allowed).toBe(false);
  });

  it("denies whitespace identifiers", () => {
    expect(evaluateEnterpriseAuthority({
      ...valid,
      tenantId: " "
    }).allowed).toBe(false);
  });

  it("denies non-boolean authority claims", () => {
    expect(evaluateEnterpriseAuthority({
      ...valid,
      identityVerified: "true"
    } as unknown as EnterpriseAuthorityInput).allowed)
      .toBe(false);
  });

  it("denies missing authority claims", () => {
    expect(evaluateEnterpriseAuthority({
      ...valid,
      mandateActive: undefined
    } as unknown as EnterpriseAuthorityInput).allowed)
      .toBe(false);
  });

  it("reports multiple authority failures", () => {
    const result = evaluateEnterpriseAuthority({
      ...valid,
      sessionActive: false,
      mandateActive: false,
      revocationClear: false
    });

    expect(result.allowed).toBe(false);
    expect(result.reasons).toEqual([
      "SESSION_NOT_ACTIVE",
      "MANDATE_NOT_ACTIVE",
      "REVOCATION_NOT_CLEAR"
    ]);
  });

  it("produces deterministic decisions", () => {
    expect(evaluateEnterpriseAuthority(valid))
      .toEqual(evaluateEnterpriseAuthority(valid));
  });
});

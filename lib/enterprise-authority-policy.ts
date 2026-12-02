export const ENTERPRISE_AUTHORITY_REVISION =
  "HBCE-ENTERPRISE-AUTHORITY-v0.1" as const;

export type EnterpriseAuthorityInput = {
  identityVerified: boolean;
  sessionActive: boolean;
  certificateActive: boolean;
  tenantActive: boolean;
  workspaceActive: boolean;
  membershipActive: boolean;
  mandateActive: boolean;
  revocationClear: boolean;

  humanIpr: string;
  sessionHumanIpr: string;
  membershipHumanIpr: string;
  mandateHumanIpr: string;

  tenantId: string;
  workspaceTenantId: string;
  membershipTenantId: string;
  mandateTenantId: string;

  workspaceId: string;
  membershipWorkspaceId: string;
  mandateWorkspaceId: string;

  requestedScope: string;
  authorizedScopes: readonly string[];
};

export type EnterpriseAuthorityDecision = {
  allowed: boolean;
  decision: "ALLOW" | "DENY";
  reasons: readonly string[];
  revision: typeof ENTERPRISE_AUTHORITY_REVISION;
  legalCertification: false;
};

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value
  );
}

function sameBinding(...values: unknown[]): boolean {
  return (
    values.every(validIdentifier) &&
    values.every(value => value === values[0])
  );
}

export function evaluateEnterpriseAuthority(
  input: EnterpriseAuthorityInput
): EnterpriseAuthorityDecision {
  const reasons: string[] = [];

  const checks: readonly [unknown, string][] = [
    [input.identityVerified, "IDENTITY_NOT_VERIFIED"],
    [input.sessionActive, "SESSION_NOT_ACTIVE"],
    [input.certificateActive, "CERTIFICATE_NOT_ACTIVE"],
    [input.tenantActive, "TENANT_NOT_ACTIVE"],
    [input.workspaceActive, "WORKSPACE_NOT_ACTIVE"],
    [input.membershipActive, "MEMBERSHIP_NOT_ACTIVE"],
    [input.mandateActive, "MANDATE_NOT_ACTIVE"],
    [input.revocationClear, "REVOCATION_NOT_CLEAR"]
  ];

  for (const [value, reason] of checks) {
    if (value !== true) reasons.push(reason);
  }

  if (!sameBinding(
    input.humanIpr,
    input.sessionHumanIpr,
    input.membershipHumanIpr,
    input.mandateHumanIpr
  )) {
    reasons.push("IPR_BINDING_MISMATCH");
  }

  if (!sameBinding(
    input.tenantId,
    input.workspaceTenantId,
    input.membershipTenantId,
    input.mandateTenantId
  )) {
    reasons.push("TENANT_BINDING_MISMATCH");
  }

  if (!sameBinding(
    input.workspaceId,
    input.membershipWorkspaceId,
    input.mandateWorkspaceId
  )) {
    reasons.push("WORKSPACE_BINDING_MISMATCH");
  }

  if (
    !validIdentifier(input.requestedScope) ||
    input.requestedScope.includes("*") ||
    !Array.isArray(input.authorizedScopes) ||
    !input.authorizedScopes.includes(input.requestedScope)
  ) {
    reasons.push("SCOPE_DENIED");
  }

  const allowed = reasons.length === 0;

  return {
    allowed,
    decision: allowed ? "ALLOW" : "DENY",
    reasons,
    revision: ENTERPRISE_AUTHORITY_REVISION,
    legalCertification: false
  };
}

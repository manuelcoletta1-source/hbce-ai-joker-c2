export const ENTERPRISE_ISSUER_AUTHORITY_REVISION =
  "HBCE-ENTERPRISE-ISSUER-AUTHORITY-v0.1" as const;

/*
 * R&D candidate.
 * Pure policy evaluation over trusted server-side facts.
 * Not an identity verifier, authority issuer or write gate.
 * Never populate these facts directly from HTTP input.
 */

export type EnterpriseIssuerAction =
  | "mandate:issue"
  | "mandate:revoke";

export type EnterpriseIssuerAuthorityInput = Readonly<{
  action: EnterpriseIssuerAction;

  identityVerified: boolean;
  sessionActive: boolean;
  certificateActive: boolean;
  organizationVerified: boolean;
  tenantActive: boolean;
  workspaceActive: boolean;
  issuerMembershipActive: boolean;
  targetBindingVerified: boolean;
  authorityGrantActive: boolean;
  authorityRevocationClear: boolean;
  sourceProofVerified: boolean;
  trustedIssuerVerified: boolean;

  issuerHumanIpr: string;
  sessionHumanIpr: string;
  authorityHumanIpr: string;
  targetHumanIpr: string;

  tenantId: string;
  authorityTenantId: string;
  targetTenantId: string;

  workspaceId: string;
  authorityWorkspaceId: string;
  targetWorkspaceId: string;

  authorityRefHash: string;
  sourceDigest: string;

  authorizedActions: readonly string[];
  requestedMandateScope: string;
  authorizedMandateScopes: readonly string[];

  evaluatedAtMs: number;
  authorityNotBeforeMs: number;
  authorityExpiresAtMs: number;
}>;

export type EnterpriseIssuerAuthorityDecision = Readonly<{
  eligible: boolean;
  decision: "ELIGIBLE" | "DENY";
  reasons: readonly string[];
  revision: typeof ENTERPRISE_ISSUER_AUTHORITY_REVISION;
  databaseWriteAuthorized: false;
  runtimeAuthorization: false;
  legalCertification: false;
}>;

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
  );
}

function sameBinding(...values: unknown[]): boolean {
  return (
    values.every(validIdentifier) &&
    values.every(value => value === values[0])
  );
}

function validDigest(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 64 &&
    !/[^0-9a-f]/u.test(value)
  );
}

function validScope(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    !/[^a-z0-9_:-]/u.test(value) &&
    /^[a-z][a-z0-9_-]*(:[a-z][a-z0-9_-]*)+$/u.test(value)
  );
}

function validTime(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8640000000000000
  );
}

function result(
  reasons: string[]
): EnterpriseIssuerAuthorityDecision {
  return Object.freeze({
    eligible: reasons.length === 0,
    decision: reasons.length === 0 ? "ELIGIBLE" : "DENY",
    reasons: Object.freeze(reasons),
    revision: ENTERPRISE_ISSUER_AUTHORITY_REVISION,
    databaseWriteAuthorized: false,
    runtimeAuthorization: false,
    legalCertification: false
  });
}

export function evaluateEnterpriseIssuerAuthority(
  input: EnterpriseIssuerAuthorityInput | null | undefined
): EnterpriseIssuerAuthorityDecision {

  try {
    if (!input || typeof input !== "object") {
      return result(["INVALID_INPUT"]);
    }

    const facts = { ...input };
    const reasons: string[] = [];

    const checks: readonly [unknown, string][] = [
      [facts.identityVerified, "IDENTITY_NOT_VERIFIED"],
      [facts.sessionActive, "SESSION_NOT_ACTIVE"],
      [facts.certificateActive, "CERTIFICATE_NOT_ACTIVE"],
      [facts.organizationVerified, "ORGANIZATION_NOT_VERIFIED"],
      [facts.tenantActive, "TENANT_NOT_ACTIVE"],
      [facts.workspaceActive, "WORKSPACE_NOT_ACTIVE"],
      [facts.issuerMembershipActive, "ISSUER_MEMBERSHIP_NOT_ACTIVE"],
      [facts.targetBindingVerified, "TARGET_BINDING_NOT_VERIFIED"],
      [facts.authorityGrantActive, "AUTHORITY_GRANT_NOT_ACTIVE"],
      [facts.authorityRevocationClear, "AUTHORITY_REVOCATION_NOT_CLEAR"],
      [facts.sourceProofVerified, "SOURCE_PROOF_NOT_VERIFIED"],
      [facts.trustedIssuerVerified, "TRUSTED_ISSUER_NOT_VERIFIED"]
    ];

    for (const [value, reason] of checks) {
      if (value !== true) reasons.push(reason);
    }

    if (!sameBinding(
      facts.issuerHumanIpr,
      facts.sessionHumanIpr,
      facts.authorityHumanIpr
    )) {
      reasons.push("ISSUER_IPR_BINDING_MISMATCH");
    }

    if (!validIdentifier(facts.targetHumanIpr)) {
      reasons.push("TARGET_IPR_INVALID");
    }

    if (
      facts.action === "mandate:issue" &&
      facts.issuerHumanIpr === facts.targetHumanIpr
    ) {
      reasons.push("SELF_ISSUANCE_DENIED");
    }

    if (!sameBinding(
      facts.tenantId,
      facts.authorityTenantId,
      facts.targetTenantId
    )) {
      reasons.push("TENANT_BINDING_MISMATCH");
    }

    if (!sameBinding(
      facts.workspaceId,
      facts.authorityWorkspaceId,
      facts.targetWorkspaceId
    )) {
      reasons.push("WORKSPACE_BINDING_MISMATCH");
    }

    if (
      facts.action !== "mandate:issue" &&
      facts.action !== "mandate:revoke"
    ) {
      reasons.push("INVALID_ACTION");
    }

    if (
      !Array.isArray(facts.authorizedActions) ||
      !facts.authorizedActions.every(
        action =>
          action === "mandate:issue" ||
          action === "mandate:revoke"
      ) ||
      !facts.authorizedActions.includes(facts.action)
    ) {
      reasons.push("ACTION_NOT_AUTHORIZED");
    }

    if (
      !validScope(facts.requestedMandateScope) ||
      !Array.isArray(facts.authorizedMandateScopes) ||
      !facts.authorizedMandateScopes.every(validScope) ||
      !facts.authorizedMandateScopes.includes(
        facts.requestedMandateScope
      )
    ) {
      reasons.push("MANDATE_SCOPE_NOT_AUTHORIZED");
    }

    if (
      !validDigest(facts.authorityRefHash) ||
      !validDigest(facts.sourceDigest)
    ) {
      reasons.push("INVALID_EVIDENCE_REFERENCE");
    }

    if (
      !validTime(facts.evaluatedAtMs) ||
      !validTime(facts.authorityNotBeforeMs) ||
      !validTime(facts.authorityExpiresAtMs) ||
      facts.authorityExpiresAtMs <= facts.authorityNotBeforeMs
    ) {
      reasons.push("INVALID_AUTHORITY_TIME");
    } else if (
      facts.evaluatedAtMs < facts.authorityNotBeforeMs ||
      facts.evaluatedAtMs >= facts.authorityExpiresAtMs
    ) {
      reasons.push("AUTHORITY_OUTSIDE_VALIDITY");
    }

    return result(reasons);

  } catch {
    return result(["INVALID_INPUT"]);
  }
}

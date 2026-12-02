import {
  queryHbceDatabaseWithoutSchemaInitialization
} from "./ipr-database";

export const ENTERPRISE_MANDATE_REPOSITORY_REVISION =
  "HBCE-ENTERPRISE-MANDATE-REPOSITORY-v0.1" as const;

export type EnterpriseMandateLookup = {
  tenantId: string;
  workspaceId: string;
  humanIpr: string;
  requestedScope: string;
};

type MandateRow = {
  mandate_id: string;
  tenant_id: string;
  workspace_id: string;
  human_ipr: string;
  membership_id: string;
  issuer_human_ipr: string;
  issuer_membership_id: string;
  authorized_scope: string;
  issuer_authorization_ref_hash: string;
  source_digest: string;
  legal_certification: boolean;
};

export type EnterpriseMandateSnapshot = Readonly<{
  mandateId: string;
  tenantId: string;
  workspaceId: string;
  humanIpr: string;
  membershipId: string;
  issuerHumanIpr: string;
  issuerMembershipId: string;
  authorizedScope: string;
  issuerAuthorizationRefHash: string;
  sourceDigest: string;
  legalCertification: false;
}>;

export type EnterpriseMandateLookupResult =
  | {
      status: "FOUND";
      mandate: EnterpriseMandateSnapshot;
      operationalAuthorization: false;
    }
  | {
      status:
        | "INVALID_INPUT"
        | "NOT_FOUND"
        | "AMBIGUOUS"
        | "INVALID_RECORD"
        | "DATABASE_UNAVAILABLE";
      mandate: null;
      operationalAuthorization: false;
    };

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value
  );
}

function validScope(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    /^[a-z][a-z0-9_-]*(:[a-z][a-z0-9_-]*)+$/.test(value)
  );
}

function validDigest(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{64}$/.test(value)
  );
}

function denied(
  status: Exclude<
    EnterpriseMandateLookupResult["status"],
    "FOUND"
  >
): EnterpriseMandateLookupResult {
  return {
    status,
    mandate: null,
    operationalAuthorization: false
  };
}

export const ENTERPRISE_MANDATE_LOOKUP_SQL = `
SELECT
  m.mandate_id,
  m.tenant_id,
  m.workspace_id,
  m.human_ipr,
  m.membership_id,
  m.issuer_human_ipr,
  m.issuer_membership_id,
  m.authorized_scope,
  m.issuer_authorization_ref_hash,
  m.source_digest,
  m.legal_certification
FROM saas_enterprise_mandates m
JOIN saas_tenants t
  ON t.tenant_id = m.tenant_id
JOIN saas_workspaces w
  ON w.tenant_id = m.tenant_id
  AND w.workspace_id = m.workspace_id
JOIN ipr_subjects s
  ON s.human_ipr = m.human_ipr
JOIN ipr_subjects issuer
  ON issuer.human_ipr = m.issuer_human_ipr
JOIN saas_workspace_memberships member
  ON member.membership_id = m.membership_id
  AND member.tenant_id = m.tenant_id
  AND member.workspace_id = m.workspace_id
  AND member.human_ipr = m.human_ipr
JOIN saas_workspace_memberships issuer_member
  ON issuer_member.membership_id = m.issuer_membership_id
  AND issuer_member.tenant_id = m.tenant_id
  AND issuer_member.workspace_id = m.workspace_id
  AND issuer_member.human_ipr = m.issuer_human_ipr
WHERE m.tenant_id = $1
  AND m.workspace_id = $2
  AND m.human_ipr = $3
  AND m.authorized_scope = $4
  AND m.issued_at <= statement_timestamp()
  AND m.not_before <= statement_timestamp()
  AND m.expires_at > statement_timestamp()
  AND t.status = 'ACTIVE'
  AND w.status = 'ACTIVE'
  AND s.status = 'ACTIVE'
  AND issuer.status = 'ACTIVE'
  AND s.subject_kind = 'BIOLOGICAL_SUBJECT'
  AND issuer.subject_kind = 'BIOLOGICAL_SUBJECT'
  AND member.status = 'ACTIVE'
  AND issuer_member.status = 'ACTIVE'
  AND m.legal_certification = false
  AND t.legal_certification = false
  AND w.legal_certification = false
  AND s.legal_certification = false
  AND issuer.legal_certification = false
  AND member.legal_certification = false
  AND issuer_member.legal_certification = false
  AND NOT EXISTS (
    SELECT 1
    FROM saas_enterprise_mandate_revocations r
    WHERE r.mandate_id = m.mandate_id
      AND r.tenant_id = m.tenant_id
      AND r.workspace_id = m.workspace_id
  )
ORDER BY m.mandate_id
LIMIT 2
`.trim();

export async function findEnterpriseMandate(
  input: EnterpriseMandateLookup
): Promise<EnterpriseMandateLookupResult> {
  if (
    !input ||
    !validIdentifier(input.tenantId) ||
    !validIdentifier(input.workspaceId) ||
    !validIdentifier(input.humanIpr) ||
    !validScope(input.requestedScope)
  ) {
    return denied("INVALID_INPUT");
  }

  const binding = {
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    humanIpr: input.humanIpr,
    requestedScope: input.requestedScope
  };

  try {
    const result =
      await queryHbceDatabaseWithoutSchemaInitialization<MandateRow>(
        ENTERPRISE_MANDATE_LOOKUP_SQL,
        [
          binding.tenantId,
          binding.workspaceId,
          binding.humanIpr,
          binding.requestedScope
        ]
      );

    if (!result.ok || result.status !== "AVAILABLE") {
      return denied("DATABASE_UNAVAILABLE");
    }

    if (!Array.isArray(result.rows)) {
      return denied("INVALID_RECORD");
    }

    if (result.rows.length === 0) {
      return denied("NOT_FOUND");
    }

    if (result.rows.length !== 1) {
      return denied("AMBIGUOUS");
    }

    const row = result.rows[0];

    if (
      !row ||
      !validIdentifier(row.mandate_id) ||
      !validIdentifier(row.membership_id) ||
      !validIdentifier(row.issuer_human_ipr) ||
      !validIdentifier(row.issuer_membership_id) ||
      row.tenant_id !== binding.tenantId ||
      row.workspace_id !== binding.workspaceId ||
      row.human_ipr !== binding.humanIpr ||
      row.authorized_scope !== binding.requestedScope ||
      row.issuer_human_ipr === row.human_ipr ||
      !validDigest(row.issuer_authorization_ref_hash) ||
      !validDigest(row.source_digest) ||
      row.legal_certification !== false
    ) {
      return denied("INVALID_RECORD");
    }

    return {
      status: "FOUND",
      mandate: Object.freeze({
        mandateId: row.mandate_id,
        tenantId: row.tenant_id,
        workspaceId: row.workspace_id,
        humanIpr: row.human_ipr,
        membershipId: row.membership_id,
        issuerHumanIpr: row.issuer_human_ipr,
        issuerMembershipId: row.issuer_membership_id,
        authorizedScope: row.authorized_scope,
        issuerAuthorizationRefHash:
          row.issuer_authorization_ref_hash,
        sourceDigest: row.source_digest,
        legalCertification: false
      }),
      operationalAuthorization: false
    };
  } catch {
    return denied("DATABASE_UNAVAILABLE");
  }
}

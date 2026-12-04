import {
  queryHbceDatabaseWithoutSchemaInitialization
} from "./ipr-database";

export type IospaceMembership = Readonly<{
  humanIpr: string;
  tenantId: string;
  workspaceId: string;
  membershipId: string;
}>;

export type IospaceMembershipResult =
  | {
      status: "FOUND";
      membership: IospaceMembership;
      operationalAuthorization: false;
    }
  | {
      status:
        | "INVALID_INPUT"
        | "NOT_FOUND"
        | "AMBIGUOUS"
        | "INVALID_RECORD"
        | "DATABASE_UNAVAILABLE";
      membership: null;
      operationalAuthorization: false;
    };

type MembershipRow = {
  human_ipr: string;
  tenant_id: string;
  workspace_id: string;
  membership_id: string;
};

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value
  );
}

function denied(
  status: Exclude<
    IospaceMembershipResult["status"],
    "FOUND"
  >
): IospaceMembershipResult {
  return {
    status,
    membership: null,
    operationalAuthorization: false
  };
}

export const IOSPACE_MEMBERSHIP_SQL = `
SELECT
  s.human_ipr,
  m.tenant_id,
  m.workspace_id,
  m.membership_id
FROM saas_workspace_memberships m
JOIN saas_tenants t
  ON t.tenant_id = m.tenant_id
JOIN saas_workspaces w
  ON w.tenant_id = m.tenant_id
  AND w.workspace_id = m.workspace_id
JOIN ipr_subjects s
  ON s.human_ipr = m.human_ipr
WHERE m.human_ipr = $1
  AND m.tenant_id = $2
  AND m.workspace_id = $3
  AND m.status = 'ACTIVE'
  AND t.status = 'ACTIVE'
  AND w.status = 'ACTIVE'
  AND s.status = 'ACTIVE'
  AND s.subject_kind = 'BIOLOGICAL_SUBJECT'
  AND m.legal_certification = false
  AND t.legal_certification = false
  AND w.legal_certification = false
  AND s.legal_certification = false
ORDER BY m.membership_id
LIMIT 2
`.trim();

export async function findIospaceMembership(
  humanIpr: string,
  tenantId: string,
  workspaceId: string
): Promise<IospaceMembershipResult> {
  if (
    typeof humanIpr !== "string" ||
    !/^IPR-[A-Z0-9]{12,80}$/.test(humanIpr) ||
    !validId(tenantId) ||
    !validId(workspaceId)
  ) {
    return denied("INVALID_INPUT");
  }

  try {
    const result =
      await queryHbceDatabaseWithoutSchemaInitialization<
        MembershipRow
      >(
        IOSPACE_MEMBERSHIP_SQL,
        [humanIpr, tenantId, workspaceId]
      );

    if (
      !result.ok ||
      result.status !== "AVAILABLE"
    ) {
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
      row.human_ipr !== humanIpr ||
      row.tenant_id !== tenantId ||
      row.workspace_id !== workspaceId ||
      !validId(row.membership_id)
    ) {
      return denied("INVALID_RECORD");
    }

    return {
      status: "FOUND",
      membership: Object.freeze({
        humanIpr,
        tenantId,
        workspaceId,
        membershipId: row.membership_id
      }),
      operationalAuthorization: false
    };

  } catch {
    return denied("DATABASE_UNAVAILABLE");
  }
}

import {
  queryHbceDatabaseWithoutSchemaInitialization
} from "./ipr-database";

import {
  verifyIospaceAuthority
} from "./ipr-iospace-client";

import {
  findIospaceMembership
} from "./ipr-iospace-membership";

type AuthorityRow = {
  human_ipr: string;
  tenant_id: string;
  workspace_id: string;
  certificate_id: string;
  certificate_hash: string;
  handoff_hash: string;
  profile_payload: unknown;
};

export async function verifyPersistentIospaceAuthority(
  humanIpr: string
): Promise<boolean> {
  try {
    if (
      process.env.VERCEL_ENV !== "preview" ||
      process.env.HBCE_IOSPACE_PREVIEW !== "1" ||
      process.env.HBCE_IOSPACE_PERSONAL_PILOT !== "1" ||
      !/^IPR-[A-Z0-9]{12,80}$/.test(humanIpr)
    ) return false;

    const result =
      await queryHbceDatabaseWithoutSchemaInitialization<
        AuthorityRow
      >(`
        SELECT
          human_ipr,
          tenant_id,
          workspace_id,
          certificate_id,
          certificate_hash,
          handoff_hash,
          profile_payload
        FROM ipr_account_profiles
        WHERE human_ipr = $1
          AND source = 'HBCE_IOSPACE_V1'
          AND subject_kind = 'BIOLOGICAL_SUBJECT'
          AND certificate_status = 'ACTIVE'
          AND legal_certification = false
        LIMIT 2
      `, [humanIpr]);

    if (
      !result.ok ||
      result.status !== "AVAILABLE" ||
      result.rows.length !== 1
    ) return false;

    const row = result.rows[0];

    if (
      row.human_ipr !== humanIpr ||
      !row.tenant_id ||
      !row.workspace_id ||
      !row.certificate_id ||
      !/^[a-f0-9]{64}$/.test(row.certificate_hash) ||
      !/^[a-f0-9]{64}$/.test(row.handoff_hash)
    ) return false;

    const raw = row.profile_payload;

    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw)
    ) return false;

    const p = raw as Record<string, unknown>;

    if (
      p.source !== "HBCE_IOSPACE_V1" ||
      p.certificate05Id !== row.certificate_id ||
      p.handoffSha256 !== row.handoff_hash ||
      p.tenantId !== row.tenant_id ||
      p.workspaceId !== row.workspace_id ||
      p.runtimeActivation !== false ||
      p.legalCertification !== false ||
      typeof p.handoffId !== "string" ||
      typeof p.consumptionId !== "string" ||
      typeof p.certificate06Id !== "string"
    ) return false;

    const membership = await findIospaceMembership(
      humanIpr,
      row.tenant_id,
      row.workspace_id
    );

    if (
      membership.status !== "FOUND" ||
      membership.membership.membershipId !==
        p.membershipId
    ) return false;

    if (
      typeof p.subscriptionId !== "string" ||
      !/^HBCE-SUBSCRIPTION-[A-F0-9]{32}$/.test(
        p.subscriptionId
      )
    ) return false;

    const subscriptionId = p.subscriptionId;

    const subscription =
      await queryHbceDatabaseWithoutSchemaInitialization<{
        subscription_id: string;
      }>(`
        SELECT subscription_id
        FROM subscriptions
        WHERE subscription_id = $1
          AND tenant_id = $2
          AND workspace_id = $3
          AND status = 'ACTIVE'
          AND tier = 'IPR'
          AND billing_mode = 'INTERNAL_R_AND_D'
          AND starts_at <= statement_timestamp()
          AND (
            ends_at IS NULL OR
            ends_at > statement_timestamp()
          )
          AND evt_required = true
          AND opc_required = true
          AND audit_required = true
          AND model_usage_logging_required = true
          AND legal_certification = false
        LIMIT 2
      `, [
        subscriptionId,
        row.tenant_id,
        row.workspace_id
      ]);

    if (
      !subscription.ok ||
      subscription.status !== "AVAILABLE" ||
      subscription.rows.length !== 1 ||
      subscription.rows[0].subscription_id !==
        subscriptionId
    ) return false;

    return await verifyIospaceAuthority({
      humanIpr,
      handoffId: p.handoffId,
      consumptionId: p.consumptionId,
      certificate05Id: row.certificate_id,
      certificate06Id: p.certificate06Id,
      handoffSha256: row.handoff_hash
    }, row.certificate_hash);

  } catch {
    return false;
  }
}

import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";

const { query } = vi.hoisted(() => ({
  query: vi.fn()
}));

vi.mock("./ipr-database", () => ({
  queryHbceDatabaseWithoutSchemaInitialization: query
}));

import {
  findEnterpriseMandate,
  ENTERPRISE_MANDATE_LOOKUP_SQL
} from "./enterprise-mandate-repository";

const input = {
  tenantId: "TENANT-A",
  workspaceId: "WORKSPACE-A",
  humanIpr: "IPR-A",
  requestedScope: "chat:create"
};

const validRow = {
  mandate_id: "MANDATE-A",
  tenant_id: "TENANT-A",
  workspace_id: "WORKSPACE-A",
  human_ipr: "IPR-A",
  membership_id: "MEM-A",
  issuer_human_ipr: "ISSUER-A",
  issuer_membership_id: "MEM-IA",
  authorized_scope: "chat:create",
  issuer_authorization_ref_hash: "a".repeat(64),
  source_digest: "b".repeat(64),
  legal_certification: false
};

function result(rows: unknown[]) {
  return {
    ok: true,
    status: "AVAILABLE",
    rows,
    rowCount: rows.length,
    error: null,
    sqlHash: null,
    durationMs: 1
  };
}

describe("Enterprise persistent mandate repository", () => {
  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue(result([validRow]));
  });

  it("recovers a coherent persistent mandate", async () => {
    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("FOUND");
    expect(response.mandate?.mandateId).toBe("MANDATE-A");
    expect(response.operationalAuthorization).toBe(false);
  });

  it("uses exact parameterized scope bindings", async () => {
    await findEnterpriseMandate(input);

    expect(query).toHaveBeenCalledTimes(1);

    expect(query).toHaveBeenCalledWith(
      ENTERPRISE_MANDATE_LOOKUP_SQL,
      [
        "TENANT-A",
        "WORKSPACE-A",
        "IPR-A",
        "chat:create"
      ]
    );
  });

  it("returns an immutable snapshot", async () => {
    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("FOUND");
    expect(Object.isFrozen(response.mandate)).toBe(true);
  });

  it.each([
    { tenantId: "" },
    { tenantId: " TENANT-A" },
    { workspaceId: "" },
    { humanIpr: "" },
    { requestedScope: "*" },
    { requestedScope: "chat:*" },
    { requestedScope: "chat" },
    { requestedScope: "CHAT:CREATE" },
    { requestedScope: "chat:create;DROP" },
    { tenantId: "x".repeat(257) }
  ])("rejects invalid input %j", async (patch) => {
    const response = await findEnterpriseMandate({
      ...input,
      ...patch
    });

    expect(response.status).toBe("INVALID_INPUT");
    expect(response.mandate).toBeNull();
    expect(response.operationalAuthorization).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects null input", async () => {
    const response = await findEnterpriseMandate(
      null as unknown as typeof input
    );

    expect(response.status).toBe("INVALID_INPUT");
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects absent mandate", async () => {
    query.mockResolvedValue(result([]));

    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("NOT_FOUND");
    expect(response.operationalAuthorization).toBe(false);
  });

  it("rejects ambiguous mandates", async () => {
    query.mockResolvedValue(result([
      validRow,
      { ...validRow, mandate_id: "MANDATE-A2" }
    ]));

    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("AMBIGUOUS");
    expect(response.mandate).toBeNull();
  });

  it.each([
    { tenant_id: "TENANT-B" },
    { workspace_id: "WORKSPACE-B" },
    { human_ipr: "IPR-B" },
    { authorized_scope: "operations:execute" },
    { mandate_id: "" },
    { membership_id: "" },
    { issuer_human_ipr: "" },
    { issuer_membership_id: "" },
    { issuer_human_ipr: "IPR-A" },
    { source_digest: "fake" },
    { issuer_authorization_ref_hash: "fake" },
    { legal_certification: true },
    { legal_certification: null }
  ])("rejects inconsistent record %j", async (patch) => {
    query.mockResolvedValue(result([
      { ...validRow, ...patch }
    ]));

    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("INVALID_RECORD");
    expect(response.mandate).toBeNull();
    expect(response.operationalAuthorization).toBe(false);
  });

  it("rejects null database row", async () => {
    query.mockResolvedValue(result([null]));

    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("INVALID_RECORD");
  });

  it("rejects malformed rows collection", async () => {
    query.mockResolvedValue({
      ...result([]),
      rows: null
    });

    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("INVALID_RECORD");
  });

  it("fails closed on database error", async () => {
    query.mockResolvedValue({
      ...result([validRow]),
      ok: false,
      status: "QUERY_FAILED"
    });

    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("DATABASE_UNAVAILABLE");
    expect(response.mandate).toBeNull();
  });

  it("rejects unavailable database status", async () => {
    query.mockResolvedValue({
      ...result([validRow]),
      status: "NOT_CONFIGURED"
    });

    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("DATABASE_UNAVAILABLE");
  });

  it("fails closed on adapter exception", async () => {
    query.mockRejectedValue(new Error("DATABASE_FAILURE"));

    const response = await findEnterpriseMandate(input);

    expect(response.status).toBe("DATABASE_UNAVAILABLE");
    expect(response.operationalAuthorization).toBe(false);
  });

  it("does not retry through a fallback store", async () => {
    query.mockRejectedValue(new Error("OFFLINE"));

    await findEnterpriseMandate(input);

    expect(query).toHaveBeenCalledTimes(1);
  });

  it("contains database-side temporal filters", () => {
    expect(ENTERPRISE_MANDATE_LOOKUP_SQL).toContain(
      "m.issued_at <= statement_timestamp()"
    );

    expect(ENTERPRISE_MANDATE_LOOKUP_SQL).toContain(
      "m.not_before <= statement_timestamp()"
    );

    expect(ENTERPRISE_MANDATE_LOOKUP_SQL).toContain(
      "m.expires_at > statement_timestamp()"
    );
  });

  it("contains revocation exclusion", () => {
    expect(ENTERPRISE_MANDATE_LOOKUP_SQL).toContain(
      "NOT EXISTS"
    );

    expect(ENTERPRISE_MANDATE_LOOKUP_SQL).toContain(
      "saas_enterprise_mandate_revocations"
    );
  });

  it("does not silently choose between active mandates", () => {
    expect(ENTERPRISE_MANDATE_LOOKUP_SQL).toContain(
      "LIMIT 2"
    );
  });
});

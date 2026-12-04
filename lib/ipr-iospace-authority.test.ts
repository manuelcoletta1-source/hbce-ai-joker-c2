import {
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi
} from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  membership: vi.fn(),
  authority: vi.fn()
}));

vi.mock("./ipr-database", () => ({
  queryHbceDatabaseWithoutSchemaInitialization:
    mocks.query
}));

vi.mock("./ipr-iospace-membership", () => ({
  findIospaceMembership: mocks.membership
}));

vi.mock("./ipr-iospace-client", () => ({
  verifyIospaceAuthority: mocks.authority
}));

import {
  verifyPersistentIospaceAuthority
} from "./ipr-iospace-authority";

const ipr = "IPR-" + "A".repeat(24);
const suffix = "B".repeat(32);
const tenantId = "HBCE-PERSONAL-" + suffix;
const workspaceId = "HBCE-WORKSPACE-" + suffix;
const membershipId = "HBCE-MEMBER-" + suffix;
const subscriptionId = "HBCE-SUBSCRIPTION-" + suffix;

function profile() {
  return {
    human_ipr: ipr,
    tenant_id: tenantId,
    workspace_id: workspaceId,
    certificate_id: "TEST-CERT-05",
    certificate_hash: "a".repeat(64),
    handoff_hash: "b".repeat(64),
    profile_payload: {
      source: "HBCE_IOSPACE_V1",
      certificate05Id: "TEST-CERT-05",
      certificate06Id: "TEST-CERT-06",
      handoffId: "TEST-HANDOFF",
      consumptionId: "TEST-CONSUMPTION",
      handoffSha256: "b".repeat(64),
      tenantId,
      workspaceId,
      membershipId,
      subscriptionId,
      runtimeActivation: false,
      legalCertification: false
    }
  };
}

function available(rows: unknown[]) {
  return {
    ok: true,
    status: "AVAILABLE",
    rows
  };
}

describe("IOSPACE persistent authority", () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("HBCE_IOSPACE_PREVIEW", "1");
    vi.stubEnv(
      "HBCE_IOSPACE_PERSONAL_PILOT", "1"
    );

    mocks.query
      .mockResolvedValueOnce(
        available([profile()])
      )
      .mockResolvedValueOnce(
        available([{
          subscription_id: subscriptionId
        }])
      );

    mocks.membership.mockResolvedValue({
      status: "FOUND",
      membership: {
        humanIpr: ipr,
        tenantId,
        workspaceId,
        membershipId
      },
      operationalAuthorization: false
    });

    mocks.authority.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("Q01 accepts complete test authority", async () => {
    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(true);
  });

  it("Q02 denies disabled personal pilot", async () => {
    vi.stubEnv(
      "HBCE_IOSPACE_PERSONAL_PILOT", "0"
    );

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);

    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("Q03 denies production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);
  });

  it("Q04 denies missing profile", async () => {
    mocks.query.mockReset()
      .mockResolvedValue(available([]));

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);
  });

  it("Q05 denies database failure", async () => {
    mocks.query.mockReset()
      .mockRejectedValue(new Error("DB_FAILURE"));

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);
  });

  it("Q06 denies foreign membership", async () => {
    mocks.membership.mockResolvedValue({
      status: "FOUND",
      membership: {
        membershipId: "FOREIGN-MEMBERSHIP"
      }
    });

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);

    expect(
      mocks.authority
    ).not.toHaveBeenCalled();
  });

  it("Q07 denies unavailable subscription", async () => {
    mocks.query.mockReset()
      .mockResolvedValueOnce(
        available([profile()])
      )
      .mockResolvedValueOnce(available([]));

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);
  });

  it("Q08 denies rejected remote authority", async () => {
    mocks.authority.mockResolvedValue(false);

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);
  });

  it("Q09 denies remote service failure", async () => {
    mocks.authority.mockRejectedValue(
      new Error("REMOTE_FAILURE")
    );

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);
  });

  it("Q10 denies mismatched certificate", async () => {
    const row = profile();

    row.profile_payload.certificate05Id =
      "FOREIGN-CERTIFICATE";

    mocks.query.mockReset()
      .mockResolvedValue(available([row]));

    expect(
      await verifyPersistentIospaceAuthority(ipr)
    ).toBe(false);
  });
});

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";

const {
  mockPoolConnect,
  mockPoolEnd,
  mockPoolOn,
  mockClientQuery,
  mockClientRelease
} = vi.hoisted(() => ({
  mockPoolConnect: vi.fn(),
  mockPoolEnd: vi.fn(),
  mockPoolOn: vi.fn(),
  mockClientQuery: vi.fn(),
  mockClientRelease: vi.fn()
}));

vi.mock("@neondatabase/serverless", () => ({
  Pool: class MockPool {
    connect = mockPoolConnect;
    end = mockPoolEnd;
    on = mockPoolOn;
  }
}));

import {
  closeHbceTransactionPool,
  withHbceDatabaseTransaction
} from "@/lib/ipr-database-transaction";

const originalDatabaseUrl =
  process.env.DATABASE_URL;

function emptyQueryResult() {
  return {
    command: "",
    rowCount: 0,
    oid: 0,
    rows: [],
    fields: []
  };
}

beforeEach(() => {
  process.env.DATABASE_URL =
    "postgresql://hbce-transaction-test.invalid/hbce";

  mockPoolConnect.mockReset();
  mockPoolEnd.mockReset();
  mockPoolOn.mockReset();
  mockClientQuery.mockReset();
  mockClientRelease.mockReset();

  mockClientQuery.mockImplementation(
    async (sql: unknown) => ({
      ...emptyQueryResult(),
      command:
        String(sql).trim() === "COMMIT"
          ? "COMMIT"
          : String(sql).trim() === "ROLLBACK"
            ? "ROLLBACK"
            : ""
    })
  );

  mockClientRelease.mockReturnValue(
    undefined
  );

  mockPoolEnd.mockResolvedValue(
    undefined
  );

  mockPoolConnect.mockResolvedValue({
    query: mockClientQuery,
    release: mockClientRelease
  });
});

afterEach(async () => {
  await closeHbceTransactionPool();

  if (
    typeof originalDatabaseUrl ===
    "string"
  ) {
    process.env.DATABASE_URL =
      originalDatabaseUrl;
  } else {
    delete process.env.DATABASE_URL;
  }
});

describe(
  "withHbceDatabaseTransaction",
  () => {
    it(
      "rolls back an active transaction when the operation fails",
      async () => {
        const result =
          await withHbceDatabaseTransaction(
            async ({ query }) => {
              await query(
                "INSERT INTO hbce_test(value) VALUES ($1)",
                ["alpha"]
              );

              throw new Error(
                "HBCE_TEST_OPERATION_FAILURE"
              );
            },
            {
              isolationLevel:
                "SERIALIZABLE",
              readOnly: false,
              statementTimeoutMs:
                30000,
              lockTimeoutMs:
                10000,
              idleInTransactionSessionTimeoutMs:
                30000
            }
          );

        expect(result).toMatchObject({
          ok: false,
          state: "ROLLED_BACK",
          error:
            "HBCE_TEST_OPERATION_FAILURE",
          rollbackError: null
        });

        expect(
          mockPoolConnect
        ).toHaveBeenCalledTimes(1);

        expect(
          mockClientRelease
        ).toHaveBeenCalledTimes(1);

        const sqlCalls =
          mockClientQuery.mock.calls.map(
            ([sql]) =>
              String(sql)
                .replace(/\s+/g, " ")
                .trim()
          );

        expect(sqlCalls[0]).toBe(
          "BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE NOT DEFERRABLE"
        );

        expect(sqlCalls).toContain(
          "INSERT INTO hbce_test(value) VALUES ($1)"
        );

        expect(
          sqlCalls.at(-1)
        ).toBe("ROLLBACK");

        expect(sqlCalls).not.toContain(
          "COMMIT"
        );
      }
    );

    it(
      "reports FAILED when rollback itself fails",
      async () => {
        mockClientQuery.mockImplementation(
          async (sql: unknown) => {
            const normalizedSql =
              String(sql)
                .replace(/\s+/g, " ")
                .trim();

            if (
              normalizedSql ===
              "ROLLBACK"
            ) {
              throw new Error(
                "HBCE_TEST_ROLLBACK_FAILURE"
              );
            }

            return emptyQueryResult();
          }
        );

        const result =
          await withHbceDatabaseTransaction(
            async ({ query }) => {
              await query(
                "INSERT INTO hbce_test(value) VALUES ($1)",
                ["beta"]
              );

              throw new Error(
                "HBCE_TEST_PRIMARY_FAILURE"
              );
            },
            {
              isolationLevel:
                "SERIALIZABLE",
              readOnly: false,
              statementTimeoutMs:
                30000,
              lockTimeoutMs:
                10000,
              idleInTransactionSessionTimeoutMs:
                30000
            }
          );

        expect(result).toMatchObject({
          ok: false,
          state: "FAILED",
          error:
            "HBCE_TEST_PRIMARY_FAILURE",
          rollbackError:
            "HBCE_TEST_ROLLBACK_FAILURE"
        });

        expect(
          mockPoolConnect
        ).toHaveBeenCalledTimes(1);

        expect(
          mockClientRelease
        ).toHaveBeenCalledTimes(1);

        const sqlCalls =
          mockClientQuery.mock.calls.map(
            ([sql]) =>
              String(sql)
                .replace(/\s+/g, " ")
                .trim()
          );

        expect(sqlCalls).toContain(
          "ROLLBACK"
        );

        expect(sqlCalls).not.toContain(
          "COMMIT"
        );
      }
    );

    it(
      "commits a successful active transaction",
      async () => {
        const result =
          await withHbceDatabaseTransaction(
            async ({ query }) => {
              await query(
                "INSERT INTO hbce_test(value) VALUES ($1)",
                ["gamma"]
              );

              return {
                status:
                  "HBCE_TEST_COMMIT_VALUE"
              };
            },
            {
              isolationLevel:
                "SERIALIZABLE",
              readOnly: false,
              statementTimeoutMs:
                30000,
              lockTimeoutMs:
                10000,
              idleInTransactionSessionTimeoutMs:
                30000
            }
          );

        expect(result).toMatchObject({
          ok: true,
          state: "COMMITTED",
          value: {
            status:
              "HBCE_TEST_COMMIT_VALUE"
          }
        });

        expect(
          mockPoolConnect
        ).toHaveBeenCalledTimes(1);

        expect(
          mockClientRelease
        ).toHaveBeenCalledTimes(1);

        const sqlCalls =
          mockClientQuery.mock.calls.map(
            ([sql]) =>
              String(sql)
                .replace(/\s+/g, " ")
                .trim()
          );

        expect(sqlCalls[0]).toBe(
          "BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE NOT DEFERRABLE"
        );

        expect(sqlCalls).toContain(
          "INSERT INTO hbce_test(value) VALUES ($1)"
        );

        expect(
          sqlCalls.at(-1)
        ).toBe("COMMIT");

        expect(sqlCalls).not.toContain(
          "ROLLBACK"
        );
      }
    );
  }
);

describe("enterprise transaction hardening", () => {

  const operation = async () => ({
    candidate: true
  });

  it("Q01 treats lost COMMIT response as unknown", async () => {
    mockClientQuery.mockImplementation(
      async (sql: unknown) => {
        if (String(sql).trim() === "COMMIT") {
          throw new Error("CONNECTION_LOST");
        }
        return emptyQueryResult();
      }
    );

    const result =
      await withHbceDatabaseTransaction(operation);

    expect(result).toMatchObject({
      ok: false,
      state: "COMMIT_UNKNOWN"
    });

    expect(result).not.toHaveProperty("value");

    expect(mockClientRelease)
      .toHaveBeenCalledWith(true);

    expect(
      mockClientQuery.mock.calls.map(
        ([sql]) => String(sql).trim()
      )
    ).not.toContain("ROLLBACK");
  });

  it("Q02 rejects COMMIT returning ROLLBACK", async () => {
    mockClientQuery.mockImplementation(
      async (sql: unknown) => ({
        ...emptyQueryResult(),
        command:
          String(sql).trim() === "COMMIT"
            ? "ROLLBACK"
            : ""
      })
    );

    const result =
      await withHbceDatabaseTransaction(operation);

    expect(result.ok).toBe(false);

    expect(mockClientRelease)
      .toHaveBeenCalledWith(true);
  });

  it("Q03 rejects missing COMMIT acknowledgement", async () => {
    mockClientQuery.mockResolvedValue(
      emptyQueryResult()
    );

    const result =
      await withHbceDatabaseTransaction(operation);

    expect(result).toMatchObject({
      ok: false,
      state: "COMMIT_UNKNOWN"
    });

    expect(mockClientRelease)
      .toHaveBeenCalledWith(true);
  });

  it("Q04 discards client after rollback failure", async () => {
    mockClientQuery.mockImplementation(
      async (sql: unknown) => {
        if (String(sql).trim() === "ROLLBACK") {
          throw new Error("ROLLBACK_CONNECTION_LOST");
        }
        return emptyQueryResult();
      }
    );

    const result =
      await withHbceDatabaseTransaction(
        async () => {
          throw new Error("OPERATION_FAILED");
        }
      );

    expect(result).toMatchObject({
      ok: false,
      state: "FAILED"
    });

    expect(mockClientRelease)
      .toHaveBeenCalledWith(true);
  });

  it("Q05 rejects invalid isolation before connection", async () => {
    const result =
      await withHbceDatabaseTransaction(
        operation,
        {
          isolationLevel:
            "INVALID" as unknown as "SERIALIZABLE"
        }
      );

    expect(result).toMatchObject({
      ok: false,
      state: "FAILED",
      error: "HBCE_TRANSACTION_INVALID_ISOLATION_LEVEL"
    });

    expect(mockPoolConnect)
      .not.toHaveBeenCalled();
  });

  it("Q06 rejects incompatible deferrable mode", async () => {
    const result =
      await withHbceDatabaseTransaction(
        operation,
        {
          isolationLevel: "READ COMMITTED",
          readOnly: false,
          deferrable: true
        }
      );

    expect(result).toMatchObject({
      ok: false,
      state: "FAILED"
    });

    expect(mockPoolConnect)
      .not.toHaveBeenCalled();
  });

  it("Q07 fails closed when connection is unavailable", async () => {
    mockPoolConnect.mockRejectedValue(
      new Error("DATABASE_UNAVAILABLE")
    );

    const callback = vi.fn(operation);

    const result =
      await withHbceDatabaseTransaction(callback);

    expect(result).toMatchObject({
      ok: false,
      state: "FAILED"
    });

    expect(callback).not.toHaveBeenCalled();
    expect(mockClientRelease).not.toHaveBeenCalled();
  });

  it("Q08 discards connection after BEGIN failure", async () => {
    mockClientQuery.mockRejectedValueOnce(
      new Error("BEGIN_FAILED")
    );

    const callback = vi.fn(operation);

    const result =
      await withHbceDatabaseTransaction(callback);

    expect(result).toMatchObject({
      ok: false,
      state: "FAILED"
    });

    expect(callback).not.toHaveBeenCalled();

    expect(mockClientRelease)
      .toHaveBeenCalledWith(true);
  });

  it("Q09 rolls back configuration failure", async () => {
    mockClientQuery.mockImplementation(
      async (sql: unknown) => {
        if (String(sql).includes("set_config")) {
          throw new Error("CONFIGURATION_FAILED");
        }

        return {
          ...emptyQueryResult(),
          command:
            String(sql).trim() === "ROLLBACK"
              ? "ROLLBACK"
              : ""
        };
      }
    );

    const callback = vi.fn(operation);

    const result =
      await withHbceDatabaseTransaction(callback);

    expect(result).toMatchObject({
      ok: false,
      state: "ROLLED_BACK"
    });

    expect(callback).not.toHaveBeenCalled();

    expect(mockClientQuery)
      .toHaveBeenLastCalledWith("ROLLBACK");
  });
});


describe("enterprise transaction cleanup hardening", () => {

  it("Q10 rejects unconfirmed ROLLBACK", async () => {
    mockClientQuery.mockResolvedValue(
      emptyQueryResult()
    );

    const result =
      await withHbceDatabaseTransaction(async () => {
        throw new Error("OPERATION_FAILED");
      });

    expect(result).toMatchObject({
      ok: false,
      state: "FAILED",
      error: "OPERATION_FAILED",
      rollbackError:
        "HBCE_TRANSACTION_ROLLBACK_NOT_CONFIRMED"
    });

    expect(mockClientRelease)
      .toHaveBeenCalledWith(true);
  });

  it("Q11 preserves confirmed COMMIT after release failure", async () => {
    mockClientRelease.mockImplementationOnce(() => {
      throw new Error("RELEASE_FAILED");
    });

    const result =
      await withHbceDatabaseTransaction(async () => ({
        committed: true
      }));

    expect(result).toMatchObject({
      ok: true,
      state: "COMMITTED",
      value: { committed: true }
    });

    expect(mockClientRelease)
      .toHaveBeenCalledTimes(1);

    expect(mockPoolEnd)
      .toHaveBeenCalledTimes(1);
  });

  it("Q12 preserves confirmed ROLLBACK after release failure", async () => {
    mockClientRelease.mockImplementationOnce(() => {
      throw new Error("RELEASE_FAILED");
    });

    const result =
      await withHbceDatabaseTransaction(async () => {
        throw new Error("OPERATION_FAILED");
      });

    expect(result).toMatchObject({
      ok: false,
      state: "ROLLED_BACK",
      error: "OPERATION_FAILED",
      rollbackError: null
    });

    expect(mockPoolEnd)
      .toHaveBeenCalledTimes(1);
  });

  it("Q13 preserves COMMIT_UNKNOWN after discard failure", async () => {
    mockClientQuery.mockImplementation(
      async (sql: unknown) => {
        if (String(sql).trim() === "COMMIT") {
          throw new Error("COMMIT_RESPONSE_LOST");
        }

        return emptyQueryResult();
      }
    );

    mockClientRelease.mockImplementationOnce(() => {
      throw new Error("DISCARD_FAILED");
    });

    const result =
      await withHbceDatabaseTransaction(async () => ({
        candidate: true
      }));

    expect(result).toMatchObject({
      ok: false,
      state: "COMMIT_UNKNOWN"
    });

    expect(result).not.toHaveProperty("value");

    expect(mockClientRelease)
      .toHaveBeenCalledWith(true);

    expect(mockPoolEnd)
      .toHaveBeenCalledTimes(1);

    expect(
      mockClientQuery.mock.calls.map(
        ([sql]) => String(sql).trim()
      )
    ).not.toContain("ROLLBACK");
  });
});


describe("enterprise pool ownership hardening", () => {

  it("Q17 does not retire a replacement pool after an old client release fails", async () => {
    let signalEntered!: () => void;
    let resumeOld!: () => void;

    const entered = new Promise<void>(resolve => {
      signalEntered = resolve;
    });

    const resume = new Promise<void>(resolve => {
      resumeOld = resolve;
    });

    const oldRelease = vi.fn(() => {
      throw new Error("OLD_CLIENT_RELEASE_FAILED");
    });

    mockPoolConnect.mockResolvedValueOnce({
      query: mockClientQuery,
      release: oldRelease
    });

    const oldTransaction =
      withHbceDatabaseTransaction(async () => {
        signalEntered();
        await resume;
        return { old: true };
      });

    await entered;

    try {
      await closeHbceTransactionPool();

      const replacement =
        await withHbceDatabaseTransaction(async () => ({
          replacement: true
        }));

      expect(replacement.ok).toBe(true);

      expect(mockPoolEnd)
        .toHaveBeenCalledTimes(1);
    } finally {
      resumeOld();
    }

    const oldResult = await oldTransaction;

    expect(oldResult).toMatchObject({
      ok: true,
      state: "COMMITTED",
      value: { old: true }
    });

    expect(oldRelease)
      .toHaveBeenCalledTimes(1);

    expect(mockPoolEnd)
      .toHaveBeenCalledTimes(1);
  });

  it("Q18 retires the current pool after its client release fails", async () => {
    mockClientRelease.mockImplementationOnce(() => {
      throw new Error("CURRENT_CLIENT_RELEASE_FAILED");
    });

    const first =
      await withHbceDatabaseTransaction(async () => ({
        first: true
      }));

    expect(first).toMatchObject({
      ok: true,
      state: "COMMITTED"
    });

    expect(mockPoolEnd)
      .toHaveBeenCalledTimes(1);

    const second =
      await withHbceDatabaseTransaction(async () => ({
        second: true
      }));

    expect(second).toMatchObject({
      ok: true,
      state: "COMMITTED",
      value: { second: true }
    });

    await closeHbceTransactionPool();

    expect(mockPoolEnd)
      .toHaveBeenCalledTimes(2);
  });
});

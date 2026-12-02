BEGIN;

SET LOCAL client_min_messages = notice;

CREATE FUNCTION pg_temp.expect_denied(
  test_name TEXT,
  statement TEXT,
  expected_state TEXT
)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> expected_state THEN
      RAISE EXCEPTION
        'FAIL %: expected %, received %',
        test_name, expected_state, SQLSTATE;
    END IF;

    IF expected_state = 'P0001'
      AND SQLERRM <>
        'HBCE_ENTERPRISE_AUTHORITY_APPEND_ONLY'
    THEN
      RAISE EXCEPTION
        'FAIL %: unexpected trigger error',
        test_name;
    END IF;

    RAISE NOTICE 'PASS %', test_name;
    RETURN;
  END;

  RAISE EXCEPTION
    'FAIL %: statement unexpectedly allowed',
    test_name;
END;
$$;

INSERT INTO saas_tenants
  (tenant_id, tenant_slug, name)
VALUES
  ('TENANT-A', 'tenant-a', 'Synthetic A'),
  ('TENANT-B', 'tenant-b', 'Synthetic B');

INSERT INTO ipr_subjects
  (human_ipr, entity)
VALUES
  ('IPR-A', 'Synthetic Operator A'),
  ('IPR-B', 'Synthetic Operator B'),
  ('ISSUER-A', 'Synthetic Issuer A'),
  ('ISSUER-B', 'Synthetic Issuer B');

INSERT INTO saas_workspaces
  (workspace_id, tenant_id, workspace_slug, name)
VALUES
  ('WORKSPACE-A', 'TENANT-A', 'workspace-a', 'A'),
  ('WORKSPACE-B', 'TENANT-B', 'workspace-b', 'B');

INSERT INTO saas_workspace_memberships
  (membership_id, tenant_id, workspace_id, human_ipr, role)
VALUES
  ('MEM-A', 'TENANT-A', 'WORKSPACE-A', 'IPR-A', 'OPERATOR'),
  ('MEM-B', 'TENANT-B', 'WORKSPACE-B', 'IPR-B', 'OPERATOR'),
  ('MEM-IA', 'TENANT-A', 'WORKSPACE-A', 'ISSUER-A', 'ADMIN'),
  ('MEM-IB', 'TENANT-B', 'WORKSPACE-B', 'ISSUER-B', 'ADMIN');

CREATE FUNCTION pg_temp.insert_mandate(
  mid TEXT,
  tid TEXT,
  wid TEXT,
  subject TEXT,
  membership TEXT,
  issuer TEXT,
  issuer_membership TEXT,
  scope_value TEXT,
  duration INTERVAL,
  evidence TEXT DEFAULT repeat('a',64)
)
RETURNS void
LANGUAGE sql
AS $$
INSERT INTO saas_enterprise_mandates (
  mandate_id,
  tenant_id,
  workspace_id,
  human_ipr,
  membership_id,
  issuer_human_ipr,
  issuer_membership_id,
  issuer_authorization_ref_hash,
  authorized_scope,
  source_digest,
  issued_at,
  not_before,
  expires_at
)
VALUES (
  mid, tid, wid, subject, membership,
  issuer, issuer_membership,
  repeat('b',64),
  scope_value,
  evidence,
  transaction_timestamp(),
  transaction_timestamp(),
  transaction_timestamp() + duration
);
$$;

SELECT pg_temp.insert_mandate(
  'MANDATE-A','TENANT-A','WORKSPACE-A',
  'IPR-A','MEM-A','ISSUER-A','MEM-IA',
  'chat:create', interval '1 hour'
);

SELECT pg_temp.insert_mandate(
  'MANDATE-B','TENANT-B','WORKSPACE-B',
  'IPR-B','MEM-B','ISSUER-B','MEM-IB',
  'chat:create', interval '1 hour'
);

DO $$
BEGIN
  IF (SELECT count(*) FROM saas_enterprise_mandates) <> 2
  THEN
    RAISE EXCEPTION 'VALID_MANDATE_COUNT_MISMATCH';
  END IF;
  RAISE NOTICE 'PASS T01_VALID_TENANT_A';
  RAISE NOTICE 'PASS T02_VALID_TENANT_B';
END;
$$;

SELECT pg_temp.expect_denied(
  'T03_FOREIGN_WORKSPACE',
  $q$SELECT pg_temp.insert_mandate(
    'BAD-03','TENANT-A','WORKSPACE-B',
    'IPR-A','MEM-A','ISSUER-A','MEM-IA',
    'chat:create', interval '1 hour')$q$,
  '23503'
);

SELECT pg_temp.expect_denied(
  'T04_FOREIGN_SUBJECT_MEMBERSHIP',
  $q$SELECT pg_temp.insert_mandate(
    'BAD-04','TENANT-A','WORKSPACE-A',
    'IPR-B','MEM-B','ISSUER-A','MEM-IA',
    'chat:create', interval '1 hour')$q$,
  '23503'
);

SELECT pg_temp.expect_denied(
  'T05_FOREIGN_ISSUER',
  $q$SELECT pg_temp.insert_mandate(
    'BAD-05','TENANT-A','WORKSPACE-A',
    'IPR-A','MEM-A','ISSUER-B','MEM-IB',
    'chat:create', interval '1 hour')$q$,
  '23503'
);

SELECT pg_temp.expect_denied(
  'T06_SELF_ISSUANCE',
  $q$SELECT pg_temp.insert_mandate(
    'BAD-06','TENANT-A','WORKSPACE-A',
    'IPR-A','MEM-A','IPR-A','MEM-A',
    'chat:create', interval '1 hour')$q$,
  '23514'
);

SELECT pg_temp.expect_denied(
  'T07_WILDCARD_SCOPE',
  $q$SELECT pg_temp.insert_mandate(
    'BAD-07','TENANT-A','WORKSPACE-A',
    'IPR-A','MEM-A','ISSUER-A','MEM-IA',
    'chat:*', interval '1 hour')$q$,
  '23514'
);

SELECT pg_temp.expect_denied(
  'T08_INVALID_VALIDITY',
  $q$SELECT pg_temp.insert_mandate(
    'BAD-08','TENANT-A','WORKSPACE-A',
    'IPR-A','MEM-A','ISSUER-A','MEM-IA',
    'chat:create', interval '-1 hour')$q$,
  '23514'
);

SELECT pg_temp.expect_denied(
  'T09_INVALID_DIGEST',
  $q$SELECT pg_temp.insert_mandate(
    'BAD-09','TENANT-A','WORKSPACE-A',
    'IPR-A','MEM-A','ISSUER-A','MEM-IA',
    'chat:create', interval '1 hour','fake')$q$,
  '23514'
);

SELECT pg_temp.expect_denied(
  'T10_MANDATE_UPDATE',
  $q$UPDATE saas_enterprise_mandates
    SET authorized_scope='operations:execute'
    WHERE mandate_id='MANDATE-A'$q$,
  'P0001'
);

SELECT pg_temp.expect_denied(
  'T11_MANDATE_DELETE',
  $q$DELETE FROM saas_enterprise_mandates
    WHERE mandate_id='MANDATE-A'$q$,
  'P0001'
);

CREATE FUNCTION pg_temp.insert_revocation(
  rid TEXT,
  tid TEXT,
  wid TEXT,
  mid TEXT,
  issuer TEXT,
  membership TEXT
)
RETURNS void
LANGUAGE sql
AS $$
INSERT INTO saas_enterprise_mandate_revocations (
  revocation_id,
  tenant_id,
  workspace_id,
  mandate_id,
  revoked_by_human_ipr,
  revoked_by_membership_id,
  revocation_authorization_ref_hash,
  source_digest,
  reason_code
)
VALUES (
  rid, tid, wid, mid, issuer, membership,
  repeat('c',64), repeat('d',64),
  'AUTHORITY_WITHDRAWN'
);
$$;

SELECT pg_temp.expect_denied(
  'T12_CROSS_TENANT_REVOCATION',
  $q$SELECT pg_temp.insert_revocation(
    'REV-BAD','TENANT-B','WORKSPACE-B',
    'MANDATE-A','ISSUER-B','MEM-IB')$q$,
  '23503'
);

SELECT pg_temp.insert_revocation(
  'REV-A','TENANT-A','WORKSPACE-A',
  'MANDATE-A','ISSUER-A','MEM-IA'
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM saas_enterprise_mandate_revocations
    WHERE revocation_id = 'REV-A'
      AND mandate_id = 'MANDATE-A'
  ) THEN
    RAISE EXCEPTION 'VALID_REVOCATION_NOT_FOUND';
  END IF;
  RAISE NOTICE 'PASS T13_VALID_REVOCATION';
END;
$$;

SELECT pg_temp.expect_denied(
  'T14_DUPLICATE_REVOCATION',
  $q$SELECT pg_temp.insert_revocation(
    'REV-A2','TENANT-A','WORKSPACE-A',
    'MANDATE-A','ISSUER-A','MEM-IA')$q$,
  '23505'
);

SELECT pg_temp.expect_denied(
  'T15_REVOCATION_UPDATE',
  $q$UPDATE saas_enterprise_mandate_revocations
    SET reason_code='SECURITY_INCIDENT'
    WHERE revocation_id='REV-A'$q$,
  'P0001'
);

SELECT pg_temp.expect_denied(
  'T16_REVOCATION_DELETE',
  $q$DELETE FROM saas_enterprise_mandate_revocations
    WHERE revocation_id='REV-A'$q$,
  'P0001'
);

SELECT pg_temp.expect_denied(
  'T17_MANDATE_TRUNCATE',
  $q$TRUNCATE saas_enterprise_mandates,
    saas_enterprise_mandate_revocations$q$,
  'P0001'
);

SELECT pg_temp.expect_denied(
  'T18_REVOCATION_TRUNCATE',
  $q$TRUNCATE saas_enterprise_mandate_revocations$q$,
  'P0001'
);

SELECT pg_temp.expect_denied(
  'T19_MEMBERSHIP_REBINDING',
  $q$UPDATE saas_workspace_memberships
    SET tenant_id='TENANT-B'
    WHERE membership_id='MEM-A'$q$,
  '23503'
);

SELECT pg_temp.expect_denied(
  'T20_WORKSPACE_REBINDING',
  $q$UPDATE saas_workspaces
    SET tenant_id='TENANT-B'
    WHERE workspace_id='WORKSPACE-A'$q$,
  '23503'
);

DO $$
BEGIN
  IF (
    SELECT count(*) FROM saas_enterprise_mandates
  ) <> 2 OR (
    SELECT count(*) FROM saas_enterprise_mandate_revocations
  ) <> 1 THEN
    RAISE EXCEPTION 'FINAL_STATE_MISMATCH';
  END IF;

  RAISE NOTICE 'PASS T21_FINAL_STATE_INTEGRITY';
END;
$$;

ROLLBACK;

SELECT 'ADVERSARIAL_SQL_TESTS_COMPLETED';

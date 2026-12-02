BEGIN;

SET LOCAL statement_timeout = '10s';

INSERT INTO saas_tenants
  (tenant_id, tenant_slug, name)
VALUES
  ('TENANT-A','tenant-a','Synthetic A'),
  ('TENANT-B','tenant-b','Synthetic B');

INSERT INTO ipr_subjects
  (human_ipr, entity)
VALUES
  ('IPR-A','Synthetic A'),
  ('ISSUER-A','Synthetic Issuer A'),
  ('IPR-B','Synthetic B'),
  ('ISSUER-B','Synthetic Issuer B');

INSERT INTO saas_workspaces
  (workspace_id, tenant_id, workspace_slug, name)
VALUES
  ('WORKSPACE-A','TENANT-A','workspace-a','A'),
  ('WORKSPACE-B','TENANT-B','workspace-b','B');

INSERT INTO saas_workspace_memberships
  (membership_id, tenant_id, workspace_id, human_ipr)
VALUES
  ('MEM-A','TENANT-A','WORKSPACE-A','IPR-A'),
  ('MEM-IA','TENANT-A','WORKSPACE-A','ISSUER-A'),
  ('MEM-B','TENANT-B','WORKSPACE-B','IPR-B'),
  ('MEM-IB','TENANT-B','WORKSPACE-B','ISSUER-B');

CREATE FUNCTION pg_temp.add_mandate(
  p_id text,
  p_start timestamptz,
  p_end timestamptz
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
    p_id,
    'TENANT-A',
    'WORKSPACE-A',
    'IPR-A',
    'MEM-A',
    'ISSUER-A',
    'MEM-IA',
    repeat('a',64),
    'chat:create',
    repeat('b',64),
    now() - interval '3 days',
    p_start,
    p_end
  );
$$;

SELECT pg_temp.add_mandate(
  'MANDATE-A',
  now() - interval '1 day',
  now() + interval '1 day'
);

CREATE FUNCTION pg_temp.expect_lookup(
  p_label text,
  p_tenant text,
  p_workspace text,
  p_ipr text,
  p_scope text,
  p_expected integer
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  actual integer := 0;
  row_data record;
BEGIN
  FOR row_data IN EXECUTE format(
    'EXECUTE hbce_mandate_lookup(%L,%L,%L,%L)',
    p_tenant,
    p_workspace,
    p_ipr,
    p_scope
  )
  LOOP
    actual := actual + 1;

    IF row_data.tenant_id IS DISTINCT FROM p_tenant
      OR row_data.workspace_id IS DISTINCT FROM p_workspace
      OR row_data.human_ipr IS DISTINCT FROM p_ipr
      OR row_data.authorized_scope IS DISTINCT FROM p_scope
    THEN
      RAISE EXCEPTION 'BINDING_LEAK %', p_label;
    END IF;
  END LOOP;

  IF actual <> p_expected THEN
    RAISE EXCEPTION
      'FAIL % expected=% actual=%',
      p_label,p_expected,actual;
  END IF;

  RAISE NOTICE 'PASS %',p_label;
END;
$$;

SELECT pg_temp.expect_lookup(
  'Q01_VALID_MANDATE',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',1
);

SELECT pg_temp.expect_lookup(
  'Q02_FOREIGN_TENANT',
  'TENANT-B','WORKSPACE-A','IPR-A','chat:create',0
);

SELECT pg_temp.expect_lookup(
  'Q03_FOREIGN_WORKSPACE',
  'TENANT-A','WORKSPACE-B','IPR-A','chat:create',0
);

SELECT pg_temp.expect_lookup(
  'Q04_FOREIGN_IPR',
  'TENANT-A','WORKSPACE-A','IPR-B','chat:create',0
);

SELECT pg_temp.expect_lookup(
  'Q05_UNAUTHORIZED_SCOPE',
  'TENANT-A','WORKSPACE-A','IPR-A','operations:execute',0
);

SELECT pg_temp.expect_lookup(
  'Q06_WILDCARD_SCOPE',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:*',0
);

UPDATE saas_tenants
SET status='SUSPENDED'
WHERE tenant_id='TENANT-A';

SELECT pg_temp.expect_lookup(
  'Q07_SUSPENDED_TENANT',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',0
);

UPDATE saas_tenants
SET status='ACTIVE'
WHERE tenant_id='TENANT-A';

UPDATE saas_workspaces
SET status='SUSPENDED'
WHERE workspace_id='WORKSPACE-A';

SELECT pg_temp.expect_lookup(
  'Q08_SUSPENDED_WORKSPACE',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',0
);

UPDATE saas_workspaces
SET status='ACTIVE'
WHERE workspace_id='WORKSPACE-A';

UPDATE ipr_subjects
SET status='SUSPENDED'
WHERE human_ipr='IPR-A';

SELECT pg_temp.expect_lookup(
  'Q09_INACTIVE_SUBJECT',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',0
);

UPDATE ipr_subjects
SET status='ACTIVE'
WHERE human_ipr='IPR-A';

UPDATE ipr_subjects
SET status='SUSPENDED'
WHERE human_ipr='ISSUER-A';

SELECT pg_temp.expect_lookup(
  'Q10_INACTIVE_ISSUER',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',0
);

UPDATE ipr_subjects
SET status='ACTIVE'
WHERE human_ipr='ISSUER-A';

UPDATE saas_workspace_memberships
SET status='SUSPENDED'
WHERE membership_id='MEM-A';

SELECT pg_temp.expect_lookup(
  'Q11_INACTIVE_MEMBERSHIP',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',0
);

UPDATE saas_workspace_memberships
SET status='ACTIVE'
WHERE membership_id='MEM-A';

UPDATE saas_workspace_memberships
SET status='SUSPENDED'
WHERE membership_id='MEM-IA';

SELECT pg_temp.expect_lookup(
  'Q12_INACTIVE_ISSUER_MEMBERSHIP',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',0
);

UPDATE saas_workspace_memberships
SET status='ACTIVE'
WHERE membership_id='MEM-IA';

SELECT pg_temp.add_mandate(
  'MANDATE-EXPIRED',
  now() - interval '2 days',
  now() - interval '1 day'
);

SELECT pg_temp.expect_lookup(
  'Q13_EXPIRED_EXCLUDED',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',1
);

SELECT pg_temp.add_mandate(
  'MANDATE-FUTURE',
  now() + interval '1 day',
  now() + interval '2 days'
);

SELECT pg_temp.expect_lookup(
  'Q14_FUTURE_EXCLUDED',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',1
);

SAVEPOINT ambiguity_test;

SELECT pg_temp.add_mandate(
  'MANDATE-A2',
  now() - interval '1 day',
  now() + interval '1 day'
);

SELECT pg_temp.expect_lookup(
  'Q15_AMBIGUITY_VISIBLE',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',2
);

ROLLBACK TO SAVEPOINT ambiguity_test;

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
  'REV-A',
  'TENANT-A',
  'WORKSPACE-A',
  'MANDATE-A',
  'ISSUER-A',
  'MEM-IA',
  repeat('c',64),
  repeat('d',64),
  'AUTHORITY_WITHDRAWN'
);

SELECT pg_temp.expect_lookup(
  'Q16_REVOKED_EXCLUDED',
  'TENANT-A','WORKSPACE-A','IPR-A','chat:create',0
);

ROLLBACK;

SELECT 'PHYSICAL_QUERY_TESTS_COMPLETED';

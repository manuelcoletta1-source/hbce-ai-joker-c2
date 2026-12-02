BEGIN;

SET LOCAL search_path = public, pg_catalog;

CREATE FUNCTION pg_temp.expect_rejection(
  label TEXT,
  command TEXT,
  expected_state TEXT,
  expected_message TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  actual_state TEXT;
  actual_message TEXT;
BEGIN
  BEGIN
    EXECUTE command;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS
      actual_state = RETURNED_SQLSTATE,
      actual_message = MESSAGE_TEXT;

    IF actual_state <> expected_state
       OR (
         expected_message IS NOT NULL
         AND actual_message <> expected_message
       )
    THEN
      RAISE EXCEPTION
        '% unexpected rejection: % %',
        label, actual_state, actual_message;
    END IF;

    RAISE NOTICE '% PASS', label;
    RETURN;
  END;

  RAISE EXCEPTION '% unexpectedly accepted', label;
END;
$$;

INSERT INTO saas_tenants
  (tenant_id, tenant_slug, name)
VALUES
  ('T-A', 'tenant-a', 'Synthetic A'),
  ('T-B', 'tenant-b', 'Synthetic B');

INSERT INTO ipr_subjects
  (human_ipr, entity)
VALUES
  ('IPR-A', 'Synthetic A'),
  ('IPR-B', 'Synthetic B');

INSERT INTO saas_workspaces
  (workspace_id, tenant_id, workspace_slug, name)
VALUES
  ('W-A', 'T-A', 'workspace-a', 'Workspace A'),
  ('W-B', 'T-B', 'workspace-b', 'Workspace B');

INSERT INTO saas_workspace_memberships
  (membership_id, tenant_id, workspace_id, human_ipr)
VALUES
  ('M-A', 'T-A', 'W-A', 'IPR-A'),
  ('M-B', 'T-B', 'W-B', 'IPR-B');

INSERT INTO saas_enterprise_trust_sources (
  trust_source_id, tenant_id,
  organization_ref, issuer_ref, trust_profile_ref,
  trust_material_digest, source_digest,
  approval_ref_hash, recorded_at,
  not_before, expires_at
)
VALUES (
  'TS-A', 'T-A',
  'SYNTHETIC-ORG-A', 'SYNTHETIC-ISSUER',
  'SYNTHETIC-PROFILE',
  repeat('a',64), repeat('b',64),
  repeat('c',64), now(),
  now(), now() + interval '1 day'
);

INSERT INTO saas_enterprise_authority_grants (
  authority_grant_id, tenant_id, workspace_id,
  human_ipr, membership_id, trust_source_id,
  authorized_action, authorized_mandate_scope,
  source_digest, authority_ref_hash,
  issued_at, not_before, expires_at
)
VALUES (
  'G-A', 'T-A', 'W-A',
  'IPR-A', 'M-A', 'TS-A',
  'mandate:issue', 'chat:create',
  repeat('d',64), repeat('e',64),
  now(), now(), now() + interval '1 hour'
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM saas_enterprise_authority_grants
    WHERE authority_grant_id = 'G-A'
      AND tenant_id = 'T-A'
      AND workspace_id = 'W-A'
      AND human_ipr = 'IPR-A'
      AND authorized_action = 'mandate:issue'
      AND authorized_mandate_scope = 'chat:create'
  ) THEN
    RAISE EXCEPTION 'Q01 valid grant missing';
  END IF;

  RAISE NOTICE 'Q01 VALID_GRANT PASS';
END;
$$;

CREATE FUNCTION pg_temp.insert_grant(
  gid TEXT,
  tid TEXT,
  wid TEXT,
  ipr TEXT,
  mid TEXT,
  tsid TEXT,
  action TEXT,
  scope TEXT,
  digest TEXT,
  expiration TIMESTAMPTZ,
  legal BOOLEAN DEFAULT false
)
RETURNS VOID
LANGUAGE sql
AS $$
  INSERT INTO saas_enterprise_authority_grants (
    authority_grant_id, tenant_id, workspace_id,
    human_ipr, membership_id, trust_source_id,
    authorized_action, authorized_mandate_scope,
    source_digest, authority_ref_hash,
    issued_at, not_before, expires_at,
    legal_certification
  )
  VALUES (
    gid, tid, wid, ipr, mid, tsid,
    action, scope, digest, repeat('e',64),
    now(), now(), expiration, legal
  );
$$;

SELECT pg_temp.expect_rejection(
  'Q02 CROSS_TENANT_SOURCE',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-B','W-B','IPR-B','M-B','TS-A',
    'mandate:issue','chat:create',
    repeat('a',64),now()+interval '1 hour'
  )$q$,
  '23503'
);

SELECT pg_temp.expect_rejection(
  'Q03 FOREIGN_WORKSPACE',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-B','IPR-B','M-B','TS-A',
    'mandate:issue','chat:create',
    repeat('a',64),now()+interval '1 hour'
  )$q$,
  '23503'
);

SELECT pg_temp.expect_rejection(
  'Q04 FOREIGN_MEMBERSHIP',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-A','IPR-A','M-B','TS-A',
    'mandate:issue','chat:create',
    repeat('a',64),now()+interval '1 hour'
  )$q$,
  '23503'
);

SELECT pg_temp.expect_rejection(
  'Q05 FOREIGN_IPR',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-A','IPR-B','M-A','TS-A',
    'mandate:issue','chat:create',
    repeat('a',64),now()+interval '1 hour'
  )$q$,
  '23503'
);

SELECT pg_temp.expect_rejection(
  'Q06 WILDCARD_ACTION',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-A','IPR-A','M-A','TS-A',
    'mandate:*','chat:create',
    repeat('a',64),now()+interval '1 hour'
  )$q$,
  '23514'
);

SELECT pg_temp.expect_rejection(
  'Q07 WILDCARD_SCOPE',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-A','IPR-A','M-A','TS-A',
    'mandate:issue','chat:*',
    repeat('a',64),now()+interval '1 hour'
  )$q$,
  '23514'
);

SELECT pg_temp.expect_rejection(
  'Q08 NEWLINE_SCOPE',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-A','IPR-A','M-A','TS-A',
    'mandate:issue',E'chat:create\n',
    repeat('a',64),now()+interval '1 hour'
  )$q$,
  '23514'
);

SELECT pg_temp.expect_rejection(
  'Q09 INVALID_DIGEST',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-A','IPR-A','M-A','TS-A',
    'mandate:issue','chat:create',
    repeat('a',63),now()+interval '1 hour'
  )$q$,
  '23514'
);

SELECT pg_temp.expect_rejection(
  'Q10 INVALID_EXPIRATION',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-A','IPR-A','M-A','TS-A',
    'mandate:issue','chat:create',
    repeat('a',64),now()
  )$q$,
  '23514'
);

SELECT pg_temp.expect_rejection(
  'Q11 LEGAL_CERTIFICATION_DENIED',
  $q$SELECT pg_temp.insert_grant(
    'G-X','T-A','W-A','IPR-A','M-A','TS-A',
    'mandate:issue','chat:create',
    repeat('a',64),now()+interval '1 hour',true
  )$q$,
  '23514'
);

SELECT pg_temp.expect_rejection(
  'Q12 DUPLICATE_GRANT_ID',
  $q$SELECT pg_temp.insert_grant(
    'G-A','T-A','W-A','IPR-A','M-A','TS-A',
    'mandate:issue','chat:create',
    repeat('a',64),now()+interval '1 hour'
  )$q$,
  '23505'
);

SELECT pg_temp.expect_rejection(
  'Q14 FOREIGN_GRANT_REVOCATION',
  $q$INSERT INTO saas_enterprise_authority_revocations (
    revocation_id, tenant_id, workspace_id,
    authority_grant_id, authorization_ref_hash,
    source_digest, reason_code
  ) VALUES (
    'R-X','T-B','W-B','G-A',
    repeat('a',64),repeat('b',64),
    'AUTHORITY_WITHDRAWN'
  )$q$,
  '23503'
);

SELECT pg_temp.expect_rejection(
  'Q15 FOREIGN_TRUST_REVOCATION',
  $q$INSERT INTO saas_enterprise_trust_source_revocations (
    revocation_id, tenant_id, trust_source_id,
    authorization_ref_hash, source_digest,
    reason_code
  ) VALUES (
    'RT-X','T-B','TS-A',
    repeat('a',64),repeat('b',64),
    'TRUST_WITHDRAWN'
  )$q$,
  '23503'
);

INSERT INTO saas_enterprise_authority_revocations (
  revocation_id, tenant_id, workspace_id,
  authority_grant_id, authorization_ref_hash,
  source_digest, reason_code
)
VALUES (
  'R-A','T-A','W-A','G-A',
  repeat('f',64),repeat('a',64),
  'AUTHORITY_WITHDRAWN'
);

INSERT INTO saas_enterprise_trust_source_revocations (
  revocation_id, tenant_id, trust_source_id,
  authorization_ref_hash, source_digest,
  reason_code
)
VALUES (
  'RT-A','T-A','TS-A',
  repeat('f',64),repeat('a',64),
  'TRUST_WITHDRAWN'
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM saas_enterprise_authority_revocations
    WHERE authority_grant_id = 'G-A'
      AND revocation_id = 'R-A'
  ) OR NOT EXISTS (
    SELECT 1
    FROM saas_enterprise_trust_source_revocations
    WHERE trust_source_id = 'TS-A'
      AND revocation_id = 'RT-A'
  ) THEN
    RAISE EXCEPTION 'Q13 revocation missing';
  END IF;

  RAISE NOTICE 'Q13 REVOCATION_PERSISTENCE PASS';
END;
$$;



DO $$
DECLARE
  relation_name TEXT;
  command TEXT;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'saas_enterprise_trust_sources',
    'saas_enterprise_trust_source_revocations',
    'saas_enterprise_authority_grants',
    'saas_enterprise_authority_revocations'
  ]
  LOOP
    FOREACH command IN ARRAY ARRAY[
      format(
        'UPDATE %I SET legal_certification=false',
        relation_name
      ),
      format('DELETE FROM %I', relation_name),
      format('TRUNCATE %I CASCADE', relation_name)
    ]
    LOOP
      PERFORM pg_temp.expect_rejection(
        'APPEND_ONLY ' || command,
        command,
        'P0001',
        'HBCE_ENTERPRISE_AUTHORITY_REGISTRY_APPEND_ONLY'
      );
    END LOOP;
  END LOOP;
END;
$$;

SELECT pg_temp.expect_rejection(
  'Q28 DUPLICATE_TRUST_REVOCATION',
  $q$INSERT INTO saas_enterprise_trust_source_revocations (
    revocation_id, tenant_id, trust_source_id,
    authorization_ref_hash, source_digest,
    reason_code
  ) VALUES (
    'RT-SECOND','T-A','TS-A',
    repeat('a',64),repeat('b',64),
    'TRUST_WITHDRAWN'
  )$q$,
  '23505'
);

SELECT pg_temp.expect_rejection(
  'Q29 DUPLICATE_GRANT_REVOCATION',
  $q$INSERT INTO saas_enterprise_authority_revocations (
    revocation_id, tenant_id, workspace_id,
    authority_grant_id, authorization_ref_hash,
    source_digest, reason_code
  ) VALUES (
    'R-SECOND','T-A','W-A','G-A',
    repeat('a',64),repeat('b',64),
    'AUTHORITY_WITHDRAWN'
  )$q$,
  '23505'
);

ROLLBACK;

SELECT 'REGISTRY_ADVERSARIAL_QUALIFICATION_PASS';

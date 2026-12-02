BEGIN;

-- HBCE Enterprise Issuer Authority Registry
-- SAAS-012D03-B v0.1
-- R&D candidate.
-- No automatic trust provisioning.
-- No operational authorization.

CREATE TABLE saas_enterprise_trust_sources (
  trust_source_id TEXT PRIMARY KEY,

  tenant_id TEXT NOT NULL
    REFERENCES saas_tenants(tenant_id)
    ON DELETE RESTRICT,

  organization_ref TEXT NOT NULL,

  issuer_ref TEXT NOT NULL,

  trust_profile_ref TEXT NOT NULL,

  trust_material_digest TEXT NOT NULL,

  source_digest TEXT NOT NULL,

  approval_ref_hash TEXT NOT NULL,

  recorded_at TIMESTAMPTZ NOT NULL
    DEFAULT clock_timestamp(),

  not_before TIMESTAMPTZ NOT NULL,

  expires_at TIMESTAMPTZ NOT NULL,

  legal_certification BOOLEAN NOT NULL
    DEFAULT false,

  UNIQUE (tenant_id, trust_source_id),

  CHECK (
    length(trust_source_id) BETWEEN 1 AND 256
    AND btrim(trust_source_id) = trust_source_id
  ),

  CHECK (
    btrim(organization_ref) <> ''
    AND btrim(issuer_ref) <> ''
    AND btrim(trust_profile_ref) <> ''
  ),

  CHECK (
    length(trust_material_digest) = 64
    AND trust_material_digest !~ '[^0-9a-f]'
  ),

  CHECK (
    length(source_digest) = 64
    AND source_digest !~ '[^0-9a-f]'
  ),

  CHECK (
    length(approval_ref_hash) = 64
    AND approval_ref_hash !~ '[^0-9a-f]'
  ),

  CHECK (
    isfinite(recorded_at)
    AND isfinite(not_before)
    AND isfinite(expires_at)
    AND not_before >= recorded_at
    AND expires_at > not_before
  ),

  CHECK (legal_certification = false)
);

CREATE TABLE saas_enterprise_trust_source_revocations (
  revocation_id TEXT PRIMARY KEY,

  tenant_id TEXT NOT NULL,

  trust_source_id TEXT NOT NULL UNIQUE,

  authorization_ref_hash TEXT NOT NULL,

  source_digest TEXT NOT NULL,

  revoked_at TIMESTAMPTZ NOT NULL
    DEFAULT clock_timestamp(),

  reason_code TEXT NOT NULL,

  legal_certification BOOLEAN NOT NULL
    DEFAULT false,

  FOREIGN KEY (
    tenant_id,
    trust_source_id
  )
  REFERENCES saas_enterprise_trust_sources (
    tenant_id,
    trust_source_id
  )
  ON DELETE RESTRICT,

  CHECK (
    length(revocation_id) BETWEEN 1 AND 256
    AND btrim(revocation_id) = revocation_id
  ),

  CHECK (
    length(authorization_ref_hash) = 64
    AND authorization_ref_hash !~ '[^0-9a-f]'
  ),

  CHECK (
    length(source_digest) = 64
    AND source_digest !~ '[^0-9a-f]'
  ),

  CHECK (isfinite(revoked_at)),

  CHECK (
    reason_code IN (
      'TRUST_WITHDRAWN',
      'SOURCE_COMPROMISED',
      'ORGANIZATION_REVOKED',
      'POLICY_VIOLATION',
      'ADMINISTRATIVE_REVOCATION'
    )
  ),

  CHECK (legal_certification = false)
);

CREATE TABLE saas_enterprise_authority_grants (
  authority_grant_id TEXT PRIMARY KEY,

  tenant_id TEXT NOT NULL,

  workspace_id TEXT NOT NULL,

  human_ipr TEXT NOT NULL,

  membership_id TEXT NOT NULL,

  trust_source_id TEXT NOT NULL,

  authorized_action TEXT NOT NULL,

  authorized_mandate_scope TEXT NOT NULL,

  source_digest TEXT NOT NULL,

  authority_ref_hash TEXT NOT NULL,

  issued_at TIMESTAMPTZ NOT NULL
    DEFAULT clock_timestamp(),

  not_before TIMESTAMPTZ NOT NULL,

  expires_at TIMESTAMPTZ NOT NULL,

  legal_certification BOOLEAN NOT NULL
    DEFAULT false,

  UNIQUE (
    tenant_id,
    workspace_id,
    authority_grant_id
  ),

  FOREIGN KEY (
    tenant_id,
    trust_source_id
  )
  REFERENCES saas_enterprise_trust_sources (
    tenant_id,
    trust_source_id
  )
  ON DELETE RESTRICT,

  FOREIGN KEY (
    tenant_id,
    workspace_id
  )
  REFERENCES saas_workspaces (
    tenant_id,
    workspace_id
  )
  ON DELETE RESTRICT,

  FOREIGN KEY (
    tenant_id,
    workspace_id,
    human_ipr,
    membership_id
  )
  REFERENCES saas_workspace_memberships (
    tenant_id,
    workspace_id,
    human_ipr,
    membership_id
  )
  ON DELETE RESTRICT,

  FOREIGN KEY (human_ipr)
  REFERENCES ipr_subjects(human_ipr)
  ON DELETE RESTRICT,

  CHECK (
    length(authority_grant_id) BETWEEN 1 AND 256
    AND btrim(authority_grant_id) = authority_grant_id
  ),

  CHECK (
    authorized_action IN (
      'mandate:issue',
      'mandate:revoke'
    )
  ),

  CHECK (
    length(authorized_mandate_scope) <= 128
    AND authorized_mandate_scope !~ '[^a-z0-9_:-]'
    AND authorized_mandate_scope ~
      '^[a-z][a-z0-9_-]*(:[a-z][a-z0-9_-]*)+$'
  ),

  CHECK (
    length(source_digest) = 64
    AND source_digest !~ '[^0-9a-f]'
  ),

  CHECK (
    length(authority_ref_hash) = 64
    AND authority_ref_hash !~ '[^0-9a-f]'
  ),

  CHECK (
    isfinite(issued_at)
    AND isfinite(not_before)
    AND isfinite(expires_at)
    AND not_before >= issued_at
    AND expires_at > not_before
  ),

  CHECK (legal_certification = false)
);

CREATE INDEX saas_enterprise_authority_lookup_idx
ON saas_enterprise_authority_grants (
  tenant_id,
  workspace_id,
  human_ipr,
  authorized_action,
  authorized_mandate_scope,
  expires_at
);

CREATE TABLE saas_enterprise_authority_revocations (
  revocation_id TEXT PRIMARY KEY,

  tenant_id TEXT NOT NULL,

  workspace_id TEXT NOT NULL,

  authority_grant_id TEXT NOT NULL UNIQUE,

  authorization_ref_hash TEXT NOT NULL,

  source_digest TEXT NOT NULL,

  revoked_at TIMESTAMPTZ NOT NULL
    DEFAULT clock_timestamp(),

  reason_code TEXT NOT NULL,

  legal_certification BOOLEAN NOT NULL
    DEFAULT false,

  FOREIGN KEY (
    tenant_id,
    workspace_id,
    authority_grant_id
  )
  REFERENCES saas_enterprise_authority_grants (
    tenant_id,
    workspace_id,
    authority_grant_id
  )
  ON DELETE RESTRICT,

  CHECK (
    length(revocation_id) BETWEEN 1 AND 256
    AND btrim(revocation_id) = revocation_id
  ),

  CHECK (
    length(authorization_ref_hash) = 64
    AND authorization_ref_hash !~ '[^0-9a-f]'
  ),

  CHECK (
    length(source_digest) = 64
    AND source_digest !~ '[^0-9a-f]'
  ),

  CHECK (isfinite(revoked_at)),

  CHECK (
    reason_code IN (
      'AUTHORITY_WITHDRAWN',
      'MEMBERSHIP_TERMINATED',
      'SOURCE_COMPROMISED',
      'IDENTITY_REVOKED',
      'POLICY_VIOLATION',
      'ADMINISTRATIVE_REVOCATION'
    )
  ),

  CHECK (legal_certification = false)
);

CREATE FUNCTION hbce_enterprise_authority_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'HBCE_ENTERPRISE_AUTHORITY_REGISTRY_APPEND_ONLY';
END;
$$;

DO $$
DECLARE
  relation_name TEXT;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'saas_enterprise_trust_sources',
    'saas_enterprise_trust_source_revocations',
    'saas_enterprise_authority_grants',
    'saas_enterprise_authority_revocations'
  ]
  LOOP
    EXECUTE format(
      'CREATE TRIGGER hbce_authority_no_mutation
       BEFORE UPDATE OR DELETE ON %I
       FOR EACH ROW
       EXECUTE FUNCTION
         hbce_enterprise_authority_immutable()',
      relation_name
    );

    EXECUTE format(
      'CREATE TRIGGER hbce_authority_no_truncate
       BEFORE TRUNCATE ON %I
       FOR EACH STATEMENT
       EXECUTE FUNCTION
         hbce_enterprise_authority_immutable()',
      relation_name
    );

    EXECUTE format(
      'REVOKE ALL ON TABLE %I FROM PUBLIC',
      relation_name
    );
  END LOOP;
END;
$$;

COMMIT;

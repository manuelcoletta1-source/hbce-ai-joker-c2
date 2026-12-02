BEGIN;

-- HBCE Enterprise Persistent Mandate Authority
-- Revision: SAAS-012B-v0.1
-- R&D candidate. No operational authorization.

CREATE UNIQUE INDEX saas_workspace_enterprise_binding_uq
ON saas_workspaces (
  tenant_id,
  workspace_id
);

CREATE UNIQUE INDEX saas_membership_enterprise_binding_uq
ON saas_workspace_memberships (
  tenant_id,
  workspace_id,
  human_ipr,
  membership_id
);

CREATE TABLE saas_enterprise_mandates (
  mandate_id TEXT PRIMARY KEY,

  tenant_id TEXT NOT NULL
    REFERENCES saas_tenants(tenant_id)
    ON DELETE RESTRICT,

  workspace_id TEXT NOT NULL,

  human_ipr TEXT NOT NULL
    REFERENCES ipr_subjects(human_ipr)
    ON DELETE RESTRICT,

  membership_id TEXT NOT NULL,

  issuer_human_ipr TEXT NOT NULL
    REFERENCES ipr_subjects(human_ipr)
    ON DELETE RESTRICT,

  issuer_membership_id TEXT NOT NULL,

  issuer_authorization_ref_hash TEXT NOT NULL,

  authorized_scope TEXT NOT NULL,

  source_digest TEXT NOT NULL,

  issued_at TIMESTAMPTZ NOT NULL
    DEFAULT clock_timestamp(),

  not_before TIMESTAMPTZ NOT NULL,

  expires_at TIMESTAMPTZ NOT NULL,

  legal_certification BOOLEAN NOT NULL
    DEFAULT false,

  UNIQUE (
    tenant_id,
    workspace_id,
    mandate_id
  ),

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

  FOREIGN KEY (
    tenant_id,
    workspace_id,
    issuer_human_ipr,
    issuer_membership_id
  )
  REFERENCES saas_workspace_memberships (
    tenant_id,
    workspace_id,
    human_ipr,
    membership_id
  )
  ON DELETE RESTRICT,

  CHECK (
    length(mandate_id) BETWEEN 1 AND 256
    AND btrim(mandate_id) = mandate_id
  ),

  CHECK (
    btrim(tenant_id) <> ''
    AND btrim(workspace_id) <> ''
    AND btrim(human_ipr) <> ''
    AND btrim(membership_id) <> ''
    AND btrim(issuer_human_ipr) <> ''
    AND btrim(issuer_membership_id) <> ''
  ),

  CHECK (
    human_ipr <> issuer_human_ipr
  ),

  CHECK (
    authorized_scope ~
      '^[a-z][a-z0-9_-]*(:[a-z][a-z0-9_-]*)+$'
    AND length(authorized_scope) <= 128
  ),

  CHECK (
    issuer_authorization_ref_hash ~
      '^[0-9a-f]{64}$'
  ),

  CHECK (
    source_digest ~ '^[0-9a-f]{64}$'
  ),

  CHECK (
    isfinite(issued_at)
    AND isfinite(not_before)
    AND isfinite(expires_at)
    AND not_before >= issued_at
    AND expires_at > not_before
  ),

  CHECK (
    legal_certification = false
  )
);

CREATE INDEX saas_enterprise_mandate_lookup_idx
ON saas_enterprise_mandates (
  tenant_id,
  workspace_id,
  human_ipr,
  authorized_scope,
  expires_at
);

CREATE TABLE saas_enterprise_mandate_revocations (
  revocation_id TEXT PRIMARY KEY,

  tenant_id TEXT NOT NULL,

  workspace_id TEXT NOT NULL,

  mandate_id TEXT NOT NULL UNIQUE,

  revoked_by_human_ipr TEXT NOT NULL
    REFERENCES ipr_subjects(human_ipr)
    ON DELETE RESTRICT,

  revoked_by_membership_id TEXT NOT NULL,

  revocation_authorization_ref_hash TEXT NOT NULL,

  source_digest TEXT NOT NULL,

  revoked_at TIMESTAMPTZ NOT NULL
    DEFAULT clock_timestamp(),

  reason_code TEXT NOT NULL,

  legal_certification BOOLEAN NOT NULL
    DEFAULT false,

  FOREIGN KEY (
    tenant_id,
    workspace_id,
    mandate_id
  )
  REFERENCES saas_enterprise_mandates (
    tenant_id,
    workspace_id,
    mandate_id
  )
  ON DELETE RESTRICT,

  FOREIGN KEY (
    tenant_id,
    workspace_id,
    revoked_by_human_ipr,
    revoked_by_membership_id
  )
  REFERENCES saas_workspace_memberships (
    tenant_id,
    workspace_id,
    human_ipr,
    membership_id
  )
  ON DELETE RESTRICT,

  CHECK (
    length(revocation_id) BETWEEN 1 AND 256
    AND btrim(revocation_id) = revocation_id
  ),

  CHECK (
    revocation_authorization_ref_hash ~
      '^[0-9a-f]{64}$'
  ),

  CHECK (
    source_digest ~ '^[0-9a-f]{64}$'
  ),

  CHECK (
    isfinite(revoked_at)
  ),

  CHECK (
    reason_code IN (
      'AUTHORITY_WITHDRAWN',
      'MEMBERSHIP_TERMINATED',
      'SECURITY_INCIDENT',
      'IDENTITY_REVOKED',
      'POLICY_VIOLATION',
      'ADMINISTRATIVE_REVOCATION'
    )
  ),

  CHECK (
    legal_certification = false
  )
);

CREATE FUNCTION hbce_enterprise_mandate_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'HBCE_ENTERPRISE_AUTHORITY_APPEND_ONLY';
END;
$$;

CREATE TRIGGER saas_enterprise_mandate_no_mutation
BEFORE UPDATE OR DELETE
ON saas_enterprise_mandates
FOR EACH ROW
EXECUTE FUNCTION hbce_enterprise_mandate_immutable();

CREATE TRIGGER saas_enterprise_revocation_no_mutation
BEFORE UPDATE OR DELETE
ON saas_enterprise_mandate_revocations
FOR EACH ROW
EXECUTE FUNCTION hbce_enterprise_mandate_immutable();

CREATE TRIGGER saas_enterprise_mandate_no_truncate
BEFORE TRUNCATE
ON saas_enterprise_mandates
FOR EACH STATEMENT
EXECUTE FUNCTION hbce_enterprise_mandate_immutable();

CREATE TRIGGER saas_enterprise_revocation_no_truncate
BEFORE TRUNCATE
ON saas_enterprise_mandate_revocations
FOR EACH STATEMENT
EXECUTE FUNCTION hbce_enterprise_mandate_immutable();

COMMIT;

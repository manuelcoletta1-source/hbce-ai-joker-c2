import {
  verifyIospaceAuthority
} from "@/lib/ipr-iospace-client";

import {
  verifyPersistentIospaceAuthority
} from "@/lib/ipr-iospace-authority";

import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual
} from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import {
  IPR_AUTH_BOUNDARY,
  IPR_AUTH_COOKIE_NAME,
  IPR_AUTH_DATABASE_REQUIREMENT,
  IPR_AUTH_PASSWORD_BOUNDARY,
  IPR_AUTH_SESSION_BOUNDARY,
  evaluateIprPasswordPolicy,
  normalizeHumanIpr
} from "@/lib/ipr-auth";

import {
  describeDefaultIprAuthStore,
  getDefaultIprAuthStore,
  getPublicSessionFromStoredSession
} from "@/lib/ipr-session-store";

import {
  IPR_ACCOUNT_DATABASE_REQUIREMENT,
  IPR_ACCOUNT_PROFILE_BOUNDARY,
  IPR_ACCOUNT_STORE_BOUNDARY,
  describeDefaultIprAccountStore,
  getDefaultIprAccountStore,
  toPublicIprAccountProfile
} from "@/lib/ipr-account-store";

import {
  withHbceDatabaseTransaction
} from "@/lib/ipr-database-transaction";

import {
  getDefaultIprAuthRateLimitStore,
  resolveIprAuthRateLimitClientIp
} from "@/lib/ipr-auth-rate-limit-store";

import {
  consumeIospaceHandoff
} from "@/lib/ipr-iospace-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type JsonRecord = Record<string, unknown>;

type IprLoginMode = "LOGIN" | "SET_PASSWORD";

type MinimalIprHandoffEvaluation =
  | {
      ok: true;
      reason: "IPR_HANDOFF_VALID";
      humanIpr: string;
      entity: string;
      certificateId: string;
      certificateKind: string;
      certificateStatus: string;
      certificateScope: string[];
      cardSerial: string | null;
      certificateHash: string | null;
      accessDecision: string;
      accessScope: string;
      identityBinding: string;
      matrixState: string;
      semanticMemoryScope: string;
      handoffHash: string;
      source: string;
    }
  | {
      ok: false;
      reason:
        | "IPR_HANDOFF_MISSING"
        | "IPR_HANDOFF_SUBJECT_MISMATCH"
        | "IPR_HANDOFF_CERTIFICATE_MISSING"
        | "IPR_HANDOFF_CERTIFICATE_NOT_ACTIVE"
        | "IPR_HANDOFF_SCOPE_MISSING"
        | "IPR_HANDOFF_ACCESS_DENIED"
        | "IPR_HANDOFF_IDENTITY_BINDING_INVALID";
      detail: string;
    };

const DEFAULT_RUNTIME_IPR = "IPR-AI-0001";
const DEFAULT_ACCESS_SCOPE = "JOKER_C2_ACCESS";
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

const PASSWORD_ALGORITHM = "scrypt-sha256-v1";
const PASSWORD_KEY_LENGTH = 64;

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCK_DURATION_SECONDS = 15 * 60;

const DUMMY_PASSWORD_SALT =
  "HBCE-IPR-AUTH-DUMMY-SALT-v1";

const DUMMY_PASSWORD_HASH = scryptSync(
  "HBCE-IPR-AUTH-DUMMY-CREDENTIAL-v1",
  DUMMY_PASSWORD_SALT,
  PASSWORD_KEY_LENGTH
).toString("hex");

const ROUTE_BOUNDARY =
  "This route creates and verifies HBCE IPR account access for JOKER-C2. It stores password hashes and session token hashes only. It does not store plaintext passwords, does not issue official identity, does not replace CIE, SPID, EUDI Wallet, passport, codice fiscale or eIDAS qualified trust services, and does not create legal certification.";

const CANONICAL_BOOTSTRAP_MODE = "BOOTSTRAP_CANONICAL";
const CANONICAL_BOOTSTRAP_SECRET_HEADER =
  "x-hbce-ipr-bootstrap-secret";
const DEFAULT_CANONICAL_HUMAN_IPR = "IPR-3";
const DEFAULT_CANONICAL_BOOTSTRAP_ENTITY = "Manuel Coletta";
const DEFAULT_CANONICAL_BOOTSTRAP_CERTIFICATE_KIND =
  "CERTIFICATE_09_OPERATIONAL";

function readBootstrapEnv(name: string): string {
  const value = process.env[name];

  return typeof value === "string" ? value.trim() : "";
}

function isCanonicalBootstrapEnabled(): boolean {
  return (
    readBootstrapEnv("HBCE_IPR_CANONICAL_BOOTSTRAP_ENABLED").toLowerCase() ===
    "true"
  );
}

function bootstrapSecretsEqual(
  suppliedSecret: string,
  expectedSecret: string
): boolean {
  const suppliedHash = createHash("sha256")
    .update(suppliedSecret, "utf8")
    .digest();

  const expectedHash = createHash("sha256")
    .update(expectedSecret, "utf8")
    .digest();

  return timingSafeEqual(suppliedHash, expectedHash);
}

function nowIso(): string {
  return new Date().toISOString();
}

function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readJson(req: NextRequest): Promise<JsonRecord> {
  try {
    const value = await req.json();

    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function firstString(
  value: unknown,
  paths: string[][],
  fallback = ""
): string {
  for (const path of paths) {
    let current: unknown = value;

    for (const key of path) {
      if (!isRecord(current)) {
        current = undefined;
        break;
      }

      current = current[key];
    }

    if (typeof current === "string" && current.trim()) {
      return current.trim();
    }
  }

  return fallback;
}

function firstBoolean(
  value: unknown,
  paths: string[][],
  fallback = false
): boolean {
  for (const path of paths) {
    let current: unknown = value;

    for (const key of path) {
      if (!isRecord(current)) {
        current = undefined;
        break;
      }

      current = current[key];
    }

    if (typeof current === "boolean") {
      return current;
    }
  }

  return fallback;
}

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);
  }

  if (typeof value === "string" && value.trim()) {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return [];
}

function normalizeMode(value: unknown): IprLoginMode {
  const candidate =
    typeof value === "string" ? value.trim().toUpperCase() : "";

  return candidate === "SET_PASSWORD" ? "SET_PASSWORD" : "LOGIN";
}

function sha256(input: string): string {
  return `sha256:${createHash("sha256").update(input).digest("hex")}`;
}

function buildUserAgentHash(req: NextRequest): string | null {
  const userAgent = req.headers.get("user-agent");

  if (!userAgent) {
    return null;
  }

  return sha256(userAgent);
}

function buildIpAddressHash(req: NextRequest): string | null {
  const forwardedFor =
    req.headers.get("x-forwarded-for") ||
    req.headers.get("x-real-ip") ||
    "";

  const firstIp = forwardedFor
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)[0];

  if (!firstIp) {
    return null;
  }

  return sha256(firstIp);
}

function getRequestOrigin(req: NextRequest): string {
  const origin = req.headers.get("origin");

  if (origin) {
    return origin;
  }

  return req.nextUrl.origin;
}

function buildBoundary() {
  return {
    routeBoundary: ROUTE_BOUNDARY,
    authBoundary: IPR_AUTH_BOUNDARY,
    passwordBoundary: IPR_AUTH_PASSWORD_BOUNDARY,
    sessionBoundary: IPR_AUTH_SESSION_BOUNDARY,
    authDatabaseRequirement: IPR_AUTH_DATABASE_REQUIREMENT,
    accountStoreBoundary: IPR_ACCOUNT_STORE_BOUNDARY,
    accountProfileBoundary: IPR_ACCOUNT_PROFILE_BOUNDARY,
    accountDatabaseRequirement: IPR_ACCOUNT_DATABASE_REQUIREMENT,
    legalCertification: false
  };
}

function buildErrorResponse(
  status: number,
  reason: string,
  detail: string,
  extra: JsonRecord = {}
) {
  return NextResponse.json(
    {
      ok: false,
      authenticated: false,
      reason,
      detail,
      ...extra,
      stores: {
        auth: describeDefaultIprAuthStore(),
        account: describeDefaultIprAccountStore()
      },
      boundary: buildBoundary(),
      legalCertification: false
    },
    { status }
  );
}

function normalizePolicyResult(value: unknown) {
  const record = isRecord(value) ? value : {};

  const ok = firstBoolean(
    record,
    [["ok"], ["valid"], ["isValid"], ["passed"]],
    false
  );

  const violations = Array.isArray(record.violations)
    ? record.violations
    : Array.isArray(record.errors)
      ? record.errors
      : Array.isArray(record.reasons)
        ? record.reasons
        : [];

  return {
    ok,
    violations
  };
}

function hashPasswordLocally(password: string) {
  const passwordSalt = randomBytes(24).toString("hex");
  const passwordHash = scryptSync(
    password,
    passwordSalt,
    PASSWORD_KEY_LENGTH
  ).toString("hex");

  return {
    passwordAlgorithm: PASSWORD_ALGORITHM,
    passwordHash,
    passwordSalt,
    passwordKeyLength: PASSWORD_KEY_LENGTH
  };
}

function verifyPasswordLocally(
  password: string,
  credential: {
    passwordAlgorithm: string;
    passwordHash: string;
    passwordSalt: string;
    passwordKeyLength: number;
  }
): boolean {
  if (credential.passwordAlgorithm !== PASSWORD_ALGORITHM) {
    return false;
  }

  if (!credential.passwordHash || !credential.passwordSalt) {
    return false;
  }

  const keyLength =
    Number.isFinite(credential.passwordKeyLength) &&
    credential.passwordKeyLength > 0
      ? credential.passwordKeyLength
      : PASSWORD_KEY_LENGTH;

  const expected = Buffer.from(credential.passwordHash, "hex");
  const actual = scryptSync(
    password,
    credential.passwordSalt,
    keyLength
  );

  if (expected.length !== actual.length) {
    return false;
  }

  return timingSafeEqual(expected, actual);
}

function createRawSessionToken(): string {
  return `IPRSESS_${randomBytes(32).toString("hex").toUpperCase()}`;
}

function createSessionTokenPayload() {
  const expiresAt = addSeconds(
    new Date(),
    DEFAULT_SESSION_TTL_SECONDS
  ).toISOString();

  return {
    token: createRawSessionToken(),
    expiresAt,
    maxAgeSeconds: DEFAULT_SESSION_TTL_SECONDS,
    legalCertification: false
  };
}

function setSessionCookie(
  response: NextResponse,
  rawSessionToken: string
): void {
  response.cookies.set(IPR_AUTH_COOKIE_NAME, rawSessionToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: DEFAULT_SESSION_TTL_SECONDS
  });
}

function evaluateMinimalIprHandoff(
  handoff: unknown,
  expectedHumanIpr: string
): MinimalIprHandoffEvaluation {
  if (!isRecord(handoff)) {
    return {
      ok: false,
      reason: "IPR_HANDOFF_MISSING",
      detail:
        "SET_PASSWORD requires a valid HBCE IPR handoff from the onboarding flow."
    };
  }

  const expected = normalizeHumanIpr(expectedHumanIpr);

  const humanIpr = normalizeHumanIpr(
    firstString(
      handoff,
      [
        ["subject", "ipr"],
        ["subjectIpr"],
        ["humanIpr"],
        ["human_ipr"],
        ["ipr"]
      ],
      ""
    )
  );

  if (!humanIpr || humanIpr !== expected) {
    return {
      ok: false,
      reason: "IPR_HANDOFF_SUBJECT_MISMATCH",
      detail:
        "The IPR handoff subject does not match the requested Human IPR."
    };
  }

  const certificateId = firstString(
    handoff,
    [
      ["certificate", "certificate_id"],
      ["certificate", "certificateId"],
      ["certificateId"],
      ["certificate_id"]
    ],
    ""
  );

  if (!certificateId) {
    return {
      ok: false,
      reason: "IPR_HANDOFF_CERTIFICATE_MISSING",
      detail: "The IPR handoff does not contain a certificate ID."
    };
  }

  const certificateStatus = firstString(
    handoff,
    [
      ["certificate", "certificate_status"],
      ["certificate", "certificateStatus"],
      ["certificateStatus"],
      ["certificate_status"]
    ],
    "UNKNOWN"
  ).toUpperCase();

  if (certificateStatus !== "ACTIVE") {
    return {
      ok: false,
      reason: "IPR_HANDOFF_CERTIFICATE_NOT_ACTIVE",
      detail: "The IPR handoff certificate is not ACTIVE."
    };
  }

  const accessScope = firstString(
    handoff,
    [["access", "scope"], ["accessScope"], ["scope"]],
    ""
  );

  const certificateScope = stringArray(
    isRecord(handoff.certificate)
      ? handoff.certificate.certificate_scope ??
          handoff.certificate.certificateScope
      : undefined
  );

  const hasJokerScope =
    accessScope === DEFAULT_ACCESS_SCOPE ||
    certificateScope.includes(DEFAULT_ACCESS_SCOPE);

  if (!hasJokerScope) {
    return {
      ok: false,
      reason: "IPR_HANDOFF_SCOPE_MISSING",
      detail: "The IPR handoff does not grant JOKER_C2_ACCESS scope."
    };
  }

  const accessDecision = firstString(
    handoff,
    [["access", "decision"], ["accessDecision"], ["decision"]],
    "AUTHENTICATION_REQUIRED"
  ).toUpperCase();

  if (accessDecision !== "ACCESS_GRANTED") {
    return {
      ok: false,
      reason: "IPR_HANDOFF_ACCESS_DENIED",
      detail: "The IPR handoff does not grant access."
    };
  }

  const identityBinding = firstString(
    handoff,
    [
      ["access", "identity_binding"],
      ["access", "identityBinding"],
      ["identityBinding"],
      ["identity_binding"]
    ],
    "NO_AUTHENTICATED_IPR_SESSION"
  ).toUpperCase();

  if (identityBinding !== "IPR_VERIFIED_BIOLOGICAL_SUBJECT") {
    return {
      ok: false,
      reason: "IPR_HANDOFF_IDENTITY_BINDING_INVALID",
      detail:
        "The IPR handoff does not bind a verified biological subject."
    };
  }

  const entity = firstString(
    handoff,
    [["subject", "entity"], ["entity"], ["name"]],
    "HBCE IPR Subject"
  );

  const certificateKind = firstString(
    handoff,
    [
      ["certificate", "certificate_kind"],
      ["certificate", "certificateKind"],
      ["certificateKind"],
      ["certificate_kind"]
    ],
    "CERTIFICATE_09_OPERATIONAL"
  );

  const cardSerial = firstString(
    handoff,
    [
      ["certificate", "card_serial"],
      ["certificate", "cardSerial"],
      ["cardSerial"],
      ["card_serial"]
    ],
    ""
  );

  const certificateHash = firstString(
    handoff,
    [
      ["certificate", "certificate_hash"],
      ["certificate", "certificateHash"],
      ["certificateHash"],
      ["certificate_hash"]
    ],
    ""
  );

  const matrixState = firstString(
    handoff,
    [["matrix", "state"], ["matrixState"], ["matrix"]],
    "MATRIX_LIMITED"
  ).toUpperCase();

  const semanticMemoryScope = firstString(
    handoff,
    [
      ["memory", "semantic_memory_scope"],
      ["memory", "semanticMemoryScope"],
      ["semanticMemoryScope"],
      ["semantic_memory_scope"]
    ],
    "RUNTIME_ONLY"
  ).toUpperCase();

  const handoffHash =
    firstString(handoff, [["handoff_hash"], ["handoffHash"], ["hash"]], "") ||
    sha256(JSON.stringify(handoff));

  const source = firstString(handoff, [["source"]], "HBCE_IPR_HANDOFF");

  return {
    ok: true,
    reason: "IPR_HANDOFF_VALID",
    humanIpr,
    entity,
    certificateId,
    certificateKind,
    certificateStatus,
    certificateScope,
    cardSerial: cardSerial || null,
    certificateHash: certificateHash || null,
    accessDecision,
    accessScope,
    identityBinding,
    matrixState:
      matrixState === "MATRIX_ACTIVE" ? "MATRIX_ACTIVE" : "MATRIX_LIMITED",
    semanticMemoryScope:
      semanticMemoryScope === "IPR_BOUND" ? "IPR_BOUND" : "RUNTIME_ONLY",
    handoffHash,
    source
  };
}

function hasCompleteJokerAuthority(profile: {
  tenantId: string | null;
  workspaceId: string | null;
  certificateStatus: string;
  certificateScope: string[];
  accessDecision: string;
  accessScope: string;
  identityBinding: string;
  matrixState: string;
  semanticMemoryScope: string;
}): boolean {
  const tenantId =
    typeof profile.tenantId === "string"
      ? profile.tenantId.trim()
      : "";

  const workspaceId =
    typeof profile.workspaceId === "string"
      ? profile.workspaceId.trim()
      : "";

  return (
    Boolean(tenantId) &&
    Boolean(workspaceId) &&
    profile.certificateStatus === "ACTIVE" &&
    profile.accessDecision === "ACCESS_GRANTED" &&
    profile.accessScope === "JOKER_C2_ACCESS" &&
    profile.identityBinding === "IPR_VERIFIED_BIOLOGICAL_SUBJECT" &&
    profile.matrixState === "MATRIX_ACTIVE" &&
    profile.semanticMemoryScope === "IPR_BOUND" &&
    profile.certificateScope.includes("JOKER_C2_ACCESS")
  );
}


async function createAuthenticatedSession(input: {
  req: NextRequest;
  humanIpr: string;
  runtimeIpr: string;
  deviceLabel: string;
  sessionPayload: JsonRecord;
}) {
  const authStore = getDefaultIprAuthStore();
  const sessionTokenPayload = createSessionTokenPayload();

  const storedSession = await authStore.createSessionAsync({
    token: sessionTokenPayload.token,
    humanIpr: input.humanIpr,
    runtimeIpr: input.runtimeIpr,
    expiresAt: sessionTokenPayload.expiresAt,
    deviceLabel: input.deviceLabel,
    userAgentHash: buildUserAgentHash(input.req),
    ipAddressHash: buildIpAddressHash(input.req),
    sessionPayload: input.sessionPayload
  });

  return {
    rawSessionToken: sessionTokenPayload.token,
    sessionTokenPayload,
    storedSession
  };
}

async function handleCanonicalBootstrap(
  req: NextRequest,
  body: JsonRecord,
  humanIpr: string,
  password: string
) {
  if (!isCanonicalBootstrapEnabled()) {
    return buildErrorResponse(
      403,
      "IPR_CANONICAL_BOOTSTRAP_DISABLED",
      "Canonical Human IPR bootstrap is disabled."
    );
  }

  const expectedSecret = readBootstrapEnv(
    "HBCE_IPR_CANONICAL_BOOTSTRAP_SECRET"
  );

  if (!expectedSecret) {
    return buildErrorResponse(
      503,
      "IPR_CANONICAL_BOOTSTRAP_NOT_CONFIGURED",
      "Canonical Human IPR bootstrap secret is not configured."
    );
  }

  const suppliedSecret =
    req.headers.get(CANONICAL_BOOTSTRAP_SECRET_HEADER)?.trim() || "";

  if (
    !suppliedSecret ||
    !bootstrapSecretsEqual(suppliedSecret, expectedSecret)
  ) {
    return buildErrorResponse(
      403,
      "IPR_CANONICAL_BOOTSTRAP_SECRET_INVALID",
      "Canonical Human IPR bootstrap authorization failed."
    );
  }

  const canonicalHumanIpr = normalizeHumanIpr(
    readBootstrapEnv("HBCE_RUNTIME_CANONICAL_HUMAN_SUBJECT_IPR") ||
      DEFAULT_CANONICAL_HUMAN_IPR
  );

  if (canonicalHumanIpr !== DEFAULT_CANONICAL_HUMAN_IPR) {
    return buildErrorResponse(
      503,
      "IPR_CANONICAL_BOOTSTRAP_AUTHORITY_MISCONFIGURED",
      "Canonical runtime Human IPR must resolve to IPR-3."
    );
  }

  if (humanIpr !== canonicalHumanIpr) {
    return buildErrorResponse(
      403,
      "IPR_CANONICAL_BOOTSTRAP_SUBJECT_MISMATCH",
      "Canonical bootstrap is restricted to the configured Human authority IPR."
    );
  }

  const certificateId = readBootstrapEnv(
    "HBCE_IPR_CANONICAL_BOOTSTRAP_CERTIFICATE_ID"
  );

  if (!certificateId) {
    return buildErrorResponse(
      503,
      "IPR_CANONICAL_BOOTSTRAP_CERTIFICATE_NOT_CONFIGURED",
      "Canonical bootstrap requires an explicit server-side operational certificate ID."
    );
  }

  const passwordPolicy = normalizePolicyResult(
    evaluateIprPasswordPolicy(password)
  );

  if (!passwordPolicy.ok) {
    return buildErrorResponse(
      400,
      "IPR_PASSWORD_POLICY_FAILED",
      "The supplied password does not satisfy the HBCE IPR password policy.",
      {
        passwordPolicy
      }
    );
  }

  const authStore = getDefaultIprAuthStore();
  const accountStore = getDefaultIprAccountStore();

  const existingCredential =
    await authStore.getCredentialAsync(humanIpr);

  if (existingCredential) {
    return buildErrorResponse(
      409,
      "IPR_CANONICAL_BOOTSTRAP_ALREADY_COMPLETED",
      "A persistent credential already exists for the canonical Human IPR. Bootstrap will not overwrite it."
    );
  }

  const existingProfile =
    await accountStore.getProfileAsync(humanIpr);

  if (existingProfile) {
    return buildErrorResponse(
      409,
      "IPR_CANONICAL_BOOTSTRAP_PROFILE_ALREADY_EXISTS",
      "A persistent canonical Human IPR profile already exists without a bootstrap credential. Manual reconciliation is required."
    );
  }

  const passwordHash = hashPasswordLocally(password);
  const timestamp = nowIso();

  const certificateKind =
    readBootstrapEnv(
      "HBCE_IPR_CANONICAL_BOOTSTRAP_CERTIFICATE_KIND"
    ) || DEFAULT_CANONICAL_BOOTSTRAP_CERTIFICATE_KIND;

  const certificateHash =
    readBootstrapEnv(
      "HBCE_IPR_CANONICAL_BOOTSTRAP_CERTIFICATE_HASH"
    ) || null;

  const cardSerial =
    readBootstrapEnv(
      "HBCE_IPR_CANONICAL_BOOTSTRAP_CARD_SERIAL"
    ) || null;

  const entity =
    readBootstrapEnv("HBCE_IPR_CANONICAL_BOOTSTRAP_ENTITY") ||
    DEFAULT_CANONICAL_BOOTSTRAP_ENTITY;

  const tenantId =
    readBootstrapEnv("HBCE_IPR_CANONICAL_BOOTSTRAP_TENANT_ID") ||
    null;

  const workspaceId =
    readBootstrapEnv("HBCE_IPR_CANONICAL_BOOTSTRAP_WORKSPACE_ID") ||
    null;

  if (!tenantId || !workspaceId) {
    return buildErrorResponse(
      503,
      "IPR_CANONICAL_BOOTSTRAP_SCOPE_NOT_CONFIGURED",
      "Canonical bootstrap requires explicit server-side tenant and workspace identifiers."
    );
  }

  const accountId =
    readBootstrapEnv("HBCE_IPR_CANONICAL_BOOTSTRAP_ACCOUNT_ID") ||
    `IPR-ACCOUNT-${createHash("sha256")
      .update(humanIpr, "utf8")
      .digest("hex")
      .slice(0, 24)
      .toUpperCase()}`;

  const credentialPayload = {
    source: "HBCE_CANONICAL_IPR_BOOTSTRAP",
    origin: getRequestOrigin(req),
    createdAt: timestamp,
    algorithm: PASSWORD_ALGORITHM,
    bootstrapMode: CANONICAL_BOOTSTRAP_MODE,
    canonicalHumanAuthority: true,
    oneTimeBootstrap: true,
    legalCertification: false
  };

  const profilePayload = {
    source: "HBCE_CANONICAL_IPR_BOOTSTRAP",
    origin: getRequestOrigin(req),
    bootstrap: {
      mode: CANONICAL_BOOTSTRAP_MODE,
      canonicalHumanAuthority: true,
      serverAuthorized: true,
      oneTimeBootstrap: true,
      createdAt: timestamp
    },
    legalCertification: false
  };

  const transaction = await withHbceDatabaseTransaction(
    async ({ query }) => {
      await query(
        `
INSERT INTO ipr_subjects (
  human_ipr,
  entity,
  subject_kind,
  status,
  created_at,
  updated_at,
  last_seen_at,
  metadata,
  legal_certification
)
VALUES (
  $1,
  $2,
  'BIOLOGICAL_SUBJECT',
  'ACTIVE',
  now(),
  now(),
  now(),
  $3::jsonb,
  false
)
ON CONFLICT (human_ipr) DO UPDATE SET
  entity = EXCLUDED.entity,
  subject_kind = 'BIOLOGICAL_SUBJECT',
  status = 'ACTIVE',
  updated_at = now(),
  last_seen_at = now(),
  metadata = ipr_subjects.metadata || EXCLUDED.metadata,
  legal_certification = false
        `.trim(),
        [
          humanIpr,
          entity,
          JSON.stringify({
            source: "HBCE_CANONICAL_IPR_BOOTSTRAP",
            persistenceMode: "DATABASE_PERSISTENT",
            canonicalHumanAuthority: true,
            legalCertification: false
          })
        ]
      );

      const credentialInsert = await query(
        `
INSERT INTO ipr_auth_credentials (
  human_ipr,
  password_algorithm,
  password_hash,
  password_salt,
  password_key_length,
  password_created_at,
  password_updated_at,
  password_last_verified_at,
  failed_attempts,
  locked_until,
  credential_payload,
  legal_certification
)
VALUES (
  $1,
  $2,
  $3,
  $4,
  $5,
  now(),
  now(),
  NULL,
  0,
  NULL,
  $6::jsonb,
  false
)
ON CONFLICT (human_ipr) DO NOTHING
RETURNING human_ipr
        `.trim(),
        [
          humanIpr,
          passwordHash.passwordAlgorithm,
          passwordHash.passwordHash,
          passwordHash.passwordSalt,
          passwordHash.passwordKeyLength,
          JSON.stringify(credentialPayload)
        ]
      );

      if (credentialInsert.rows.length !== 1) {
        throw new Error(
          "IPR_CANONICAL_BOOTSTRAP_ALREADY_COMPLETED"
        );
      }

      const profileInsert = await query(
        `
INSERT INTO ipr_account_profiles (
  human_ipr,
  tenant_id,
  workspace_id,
  account_id,
  entity,
  subject_kind,
  certificate_id,
  certificate_kind,
  certificate_status,
  certificate_scope,
  card_serial,
  certificate_hash,
  access_decision,
  access_scope,
  identity_binding,
  matrix_state,
  semantic_memory_scope,
  source,
  handoff_hash,
  profile_hash,
  created_at,
  updated_at,
  last_login_at,
  profile_payload,
  legal_certification
)
VALUES (
  $1,
  $2,
  $3,
  $4,
  $5,
  'BIOLOGICAL_SUBJECT',
  $6,
  $7,
  'ACTIVE',
  $8::jsonb,
  $9,
  $10,
  'ACCESS_GRANTED',
  $11,
  'IPR_VERIFIED_BIOLOGICAL_SUBJECT',
  'MATRIX_ACTIVE',
  'IPR_BOUND',
  'HBCE_CANONICAL_IPR_BOOTSTRAP',
  NULL,
  NULL,
  now(),
  now(),
  NULL,
  $12::jsonb,
  false
)
ON CONFLICT (human_ipr) DO NOTHING
RETURNING human_ipr
        `.trim(),
        [
          humanIpr,
          tenantId,
          workspaceId,
          accountId,
          entity,
          certificateId,
          certificateKind,
          JSON.stringify([DEFAULT_ACCESS_SCOPE]),
          cardSerial,
          certificateHash,
          DEFAULT_ACCESS_SCOPE,
          JSON.stringify(profilePayload)
        ]
      );

      if (profileInsert.rows.length !== 1) {
        throw new Error(
          "IPR_CANONICAL_BOOTSTRAP_PROFILE_ALREADY_EXISTS"
        );
      }

      return {
        humanIpr,
        accountId,
        certificateId
      };
    },
    {
      isolationLevel: "SERIALIZABLE",
      readOnly: false,
      statementTimeoutMs: 30000,
      lockTimeoutMs: 10000,
      idleInTransactionSessionTimeoutMs: 30000
    }
  );

  if (!transaction.ok) {
    if (
      transaction.error ===
      "IPR_CANONICAL_BOOTSTRAP_ALREADY_COMPLETED"
    ) {
      return buildErrorResponse(
        409,
        "IPR_CANONICAL_BOOTSTRAP_ALREADY_COMPLETED",
        "A persistent credential already exists for the canonical Human IPR. Bootstrap did not modify it."
      );
    }

    if (
      transaction.error ===
      "IPR_CANONICAL_BOOTSTRAP_PROFILE_ALREADY_EXISTS"
    ) {
      return buildErrorResponse(
        409,
        "IPR_CANONICAL_BOOTSTRAP_PROFILE_ALREADY_EXISTS",
        "A persistent canonical Human IPR profile already exists. The bootstrap transaction was rolled back."
      );
    }

    return buildErrorResponse(
      500,
      "IPR_CANONICAL_BOOTSTRAP_TRANSACTION_FAILED",
      "Canonical Human IPR bootstrap persistence failed and was not committed.",
      {
        transactionState: transaction.state,
        rollbackErrorPresent: Boolean(transaction.rollbackError)
      }
    );
  }

  const accountProfile =
    await accountStore.getProfileAsync(humanIpr);

  if (!accountProfile) {
    return buildErrorResponse(
      500,
      "IPR_CANONICAL_BOOTSTRAP_PROFILE_READBACK_FAILED",
      "Canonical bootstrap committed, but the persistent account profile could not be read back."
    );
  }

  const touchedProfile =
    (await accountStore.touchLoginAsync(humanIpr)) || accountProfile;

  const authorized =
    hasCompleteJokerAuthority(touchedProfile) &&
    (
      process.env.HBCE_IOSPACE_PREVIEW !== "1" ||
      await verifyPersistentIospaceAuthority(
        touchedProfile.humanIpr
      )
    );

  const session = await createAuthenticatedSession({
    req,
    humanIpr,
    runtimeIpr: DEFAULT_RUNTIME_IPR,
    deviceLabel: firstString(
      body,
      [["deviceLabel"], ["device_label"]],
      "HBCE canonical IPR bootstrap device"
    ),
    sessionPayload: {
      mode: CANONICAL_BOOTSTRAP_MODE,
      accountId: touchedProfile.accountId,
      profileHash: touchedProfile.profileHash,
      semanticMemoryScope: authorized
        ? touchedProfile.semanticMemoryScope
        : "RUNTIME_ONLY",
      matrixState: authorized
        ? touchedProfile.matrixState
        : "MATRIX_LIMITED",
      authorized,
      canonicalHumanAuthority: true,
      legalCertification: false
    }
  });

  const response = NextResponse.json(
    {
      ok: true,
      authenticated: true,
      authorized,
      mode: CANONICAL_BOOTSTRAP_MODE,
      bootstrapStatus: "CANONICAL_HUMAN_IPR_BOOTSTRAP_COMPLETED",
      humanIpr,
      runtimeIpr: DEFAULT_RUNTIME_IPR,
      session: getPublicSessionFromStoredSession(session.storedSession),
      accountProfile: toPublicIprAccountProfile(touchedProfile),
      access: {
        decision: authorized
          ? "ACCESS_GRANTED"
          : "AUTHENTICATION_REQUIRED",
        scope: authorized
          ? touchedProfile.accessScope
          : "NO_ACCESS_SCOPE",
        identityBinding: touchedProfile.identityBinding,
        source: "HBCE_CANONICAL_IPR_BOOTSTRAP"
      },
      memory: {
        expectedScope: authorized
          ? touchedProfile.semanticMemoryScope
          : "RUNTIME_ONLY",
        expectedAuthority: authorized
          ? "SERVER_RUNTIME_VALIDATED"
          : "SESSION_RUNTIME_ONLY",
        persistenceMode: "DATABASE_PERSISTENT"
      },
      matrix: {
        expectedState: authorized
          ? touchedProfile.matrixState
          : "MATRIX_LIMITED",
        active: authorized
      },
      bootstrap: {
        oneTime: true,
        canonicalHumanAuthority: true,
        disableAfterCompletion: true
      },
      boundary: buildBoundary(),
      legalCertification: false
    },
    { status: 200 }
  );

  setSessionCookie(response, session.rawSessionToken);

  return response;
}

async function handleSetPassword(
  req: NextRequest,
  body: JsonRecord,
  humanIpr: string,
  password: string
) {
  if (
    process.env.HBCE_IOSPACE_PREVIEW !== "1" ||
    process.env.VERCEL_ENV !== "preview" ||
    process.env.HBCE_IOSPACE_PERSONAL_PILOT !== "1"
  ) {
    return buildErrorResponse(
      503,
      "IPR_PASSWORD_ROTATION_DISABLED",
      "IOSPACE account provisioning is not enabled."
    );
  }

  if (
    !/^IPR-[A-Z0-9]{12,80}$/.test(humanIpr) ||
    !isRecord(body.iprHandoff) ||
    !isRecord(body.iprHandoff.payload) ||
    body.iprHandoff.payload.humanIpr !== humanIpr ||
    body.iprHandoff.payload.protocol !==
      "HBCE-IPR-IOSPACE-v1"
  ) {
    return buildErrorResponse(
      403,
      "IOSPACE_HANDOFF_REQUIRED",
      "A matching IOSPACE handoff is required."
    );
  }

  const clientIp =
    resolveIprAuthRateLimitClientIp(req.headers);

  if (!clientIp) {
    return buildErrorResponse(
      503,
      "IPR_AUTH_RATE_LIMIT_UNAVAILABLE",
      "Rate-limit context required."
    );
  }

  const rateLimitStore =
    getDefaultIprAuthRateLimitStore();

  const rateLimit =
    await rateLimitStore.inspectAsync({
      humanIpr,
      clientIp
    });

  if (rateLimit.blocked) {
    return buildErrorResponse(
      429,
      "IPR_AUTHENTICATION_THROTTLED",
      "Account provisioning temporarily unavailable."
    );
  }

  if (
    password.length > 256 ||
    !evaluateIprPasswordPolicy(password).valid
  ) {
    return buildErrorResponse(
      400,
      "IPR_PASSWORD_POLICY_FAILED",
      "Password policy requirements not satisfied."
    );
  }

  const authStore = getDefaultIprAuthStore();
  const accountStore = getDefaultIprAccountStore();

  if (
    await authStore.getCredentialAsync(humanIpr) ||
    await accountStore.getProfileAsync(humanIpr)
  ) {
    return buildErrorResponse(
      409,
      "IPR_ACCOUNT_ALREADY_EXISTS",
      "Existing accounts cannot be overwritten."
    );
  }

  let authority;

  try {
    authority = await consumeIospaceHandoff(
      body.iprHandoff
    );
  } catch {
    await rateLimitStore.recordFailureAsync({
      humanIpr,
      clientIp
    });

    return buildErrorResponse(
      403,
      "IOSPACE_AUTHORITY_DENIED",
      "A valid, unused IOSPACE handoff is required."
    );
  }

  if (authority.human_ipr !== humanIpr) {
    return buildErrorResponse(
      403,
      "IOSPACE_SUBJECT_MISMATCH",
      "Subject binding failed."
    );
  }

  const certificate05Sha256 =
    body.iprHandoff.payload.certificate05Sha256;

  if (
    typeof certificate05Sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(certificate05Sha256) ||
    !await verifyIospaceAuthority({
      humanIpr,
      handoffId: authority.handoff_id,
      consumptionId: authority.consumption_id,
      certificate05Id: authority.certificate05_id,
      certificate06Id: authority.certificate06_id,
      handoffSha256: authority.payload_sha256
    }, certificate05Sha256)
  ) {
    return buildErrorResponse(
      403,
      "IOSPACE_LIVE_AUTHORITY_DENIED",
      "Persistent authority verification failed."
    );
  }

  const hashed = hashPasswordLocally(password);

  const accountId =
    "IPR-ACCOUNT-" +
    createHash("sha256")
      .update(humanIpr)
      .digest("hex")
      .slice(0, 24)
      .toUpperCase();

  const scopeDigest = createHash("sha256")
    .update("HBCE-IOSPACE-PERSONAL-v1:" + humanIpr)
    .digest("hex")
    .slice(0, 32);

  const tenantId =
    "HBCE-PERSONAL-" + scopeDigest.toUpperCase();

  const workspaceId =
    "HBCE-WORKSPACE-" + scopeDigest.toUpperCase();

  const membershipId =
    "HBCE-MEMBER-" + scopeDigest.toUpperCase();

  const tenantSlug =
    "ipr-" + scopeDigest;

  const subscriptionId =
    "HBCE-SUBSCRIPTION-" +
    scopeDigest.toUpperCase();

  const evidence = JSON.stringify({
    source: "HBCE_IOSPACE_V1",
    consumptionId: authority.consumption_id,
    handoffId: authority.handoff_id,
    certificate05Id: authority.certificate05_id,
    certificate06Id: authority.certificate06_id,
    handoffSha256: authority.payload_sha256,
    tenantId,
    workspaceId,
    membershipId,
    subscriptionId,
    scopeType: "PERSONAL_R_AND_D",
    runtimeActivation: false,
    legalCertification: false
  });

  const transaction =
    await withHbceDatabaseTransaction(
      async ({ query }) => {

        const subject = await query(`
          INSERT INTO ipr_subjects (
            human_ipr,
            entity,
            subject_kind,
            status,
            created_at,
            updated_at,
            last_seen_at,
            metadata,
            legal_certification
          )
          VALUES (
            $1,$2,'BIOLOGICAL_SUBJECT','ACTIVE',
            now(),now(),now(),$3::jsonb,false
          )
          ON CONFLICT (human_ipr) DO NOTHING
          RETURNING human_ipr
        `, [
          humanIpr,
          "HBCE IPR Subject " + humanIpr,
          evidence
        ]);

        if (subject.rows.length !== 1) {
          throw new Error("IPR_SUBJECT_CONFLICT");
        }

        const credential = await query(`
          INSERT INTO ipr_auth_credentials (
            human_ipr,
            password_algorithm,
            password_hash,
            password_salt,
            password_key_length,
            password_created_at,
            password_updated_at,
            failed_attempts,
            credential_payload,
            legal_certification
          )
          VALUES (
            $1,$2,$3,$4,$5,
            now(),now(),0,$6::jsonb,false
          )
          ON CONFLICT (human_ipr) DO NOTHING
          RETURNING human_ipr
        `, [
          humanIpr,
          hashed.passwordAlgorithm,
          hashed.passwordHash,
          hashed.passwordSalt,
          hashed.passwordKeyLength,
          evidence
        ]);

        if (credential.rows.length !== 1) {
          throw new Error("IPR_CREDENTIAL_CONFLICT");
        }

        const tenant = await query(`
          INSERT INTO saas_tenants (
            tenant_id,
            tenant_slug,
            name,
            status,
            plan,
            metadata,
            legal_certification
          )
          VALUES (
            $1,$2,$3,'ACTIVE',
            'INTERNAL_R_AND_D',
            $4::jsonb,false
          )
          ON CONFLICT DO NOTHING
          RETURNING tenant_id
        `, [
          tenantId,
          tenantSlug,
          "HBCE Personal " + humanIpr,
          evidence
        ]);

        if (tenant.rows.length !== 1) {
          throw new Error("IOSPACE_TENANT_CONFLICT");
        }

        const workspace = await query(`
          INSERT INTO saas_workspaces (
            workspace_id,
            tenant_id,
            workspace_slug,
            name,
            status,
            metadata,
            legal_certification
          )
          VALUES (
            $1,$2,'personal',
            'JOKER-C2 Personal',
            'ACTIVE',$3::jsonb,false
          )
          ON CONFLICT DO NOTHING
          RETURNING workspace_id
        `, [
          workspaceId,
          tenantId,
          evidence
        ]);

        if (workspace.rows.length !== 1) {
          throw new Error("IOSPACE_WORKSPACE_CONFLICT");
        }

        const membership = await query(`
          INSERT INTO saas_workspace_memberships (
            membership_id,
            tenant_id,
            workspace_id,
            human_ipr,
            role,
            status,
            metadata,
            legal_certification
          )
          VALUES (
            $1,$2,$3,$4,
            'OPERATOR','ACTIVE',
            $5::jsonb,false
          )
          ON CONFLICT DO NOTHING
          RETURNING membership_id
        `, [
          membershipId,
          tenantId,
          workspaceId,
          humanIpr,
          evidence
        ]);

        if (membership.rows.length !== 1) {
          throw new Error("IOSPACE_MEMBERSHIP_CONFLICT");
        }

        const subscription = await query(`
          INSERT INTO subscriptions (
            subscription_id,
            tenant_id,
            workspace_id,
            tier,
            status,
            billing_mode,
            evt_required,
            opc_required,
            audit_required,
            model_usage_logging_required,
            metadata,
            legal_certification
          )
          VALUES (
            $1,$2,$3,
            'IPR','ACTIVE',
            'INTERNAL_R_AND_D',
            true,true,true,true,
            $4::jsonb,false
          )
          ON CONFLICT DO NOTHING
          RETURNING subscription_id
        `, [
          subscriptionId,
          tenantId,
          workspaceId,
          evidence
        ]);

        if (subscription.rows.length !== 1) {
          throw new Error(
            "IOSPACE_SUBSCRIPTION_CONFLICT"
          );
        }


        const profile = await query(`
          INSERT INTO ipr_account_profiles (
            human_ipr,
            tenant_id,
            workspace_id,
            account_id,
            entity,
            subject_kind,
            certificate_id,
            certificate_kind,
            certificate_status,
            certificate_scope,
            certificate_hash,
            access_decision,
            access_scope,
            identity_binding,
            matrix_state,
            semantic_memory_scope,
            source,
            handoff_hash,
            created_at,
            updated_at,
            profile_payload,
            legal_certification
          )
          VALUES (
            $1,$8,$9,$2,$3,
            'BIOLOGICAL_SUBJECT',
            $4,'CERTIFICATE_05_OPERATIONAL',
            'ACTIVE','["JOKER_C2_ACCESS"]'::jsonb,$5,
            'ACCESS_GRANTED',
            'JOKER_C2_ACCESS',
            'IPR_VERIFIED_BIOLOGICAL_SUBJECT',
            'MATRIX_ACTIVE',
            'IPR_BOUND',
            'HBCE_IOSPACE_V1',
            $6,now(),now(),$7::jsonb,false
          )
          ON CONFLICT (human_ipr) DO NOTHING
          RETURNING human_ipr
        `, [
          humanIpr,
          accountId,
          "HBCE IPR Subject " + humanIpr,
          authority.certificate05_id,
          body.iprHandoff &&
            isRecord(body.iprHandoff) &&
            isRecord(body.iprHandoff.payload)
              ? body.iprHandoff.payload
                  .certificate05Sha256
              : null,
          authority.payload_sha256,
          evidence,
          tenantId,
          workspaceId
        ]);

        if (profile.rows.length !== 1) {
          throw new Error("IPR_PROFILE_CONFLICT");
        }

        return {
          humanIpr,
          accountId,
          tenantId,
          workspaceId,
          membershipId
        };
      },
      {
        isolationLevel: "SERIALIZABLE",
        readOnly: false,
        statementTimeoutMs: 30000,
        lockTimeoutMs: 10000
      }
    );

  if (!transaction.ok) {
    return buildErrorResponse(
      503,
      "IOSPACE_ACCOUNT_RECONCILIATION_REQUIRED",
      "Account transaction not confirmed."
    );
  }

  return NextResponse.json({
    ok: true,
    authenticated: false,
    authorized: false,
    accountCreated: true,
    humanIpr,
    accountId,
    tenantId,
    workspaceId,
    membershipId,
    scopeProvisioned: true,
    reason: "IOSPACE_PERSONAL_ACCOUNT_CREATED_LOGIN_REQUIRED",
    runtimeActivation: false,
    legalCertification: false
  }, {
    status: 201,
    headers: {
      "Cache-Control": "no-store"
    }
  });
}


async function handleLogin(
  req: NextRequest,
  body: JsonRecord,
  humanIpr: string,
  password: string
) {
  const clientIp =
    resolveIprAuthRateLimitClientIp(
      req.headers
    );

  if (!clientIp) {
    return buildErrorResponse(
      503,
      "IPR_AUTH_RATE_LIMIT_UNAVAILABLE",
      "Authentication rate-limit context could not be established."
    );
  }

  const rateLimitStore =
    getDefaultIprAuthRateLimitStore();

  try {
    const rateLimitState =
      await rateLimitStore.inspectAsync({
        humanIpr,
        clientIp
      });

    if (rateLimitState.blocked) {
      return buildErrorResponse(
        429,
        "IPR_AUTHENTICATION_THROTTLED",
        "Authentication is temporarily unavailable for this request context."
      );
    }
  } catch {
    return buildErrorResponse(
      503,
      "IPR_AUTH_RATE_LIMIT_UNAVAILABLE",
      "Authentication rate-limit governance is unavailable."
    );
  }

  const authStore = getDefaultIprAuthStore();
  const accountStore = getDefaultIprAccountStore();

  const credential = await authStore.getCredentialAsync(humanIpr);

  const verificationCredential = credential || {
    passwordAlgorithm: PASSWORD_ALGORITHM,
    passwordHash: DUMMY_PASSWORD_HASH,
    passwordSalt: DUMMY_PASSWORD_SALT,
    passwordKeyLength: PASSWORD_KEY_LENGTH
  };

  const verified = verifyPasswordLocally(
    password,
    verificationCredential
  );

  const lockedUntilMs =
    credential?.lockedUntil
      ? Date.parse(credential.lockedUntil)
      : Number.NaN;

  const credentialLocked =
    Number.isFinite(lockedUntilMs) &&
    lockedUntilMs > Date.now();

  if (
    credentialLocked ||
    !credential ||
    !verified
  ) {
    try {
      /*
       * C5X first:
       * network abuse evidence is persisted even
       * for unknown Human IPR values where C5W
       * intentionally updates zero credential rows.
       */
      await rateLimitStore.recordFailureAsync({
        humanIpr,
        clientIp
      });

      await authStore.recordFailedLoginAttemptAsync({
        humanIpr,
        maxFailedAttempts: MAX_FAILED_LOGIN_ATTEMPTS,
        lockDurationSeconds: LOGIN_LOCK_DURATION_SECONDS
      });
    } catch {
      return buildErrorResponse(
        503,
        "IPR_AUTH_RATE_LIMIT_UNAVAILABLE",
        "Authentication failure governance could not be completed."
      );
    }

    return buildErrorResponse(
      401,
      "IPR_AUTHENTICATION_FAILED",
      "The supplied Human IPR or password is invalid."
    );
  }

  try {
    await authStore.resetLoginAttemptsAsync(
      humanIpr
    );

    /*
     * A valid credential clears only the
     * IPR × IP pair bucket.
     *
     * The global IP bucket intentionally survives
     * so a valid credential cannot erase evidence
     * of credential spraying from that source.
     */
    await rateLimitStore.resetIprIpAfterSuccessAsync({
      humanIpr,
      clientIp
    });
  } catch {
    return buildErrorResponse(
      503,
      "IPR_AUTH_RATE_LIMIT_UNAVAILABLE",
      "Authentication success governance could not be completed."
    );
  }

  const accountProfile = await accountStore.getProfileAsync(humanIpr);

  if (!accountProfile) {
    return buildErrorResponse(
      409,
      "IPR_ACCOUNT_PROFILE_NOT_FOUND",
      "The password credential exists, but the IPR account profile was not found. Run SET_PASSWORD again with a valid HBCE IPR handoff to rebuild the account profile."
    );
  }

  const touchedProfile =
    (await accountStore.touchLoginAsync(humanIpr)) || accountProfile;

  const authorized =
    hasCompleteJokerAuthority(touchedProfile) &&
    (
      process.env.HBCE_IOSPACE_PREVIEW !== "1" ||
      await verifyPersistentIospaceAuthority(
        touchedProfile.humanIpr
      )
    );

  const session = await createAuthenticatedSession({
    req,
    humanIpr,
    runtimeIpr: DEFAULT_RUNTIME_IPR,
    deviceLabel: firstString(
      body,
      [["deviceLabel"], ["device_label"]],
      "JOKER-C2 access device"
    ),
    sessionPayload: {
      mode: "LOGIN",
      accountId: touchedProfile.accountId,
      profileHash: touchedProfile.profileHash,
      semanticMemoryScope: authorized
        ? touchedProfile.semanticMemoryScope
        : "RUNTIME_ONLY",
      matrixState: authorized
        ? touchedProfile.matrixState
        : "MATRIX_LIMITED",
      authorized,
      legalCertification: false
    }
  });

  const response = NextResponse.json(
    {
      ok: true,
      authenticated: true,
      authorized,
      mode: "LOGIN",
      humanIpr,
      runtimeIpr: DEFAULT_RUNTIME_IPR,
      session: getPublicSessionFromStoredSession(session.storedSession),
      accountProfile: toPublicIprAccountProfile(touchedProfile),
      access: {
        decision: authorized
          ? "ACCESS_GRANTED"
          : "AUTHENTICATION_REQUIRED",
        scope: authorized
          ? touchedProfile.accessScope
          : "NO_ACCESS_SCOPE",
        identityBinding: touchedProfile.identityBinding,
        source: "IPR_ACCOUNT_SESSION_CREATED"
      },
      memory: {
        expectedScope: authorized
          ? touchedProfile.semanticMemoryScope
          : "RUNTIME_ONLY",
        expectedAuthority: authorized
          ? "SERVER_RUNTIME_VALIDATED"
          : "SESSION_RUNTIME_ONLY",
        persistenceMode: "DATABASE_PERSISTENT"
      },
      matrix: {
        expectedState: authorized
          ? touchedProfile.matrixState
          : "MATRIX_LIMITED",
        active: authorized
      },
      stores: {
        auth: describeDefaultIprAuthStore(),
        account: describeDefaultIprAccountStore()
      },
      boundary: buildBoundary(),
      legalCertification: false
    },
    { status: 200 }
  );

  setSessionCookie(response, session.rawSessionToken);

  return response;
}

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      route: "/api/auth/ipr-login",
      runtime: "nodejs",
      modes: ["LOGIN"],
      disabledModes: ["SET_PASSWORD"],
      cookieName: IPR_AUTH_COOKIE_NAME,
      authStore: describeDefaultIprAuthStore(),
      accountStore: describeDefaultIprAccountStore(),
      password: {
        algorithm: PASSWORD_ALGORITHM,
        keyLength: PASSWORD_KEY_LENGTH,
        plaintextStored: false
      },
      flow: {
        setPassword:
          "DISABLED_FAIL_CLOSED_PENDING_SERVER_VERIFIED_RECOVERY_AUTHORITY",
        login:
          "Human IPR + password verifies persistent credential and creates server-side IPR session cookie."
      },
      boundary: buildBoundary(),
      legalCertification: false
    },
    { status: 200 }
  );
}

export async function POST(req: NextRequest) {
  const body = await readJson(req);
  const requestedMode = firstString(
    body,
    [["mode"]],
    ""
  ).trim().toUpperCase();
  const mode = normalizeMode(body.mode);
  const humanIprRaw = firstString(
    body,
    [["humanIpr"], ["human_ipr"], ["ipr"], ["subjectIpr"], ["subject_ipr"]],
    ""
  );
  const password = firstString(
    body,
    [["password"], ["iprPassword"], ["ipr_password"]],
    ""
  );

  if (!humanIprRaw) {
    return buildErrorResponse(
      400,
      "HUMAN_IPR_MISSING",
      "Human IPR is required."
    );
  }

  const humanIpr = normalizeHumanIpr(humanIprRaw);

  if (!humanIpr || !humanIpr.startsWith("IPR-")) {
    return buildErrorResponse(
      400,
      "HUMAN_IPR_INVALID",
      "Human IPR must use the IPR-* format."
    );
  }

  if (!password) {
    return buildErrorResponse(
      400,
      "IPR_PASSWORD_MISSING",
      "IPR account password is required."
    );
  }

  try {
    if (requestedMode === CANONICAL_BOOTSTRAP_MODE) {
      return await handleCanonicalBootstrap(
        req,
        body,
        humanIpr,
        password
      );
    }

    if (mode === "SET_PASSWORD") {
      return await handleSetPassword(req, body, humanIpr, password);
    }

    return await handleLogin(req, body, humanIpr, password);
  } catch (error) {
    return buildErrorResponse(
      500,
      "IPR_LOGIN_ROUTE_EXCEPTION",
      error instanceof Error
        ? error.message
        : "Unknown IPR login route error."
    );
  }
}

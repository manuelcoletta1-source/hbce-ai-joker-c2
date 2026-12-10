import {
  test, before, after
} from "node:test";

import assert from "node:assert/strict";

import {
  createHash,
  generateKeyPairSync,
  sign
} from "node:crypto";

import {execFileSync} from "node:child_process";

import {
  mkdtempSync, readFileSync,
  writeFileSync, rmSync
} from "node:fs";

import {tmpdir} from "node:os";
import {join} from "node:path";

import {
  prepareCclShadowBytes
} from "../src/ccl-shadow-byte-contract.mjs";

import {
  verifyLabTrustBundle,
  verifyCclGovernedLab
} from "../src/ccl-shadow-trust.mjs";

const dir = mkdtempSync(
  join(tmpdir(), "hbce-trust-lab-")
);

after(() => {
  rmSync(dir, {recursive: true, force: true});
});

const hash = b =>
  createHash("sha256").update(b).digest("hex");

const root = generateKeyPairSync("ed25519");

const rootDer = root.publicKey.export({
  type: "spki",
  format: "der"
});

const domain = Buffer.from(
  "HBCE/CCL/TRUST/LAB/V1\0"
);

const payload = Buffer.from(
  '{"purpose":"SHADOW_LAB_ONLY","sample":1}'
);

let publicDer;
let signature;

const openssl = args =>
  execFileSync("openssl", args, {
    stdio: "ignore",
    timeout: 15000
  });

before(() => {
  const key = join(dir, "ephemeral.pem");
  const pub = join(dir, "public.der");
  const msg = join(dir, "message.bin");
  const sig = join(dir, "signature.bin");

  openssl([
    "genpkey", "-algorithm", "ML-DSA-65",
    "-out", key
  ]);

  openssl([
    "pkey", "-in", key, "-pubout",
    "-outform", "DER", "-out", pub
  ]);

  publicDer = readFileSync(pub);

  const p = prepareCclShadowBytes(payload);

  writeFileSync(msg, Buffer.from(
    p.signing_preimage_hex, "hex"
  ));

  openssl([
    "pkeyutl", "-sign", "-inkey", key,
    "-in", msg, "-out", sig
  ]);

  signature = readFileSync(sig)
    .toString("base64url");
});

function fixture(delta = {}) {
  const bundle = {
    algorithm: "ML-DSA-65",
    key_state: "ACTIVE",
    not_after: "2027-01-01T00:00:00.000Z",
    not_before: "2026-12-01T00:00:00.000Z",
    profile_id: "CCL-MLDSA65-LAB",
    profile_state: "ACTIVE",
    public_key_sha256: hash(publicDer),
    purpose: "SHADOW_LAB_ONLY",
    tenant_id: "HBCE-LAB-TENANT",
    version: "LAB-1",
    ...delta
  };

  const bytes = Buffer.from(JSON.stringify(
    Object.fromEntries(
      Object.keys(bundle).sort()
        .map(k => [k, bundle[k]])
    )
  ));

  return {
    input: {
      rootDer: Buffer.from(rootDer),
      bundleBytes: bytes,
      bundleSignature: sign(
        null,
        Buffer.concat([domain, bytes]),
        root.privateKey
      ),
      evidence: {
        payloadBytes: Buffer.from(payload),
        publicDer: Buffer.from(publicDer),
        signatureBase64url: signature
      }
    },
    external: {
      rootSha256: hash(rootDer),
      bundleSha256: hash(bytes),
      nowIso: "2026-12-10T12:00:00.000Z"
    }
  };
}

function check(f) {
  return verifyLabTrustBundle(
    f.input, f.external
  );
}

test("T01 governed ML-DSA-65 lab verification", () => {
  const f = fixture();

  const r = verifyCclGovernedLab(
    f.input, f.external
  );

  assert.equal(r.crypto_integrity, "PASS");
  assert.equal(
    r.trust.governance_signature_verified,
    true
  );
});

test("T02 wrong external root rejected", () => {
  const f = fixture();

  f.external.rootSha256 = "f".repeat(64);

  assert.throws(() => check(f),
    /ROOT_MISMATCH/);
});

test("T03 missing external bundle pin rejected", () => {
  const f = fixture();

  delete f.external.bundleSha256;

  assert.throws(() => check(f),
    /EXTERNAL_TRUST_REQUIRED/);
});

test("T04 changed bundle digest rejected", () => {
  const f = fixture();

  f.external.bundleSha256 = "f".repeat(64);

  assert.throws(() => check(f),
    /BUNDLE_DIGEST_MISMATCH/);
});

test("T05 changed governance signature rejected", () => {
  const f = fixture();

  f.input.bundleSignature[0] ^= 1;

  assert.throws(() => check(f),
    /GOVERNANCE_SIGNATURE_INVALID/);
});

test("T06 signed foreign tenant rejected", () => {
  const f = fixture({
    tenant_id: "OTHER-LAB"
  });

  assert.throws(() => check(f),
    /BUNDLE_SCOPE_INVALID/);
});

test("T07 signed revoked key rejected", () => {
  const f = fixture({
    key_state: "REVOKED"
  });

  assert.throws(() => check(f),
    /KEY_STATE_BLOCKED/);
});

test("T08 inactive profile rejected", () => {
  for (const state of [
    "DEPRECATED", "REVOKED", "RETIRED"
  ]) {
    const f = fixture({
      profile_state: state
    });

    assert.throws(() => check(f),
      /PROFILE_STATE_BLOCKED/);
  }
});

test("T09 missing or expired time rejected", () => {
  const f = fixture();

  delete f.external.nowIso;

  assert.throws(() => check(f),
    /TIME_REQUIRED/);

  f.external.nowIso =
    "2027-01-01T00:00:00.000Z";

  assert.throws(() => check(f),
    /OUTSIDE_VALIDITY/);
});

test("T10 operational key binding required", () => {
  const f = fixture({
    public_key_sha256: "f".repeat(64)
  });

  assert.throws(() =>
    verifyCclGovernedLab(
      f.input, f.external
    ), /EXTERNAL_PIN_MISMATCH/);
});

test("T11 unknown signed fields rejected", () => {
  const f = fixture({
    extra: true
  });

  assert.throws(() => check(f),
    /BUNDLE_SCHEMA_INVALID/);
});

test("T12 lab governance grants no authority", () => {
  const f = fixture();

  const r = verifyCclGovernedLab(
    f.input, f.external
  );

  assert.equal(r.trust.pqc_governance_root, false);

  assert.equal(
    r.trust.authenticated_trust_bundle,
    false
  );

  assert.equal(
    r.trust.trusted_time_verified,
    false
  );

  assert.equal(r.authority, "NOT_VERIFIED");
  assert.equal(r.operational_status, "BLOCKED");
  assert.equal(r.historical_status, "INDETERMINATE");
  assert.equal(r.persisted, false);
  assert.equal(r.canonical_evt, "NOT_ISSUED");
  assert.equal(r.opc, "NOT_ISSUED");
  assert.equal(r.release, "HOLD");
});

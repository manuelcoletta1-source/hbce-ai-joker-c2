import {
  test, before, after
} from "node:test";

import assert from "node:assert/strict";
import {createHash} from "node:crypto";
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
  verifyCclLabSignature
} from "../src/ccl-shadow-signature.mjs";

const dir = mkdtempSync(
  join(tmpdir(), "hbce-ccl-test-")
);

after(() => {
  rmSync(dir, {recursive: true, force: true});
});

const hash = b =>
  createHash("sha256").update(b).digest("hex");

const openssl = args =>
  execFileSync("openssl", args, {
    stdio: "ignore",
    timeout: 15000
  });

const payload = Buffer.from(
  '{"purpose":"SHADOW_LAB_ONLY","sample":1}'
);

let publicDer;
let pin;
let signature;

function sign(bytes) {
  const msg = join(dir, "message.bin");
  const sig = join(dir, "signature.bin");

  writeFileSync(msg, bytes);

  openssl([
    "pkeyutl", "-sign",
    "-inkey", join(dir, "ephemeral.pem"),
    "-in", msg, "-out", sig
  ]);

  return readFileSync(sig).toString("base64url");
}

before(() => {
  openssl([
    "genpkey", "-algorithm", "ML-DSA-65",
    "-out", join(dir, "ephemeral.pem")
  ]);

  openssl([
    "pkey", "-in", join(dir, "ephemeral.pem"),
    "-pubout", "-outform", "DER",
    "-out", join(dir, "public.der")
  ]);

  publicDer = readFileSync(
    join(dir, "public.der")
  );

  pin = hash(publicDer);

  const p = prepareCclShadowBytes(payload);

  signature = sign(Buffer.from(
    p.signing_preimage_hex, "hex"
  ));
});

const input = () => ({
  payloadBytes: Buffer.from(payload),
  publicDer: Buffer.from(publicDer),
  signatureBase64url: signature
});

test("S01 real CCL ML-DSA-65 verification", () => {
  const r = verifyCclLabSignature(input(), pin);

  assert.equal(r.crypto_integrity, "PASS");
  assert.equal(r.signature_bytes, 3309);
  assert.equal(r.algorithm, "ML-DSA-65");
});

test("S02 changed payload rejected", () => {
  const x = input();

  x.payloadBytes = Buffer.from(
    '{"purpose":"SHADOW_LAB_ONLY","sample":2}'
  );

  assert.throws(() =>
    verifyCclLabSignature(x, pin));
});

test("S03 changed signature rejected", () => {
  const x = input();

  const bytes = Buffer.from(
    x.signatureBase64url, "base64url"
  );

  bytes[10] ^= 1;

  x.signatureBase64url =
    bytes.toString("base64url");

  assert.throws(() =>
    verifyCclLabSignature(x, pin));
});

test("S04 missing or wrong external pin", () => {
  assert.throws(() =>
    verifyCclLabSignature(input()));

  assert.throws(() =>
    verifyCclLabSignature(
      input(), "f".repeat(64)
    ));
});

test("S05 invalid signature encoding rejected", () => {
  const x = input();

  x.signatureBase64url += "=";

  assert.throws(() =>
    verifyCclLabSignature(x, pin));
});

test("S06 different signing domain rejected", () => {
  const x = input();

  x.signatureBase64url = sign(Buffer.concat([
    Buffer.from("HBCE/OTHER/LAB\0"),
    payload
  ]));

  assert.throws(() =>
    verifyCclLabSignature(x, pin));
});

test("S07 wrong key algorithm profile rejected", () => {
  const x = input();

  x.publicDer[16] ^= 1;

  assert.throws(() =>
    verifyCclLabSignature(
      x, hash(x.publicDer)
    ), /CCL_KEY_PROFILE_INVALID/);
});

test("S08 crypto PASS grants no authority", () => {
  const r = verifyCclLabSignature(input(), pin);

  assert.equal(r.authority, "NOT_VERIFIED");
  assert.equal(r.authenticated_trust_bundle, false);
  assert.equal(r.trusted_time_verified, false);
  assert.equal(r.historical_status, "INDETERMINATE");
  assert.equal(r.operational_status, "BLOCKED");
  assert.equal(r.canonical_evt, "NOT_ISSUED");
  assert.equal(r.opc, "NOT_ISSUED");
  assert.equal(r.release, "HOLD");
});

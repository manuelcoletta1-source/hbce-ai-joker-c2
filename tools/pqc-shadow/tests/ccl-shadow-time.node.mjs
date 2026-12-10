import {
  test, before, after
} from "node:test";

import assert from "node:assert/strict";

import {
  createHash, X509Certificate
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
  signedLabEnvelope,
  verifyCclLabTimeProof
} from "../src/ccl-shadow-time.mjs";

const dir = mkdtempSync(
  join(tmpdir(), "hbce-tsa-lab-")
);

after(() => {
  rmSync(dir, {recursive: true, force: true});
});

const hash = b =>
  createHash("sha256").update(b).digest("hex");

const read = name =>
  readFileSync(join(dir, name));

const write = (name, bytes) =>
  writeFileSync(join(dir, name), bytes);

const openssl = args =>
  execFileSync("openssl", args, {
    cwd: dir,
    timeout: 15000,
    stdio: ["ignore", "pipe", "pipe"]
  });

let evidence;
let signerPin;

function signPayload(sample) {
  const payloadBytes = Buffer.from(
    JSON.stringify({
      purpose: "SHADOW_LAB_ONLY",
      sample
    })
  );

  const prepared =
    prepareCclShadowBytes(payloadBytes);

  write("message.bin", Buffer.from(
    prepared.signing_preimage_hex, "hex"
  ));

  openssl([
    "pkeyutl", "-sign",
    "-inkey", "pqc.pem",
    "-in", "message.bin",
    "-out", "signature.bin"
  ]);

  return {
    payloadBytes,
    publicDer: read("pqc.der"),
    signatureBase64url:
      read("signature.bin").toString("base64url")
  };
}

before(() => {
  openssl([
    "genpkey", "-algorithm", "ML-DSA-65",
    "-out", "pqc.pem"
  ]);

  openssl([
    "pkey", "-in", "pqc.pem", "-pubout",
    "-outform", "DER", "-out", "pqc.der"
  ]);

  signerPin = hash(read("pqc.der"));
  evidence = signPayload(1);

  write("envelope.json", signedLabEnvelope(
    evidence, signerPin
  ));

  openssl([
    "req", "-x509", "-newkey", "rsa:2048",
    "-nodes", "-days", "1",
    "-subj", "/CN=HBCE-LAB-TSA",
    "-addext",
    "basicConstraints=critical,CA:FALSE",
    "-addext",
    "keyUsage=critical,digitalSignature",
    "-addext",
    "extendedKeyUsage=critical,timeStamping",
    "-keyout", "tsa.key",
    "-out", "tsa.pem"
  ]);

  write("serial", "01\n");

  write("tsa.cnf", `[tsa]
default_tsa = lab
[lab]
serial = serial
signer_cert = tsa.pem
signer_key = tsa.key
signer_digest = sha256
default_policy = 1.3.6.1.4.1.32473.1
digests = sha256
accuracy = secs:1
ordering = no
tsa_name = yes
ess_cert_id_chain = no
ess_cert_id_alg = sha256
`);

  openssl([
    "ts", "-query",
    "-data", "envelope.json",
    "-sha256", "-cert",
    "-out", "query.tsq"
  ]);

  openssl([
    "ts", "-reply",
    "-config", "tsa.cnf",
    "-queryfile", "query.tsq",
    "-out", "reply.tsr"
  ]);
});

function fixture() {
  const tsaCertificate = read("tsa.pem");
  const query = read("query.tsq");

  return {
    input: {
      evidence: {
        ...evidence,
        payloadBytes: Buffer.from(
          evidence.payloadBytes
        ),
        publicDer: Buffer.from(
          evidence.publicDer
        )
      },
      tsaCertificate,
      query,
      response: read("reply.tsr")
    },
    external: {
      signerSpkiSha256: signerPin,
      querySha256: hash(query),
      tsaCertSha256: hash(
        new X509Certificate(tsaCertificate).raw
      )
    }
  };
}

const check = f =>
  verifyCclLabTimeProof(f.input, f.external);

test("U01 genuine local RFC3161 proof", () => {
  const r = check(fixture());

  assert.equal(
    r.lab_timestamp_response_verified, true
  );

  assert.equal(
    r.signed_envelope_digest.value,
    hash(read("envelope.json"))
  );

  assert.equal(
    r.time_response_digest.value,
    hash(read("reply.tsr"))
  );
});

test("U02 different valid signed envelope rejected", () => {
  const f = fixture();
  f.input.evidence = signPayload(2);
  assert.throws(() => check(f));
});

test("U03 modified signature rejected", () => {
  const f = fixture();

  const sig = Buffer.from(
    f.input.evidence.signatureBase64url,
    "base64url"
  );

  sig[0] ^= 1;

  f.input.evidence.signatureBase64url =
    sig.toString("base64url");

  assert.throws(() => check(f));
});

test("U04 malformed time response rejected", () => {
  const f = fixture();
  f.input.response[0] ^= 1;
  assert.throws(() => check(f));
});

test("U05 wrong TSA certificate pin rejected", () => {
  const f = fixture();
  f.external.tsaCertSha256 = "f".repeat(64);

  assert.throws(() => check(f),
    /TSA_PIN_MISMATCH/);
});

test("U06 wrong query pin rejected", () => {
  const f = fixture();
  f.external.querySha256 = "f".repeat(64);

  assert.throws(() => check(f),
    /TIME_QUERY_PIN_MISMATCH/);
});

test("U07 different request nonce rejected", () => {
  const f = fixture();

  openssl([
    "ts", "-query",
    "-data", "envelope.json",
    "-sha256", "-cert",
    "-out", "other.tsq"
  ]);

  f.input.query = read("other.tsq");
  f.external.querySha256 = hash(f.input.query);

  assert.throws(() => check(f));
});

test("U08 local TSA grants no trusted authority", () => {
  const r = check(fixture());

  assert.equal(r.trusted_time_verified, false);
  assert.equal(r.independent_tsa_verified, false);
  assert.equal(r.authority, "NOT_VERIFIED");
  assert.equal(r.historical_status, "INDETERMINATE");
  assert.equal(r.operational_status, "BLOCKED");
  assert.equal(r.canonical_evt, "NOT_ISSUED");
  assert.equal(r.opc, "NOT_ISSUED");
  assert.equal(r.release, "HOLD");
});

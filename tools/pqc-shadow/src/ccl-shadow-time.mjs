/**
 * CCL RFC3161 time proof laboratory.
 * No independent or qualified time authority.
 */

import {
  createHash, X509Certificate
} from "node:crypto";

import {
  mkdtempSync, writeFileSync,
  mkdirSync, rmSync
} from "node:fs";

import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";

import {
  verifyCclLabSignature
} from "./ccl-shadow-signature.mjs";

import {
  prepareCclShadowBytes
} from "./ccl-shadow-byte-contract.mjs";

const hash = b =>
  createHash("sha256").update(b).digest("hex");

const check = (ok, code) => {
  if (!ok) throw new Error(code);
};

const openssl = args =>
  execFileSync("openssl", args, {
    timeout: 15000,
    encoding: "utf8",
    env: {...process.env, LC_ALL: "C"},
    stdio: ["ignore", "pipe", "pipe"]
  });

export function signedLabEnvelope(
  evidence, signerPin
) {
  verifyCclLabSignature(evidence, signerPin);

  const bytes = Buffer.from(JSON.stringify({
    payload: JSON.parse(
      evidence.payloadBytes.toString("utf8")
    ),
    signatures: [evidence.signatureBase64url]
  }));

  prepareCclShadowBytes(bytes);

  return bytes;
}

export function verifyCclLabTimeProof(
  input, external
) {
  check(
    external &&
    /^[a-f0-9]{64}$/.test(
      external.tsaCertSha256 ?? ""
    ) &&
    /^[a-f0-9]{64}$/.test(
      external.querySha256 ?? ""
    ),
    "CCL_EXTERNAL_TIME_PINS_REQUIRED"
  );

  const envelope = signedLabEnvelope(
    input.evidence, external.signerSpkiSha256
  );

  const cert = new X509Certificate(
    input.tsaCertificate
  );

  check(
    hash(cert.raw) === external.tsaCertSha256,
    "CCL_TSA_PIN_MISMATCH"
  );

  check(
    cert.ca === false &&
    cert.subject === cert.issuer &&
    cert.verify(cert.publicKey),
    "CCL_LAB_TSA_PROFILE_INVALID"
  );

  for (const b of [input.query, input.response]) {
    check(
      Buffer.isBuffer(b) &&
      b.length > 0 && b.length <= 65536,
      "CCL_TIME_PROOF_INPUT_INVALID"
    );
  }

  check(
    hash(input.query) === external.querySha256,
    "CCL_TIME_QUERY_PIN_MISMATCH"
  );

  const dir = mkdtempSync(
    join(tmpdir(), "hbce-ccl-time-")
  );

  try {
    const data = join(dir, "envelope.json");
    const query = join(dir, "query.tsq");
    const reply = join(dir, "reply.tsr");
    const ca = join(dir, "tsa.pem");
    const empty = join(dir, "empty");

    mkdirSync(empty);
    writeFileSync(data, envelope);
    writeFileSync(query, input.query);
    writeFileSync(reply, input.response);
    writeFileSync(ca, cert.toString());

    const details = openssl([
      "ts", "-query", "-in", query, "-text"
    ]);

    check(
      /^Hash Algorithm: sha256$/m.test(details) &&
      /^Nonce: 0x[0-9A-Fa-f]+$/m.test(details),
      "CCL_TIME_QUERY_PROFILE_INVALID"
    );

    const trust = [
      "-in", reply,
      "-CAfile", ca,
      "-CApath", empty
    ];

    openssl([
      "ts", "-verify", "-queryfile", query,
      ...trust
    ]);

    openssl([
      "ts", "-verify", "-data", data,
      ...trust
    ]);

    return Object.freeze({
      kind: "NON_CANONICAL_CCL_TIME_LAB",
      signed_envelope_digest: Object.freeze({
        algorithm: "SHA-256",
        value: hash(envelope)
      }),
      time_response_digest: Object.freeze({
        algorithm: "SHA-256",
        value: hash(input.response)
      }),
      lab_timestamp_response_verified: true,
      trusted_time_verified: false,
      independent_tsa_verified: false,
      authority: "NOT_VERIFIED",
      historical_status: "INDETERMINATE",
      operational_status: "BLOCKED",
      canonical_evt: "NOT_ISSUED",
      opc: "NOT_ISSUED",
      release: "HOLD"
    });

  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

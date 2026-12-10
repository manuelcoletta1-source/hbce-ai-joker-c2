/**
 * CCL ML-DSA-65 restricted laboratory verifier.
 * No operational trust, authority or issuance.
 */

import {createHash} from "node:crypto";

import {
  mkdtempSync, writeFileSync, rmSync
} from "node:fs";

import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";

import {
  prepareCclShadowBytes
} from "./ccl-shadow-byte-contract.mjs";

const hash = bytes =>
  createHash("sha256").update(bytes).digest("hex");

// Restricted ML-DSA-65 SPKI DER profile.
// RFC 9881, absent algorithm parameters.

const SPKI_PREFIX = Buffer.from(
  "308207b2300b0609608648016503040312038207a100",
  "hex"
);

export function verifyCclLabSignature(
  input, expectedSpkiSha256
) {
  const {
    payloadBytes,
    signatureBase64url,
    publicDer
  } = input;

  if (
    typeof expectedSpkiSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(expectedSpkiSha256)
  ) {
    throw new Error("CCL_EXTERNAL_PIN_REQUIRED");
  }

  if (
    !Buffer.isBuffer(publicDer) ||
    publicDer.length !== 1974 ||
    !publicDer.subarray(0, SPKI_PREFIX.length)
      .equals(SPKI_PREFIX)
  ) {
    throw new Error("CCL_KEY_PROFILE_INVALID");
  }

  const key = Buffer.from(publicDer);

  if (hash(key) !== expectedSpkiSha256) {
    throw new Error("CCL_EXTERNAL_PIN_MISMATCH");
  }

  if (
    typeof signatureBase64url !== "string" ||
    signatureBase64url.length !== 4412 ||
    !/^[A-Za-z0-9_-]+$/.test(signatureBase64url)
  ) {
    throw new Error("CCL_SIGNATURE_ENCODING");
  }

  const signature = Buffer.from(
    signatureBase64url, "base64url"
  );

  if (
    signature.length !== 3309 ||
    signature.toString("base64url") !==
      signatureBase64url
  ) {
    throw new Error("CCL_SIGNATURE_ENCODING");
  }

  const prepared = prepareCclShadowBytes(
    payloadBytes
  );

  const payload = JSON.parse(
    payloadBytes.toString("utf8")
  );

  if (
    Object.keys(payload).sort().join(",") !==
      "purpose,sample" ||
    payload.purpose !== "SHADOW_LAB_ONLY" ||
    !Number.isSafeInteger(payload.sample)
  ) {
    throw new Error("CCL_LAB_SCOPE_REQUIRED");
  }

  const preimage = Buffer.from(
    prepared.signing_preimage_hex, "hex"
  );

  const dir = mkdtempSync(
    join(tmpdir(), "hbce-ccl-verify-")
  );

  try {
    const message = join(dir, "message.bin");
    const sig = join(dir, "signature.bin");
    const pub = join(dir, "public.der");

    writeFileSync(message, preimage);
    writeFileSync(sig, signature);
    writeFileSync(pub, key);

    const r = spawnSync("openssl", [
      "pkeyutl", "-verify", "-pubin",
      "-keyform", "DER", "-inkey", pub,
      "-in", message, "-sigfile", sig
    ], {
      stdio: "ignore",
      timeout: 15000
    });

    if (r.error || r.status !== 0) {
      throw new Error(
        "CCL_SIGNATURE_VERIFICATION_FAILED"
      );
    }

    return Object.freeze({
      kind: "NON_CANONICAL_CCL_LAB_SIGNATURE",
      algorithm: "ML-DSA-65",
      crypto_integrity: "PASS",
      signature_bytes: signature.length,
      external_lab_pin_matched: true,
      authenticated_trust_bundle: false,
      trusted_time_verified: false,
      schema_validated: false,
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

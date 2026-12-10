/**
 * CCL V0.3 R2 restricted byte preparation.
 * Laboratory only.
 *
 * Accepts canonical UTF-8 JSON with safe integers.
 * Not a full RFC 8785 conformance implementation.
 * Not a CCL schema validator or signature issuer.
 */

import {createHash} from "node:crypto";

import {
  canonicalizePlatformCorePayloadPreimage
} from "../../../src/runtime/platform-core/canonical-payload-hash.ts";

const DOMAIN = "HBCE-CCL-EVIDENCE-1.1";

function digest(bytes) {
  return Object.freeze({
    algorithm: "SHA-256",
    value: createHash("sha256")
      .update(bytes).digest("hex")
  });
}

function checkUnicode(value) {
  for (const character of value) {
    const n = character.codePointAt(0);

    if (n >= 0xD800 && n <= 0xDFFF) {
      throw new Error("CCL_INVALID_UNICODE");
    }
  }
}

function inspect(value, depth = 0) {
  if (depth > 32) {
    throw new Error("CCL_DEPTH_LIMIT");
  }

  if (value === null ||
      typeof value === "boolean") {
    return;
  }

  if (typeof value === "string") {
    checkUnicode(value);
    return;
  }

  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error("CCL_LAB_NUMBER_POLICY");
    }

    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      inspect(item, depth + 1);
    }
    return;
  }

  if (typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      checkUnicode(key);
      inspect(item, depth + 1);
    }
    return;
  }

  throw new Error("CCL_UNSUPPORTED_VALUE");
}

export function prepareCclShadowBytes(input) {
  if (!Buffer.isBuffer(input) ||
      input.length === 0 ||
      input.length > 65536) {
    throw new Error("CCL_INPUT_SIZE_OR_TYPE");
  }

  const bytes = Buffer.from(input);

  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true
  }).decode(bytes);

  const payload = JSON.parse(text);

  if (payload === null ||
      typeof payload !== "object" ||
      Array.isArray(payload)) {
    throw new Error("CCL_OBJECT_REQUIRED");
  }

  inspect(payload);

  // The Core canonicalizer omits its own
  // top-level payload_sha256 field.
  // Nest the CCL payload to preserve all fields.

  const wrapped =
    canonicalizePlatformCorePayloadPreimage({
      payload
    });

  const prefix = '{"payload":';

  if (!wrapped.startsWith(prefix) ||
      !wrapped.endsWith("}")) {
    throw new Error("CCL_CANONICALIZER_DRIFT");
  }

  const canonical = wrapped.slice(
    prefix.length, -1
  );

  // Exact canonical input required.
  // Also rejects duplicate JSON members.

  if (!Buffer.from(canonical, "utf8")
      .equals(bytes)) {
    throw new Error("CCL_NON_CANONICAL_INPUT");
  }

  const preimage = Buffer.concat([
    Buffer.from(DOMAIN + "\0", "utf8"),
    bytes
  ]);

  return Object.freeze({
    kind: "NON_CANONICAL_CCL_BYTE_PREPARATION",
    signing_domain: DOMAIN,
    payload_bytes_digest: digest(bytes),
    signing_preimage_digest: digest(preimage),
    signing_preimage_hex: preimage.toString("hex"),
    full_jcs_conformance: false,
    schema_validated: false,
    signature_issued: false,
    authority: "NOT_VERIFIED",
    operational_status: "BLOCKED",
    canonical_evt: "NOT_ISSUED",
    opc: "NOT_ISSUED",
    release: "HOLD"
  });
}

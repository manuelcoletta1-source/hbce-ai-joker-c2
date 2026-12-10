import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";

import {
  prepareCclShadowBytes
} from "../src/ccl-shadow-byte-contract.mjs";

const prepare = s =>
  prepareCclShadowBytes(Buffer.from(s, "utf8"));

test("B01 exact CCL signing domain", () => {
  const r = prepare('{"a":1}');

  assert.equal(
    Buffer.from(r.signing_preimage_hex, "hex")
      .toString("utf8"),
    'HBCE-CCL-EVIDENCE-1.1\0{"a":1}'
  );
});

test("B02 exact digest binding", () => {
  const r = prepare('{"a":1}');

  assert.equal(
    r.payload_bytes_digest.value,
    createHash("sha256")
      .update('{"a":1}').digest("hex")
  );

  assert.equal(
    r.signing_preimage_digest.value,
    createHash("sha256")
      .update(Buffer.from(
        r.signing_preimage_hex, "hex"
      )).digest("hex")
  );
});

test("B03 preserves payload_sha256 field", () => {
  const input = '{"payload_sha256":"lab-value"}';
  const r = prepare(input);

  assert.ok(
    Buffer.from(r.signing_preimage_hex, "hex")
      .toString("utf8").endsWith(input)
  );
});

test("B04 rejects duplicate JSON members", () => {
  assert.throws(() =>
    prepare('{"a":1,"a":2}'));

  assert.throws(() =>
    prepare('{"a":{"b":1,"b":2}}'));
});

test("B05 rejects noncanonical input", () => {
  assert.throws(() =>
    prepare('{"b":2,"a":1}'));

  assert.throws(() =>
    prepare('{"a": 1}'));
});

test("B06 rejects invalid UTF-8 and BOM", () => {
  assert.throws(() =>
    prepareCclShadowBytes(
      Buffer.from([0xc3, 0x28])
    ));

  assert.throws(() =>
    prepare('\uFEFF{"a":1}'));
});

test("B07 rejects lone Unicode surrogate", () => {
  assert.throws(() =>
    prepare('{"a":"\\ud800"}'));
});

test("B08 restricts laboratory numeric policy", () => {
  assert.throws(() =>
    prepare('{"a":9007199254740992}'));

  assert.throws(() =>
    prepare('{"a":1.5}'));
});

test("B09 requires object root", () => {
  assert.throws(() => prepare('[1]'));
  assert.throws(() => prepare('null'));
});

test("B10 preserves authority and release HOLD", () => {
  const r = prepare('{"a":1}');

  assert.equal(r.signature_issued, false);
  assert.equal(r.schema_validated, false);
  assert.equal(r.full_jcs_conformance, false);
  assert.equal(r.authority, "NOT_VERIFIED");
  assert.equal(r.operational_status, "BLOCKED");
  assert.equal(r.canonical_evt, "NOT_ISSUED");
  assert.equal(r.opc, "NOT_ISSUED");
  assert.equal(r.release, "HOLD");
});

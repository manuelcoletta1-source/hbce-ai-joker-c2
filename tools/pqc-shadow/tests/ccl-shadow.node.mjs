import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";

import {
  evaluateCclPqcShadow
} from "../src/ccl-shadow-projection.mjs";

test("CCL01 reuses actual PQC verification", () => {
  const r = evaluateCclPqcShadow();
  assert.equal(r.pqc_integrity, "PASS");
  assert.equal(r.pqc_event_ref, "SHADOW-EVT-PQC-0003");
});

test("CCL02 binds exact artifact bytes", () => {
  const r = evaluateCclPqcShadow();

  for (const [field, file] of [
    ["source_digest", "evidence.json"],
    ["pqc_signature_digest", "signature.bin"],
    ["pqc_preimage_digest", "signed-input.bin"]
  ]) {
    const bytes = readFileSync(
      new URL("../fixtures/" + file, import.meta.url)
    );

    assert.deepEqual(r[field], {
      algorithm: "SHA-256",
      value: createHash("sha256")
        .update(bytes).digest("hex")
    });
  }
});

test("CCL03 never promotes PQC to verified authority", () => {
  const r = evaluateCclPqcShadow();

  assert.equal(r.ccl_historical_assessment,
    "INDETERMINATE");
  assert.equal(r.operational_status, "BLOCKED");
  assert.equal(r.authority, "NOT_VERIFIED");
  assert.equal(r.release, "HOLD");
});

test("CCL04 never issues or persists canonical records", () => {
  const r = evaluateCclPqcShadow();

  assert.equal(r.ccl_record_issued, false);
  assert.equal(r.trusted_time_verified, false);
  assert.equal(r.authenticated_trust_bundle, false);
  assert.equal(r.registry_approved, false);
  assert.equal(r.persisted, false);
  assert.equal(r.canonical_evt, "NOT_ISSUED");
  assert.equal(r.opc, "NOT_ISSUED");
});

test("CCL05 deterministic immutable projection", () => {
  const a = evaluateCclPqcShadow();
  const b = evaluateCclPqcShadow();

  assert.deepEqual(a, b);
  assert.ok(Object.isFrozen(a));
  assert.ok(Object.isFrozen(a.source_digest));
  assert.ok(Object.isFrozen(a.pqc_signature_digest));
  assert.ok(Object.isFrozen(a.pqc_preimage_digest));
});

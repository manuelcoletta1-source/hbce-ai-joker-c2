/**
 * HBCE BCM V0.2 longitudinal shadow projection.
 * Candidate metrology; synthetic laboratory only.
 * No operational authorization or persistence.
 */

import {
  verifyCclLabPackage
} from "./ccl-shadow-continuity.mjs";

export const AXES = Object.freeze([
  "UNEBDO",
  "OPC",
  "NEUROLOOP",
  "METAEXCHANGE",
  "CYBERGLOBAL",
  "IOSPACE"
]);

const RULESET = "BCM-V0.2-LAB-R1";

function check(ok, code) {
  if (!ok) throw new Error(code);
}

function strictTime(value) {
  const ms = Date.parse(value);

  check(
    typeof value === "string" &&
    Number.isFinite(ms) &&
    new Date(ms).toISOString() === value,
    "BCM_TIME_INVALID"
  );

  return ms;
}

function validDigest(d) {
  return d &&
    d.algorithm === "SHA-256" &&
    typeof d.value === "string" &&
    /^[a-f0-9]{64}$/.test(d.value);
}

export function projectCclLabForBcm(
  input, external
) {
  const proof = verifyCclLabPackage(
    input, external
  );

  check(
    proof.release === "HOLD" &&
    proof.authority === "NOT_VERIFIED",
    "BCM_CCL_BOUNDARY_INVALID"
  );

  return Object.freeze({
    kind: "NON_CANONICAL_BCM_CCL_REFERENCE",
    evidence_ref: proof.package_digest,
    signature_verified_in_lab:
      proof.signature_verified,
    timestamp_verified_in_lab:
      proof.timestamp_verified_in_lab,
    eligible_for_bcm_positive: false,
    assessment: "U",
    authority: "NOT_VERIFIED",
    operational_status: "BLOCKED",
    release: "HOLD"
  });
}

export function projectBcmLab(input) {
  check(
    input.scope === "HBCE-LAB-TENANT" &&
    input.ruleset === RULESET &&
    input.mode === "SYNTHETIC_LAB",
    "BCM_SCOPE_OR_RULESET_INVALID"
  );

  const start = strictTime(input.window_start);
  const end = strictTime(input.window_end);
  const asOf = strictTime(input.evaluation_time);

  check(
    start < end && end <= asOf,
    "BCM_WINDOW_INVALID"
  );

  check(
    Array.isArray(input.inventory) &&
    Array.isArray(input.observations) &&
    input.inventory.length <= 10000 &&
    input.observations.length <= 20000,
    "BCM_INVENTORY_INVALID"
  );

  check(
    input.complete_axes &&
    Object.keys(input.complete_axes)
      .sort().join(",") ===
      [...AXES].sort().join(",") &&
    AXES.every(a =>
      typeof input.complete_axes[a] === "boolean"
    ),
    "BCM_COMPLETENESS_REQUIRED"
  );

  const units = new Map();

  for (const u of input.inventory) {
    check(
      typeof u.id === "string" &&
      /^[A-Za-z0-9_-]{1,80}$/.test(u.id) &&
      AXES.includes(u.axis),
      "BCM_UNIT_INVALID"
    );

    check(
      !units.has(u.id),
      "BCM_DUPLICATE_INVENTORY"
    );

    units.set(u.id, u.axis);
  }

  const observations = new Map();

  for (const o of input.observations) {
    check(
      units.has(o.id) &&
      units.get(o.id) === o.axis &&
      o.scope === input.scope &&
      o.ruleset === input.ruleset,
      "BCM_OBSERVATION_SCOPE_INVALID"
    );

    check(
      ["P", "F", "U"].includes(o.outcome) &&
      o.provenance === "SYNTHETIC_LAB",
      "BCM_OBSERVATION_INVALID"
    );

    const time = strictTime(o.evaluated_at);

    check(
      time >= start && time <= asOf,
      "BCM_OBSERVATION_TIME_INVALID"
    );

    check(
      o.outcome === "U" ||
      validDigest(o.evidence_ref),
      "BCM_EVIDENCE_REQUIRED"
    );

    const normalized = JSON.stringify({
      axis: o.axis,
      outcome: o.outcome,
      evaluated_at: o.evaluated_at,
      evidence_ref: o.evidence_ref
        ? {
            algorithm: o.evidence_ref.algorithm,
            value: o.evidence_ref.value
          }
        : null
    });

    if (observations.has(o.id)) {
      check(
        observations.get(o.id).normalized ===
          normalized,
        "BCM_CONFLICTING_OBSERVATION"
      );
    } else {
      observations.set(o.id, {
        normalized,
        outcome: o.outcome
      });
    }
  }

  const series = AXES.map(axis => {
    let P = 0;
    let F = 0;
    let U = 0;
    let missing = 0;

    for (const [id, a] of units) {
      if (a !== axis) continue;

      const record = observations.get(id);

      if (!record) {
        U++;
        missing++;
      } else if (record.outcome === "P") {
        P++;
      } else if (record.outcome === "F") {
        F++;
      } else {
        U++;
      }
    }

    const N = P + F + U;
    const evaluated = P + F;

    const complete =
      input.complete_axes[axis];

    const coverage =
      complete && N > 0
        ? evaluated / N
        : null;

    // Candidate R11 threshold.
    // UNEBDO retains a punctual verdict.

    const eligible =
      complete &&
      evaluated >= 5 &&
      coverage === 1 &&
      axis !== "UNEBDO";

    return Object.freeze({
      axis,
      N, P, F, U,
      missing,
      inventory_complete: complete,
      coverage,
      positive_over_total:
        complete && N > 0 ? P / N : null,
      laboratory_score:
        eligible ? P / evaluated : null,
      punctual_verdict:
        axis === "UNEBDO" &&
        complete && N === 1
          ? P === 1 ? "P" : F === 1 ? "F" : "U"
          : "N/D",
      status: eligible
        ? "SYNTHETIC_MEASURE_AVAILABLE"
        : "N/D",
      operationally_qualified: false
    });
  });

  return Object.freeze({
    kind: "NON_CANONICAL_BCM_LAB_PROJECTION",
    scope: input.scope,
    ruleset: RULESET,
    window_start: input.window_start,
    window_end: input.window_end,
    evaluation_time: input.evaluation_time,
    series: Object.freeze(series),
    composite_score: null,
    cognitive_superiority_proven: false,
    authority: "NOT_VERIFIED",
    operational_status: "BLOCKED",
    persisted: false,
    canonical_evt: "NOT_ISSUED",
    opc: "NOT_ISSUED",
    release: "HOLD"
  });
}

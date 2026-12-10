/**
 * IOSPACE authority response reconciliation.
 * Synthetic laboratory only.
 *
 * Matching response fields do not establish
 * authenticated transport or persistent authority.
 */

import {
  preflightIospaceHandoff
} from "./preflight";

import type {
  SignedIprIospaceHandoff
} from "./upstream/ipr-iospace-contract";

type Trust = Parameters<
  typeof preflightIospaceHandoff
>[1];

export function reconcileIospaceAuthorityShadow(
  handoff: unknown,
  trust: Trust,
  expectedConsumptionId: string,
  response: unknown,
  httpStatus: number
) {
  let matched = false;
  let reason = "AUTHORITY_RESPONSE_INVALID";

  const preflight = preflightIospaceHandoff(
    handoff, trust
  );

  try {
    if (!preflight.signature_verified) {
      throw new Error("HANDOFF_NOT_VERIFIED");
    }

    if (
      typeof expectedConsumptionId !== "string" ||
      !/^[A-Za-z0-9_-]{1,160}$/
        .test(expectedConsumptionId)
    ) {
      throw new Error("CONSUMPTION_REFERENCE_REQUIRED");
    }

    if (httpStatus !== 200) {
      throw new Error("AUTHORITY_RESPONSE_DENIED");
    }

    if (
      !response ||
      typeof response !== "object" ||
      Array.isArray(response)
    ) {
      throw new Error("AUTHORITY_RESPONSE_INVALID");
    }

    const h = handoff as SignedIprIospaceHandoff;
    const p = h.payload;

    const expected = {
      status: "IOSPACE_AUTHORITY_VERIFIED",
      human_ipr: p.humanIpr,
      handoff_id: p.handoffId,
      payload_sha256: h.payloadSha256,
      consumption_id: expectedConsumptionId,
      certificate05_id: p.certificate05Id,
      certificate06_id: p.certificate06Id,
      certificate05_sha256: p.certificate05Sha256,
      scope: p.scope,
      runtime_ipr: p.runtimeIpr,
      authority_verified: true,
      runtime_activation: false,
      legalCertification: false
    };

    const actual =
      response as Record<string, unknown>;

    const keys = Object.keys(expected);

    if (
      Object.keys(actual).length !== keys.length ||
      keys.some(k => !Object.hasOwn(actual, k))
    ) {
      throw new Error("AUTHORITY_RESPONSE_SCHEMA");
    }

    for (const [key, value] of
      Object.entries(expected)) {

      if (actual[key] !== value) {
        throw new Error("AUTHORITY_BINDING_MISMATCH");
      }
    }

    matched = true;
    reason = "LAB_RESPONSE_FIELDS_MATCH";

  } catch (error) {
    const allowed = [
      "HANDOFF_NOT_VERIFIED",
      "CONSUMPTION_REFERENCE_REQUIRED",
      "AUTHORITY_RESPONSE_DENIED",
      "AUTHORITY_RESPONSE_INVALID",
      "AUTHORITY_RESPONSE_SCHEMA",
      "AUTHORITY_BINDING_MISMATCH"
    ];

    reason =
      error instanceof Error &&
      allowed.includes(error.message)
        ? error.message
        : "AUTHORITY_RESPONSE_INVALID";
  }

  return Object.freeze({
    kind: "NON_CANONICAL_IOSPACE_RECONCILIATION",
    signature_verified:
      preflight.signature_verified,
    response_fields_matched: matched,
    reason,
    authenticated_transport_verified: false,
    persistent_authority_verified: false,
    tenant_binding_verified: false,
    revocation_verified: false,
    handoff_consumed: false,
    session_created: false,
    runtime_access_granted: false,
    operational_status: "BLOCKED",
    release: "HOLD",
    opc: "NOT_ISSUED"
  } as const);
}

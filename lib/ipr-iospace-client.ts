import { createHash } from "node:crypto";
import { getVercelOidcToken } from "@vercel/oidc";

async function requestIospaceHandoff(
  handoff: unknown
) {
  if (
    process.env.HBCE_IOSPACE_PREVIEW !== "1" ||
    process.env.VERCEL_ENV === "production"
  ) {
    throw new Error("IOSPACE_NOT_AUTHORIZED");
  }

  const origin =
    process.env.HBCE_IOSPACE_ONBOARDING_ORIGIN;

  const secret =
    process.env.HBCE_IOSPACE_BRIDGE_SECRET;

  if (
    !origin ||
    !secret ||
    secret.length < 64
  ) {
    throw new Error("IOSPACE_NOT_CONFIGURED");
  }

  const url = new URL(origin);

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("IOSPACE_ORIGIN_INVALID");
  }

  if (!handoff || typeof handoff !== "object") {
    throw new Error("IOSPACE_HANDOFF_REQUIRED");
  }

  const body = JSON.stringify(handoff);

  if (Buffer.byteLength(body) > 32768) {
    throw new Error("IOSPACE_HANDOFF_TOO_LARGE");
  }

  if (process.env.VERCEL_ENV !== "preview") {
    throw new Error("IOSPACE_NOT_AUTHORIZED");
  }

  let oidcToken: string;

  try {
    oidcToken = await getVercelOidcToken();
  } catch {
    throw new Error("IOSPACE_OIDC_NOT_AVAILABLE");
  }

  if (
    process.env.VERCEL_ENV !== "preview" ||
    !oidcToken ||
    oidcToken.length < 64
  ) {
    throw new Error("IOSPACE_OIDC_NOT_AVAILABLE");
  }

  if (
    url.hostname !==
      "hbce-ipr-onboarding-h00tze4vz-manuels-projects-17e58d36.vercel.app"
  ) {
    throw new Error("IOSPACE_TRUSTED_DESTINATION_INVALID");
  }

  const response = await fetch(
    new URL(
      "/api/internal/iospace/consume",
      url
    ),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-hbce-iospace-secret": secret,
        "x-vercel-trusted-oidc-idp-token": oidcToken
      },
      body,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10000)
    }
  );

  if (
    response.status >= 300 &&
    response.status < 400
  ) {
    throw new Error("IOSPACE_REMOTE_REDIRECT");
  }

  return response;
}

export async function probeIospaceTransport() {
  const response = await requestIospaceHandoff({});

  if (
    !response.headers.get("content-type")
      ?.includes("application/json")
  ) {
    throw new Error("IOSPACE_REMOTE_NON_JSON");
  }

  const result = await response.json();

  return (
    response.status === 403 &&
    result.status === "IOSPACE_SIGNATURE_INVALID" &&
    result.runtime_activation === false &&
    result.legalCertification === false
  );
}

export async function consumeIospaceHandoff(
  handoff: unknown
) {
  const response = await requestIospaceHandoff(handoff);

  if (response.status !== 200) {
    throw new Error("IOSPACE_CONSUMPTION_DENIED");
  }

  const result = await response.json();

  if (
    result.status !== "IOSPACE_CONSUMED" ||
    result.runtime_ipr !== "IPR-AI-0001" ||
    result.scope !== "JOKER_C2_ACCESS" ||
    result.runtime_activation !== false ||
    result.legalCertification !== false ||
    typeof result.human_ipr !== "string" ||
    !/^IPR-[A-Z0-9]{12,80}$/.test(
      result.human_ipr
    ) ||
    typeof result.consumption_id !== "string" ||
    typeof result.payload_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(
      result.payload_sha256
    )
  ) {
    throw new Error("IOSPACE_RESPONSE_INVALID");
  }

  const supplied = handoff as {
    payload?: {
      humanIpr?: string;
      handoffId?: string;
      certificate05Id?: string;
      certificate06Id?: string;
    };
    payloadSha256?: string;
  };

  if (
    result.human_ipr !==
      supplied.payload?.humanIpr ||
    result.handoff_id !==
      supplied.payload?.handoffId ||
    result.certificate05_id !==
      supplied.payload?.certificate05Id ||
    result.certificate06_id !==
      supplied.payload?.certificate06Id ||
    result.payload_sha256 !==
      supplied.payloadSha256
  ) {
    throw new Error("IOSPACE_BINDING_INVALID");
  }

  return {
    ...result,
    response_sha256: createHash("sha256")
      .update(JSON.stringify(result))
      .digest("hex")
  };
}

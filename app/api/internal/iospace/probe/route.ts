import { NextRequest, NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { probeIospaceTransport } from "@/lib/ipr-iospace-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(status: string, code: number) {
  return NextResponse.json({
    status,
    runtimeActivation: false,
    legalCertification: false
  }, {
    status: code,
    headers: {
      "Cache-Control": "no-store"
    }
  });
}

export async function POST(req: NextRequest) {
  if (
    process.env.VERCEL_ENV !== "preview" ||
    process.env.HBCE_IOSPACE_PREVIEW !== "1"
  ) {
    return reply("NOT_AVAILABLE", 404);
  }

  const expected = process.env.HBCE_IOSPACE_BRIDGE_SECRET;
  const supplied = req.headers.get("x-hbce-iospace-secret");

  if (!expected || expected.length < 64 || !supplied) {
    return reply("AUTHORITY_DENIED", 403);
  }

  const digest = (s: string) =>
    createHash("sha256").update(s).digest();

  if (!timingSafeEqual(digest(expected), digest(supplied))) {
    return reply("AUTHORITY_DENIED", 403);
  }

  try {
    const passed = await probeIospaceTransport();

    return passed
      ? reply("IOSPACE_TRANSPORT_PASS", 200)
      : reply("IOSPACE_TRANSPORT_NOT_QUALIFIED", 502);
  } catch (error) {
    const allowed = new Set([
      "IOSPACE_NOT_AUTHORIZED",
      "IOSPACE_NOT_CONFIGURED",
      "IOSPACE_ORIGIN_INVALID",
      "IOSPACE_OIDC_NOT_AVAILABLE",
      "IOSPACE_TRUSTED_DESTINATION_INVALID",
      "IOSPACE_REMOTE_REDIRECT",
      "IOSPACE_REMOTE_NON_JSON"
    ]);

    const message = error instanceof Error
      ? error.message
      : "";

    const status = allowed.has(message)
      ? message
      : "IOSPACE_TRANSPORT_UNAVAILABLE";

    return reply(status, 503);
  }
}

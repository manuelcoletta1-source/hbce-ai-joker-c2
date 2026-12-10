import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createPqcShadowSigningPreimage } from "./pqc-shadow-preimage";
const fixtures = new URL("../../../../tools/pqc-shadow/fixtures/", import.meta.url);
const json = (name: string) => JSON.parse(readFileSync(new URL(name, fixtures), "utf8"));
const evidence = json("evidence.json");
const input = { eventRef: evidence.event_ref, labPayload: json("payload.json"), nonceSha256: evidence.nonce_sha256, keyId: json("trust-store.lab.json").key_id };
describe("HBCE Core PQC integration", () => {
  it("reconstructs exact signed bytes", () => {
    expect(createPqcShadowSigningPreimage(input).preimage.equals(readFileSync(new URL("signed-input.bin", fixtures)))).toBe(true);
  });
  it("reconstructs the original digest", () => {
    expect(createPqcShadowSigningPreimage(input).preimageSha256).toBe("82f226d0fbac10fe45994f0fa8ac2f0167dd250b00bef448c0baae25c59bcc15");
  });
  it("denies canonical event scope", () => {
    expect(() => createPqcShadowSigningPreimage({...input, eventRef:"EVT-0019"})).toThrow();
  });
  it("never grants operational authority", () => {
    const result = createPqcShadowSigningPreimage(input);
    expect(result.release).toBe("HOLD");
    expect(result.canonicalEvt).toBe("NOT_ISSUED");
    expect(result.officialOpc).toBe("NOT_ISSUED");
  });
});

import { describe, expect, it } from "vitest";
import {
  b64urlToBytes,
  bytesToB64url,
  encryptPayload,
  sendWebPush,
  vapidAuthorization,
} from "../src/lib/webPush";

// RFC 8291 Appendix A.
const UA_PUBLIC = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const AS_PUBLIC = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const SALT = "DGv6ra1nlYgDCS1FRnbzlw";
const EXPECTED =
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

const target = { endpoint: "https://push.example.net/abc", keys: { p256dh: UA_PUBLIC, auth: AUTH } };

describe("webPush", () => {
  it("reproduces the RFC 8291 aes128gcm test vector", async () => {
    const body = await encryptPayload(target, new TextEncoder().encode("When I grow up, I want to be a watermelon"), {
      salt: b64urlToBytes(SALT),
      senderKeys: { publicKey: b64urlToBytes(AS_PUBLIC), privateKey: b64urlToBytes(AS_PRIVATE) },
    });
    expect(bytesToB64url(body)).toBe(EXPECTED);
  });

  it("signs a VAPID token the public key verifies", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const d = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d!;
    const pub = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/x", {
      publicKey: pub,
      privateKey: d,
      subject: "mailto:test@example.com",
    });
    const [h, c, sig] = header.match(/t=([^,]+)/)![1].split(".");
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pair.publicKey,
      b64urlToBytes(sig),
      new TextEncoder().encode(`${h}.${c}`),
    );
    expect(valid).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(b64urlToBytes(c))).aud).toBe("https://fcm.googleapis.com");
    expect(header).toContain(`k=${pub}`);
  });

  it("posts an encrypted body with the push headers", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
    const d = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d!;
    const pub = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    let seen: RequestInit | undefined;
    const result = await sendWebPush(target, '{"title":"Toph"}', { publicKey: pub, privateKey: d, subject: "mailto:x@y.z" }, {
      fetchImpl: (async (_url: string, init: RequestInit) => {
        seen = init;
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch,
    });
    expect(result).toEqual({ ok: true, statusCode: 201 });
    const headers = seen!.headers as Record<string, string>;
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(headers.Authorization).toMatch(/^vapid t=/);
  });
});

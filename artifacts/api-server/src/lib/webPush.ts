/**
 * Web Push on WebCrypto + fetch (RFC 8291 aes128gcm, RFC 8292 VAPID).
 *
 * The `web-push` package needs Node's ECDH and https client. This does the
 * same job with `crypto.subtle` and `fetch`, so character notifications can
 * be sent from the Cloudflare Worker's cron as well as from Node.
 */

export type PushTarget = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type VapidKeys = {
  publicKey: string; // base64url, 65-byte uncompressed P-256 point
  privateKey: string; // base64url, 32-byte scalar
  subject: string; // mailto: or https: contact
};

export type SendResult = { ok: boolean; statusCode: number };

type Bytes = Uint8Array<ArrayBuffer>;

const enc = new TextEncoder();
const encode = (text: string): Bytes => new Uint8Array(enc.encode(text));

export function b64urlToBytes(value: string): Bytes {
  const clean = String(value).trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64url(bytes: Bytes): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** HKDF with a single output block (enough for every length used here). */
async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const prk = await hmac(salt, ikm);
  const okm = await hmac(prk, concat(info, new Uint8Array([1])));
  return okm.slice(0, length);
}

function jwkFromKeys(publicKey: Bytes, privateKey?: Bytes): JsonWebKey {
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error("Expected an uncompressed P-256 public key");
  return {
    kty: "EC",
    crv: "P-256",
    x: bytesToB64url(publicKey.slice(1, 33)),
    y: bytesToB64url(publicKey.slice(33, 65)),
    ...(privateKey ? { d: bytesToB64url(privateKey) } : {}),
    ext: true,
  };
}

/**
 * Encrypt one push message body (RFC 8291). `salt` and `senderKeys` are
 * injectable so the RFC's test vector can be reproduced.
 */
export async function encryptPayload(
  target: PushTarget,
  plaintext: Bytes,
  options: { salt?: Bytes; senderKeys?: { publicKey: Bytes; privateKey: Bytes } } = {},
): Promise<Bytes> {
  const uaPublic = b64urlToBytes(target.keys.p256dh);
  const authSecret = b64urlToBytes(target.keys.auth);
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));

  let asPrivate: CryptoKey;
  let asPublic: Bytes;
  if (options.senderKeys) {
    asPublic = options.senderKeys.publicKey;
    asPrivate = await crypto.subtle.importKey(
      "jwk",
      jwkFromKeys(asPublic, options.senderKeys.privateKey),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
  } else {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ])) as CryptoKeyPair;
    asPrivate = pair.privateKey;
    asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  }

  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asPrivate, 256),
  );

  const keyInfo = concat(encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encode("Content-Encoding: nonce\0"), 12);

  const record = concat(plaintext, new Uint8Array([2])); // single, final record
  const aes = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, record));

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, sealed);
}

/** VAPID JWT (ES256) for one push service origin. */
export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, now = Date.now()): Promise<string> {
  const audience = new URL(endpoint).origin;
  const header = bytesToB64url(encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = bytesToB64url(
    encode(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: vapid.subject })),
  );
  const key = await crypto.subtle.importKey(
    "jwk",
    jwkFromKeys(b64urlToBytes(vapid.publicKey), b64urlToBytes(vapid.privateKey)),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encode(`${header}.${claims}`)),
  );
  return `vapid t=${header}.${claims}.${bytesToB64url(signature)}, k=${vapid.publicKey.trim()}`;
}

export async function sendWebPush(
  target: PushTarget,
  payload: string,
  vapid: VapidKeys,
  options: { ttl?: number; fetchImpl?: typeof fetch } = {},
): Promise<SendResult> {
  const body = await encryptPayload(target, encode(payload));
  const response = await (options.fetchImpl ?? fetch)(target.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidAuthorization(target.endpoint, vapid),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(options.ttl ?? 60 * 60 * 12),
      Urgency: "normal",
    },
    body,
  });
  return { ok: response.status >= 200 && response.status < 300, statusCode: response.status };
}

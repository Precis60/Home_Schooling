// Web Push with Web Crypto only: VAPID (RFC 8292) and aes128gcm (RFC 8291).
const encoder = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
async function hkdf(salt: Uint8Array<ArrayBuffer>, secret: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

export type Vapid = { publicKey: string; privateJwk: JsonWebKey };

export async function createVapid(): Promise<Vapid> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  return {
    publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
    privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey),
  };
}

export async function encrypt(message: string, p256dh: string, auth: string): Promise<Uint8Array<ArrayBuffer>> {
  const theirRaw = fromBase64Url(p256dh);
  const theirKey = await crypto.subtle.importKey("raw", theirRaw, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const ourRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirKey }, pair.privateKey, 256));
  const secret = await hkdf(fromBase64Url(auth), shared, join(encoder.encode("WebPush: info\0"), theirRaw, ourRaw), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, secret, join(encoder.encode("Content-Encoding: aes128gcm\0")), 16), "AES-GCM", false, ["encrypt"]);
  const nonce = await hkdf(salt, secret, join(encoder.encode("Content-Encoding: nonce\0")), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, join(encoder.encode(message), new Uint8Array([2]))));
  const recordSize = new Uint8Array([0, 0, 16, 0]);
  return join(salt, recordSize, new Uint8Array([ourRaw.length]), ourRaw, body);
}

export async function authorization(endpoint: string, vapid: Vapid, subject: string): Promise<string> {
  const part = (value: unknown) => toBase64Url(encoder.encode(JSON.stringify(value)));
  const head = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: subject });
  const key = await crypto.subtle.importKey("jwk", vapid.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(head)));
  return "vapid t=" + head + "." + toBase64Url(signature) + ", k=" + vapid.publicKey;
}

// Only the browser makers' push services. The database enforces the same rule.
export function allowedEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && (url.hostname === "fcm.googleapis.com" || url.hostname === "updates.push.services.mozilla.com" ||
      url.hostname.endsWith(".push.apple.com") || url.hostname.endsWith(".notify.windows.com"));
  } catch { return false; }
}

export async function send(sub: { endpoint: string; p256dh: string; auth: string }, message: unknown, vapid: Vapid, subject: string): Promise<number> {
  if (!allowedEndpoint(sub.endpoint)) return 410;
  const response = await fetch(sub.endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: { "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "1800", Urgency: "high", Authorization: await authorization(sub.endpoint, vapid, subject) },
    body: await encrypt(JSON.stringify(message), sub.p256dh, sub.auth),
  });
  await response.body?.cancel();
  return response.status;
}

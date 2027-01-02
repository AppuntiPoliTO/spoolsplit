import type { PrintLogPayload } from "../types";

// Exact match with src-tauri/src/core/crypto.rs:
// Algorithm::Argon2id, Version::V0x13, m=65536 KiB, t=3 iterations, p=1 lane, 32-byte key.
const ARGON2_MEMORY_KIB = 65_536;
const ARGON2_ITERATIONS = 3;
const ARGON2_PARALLELISM = 1;
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const CANARY_MAGIC = "spoolsplit_canary";

interface CanaryPayload {
  v: number;
  magic: string;
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API (crypto.subtle) non disponibile in questo contesto");
  }
  return subtle;
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.trim();
  const bin = globalThis.atob(clean);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return globalThis.btoa(bin);
}

function toUtf8Buffer(text: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(text);
  const buf = new ArrayBuffer(encoded.byteLength);
  const copy = new Uint8Array(buf);
  copy.set(encoded);
  return copy;
}

export function buildLogAad(groupId: string, spoolId: string): Uint8Array<ArrayBuffer> {
  return toUtf8Buffer(`${groupId}:${spoolId}`);
}

export function buildCanaryAad(groupId: string): Uint8Array<ArrayBuffer> {
  return toUtf8Buffer(`${groupId}:canary`);
}

export async function deriveGroupKey(
  passphrase: string,
  kdfSaltB64: string,
): Promise<CryptoKey> {
  if (!passphrase.trim()) {
    throw new Error("La passphrase condivisa non può essere vuota");
  }
  const salt = base64ToBytes(kdfSaltB64);
  if (salt.byteLength < 8) {
    throw new Error("Salt KDF non valido");
  }

  const { argon2id } = await import("hash-wasm");
  const rawKey = await argon2id({
    password: new TextEncoder().encode(passphrase),
    salt,
    parallelism: ARGON2_PARALLELISM,
    iterations: ARGON2_ITERATIONS,
    memorySize: ARGON2_MEMORY_KIB,
    hashLength: KEY_BYTES,
    outputType: "binary",
  });

  const keyBuf = new ArrayBuffer(rawKey.byteLength);
  new Uint8Array(keyBuf).set(rawKey);
  rawKey.fill(0);

  return getSubtleCrypto().importKey(
    "raw",
    keyBuf,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

export async function exportRawKeyB64(key: CryptoKey): Promise<string> {
  const raw = await getSubtleCrypto().exportKey("raw", key);
  return bytesToBase64(new Uint8Array(raw));
}

export async function importRawKeyB64(keyB64: string): Promise<CryptoKey> {
  const bytes = base64ToBytes(keyB64);
  if (bytes.byteLength !== KEY_BYTES) {
    throw new Error("Lunghezza chiave salvata non valida");
  }
  return getSubtleCrypto().importKey(
    "raw",
    bytes,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

export async function createKeyCanary(
  key: CryptoKey,
  groupId: string,
): Promise<{ ciphertextB64: string; nonceB64: string }> {
  const nonceBuf = new ArrayBuffer(NONCE_BYTES);
  const nonce = new Uint8Array(nonceBuf);
  globalThis.crypto.getRandomValues(nonce);

  const payload: CanaryPayload = { v: 1, magic: CANARY_MAGIC };
  const plaintextBuf = toUtf8Buffer(JSON.stringify(payload));
  const aad = buildCanaryAad(groupId);

  const cipherBuf = await getSubtleCrypto().encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: aad,
      tagLength: 128,
    },
    key,
    plaintextBuf,
  );

  return {
    ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
    nonceB64: bytesToBase64(nonce),
  };
}

export async function verifyKeyCanary(
  key: CryptoKey,
  groupId: string,
  canaryB64: string,
  nonceB64: string,
): Promise<void> {
  const ciphertext = base64ToBytes(canaryB64);
  const nonce = base64ToBytes(nonceB64);
  if (nonce.byteLength !== NONCE_BYTES) {
    throw new Error("Nonce canary non valido");
  }

  const aad = buildCanaryAad(groupId);
  let parsed: CanaryPayload;
  try {
    const plaintextBuf = await getSubtleCrypto().decrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: aad,
        tagLength: 128,
      },
      key,
      ciphertext,
    );
    parsed = JSON.parse(new TextDecoder().decode(plaintextBuf)) as CanaryPayload;
  } catch {
    throw new Error("Passphrase errata: impossibile sbloccare questo gruppo.");
  }

  if (parsed.v !== 1 || parsed.magic !== CANARY_MAGIC) {
    throw new Error("Passphrase errata: verifica canary non riuscita.");
  }
}

export async function decryptLogPayload<T = PrintLogPayload>(
  key: CryptoKey,
  ciphertextB64: string,
  nonceB64: string,
  groupId: string,
  spoolId: string,
): Promise<T> {
  const ciphertext = base64ToBytes(ciphertextB64);
  const nonce = base64ToBytes(nonceB64);
  if (nonce.byteLength !== NONCE_BYTES) {
    throw new Error("Lunghezza nonce non valida");
  }

  const aad = buildLogAad(groupId, spoolId);
  const plaintextBuf = await getSubtleCrypto().decrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: aad,
      tagLength: 128,
    },
    key,
    ciphertext,
  );

  const jsonStr = new TextDecoder().decode(plaintextBuf);
  return JSON.parse(jsonStr) as T;
}

export async function encryptLogPayload(
  key: CryptoKey,
  payload: PrintLogPayload,
  groupId: string,
  spoolId: string,
): Promise<{ ciphertextB64: string; nonceB64: string }> {
  const nonceBuf = new ArrayBuffer(NONCE_BYTES);
  const nonce = new Uint8Array(nonceBuf);
  globalThis.crypto.getRandomValues(nonce);

  const plaintextBuf = toUtf8Buffer(JSON.stringify(payload));
  const aad = buildLogAad(groupId, spoolId);
  const cipherBuf = await getSubtleCrypto().encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: aad,
      tagLength: 128,
    },
    key,
    plaintextBuf,
  );

  return {
    ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
    nonceB64: bytesToBase64(nonce),
  };
}

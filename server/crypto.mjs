// Criptografia de produção (Camadas 3, 4 e 8):
// - Senhas com scrypt (parâmetros OWASP: N=16384, r=8, p=1, keylen=64) + timingSafeEqual
// - CPF criptografado em repouso com AES-256-GCM + índice cego HMAC-SHA256 para busca de unicidade
// - Tokens de sessão e CSRF com entropia criptográfica (randomBytes)

import "./env.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = path.resolve(process.cwd(), "data");
const SECRET_FILE = path.join(DATA_DIR, ".secret_key");

function normalizeAppSecretHex(raw) {
  return String(raw ?? "").trim().replace(/^["']|["']$/g, "").trim();
}

function loadMasterKey() {
  const fromEnv = normalizeAppSecretHex(process.env.APP_SECRET_HEX);
  if (fromEnv && /^[0-9a-fA-F]{64}$/.test(fromEnv)) {
    return Buffer.from(fromEnv, "hex");
  }
  if (process.env.VERCEL === "1") {
    throw Object.assign(
      new Error(
        "APP_SECRET_HEX (64 caracteres hexadecimais) é obrigatório na Vercel. Configure em Project Settings > Environment Variables."
      ),
      { status: 503, code: "APP_SECRET_NOT_CONFIGURED" }
    );
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(SECRET_FILE)) {
    const hex = normalizeAppSecretHex(fs.readFileSync(SECRET_FILE, "utf8"));
    if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, "hex");
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(SECRET_FILE, generated.toString("hex"), { mode: 0o600 });
  return generated;
}

let cachedKeys = null;
let cachedEnvHex = null;

function getKeys() {
  const currentHex = normalizeAppSecretHex(process.env.APP_SECRET_HEX);
  if (cachedKeys && cachedEnvHex === currentHex) {
    return cachedKeys;
  }
  const masterKey = loadMasterKey();
  cachedEnvHex = currentHex;
  cachedKeys = {
    encKey: crypto.createHmac("sha256", masterKey).update("tp:aes-256-gcm:v1").digest(),
    hmacKey: crypto.createHmac("sha256", masterKey).update("tp:blind-index:v1").digest(),
  };
  return cachedKeys;
}

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };
const DUMMY_HASH = (() => {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync("dummy-password-for-constant-time", salt, 64, SCRYPT_PARAMS);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
})();

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password), salt, 64, SCRYPT_PARAMS);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function verifyPassword(password, storedHash) {
  const target = storedHash && storedHash.startsWith("scrypt$") ? storedHash : DUMMY_HASH;
  const parts = target.split("$");
  if (parts.length !== 3) return false;
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  const actual = crypto.scryptSync(String(password), salt, expected.length, SCRYPT_PARAMS);
  const match = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  return Boolean(storedHash) && match;
}

export function blindIndex(value) {
  return crypto.createHmac("sha256", getKeys().hmacKey).update(String(value)).digest("hex");
}

export function encryptField(plainText) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKeys().encKey, iv);
  const enc = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("hex")}`;
}

export function decryptField(payload) {
  const [ver, ivHex, tagHex, encHex] = String(payload || "").split(":");
  if (ver !== "v1" || !ivHex || !tagHex || !encHex) throw new Error("Payload criptografado inválido.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", getKeys().encKey, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const dec = Buffer.concat([decipher.update(Buffer.from(encHex, "hex")), decipher.final()]);
  return dec.toString("utf8");
}

export function maskCpf(digits) {
  const d = String(digits).replace(/\D+/g, "");
  if (d.length !== 11) return "***.***.***-**";
  return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9, 11)}`;
}

export function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("hex");
}

export function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

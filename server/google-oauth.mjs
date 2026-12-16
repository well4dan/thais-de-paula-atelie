// Login com Google (Supabase Auth GoTrue PKCE S256 como modo principal + OAuth direto fallback).
// Mantém CSP estrita (sem scripts externos de terceiros no navegador) e vincula PKCE verifier/state em cookie HttpOnly cifrado.

import crypto from "node:crypto";
import { encryptField, decryptField } from "./crypto.mjs";
import { safeEqualStrings } from "./http-utils.mjs";

export const GOOGLE_OAUTH_COOKIE = "tp_google_oauth";
const isHttpsCookie = () => process.env.NODE_ENV === "production" || process.env.VERCEL === "1";

export function getSupabaseAuthConfig() {
  const url = String(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || ""
  )
    .trim()
    .replace(/\/+$/, "");
  const anonKey = String(
    process.env.SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      ""
  ).trim();
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

export function getGoogleAuthMode() {
  if (getSupabaseAuthConfig()) return "supabase";
  if (
    String(process.env.GOOGLE_CLIENT_ID || "").trim() &&
    String(process.env.GOOGLE_CLIENT_SECRET || "").trim()
  ) {
    return "google_direct";
  }
  return null;
}

export function isGoogleOAuthConfigured() {
  return getGoogleAuthMode() !== null;
}

export function sanitizeNextPath(raw) {
  const s = String(raw || "").trim();
  if (!s || !s.startsWith("/") || s.startsWith("//") || /[\r\n\0]/.test(s)) {
    return "/minha-conta.html";
  }
  return s;
}

export function resolveGoogleRedirectUri(req) {
  const explicit = String(process.env.GOOGLE_REDIRECT_URI || "").trim();
  if (explicit) return explicit;
  const appUrl = String(process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (appUrl) return `${appUrl}/api/v1/auth/google/callback`;

  const host = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "localhost:8080")
    .split(",")[0]
    .trim();
  const isLocal = /^localhost(?::|$)|^127\.0\.0\.1(?::|$)/i.test(host);
  const protoHeader = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const proto = protoHeader === "http" || protoHeader === "https" ? protoHeader : isLocal ? "http" : "https";
  return `${proto}://${host}/api/v1/auth/google/callback`;
}

function formatOAuthCookie(value, maxAgeSec = 600) {
  const secure = isHttpsCookie() ? "; Secure" : "";
  return `${GOOGLE_OAUTH_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/api/v1/auth/google; Max-Age=${maxAgeSec}${secure}`;
}

export function clearGoogleOAuthCookie() {
  const secure = isHttpsCookie() ? "; Secure" : "";
  return `${GOOGLE_OAUTH_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/v1/auth/google; Max-Age=0${secure}`;
}

export function buildGoogleAuthRedirect({ req, next = "/minha-conta.html" }) {
  const mode = getGoogleAuthMode();
  const redirectUri = resolveGoogleRedirectUri(req);
  const state = crypto.randomBytes(24).toString("base64url");
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

  const sealed = encryptField(
    JSON.stringify({
      mode,
      state,
      codeVerifier,
      next: sanitizeNextPath(next),
      exp: Date.now() + 10 * 60 * 1000,
    })
  );

  if (mode === "supabase") {
    const sb = getSupabaseAuthConfig();
    const authUrl = new URL(`${sb.url}/auth/v1/authorize`);
    authUrl.searchParams.set("provider", "google");
    authUrl.searchParams.set("redirect_to", redirectUri);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "s256");
    authUrl.searchParams.set("prompt", "select_account");

    return {
      mode,
      authUrl: authUrl.toString(),
      cookieHeader: formatOAuthCookie(sealed, 600),
      redirectUri,
    };
  }

  const clientId = String(process.env.GOOGLE_CLIENT_ID || "").trim();
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("prompt", "select_account");

  return {
    mode: "google_direct",
    authUrl: authUrl.toString(),
    cookieHeader: formatOAuthCookie(sealed, 600),
    redirectUri,
  };
}

export function verifyGoogleOAuthState({ rawCookie, queryState }) {
  if (!rawCookie) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(decryptField(rawCookie));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  if (!parsed.exp || Number(parsed.exp) <= Date.now()) return null;
  if (!parsed.codeVerifier) return null;

  const mode = parsed.mode === "supabase" ? "supabase" : "google_direct";
  if (mode === "google_direct") {
    if (!queryState || !safeEqualStrings(String(queryState), String(parsed.state || ""))) {
      return null;
    }
  }

  return {
    mode,
    codeVerifier: String(parsed.codeVerifier),
    next: sanitizeNextPath(parsed.next),
  };
}

function extractSupabaseGoogleProfile(userData) {
  const user = userData?.user || userData;
  const email = String(user?.email || "").trim().toLowerCase();
  if (!email) {
    throw new Error("Supabase Auth não retornou um e-mail válido.");
  }

  const identities = Array.isArray(user?.identities) ? user.identities : [];
  const googleIdentity = identities.find((id) => id?.provider === "google");
  const idData = googleIdentity?.identity_data || {};
  const meta = user?.user_metadata || {};

  const emailVerified =
    idData.email_verified === true ||
    meta.email_verified === true ||
    Boolean(user?.email_confirmed_at || user?.confirmed_at);
  if (!emailVerified) {
    throw new Error("Google/Supabase não confirmou um e-mail verificado válido.");
  }

  const googleSub = String(
    idData.sub || googleIdentity?.id || meta.sub || user?.id || ""
  ).trim();
  if (!googleSub) {
    throw new Error("Supabase Auth não retornou identificador do usuário Google.");
  }

  const rawAvatar = meta.avatar_url || meta.picture || idData.avatar_url || idData.picture;
  const avatarUrl =
    typeof rawAvatar === "string" && rawAvatar.startsWith("https://")
      ? rawAvatar.slice(0, 400)
      : null;

  const name = String(
    meta.full_name || meta.name || idData.full_name || idData.name || "Cliente Google"
  ).trim();

  return {
    googleSub,
    email,
    name,
    avatarUrl,
  };
}

async function exchangeSupabaseCodeForProfile({ code, codeVerifier }) {
  const sb = getSupabaseAuthConfig();
  if (!sb) {
    throw new Error("SUPABASE_URL e SUPABASE_ANON_KEY não configuradas.");
  }

  const tokCtrl = new AbortController();
  const tokTimer = setTimeout(() => tokCtrl.abort(), 10_000);
  let tokenData = null;
  try {
    const tokRes = await fetch(`${sb.url}/auth/v1/token?grant_type=pkce`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        apikey: sb.anonKey,
      },
      body: JSON.stringify({
        auth_code: String(code || ""),
        code_verifier: String(codeVerifier || ""),
      }),
      signal: tokCtrl.signal,
    });
    tokenData = await tokRes.json().catch(() => ({}));
    if (!tokRes.ok || !tokenData?.access_token) {
      const errMsg = tokenData?.error_description || tokenData?.msg || `HTTP ${tokRes.status}`;
      throw new Error(`Falha ao validar código PKCE no Supabase (${errMsg}).`);
    }
  } finally {
    clearTimeout(tokTimer);
  }

  if (tokenData.user?.email) {
    return extractSupabaseGoogleProfile(tokenData.user);
  }

  const userCtrl = new AbortController();
  const userTimer = setTimeout(() => userCtrl.abort(), 10_000);
  try {
    const userRes = await fetch(`${sb.url}/auth/v1/user`, {
      headers: {
        Accept: "application/json",
        apikey: sb.anonKey,
        Authorization: `Bearer ${tokenData.access_token}`,
      },
      signal: userCtrl.signal,
    });
    const userData = await userRes.json().catch(() => ({}));
    if (!userRes.ok || !userData?.email) {
      throw new Error(`Falha ao consultar usuário no Supabase (${userRes.status}).`);
    }
    return extractSupabaseGoogleProfile(userData);
  } finally {
    clearTimeout(userTimer);
  }
}

export async function exchangeGoogleCodeForProfile({ code, codeVerifier, redirectUri }) {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || "").trim();
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code: String(code || ""),
    code_verifier: String(codeVerifier || ""),
    redirect_uri: String(redirectUri || ""),
    grant_type: "authorization_code",
  });

  const tokCtrl = new AbortController();
  const tokTimer = setTimeout(() => tokCtrl.abort(), 10_000);
  let tokenData = null;
  try {
    const tokRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
      signal: tokCtrl.signal,
    });
    tokenData = await tokRes.json().catch(() => ({}));
    if (!tokRes.ok || !tokenData?.access_token) {
      throw new Error(`Falha ao validar código no Google (${tokRes.status}).`);
    }
  } finally {
    clearTimeout(tokTimer);
  }

  const infoCtrl = new AbortController();
  const infoTimer = setTimeout(() => infoCtrl.abort(), 10_000);
  try {
    const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${tokenData.access_token}`,
      },
      signal: infoCtrl.signal,
    });
    const info = await infoRes.json().catch(() => ({}));
    if (!infoRes.ok || !info?.sub || !info?.email || info.email_verified !== true) {
      throw new Error("Google não retornou um e-mail verificado válido.");
    }
    return {
      googleSub: String(info.sub),
      email: String(info.email).trim().toLowerCase(),
      name: String(info.name || info.given_name || "Cliente Google").trim(),
      avatarUrl: typeof info.picture === "string" && info.picture.startsWith("https://") ? info.picture.slice(0, 400) : null,
    };
  } finally {
    clearTimeout(infoTimer);
  }
}

export async function exchangeAuthCodeForProfile({ mode, code, codeVerifier, redirectUri }) {
  if (mode === "supabase") {
    return exchangeSupabaseCodeForProfile({ code, codeVerifier });
  }
  return exchangeGoogleCodeForProfile({ code, codeVerifier, redirectUri });
}

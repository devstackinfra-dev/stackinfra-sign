import { cookies } from "next/headers";

export function shouldUseSecureSessionCookie(): boolean {
  const appUrl = process.env.APP_URL ?? "";
  return process.env.NODE_ENV === "production" || appUrl.startsWith("https://");
}

export function getSessionCookieName(): string {
  return shouldUseSecureSessionCookie() ? "__Host-stacksign_session" : "stacksign_session";
}

export function buildSessionCookieOptions(expiresAt: Date) {
  return {
    httpOnly: true,
    secure: shouldUseSecureSessionCookie(),
    sameSite: "lax" as const,
    path: "/",
    expires: expiresAt,
  };
}

export function buildClearedSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: shouldUseSecureSessionCookie(),
    sameSite: "lax" as const,
    path: "/",
    maxAge: 0,
  };
}

export function getSessionTokenFromHeader(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const targetNames = new Set(["__Host-stacksign_session", "stacksign_session"]);

  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (targetNames.has(name) && val.length > 0) {
      return decodeURIComponent(val);
    }
  }
  return null;
}

export async function getSessionTokenFromNextCookies(): Promise<string | null> {
  const store = await cookies();
  return (
    store.get("__Host-stacksign_session")?.value ??
    store.get("stacksign_session")?.value ??
    null
  );
}

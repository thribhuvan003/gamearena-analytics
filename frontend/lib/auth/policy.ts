// policy.ts: the sign-in rules: when the local preview skips login, which verified emails are allowed, and whether Better Auth is fully configured.

// Every setting sign-in needs; if one is missing, the dashboard refuses to serve.
const REQUIRED = ["APP_BASE_URL", "BETTER_AUTH_SECRET", "AUTH_DATABASE_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "AUTH_ALLOWED_EMAILS"];

export function localPreview(): boolean {   // True only for npm run dev without AUTH_MODE=better-auth: no login, this machine only. Called by proxy.ts, access.ts and page.tsx
  return process.env.NODE_ENV === "development" && process.env.AUTH_MODE !== "better-auth";
}

export function approvedUser(user: { email?: string | null; emailVerified?: boolean }): boolean {   // True for a verified email on AUTH_ALLOWED_EMAILS (case and spaces ignored). Called by proxy.ts and access.ts
  const allowed = process.env.AUTH_ALLOWED_EMAILS?.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean) ?? [];
  return user.emailVerified === true && !!user.email && allowed.includes(user.email.toLowerCase());
}

export function authConfigured(): boolean {   // True when every required setting is set and the secret is long enough. Called by proxy.ts before it lets anything through
  return REQUIRED.every((name) => !!process.env[name]) && (process.env.BETTER_AUTH_SECRET?.length ?? 0) >= 32;
}

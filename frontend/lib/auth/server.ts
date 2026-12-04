// server.ts: Better Auth, Google only, with logins in their own database (AUTH_DATABASE_URL), apart from the telemetry.
// With BETTER_AUTH_API_KEY set, the dash() plugin also sends sign-in activity and audit logs to Better Auth Infrastructure
// (dash.better-auth.com); without it, nothing leaves this server.

import { dash } from "@better-auth/infra";
import { betterAuth } from "better-auth";
import { Pool } from "pg";

export const auth = betterAuth({
  appName: "GameArena",
  baseURL: process.env.APP_BASE_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: new Pool({ connectionString: process.env.AUTH_DATABASE_URL, max: 5 }),
  emailAndPassword: { enabled: false },
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      prompt: "select_account",   // always show Google's account chooser, so a denied user can pick another account
    },
  },
  plugins: process.env.BETTER_AUTH_API_KEY ? [dash()] : [],   // dash() reads BETTER_AUTH_API_KEY itself
});

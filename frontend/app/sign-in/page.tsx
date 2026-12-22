// sign-in/page.tsx: where proxy.ts sends signed-out visitors: one Google button; only allowed, verified emails get past it.

import SignInButton from "@/components/auth/SignInButton";

export default function SignInPage() {
  return (
    <main className="sign-in">
      <h1>Client Connections</h1>
      <p className="subtitle">Sign in with a Google account the GameArena team has approved.</p>
      <SignInButton />
    </main>
  );
}

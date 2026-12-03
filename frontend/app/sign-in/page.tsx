// sign-in/page.tsx: the sign-in page: one Google button; only allowed, verified emails get past it.

import SignInButton from "@/components/auth/SignInButton";

export default function SignInPage() {   // Shows the sign-in prompt. Called by Next.js on every visit to /sign-in; proxy.ts sends signed-out visitors here
  return (
    <main className="sign-in">
      <h1>Client Connections</h1>
      <p className="subtitle">Sign in with a Google account the GameArena team has approved.</p>
      <SignInButton />
    </main>
  );
}

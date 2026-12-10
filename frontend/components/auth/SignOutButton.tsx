"use client";
// SignOutButton.tsx: the header's Sign out button: ends the Better Auth session and goes to the sign-in page.

import { authClient } from "@/lib/auth/client";

export default function SignOutButton() {   // The button. Shown when sign-in is on. Client code because sign-out runs in the browser
  async function signOut() {   // Ends the session, then opens /sign-in even if the server call failed
    await authClient.signOut().catch(() => null);
    window.location.assign("/sign-in");
  }
  return <button type="button" className="sign-out" onClick={signOut}>Sign out</button>;
}

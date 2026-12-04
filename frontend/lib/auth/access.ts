// access.ts: the server-side check before any database read: signed in with an allowed email, unless running the local preview.

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { approvedUser, localPreview } from "./policy";

export async function requireDashboardAccess(): Promise<void> {   // Stops the request unless local preview or an allowed user; the second check behind proxy.ts. Called by app/page.tsx
  if (localPreview()) return;
  const { auth } = await import("./server");   // loaded only when sign-in is on, so the local preview never opens the login database
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  if (!approvedUser(session.user)) throw new Error("Dashboard access denied");
}

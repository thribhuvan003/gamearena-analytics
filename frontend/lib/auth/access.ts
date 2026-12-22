// access.ts: the server-side check before any database read, the second one behind proxy.ts: an allowed email, or the local preview.

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { approvedUser, localPreview } from "./policy";

export async function requireDashboardAccess(): Promise<void> {
  if (localPreview()) return;
  const { auth } = await import("./server");   // loaded only when sign-in is on, so the local preview never opens the login database
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  if (!approvedUser(session.user)) throw new Error("Dashboard access denied");
}

// AutoRefresh.tsx: reloads the dashboard's numbers from the database every 5 min while the tab is visible. Used by app/page.tsx.

"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function AutoRefresh() {   // Refreshes the server data every 5 min and on returning to the tab; does nothing while the tab is hidden. Called by Home in app/page.tsx
  const router = useRouter();

  useEffect(() => {
    const refresh = () => { if (!document.hidden) router.refresh(); };   // A hidden tab runs no dashboard queries
    const timer = window.setInterval(refresh, 5 * 60_000);
    document.addEventListener("visibilitychange", refresh);   // back on the tab: fresh numbers at once
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router]);

  return null;
}

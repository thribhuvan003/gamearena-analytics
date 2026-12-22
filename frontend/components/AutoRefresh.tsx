// AutoRefresh.tsx: reloads the page's numbers every 5 min and on returning to the tab; nothing while the tab is hidden.

"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function AutoRefresh() {
  const router = useRouter();

  useEffect(() => {
    const refresh = () => { if (!document.hidden) router.refresh(); };   // A hidden tab runs no dashboard queries
    const timer = window.setInterval(refresh, 5 * 60_000);
    document.addEventListener("visibilitychange", refresh);   // back on the tab: fresh numbers at once
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router]);

  return null;
}

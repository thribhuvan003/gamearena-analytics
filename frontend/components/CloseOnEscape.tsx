"use client";
// CloseOnEscape.tsx: closes the side sheet with the Escape key, going to href (the page without the sheet).

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export default function CloseOnEscape({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") router.push(href, { scroll: false });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [href, router]);
  return null;
}

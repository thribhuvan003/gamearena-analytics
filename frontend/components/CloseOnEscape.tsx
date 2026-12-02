"use client";
// CloseOnEscape.tsx: closes the side sheet with the Escape key. Used by Sheet.tsx.

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export default function CloseOnEscape({ href }: { href: string }) {   // Listens for Escape while the sheet is open and goes to href (the page without the sheet). Rendered by Sheet
  const router = useRouter();
  useEffect(() => {   // Adds the key listener when the sheet opens; removes it when it closes. Run by React
    const onKey = (event: KeyboardEvent) => {   // Navigates on Escape. Called by the browser on each key press
      if (event.key === "Escape") router.push(href, { scroll: false });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [href, router]);
  return null;
}

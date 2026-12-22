"use client";
// ScrollTo.tsx: scrolls the element with this id into view once it is on the page (the timeline's first error).

import { useEffect } from "react";

export default function ScrollTo({ id }: { id: string }) {
  useEffect(() => { document.getElementById(id)?.scrollIntoView({ block: "start" }); }, [id]);
  return null;
}

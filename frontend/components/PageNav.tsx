// PageNav.tsx: the links between the dashboard's pages, with the current page marked. Used by app/page.tsx and app/summary/page.tsx.

import Link from "next/link";
import type { Range } from "@backend/queries";

const PAGES = [{ href: "/", title: "Connections" }, { href: "/summary", title: "Summary" }];

export default function PageNav({ current, range }: { current: string; range: Range }) {   // The nav row above the page title; the chosen dates stay. Called by the two pages
  const query = { ...(range.from && { from: range.from }), ...(range.to && { to: range.to }) };
  return (
    <nav className="page-nav">
      {PAGES.map((page) => page.href === current
        ? <span key={page.href} aria-current="page">{page.title}</span>
        : <Link key={page.href} href={{ pathname: page.href, query }}>{page.title}</Link>)}
    </nav>
  );
}

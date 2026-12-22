// PageNav.tsx: the links between the dashboard's pages, current page marked; the chosen dates and organization carry over.

import Link from "next/link";
import type { Range } from "@backend/queries";

const PAGES = [{ href: "/", title: "Connections" }, { href: "/summary", title: "Summary" }, { href: "/stats", title: "Stats" }, { href: "/clients", title: "Clients" }];

export default function PageNav({ current, range }: { current: string; range: Range }) {
  const query = { ...(range.from && { from: range.from }), ...(range.to && { to: range.to }), ...(range.org && { org: range.org }) };
  return (
    <nav className="page-nav" aria-label="Pages">
      <strong>GameArena</strong>
      {PAGES.map((page) => page.href === current
        ? <span key={page.href} aria-current="page">{page.title}</span>
        : <Link key={page.href} href={{ pathname: page.href, query }}>{page.title}</Link>)}
    </nav>
  );
}

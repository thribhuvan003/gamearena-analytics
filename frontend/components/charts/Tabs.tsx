"use client";
// Tabs.tsx: tabs on a summary card, each with its own content, as buttons or as a dropdown. Switching stays on the page. Used by the summary cards.

import { useState, type ReactNode } from "react";

type Tab = { name: string; content: ReactNode };

export default function Tabs({ tabs, menu }: { tabs: Tab[]; menu?: string }) {   // The buttons, or a dropdown with the label menu, and the open tab's content. Called by the summary cards
  const [open, setOpen] = useState(tabs[0].name);
  const tab = tabs.find((each) => each.name === open) ?? tabs[0];   // the open tab can disappear when the dates change
  return (
    <>
      {menu ? (
        <label className="menu">{menu}
          <select value={tab.name} onChange={(event) => setOpen(event.target.value)}>{tabs.map(({ name }) => <option key={name}>{name}</option>)}</select>
        </label>
      ) : (
        <div className="tabs" role="group">
          {tabs.map(({ name }) => (
            <button key={name} type="button" aria-pressed={name === tab.name} className={name === tab.name ? "tab on" : "tab"} onClick={() => setOpen(name)}>{name}</button>
          ))}
        </div>
      )}
      {tab.content}
    </>
  );
}

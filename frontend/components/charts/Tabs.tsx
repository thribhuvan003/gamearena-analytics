"use client";
// Tabs.tsx: tabs on a card, each with its own content, as buttons or as a dropdown. Switching stays on the page.

import { useState, type ReactNode } from "react";

type Tab = { name: string; content: ReactNode };

export default function Tabs({ tabs, menu }: { tabs: Tab[]; menu?: string }) {   // menu = show a dropdown with this label instead of buttons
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

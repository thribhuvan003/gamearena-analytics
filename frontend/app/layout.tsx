// layout.tsx: the HTML frame around the page (title, styles). Next.js wraps app/page.tsx in it.

import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Client Connections",
  description: "Client connection outcomes and errors, read directly from the telemetry database",
};

export default function RootLayout({ children }: { children: ReactNode }) {   // Wraps every page in <html> and <body>. Called by Next.js
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

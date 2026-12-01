// next.config.ts: Next.js settings for frontend/; lets it import ../backend and keeps pg a server-only Node package.

import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: { root: path.join(__dirname, "..") },   // the repo root, so frontend/ can import backend/queries.ts
  serverExternalPackages: ["pg"],
  agentRules: false,                                 // stops `next dev` from writing an AGENTS.md into the project
};

export default nextConfig;

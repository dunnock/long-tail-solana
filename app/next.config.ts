import type { NextConfig } from "next";

// The UI is client-rendered from static JSON (public/data) and devnet RPC; no Cache Components needed.
// NEXT_PUBLIC_STATIC=1 builds a static site (GitHub Pages) into out/, under NEXT_PUBLIC_BASE_PATH;
// scripts/build-pages.sh drops the server-only API route for that build.
const isStatic = process.env.NEXT_PUBLIC_STATIC === "1";
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || undefined;

const nextConfig: NextConfig = isStatic
  ? { output: "export", distDir: "out", basePath, trailingSlash: true, images: { unoptimized: true } }
  : {};

export default nextConfig;

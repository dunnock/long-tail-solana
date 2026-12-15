// Static build (GitHub Pages): NEXT_PUBLIC_STATIC=1, served under NEXT_PUBLIC_BASE_PATH (e.g. /long-tail-solana).
// Static files fetched by the client need the base path; next/link and router.push add it themselves.
/** true in the static export: no server, so no live recompute (POST /api/vol) */
export const STATIC = process.env.NEXT_PUBLIC_STATIC === "1";
// next.config.ts applies basePath only to the static build; match it
export const BASE_PATH = STATIC ? (process.env.NEXT_PUBLIC_BASE_PATH ?? "") : "";
export const asset = (p: string) => BASE_PATH + p;

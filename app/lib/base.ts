// Static build (GitHub Pages): NEXT_PUBLIC_STATIC=1, served under NEXT_PUBLIC_BASE_PATH (e.g. /long-tail-solana).
// Static files fetched by the client need the base path; next/link and router.push add it themselves.
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
/** true in the static export: no server, so no live recompute (POST /api/vol) */
export const STATIC = process.env.NEXT_PUBLIC_STATIC === "1";
export const asset = (p: string) => BASE_PATH + p;

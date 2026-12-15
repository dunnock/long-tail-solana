// Static build only: copied over app/pool/[address]/page.tsx by scripts/build-pages.sh.
import { readdir } from "node:fs/promises";
import path from "node:path";
import PoolClient from "@/app/pool/[address]/PoolClient";

// Pre-render every published pool; other addresses are 404 on the static site.
export const dynamicParams = false;

export async function generateStaticParams() {
  const files = await readdir(path.join(process.cwd(), "public", "data", "pools"));
  return files.filter((f) => f.endsWith(".json")).map((f) => ({ address: f.slice(0, -5) }));
}

export default async function PoolPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return <PoolClient address={address} />;
}

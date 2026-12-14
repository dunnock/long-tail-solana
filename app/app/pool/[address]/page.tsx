import { readdir } from "node:fs/promises";
import path from "node:path";
import PoolClient from "./PoolClient";

// Pre-render every published pool (needed by the static export; the server build also serves other addresses).
export async function generateStaticParams() {
  const files = await readdir(path.join(process.cwd(), "public", "data", "pools"));
  return files.filter((f) => f.endsWith(".json")).map((f) => ({ address: f.slice(0, -5) }));
}

export default async function PoolPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return <PoolClient address={address} />;
}

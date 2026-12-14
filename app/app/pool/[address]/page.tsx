import PoolClient from "./PoolClient";

// Server build: rendered per request, so any Solana address works (live recompute for unknown pools)
// and nothing is cached per address. The static build (scripts/build-pages.sh) swaps in
// scripts/pages/pool-page.tsx, which pre-renders the published pools.
export default async function PoolPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return <PoolClient address={address} />;
}

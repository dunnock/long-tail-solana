"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Snapshot, PoolRec } from "@/lib/types";
import { pct, usd, ago } from "@/lib/format";
import { CRITICAL } from "@/lib/risk";
import { Flags, Tier } from "@/components/Flags";

type Filter = "real" | "lendable" | "flagged" | "all";
type SortKey = "reserve" | "sigma" | "haircut" | "tier";

const isPhantom = (p: PoolRec) => p.flags.phantom_reserve || p.flags.wash_volume;

export default function Home() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [calib, setCalib] = useState<{ horizons: Record<string, { picked_model: string; k99_design: number; holdout: { models: Record<string, { hit95: number; hit99_k99?: number; bias_ratio: number }> } }> } | null>(null);
  const [filter, setFilter] = useState<Filter>("real");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("reserve");
  const router = useRouter();

  useEffect(() => {
    fetch("/data/snapshot.json").then((r) => r.json()).then(setSnap);
    fetch("/data/calibration.json").then((r) => r.json()).then(setCalib);
  }, []);

  const stats = useMemo(() => {
    if (!snap) return null;
    const ps = snap.pools;
    const phantom = ps.filter(isPhantom).length;
    const real = ps.filter((p) => !isPhantom(p));
    const crit = real.filter((p) => Object.entries(p.flags).some(([k, v]) => v && CRITICAL.has(k))).length;
    const lendable = ps.filter((p) => p.tier !== "D").length;
    return { n: ps.length, phantom, real: real.length, crit, lendable };
  }, [snap]);

  const rows = useMemo(() => {
    if (!snap) return [];
    let ps = snap.pools;
    if (filter === "real") ps = ps.filter((p) => !isPhantom(p));
    if (filter === "lendable") ps = ps.filter((p) => p.tier !== "D");
    if (filter === "flagged") ps = ps.filter(isPhantom);
    const s = q.trim().toLowerCase();
    if (s) ps = ps.filter((p) => p.symbol.toLowerCase().includes(s) || p.name.toLowerCase().includes(s) || p.pool.toLowerCase() === s || p.base_mint.toLowerCase() === s);
    const key = (p: PoolRec) =>
      sort === "reserve" ? -p.risk.reserve_usd : sort === "sigma" ? -(p.sigma["24h"] ?? 0) : sort === "haircut" ? (p.haircut ?? 1) : "ABCD".indexOf(p.tier);
    return [...ps].sort((a, b) => key(a) - key(b));
  }, [snap, filter, q, sort]);

  const h24 = calib?.horizons?.["24h"];
  const pick = h24?.picked_model ?? "ewma";

  return (
    <>
      <h1>Volatility &amp; risk oracle for long-tail Solana pools</h1>
      <p className="lead">
        Pyth and Switchboard price the majors. Lending markets, perps, launchpads and LP tools also need to know how
        far a long-tail token can move in a day, how much liquidity is really behind it, and whether the pool is
        real at all. Long Tail turns CoinGecko onchain data into calibrated volatility forecasts, risk flags and
        collateral haircuts, and publishes them to a Solana program that other programs can read.
      </p>

      <div className="grid g4">
        <div className="panel stat"><div className="v">{stats?.n ?? "…"}</div><div className="l">pools tracked (older than 45 days, reserve ≥ $100k, plus curated)</div></div>
        <div className="panel stat"><div className="v bad">{stats?.phantom ?? "…"}</div><div className="l">phantom / wash pools: the reserve or volume CoinGecko lists is not real liquidity</div></div>
        <div className="panel stat"><div className="v good">{stats?.lendable ?? "…"}</div><div className="l">pools in tiers A–C (acceptable as collateral with the haircut shown)</div></div>
        <div className="panel stat">
          <div className="v">{h24 ? pct(h24.holdout.models[pick].hit95, 1) : "…"}</div>
          <div className="l">of 24h moves fell inside the ±1.96σ band out of sample (target 95%). <a href="/calibration">Calibration →</a></div>
        </div>
      </div>

      <div className="filters">
        {(["real", "lendable", "flagged", "all"] as Filter[]).map((f) => (
          <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
            {f === "real" ? "Real pools" : f === "lendable" ? "Tier A–C" : f === "flagged" ? "Phantom / wash" : "All"}
          </button>
        ))}
        <span className="spacer" />
        <select className="in" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="reserve">Sort: reserve</option>
          <option value="sigma">Sort: σ 24h</option>
          <option value="haircut">Sort: haircut</option>
          <option value="tier">Sort: tier</option>
        </select>
        <input className="search" placeholder="Search symbol, pool or mint" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="panel tablewrap" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>
              <th>Tier</th><th>Pool</th><th>DEX</th>
              <th className="num">σ 1h</th><th className="num">σ 24h</th><th className="num">σ 7d</th>
              <th className="num">Haircut @$10k</th><th className="num">Reserve</th><th className="num">Vol 24h</th><th>Flags</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 300).map((p) => (
              <tr key={p.pool} className="row" onClick={() => router.push(`/pool/${p.pool}`)}>
                <td><Tier t={p.tier} /></td>
                <td><b>{p.symbol}</b> <span className="muted small">{p.name}</span></td>
                <td className="muted">{p.dex}</td>
                <td className="num">{pct(p.sigma["1h"], 2)}</td>
                <td className="num">{pct(p.sigma["24h"])}</td>
                <td className="num">{pct(p.sigma["7d"])}</td>
                <td className="num">{pct(p.haircut, 0)}</td>
                <td className="num">{usd(p.risk.reserve_usd)}</td>
                <td className="num">{usd(p.risk.volume_24h_usd)}</td>
                <td><Flags flags={p.flags} max={3} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!snap && <div className="muted" style={{ padding: 16 }}>Loading…</div>}
      </div>
      <p className="muted small">
        σ = forecast standard deviation of the log price change over the horizon (not annualised), model picked on the
        design period ({pick}). Haircut = 99% downside move over 24h (k99 = {h24?.k99_design.toFixed(2) ?? "…"}σ, calibrated out of
        sample) + price impact of selling $10k into the pool. Snapshot {snap ? ago(snap.generated_at) : "…"}.
      </p>
    </>
  );
}

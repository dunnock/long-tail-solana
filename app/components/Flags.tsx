import { CRITICAL, FLAG_LABEL } from "@/lib/risk";

export function Tier({ t, big }: { t: string; big?: boolean }) {
  return <span className={`tier ${t}${big ? " big" : ""}`} title={TIER_TEXT[t]}>{t}</span>;
}

export const TIER_TEXT: Record<string, string> = {
  A: "A: σ24h < 5% and reserve ≥ $1M, no critical flag",
  B: "B: σ24h < 10%, reserve ≥ $250k, not concentrated",
  C: "C: σ24h < 25%, reserve ≥ $50k",
  D: "D: critical flag, or too volatile / too thin: do not accept as collateral",
};

export function Flags({ flags, max = 4 }: { flags: Record<string, boolean>; max?: number }) {
  const on = Object.entries(flags).filter(([, v]) => v).map(([k]) => k)
    .sort((a, b) => Number(CRITICAL.has(b)) - Number(CRITICAL.has(a)));
  if (!on.length) return <span className="chip ok">clean</span>;
  return (
    <>
      {on.slice(0, max).map((k) => (
        <span key={k} className={`chip ${CRITICAL.has(k) ? "crit" : "warn"}`}>{FLAG_LABEL[k] ?? k}</span>
      ))}
      {on.length > max && <span className="chip">+{on.length - max}</span>}
    </>
  );
}

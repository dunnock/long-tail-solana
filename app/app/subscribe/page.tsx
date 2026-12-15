"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { LAMPORTS_PER_SOL, Transaction } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { fetchConfig, subscribeIx, subPda, configPda, type ConfigAcc } from "@/lib/oracle";
import { CLUSTER, explorer, PROGRAM_ID } from "@/lib/config";
import { useSubscription } from "@/components/useSubscription";
import SubscriptionLookup from "@/components/SubscriptionLookup";
import { asset, STATIC } from "@/lib/base";

const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false },
);

export default function Subscribe() {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const { sub, active, refresh } = useSubscription();
  const [cfg, setCfg] = useState<ConfigAcc | null | undefined>(undefined);
  const [cfgReadFailed, setCfgReadFailed] = useState(false);
  const [cfgReload, setCfgReload] = useState(0);
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  const [sig, setSig] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchConfig(connection).then((value) => {
      if (!cancelled) { setCfg(value); setCfgReadFailed(false); }
    }).catch(() => {
      // An RPC or decoding failure cannot establish that the account is absent.
      if (!cancelled) { setCfg(undefined); setCfgReadFailed(true); }
    });
    return () => { cancelled = true; };
  }, [connection, cfgReload]);

  function retryConfig() {
    setCfg(undefined);
    setCfgReadFailed(false);
    setCfgReload((n) => n + 1);
  }
  // "" while pre-rendering and hydrating, the real origin after: no hydration mismatch
  const origin = useSyncExternalStore(() => () => {}, () => window.location.origin, () => "");
  const cost = cfg ? (cfg.pricePerDay * days) / LAMPORTS_PER_SOL : null;

  async function pay() {
    if (!publicKey) return;
    setBusy(true); setErr(null); setSig(null);
    try {
      const tx = new Transaction().add(subscribeIx(publicKey, days));
      const s = await sendTransaction(tx, connection);
      const bh = await connection.getLatestBlockhash();
      await connection.confirmTransaction({ signature: s, ...bh }, "confirmed");
      setSig(s);
      refresh();
      setCfg(await fetchConfig(connection));
    } catch (e) {
      setErr((e as Error).message);
    } finally { setBusy(false); }
  }

  return (
    <>
      <h1>Subscribe with SOL</h1>
      <p className="lead">
        One subscription covers all supported feeds for your wallet or AMM for the number of days purchased.
        The Subscribe button requests a signed transaction that pays and activates access together.
        Sending SOL directly to the treasury does not activate a subscription.
      </p>

      <div className="grid g2">
        <div className="panel" id="wallet" style={{ scrollMarginTop: 76 }}>
          <div className="row-flex" style={{ justifyContent: "space-between" }}>
            <h3>Your subscription ({CLUSTER})</h3>
            <WalletMultiButton />
          </div>
          {!publicKey && <p className="muted">
            Connect a wallet to subscribe or extend on {CLUSTER}. To view an address or check a subscription, use the public lookup below.
          </p>}
          {publicKey && (
            <>
              <div className="kv">
                <span className="k">Status</span><span className={`v ${active ? "good" : "muted"}`}>{active ? "active" : sub ? "expired" : "none"}</span>
                <span className="k">Expires</span><span className="v">{sub ? new Date(sub.expiresAt * 1000).toUTCString() : "–"}</span>
                <span className="k">Total paid</span><span className="v">{sub ? `${sub.totalPaid / LAMPORTS_PER_SOL} SOL` : "–"}</span>
                <span className="k">PDA</span><span className="v"><a href={explorer("address", subPda(publicKey).toBase58())} target="_blank" rel="noreferrer">{subPda(publicKey).toBase58().slice(0, 12)}…</a></span>
              </div>
              <div className="row-flex mt">
                <select className="in" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  {[1, 7, 30, 90].map((d) => <option key={d} value={d}>{d} day{d > 1 ? "s" : ""}</option>)}
                </select>
                <button className="btn" disabled={busy || !cfg} onClick={pay}>
                  {busy ? "Confirming…" : `${active ? "Extend" : "Subscribe"} for ${cost ?? "…"} SOL`}
                </button>
              </div>
              {sig && <p className="small good">Confirmed: <a href={explorer("tx", sig)} target="_blank" rel="noreferrer">{sig.slice(0, 20)}…</a></p>}
              {err && <p className="small bad">{err}</p>}
            </>
          )}
          {cfgReadFailed && (
            <p className="small amber" role="alert">
              Could not read the program configuration on {CLUSTER}. The request failed; this does not mean the program is missing.{" "}
              <button className="btn ghost sm" onClick={retryConfig}>Retry connection</button>
            </p>
          )}
          {cfg === null && (
            <p className="small bad" role="alert">
              No configuration account found on {CLUSTER}. Check the program address and cluster.{" "}
              <button className="btn ghost sm" onClick={retryConfig}>Check again</button>
            </p>
          )}
          {cfg === undefined && !cfgReadFailed && <p className="small muted" role="status">Checking configuration on {CLUSTER}…</p>}
        </div>
        <div className="panel">
          <h3>Subscription program</h3>
          <p className="muted small">These public addresses are visible without connecting a wallet.</p>
          <div className="kv">
            <span className="k">Program</span><span className="v"><a href={explorer("address", PROGRAM_ID)} target="_blank" rel="noreferrer">{PROGRAM_ID}</a></span>
            <span className="k">Treasury (config PDA)</span><span className="v"><a href={explorer("address", configPda().toBase58())} target="_blank" rel="noreferrer">{configPda().toBase58()}</a></span>
            <span className="k">Price</span><span className="v">{cfg ? `${cfg.pricePerDay / LAMPORTS_PER_SOL} SOL / day` : "–"}</span>
            <span className="k">Days sold</span><span className="v">{cfg?.totalDaysSold ?? "–"}</span>
            <span className="k">Treasury balance</span><span className="v">{cfg ? `${(cfg.lamports / LAMPORTS_PER_SOL).toFixed(4)} SOL` : "–"}</span>
            <span className="k">Feeds published</span><span className="v">{cfg?.feeds ?? "–"}</span>
          </div>
        </div>
      </div>

      <SubscriptionLookup />

      <details className="panel mt">
        <summary>Subscribe from the terminal with a Solana CLI keypair</summary>
        <p className="muted small">
          From this repository, use the subscription helper with your existing Solana CLI keypair.
          The payer needs devnet SOL for the subscription, transaction fees and account creation.
          No browser wallet connection is required.
        </p>
        <pre className="code">{`cd app
DAYS=7 \\
KEYPAIR="$HOME/.config/solana/id.json" \\
NEXT_PUBLIC_RPC_URL=https://api.devnet.solana.com \\
npm run subscribe`}</pre>
        <p className="muted small">
          This sends the program&apos;s <code>subscribe(7)</code> instruction and prints the transaction signature
          and expiry. It uses the project helper, not <code>solana transfer</code>; a plain transfer does not activate access.
        </p>
      </details>

      <div className="panel mt">
        <h3>What a subscription unlocks</h3>
        <ul className="muted" style={{ lineHeight: 1.7, marginTop: 0 }}>
          <li><b>Free:</b> the published snapshot (this site), the onchain VolFeed accounts (any program can read them), the calibration report.</li>
          <li><b>Subscribers:</b> volatility-scaled AMM ranges for published, fresh pool feeds, plus live recompute for <i>any</i> supported Solana pool address over the API from fresh CoinGecko data. Access is for the purchased duration, with no per-feed subscription.</li>
        </ul>
        {STATIC && <p className="muted small">
          Subscribing, renewing and checking status work directly from this static site through your wallet and Solana.
          Only the subscribers&apos; live recompute API requires the server deployment; GitHub Pages serves the published snapshot.
        </p>}
        <h3 className="mt">API</h3>
        <pre className="code">{STATIC ? `# this static site: the published record for a tracked pool, as a file
curl ${origin}${asset("/api/vol/<pool>.json")}

# subscribers' live recompute (any pool) runs on the server build (npm run start):
#   POST /api/vol/<pool> with {"wallet","ts","signature"}, see app/scripts/api-client.ts` : `# public: the published record for a tracked pool
curl ${origin}/api/vol/<pool>

# subscribers: sign "Long Tail API\\npool:<pool>\\nts:<unix>" with your wallet (ed25519), then
curl -X POST ${origin}/api/vol/<pool> \\
  -H 'content-type: application/json' \\
  -d '{"wallet":"<base58 pubkey>","ts":<unix>,"signature":"<base58 sig>"}'
# 401 bad signature / stale ts · 402 no active Subscription PDA · 200 JSON with sigma, haircut, tier, flags`}</pre>
        <p className="muted small">A ready-made client is in <code>app/scripts/api-client.ts</code> (signs with a keypair file).</p>
      </div>
    </>
  );
}

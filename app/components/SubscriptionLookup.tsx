"use client";
import { useState, type FormEvent } from "react";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import { CLUSTER, explorer } from "@/lib/config";
import { fetchSubscription, subPda, type SubAcc } from "@/lib/oracle";

type Lookup = {
  owner: string;
  address: string;
} & ({ status: "loading" | "error" } | { status: "loaded"; sub: SubAcc | null; active: boolean });

export default function SubscriptionLookup() {
  const { connection } = useConnection();
  const [input, setInput] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [result, setResult] = useState<Lookup | null>(null);
  const loading = result?.status === "loading";

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let owner: PublicKey;
    try {
      owner = new PublicKey(input.trim());
    } catch {
      setInvalid(true);
      setResult(null);
      return;
    }
    setInvalid(false);
    const identity = { owner: owner.toBase58(), address: subPda(owner).toBase58() };
    setResult({ ...identity, status: "loading" });
    try {
      const sub = await fetchSubscription(owner, connection);
      setResult({ ...identity, status: "loaded", sub, active: !!sub && sub.expiresAt > Date.now() / 1000 });
    } catch {
      setResult({ ...identity, status: "error" });
    }
  }

  const sub = result?.status === "loaded" ? result.sub : null;
  const active = result?.status === "loaded" && result.active;

  return (
    <section className="panel mt" aria-labelledby="subscription-lookup-title">
      <h2 id="subscription-lookup-title">Check a subscription without connecting</h2>
      <p className="muted small">
        Each wallet or AMM has its own subscription address. Enter its public address to view the account on {CLUSTER}.
        No wallet connection or signature is needed to look it up.
      </p>
      <form onSubmit={check}>
        <label htmlFor="subscription-owner">Wallet or AMM public address</label>
        <div className="row-flex mt">
          <input id="subscription-owner" className="in" style={{ flex: "1 1 280px", minWidth: 0 }}
            value={input} onChange={(event) => { setInput(event.target.value); setInvalid(false); setResult(null); }}
            disabled={loading} autoComplete="off" spellCheck={false} required
            aria-invalid={invalid} aria-describedby={invalid ? "subscription-owner-error" : undefined}
            placeholder="Enter a Solana public address" />
          <button className="btn" disabled={loading || !input.trim()} type="submit">
            {loading ? "Checking…" : "Check subscription"}
          </button>
        </div>
        {invalid && <p id="subscription-owner-error" className="small bad" role="alert">Enter a valid Solana public address.</p>}
      </form>
      {result && (
        <div className="mt" aria-live="polite" aria-busy={loading}>
          <div className="kv">
            <span className="k">Wallet / AMM</span><span className="v">{result.owner}</span>
            <span className="k">Subscription address</span>
            <span className="v"><a href={explorer("address", result.address)} target="_blank" rel="noreferrer">{result.address}</a></span>
            {result.status === "loaded" && <>
              <span className="k">Status</span><span className={`v ${active ? "good" : "muted"}`}>{active ? "active" : sub ? "expired" : "not created yet"}</span>
              {sub && <>
                <span className="k">Expires</span><span className="v">{new Date(sub.expiresAt * 1000).toUTCString()}</span>
                <span className="k">Total paid</span><span className="v">{sub.totalPaid / LAMPORTS_PER_SOL} SOL</span>
              </>}
            </>}
          </div>
          {loading && <p className="small muted" role="status">Checking subscription on {CLUSTER}…</p>}
          {result.status === "loaded" && !sub && <p className="small muted">
            This is the address the subscription will use. The account is created when this wallet or AMM is first subscribed;
            Explorer will show no account until then.
          </p>}
          {result.status === "error" && <p className="small amber" role="alert">
            Could not read the subscription on {CLUSTER}. Its status is unknown; try the lookup again.
          </p>}
        </div>
      )}
    </section>
  );
}

"use client";
import { useCallback, useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { fetchSubscription, type SubAcc } from "@/lib/oracle";

type State = { sub: SubAcc | null; active: boolean };

export function useSubscription() {
  const { publicKey } = useWallet();
  const { connection } = useConnection();
  const [state, setState] = useState<State>({ sub: null, active: false });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const sub = publicKey ? await fetchSubscription(publicKey, connection).catch(() => null) : null;
      if (!cancelled) setState({ sub, active: !!sub && sub.expiresAt > Date.now() / 1000 });
    })();
    return () => { cancelled = true; };
  }, [publicKey, connection, tick]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, refresh };
}

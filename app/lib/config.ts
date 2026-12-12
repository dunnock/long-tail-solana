import idl from "./idl/vol_oracle.json";

export const PROGRAM_ID = (process.env.NEXT_PUBLIC_PROGRAM_ID || idl.address) as string;
export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com";
export const CLUSTER = process.env.NEXT_PUBLIC_CLUSTER || "devnet";
export const explorer = (kind: "address" | "tx", id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=${CLUSTER}`;

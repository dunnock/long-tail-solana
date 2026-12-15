import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import Providers from "@/components/Providers";
import Header from "@/components/Header";
import Footer from "@/components/Footer";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Long Tail · less sting, more edge: volatility-aware liquidity on Solana",
  description:
    "Next-hour volatility for long-tail Solana pools, published onchain: makers quote by σ and cut their cost about 19% against a fixed spread. Plus liquidity and rug-risk feeds. Data: CoinGecko API.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body>
        <Providers>
          <Header />
          <main className="wrap">{children}</main>
          <Footer />
        </Providers>
      </body>
    </html>
  );
}

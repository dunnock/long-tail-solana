"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  ["/", "Risk feed"],
  ["/calibration", "Performance"],
  ["/onchain", "Onchain"],
  ["/amm", "AMMs & MMs"],
  ["/subscribe", "Subscribe & API"],
] as const;

export default function Header() {
  const path = usePathname();
  return (
    <header className="top">
      <div className="wrap">
        <Link href="/" className="brand"><span className="dot" />Long Tail</Link>
        <nav className="links">
          {LINKS.map(([href, label]) => (
            <Link key={href} href={href} className={(path.replace(/\/$/, "") || "/") === href ? "on" : ""}>{label}</Link>
          ))}
        </nav>
        <Link href="/subscribe" className="mobile-subscribe">Subscribe</Link>
      </div>
    </header>
  );
}

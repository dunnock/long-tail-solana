import { Fragment } from "react";

// Headings are uppercased by CSS, which would turn σ into Σ; keep σ lowercase.
export function Sig({ children }: { children: string }) {
  return (
    <>
      {children.split("σ").map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <span style={{ textTransform: "none" }}>σ</span>}
          {part}
        </Fragment>
      ))}
    </>
  );
}

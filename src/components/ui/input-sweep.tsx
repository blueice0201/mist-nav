import type { CSSProperties } from "react";

const trail = [[24, .12], [16, .28], [8, .55], [2, 1]] as const;

export function InputSweep() {
  return <svg className="input-sweep" aria-hidden="true" focusable="false">
    {trail.map(([length, opacity]) => <rect key={length} x="0.5" y="0.5" pathLength="100"
      strokeDasharray={`${length} ${100 - length}`}
      style={{ "--sweep-trail": `${length}px`, opacity } as CSSProperties} />)}
  </svg>;
}

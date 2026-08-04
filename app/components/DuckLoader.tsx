"use client";

import { useEffect, useState } from "react";

type DuckLoaderProps = {
  /** 0–100. Omit to use indeterminate / phased animation. */
  value?: number;
  phase?: "analyzing" | "building" | "ready" | "error";
  label?: string;
  className?: string;
};

/**
 * Cute capsule loader: running duck at the fill tip, exhaust puffs,
 * and a spinning fan at the right end.
 */
export function DuckLoader({
  value,
  phase = "analyzing",
  label = "loading...",
  className = "",
}: DuckLoaderProps) {
  const [autoProgress, setAutoProgress] = useState(6);
  const [startedAt] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (typeof value === "number") return;
    if (phase === "ready") {
      setAutoProgress(100);
      return;
    }
    if (phase === "error") return;

    const target = phase === "building" ? 92 : 48;
    const floor = phase === "building" ? 48 : 6;
    setAutoProgress((current) => Math.max(current, floor));

    const id = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt) / 1000));
      setAutoProgress((current) => {
        if (current >= target) return current;
        // Ease toward target — faster early, slower near the tip
        const gap = target - current;
        const step = Math.max(0.35, gap * 0.045);
        return Math.min(target, current + step);
      });
    }, 200);

    return () => window.clearInterval(id);
  }, [phase, value, startedAt]);

  const pct = Math.max(
    0,
    Math.min(100, typeof value === "number" ? value : autoProgress),
  );
  const running = phase !== "ready" && phase !== "error";
  const etaHint =
    phase === "building"
      ? "Building questions…"
      : phase === "analyzing"
        ? elapsed < 8
          ? "Reading your file…"
          : "Usually under a minute"
        : phase === "ready"
          ? "Done!"
          : label;

  return (
    <div className={`duck-loader ${className}`.trim()} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={etaHint}>
      <div className="duck-loader-track">
        <div className="duck-loader-fill" style={{ width: `${pct}%` }} />

        <div
          className={`duck-loader-runner${running ? " is-running" : ""}`}
          style={{ left: `calc(${pct}% - 2px)` }}
        >
          <span className="duck-puff duck-puff-a" aria-hidden />
          <span className="duck-puff duck-puff-b" aria-hidden />
          <span className="duck-puff duck-puff-c" aria-hidden />
          <DuckSvg />
        </div>

        <div className={`duck-loader-fan${running ? " is-spinning" : ""}`} aria-hidden>
          <FanSvg />
        </div>
      </div>

      <p className="duck-loader-label">
        {label}
        {running ? <span className="duck-loader-dots" aria-hidden /> : null}
      </p>
      <p className="duck-loader-hint">{etaHint}{running && elapsed > 0 ? ` · ${elapsed}s` : ""}</p>
    </div>
  );
}

function DuckSvg() {
  return (
    <svg className="duck-svg" viewBox="0 0 64 48" width="44" height="33" aria-hidden>
      {/* body */}
      <ellipse cx="30" cy="28" rx="16" ry="12" fill="#fff" stroke="#1a1a1a" strokeWidth="2.2" />
      {/* head */}
      <circle cx="42" cy="18" r="11" fill="#fff" stroke="#1a1a1a" strokeWidth="2.2" />
      {/* eye */}
      <circle cx="45" cy="16" r="2.1" fill="#1a1a1a" />
      {/* beak */}
      <path d="M50 18c4 0 8 1.5 9 3.2-3 .9-6.5.7-9-.2V18z" fill="#f0a020" stroke="#1a1a1a" strokeWidth="1.6" strokeLinejoin="round" />
      {/* wing */}
      <path d="M22 26c4-6 12-6 16-1" fill="none" stroke="#1a1a1a" strokeWidth="2" strokeLinecap="round" />
      {/* legs — animated via CSS transform-origin */}
      <g className="duck-leg duck-leg-back">
        <path d="M26 38c1 4 2 7 1 9" fill="none" stroke="#e67a22" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M22 46h8" fill="none" stroke="#e67a22" strokeWidth="2.4" strokeLinecap="round" />
      </g>
      <g className="duck-leg duck-leg-front">
        <path d="M34 38c2 4 3 7 2 9" fill="none" stroke="#e67a22" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M31 46h8" fill="none" stroke="#e67a22" strokeWidth="2.4" strokeLinecap="round" />
      </g>
    </svg>
  );
}

function FanSvg() {
  return (
    <svg className="duck-fan-svg" viewBox="0 0 24 24" width="18" height="18" aria-hidden>
      <circle cx="12" cy="12" r="10" fill="#fff" stroke="#1a1a1a" strokeWidth="1.8" />
      <g fill="#1a1a1a">
        <ellipse cx="12" cy="6.2" rx="3.2" ry="4.2" />
        <ellipse cx="12" cy="17.8" rx="3.2" ry="4.2" />
        <ellipse cx="6.2" cy="12" rx="4.2" ry="3.2" />
        <ellipse cx="17.8" cy="12" rx="4.2" ry="3.2" />
        <circle cx="12" cy="12" r="2.2" fill="#fff" stroke="#1a1a1a" strokeWidth="1.4" />
      </g>
    </svg>
  );
}

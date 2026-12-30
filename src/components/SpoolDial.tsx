import { useEffect, useRef } from "react";
import { animateStrokeOffset } from "../lib/motion";

interface SpoolDialProps {
  colorHex: string;
  myPct: number;
  partnerPct: number;
  totalPct: number;
  isCritical?: boolean;
  isWarning?: boolean;
  isPrintingSlot?: boolean;
  size?: number;
}

const VERNIER_TICKS = Array.from({ length: 24 }, (_, idx) => {
  const angle = (idx * 360) / 24 - 90;
  const rad = (angle * Math.PI) / 180;
  const isCardinal = idx % 6 === 0;
  const rInner = isCardinal ? 52.5 : 54.5;
  const rOuter = 57.5;
  return {
    x1: 60 + rInner * Math.cos(rad),
    y1: 60 + rInner * Math.sin(rad),
    x2: 60 + rOuter * Math.cos(rad),
    y2: 60 + rOuter * Math.sin(rad),
    isCardinal,
  };
});

export function SpoolDial({
  colorHex,
  myPct,
  partnerPct,
  totalPct,
  isCritical = false,
  isWarning = false,
  isPrintingSlot = false,
  size = 92,
}: SpoolDialProps) {
  const leftArcRef = useRef<SVGPathElement>(null);
  const rightArcRef = useRef<SVGPathElement>(null);

  const safeColor = /^#[0-9A-Fa-f]{6}$/.test(colorHex) ? colorHex : "#FF5C1B";
  const clampedTotal = Math.max(0, Math.min(100, totalPct));
  // Area-proportional winding radius between inner hub (17.5) and flange edge (39)
  const filamentRadius =
    clampedTotal <= 0.2
      ? 18.2
      : 17.5 + (38.5 - 17.5) * Math.sqrt(Math.max(0.04, clampedTotal / 100));

  const myArcColor = isCritical
    ? "#F04438"
    : isWarning
      ? "#E0A44B"
      : "#FF5C1B";

  useEffect(() => {
    animateStrokeOffset(leftArcRef.current, myPct);
    animateStrokeOffset(rightArcRef.current, partnerPct);
  }, [myPct, partnerPct]);

  return (
    <div
      className="relative flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {/* Backlit optical diffuser tinted from real filament color */}
      <div
        className="absolute inset-0 rounded-full pointer-events-none"
        style={{
          background: `radial-gradient(circle, ${safeColor}30 0%, ${safeColor}0D 52%, transparent 74%)`,
        }}
      />

      <svg
        viewBox="0 0 120 120"
        width={size}
        height={size}
        className="relative z-10 block"
      >
        {/* Engraved vernier perimeter ticks */}
        {VERNIER_TICKS.map((t, i) => (
          <line
            key={i}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
            stroke={t.isCardinal ? "#787168" : "#38332E"}
            strokeWidth={t.isCardinal ? "1.3" : "0.9"}
            strokeLinecap="round"
          />
        ))}

        {/* Split quota tracks: Left = My half, Right = Friend's half */}
        <path
          d="M 60 107 A 47 47 0 0 1 60 13"
          fill="none"
          stroke="#26221E"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <path
          d="M 60 107 A 47 47 0 0 0 60 13"
          fill="none"
          stroke="#26221E"
          strokeWidth="3.5"
          strokeLinecap="round"
        />

        {/* Animated quota arcs (bottom 6 o'clock -> top 12 o'clock) */}
        <path
          ref={leftArcRef}
          d="M 60 107 A 47 47 0 0 1 60 13"
          fill="none"
          stroke={myArcColor}
          strokeWidth="3.5"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray="100"
          strokeDashoffset={100 - Math.max(0, Math.min(100, myPct))}
        />
        <path
          ref={rightArcRef}
          d="M 60 107 A 47 47 0 0 0 60 13"
          fill="none"
          stroke="#5BC0EB"
          strokeWidth="3.5"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray="100"
          strokeDashoffset={100 - Math.max(0, Math.min(100, partnerPct))}
        />

        {/* 50/50 top/bottom divider notches */}
        <rect x="58.75" y="10" width="2.5" height="6" rx="1" fill="#11100F" />
        <rect x="58.75" y="104" width="2.5" height="6" rx="1" fill="#11100F" />

        {/* Outer spool flange recess */}
        <circle
          cx="60"
          cy="60"
          r="39.5"
          fill="#0C0B0A"
          stroke="#37322D"
          strokeWidth="1.25"
        />

        {/* Real wound filament mass scaled by remaining grams */}
        <circle cx="60" cy="60" r={filamentRadius} fill={safeColor} />

        {/* Concentric filament winding grooves */}
        {[22, 26.5, 31, 35.5].map((r) =>
          filamentRadius > r + 1.2 ? (
            <circle
              key={r}
              cx="60"
              cy="60"
              r={r}
              fill="none"
              stroke="#0C0B0A"
              strokeOpacity="0.22"
              strokeWidth="0.9"
            />
          ) : null,
        )}

        {/* Machined dark-graphite spool hub (spins gently only when active slot is printing) */}
        <g className={isPrintingSlot ? "spool-spin" : undefined}>
          <circle
            cx="60"
            cy="60"
            r="17.5"
            fill="#181614"
            stroke="#37322D"
            strokeWidth="1.25"
          />
          {[0, 120, 240].map((deg) => {
            const rad = ((deg - 90) * Math.PI) / 180;
            return (
              <circle
                key={deg}
                cx={60 + 11.2 * Math.cos(rad)}
                cy={60 + 11.2 * Math.sin(rad)}
                r="2.7"
                fill="#0C0B0A"
                stroke="#2E2A26"
                strokeWidth="0.8"
              />
            );
          })}
          <circle
            cx="60"
            cy="60"
            r="5.5"
            fill="#0C0B0A"
            stroke="#433D37"
            strokeWidth="1"
          />
        </g>
      </svg>
    </div>
  );
}

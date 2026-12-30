import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowUpFromLine,
  PackageOpen,
  SlidersHorizontal,
} from "lucide-react";
import { animate } from "animejs";
import type { GroupMember, SpoolRow } from "../types";
import { animateBarWidth, prefersReducedMotion } from "../lib/motion";

interface SpoolCardProps {
  spool: SpoolRow;
  members: GroupMember[];
  myUserId: string;
  onQuickAdjust: (spool: SpoolRow) => void;
  onMoveSlot: (spoolId: string, newAceSlot: number | null) => Promise<void>;
  onArchive: (spoolId: string) => Promise<void>;
}

export function SpoolCard({
  spool,
  members,
  myUserId,
  onQuickAdjust,
  onMoveSlot,
  onArchive,
}: SpoolCardProps) {
  const myBarRef = useRef<HTMLDivElement>(null);
  const partnerBarRef = useRef<HTMLDivElement>(null);
  const pulseRef = useRef<HTMLSpanElement>(null);
  const [mountTarget, setMountTarget] = useState<string>(
    String(spool.last_ace_slot ?? 1),
  );
  const [busy, setBusy] = useState(false);

  const myQuota = spool.spool_quotas.find((q) => q.user_id === myUserId);
  const partnerQuota = spool.spool_quotas.find((q) => q.user_id !== myUserId);

  const myName =
    members.find((m) => m.user_id === myUserId)?.display_name ?? "Tu";
  const partnerName =
    members.find((m) => m.user_id !== myUserId)?.display_name ?? "Amico";

  const myRemaining = Number(myQuota?.remaining_grams ?? 0);
  const myInitial = Number(myQuota?.initial_grams ?? 0);
  const myPct = myInitial > 0 ? Math.max(0, Math.min(100, (myRemaining / myInitial) * 100)) : 0;

  const partnerRemaining = Number(partnerQuota?.remaining_grams ?? 0);
  const partnerInitial = Number(partnerQuota?.initial_grams ?? 0);
  const partnerPct =
    partnerInitial > 0 ? Math.max(0, Math.min(100, (partnerRemaining / partnerInitial) * 100)) : 0;

  const totalRemaining = spool.spool_quotas.reduce(
    (sum, q) => sum + Number(q.remaining_grams),
    0,
  );

  const threshold = Number(spool.low_threshold_grams ?? 50);
  const isCritical = myQuota !== undefined && myRemaining <= threshold;
  const isWarning = !isCritical && myQuota !== undefined && myRemaining < 100;

  useEffect(() => {
    animateBarWidth(myBarRef.current, myPct);
    animateBarWidth(partnerBarRef.current, partnerPct);
  }, [myPct, partnerPct]);

  useEffect(() => {
    if (!isCritical || !pulseRef.current || prefersReducedMotion()) return;
    const anim = animate(pulseRef.current, {
      scale: [1, 1.04, 1],
      opacity: [0.9, 1, 0.9],
      duration: 1300,
      loop: true,
      ease: "inOutSine",
    });
    return () => {
      anim.pause();
    };
  }, [isCritical]);

  const borderClass = isCritical
    ? "border-[#EF4444]/70"
    : isWarning
      ? "border-[#F59E0B]/60"
      : "border-[#262E3A]";

  return (
    <article className={`rounded-2xl border ${borderClass} bg-[#1B2129] p-3.5 space-y-3`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="w-6 h-6 rounded-full border border-white/20 shrink-0"
            style={{ backgroundColor: spool.color_hex }}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[#E6E9EF] truncate">{spool.name}</h3>
            <p className="text-xs text-[#94A3B8] tabular-nums">
              {spool.material} · Totale fisico{" "}
              <strong className="text-[#E6E9EF]">{totalRemaining.toFixed(1)}g</strong> /{" "}
              {Number(spool.initial_total_grams).toFixed(0)}g
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {spool.ace_slot !== null ? (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F97316]/15 border border-[#F97316]/40 text-[#F97316] tabular-nums">
              ACE #{spool.ace_slot}
            </span>
          ) : spool.last_ace_slot ? (
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-[#14181E] border border-[#262E3A] text-[#94A3B8] tabular-nums">
              Era in ACE #{spool.last_ace_slot}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => onQuickAdjust(spool)}
            className="p-1.5 rounded-lg bg-[#14181E] hover:bg-[#262E3A] border border-[#262E3A] text-[#CBD5E1] cursor-pointer"
            title="Rettifica manuale grammi"
            aria-label={`Rettifica ${spool.name}`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {isCritical && (
        <span
          ref={pulseRef}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/50 text-xs font-medium text-[#FECACA]"
        >
          <AlertCircle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
          Quasi finito il tuo mezzo chilo!
        </span>
      )}

      {isWarning && (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-xs font-medium text-[#FCD34D]">
          <AlertCircle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
          Sotto 100g nella tua quota
        </span>
      )}

      {/* Dual progress bars */}
      <div className="space-y-2.5">
        {myQuota && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#E6E9EF] font-medium">La tua quota ({myName})</span>
              <span
                className={`tabular-nums font-semibold ${
                  isCritical
                    ? "text-[#FCA5A5]"
                    : isWarning
                      ? "text-[#FCD34D]"
                      : "text-[#E6E9EF]"
                }`}
              >
                {myRemaining.toFixed(1)}g{" "}
                <span className="text-[#94A3B8] font-normal">
                  / {myInitial.toFixed(0)}g · {myPct.toFixed(0)}%
                </span>
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-[#0D0F12] overflow-hidden border border-[#262E3A]">
              <div
                ref={myBarRef}
                className={`h-full rounded-full ${
                  isCritical
                    ? "bg-[#EF4444]"
                    : isWarning
                      ? "bg-[#F59E0B]"
                      : "bg-[#F97316]"
                }`}
                style={{ width: `${myPct}%` }}
              />
            </div>
          </div>
        )}

        {partnerQuota ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#94A3B8]">Quota {partnerName}</span>
              <span className="tabular-nums text-[#CBD5E1]">
                {partnerRemaining.toFixed(1)}g{" "}
                <span className="text-[#94A3B8]">
                  / {partnerInitial.toFixed(0)}g · {partnerPct.toFixed(0)}%
                </span>
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-[#0D0F12] overflow-hidden border border-[#262E3A]">
              <div
                ref={partnerBarRef}
                className="h-full rounded-full bg-[#38BDF8]"
                style={{ width: `${partnerPct}%` }}
              />
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-[#94A3B8]">
            Metà bobina riservata al tuo amico.
          </p>
        )}
      </div>

      {/* Quick 1-tap Shelf / ACE mount / Archive controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#262E3A]/60 text-xs">
        {spool.ace_slot !== null ? (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onMoveSlot(spool.id, null);
              } finally {
                setBusy(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#14181E] hover:bg-[#242C37] border border-[#262E3A] text-[#CBD5E1] disabled:opacity-50 cursor-pointer"
          >
            <PackageOpen className="w-3.5 h-3.5 text-[#38BDF8]" />
            Togli → Scaffale
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <select
              value={mountTarget}
              onChange={(e) => setMountTarget(e.target.value)}
              className="rounded-xl bg-[#0D0F12] border border-[#262E3A] px-2 py-1.5 text-xs text-[#E6E9EF]"
            >
              <option value="1">ACE #1</option>
              <option value="2">ACE #2</option>
              <option value="3">ACE #3</option>
              <option value="4">ACE #4</option>
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onMoveSlot(spool.id, Number(mountTarget));
                } finally {
                  setBusy(false);
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#F97316] hover:bg-[#EA580C] text-[#0D0F12] font-semibold disabled:opacity-50 cursor-pointer"
            >
              <ArrowUpFromLine className="w-3.5 h-3.5" />
              Rimonta
            </button>
          </div>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onArchive(spool.id);
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-xl text-[#94A3B8] hover:text-[#FCA5A5] hover:bg-[#EF4444]/10 cursor-pointer"
        >
          <Archive className="w-3.5 h-3.5" />
          Archivia
        </button>
      </div>
    </article>
  );
}

import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowUpFromLine,
  CheckCircle2,
  PackageOpen,
  Scale,
  SlidersHorizontal,
} from "lucide-react";
import { animate } from "animejs";
import type { GroupMember, SpoolRow } from "../types";
import { animateScaleX, prefersReducedMotion } from "../lib/motion";
import { AnimatedGrams } from "./AnimatedGrams";
import { SpoolDial } from "./SpoolDial";

export type WebSpoolActionTab = "new_spool" | "calibrate" | "edit" | "adjust";

interface SpoolCardProps {
  spool: SpoolRow;
  members: GroupMember[];
  myUserId: string;
  isPrintingSlot?: boolean;
  onOpenModal: (spool: SpoolRow, tab: WebSpoolActionTab) => void;
  onQuickConfirmNew: (spool: SpoolRow) => Promise<void>;
  onMoveSlot: (spoolId: string, newAceSlot: number | null) => Promise<void>;
  onArchive: (spoolId: string) => Promise<void>;
}

export function SpoolCard({
  spool,
  members,
  myUserId,
  isPrintingSlot = false,
  onOpenModal,
  onQuickConfirmNew,
  onMoveSlot,
  onArchive,
}: SpoolCardProps) {
  const myBarRef = useRef<HTMLDivElement>(null);
  const partnerBarRef = useRef<HTMLDivElement>(null);
  const pulseRef = useRef<HTMLSpanElement>(null);

  const [mountTarget, setMountTarget] = useState<string>(
    String(spool.last_ace_slot ?? 1),
  );
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [busy, setBusy] = useState(false);

  const myQuota = spool.spool_quotas.find((q) => q.user_id === myUserId);
  const partnerQuota = spool.spool_quotas.find((q) => q.user_id !== myUserId);

  const myName =
    members.find((m) => m.user_id === myUserId)?.display_name ?? "Tu";
  const partnerName =
    members.find((m) => m.user_id !== myUserId)?.display_name ?? "Amico";

  const myRemaining = Number(myQuota?.remaining_grams ?? 0);
  const myInitial = Number(myQuota?.initial_grams ?? 0);
  const myPct =
    myInitial > 0 ? Math.max(0, Math.min(100, (myRemaining / myInitial) * 100)) : 0;

  const partnerRemaining = Number(partnerQuota?.remaining_grams ?? 0);
  const partnerInitial = Number(partnerQuota?.initial_grams ?? 0);
  const partnerPct =
    partnerInitial > 0
      ? Math.max(0, Math.min(100, (partnerRemaining / partnerInitial) * 100))
      : 0;

  const totalRemaining = spool.spool_quotas.reduce(
    (sum, q) => sum + Number(q.remaining_grams),
    0,
  );
  const totalInitial = Number(spool.initial_total_grams ?? 0);
  const totalPct =
    totalInitial > 0 ? Math.max(0, Math.min(100, (totalRemaining / totalInitial) * 100)) : 0;

  const threshold = Number(spool.low_threshold_grams ?? 50);
  const myHasDebt = myQuota !== undefined && myRemaining < -0.01;
  const partnerHasDebt = partnerQuota !== undefined && partnerRemaining < -0.01;
  const isCritical = myQuota !== undefined && myRemaining <= threshold;
  const isWarning = !isCritical && myQuota !== undefined && myRemaining < 100;

  useEffect(() => {
    animateScaleX(myBarRef.current, myPct);
    animateScaleX(partnerBarRef.current, partnerPct);
  }, [myPct, partnerPct]);

  useEffect(() => {
    if (!isCritical || !pulseRef.current || prefersReducedMotion()) return;
    const anim = animate(pulseRef.current, {
      opacity: [0.75, 1, 0.75],
      duration: 1400,
      loop: true,
      ease: "inOutSine",
    });
    return () => {
      anim.pause();
    };
  }, [isCritical]);

  useEffect(() => {
    if (!confirmArchive) return;
    const t = setTimeout(() => setConfirmArchive(false), 3000);
    return () => clearTimeout(t);
  }, [confirmArchive]);

  const borderClass = isCritical || myHasDebt || partnerHasDebt
    ? "border-[#F04438]/65"
    : spool.needs_setup || isWarning
      ? "border-[#E0A44B]/60"
      : "border-[#2E2A26]";

  const handleArchiveClick = async () => {
    if (!confirmArchive) {
      setConfirmArchive(true);
      return;
    }
    setBusy(true);
    try {
      await onArchive(spool.id);
    } finally {
      setBusy(false);
      setConfirmArchive(false);
    }
  };

  return (
    <article
      className={`tactile-card rounded-2xl border ${borderClass} bg-[#1E1B18] p-3.5 space-y-3`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {spool.ace_slot !== null ? (
              <span className="px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-[#FF5C1B]/15 border border-[#FF5C1B]/45 text-[#FF8A5C] tabular-nums shrink-0">
                ACE 0{spool.ace_slot}
              </span>
            ) : spool.last_ace_slot ? (
              <span className="px-2 py-0.5 rounded-md font-mono text-[11px] bg-[#11100F] border border-[#2E2A26] text-[#A8A095] tabular-nums shrink-0">
                Ex ACE 0{spool.last_ace_slot}
              </span>
            ) : null}
            <h3 className="text-sm font-semibold text-[#F3EFEA] truncate">{spool.name}</h3>
          </div>
          <p className="text-[11px] text-[#A8A095] mt-1 font-mono tabular-nums">
            {spool.material} · Fisica{" "}
            <strong className="text-[#F3EFEA]">{totalRemaining.toFixed(1)}g</strong>/
            {totalInitial.toFixed(0)}g
          </p>
        </div>

        <button
          type="button"
          onClick={() => onOpenModal(spool, spool.needs_setup ? "calibrate" : "edit")}
          className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg bg-[#11100F] hover:bg-[#2A2521] border border-[#2E2A26] text-[#A8A095] hover:text-[#F3EFEA] shrink-0 cursor-pointer"
          title="Calibra, modifica o rettifica grammi"
          aria-label={`Modifica ${spool.name}`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>
      </div>

      {spool.needs_setup && (
        <div className="rounded-xl border border-[#E0A44B]/50 bg-[#E0A44B]/10 p-2.5 space-y-2 text-xs">
          <div className="flex items-center gap-1.5 text-[#F2C374] font-medium">
            <Scale className="w-3.5 h-3.5 shrink-0" />
            <span>Da calibrare — Setup iniziale</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onQuickConfirmNew(spool);
                } finally {
                  setBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#34D399]/18 hover:bg-[#34D399]/28 border border-[#34D399]/40 text-[#6EE7B7] font-medium disabled:opacity-50 cursor-pointer"
            >
              <CheckCircle2 className="w-3 h-3" />
              È nuova ({totalInitial.toFixed(0)}g · {(totalInitial / 2).toFixed(0)}/
              {(totalInitial / 2).toFixed(0)})
            </button>
            <button
              type="button"
              onClick={() => onOpenModal(spool, "calibrate")}
              className="tactile-btn px-2.5 py-1 rounded-lg bg-[#FF5C1B] hover:bg-[#E54D10] text-[#11100F] font-semibold cursor-pointer"
            >
              Imposta peso reale / Parziale
            </button>
          </div>
        </div>
      )}

      {isCritical && (
        <span
          ref={pulseRef}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F04438]/15 border border-[#F04438]/45 text-xs font-medium text-[#FECACA]"
        >
          <AlertCircle className="w-3.5 h-3.5 text-[#F04438] shrink-0" />
          Quasi finito il tuo mezzo chilo!
        </span>
      )}

      {isWarning && (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#E0A44B]/15 border border-[#E0A44B]/45 text-xs font-medium text-[#F2C374]">
          <AlertCircle className="w-3.5 h-3.5 text-[#E0A44B] shrink-0" />
          Sotto 100g nella tua quota
        </span>
      )}

      {/* Center: SpoolDial + Split 50/50 Vernier Meters */}
      <div className="flex items-center gap-3.5">
        <SpoolDial
          colorHex={spool.color_hex}
          myPct={myPct}
          partnerPct={partnerPct}
          totalPct={totalPct}
          isCritical={isCritical}
          isWarning={isWarning}
          isPrintingSlot={isPrintingSlot}
          size={88}
        />

        <div className="flex-1 min-w-0 space-y-2.5">
          {myQuota && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1 text-xs">
                <span className="text-[#F3EFEA] font-medium truncate">
                  {myName} (Tu)
                </span>
                <span
                  className={`font-mono tabular-nums font-semibold shrink-0 ${
                    myHasDebt || isCritical
                      ? "text-[#F04438]"
                      : isWarning
                        ? "text-[#F2C374]"
                        : "text-[#F3EFEA]"
                  }`}
                >
                  <AnimatedGrams value={myRemaining} decimals={1} />{" "}
                  <span className="text-[#A8A095] font-normal">
                    /{myInitial.toFixed(0)}
                  </span>
                </span>
              </div>
              {myHasDebt && (
                <p className="text-[11px] font-mono text-[#F04438] tabular-nums">
                  Debito quota: {myRemaining.toFixed(1)}g
                </p>
              )}
              <div className="h-2 w-full rounded-full bg-[#0C0B0A] overflow-hidden border border-[#2E2A26]">
                <div
                  ref={myBarRef}
                  className={`h-full w-full ${
                    isCritical
                      ? "bg-[#F04438]"
                      : isWarning
                        ? "bg-[#E0A44B]"
                        : "bg-[#FF5C1B]"
                  }`}
                  style={{
                    transformOrigin: "left center",
                    transform: `scaleX(${myPct / 100})`,
                  }}
                />
              </div>
            </div>
          )}

          {partnerQuota ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1 text-xs">
                <span className="text-[#A8A095] truncate">{partnerName}</span>
                <span
                  className={`font-mono tabular-nums shrink-0 ${
                    partnerHasDebt ? "text-[#F04438] font-semibold" : "text-[#E6DFD6]"
                  }`}
                >
                  <AnimatedGrams value={partnerRemaining} decimals={1} />{" "}
                  <span className="text-[#A8A095]">/{partnerInitial.toFixed(0)}</span>
                </span>
              </div>
              {partnerHasDebt && (
                <p className="text-[11px] font-mono text-[#F04438] tabular-nums">
                  Debito quota: {partnerRemaining.toFixed(1)}g
                </p>
              )}
              <div className="h-2 w-full rounded-full bg-[#0C0B0A] overflow-hidden border border-[#2E2A26]">
                <div
                  ref={partnerBarRef}
                  className="h-full w-full bg-[#5BC0EB]"
                  style={{
                    transformOrigin: "left center",
                    transform: `scaleX(${partnerPct / 100})`,
                  }}
                />
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-[#A8A095]">Metà bobina riservata al tuo amico.</p>
          )}
        </div>
      </div>

      {/* Quick 1-tap Shelf / ACE mount / Guarded Archive */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#2E2A26] text-xs">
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
            className="tactile-btn min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#11100F] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] disabled:opacity-50 cursor-pointer"
          >
            <PackageOpen className="w-3.5 h-3.5 text-[#5BC0EB]" />
            Togli → Scaffale
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <select
              aria-label={`Seleziona slot ACE Pro per ${spool.name}`}
              value={mountTarget}
              onChange={(e) => setMountTarget(e.target.value)}
              className="min-h-[44px] sm:min-h-0 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2 py-1.5 font-mono text-xs text-[#F3EFEA]"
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
              className="tactile-btn min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] text-[#11100F] font-semibold disabled:opacity-50 cursor-pointer"
            >
              <ArrowUpFromLine className="w-3.5 h-3.5" />
              Rimonta
            </button>
          </div>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={handleArchiveClick}
          className={`tactile-btn min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border cursor-pointer ${
            confirmArchive
              ? "bg-[#F04438] border-[#F04438] text-white font-semibold"
              : "border-transparent text-[#A8A095] hover:text-[#FCA5A5] hover:bg-[#F04438]/10"
          }`}
          title={confirmArchive ? "Tocca ancora per confermare" : "Archivia bobina finita"}
        >
          <Archive className="w-3.5 h-3.5" />
          {confirmArchive ? "Conferma?" : "Archivia"}
        </button>
      </div>
    </article>
  );
}

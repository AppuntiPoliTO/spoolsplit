import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowUpFromLine,
  PackageOpen,
  SlidersHorizontal,
} from "lucide-react";
import type { Spool } from "../types";
import { animateScaleX } from "../lib/motion";
import { AnimatedGrams } from "./AnimatedGrams";
import { SpoolDial } from "./SpoolDial";

interface SpoolCardProps {
  spool: Spool;
  myUserId: string;
  isPrintingSlot?: boolean;
  onUpdateSlot: (spoolId: string, aceSlot: number | null, lowThreshold: number) => Promise<void>;
  onMountSlot: (spoolId: string, aceSlot: number | null) => Promise<void>;
  onArchive: (spoolId: string, archived: boolean) => Promise<void>;
  onManualAdjust: (
    spoolId: string,
    targetUserId: string,
    gramsDeduct: number,
    notes: string,
  ) => Promise<void>;
}

export function SpoolCard({
  spool,
  myUserId,
  isPrintingSlot = false,
  onUpdateSlot,
  onMountSlot,
  onArchive,
  onManualAdjust,
}: SpoolCardProps) {
  const myBarRef = useRef<HTMLDivElement>(null);
  const partnerBarRef = useRef<HTMLDivElement>(null);

  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [mountTarget, setMountTarget] = useState<string>(String(spool.last_ace_slot ?? 1));
  const [aceSlot, setAceSlot] = useState<string>(spool.ace_slot ? String(spool.ace_slot) : "");
  const [threshold, setThreshold] = useState<string>(String(spool.low_threshold_grams));
  const [adjustGrams, setAdjustGrams] = useState<string>("");
  const [adjustTarget, setAdjustTarget] = useState<string>(myUserId);
  const [adjustNotes, setAdjustNotes] = useState<string>("");
  const [busy, setBusy] = useState(false);

  const myQuota = spool.quotas.find((q) => q.user_id === myUserId);
  const partnerQuota = spool.quotas.find((q) => q.user_id !== myUserId);
  const totalRemaining = spool.quotas.reduce((acc, q) => acc + q.remaining_grams, 0);

  const myPct =
    myQuota && myQuota.initial_grams > 0
      ? Math.max(0, Math.min(100, (myQuota.remaining_grams / myQuota.initial_grams) * 100))
      : 0;
  const partnerPct =
    partnerQuota && partnerQuota.initial_grams > 0
      ? Math.max(0, Math.min(100, (partnerQuota.remaining_grams / partnerQuota.initial_grams) * 100))
      : 0;
  const totalPct =
    spool.initial_total_grams > 0
      ? Math.max(0, Math.min(100, (totalRemaining / spool.initial_total_grams) * 100))
      : 0;

  const isLow = myQuota ? myQuota.remaining_grams <= spool.low_threshold_grams : false;
  const isNearLow =
    !isLow && myQuota ? myQuota.remaining_grams <= spool.low_threshold_grams * 1.6 : false;

  useEffect(() => {
    animateScaleX(myBarRef.current, myPct);
    animateScaleX(partnerBarRef.current, partnerPct);
  }, [myPct, partnerPct]);

  useEffect(() => {
    if (!confirmArchive) return;
    const t = setTimeout(() => setConfirmArchive(false), 3000);
    return () => clearTimeout(t);
  }, [confirmArchive]);

  const cardBorder = isLow
    ? "border-[#F04438]/65"
    : isNearLow
      ? "border-[#E0A44B]/60"
      : "border-[#2E2A26]";

  const handleSaveSlot = async () => {
    setBusy(true);
    try {
      const slotNum = aceSlot === "" ? null : Number(aceSlot);
      const thr = Math.max(0, Number(threshold) || 50);
      await onUpdateSlot(spool.id, slotNum, thr);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyAdjust = async () => {
    const val = Number(adjustGrams);
    if (!Number.isFinite(val) || val === 0) return;
    setBusy(true);
    try {
      await onManualAdjust(
        spool.id,
        adjustTarget,
        val,
        adjustNotes.trim() || "Rettifica manuale",
      );
      setAdjustGrams("");
      setAdjustNotes("");
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveClick = async () => {
    if (!confirmArchive) {
      setConfirmArchive(true);
      return;
    }
    setBusy(true);
    try {
      await onArchive(spool.id, true);
    } finally {
      setBusy(false);
      setConfirmArchive(false);
    }
  };

  return (
    <article
      className={`tactile-card rounded-2xl border ${cardBorder} bg-[#1E1B18] p-3.5 space-y-3`}
    >
      {/* Top Row: Name + Slot Pill + Quick Edit */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {spool.ace_slot !== null ? (
              <span className="px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-[#FF5C1B]/15 border border-[#FF5C1B]/45 text-[#FF8A5C] tabular-nums shrink-0">
                ACE 0{spool.ace_slot}
              </span>
            ) : spool.last_ace_slot !== null ? (
              <span className="px-2 py-0.5 rounded-md font-mono text-[11px] bg-[#11100F] border border-[#2E2A26] text-[#A8A095] tabular-nums shrink-0">
                Ex ACE 0{spool.last_ace_slot}
              </span>
            ) : null}
            <h3 className="text-sm font-semibold text-[#F3EFEA] truncate">{spool.name}</h3>
          </div>
          <p className="text-[11px] text-[#A8A095] mt-1 font-mono tabular-nums">
            {spool.material} · Fisica{" "}
            <span className="text-[#F3EFEA] font-medium">
              {totalRemaining.toFixed(1)}g
            </span>
            /{spool.initial_total_grams.toFixed(0)}g
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isLow && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#F04438]/15 border border-[#F04438]/45 text-[#FCA5A5]"
              title="Quota sotto soglia"
            >
              <AlertCircle className="w-3 h-3" />
              Sotto {spool.low_threshold_grams.toFixed(0)}g
            </span>
          )}
          {isNearLow && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#E0A44B]/15 border border-[#E0A44B]/45 text-[#F2C374]">
              In esaurimento
            </span>
          )}
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="tactile-btn p-1.5 rounded-lg bg-[#11100F] hover:bg-[#2A2521] border border-[#2E2A26] text-[#A8A095] hover:text-[#F3EFEA] cursor-pointer"
            title="Modifica o rettifica grammi"
            aria-label={`Modifica ${spool.name}`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Physical SpoolDial + Split 50/50 Vernier Meters */}
      <div className="flex items-center gap-3.5">
        <SpoolDial
          colorHex={spool.color_hex}
          myPct={myPct}
          partnerPct={partnerPct}
          totalPct={totalPct}
          isCritical={isLow}
          isWarning={isNearLow}
          isPrintingSlot={isPrintingSlot}
          size={88}
        />

        <div className="flex-1 min-w-0 space-y-2.5">
          {myQuota && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1 text-xs">
                <span className="text-[#F3EFEA] font-medium truncate">
                  {myQuota.display_name} (Tu)
                </span>
                <span
                  className={`font-mono tabular-nums font-semibold shrink-0 ${
                    isLow
                      ? "text-[#FCA5A5]"
                      : isNearLow
                        ? "text-[#F2C374]"
                        : "text-[#F3EFEA]"
                  }`}
                >
                  <AnimatedGrams value={myQuota.remaining_grams} decimals={1} />{" "}
                  <span className="text-[#A8A095] font-normal">
                    /{myQuota.initial_grams.toFixed(0)}
                  </span>
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[#0C0B0A] overflow-hidden border border-[#2E2A26]">
                <div
                  ref={myBarRef}
                  className={`h-full w-full ${
                    isLow ? "bg-[#F04438]" : isNearLow ? "bg-[#E0A44B]" : "bg-[#FF5C1B]"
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
                <span className="text-[#A8A095] truncate">{partnerQuota.display_name}</span>
                <span className="font-mono tabular-nums text-[#E6DFD6] shrink-0">
                  <AnimatedGrams value={partnerQuota.remaining_grams} decimals={1} />{" "}
                  <span className="text-[#A8A095]">
                    /{partnerQuota.initial_grams.toFixed(0)}
                  </span>
                </span>
              </div>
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
            <p className="text-[11px] text-[#A8A095]">
              Metà bobina riservata al tuo amico.
            </p>
          )}
        </div>
      </div>

      {/* Bottom 1-click Shelf / Mount + Guarded Archive */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#2E2A26] text-xs">
        {spool.ace_slot !== null ? (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onMountSlot(spool.id, null);
              } finally {
                setBusy(false);
              }
            }}
            className="tactile-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#11100F] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] disabled:opacity-50 cursor-pointer"
          >
            <PackageOpen className="w-3.5 h-3.5 text-[#5BC0EB]" />
            Togli → Scaffale
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <select
              value={mountTarget}
              onChange={(e) => setMountTarget(e.target.value)}
              className="rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2 py-1 font-mono text-xs text-[#F3EFEA]"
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
                  await onMountSlot(spool.id, Number(mountTarget));
                } finally {
                  setBusy(false);
                }
              }}
              className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FF5C1B] hover:bg-[#E54D10] text-[#11100F] font-semibold disabled:opacity-50 cursor-pointer"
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
          className={`tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer ${
            confirmArchive
              ? "bg-[#F04438] border-[#F04438] text-white font-semibold"
              : "border-transparent text-[#A8A095] hover:text-[#FCA5A5] hover:bg-[#F04438]/10"
          }`}
          title={confirmArchive ? "Clicca ancora per confermare" : "Archivia bobina finita"}
        >
          <Archive className="w-3.5 h-3.5" />
          {confirmArchive ? "Conferma?" : "Archivia"}
        </button>
      </div>

      {editing && (
        <div className="pt-2.5 border-t border-[#2E2A26] space-y-2.5 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[#A8A095] block">Slot ACE Pro</span>
              <select
                value={aceSlot}
                onChange={(e) => setAceSlot(e.target.value)}
                className="w-full rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-1.5 text-[#F3EFEA]"
              >
                <option value="">In Scaffale</option>
                <option value="1">Slot 1 (T0)</option>
                <option value="2">Slot 2 (T1)</option>
                <option value="3">Slot 3 (T2)</option>
                <option value="4">Slot 4 (T3)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[#A8A095] block">Soglia avviso (g)</span>
              <input
                type="number"
                min={0}
                step={5}
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="w-full rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-1.5 font-mono text-[#F3EFEA] tabular-nums"
              />
            </label>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleSaveSlot}
            className="tactile-btn w-full py-1.5 rounded-lg bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-[#11100F] font-semibold cursor-pointer"
          >
            Salva slot e soglia
          </button>

          <div className="pt-2 border-t border-[#2E2A26] space-y-2">
            <span className="text-[#A8A095] block">
              Rettifica manuale grammi (es. 15 oppure -10)
            </span>
            <div className="grid grid-cols-3 gap-2">
              <select
                value={adjustTarget}
                onChange={(e) => setAdjustTarget(e.target.value)}
                className="rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2 py-1.5 text-[#F3EFEA]"
              >
                {spool.quotas.map((q) => (
                  <option key={q.user_id} value={q.user_id}>
                    {q.display_name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="0.5"
                placeholder="Grammi"
                value={adjustGrams}
                onChange={(e) => setAdjustGrams(e.target.value)}
                className="rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2 py-1.5 font-mono text-[#F3EFEA] tabular-nums"
              />
              <input
                type="text"
                placeholder="Nota"
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
                className="rounded-lg bg-[#0C0B0A] border border-[#2E2A26] px-2 py-1.5 text-[#F3EFEA]"
              />
            </div>
            <button
              type="button"
              disabled={busy || !adjustGrams}
              onClick={handleApplyAdjust}
              className="tactile-btn w-full py-1.5 rounded-lg bg-[#11100F] hover:bg-[#26221E] border border-[#2E2A26] disabled:opacity-50 text-[#F3EFEA] font-medium cursor-pointer"
            >
              Registra rettifica cifrata
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

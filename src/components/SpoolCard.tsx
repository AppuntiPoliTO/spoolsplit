import { useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowUpFromLine,
  PackageOpen,
  SlidersHorizontal,
} from "lucide-react";
import type { Spool } from "../types";

interface SpoolCardProps {
  spool: Spool;
  myUserId: string;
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
  onUpdateSlot,
  onMountSlot,
  onArchive,
  onManualAdjust,
}: SpoolCardProps) {
  const [editing, setEditing] = useState(false);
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

  const isLow = myQuota ? myQuota.remaining_grams <= spool.low_threshold_grams : false;
  const isNearLow =
    !isLow && myQuota ? myQuota.remaining_grams <= spool.low_threshold_grams * 1.6 : false;

  const cardBorder = isLow
    ? "border-[#EF4444]/60"
    : isNearLow
      ? "border-[#F59E0B]/50"
      : "border-[#262E3A]";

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

  return (
    <article className={`rounded-xl border ${cardBorder} bg-[#1B2129] p-3.5 space-y-3`}>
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
              {spool.material} · Totale{" "}
              <span className="text-[#CBD5E1] font-medium">{totalRemaining.toFixed(1)}g</span> /{" "}
              {spool.initial_total_grams.toFixed(0)}g
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {spool.ace_slot !== null ? (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F97316]/15 border border-[#F97316]/40 text-[#F97316] tabular-nums">
              ACE #{spool.ace_slot}
            </span>
          ) : spool.last_ace_slot !== null ? (
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-[#14181E] border border-[#262E3A] text-[#94A3B8] tabular-nums">
              Era in ACE #{spool.last_ace_slot}
            </span>
          ) : null}

          {isLow && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#FCA5A5]"
              title="Quota sotto soglia"
            >
              <AlertCircle className="w-3 h-3" />
              Sotto {spool.low_threshold_grams.toFixed(0)}g
            </span>
          )}
          {isNearLow && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[#FCD34D]">
              Quasi finita
            </span>
          )}
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="p-1.5 rounded-lg text-[#94A3B8] hover:text-[#E6E9EF] hover:bg-[#262E3A]/60 transition-colors cursor-pointer"
            title="Modifica o rettifica grammi"
            aria-label="Modifica bobina"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Dual progress bars: My quota vs Friend's quota */}
      <div className="space-y-2">
        {myQuota && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#CBD5E1] font-medium">
                La tua quota ({myQuota.display_name})
              </span>
              <span
                className={`tabular-nums font-semibold ${
                  myQuota.remaining_grams <= spool.low_threshold_grams
                    ? "text-[#FCA5A5]"
                    : "text-[#E6E9EF]"
                }`}
              >
                {myQuota.remaining_grams.toFixed(1)}g{" "}
                <span className="text-[#94A3B8] font-normal">
                  / {myQuota.initial_grams.toFixed(0)}g
                </span>
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-[#0D0F12] overflow-hidden border border-[#262E3A]">
              <div
                className={`h-full transition-all duration-200 ${
                  isLow ? "bg-[#EF4444]" : isNearLow ? "bg-[#F59E0B]" : "bg-[#F97316]"
                }`}
                style={{ width: `${myPct}%` }}
              />
            </div>
          </div>
        )}

        {partnerQuota ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#94A3B8]">Quota {partnerQuota.display_name}</span>
              <span className="tabular-nums text-[#CBD5E1]">
                {partnerQuota.remaining_grams.toFixed(1)}g{" "}
                <span className="text-[#94A3B8]">
                  / {partnerQuota.initial_grams.toFixed(0)}g
                </span>
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-[#0D0F12] overflow-hidden border border-[#262E3A]">
              <div
                className="h-full bg-[#38BDF8] transition-all duration-200"
                style={{ width: `${partnerPct}%` }}
              />
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-[#94A3B8]">
            L&apos;altra metà è riservata al tuo amico appena si unisce al gruppo.
          </p>
        )}
      </div>

      {/* 1-click Shelf / Mount controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#262E3A]/60 text-xs">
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
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#14181E] hover:bg-[#242C37] border border-[#262E3A] text-[#CBD5E1] disabled:opacity-50 cursor-pointer"
          >
            <PackageOpen className="w-3.5 h-3.5 text-[#38BDF8]" />
            Togli (metti in scaffale)
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <select
              value={mountTarget}
              onChange={(e) => setMountTarget(e.target.value)}
              className="rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2 py-1 text-xs text-[#E6E9EF]"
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
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-[#0D0F12] font-semibold disabled:opacity-50 cursor-pointer"
            >
              <ArrowUpFromLine className="w-3.5 h-3.5" />
              Rimonta in ACE
            </button>
          </div>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onArchive(spool.id, true);
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[#94A3B8] hover:text-[#FCA5A5] hover:bg-[#EF4444]/10 cursor-pointer"
          title="Archivia bobina finita"
        >
          <Archive className="w-3.5 h-3.5" />
          Archivia
        </button>
      </div>

      {editing && (
        <div className="pt-2.5 border-t border-[#262E3A] space-y-2.5 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[#94A3B8] block">Slot ACE Pro</span>
              <select
                value={aceSlot}
                onChange={(e) => setAceSlot(e.target.value)}
                className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
              >
                <option value="">In Scaffale</option>
                <option value="1">Slot 1 (T0)</option>
                <option value="2">Slot 2 (T1)</option>
                <option value="3">Slot 3 (T2)</option>
                <option value="4">Slot 4 (T3)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8] block">Soglia avviso (g)</span>
              <input
                type="number"
                min={0}
                step={5}
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="w-full rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF] tabular-nums focus:outline-none focus:border-[#F97316]"
              />
            </label>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleSaveSlot}
            className="w-full py-1.5 rounded-lg bg-[#F97316] hover:bg-[#EA580C] disabled:opacity-50 text-[#0D0F12] font-semibold cursor-pointer"
          >
            Salva slot e soglia
          </button>

          <div className="pt-2 border-t border-[#262E3A]/60 space-y-2">
            <span className="text-[#94A3B8] block">Rettifica manuale grammi (es. 15 o -10)</span>
            <div className="grid grid-cols-3 gap-2">
              <select
                value={adjustTarget}
                onChange={(e) => setAdjustTarget(e.target.value)}
                className="rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2 py-1.5 text-[#E6E9EF]"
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
                placeholder="Grammi scalati"
                value={adjustGrams}
                onChange={(e) => setAdjustGrams(e.target.value)}
                className="rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2 py-1.5 text-[#E6E9EF] tabular-nums"
              />
              <input
                type="text"
                placeholder="Nota"
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
                className="rounded-lg bg-[#0D0F12] border border-[#262E3A] px-2 py-1.5 text-[#E6E9EF]"
              />
            </div>
            <button
              type="button"
              disabled={busy || !adjustGrams}
              onClick={handleApplyAdjust}
              className="w-full py-1.5 rounded-lg bg-[#14181E] hover:bg-[#242C37] border border-[#262E3A] disabled:opacity-50 text-[#E6E9EF] font-medium cursor-pointer"
            >
              Registra rettifica cifrata
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

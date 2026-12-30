import { useEffect, useRef, useState } from "react";
import { Layers, Printer, Users } from "lucide-react";
import type { ActivePrintClaim, GroupMember, PrintAssignment } from "../types";
import { animateBarWidth } from "../lib/motion";

interface LivePrintCardProps {
  claim: ActivePrintClaim | null;
  members: GroupMember[];
  myUserId: string;
  partnerName: string;
  onUpdateClaim: (assignment: PrintAssignment) => Promise<void>;
}

export function LivePrintCard({
  claim,
  members,
  myUserId,
  partnerName,
  onUpdateClaim,
}: LivePrintCardProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);

  const status = claim?.status ?? "idle";
  const isActive = status === "printing" || status === "paused";
  const pct = Math.max(0, Math.min(100, Number(claim?.progress_percent ?? 0)));

  useEffect(() => {
    animateBarWidth(barRef.current, pct);
  }, [pct]);

  const currentAssignment: PrintAssignment = !claim
    ? "self_user"
    : claim.split_mode === "shared_50_50"
      ? "split5050"
      : claim.claimed_by_user_id === myUserId
        ? "self_user"
        : "partner_user";

  const claimOwnerName = claim
    ? claim.split_mode === "shared_50_50"
      ? "Divisa 50/50"
      : members.find((m) => m.user_id === claim.claimed_by_user_id)?.display_name ?? "Membro"
    : "Non impostata";

  const statusBadge = (() => {
    switch (status) {
      case "printing":
        return { label: "In stampa", cls: "bg-[#F97316]/15 text-[#F97316] border-[#F97316]/40" };
      case "paused":
        return { label: "In pausa", cls: "bg-[#F59E0B]/15 text-[#F59E0B] border-[#F59E0B]/40" };
      case "completed":
        return { label: "Completata", cls: "bg-[#22C55E]/15 text-[#86EFAC] border-[#22C55E]/40" };
      case "cancelled":
        return { label: "Annullata", cls: "bg-[#EF4444]/15 text-[#FCA5A5] border-[#EF4444]/40" };
      default:
        return { label: "In attesa", cls: "bg-[#1B2129] text-[#94A3B8] border-[#262E3A]" };
    }
  })();

  const handleSelect = async (next: PrintAssignment) => {
    setBusy(true);
    try {
      await onUpdateClaim(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[#262E3A] bg-[#14181E] p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Printer className="w-4 h-4 text-[#F97316] shrink-0" />
          <span className="text-sm font-semibold text-[#E6E9EF] truncate">
            Stampa Live Kobra 3
          </span>
        </div>
        <span className={`px-2 py-0.5 text-[11px] font-medium rounded-full border ${statusBadge.cls}`}>
          {statusBadge.label}
        </span>
      </div>

      {claim && (isActive || claim.filename) ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono text-[#CBD5E1] truncate">
              {claim.filename ?? "stampa.gcode"}
            </span>
            <span className="tabular-nums text-[#E6E9EF] font-medium shrink-0">
              {pct.toFixed(0)}%
            </span>
          </div>

          <div className="h-2.5 w-full rounded-full bg-[#0D0F12] overflow-hidden border border-[#262E3A]">
            <div
              ref={barRef}
              className={`h-full rounded-full ${
                status === "paused" ? "bg-[#F59E0B]" : "bg-[#F97316]"
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span className="flex items-center gap-1 tabular-nums">
              <Layers className="w-3.5 h-3.5 text-[#F97316]" />
              Layer {claim.current_layer}/{claim.total_layers}
            </span>
            <span className="tabular-nums">
              Consumati{" "}
              <strong className="text-[#E6E9EF]">
                {Number(claim.grams_used_so_far ?? 0).toFixed(1)}g
              </strong>
              {Number(claim.estimated_total_grams ?? 0) > 0 && (
                <span> / {Number(claim.estimated_total_grams).toFixed(1)}g</span>
              )}
            </span>
          </div>
        </div>
      ) : (
        <p className="text-xs text-[#94A3B8]">
          Nessuna stampa attiva rilevata dall&apos;app desktop in questo momento.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#262E3A]/80">
        <div className="text-xs">
          <span className="inline-flex items-center gap-1 text-[#94A3B8]">
            <Users className="w-3.5 h-3.5" />
            Chi sta stampando:
          </span>{" "}
          <strong className="text-[#E6E9EF]">{claimOwnerName}</strong>
        </div>

        <div className="inline-flex rounded-xl bg-[#0D0F12] p-0.5 border border-[#262E3A]">
          {(
            [
              { id: "self_user", label: "Io" },
              { id: "partner_user", label: partnerName || "Amico" },
              { id: "split5050", label: "50/50" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={busy}
              onClick={() => handleSelect(opt.id)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
                currentAssignment === opt.id
                  ? "bg-[#F97316] text-[#0D0F12]"
                  : "text-[#94A3B8] hover:text-[#E6E9EF]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

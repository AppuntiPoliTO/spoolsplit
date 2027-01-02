import { useEffect, useRef, useState } from "react";
import { Layers, Printer, Users } from "lucide-react";
import type {
  ActivePrintClaim,
  GroupMember,
  GroupRecord,
  PrintAssignment,
  SpoolRow,
} from "../types";
import { animateScaleX } from "../lib/motion";
import { AnimatedGrams } from "./AnimatedGrams";

interface LivePrintCardProps {
  group: GroupRecord;
  spools: SpoolRow[];
  claim: ActivePrintClaim | null;
  members: GroupMember[];
  myUserId: string;
  partnerName: string;
  onUpdateClaim: (assignment: PrintAssignment) => Promise<void>;
}

export function LivePrintCard({
  group,
  spools,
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
    animateScaleX(barRef.current, pct);
  }, [pct]);

  const activeSpools = spools.filter((s) => !s.archived);
  const mountedCount = activeSpools.filter((s) => s.ace_slot !== null).length;
  const shelfCount = activeSpools.filter((s) => s.ace_slot === null).length;

  let myTotal = 0;
  let partnerTotal = 0;
  for (const s of activeSpools) {
    const mine = s.spool_quotas.find((q) => q.user_id === myUserId);
    const partner = s.spool_quotas.find((q) => q.user_id !== myUserId);
    if (mine) myTotal += Number(mine.remaining_grams);
    if (partner) partnerTotal += Number(partner.remaining_grams);
  }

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

  const printerOnline = Boolean(group.connected_printer_online);

  const statusBadge = (() => {
    switch (status) {
      case "printing":
        return {
          label: "In stampa",
          dot: "bg-[#FF5C1B]",
          cls: "bg-[#FF5C1B]/15 text-[#FF8A5C] border-[#FF5C1B]/45",
        };
      case "paused":
        return {
          label: "In pausa",
          dot: "bg-[#E0A44B]",
          cls: "bg-[#E0A44B]/15 text-[#F2C374] border-[#E0A44B]/45",
        };
      case "completed":
        return {
          label: "Completata",
          dot: "bg-[#34D399]",
          cls: "bg-[#34D399]/15 text-[#6EE7B7] border-[#34D399]/40",
        };
      case "cancelled":
        return {
          label: "Annullata",
          dot: "bg-[#F04438]",
          cls: "bg-[#F04438]/15 text-[#FCA5A5] border-[#F04438]/40",
        };
      default:
        return {
          label: printerOnline ? "Collegata" : "In attesa",
          dot: printerOnline ? "bg-[#34D399]" : "bg-[#787168]",
          cls: printerOnline
            ? "bg-[#34D399]/12 text-[#6EE7B7] border-[#34D399]/35"
            : "bg-[#0C0B0A] text-[#A8A095] border-[#2E2A26]",
        };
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
    <section className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-3.5 space-y-3">
      {/* Row 1: Hardware Identity + LED Status */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#0C0B0A] border border-[#2E2A26] flex items-center justify-center shrink-0">
            <Printer className="w-3.5 h-3.5 text-[#FF5C1B]" />
          </div>
          <span className="text-sm font-semibold text-[#F3EFEA] truncate">
            {group.connected_printer_name || "Anycubic Kobra 3"}
          </span>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-medium rounded-full border shrink-0 ${statusBadge.cls}`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dot}`} />
          {statusBadge.label}
        </span>
      </div>

      {/* Row 2: Unified Inventory & Totals Strip */}
      <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-xs">
        <div className="min-w-0">
          <span className="text-[11px] text-[#A8A095] block">Tuo residuo</span>
          <AnimatedGrams
            value={myTotal}
            decimals={0}
            className="text-sm font-semibold text-[#FF5C1B]"
          />
        </div>
        <div className="min-w-0 border-l border-[#2E2A26] pl-2.5">
          <span className="text-[11px] text-[#A8A095] block truncate">
            Quota {partnerName}
          </span>
          <AnimatedGrams
            value={partnerTotal}
            decimals={0}
            className="text-sm font-semibold text-[#5BC0EB]"
          />
        </div>
        <div className="min-w-0 border-l border-[#2E2A26] pl-2.5">
          <span className="text-[11px] text-[#A8A095] block">ACE / Scaf.</span>
          <span className="font-mono tabular-nums text-xs font-medium text-[#F3EFEA]">
            {mountedCount}/4 · {shelfCount}
          </span>
        </div>
      </div>

      {/* Row 3: Live Job Oscilloscope when active or has filename */}
      {claim && (isActive || claim.filename) && (
        <div className="rounded-xl bg-[#1E1B18] border border-[#2E2A26] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono text-[#F3EFEA] truncate">
              {claim.filename ?? "stampa.gcode"}
            </span>
            <span className="font-mono tabular-nums text-[#F3EFEA] font-medium shrink-0">
              {pct.toFixed(0)}%
            </span>
          </div>

          <div className="h-2 w-full rounded-full bg-[#0C0B0A] overflow-hidden border border-[#2E2A26]">
            <div
              ref={barRef}
              className={`h-full w-full ${
                status === "paused" ? "bg-[#E0A44B]" : "bg-[#FF5C1B]"
              }`}
              style={{
                transformOrigin: "left center",
                transform: `scaleX(${pct / 100})`,
              }}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-[#A8A095]">
            <span className="flex items-center gap-1.5 font-mono tabular-nums">
              <Layers className="w-3.5 h-3.5 text-[#FF5C1B]" />
              L{claim.current_layer}/{claim.total_layers}
            </span>
            <span className="font-mono tabular-nums">
              <AnimatedGrams
                value={Number(claim.grams_used_so_far ?? 0)}
                decimals={1}
                className="text-[#F3EFEA] font-semibold"
              />
              {Number(claim.estimated_total_grams ?? 0) > 0 && (
                <span> / {Number(claim.estimated_total_grams).toFixed(1)}g</span>
              )}
            </span>
          </div>
        </div>
      )}

      {/* Row 4: Mechanical 3-position Print Ownership Switch */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#2E2A26]">
        <div className="text-xs">
          <span className="inline-flex items-center gap-1 text-[#A8A095]">
            <Users className="w-3.5 h-3.5" />
            Chi stampa:
          </span>{" "}
          <strong className="text-[#F3EFEA]">{claimOwnerName}</strong>
        </div>

        <div
          role="group"
          aria-label="Assegnazione stampa"
          className="inline-flex rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26]"
        >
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
              aria-pressed={currentAssignment === opt.id}
              onClick={() => handleSelect(opt.id)}
              className={`tactile-btn min-h-[44px] sm:min-h-0 px-3 sm:px-2.5 py-1.5 text-xs font-medium rounded-lg cursor-pointer disabled:opacity-50 ${
                currentAssignment === opt.id
                  ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                  : "text-[#A8A095] hover:text-[#F3EFEA]"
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

import type { SpoolRow } from "../types";

interface SummaryStripProps {
  spools: SpoolRow[];
  myUserId: string;
  partnerName: string;
}

export function SummaryStrip({ spools, myUserId, partnerName }: SummaryStripProps) {
  const active = spools.filter((s) => !s.archived);
  let myTotal = 0;
  let partnerTotal = 0;
  let lowCount = 0;

  for (const s of active) {
    const mine = s.spool_quotas.find((q) => q.user_id === myUserId);
    const partner = s.spool_quotas.find((q) => q.user_id !== myUserId);
    if (mine) {
      myTotal += Number(mine.remaining_grams);
      if (Number(mine.remaining_grams) <= Number(s.low_threshold_grams) || Number(mine.remaining_grams) < 100) {
        lowCount += 1;
      }
    }
    if (partner) {
      partnerTotal += Number(partner.remaining_grams);
    }
  }

  return (
    <section className="grid grid-cols-3 gap-2">
      <div className="rounded-xl border border-[#262E3A] bg-[#14181E] px-3 py-2.5">
        <span className="text-[11px] text-[#94A3B8] block">Bobine attive</span>
        <span className="text-base font-semibold tabular-nums text-[#E6E9EF]">
          {active.length}
        </span>
        {lowCount > 0 && (
          <span className="ml-1.5 text-[11px] text-[#F59E0B] tabular-nums">
            ({lowCount} basse)
          </span>
        )}
      </div>

      <div className="rounded-xl border border-[#262E3A] bg-[#14181E] px-3 py-2.5">
        <span className="text-[11px] text-[#94A3B8] block">Tuo residuo</span>
        <span className="text-base font-semibold tabular-nums text-[#F97316]">
          {myTotal.toFixed(0)}g
        </span>
      </div>

      <div className="rounded-xl border border-[#262E3A] bg-[#14181E] px-3 py-2.5">
        <span className="text-[11px] text-[#94A3B8] block truncate">
          Residuo {partnerName}
        </span>
        <span className="text-base font-semibold tabular-nums text-[#38BDF8]">
          {partnerTotal.toFixed(0)}g
        </span>
      </div>
    </section>
  );
}

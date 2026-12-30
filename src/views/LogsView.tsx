import { useMemo, useState } from "react";
import { LockKeyhole, ShieldCheck } from "lucide-react";
import type { BootstrapSnapshot } from "../types";

interface LogsViewProps {
  snapshot: BootstrapSnapshot;
}

export function LogsView({ snapshot }: LogsViewProps) {
  const [spoolFilter, setSpoolFilter] = useState<string>("all");
  const [userFilter, setUserFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const filtered = useMemo(() => {
    return snapshot.logs.filter((l) => {
      if (spoolFilter !== "all" && l.spool_id !== spoolFilter) return false;
      if (userFilter !== "all" && l.user_id !== userFilter) return false;
      if (statusFilter !== "all" && l.status !== statusFilter) return false;
      return true;
    });
  }, [snapshot.logs, spoolFilter, userFilter, statusFilter]);

  const statusBadge = (status: string) => {
    switch (status) {
      case "completed":
        return { label: "Completata", cls: "bg-[#22C55E]/15 text-[#86EFAC] border-[#22C55E]/40" };
      case "cancelled":
        return { label: "Annullata", cls: "bg-[#EF4444]/15 text-[#FCA5A5] border-[#EF4444]/40" };
      default:
        return { label: "Rettifica", cls: "bg-[#38BDF8]/15 text-[#7DD3FC] border-[#38BDF8]/40" };
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#E6E9EF] flex items-center gap-1.5">
          <ShieldCheck className="w-4 h-4 text-[#22C55E]" />
          Storico log decifrati ({filtered.length})
        </h2>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-3 gap-2 text-xs">
        <select
          value={spoolFilter}
          onChange={(e) => setSpoolFilter(e.target.value)}
          className="rounded-lg bg-[#14181E] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF]"
        >
          <option value="all">Tutte le bobine</option>
          {snapshot.spools.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <select
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
          className="rounded-lg bg-[#14181E] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF]"
        >
          <option value="all">Tutti gli utenti</option>
          {snapshot.group_members.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {m.display_name}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg bg-[#14181E] border border-[#262E3A] px-2.5 py-1.5 text-[#E6E9EF]"
        >
          <option value="all">Tutti gli esiti</option>
          <option value="completed">Completata</option>
          <option value="cancelled">Annullata</option>
          <option value="manual_adjustment">Rettifica</option>
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#262E3A] bg-[#14181E] p-6 text-center text-xs text-[#94A3B8]">
          Nessun log corrispondente ai filtri selezionati.
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((entry) => {
            const badge = statusBadge(entry.status);
            const saved = entry.payload?.saved_grams ?? 0;
            return (
              <div
                key={entry.id}
                className="rounded-xl border border-[#262E3A] bg-[#14181E] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-[#E6E9EF] truncate">
                    {entry.payload?.filename ?? "Record cifrato"}
                  </span>
                  <span className={`px-2 py-0.5 text-[11px] rounded-full border ${badge.cls}`}>
                    {badge.label}
                  </span>
                </div>

                {entry.decrypt_error ? (
                  <p className="flex items-center gap-1.5 text-xs text-[#F59E0B]">
                    <LockKeyhole className="w-3.5 h-3.5" />
                    {entry.decrypt_error}
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
                    <span>
                      {entry.spool_name} · <strong className="text-[#CBD5E1]">{entry.user_display_name}</strong>
                      {entry.payload?.stopped_at_layer != null &&
                        ` · Stop layer ${entry.payload.stopped_at_layer}/${entry.payload.total_layers}`}
                    </span>
                    <span className="tabular-nums">
                      Scalati{" "}
                      <strong className="text-[#E6E9EF]">
                        {entry.grams_deducted.toFixed(1)}g
                      </strong>
                      {entry.status === "cancelled" && saved > 0.05 && (
                        <span className="ml-1.5 text-[#22C55E] font-medium">
                          (risparmiati {saved.toFixed(1)}g)
                        </span>
                      )}
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] text-[#64748B]">
                  <span>{new Date(entry.created_at).toLocaleString("it-IT")}</span>
                  {entry.payload?.notes && <span>{entry.payload.notes}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

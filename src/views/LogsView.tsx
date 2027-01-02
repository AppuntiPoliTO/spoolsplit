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
        return { label: "Completata", cls: "bg-[#34D399]/15 text-[#6EE7B7] border-[#34D399]/40" };
      case "cancelled":
        return { label: "Annullata", cls: "bg-[#F04438]/15 text-[#FCA5A5] border-[#F04438]/40" };
      default:
        return { label: "Rettifica", cls: "bg-[#5BC0EB]/15 text-[#7AD0F2] border-[#5BC0EB]/40" };
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#34D399]" />
          Storico log decifrati ({filtered.length})
        </h2>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-3 gap-2 text-xs">
        <select
          aria-label="Filtra per bobina"
          value={spoolFilter}
          onChange={(e) => setSpoolFilter(e.target.value)}
          className="rounded-xl bg-[#181614] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
        >
          <option value="all">Tutte le bobine</option>
          {snapshot.spools.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filtra per utente"
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
          className="rounded-xl bg-[#181614] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
        >
          <option value="all">Tutti gli utenti</option>
          {snapshot.group_members.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {m.display_name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filtra per esito"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl bg-[#181614] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
        >
          <option value="all">Tutti gli esiti</option>
          <option value="completed">Completata</option>
          <option value="cancelled">Annullata</option>
          <option value="manual_adjustment">Rettifica</option>
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#2E2A26] bg-[#181614] p-6 text-center text-xs text-[#A8A095]">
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
                className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-3.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-[#F3EFEA] truncate">
                    {entry.payload?.filename ?? "Record cifrato"}
                  </span>
                  <span className={`px-2 py-0.5 text-[11px] rounded-full border ${badge.cls}`}>
                    {badge.label}
                  </span>
                </div>

                {entry.decrypt_error ? (
                  <p className="flex items-center gap-1.5 text-xs text-[#E0A44B]">
                    <LockKeyhole className="w-3.5 h-3.5" />
                    {entry.decrypt_error}
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#A8A095]">
                    <span>
                      {entry.spool_name} ·{" "}
                      <strong className="text-[#E6DFD6]">{entry.user_display_name}</strong>
                      {entry.payload?.stopped_at_layer != null &&
                        ` · Stop L${entry.payload.stopped_at_layer}/${entry.payload.total_layers}`}
                    </span>
                    <span className="font-mono tabular-nums">
                      Scalati{" "}
                      <strong className="text-[#F3EFEA]">
                        {entry.grams_deducted.toFixed(1)}g
                      </strong>
                      {entry.status === "cancelled" && saved > 0.05 && (
                        <span className="ml-1.5 text-[#34D399] font-medium">
                          (risparmiati {saved.toFixed(1)}g)
                        </span>
                      )}
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] text-[#908980]">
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

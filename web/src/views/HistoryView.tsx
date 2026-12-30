import { useEffect, useState, type FormEvent } from "react";
import { KeyRound, Lock, ShieldCheck, Unlock } from "lucide-react";
import type {
  EncryptedPrintLogRow,
  GroupMember,
  GroupRecord,
  PrintLogPayload,
  SpoolRow,
} from "../types";
import { decryptLogPayload, deriveGroupKey } from "../lib/crypto";

interface HistoryViewProps {
  group: GroupRecord;
  logs: EncryptedPrintLogRow[];
  spools: SpoolRow[];
  members: GroupMember[];
  groupKey: CryptoKey | null;
  onUnlockKey: (key: CryptoKey, rememberInSession: boolean, passphrase: string) => void;
  onLockKey: () => void;
}

interface DecryptedMapEntry {
  payload?: PrintLogPayload;
  error?: string;
}

export function HistoryView({
  group,
  logs,
  spools,
  members,
  groupKey,
  onUnlockKey,
  onLockKey,
}: HistoryViewProps) {
  const [passphrase, setPassphrase] = useState("");
  const [rememberSession, setRememberSession] = useState(false);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | null>(null);
  const [decryptedMap, setDecryptedMap] = useState<Record<string, DecryptedMapEntry>>({});
  const [statusFilter, setStatusFilter] = useState<string>("all");

  useEffect(() => {
    let cancelled = false;
    async function decryptAll() {
      if (!groupKey) {
        setDecryptedMap({});
        return;
      }
      const next: Record<string, DecryptedMapEntry> = {};
      for (const row of logs) {
        try {
          const payload = await decryptLogPayload<PrintLogPayload>(
            groupKey,
            row.encrypted_payload,
            row.nonce,
            row.group_id,
            row.spool_id,
          );
          next[row.id] = { payload };
        } catch {
          next[row.id] = { error: "Passphrase non valida per questo record" };
        }
      }
      if (!cancelled) {
        setDecryptedMap(next);
      }
    }
    decryptAll();
    return () => {
      cancelled = true;
    };
  }, [groupKey, logs]);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setUnlockErr(null);
    setUnlockBusy(true);
    try {
      const key = await deriveGroupKey(passphrase, group.kdf_salt);
      onUnlockKey(key, rememberSession, passphrase);
      setPassphrase("");
    } catch (err) {
      setUnlockErr(String(err));
    } finally {
      setUnlockBusy(false);
    }
  };

  const filtered = logs.filter((l) =>
    statusFilter === "all" ? true : l.status === statusFilter,
  );

  const badge = (status: string) => {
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
      {/* Optional Passphrase Unlock Card */}
      {!groupKey ? (
        <form
          onSubmit={handleUnlock}
          className="rounded-2xl border border-[#262E3A] bg-[#14181E] p-3.5 space-y-2.5"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[#E6E9EF]">
            <KeyRound className="w-4 h-4 text-[#F97316]" />
            Sblocca dettagli log con Passphrase
          </div>
          <p className="text-[11px] text-[#94A3B8] leading-relaxed">
            Opzionale: decifra nomi file, layer di stop e note solo sul tuo dispositivo con Argon2id + AES-256-GCM.
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              required
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="Passphrase condivisa..."
              className="flex-1 rounded-xl bg-[#0D0F12] border border-[#262E3A] px-3 py-2 text-xs text-[#E6E9EF] focus:outline-none focus:border-[#F97316]"
            />
            <button
              type="submit"
              disabled={unlockBusy}
              className="px-3.5 py-2 rounded-xl bg-[#F97316] hover:bg-[#EA580C] disabled:opacity-50 text-xs font-semibold text-[#0D0F12] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5" />
              {unlockBusy ? "Sblocco..." : "Sblocca"}
            </button>
          </div>
          <label className="flex items-center gap-2 text-[11px] text-[#94A3B8] cursor-pointer">
            <input
              type="checkbox"
              checked={rememberSession}
              onChange={(e) => setRememberSession(e.target.checked)}
              className="accent-[#F97316]"
            />
            Ricorda solo per questa scheda (sessionStorage)
          </label>
          {unlockErr && <p className="text-xs text-[#FCA5A5]">{unlockErr}</p>}
        </form>
      ) : (
        <div className="flex items-center justify-between rounded-xl border border-[#22C55E]/35 bg-[#22C55E]/10 px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-[#86EFAC] font-medium">
            <ShieldCheck className="w-4 h-4" />
            Log decifrati sul dispositivo
          </span>
          <button
            type="button"
            onClick={onLockKey}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#0D0F12] border border-[#262E3A] text-[#CBD5E1] cursor-pointer"
          >
            <Lock className="w-3 h-3" /> Blocca
          </button>
        </div>
      )}

      {/* Filter pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {[
          { id: "all", label: "Tutti" },
          { id: "completed", label: "Completate" },
          { id: "cancelled", label: "Annullate" },
          { id: "manual_adjustment", label: "Rettifiche" },
        ].map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setStatusFilter(f.id)}
            className={`px-3 py-1 rounded-full text-xs font-medium border shrink-0 cursor-pointer ${
              statusFilter === f.id
                ? "bg-[#F97316] border-[#F97316] text-[#0D0F12]"
                : "bg-[#14181E] border-[#262E3A] text-[#94A3B8] hover:text-[#E6E9EF]"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#262E3A] bg-[#14181E] p-6 text-center text-xs text-[#94A3B8]">
          Nessun log presente per questo filtro.
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((row) => {
            const b = badge(row.status);
            const spoolName =
              spools.find((s) => s.id === row.spool_id)?.name ?? "Bobina";
            const userName =
              members.find((m) => m.user_id === row.user_id)?.display_name ?? "Membro";
            const dec = decryptedMap[row.id];
            const saved = dec?.payload?.saved_grams ?? 0;

            return (
              <div
                key={row.id}
                className="rounded-2xl border border-[#262E3A] bg-[#14181E] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-[#E6E9EF] truncate">
                    {dec?.payload ? dec.payload.filename : "Dettagli cifrati (E2EE)"}
                  </span>
                  <span className={`px-2 py-0.5 text-[11px] rounded-full border shrink-0 ${b.cls}`}>
                    {b.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
                  <span>
                    {spoolName} · <strong className="text-[#CBD5E1]">{userName}</strong>
                    {dec?.payload?.stopped_at_layer != null &&
                      ` · Stop layer ${dec.payload.stopped_at_layer}/${dec.payload.total_layers}`}
                  </span>
                  <span className="tabular-nums">
                    Scalati{" "}
                    <strong className="text-[#E6E9EF]">
                      {Number(row.grams_deducted).toFixed(1)}g
                    </strong>
                    {row.status === "cancelled" && saved > 0.05 && (
                      <span className="ml-1.5 text-[#22C55E] font-medium">
                        (risparmiati {saved.toFixed(1)}g)
                      </span>
                    )}
                  </span>
                </div>

                {dec?.error && (
                  <p className="text-[11px] text-[#F59E0B]">{dec.error}</p>
                )}

                <div className="flex items-center justify-between text-[11px] text-[#64748B]">
                  <span>{new Date(row.created_at).toLocaleString("it-IT")}</span>
                  {dec?.payload?.notes && <span>{dec.payload.notes}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

import { useEffect, useState, type FormEvent } from "react";
import { KeyRound, Lock, ShieldCheck, Unlock } from "lucide-react";
import type {
  EncryptedPrintLogRow,
  GroupMember,
  GroupRecord,
  PrintLogPayload,
  SpoolRow,
} from "../types";
import {
  createKeyCanary,
  decryptLogPayload,
  deriveGroupKey,
  verifyKeyCanary,
} from "../lib/crypto";
import { supabase } from "../lib/supabase";

interface HistoryViewProps {
  group: GroupRecord;
  logs: EncryptedPrintLogRow[];
  spools: SpoolRow[];
  members: GroupMember[];
  groupKey: CryptoKey | null;
  onUnlockKey: (
    key: CryptoKey,
    rememberMode: "none" | "session" | "device",
  ) => Promise<void> | void;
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
  const [rememberMode, setRememberMode] = useState<"none" | "session" | "device">("device");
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
      if (group.key_canary && group.key_canary_nonce) {
        await verifyKeyCanary(key, group.id, group.key_canary, group.key_canary_nonce);
      } else {
        if (logs.length > 0) {
          const sample = logs[0];
          try {
            await decryptLogPayload(
              key,
              sample.encrypted_payload,
              sample.nonce,
              sample.group_id,
              sample.spool_id,
            );
          } catch {
            throw new Error(
              "Passphrase errata: impossibile decifrare i log esistenti del gruppo.",
            );
          }
        }
        const canary = await createKeyCanary(key, group.id);
        const { error: canaryErr } = await supabase.rpc("set_group_key_canary", {
          p_group_id: group.id,
          p_canary: canary.ciphertextB64,
          p_nonce: canary.nonceB64,
        });
        if (canaryErr) {
          console.warn("Impossibile salvare canary gruppo:", canaryErr.message);
        }
      }
      await onUnlockKey(key, rememberMode);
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
        return { label: "Completata", cls: "bg-[#34D399]/15 text-[#6EE7B7] border-[#34D399]/40" };
      case "cancelled":
        return { label: "Annullata", cls: "bg-[#F04438]/15 text-[#FCA5A5] border-[#F04438]/40" };
      default:
        return { label: "Rettifica", cls: "bg-[#5BC0EB]/15 text-[#7AD0F2] border-[#5BC0EB]/40" };
    }
  };

  return (
    <div className="space-y-3">
      {!groupKey ? (
        <form
          onSubmit={handleUnlock}
          className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-3.5 space-y-2.5"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F3EFEA]">
            <KeyRound className="w-4 h-4 text-[#FF5C1B]" />
            Sblocca dettagli log con Passphrase
          </div>
          <p className="text-[11px] text-[#A8A095] leading-relaxed">
            Opzionale: decifra nomi file, layer di stop e note solo sul tuo dispositivo con Argon2id + AES-256-GCM.
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              required
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="Passphrase condivisa..."
              className="flex-1 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-xs text-[#F3EFEA]"
            />
            <button
              type="submit"
              disabled={unlockBusy}
              className="tactile-btn px-3.5 py-2 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-xs font-semibold text-[#11100F] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5" />
              {unlockBusy ? "Sblocco..." : "Sblocca"}
            </button>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] text-[#A8A095]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="web-remember-mode"
                checked={rememberMode === "device"}
                onChange={() => setRememberMode("device")}
                className="accent-[#FF5C1B]"
              />
              Ricorda chiave sblocco su questo dispositivo
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="web-remember-mode"
                checked={rememberMode === "session"}
                onChange={() => setRememberMode("session")}
                className="accent-[#FF5C1B]"
              />
              Solo questa scheda
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="web-remember-mode"
                checked={rememberMode === "none"}
                onChange={() => setRememberMode("none")}
                className="accent-[#FF5C1B]"
              />
              Non salvare
            </label>
          </div>
          {unlockErr && (
            <p role="alert" className="text-xs text-[#FCA5A5]">
              {unlockErr}
            </p>
          )}
        </form>
      ) : (
        <div className="flex items-center justify-between rounded-xl border border-[#34D399]/35 bg-[#34D399]/10 px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-[#6EE7B7] font-medium">
            <ShieldCheck className="w-4 h-4" />
            Log decifrati sul dispositivo
          </span>
          <button
            type="button"
            onClick={onLockKey}
            className="tactile-btn inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#0C0B0A] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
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
            className={`tactile-btn px-3 py-1 rounded-full text-xs font-medium border shrink-0 cursor-pointer ${
              statusFilter === f.id
                ? "bg-[#FF5C1B] border-[#FF5C1B] text-[#11100F] font-semibold"
                : "bg-[#181614] border-[#2E2A26] text-[#A8A095] hover:text-[#F3EFEA]"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#2E2A26] bg-[#181614] p-6 text-center text-xs text-[#A8A095]">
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
                className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-3.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-[#F3EFEA] truncate">
                    {dec?.payload ? dec.payload.filename : "Dettagli cifrati (E2EE)"}
                  </span>
                  <span className={`px-2 py-0.5 text-[11px] rounded-full border shrink-0 ${b.cls}`}>
                    {b.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#A8A095]">
                  <span>
                    {spoolName} · <strong className="text-[#E6DFD6]">{userName}</strong>
                    {dec?.payload?.stopped_at_layer != null &&
                      ` · Stop L${dec.payload.stopped_at_layer}/${dec.payload.total_layers}`}
                  </span>
                  <span className="font-mono tabular-nums">
                    Scalati{" "}
                    <strong className="text-[#F3EFEA]">
                      {Number(row.grams_deducted).toFixed(1)}g
                    </strong>
                    {row.status === "cancelled" && saved > 0.05 && (
                      <span className="ml-1.5 text-[#34D399] font-medium">
                        (risparmiati {saved.toFixed(1)}g)
                      </span>
                    )}
                  </span>
                </div>

                {dec?.error && <p className="text-[11px] text-[#E0A44B]">{dec.error}</p>}

                <div className="flex items-center justify-between text-[11px] text-[#908980]">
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

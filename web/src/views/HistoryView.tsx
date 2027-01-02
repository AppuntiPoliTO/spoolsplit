import { useEffect, useState, type FormEvent } from "react";
import { Download, KeyRound, Lock, RotateCcw, Search, ShieldCheck, Unlock, X } from "lucide-react";
import type {
  EncryptedPrintLogRow,
  GroupMember,
  GroupRecord,
  PrintLogPayload,
  SpoolRow,
  UndoDeductionEntry,
} from "../types";
import {
  createKeyCanary,
  decryptLogPayload,
  deriveGroupKey,
  encryptLogPayload,
  verifyKeyCanary,
} from "../lib/crypto";
import { formatUserError } from "../lib/errors";
import { round2 } from "../lib/spoolMath";
import { supabase } from "../lib/supabase";

interface HistoryViewProps {
  group: GroupRecord;
  logs: EncryptedPrintLogRow[];
  spools: SpoolRow[];
  members: GroupMember[];
  myUserId: string;
  groupKey: CryptoKey | null;
  onUnlockKey: (
    key: CryptoKey,
    rememberMode: "none" | "session" | "device",
  ) => Promise<void> | void;
  onLockKey: () => void;
  onDone: () => Promise<void>;
}

interface DecryptedMapEntry {
  payload?: PrintLogPayload;
  error?: string;
}

function csvCell(v: string | number | null | undefined): string {
  const s = String(v ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function HistoryView({
  group,
  logs,
  spools,
  members,
  myUserId,
  groupKey,
  onUnlockKey,
  onLockKey,
  onDone,
}: HistoryViewProps) {
  const [passphrase, setPassphrase] = useState("");
  const [rememberMode, setRememberMode] = useState<"none" | "session" | "device">("device");
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | null>(null);
  const [decryptedMap, setDecryptedMap] = useState<Record<string, DecryptedMapEntry>>({});
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [previewModal, setPreviewModal] = useState<{ src: string; title: string } | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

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
      setUnlockErr(formatUserError(err));
    } finally {
      setUnlockBusy(false);
    }
  };

  const revertedTargetIds = new Set(
    logs.map((l) => l.reverted_log_id).filter((id): id is string => Boolean(id)),
  );

  const handleUndo = async (row: EncryptedPrintLogRow) => {
    if (!groupKey) return;
    setActionErr(null);
    setUndoingId(row.id);
    try {
      const dec = decryptedMap[row.id]?.payload;
      let reverseDeductions: UndoDeductionEntry[] = [];
      if (dec?.undo_deductions && dec.undo_deductions.length > 0) {
        reverseDeductions = dec.undo_deductions.map((d) => ({
          user_id: d.user_id,
          grams: round2(-Number(d.grams)),
        }));
      } else {
        const partner = members.find((m) => m.user_id !== row.user_id);
        const total = Number(row.grams_deducted);
        if (dec?.assignment === "split5050" && partner) {
          const half = round2(total / 2);
          reverseDeductions = [
            { user_id: row.user_id, grams: -half },
            { user_id: partner.user_id, grams: -round2(total - half) },
          ];
        } else if (dec?.assignment === "partner_user" && partner && row.user_id === myUserId) {
          reverseDeductions = [{ user_id: partner.user_id, grams: -total }];
        } else {
          reverseDeductions = [{ user_id: row.user_id, grams: -total }];
        }
      }

      const undoPayload: PrintLogPayload = {
        filename: `Annullamento: ${dec?.filename ?? "Operazione"}`,
        total_layers: 0,
        stopped_at_layer: null,
        slot_breakdown_grams: {},
        expected_grams: -Number(row.grams_deducted),
        actual_grams: -Number(row.grams_deducted),
        saved_grams: 0,
        assignment: dec?.assignment ?? "self_user",
        stop_reason: "Annullamento manuale",
        notes: `Ripristinati ${Math.abs(Number(row.grams_deducted)).toFixed(1)}g`,
      };

      const { ciphertextB64, nonceB64 } = await encryptLogPayload(
        groupKey,
        undoPayload,
        group.id,
        row.spool_id,
      );

      const { error } = await supabase.rpc("undo_print_log", {
        p_undo_log_id: crypto.randomUUID(),
        p_target_log_id: row.id,
        p_group_id: group.id,
        p_spool_id: row.spool_id,
        p_grams_delta: -Number(row.grams_deducted),
        p_encrypted_payload: ciphertextB64,
        p_nonce: nonceB64,
        p_reverse_deductions: reverseDeductions,
      });
      if (error) throw new Error(error.message);
      await onDone();
    } catch (err) {
      setActionErr(formatUserError(err));
    } finally {
      setUndoingId(null);
    }
  };

  const qLower = searchQuery.trim().toLowerCase();
  const filtered = logs.filter((l) => {
    if (statusFilter !== "all" && l.status !== statusFilter) return false;
    if (!qLower) return true;
    const spoolName = spools.find((s) => s.id === l.spool_id)?.name ?? "";
    const dec = decryptedMap[l.id]?.payload;
    return (
      spoolName.toLowerCase().includes(qLower) ||
      (dec?.filename ?? "").toLowerCase().includes(qLower) ||
      (dec?.notes ?? "").toLowerCase().includes(qLower)
    );
  });

  const handleExportCsv = () => {
    const headers = [
      "Data",
      "Stato",
      "File",
      "Bobina",
      "Membro",
      "Grammi",
      "Risparmiati",
      "Note",
    ];
    const rows = filtered.map((row) => {
      const dec = decryptedMap[row.id]?.payload;
      const spoolName = spools.find((s) => s.id === row.spool_id)?.name ?? "Bobina";
      const userName = members.find((m) => m.user_id === row.user_id)?.display_name ?? "Membro";
      return [
        new Date(row.created_at).toISOString(),
        row.status,
        dec?.filename ?? "(cifrato)",
        spoolName,
        userName,
        Number(row.grams_deducted).toFixed(2),
        Number(dec?.saved_grams ?? 0).toFixed(2),
        dec?.notes ?? "",
      ]
        .map(csvCell)
        .join(",");
    });
    const csv = `\uFEFF${headers.join(",")}\n${rows.join("\n")}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `spoolsplit-storico-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const badge = (status: string) => {
    switch (status) {
      case "completed":
        return { label: "Completata", cls: "bg-[var(--ok-soft)] text-[var(--ok)]" };
      case "cancelled":
        return { label: "Annullata", cls: "bg-[var(--danger-soft)] text-[var(--danger)]" };
      case "reverted":
        return { label: "Annullamento", cls: "bg-[var(--warn-soft)] text-[var(--warn)]" };
      default:
        return { label: "Rettifica", cls: "bg-[var(--partner-soft)] text-[var(--partner)]" };
    }
  };

  return (
    <div className="space-y-3">
      {!groupKey ? (
        <form onSubmit={handleUnlock} className="apple-surface rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-1)]">
            <KeyRound className="w-4 h-4 text-[var(--accent)]" />
            Sblocca dettagli log con Passphrase
          </div>
          <p className="text-[11px] text-[var(--ink-2)] leading-relaxed">
            Decifra nomi file, layer di stop e note solo sul tuo dispositivo con Argon2id + AES-256-GCM.
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              required
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="Passphrase condivisa..."
              className="flex-1 rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-3 py-2 text-xs text-[var(--ink-1)]"
            />
            <button
              type="submit"
              disabled={unlockBusy}
              className="tactile-btn px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-xs font-semibold text-[var(--accent-fg)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5" />
              {unlockBusy ? "Sblocco..." : "Sblocca"}
            </button>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] text-[var(--ink-2)]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="web-remember-mode"
                checked={rememberMode === "device"}
                onChange={() => setRememberMode("device")}
                className="accent-[var(--accent)]"
              />
              Ricorda su questo dispositivo
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="web-remember-mode"
                checked={rememberMode === "session"}
                onChange={() => setRememberMode("session")}
                className="accent-[var(--accent)]"
              />
              Solo questa scheda
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="web-remember-mode"
                checked={rememberMode === "none"}
                onChange={() => setRememberMode("none")}
                className="accent-[var(--accent)]"
              />
              Non salvare
            </label>
          </div>
          {unlockErr && (
            <p role="alert" className="text-xs text-[var(--danger)]">
              {unlockErr}
            </p>
          )}
        </form>
      ) : (
        <div className="flex items-center justify-between rounded-xl bg-[var(--ok-soft)] px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-[var(--ok)] font-medium">
            <ShieldCheck className="w-4 h-4" />
            Log decifrati sul dispositivo
          </span>
          <button
            type="button"
            onClick={onLockKey}
            className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--surface-card)] border border-[var(--hairline)] text-[var(--ink-1)] cursor-pointer"
          >
            <Lock className="w-3 h-3" /> Blocca
          </button>
        </div>
      )}

      {actionErr && (
        <div
          role="alert"
          className="rounded-xl bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]"
        >
          {actionErr}
        </div>
      )}

      {/* Search + Export + Filter pills */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-[var(--ink-3)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cerca file, bobina o nota..."
            className="w-full rounded-xl bg-[var(--surface-card)] border border-[var(--hairline)] pl-8 pr-3 py-1.5 text-xs text-[var(--ink-1)]"
          />
        </label>
        <button
          type="button"
          onClick={handleExportCsv}
          disabled={filtered.length === 0}
          className="tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--surface-card)] border border-[var(--hairline)] text-xs font-medium text-[var(--ink-1)] disabled:opacity-45 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
          Esporta CSV
        </button>
      </div>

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
                ? "bg-[var(--accent)] border-transparent text-[var(--accent-fg)] font-semibold"
                : "bg-[var(--surface-card)] border-[var(--hairline)] text-[var(--ink-2)] hover:text-[var(--ink-1)]"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="apple-surface rounded-2xl border-dashed p-6 text-center text-xs text-[var(--ink-2)]">
          Nessun log presente per questo filtro.
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((row) => {
            const b = badge(row.status);
            const spoolName =
              spools.find((s) => s.id === row.spool_id)?.name ?? "Bobina";
            const dec = decryptedMap[row.id];
            const memberName = (uid: string) =>
              members.find((m) => m.user_id === uid)?.display_name ?? "Membro";
            const partnerUid = members.find((m) => m.user_id !== row.user_id)?.user_id;
            const userName = (() => {
              const deds = dec?.payload?.undo_deductions;
              if (deds && deds.length > 1) {
                return deds
                  .map((d) => `${memberName(d.user_id)} (${Number(d.grams).toFixed(1)}g)`)
                  .join(" · ");
              }
              if (deds && deds.length === 1) {
                return memberName(deds[0].user_id);
              }
              if (dec?.payload?.assignment === "partner_user" && partnerUid) {
                return memberName(partnerUid);
              }
              if (dec?.payload?.assignment === "split5050" && partnerUid) {
                return `50/50 (${memberName(row.user_id)} · ${memberName(partnerUid)})`;
              }
              return memberName(row.user_id);
            })();
            const saved = dec?.payload?.saved_grams ?? 0;
            const isRevertedTarget = revertedTargetIds.has(row.id);
            const thumbSrc = dec?.payload?.thumbnail_data_url ?? null;
            const canUndo =
              Boolean(groupKey) &&
              row.status !== "reverted" &&
              !row.reverted_log_id &&
              !isRevertedTarget &&
              (Math.abs(Number(row.grams_deducted)) > 0.01 ||
                row.status === "completed" ||
                row.status === "cancelled");

            return (
              <div key={row.id} className="apple-surface rounded-2xl p-3.5 flex items-start gap-3">
                {thumbSrc && (
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewModal({
                        src: thumbSrc,
                        title: dec?.payload?.filename ?? "Anteprima 3D",
                      })
                    }
                    className="shrink-0 w-12 h-12 rounded-xl overflow-hidden border border-[var(--hairline-strong)] bg-[var(--surface-well)] cursor-zoom-in"
                    title="Ingrandisci anteprima 3D"
                  >
                    <img
                      src={thumbSrc}
                      alt={`Anteprima 3D ${dec?.payload?.filename ?? "stampa"}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                )}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--ink-1)] truncate">
                      {dec?.payload ? dec.payload.filename : "Dettagli cifrati (E2EE)"}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isRevertedTarget && (
                        <span className="px-2 py-0.5 text-[10px] rounded-full bg-[var(--surface-well)] text-[var(--ink-3)]">
                          Annullata
                        </span>
                      )}
                      <span className={`px-2 py-0.5 text-[11px] font-medium rounded-full ${b.cls}`}>
                        {b.label}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-2)]">
                    <span>
                      {spoolName} · <strong className="text-[var(--ink-1)]">{userName}</strong>
                      {dec?.payload?.stopped_at_layer != null &&
                        dec.payload.total_layers > 0 &&
                        ` · Stop L${dec.payload.stopped_at_layer}/${dec.payload.total_layers}`}
                    </span>
                    <span className="tabular-nums">
                      {Number(row.grams_deducted) < 0 ? "Ripristinati" : "Scalati"}{" "}
                      <strong className="text-[var(--ink-1)]">
                        {Math.abs(Number(row.grams_deducted)).toFixed(1)}g
                      </strong>
                      {row.status === "cancelled" && saved > 0.05 && (
                        <span className="ml-1.5 text-[var(--ok)] font-medium">
                          (risparmiati {saved.toFixed(1)}g)
                        </span>
                      )}
                    </span>
                  </div>

                  {dec?.error && (
                    <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-[var(--warn)]">
                      <span>{dec.error}</span>
                      <button
                        type="button"
                        onClick={onLockKey}
                        className="underline font-medium cursor-pointer"
                      >
                        Reinserisci passphrase
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ink-3)] pt-0.5">
                    <span>{new Date(row.created_at).toLocaleString("it-IT")}</span>
                    <div className="flex items-center gap-2">
                      {dec?.payload?.notes && (
                        <span className="text-[var(--ink-2)] truncate max-w-[200px]">
                          {dec.payload.notes}
                        </span>
                      )}
                      {canUndo && (
                        <button
                          type="button"
                          disabled={undoingId === row.id}
                          onClick={() => handleUndo(row)}
                          className="tactile-btn inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[var(--surface-well)] hover:border-[var(--hairline-strong)] border border-[var(--hairline)] text-[var(--ink-1)] cursor-pointer disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3 text-[var(--accent)]" />
                          {undoingId === row.id ? "..." : "Annulla"}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {previewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Anteprima 3D ${previewModal.title}`}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewModal(null)}
        >
          <div
            className="max-w-md w-full rounded-2xl apple-surface p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs font-semibold truncate text-[var(--ink-1)]">
                {previewModal.title}
              </span>
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="tactile-btn p-1.5 rounded-lg text-[var(--ink-2)] cursor-pointer"
                aria-label="Chiudi anteprima"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-xl overflow-hidden bg-[var(--surface-well)] flex items-center justify-center">
              <img
                src={previewModal.src}
                alt={previewModal.title}
                className="max-h-[60vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

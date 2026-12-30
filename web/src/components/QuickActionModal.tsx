import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, SlidersHorizontal, X } from "lucide-react";
import type { GroupMember, GroupRecord, PrintLogPayload, SpoolRow } from "../types";
import { supabase } from "../lib/supabase";
import { deriveGroupKey, encryptLogPayload } from "../lib/crypto";
import { animateSheetEnter } from "../lib/motion";

interface QuickActionModalProps {
  open: boolean;
  initialTab: "new_spool" | "adjust";
  initialSpool: SpoolRow | null;
  initialAceSlot?: number | null;
  group: GroupRecord;
  members: GroupMember[];
  spools: SpoolRow[];
  myUserId: string;
  groupKey: CryptoKey | null;
  onUnlockKey: (key: CryptoKey, rememberInSession: boolean, passphrase: string) => void;
  onClose: () => void;
  onDone: () => Promise<void>;
}

export function QuickActionModal({
  open,
  initialTab,
  initialSpool,
  initialAceSlot,
  group,
  members,
  spools,
  myUserId,
  groupKey,
  onUnlockKey,
  onClose,
  onDone,
}: QuickActionModalProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<"new_spool" | "adjust">(initialTab);

  const [name, setName] = useState("");
  const [material, setMaterial] = useState("PLA+");
  const [colorHex, setColorHex] = useState("#FF5C1B");
  const [totalGrams, setTotalGrams] = useState("1000");
  const [myHalf, setMyHalf] = useState("500");
  const [aceSlot, setAceSlot] = useState("1");
  const [lowThreshold, setLowThreshold] = useState("50");

  const [adjustSpoolId, setAdjustSpoolId] = useState<string>("");
  const [adjustUserId, setAdjustUserId] = useState<string>(myUserId);
  const [adjustGrams, setAdjustGrams] = useState("");
  const [adjustNotes, setAdjustNotes] = useState("");
  const [inlinePassphrase, setInlinePassphrase] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setError(null);
      setAceSlot(initialAceSlot ? String(initialAceSlot) : "1");
      setAdjustSpoolId(initialSpool?.id ?? spools.find((s) => !s.archived)?.id ?? "");
      setAdjustUserId(myUserId);
      animateSheetEnter(sheetRef.current);
    }
  }, [open, initialTab, initialSpool, initialAceSlot, spools, myUserId]);

  if (!open) return null;

  const handleCreateSpool = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const total = Math.max(10, Number(totalGrams) || 1000);
      const mine = Math.max(0, Math.min(total, Number(myHalf) || total / 2));
      const partner = members.find((m) => m.user_id !== myUserId);

      const quotas = partner
        ? [
            { user_id: myUserId, initial_grams: mine },
            { user_id: partner.user_id, initial_grams: Number((total - mine).toFixed(2)) },
          ]
        : [{ user_id: myUserId, initial_grams: mine }];

      const { error: rpcErr } = await supabase.rpc("create_spool_with_quotas", {
        p_group_id: group.id,
        p_name: name.trim(),
        p_material: material.trim(),
        p_color_hex: colorHex,
        p_initial_total_grams: total,
        p_ace_slot: aceSlot ? Number(aceSlot) : null,
        p_low_threshold_grams: Math.max(0, Number(lowThreshold) || 50),
        p_quotas: quotas,
        p_ace_sku: null,
        p_source: "manual",
      });

      if (rpcErr) throw new Error(rpcErr.message);

      setName("");
      await onDone();
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAdjust = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const grams = Number(adjustGrams);
    if (!Number.isFinite(grams) || grams === 0) {
      setError("Inserisci un valore di grammi valido (es. 15 oppure -10).");
      return;
    }
    if (!adjustSpoolId) {
      setError("Seleziona una bobina.");
      return;
    }

    setBusy(true);
    try {
      let key = groupKey;
      if (!key) {
        if (!inlinePassphrase.trim()) {
          throw new Error("Inserisci la passphrase condivisa per cifrare la rettifica.");
        }
        key = await deriveGroupKey(inlinePassphrase, group.kdf_salt);
        onUnlockKey(key, false, inlinePassphrase);
        setInlinePassphrase("");
      }

      const payload: PrintLogPayload = {
        filename: "Rettifica manuale",
        total_layers: 0,
        stopped_at_layer: null,
        slot_breakdown_grams: {},
        expected_grams: grams,
        actual_grams: grams,
        saved_grams: 0,
        assignment: adjustUserId === myUserId ? "self_user" : "partner_user",
        stop_reason: "Rettifica rapida da smartphone",
        notes: adjustNotes.trim(),
      };

      const { ciphertextB64, nonceB64 } = await encryptLogPayload(
        key,
        payload,
        group.id,
        adjustSpoolId,
      );

      const { error: rpcErr } = await supabase.rpc("record_print_usage", {
        p_log_id: crypto.randomUUID(),
        p_group_id: group.id,
        p_spool_id: adjustSpoolId,
        p_status: "manual_adjustment",
        p_grams_deducted: grams,
        p_encrypted_payload: ciphertextB64,
        p_nonce: nonceB64,
        p_deductions: [{ user_id: adjustUserId, grams }],
        p_cloud_project_id: null,
      });

      if (rpcErr) throw new Error(rpcErr.message);

      setAdjustGrams("");
      setAdjustNotes("");
      await onDone();
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div
        ref={sheetRef}
        className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5 pb-safe"
      >
        <div className="flex items-center justify-between">
          <div className="inline-flex rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26]">
            <button
              type="button"
              onClick={() => setTab("new_spool")}
              className={`tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                tab === "new_spool"
                  ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                  : "text-[#A8A095]"
              }`}
            >
              <Plus className="w-3.5 h-3.5" /> Nuova bobina
            </button>
            <button
              type="button"
              onClick={() => setTab("adjust")}
              className={`tactile-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                tab === "adjust"
                  ? "bg-[#FF5C1B] text-[#11100F] font-semibold"
                  : "text-[#A8A095]"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" /> Rettifica grammi
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tactile-btn p-1.5 rounded-lg text-[#A8A095] hover:text-[#F3EFEA] cursor-pointer"
            aria-label="Chiudi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {tab === "new_spool" ? (
          <form onSubmit={handleCreateSpool} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Nome bobina</span>
                <input
                  type="text"
                  required
                  placeholder="es. PLA+ Verde"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Materiale</span>
                <input
                  type="text"
                  required
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                />
              </label>
            </div>

            <div className="grid grid-cols-4 gap-2">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Colore</span>
                <input
                  type="color"
                  value={colorHex}
                  onChange={(e) => setColorHex(e.target.value)}
                  className="w-full h-9 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] p-0.5 cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Totale (g)</span>
                <input
                  type="number"
                  min={10}
                  value={totalGrams}
                  onChange={(e) => {
                    setTotalGrams(e.target.value);
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) setMyHalf(String(Math.round(n / 2)));
                  }}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 font-mono text-[#F3EFEA] tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">Tua (g)</span>
                <input
                  type="number"
                  min={0}
                  value={myHalf}
                  onChange={(e) => setMyHalf(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 font-mono text-[#F3EFEA] tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#A8A095]">ACE Pro</span>
                <select
                  value={aceSlot}
                  onChange={(e) => setAceSlot(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2 py-2 text-[#F3EFEA]"
                >
                  <option value="">Scaffale</option>
                  <option value="1">ACE #1</option>
                  <option value="2">ACE #2</option>
                  <option value="3">ACE #3</option>
                  <option value="4">ACE #4</option>
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[#A8A095]">Soglia avviso critico (g)</span>
              <input
                type="number"
                min={0}
                value={lowThreshold}
                onChange={(e) => setLowThreshold(e.target.value)}
                className="w-28 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 font-mono text-[#F3EFEA] tabular-nums"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
            >
              {busy ? "Creazione..." : "Crea bobina condivisa"}
            </button>
          </form>
        ) : (
          <form onSubmit={handleAdjust} className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span className="text-[#A8A095]">Bobina</span>
              <select
                value={adjustSpoolId}
                onChange={(e) => setAdjustSpoolId(e.target.value)}
                className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
              >
                {spools
                  .filter((s) => !s.archived)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.material})
                    </option>
                  ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-[#A8A095]">Quota di</span>
                <select
                  value={adjustUserId}
                  onChange={(e) => setAdjustUserId(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                >
                  {members.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.display_name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[#A8A095]">Grammi da scalare</span>
                <input
                  type="number"
                  step="0.5"
                  required
                  placeholder="es. 12 o -5"
                  value={adjustGrams}
                  onChange={(e) => setAdjustGrams(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 font-mono text-[#F3EFEA] tabular-nums"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[#A8A095]">Nota (cifrata E2EE)</span>
              <input
                type="text"
                placeholder="es. Pesata bilancia / scarto spurgo"
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
                className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
              />
            </label>

            {!groupKey && (
              <label className="block space-y-1">
                <span className="text-[#A8A095]">
                  Passphrase condivisa (per cifrare il log)
                </span>
                <input
                  type="password"
                  required
                  value={inlinePassphrase}
                  onChange={(e) => setInlinePassphrase(e.target.value)}
                  placeholder="Passphrase del gruppo"
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                />
              </label>
            )}

            <button
              type="submit"
              disabled={busy}
              className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
            >
              {busy ? "Salvataggio..." : "Registra rettifica cifrata"}
            </button>
          </form>
        )}

        {error && (
          <p className="rounded-xl border border-[#F04438]/40 bg-[#F04438]/10 p-2.5 text-xs text-[#FECACA]">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

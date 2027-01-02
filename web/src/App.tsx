import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Disc,
  Eye,
  EyeOff,
  History,
  Layers,
  Lock,
  LogOut,
  PackageOpen,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Scale,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { supabase } from "./lib/supabase";
import {
  bytesToBase64,
  createKeyCanary,
  decryptLogPayload,
  deriveGroupKey,
  encryptLogPayload,
  exportRawKeyB64,
  importRawKeyB64,
  verifyKeyCanary,
} from "./lib/crypto";
import { staggerCards } from "./lib/motion";
import { computeFriendBalanceFromQuotas, computeQuotaSplit, round2 } from "./lib/spoolMath";
import type {
  ActivePrintClaim,
  EncryptedPrintLogRow,
  GroupMember,
  GroupRecord,
  PrintAssignment,
  PrintLogPayload,
  SpoolRow,
} from "./types";
import { LoginView } from "./views/LoginView";
import { HistoryView } from "./views/HistoryView";
import { LivePrintCard } from "./components/LivePrintCard";
import { SpoolCard, type WebSpoolActionTab } from "./components/SpoolCard";
import { QuickActionModal } from "./components/QuickActionModal";

type Tab = "spools" | "history";

const ACTIVE_GROUP_KEY_PREFIX = "spoolsplit_web_active_group_";
const DEVICE_KEY_PREFIX = "spoolsplit_web_key_";
const SESSION_KEY_PREFIX = "spoolsplit_web_session_key_";
const LEGACY_SESSION_PASS_KEY = "spoolsplit_web_pass_";

const GROUP_SELECT =
  "id,name,invite_code,kdf_salt,key_canary,key_canary_nonce,created_by,created_at,connected_printer_name,connected_printer_online,ace_slots_snapshot";

const SPOOL_SELECT =
  "id,group_id,name,material,color_hex,initial_total_grams,ace_slot,last_ace_slot,ace_sku,source,low_threshold_grams,archived,needs_setup,partner_reserved_remaining,updated_at,spool_quotas(id,group_id,spool_id,user_id,initial_grams,remaining_grams,updated_at)";

export function App() {
  const bayGridRef = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [activeGroup, setActiveGroup] = useState<GroupRecord | null>(null);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [spools, setSpools] = useState<SpoolRow[]>([]);
  const [claim, setClaim] = useState<ActivePrintClaim | null>(null);
  const [logs, setLogs] = useState<EncryptedPrintLogRow[]>([]);

  const [groupKey, setGroupKey] = useState<CryptoKey | null>(null);
  const [tab, setTab] = useState<Tab>("spools");
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [groupLoadError, setGroupLoadError] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<WebSpoolActionTab>("new_spool");
  const [modalSpool, setModalSpool] = useState<SpoolRow | null>(null);
  const [modalAceSlot, setModalAceSlot] = useState<number | null>(null);

  const [groupDrawerOpen, setGroupDrawerOpen] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [settleModalOpen, setSettleModalOpen] = useState(false);
  const [settlingBalance, setSettlingBalance] = useState(false);
  const [settleErr, setSettleErr] = useState<string | null>(null);
  const [settlePassphrase, setSettlePassphrase] = useState("");
  const [settleRemember, setSettleRemember] = useState(true);

  const [onboardMode, setOnboardMode] = useState<"create" | "join">("create");
  const [groupNameInput, setGroupNameInput] = useState("Kobra 3 Condivisa");
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [inviteCodeInput, setInviteCodeInput] = useState("");
  const [onboardPassphrase, setOnboardPassphrase] = useState("");
  const [onboardConfirmPassphrase, setOnboardConfirmPassphrase] = useState("");
  const [showOnboardPass, setShowOnboardPass] = useState(false);
  const [onboardRemember, setOnboardRemember] = useState(true);
  const [onboardBusy, setOnboardBusy] = useState(false);
  const [onboardErr, setOnboardErr] = useState<string | null>(null);

  const groupDrawerRef = useRef<HTMLDivElement>(null);
  const settleDialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (!nextSession) {
        setGroupKey(null);
        setGroups([]);
        setActiveGroup(null);
        setMembers([]);
        setSpools([]);
        setClaim(null);
        setLogs([]);
      }
    });
    return () => {
      sub.subscription.unsubscribe();
    };
  }, []);

  const restoreSavedKeyForGroup = useCallback(
    async (userId: string, grp: GroupRecord): Promise<CryptoKey | null> => {
      const deviceRaw = localStorage.getItem(`${DEVICE_KEY_PREFIX}${userId}_${grp.id}`);
      const sessionRaw = sessionStorage.getItem(`${SESSION_KEY_PREFIX}${grp.id}`);
      const legacyPass = sessionStorage.getItem(`${LEGACY_SESSION_PASS_KEY}${grp.id}`);

      let candidate: CryptoKey | null = null;
      try {
        if (deviceRaw) {
          candidate = await importRawKeyB64(deviceRaw);
        } else if (sessionRaw) {
          candidate = await importRawKeyB64(sessionRaw);
        } else if (legacyPass) {
          candidate = await deriveGroupKey(legacyPass, grp.kdf_salt);
        }
      } catch {
        localStorage.removeItem(`${DEVICE_KEY_PREFIX}${userId}_${grp.id}`);
        sessionStorage.removeItem(`${SESSION_KEY_PREFIX}${grp.id}`);
        sessionStorage.removeItem(`${LEGACY_SESSION_PASS_KEY}${grp.id}`);
        return null;
      }

      if (!candidate) return null;

      if (grp.key_canary && grp.key_canary_nonce) {
        try {
          await verifyKeyCanary(candidate, grp.id, grp.key_canary, grp.key_canary_nonce);
        } catch {
          localStorage.removeItem(`${DEVICE_KEY_PREFIX}${userId}_${grp.id}`);
          sessionStorage.removeItem(`${SESSION_KEY_PREFIX}${grp.id}`);
          sessionStorage.removeItem(`${LEGACY_SESSION_PASS_KEY}${grp.id}`);
          return null;
        }
      }
      return candidate;
    },
    [],
  );

  const loadGroupData = useCallback(async (groupId: string) => {
    const [grpRes, membersRes, spoolsRes, claimRes, logsRes] = await Promise.all([
      supabase.from("groups").select(GROUP_SELECT).eq("id", groupId).maybeSingle(),
      supabase
        .from("group_members")
        .select("group_id,user_id,display_name,role,joined_at")
        .eq("group_id", groupId),
      supabase
        .from("spools")
        .select(SPOOL_SELECT)
        .eq("group_id", groupId)
        .order("updated_at", { ascending: false }),
      supabase
        .from("active_print_claim")
        .select(
          "group_id,cloud_project_id,filename,claimed_by_user_id,split_mode,status,progress_percent,current_layer,total_layers,grams_used_so_far,estimated_total_grams,spool_id,updated_at",
        )
        .eq("group_id", groupId)
        .maybeSingle(),
      supabase
        .from("encrypted_print_logs")
        .select(
          "id,group_id,spool_id,user_id,status,grams_deducted,encrypted_payload,nonce,cloud_project_id,created_at",
        )
        .eq("group_id", groupId)
        .order("created_at", { ascending: false })
        .limit(100),
    ]);

    if (grpRes.data) setActiveGroup(grpRes.data as GroupRecord);
    if (membersRes.data) setMembers(membersRes.data as GroupMember[]);
    if (spoolsRes.data) setSpools(spoolsRes.data as SpoolRow[]);
    if (claimRes.data !== undefined) setClaim(claimRes.data as ActivePrintClaim | null);
    if (logsRes.data) setLogs(logsRes.data as EncryptedPrintLogRow[]);
  }, []);

  const loadGroupsAndRestore = useCallback(
    async (preferredGroupId?: string) => {
      if (!session) return;
      setRefreshing(true);
      setGroupLoadError(null);
      try {
        const { data: grpList, error } = await supabase
          .from("groups")
          .select(GROUP_SELECT)
          .order("created_at", { ascending: true });

        if (error) {
          throw new Error(error.message);
        }

        const list = (grpList ?? []) as GroupRecord[];
        setGroups(list);

        const storedPreferred = localStorage.getItem(
          `${ACTIVE_GROUP_KEY_PREFIX}${session.user.id}`,
        );
        const targetId = preferredGroupId ?? activeGroup?.id ?? storedPreferred;
        const selected =
          (targetId ? list.find((g) => g.id === targetId) : undefined) ?? list[0] ?? null;

        setActiveGroup(selected);

        if (selected) {
          localStorage.setItem(`${ACTIVE_GROUP_KEY_PREFIX}${session.user.id}`, selected.id);
          await loadGroupData(selected.id);
          if (!groupKey || (activeGroup && activeGroup.id !== selected.id)) {
            const restored = await restoreSavedKeyForGroup(session.user.id, selected);
            setGroupKey(restored);
          }
        }
      } catch (err) {
        setGroupLoadError(
          `Impossibile caricare i gruppi (${err instanceof Error ? err.message : String(err)}).`,
        );
      } finally {
        setRefreshing(false);
      }
    },
    [session, activeGroup, groupKey, loadGroupData, restoreSavedKeyForGroup],
  );

  useEffect(() => {
    if (session) {
      loadGroupsAndRestore();
    }
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!session || !activeGroup) return;

    const gid = activeGroup.id;
    const channel = supabase
      .channel(`spoolsplit-live-${gid}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "groups", filter: `id=eq.${gid}` },
        (payload) => {
          if (payload.new && typeof payload.new === "object") {
            setActiveGroup(payload.new as GroupRecord);
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "group_members", filter: `group_id=eq.${gid}` },
        () => loadGroupData(gid),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "spools", filter: `group_id=eq.${gid}` },
        () => loadGroupData(gid),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "spool_quotas", filter: `group_id=eq.${gid}` },
        () => loadGroupData(gid),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "active_print_claim", filter: `group_id=eq.${gid}` },
        (payload) => {
          if (payload.new && typeof payload.new === "object") {
            setClaim(payload.new as ActivePrintClaim);
          } else {
            loadGroupData(gid);
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "encrypted_print_logs",
          filter: `group_id=eq.${gid}`,
        },
        () => loadGroupData(gid),
      )
      .subscribe((status) => {
        setRealtimeConnected(status === "SUBSCRIBED");
      });

    return () => {
      setRealtimeConnected(false);
      supabase.removeChannel(channel);
    };
  }, [session, activeGroup?.id, loadGroupData]);

  const activeSpoolsCount = spools.filter((s) => !s.archived && s.ace_slot !== null).length;
  useEffect(() => {
    if (activeGroup && tab === "spools") {
      staggerCards(bayGridRef.current, "[data-bench-bay]");
    }
  }, [activeGroup?.id, tab, activeSpoolsCount]);

  const persistKeyForGroup = useCallback(
    async (
      key: CryptoKey,
      groupId: string,
      rememberMode: "none" | "session" | "device",
    ) => {
      if (!session) return;
      const rawB64 = await exportRawKeyB64(key);
      if (rememberMode === "device") {
        localStorage.setItem(`${DEVICE_KEY_PREFIX}${session.user.id}_${groupId}`, rawB64);
        sessionStorage.setItem(`${SESSION_KEY_PREFIX}${groupId}`, rawB64);
      } else if (rememberMode === "session") {
        sessionStorage.setItem(`${SESSION_KEY_PREFIX}${groupId}`, rawB64);
      }
    },
    [session],
  );

  const handleUnlockKey = useCallback(
    async (key: CryptoKey, rememberMode: "none" | "session" | "device") => {
      setGroupKey(key);
      if (activeGroup) {
        await persistKeyForGroup(key, activeGroup.id, rememberMode);
      }
    },
    [activeGroup, persistKeyForGroup],
  );

  const handleLockKey = useCallback(() => {
    setGroupKey(null);
    if (activeGroup) {
      sessionStorage.removeItem(`${SESSION_KEY_PREFIX}${activeGroup.id}`);
      sessionStorage.removeItem(`${LEGACY_SESSION_PASS_KEY}${activeGroup.id}`);
      if (session) {
        localStorage.removeItem(`${DEVICE_KEY_PREFIX}${session.user.id}_${activeGroup.id}`);
      }
    }
  }, [activeGroup, session]);

  useEffect(() => {
    if (!groupDrawerOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => groupDrawerRef.current?.focus(), 0);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !onboardBusy) setGroupDrawerOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [groupDrawerOpen, onboardBusy]);

  useEffect(() => {
    if (!settleModalOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    setSettleErr(null);
    setSettlePassphrase("");
    const t = setTimeout(() => settleDialogRef.current?.focus(), 0);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !settlingBalance) setSettleModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [settleModalOpen, settlingBalance]);

  const handleGroupOnboard = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setOnboardErr(null);
    if (onboardMode === "create" && onboardPassphrase !== onboardConfirmPassphrase) {
      setOnboardErr("Le due passphrase non coincidono.");
      return;
    }
    setOnboardBusy(true);
    try {
      let targetGroup: GroupRecord;
      if (onboardMode === "create") {
        const saltBytes = new Uint8Array(16);
        crypto.getRandomValues(saltBytes);
        const kdfSalt = bytesToBase64(saltBytes);
        const { data: grp, error } = await supabase.rpc("create_group_with_owner", {
          p_name: groupNameInput.trim(),
          p_kdf_salt: kdfSalt,
          p_display_name: displayNameInput.trim(),
        });
        if (error) throw new Error(error.message);
        targetGroup = grp as GroupRecord;
        const key = await deriveGroupKey(onboardPassphrase, targetGroup.kdf_salt);
        const canary = await createKeyCanary(key, targetGroup.id);
        await supabase.rpc("set_group_key_canary", {
          p_group_id: targetGroup.id,
          p_canary: canary.ciphertextB64,
          p_nonce: canary.nonceB64,
        });
        setGroupKey(key);
        await persistKeyForGroup(key, targetGroup.id, onboardRemember ? "device" : "session");
      } else {
        const { data: grp, error } = await supabase.rpc("join_group_by_invite", {
          p_invite_code: inviteCodeInput.trim().toUpperCase(),
          p_display_name: displayNameInput.trim(),
        });
        if (error) throw new Error(error.message);
        targetGroup = grp as GroupRecord;
        localStorage.setItem(`${ACTIVE_GROUP_KEY_PREFIX}${session.user.id}`, targetGroup.id);

        const key = await deriveGroupKey(onboardPassphrase, targetGroup.kdf_salt);
        if (targetGroup.key_canary && targetGroup.key_canary_nonce) {
          await verifyKeyCanary(
            key,
            targetGroup.id,
            targetGroup.key_canary,
            targetGroup.key_canary_nonce,
          );
        } else {
          const canary = await createKeyCanary(key, targetGroup.id);
          await supabase.rpc("set_group_key_canary", {
            p_group_id: targetGroup.id,
            p_canary: canary.ciphertextB64,
            p_nonce: canary.nonceB64,
          });
        }
        setGroupKey(key);
        await persistKeyForGroup(key, targetGroup.id, onboardRemember ? "device" : "session");
      }

      setOnboardPassphrase("");
      setOnboardConfirmPassphrase("");
      setGroupDrawerOpen(false);
      await loadGroupsAndRestore(targetGroup.id);
    } catch (err) {
      setOnboardErr(err instanceof Error ? err.message : String(err));
    } finally {
      setOnboardBusy(false);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#11100F] flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-3">
          <div className="h-9 w-36 rounded-xl bg-[#181614] border border-[#2E2A26] animate-pulse" />
          <div className="h-28 w-full rounded-2xl bg-[#181614] border border-[#2E2A26] animate-pulse" />
          <div className="h-36 w-full rounded-2xl bg-[#181614] border border-[#2E2A26] animate-pulse" />
        </div>
      </div>
    );
  }

  if (!session) {
    return <LoginView />;
  }

  const myUserId = session.user.id;
  const partner = members.find((m) => m.user_id !== myUserId);
  const partnerName = partner?.display_name ?? "Amico";
  const activeSpools = spools.filter((s) => !s.archived);
  const mountedSpools = activeSpools.filter((s) => s.ace_slot !== null);
  const shelfSpools = activeSpools.filter((s) => s.ace_slot === null);
  const archivedSpools = spools.filter((s) => s.archived);

  const friendBalance = computeFriendBalanceFromQuotas(
    spools.map((s) => ({
      id: s.id,
      name: s.name,
      archived: s.archived,
      quotas: s.spool_quotas.map((q) => ({
        user_id: q.user_id,
        remaining_grams: Number(q.remaining_grams),
      })),
    })),
    myUserId,
    partner?.user_id ?? null,
  );

  const handleUpdateClaim = async (assignment: PrintAssignment) => {
    if (!activeGroup) return;
    setActionErr(null);
    const partnerUid = partner?.user_id ?? myUserId;
    const claimedUid = assignment === "partner_user" ? partnerUid : myUserId;
    const splitMode = assignment === "split5050" ? "shared_50_50" : "owner";

    const { data, error } = await supabase.rpc("upsert_active_print_claim", {
      p_group_id: activeGroup.id,
      p_cloud_project_id: claim?.cloud_project_id ?? null,
      p_filename: claim?.filename ?? null,
      p_claimed_by_user_id: claimedUid,
      p_split_mode: splitMode,
    });
    if (error) {
      setActionErr(`Errore aggiornamento stampa: ${error.message}`);
      return;
    }
    if (data) {
      setClaim(data as ActivePrintClaim);
    }
  };

  const handleMoveSlot = async (spoolId: string, newAceSlot: number | null) => {
    if (!activeGroup) return;
    setActionErr(null);
    const { error } = await supabase.rpc("move_spool_slot", {
      p_spool_id: spoolId,
      p_new_ace_slot: newAceSlot,
    });
    if (error) {
      setActionErr(`Errore spostamento bobina: ${error.message}`);
      return;
    }
    await loadGroupData(activeGroup.id);
  };

  const handleArchiveSpool = async (spoolId: string, archived = true) => {
    if (!activeGroup) return;
    setActionErr(null);
    const { error } = await supabase
      .from("spools")
      .update({
        archived,
        ...(archived ? { ace_slot: null } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", spoolId);
    if (error) {
      setActionErr(`Errore archiviazione bobina: ${error.message}`);
      return;
    }
    await loadGroupData(activeGroup.id);
  };

  const handleQuickConfirmNew = async (spool: SpoolRow) => {
    if (!activeGroup) return;
    setActionErr(null);
    const nom = Number(spool.initial_total_grams || 1000);
    const split = computeQuotaSplit({
      nominalGrams: nom,
      actualRemainingGrams: nom,
      splitMode: "split_50_50",
      myUserId,
      partnerUserId: partner?.user_id ?? null,
    });

    let encPayload: string | null = null;
    let nonce: string | null = null;
    if (groupKey) {
      const payload: PrintLogPayload = {
        filename: "Calibrazione bobina",
        total_layers: 0,
        stopped_at_layer: null,
        slot_breakdown_grams: {},
        expected_grams: nom,
        actual_grams: nom,
        saved_grams: 0,
        assignment: "split5050",
        stop_reason: "Setup iniziale confermato",
        notes: "Confermata bobina nuova 100% (50/50)",
      };
      const enc = await encryptLogPayload(groupKey, payload, activeGroup.id, spool.id);
      encPayload = enc.ciphertextB64;
      nonce = enc.nonceB64;
    }

    const { error } = await supabase.rpc("calibrate_spool_quotas", {
      p_spool_id: spool.id,
      p_new_quotas: split.quotas,
      p_partner_reserved_remaining: split.partnerReservedRemaining,
      p_needs_setup: false,
      p_log_id: encPayload ? crypto.randomUUID() : null,
      p_encrypted_payload: encPayload,
      p_nonce: nonce,
    });
    if (error) {
      setActionErr(error.message);
      return;
    }
    await loadGroupData(activeGroup.id);
  };

  const handleSettleBalance = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!activeGroup || friendBalance.per_spool_debts.length === 0) return;
    setSettleErr(null);
    setSettlingBalance(true);
    try {
      let activeKey = groupKey;
      if (!activeKey) {
        if (!settlePassphrase.trim()) {
          throw new Error("Inserisci la passphrase condivisa per cifrare la compensazione.");
        }
        const derived = await deriveGroupKey(settlePassphrase, activeGroup.kdf_salt);
        if (activeGroup.key_canary && activeGroup.key_canary_nonce) {
          await verifyKeyCanary(
            derived,
            activeGroup.id,
            activeGroup.key_canary,
            activeGroup.key_canary_nonce,
          );
        } else {
          if (logs.length > 0) {
            const sample = logs[0];
            try {
              await decryptLogPayload(
                derived,
                sample.encrypted_payload,
                sample.nonce,
                sample.group_id,
                sample.spool_id,
              );
            } catch {
              throw new Error("Passphrase errata: impossibile sbloccare il gruppo.");
            }
          }
          const canary = await createKeyCanary(derived, activeGroup.id);
          const { error: canaryErr } = await supabase.rpc("set_group_key_canary", {
            p_group_id: activeGroup.id,
            p_canary: canary.ciphertextB64,
            p_nonce: canary.nonceB64,
          });
          if (canaryErr) {
            throw new Error(`Impossibile salvare verifica chiave: ${canaryErr.message}`);
          }
        }
        await handleUnlockKey(derived, settleRemember ? "device" : "session");
        activeKey = derived;
        setSettlePassphrase("");
      }

      for (const debt of friendBalance.per_spool_debts) {
        const targetSpool = spools.find((s) => s.id === debt.spool_id);
        const creditorRem = Number(
          targetSpool?.spool_quotas.find((q) => q.user_id === debt.creditor_user_id)
            ?.remaining_grams ?? 0,
        );
        if (creditorRem <= 0.01) continue;
        const settleAmount = round2(Math.min(debt.amount_grams, creditorRem));
        if (settleAmount <= 0.01) continue;

        const debtorName =
          members.find((m) => m.user_id === debt.debtor_user_id)?.display_name ?? "Membro";
        const creditorName =
          members.find((m) => m.user_id === debt.creditor_user_id)?.display_name ?? "Amico";
        const payload: PrintLogPayload = {
          filename: "Compensazione quota",
          total_layers: 0,
          stopped_at_layer: null,
          slot_breakdown_grams: {},
          expected_grams: 0,
          actual_grams: 0,
          saved_grams: 0,
          assignment: "split5050",
          stop_reason: "Compensazione saldo tra amici",
          notes: `${debtorName} compensa ${settleAmount.toFixed(1)}g verso ${creditorName}`,
        };
        const { ciphertextB64, nonceB64 } = await encryptLogPayload(
          activeKey,
          payload,
          activeGroup.id,
          debt.spool_id,
        );
        const { error } = await supabase.rpc("record_print_usage", {
          p_log_id: crypto.randomUUID(),
          p_group_id: activeGroup.id,
          p_spool_id: debt.spool_id,
          p_status: "manual_adjustment",
          p_grams_deducted: 0,
          p_encrypted_payload: ciphertextB64,
          p_nonce: nonceB64,
          p_deductions: [
            { user_id: debt.debtor_user_id, grams: -settleAmount },
            { user_id: debt.creditor_user_id, grams: settleAmount },
          ],
          p_cloud_project_id: null,
        });
        if (error) {
          throw new Error(error.message);
        }
      }
      setSettleModalOpen(false);
      await loadGroupData(activeGroup.id);
    } catch (err) {
      setSettleErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSettlingBalance(false);
    }
  };

  const handleSelectGroup = async (gid: string) => {
    const g = groups.find((x) => x.id === gid) ?? null;
    setActiveGroup(g);
    if (g && session) {
      localStorage.setItem(`${ACTIVE_GROUP_KEY_PREFIX}${session.user.id}`, g.id);
      const restored = await restoreSavedKeyForGroup(session.user.id, g);
      setGroupKey(restored);
      await loadGroupData(g.id);
    } else {
      setGroupKey(null);
    }
  };

  const copyInvite = async () => {
    if (!activeGroup) return;
    await navigator.clipboard.writeText(activeGroup.invite_code);
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 1800);
  };

  const renderGroupOnboardForm = (compactTitle?: string) => (
    <form
      onSubmit={handleGroupOnboard}
      className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5 text-xs"
    >
      <h2 className="text-sm font-semibold text-[#F3EFEA]">
        {compactTitle ?? "Configura il gruppo condiviso"}
      </h2>

      <div
        role="tablist"
        aria-label="Azione gruppo"
        className="grid grid-cols-2 rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={onboardMode === "create"}
          onClick={() => setOnboardMode("create")}
          className={`tactile-btn min-h-[44px] sm:min-h-0 py-1.5 rounded-lg font-medium flex items-center justify-center gap-1 cursor-pointer ${
            onboardMode === "create"
              ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
              : "text-[#A8A095] border border-transparent"
          }`}
        >
          <Users className="w-3.5 h-3.5" /> Crea gruppo
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={onboardMode === "join"}
          onClick={() => setOnboardMode("join")}
          className={`tactile-btn min-h-[44px] sm:min-h-0 py-1.5 rounded-lg font-medium flex items-center justify-center gap-1 cursor-pointer ${
            onboardMode === "join"
              ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
              : "text-[#A8A095] border border-transparent"
          }`}
        >
          <UserPlus className="w-3.5 h-3.5" /> Unisciti
        </button>
      </div>

      {onboardMode === "create" ? (
        <label className="block space-y-1">
          <span className="text-[#A8A095]">Nome gruppo</span>
          <input
            type="text"
            required
            value={groupNameInput}
            onChange={(e) => setGroupNameInput(e.target.value)}
            className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-[#F3EFEA]"
          />
        </label>
      ) : (
        <label className="block space-y-1">
          <span className="text-[#A8A095]">Codice invito</span>
          <input
            type="text"
            required
            value={inviteCodeInput}
            onChange={(e) => setInviteCodeInput(e.target.value.toUpperCase())}
            placeholder="es. A1B2C3D4"
            className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 font-mono uppercase text-[#F3EFEA]"
          />
        </label>
      )}

      <label className="block space-y-1">
        <span className="text-[#A8A095]">Il tuo nome</span>
        <input
          type="text"
          required
          placeholder="es. Marco"
          value={displayNameInput}
          onChange={(e) => setDisplayNameInput(e.target.value)}
          className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-[#F3EFEA]"
        />
      </label>

      <label className="block space-y-1">
        <span className="text-[#A8A095]">Passphrase condivisa E2EE</span>
        <div className="flex gap-1.5">
          <input
            type={showOnboardPass ? "text" : "password"}
            required
            minLength={4}
            value={onboardPassphrase}
            onChange={(e) => setOnboardPassphrase(e.target.value)}
            placeholder="Frase segreta scelta tra voi due"
            className="flex-1 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-[#F3EFEA]"
          />
          <button
            type="button"
            onClick={() => setShowOnboardPass((v) => !v)}
            className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center px-2.5 rounded-xl bg-[#1E1B18] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
            aria-label="Mostra o nascondi passphrase"
          >
            {showOnboardPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </label>

      {onboardMode === "create" && (
        <div className="space-y-1">
          <label className="block space-y-1">
            <span className="text-[#A8A095]">Conferma passphrase</span>
            <input
              type={showOnboardPass ? "text" : "password"}
              required
              minLength={4}
              value={onboardConfirmPassphrase}
              onChange={(e) => setOnboardConfirmPassphrase(e.target.value)}
              placeholder="Ripeti esattamente la passphrase"
              className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-[#F3EFEA]"
            />
          </label>
          <p className="text-[11px] text-[#A8A095]">
            Conservatela entrambi: senza questa frase i log cifrati non sono recuperabili.
          </p>
        </div>
      )}

      <label className="flex items-center gap-2 text-[11px] text-[#A8A095] cursor-pointer">
        <input
          type="checkbox"
          checked={onboardRemember}
          onChange={(e) => setOnboardRemember(e.target.checked)}
          className="accent-[#FF5C1B]"
        />
        Ricorda chiave sblocco su questo dispositivo
      </label>

      <button
        type="submit"
        disabled={onboardBusy}
        className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
      >
        {onboardBusy
          ? "Configurazione..."
          : onboardMode === "create"
            ? "Crea gruppo"
            : "Unisciti al gruppo"}
      </button>

      {onboardErr && (
        <p
          role="alert"
          className="rounded-xl border border-[#F04438]/40 bg-[#F04438]/10 p-2 text-[#FECACA]"
        >
          {onboardErr}
        </p>
      )}
    </form>
  );

  return (
    <div className="min-h-screen bg-[#11100F] text-[#F3EFEA] pb-24 sm:pb-8">
      {/* Top Bench Bar */}
      <header className="sticky top-0 z-30 border-b border-[#2E2A26] bg-[#11100F]/95 px-4 py-2.5">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <svg viewBox="0 0 28 28" className="w-7 h-7 shrink-0" aria-hidden="true">
              <rect
                x="1"
                y="1"
                width="26"
                height="26"
                rx="6"
                fill="#181614"
                stroke="#2E2A26"
                strokeWidth="1.25"
              />
              <path
                d="M 14 21 A 7 7 0 0 1 14 7"
                fill="none"
                stroke="#FF5C1B"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                d="M 14 21 A 7 7 0 0 0 14 7"
                fill="none"
                stroke="#5BC0EB"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <circle cx="14" cy="14" r="2.2" fill="#F3EFEA" />
            </svg>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm tracking-tight">SpoolSplit</span>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium border ${
                    realtimeConnected
                      ? "bg-[#34D399]/15 border-[#34D399]/40 text-[#6EE7B7]"
                      : "bg-[#181614] border-[#2E2A26] text-[#A8A095]"
                  }`}
                >
                  <Radio className="w-2.5 h-2.5" />
                  {realtimeConnected ? "Live" : "Sync"}
                </span>
              </div>
              {activeGroup && (
                <p className="text-[11px] text-[#A8A095] truncate">{activeGroup.name}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <nav
              role="tablist"
              aria-label="Navigazione principale"
              className="hidden sm:inline-flex rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26] mr-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "spools"}
                onClick={() => setTab("spools")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  tab === "spools"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] border border-transparent"
                }`}
              >
                <Disc className="w-3.5 h-3.5 text-[#FF5C1B]" /> Bobine
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "history"}
                onClick={() => setTab("history")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  tab === "history"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] border border-transparent"
                }`}
              >
                <History className="w-3.5 h-3.5" /> Storico
              </button>
            </nav>

            {activeGroup && (
              <button
                type="button"
                onClick={() => {
                  setModalTab("new_spool");
                  setModalSpool(null);
                  setModalAceSlot(1);
                  setModalOpen(true);
                }}
                className="tactile-btn hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] text-xs font-semibold text-[#11100F] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Nuova
              </button>
            )}

            {activeGroup && (
              <button
                type="button"
                onClick={() => setGroupDrawerOpen(true)}
                className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-2 rounded-xl bg-[#181614] hover:bg-[#1E1B18] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
                title="Gruppo e Account"
                aria-label="Gruppo e Account"
              >
                <Users className="w-4 h-4 text-[#5BC0EB]" />
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                activeGroup ? loadGroupData(activeGroup.id) : loadGroupsAndRestore()
              }
              className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-2 rounded-xl bg-[#181614] hover:bg-[#1E1B18] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
              title="Aggiorna dati"
              aria-label="Aggiorna dati"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto p-4 space-y-4">
        {groupLoadError && (
          <div
            role="alert"
            className="rounded-2xl border border-[#F04438]/50 bg-[#F04438]/10 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#FECACA]"
          >
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F04438] shrink-0" />
              <span>{groupLoadError}</span>
            </span>
            <button
              type="button"
              onClick={() => loadGroupsAndRestore()}
              className="tactile-btn min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg bg-[#F04438] text-white font-semibold cursor-pointer"
            >
              Riprova
            </button>
          </div>
        )}

        {groups.length > 1 && (
          <select
            aria-label="Seleziona gruppo attivo"
            value={activeGroup?.id ?? ""}
            onChange={(e) => handleSelectGroup(e.target.value)}
            className="w-full sm:w-auto rounded-xl bg-[#181614] border border-[#2E2A26] px-3 py-2 text-xs text-[#F3EFEA]"
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        )}

        {!activeGroup && !groupLoadError ? (
          <div className="max-w-md mx-auto">{renderGroupOnboardForm()}</div>
        ) : activeGroup ? (
          <>
            <LivePrintCard
              group={activeGroup}
              spools={spools}
              claim={claim}
              members={members}
              myUserId={myUserId}
              partnerName={partnerName}
              onUpdateClaim={handleUpdateClaim}
            />

            {actionErr && (
              <div
                role="alert"
                className="rounded-xl border border-[#F04438]/40 bg-[#F04438]/10 p-2.5 text-xs text-[#FECACA] flex items-center justify-between gap-2"
              >
                <span>{actionErr}</span>
                <button
                  type="button"
                  onClick={() => setActionErr(null)}
                  className="text-xs underline cursor-pointer shrink-0"
                >
                  Chiudi
                </button>
              </div>
            )}

            {tab === "spools" ? (
              <div className="space-y-4">
                {friendBalance.per_spool_debts.length > 0 && (
                  <div className="rounded-2xl border border-[#F04438]/50 bg-[#F04438]/10 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-1.5 font-semibold text-[#FECACA]">
                        <Scale className="w-4 h-4 text-[#F04438] shrink-0" />
                        <span>Saldo tra amici:</span>
                        <span className="font-mono tabular-nums text-[#F04438]">
                          {friendBalance.net_grams_owed_to_me < 0
                            ? `Devi ${Math.abs(friendBalance.net_grams_owed_to_me).toFixed(1)}g a ${partnerName}`
                            : friendBalance.net_grams_owed_to_me > 0
                              ? `${partnerName} ti deve ${friendBalance.net_grams_owed_to_me.toFixed(1)}g`
                              : "Debiti incrociati in pari"}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#FCA5A5]/90 truncate">
                        {friendBalance.per_spool_debts
                          .map((d) => `${d.spool_name}: -${d.amount_grams.toFixed(1)}g`)
                          .join(" · ")}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={settlingBalance}
                      onClick={() => setSettleModalOpen(true)}
                      className="tactile-btn min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg bg-[#F04438] hover:bg-[#DC2626] disabled:opacity-50 text-white font-semibold shrink-0 cursor-pointer"
                    >
                      Compensa quota
                    </button>
                  </div>
                )}

                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[#FF5C1B]" />
                      Unità ACE Pro (Slot 1–4)
                    </h2>
                  </div>

                  <div ref={bayGridRef} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[1, 2, 3, 4].map((slotNum) => {
                      const spool = mountedSpools.find((s) => s.ace_slot === slotNum);
                      if (spool) {
                        return (
                          <div key={spool.id} data-bench-bay>
                            <SpoolCard
                              spool={spool}
                              members={members}
                              myUserId={myUserId}
                              isPrintingSlot={
                                claim?.status === "printing" && claim.spool_id === spool.id
                              }
                              onOpenModal={(sp, nextTab) => {
                                setModalTab(nextTab);
                                setModalSpool(sp);
                                setModalOpen(true);
                              }}
                              onQuickConfirmNew={handleQuickConfirmNew}
                              onMoveSlot={handleMoveSlot}
                              onArchive={(id) => handleArchiveSpool(id, true)}
                            />
                          </div>
                        );
                      }
                      return (
                        <div
                          key={`empty-ace-${slotNum}`}
                          data-bench-bay
                          className="rounded-2xl border border-dashed border-[#2E2A26] bg-[#181614] p-3.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex items-center gap-2.5 text-[#A8A095]">
                            <div className="w-10 h-10 rounded-full border border-dashed border-[#37322D] bg-[#0C0B0A] flex items-center justify-center shrink-0">
                              <Disc className="w-4 h-4 text-[#908980]" />
                            </div>
                            <div>
                              <span className="font-mono font-semibold text-[#F3EFEA] block">
                                ACE 0{slotNum}
                              </span>
                              <span className="text-[11px] text-[#A8A095]">
                                Alloggiamento vuoto
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setModalTab("new_spool");
                              setModalSpool(null);
                              setModalAceSlot(slotNum);
                              setModalOpen(true);
                            }}
                            className="tactile-btn min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-[#FF5C1B]" /> Carica
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2.5 pt-2 border-t border-[#2E2A26]">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2">
                      <PackageOpen className="w-4 h-4 text-[#5BC0EB]" />
                      In Scaffale · Memoria ({shelfSpools.length})
                    </h2>
                    <span className="text-[11px] text-[#A8A095]">Tolte dall&apos;ACE</span>
                  </div>

                  {shelfSpools.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[#2E2A26] bg-[#181614] p-5 text-center text-xs text-[#A8A095]">
                      Le bobine tolte dall&apos;ACE Pro con filamento residuo restano qui con le quote intatte.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {shelfSpools.map((spool) => (
                        <SpoolCard
                          key={spool.id}
                          spool={spool}
                          members={members}
                          myUserId={myUserId}
                          onOpenModal={(sp, nextTab) => {
                            setModalTab(nextTab);
                            setModalSpool(sp);
                            setModalOpen(true);
                          }}
                          onQuickConfirmNew={handleQuickConfirmNew}
                          onMoveSlot={handleMoveSlot}
                          onArchive={(id) => handleArchiveSpool(id, true)}
                        />
                      ))}
                    </div>
                  )}
                </section>

                {archivedSpools.length > 0 && (
                  <section className="space-y-2 pt-2 border-t border-[#2E2A26]">
                    <button
                      type="button"
                      onClick={() => setShowArchived((v) => !v)}
                      className="w-full flex items-center justify-between text-xs font-medium text-[#A8A095] hover:text-[#F3EFEA] py-1 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Archive className="w-3.5 h-3.5" />
                        Bobine archiviate ({archivedSpools.length})
                      </span>
                      {showArchived ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>

                    {showArchived && (
                      <div className="space-y-2">
                        {archivedSpools.map((spool) => {
                          const rem = spool.spool_quotas.reduce(
                            (acc, q) => acc + Number(q.remaining_grams),
                            0,
                          );
                          return (
                            <div
                              key={spool.id}
                              className="rounded-xl border border-[#2E2A26] bg-[#181614] px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span
                                  className="w-3 h-3 rounded-full border border-white/20 shrink-0"
                                  style={{ backgroundColor: spool.color_hex }}
                                />
                                <div className="min-w-0">
                                  <span className="font-medium text-[#F3EFEA] truncate block">
                                    {spool.name}
                                  </span>
                                  <span className="font-mono text-[11px] text-[#A8A095] tabular-nums">
                                    {spool.material} · Residui {rem.toFixed(1)}g
                                  </span>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleArchiveSpool(spool.id, false)}
                                className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] shrink-0 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3 text-[#34D399]" />
                                Ripristina
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}
              </div>
            ) : (
              <HistoryView
                group={activeGroup}
                logs={logs}
                spools={spools}
                members={members}
                groupKey={groupKey}
                onUnlockKey={handleUnlockKey}
                onLockKey={handleLockKey}
              />
            )}
          </>
        ) : null}
      </main>

      {/* Group & Account Drawer Modal */}
      {groupDrawerOpen && activeGroup && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !onboardBusy) setGroupDrawerOpen(false);
          }}
        >
          <div
            ref={groupDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="group-drawer-title"
            tabIndex={-1}
            className="w-full sm:max-w-md max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5 text-xs pb-safe focus:outline-none"
          >
            <div className="flex items-center justify-between">
              <div
                id="group-drawer-title"
                className="flex items-center gap-2 font-semibold text-sm text-[#F3EFEA]"
              >
                <Users className="w-4 h-4 text-[#FF5C1B]" />
                Gruppo e Account
              </div>
              <button
                type="button"
                disabled={onboardBusy}
                onClick={() => setGroupDrawerOpen(false)}
                className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-[#A8A095] hover:text-[#F3EFEA] cursor-pointer"
                aria-label="Chiudi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] text-[#A8A095] block">Gruppo attivo</span>
                  <span className="text-sm font-semibold text-[#F3EFEA]">{activeGroup.name}</span>
                </div>
                <button
                  type="button"
                  onClick={copyInvite}
                  className="tactile-btn min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#181614] border border-[#2E2A26] font-mono text-[11px] text-[#E6DFD6] cursor-pointer"
                >
                  {copiedInvite ? (
                    <Check className="w-3 h-3 text-[#34D399]" />
                  ) : (
                    <Copy className="w-3 h-3 text-[#5BC0EB]" />
                  )}
                  {copiedInvite ? "Copiato" : activeGroup.invite_code}
                </button>
              </div>

              {groups.length > 1 && (
                <label className="block space-y-1">
                  <span className="text-[11px] text-[#A8A095]">Cambia gruppo</span>
                  <select
                    aria-label="Cambia gruppo attivo"
                    value={activeGroup.id}
                    onChange={(e) => handleSelectGroup(e.target.value)}
                    className="w-full rounded-lg bg-[#181614] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                  >
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.invite_code})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="flex flex-wrap gap-1.5">
                {members.map((m) => (
                  <span
                    key={m.user_id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#181614] border border-[#2E2A26] text-[11px] text-[#E6DFD6]"
                  >
                    <span>{m.display_name}</span>
                    <span className="text-[10px] font-mono uppercase text-[#A8A095]">
                      {m.role === "owner" ? "Owner" : "Membro"}
                    </span>
                  </span>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {groupKey && (
                <button
                  type="button"
                  onClick={() => {
                    handleLockKey();
                    setGroupDrawerOpen(false);
                  }}
                  className="tactile-btn min-h-[44px] sm:min-h-0 flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5 text-[#E0A44B]" />
                  Blocca chiave
                </button>
              )}
              <button
                type="button"
                onClick={() => supabase.auth.signOut()}
                className="tactile-btn min-h-[44px] sm:min-h-0 flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-xl bg-[#F04438]/15 border border-[#F04438]/40 text-[#FCA5A5] cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Esci ({session.user.email})
              </button>
            </div>

            {renderGroupOnboardForm("Crea o Unisciti a un altro gruppo")}
          </div>
        </div>
      )}

      {/* Settle Balance Confirmation Modal */}
      {settleModalOpen && activeGroup && friendBalance.per_spool_debts.length > 0 && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !settlingBalance) setSettleModalOpen(false);
          }}
        >
          <form
            ref={settleDialogRef as unknown as React.RefObject<HTMLFormElement>}
            role="dialog"
            aria-modal="true"
            aria-labelledby="web-settle-title"
            tabIndex={-1}
            onSubmit={handleSettleBalance}
            className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5 text-xs pb-safe focus:outline-none"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id="web-settle-title"
                className="text-sm font-semibold text-[#F3EFEA] flex items-center gap-2"
              >
                <Scale className="w-4 h-4 text-[#F04438]" />
                Conferma compensazione quote
              </h3>
              <button
                type="button"
                disabled={settlingBalance}
                onClick={() => setSettleModalOpen(false)}
                className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-[#A8A095] hover:text-[#F3EFEA] cursor-pointer"
                aria-label="Chiudi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[#A8A095]">
              Verranno registrati log cifrati di compensazione per riequilibrare le quote sforate:
            </p>

            <ul className="space-y-1.5 rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3">
              {friendBalance.per_spool_debts.map((d) => {
                const debtorName =
                  members.find((m) => m.user_id === d.debtor_user_id)?.display_name ?? "Membro";
                const creditorName =
                  members.find((m) => m.user_id === d.creditor_user_id)?.display_name ?? "Amico";
                return (
                  <li
                    key={d.spool_id}
                    className="flex items-center justify-between gap-2 font-mono tabular-nums"
                  >
                    <span className="text-[#E6DFD6] truncate">{d.spool_name}</span>
                    <span className="text-[#FCA5A5] shrink-0">
                      {debtorName} → {creditorName}: {d.amount_grams.toFixed(1)}g
                    </span>
                  </li>
                );
              })}
            </ul>

            {!groupKey && (
              <div className="space-y-2 rounded-xl border border-[#2E2A26] bg-[#0C0B0A] p-3">
                <label className="block space-y-1">
                  <span className="text-[#A8A095]">
                    Passphrase condivisa (per sbloccare e cifrare il log)
                  </span>
                  <input
                    type="password"
                    required
                    value={settlePassphrase}
                    onChange={(e) => setSettlePassphrase(e.target.value)}
                    placeholder="Passphrase del gruppo"
                    className="w-full rounded-xl bg-[#181614] border border-[#2E2A26] px-2.5 py-2 text-[#F3EFEA]"
                  />
                </label>
                <label className="flex items-center gap-2 text-[11px] text-[#A8A095] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settleRemember}
                    onChange={(e) => setSettleRemember(e.target.checked)}
                    className="accent-[#FF5C1B]"
                  />
                  Ricorda chiave sblocco su questo dispositivo
                </label>
              </div>
            )}

            {settleErr && (
              <p
                role="alert"
                className="rounded-xl border border-[#F04438]/40 bg-[#F04438]/10 p-2.5 text-xs text-[#FECACA]"
              >
                {settleErr}
              </p>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={settlingBalance}
                onClick={() => setSettleModalOpen(false)}
                className="tactile-btn min-h-[44px] sm:min-h-0 flex-1 py-2 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={settlingBalance}
                className="tactile-btn min-h-[44px] sm:min-h-0 flex-1 py-2 rounded-xl bg-[#F04438] hover:bg-[#DC2626] disabled:opacity-50 text-white font-semibold cursor-pointer"
              >
                {settlingBalance ? "Registrazione..." : "Conferma compensazione"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Mobile Bottom Navigation */}
      {activeGroup && (
        <nav
          role="tablist"
          aria-label="Navigazione mobile"
          className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[#2E2A26] bg-[#11100F]/95 px-4 pt-2 pb-safe"
        >
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "spools"}
              onClick={() => setTab("spools")}
              className={`tactile-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium cursor-pointer ${
                tab === "spools" ? "text-[#FF5C1B] bg-[#181614]" : "text-[#A8A095]"
              }`}
            >
              <Disc className="w-4 h-4" />
              Bobine
            </button>

            <button
              type="button"
              onClick={() => {
                setModalTab("new_spool");
                setModalSpool(null);
                setModalAceSlot(1);
                setModalOpen(true);
              }}
              className="tactile-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-semibold bg-[#FF5C1B] text-[#11100F] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Nuova / Rett.
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              onClick={() => setTab("history")}
              className={`tactile-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium cursor-pointer ${
                tab === "history" ? "text-[#FF5C1B] bg-[#181614]" : "text-[#A8A095]"
              }`}
            >
              <History className="w-4 h-4" />
              Storico
            </button>
          </div>
        </nav>
      )}

      {activeGroup && (
        <QuickActionModal
          open={modalOpen}
          initialTab={modalTab}
          initialSpool={modalSpool}
          initialAceSlot={modalAceSlot}
          group={activeGroup}
          members={members}
          spools={spools}
          logs={logs}
          myUserId={myUserId}
          groupKey={groupKey}
          onUnlockKey={handleUnlockKey}
          onClose={() => setModalOpen(false)}
          onDone={() => loadGroupData(activeGroup.id)}
        />
      )}
    </div>
  );
}

export default App;

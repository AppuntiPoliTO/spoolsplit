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
  Search,
  SunMoon,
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
import { formatUserError } from "./lib/errors";
import { staggerCards } from "./lib/motion";
import { computeFriendBalanceFromQuotas, computeQuotaSplit, round2 } from "./lib/spoolMath";
import {
  ACCENT_OPTIONS,
  getSavedAccent,
  getSavedThemeMode,
  saveAndApplyTheme,
  type AccentColor,
  type ThemeMode,
} from "./lib/theme";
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
  "id,group_id,name,material,color_hex,initial_total_grams,ace_slot,last_ace_slot,ace_sku,source,low_threshold_grams,archived,needs_setup,cost_eur,partner_reserved_remaining,updated_at,spool_quotas(id,group_id,spool_id,user_id,initial_grams,remaining_grams,updated_at)";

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
  const [spoolSearch, setSpoolSearch] = useState("");
  const [spoolFilter, setSpoolFilter] = useState<"all" | "low" | "setup" | string>("all");
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getSavedThemeMode());
  const [accentColor, setAccentColor] = useState<AccentColor>(() => getSavedAccent());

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
          "id,group_id,spool_id,user_id,status,grams_deducted,encrypted_payload,nonce,cloud_project_id,reverted_log_id,created_at",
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
      setOnboardErr(formatUserError(err));
    } finally {
      setOnboardBusy(false);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[var(--surface-canvas)] flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-3">
          <div className="h-9 w-36 rounded-xl bg-[var(--surface-card)] border border-[var(--hairline)] animate-pulse" />
          <div className="h-28 w-full rounded-2xl bg-[var(--surface-card)] border border-[var(--hairline)] animate-pulse" />
          <div className="h-36 w-full rounded-2xl bg-[var(--surface-card)] border border-[var(--hairline)] animate-pulse" />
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
  const materials = Array.from(new Set(activeSpools.map((s) => s.material).filter(Boolean)));
  const searchLower = spoolSearch.trim().toLowerCase();
  const matchesFilter = (s: SpoolRow) => {
    if (searchLower) {
      const hit =
        s.name.toLowerCase().includes(searchLower) ||
        s.material.toLowerCase().includes(searchLower);
      if (!hit) return false;
    }
    if (spoolFilter === "low") {
      const mine = s.spool_quotas.find((q) => q.user_id === myUserId);
      return mine ? Number(mine.remaining_grams) <= Number(s.low_threshold_grams ?? 50) : false;
    }
    if (spoolFilter === "setup") {
      return Boolean(s.needs_setup);
    }
    if (spoolFilter !== "all") {
      return s.material === spoolFilter;
    }
    return true;
  };
  const mountedSpools = activeSpools.filter((s) => s.ace_slot !== null);
  const filteredMountedSpools = mountedSpools.filter(matchesFilter);
  const shelfSpools = activeSpools.filter((s) => s.ace_slot === null && matchesFilter(s));
  const archivedSpools = spools.filter((s) => s.archived);

  const friendBalance = computeFriendBalanceFromQuotas(
    spools.map((s) => ({
      id: s.id,
      name: s.name,
      archived: s.archived,
      initial_total_grams: Number(s.initial_total_grams),
      cost_eur: s.cost_eur ?? null,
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
      setSettleErr(formatUserError(err));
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

  const handleThemeChange = (nextMode: ThemeMode, nextAccent: AccentColor) => {
    setThemeMode(nextMode);
    setAccentColor(nextAccent);
    saveAndApplyTheme(nextMode, nextAccent);
  };

  const renderGroupOnboardForm = (compactTitle?: string) => (
    <form
      onSubmit={handleGroupOnboard}
      className="apple-surface rounded-2xl p-4 space-y-3.5 text-xs"
    >
      <h2 className="text-sm font-semibold text-[var(--ink-1)]">
        {compactTitle ?? "Configura il gruppo condiviso"}
      </h2>

      <div
        role="tablist"
        aria-label="Azione gruppo"
        className="grid grid-cols-2 rounded-xl bg-[var(--surface-well)] p-0.5 border border-[var(--hairline)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={onboardMode === "create"}
          onClick={() => setOnboardMode("create")}
          className={`tactile-btn min-h-[44px] sm:min-h-0 py-1.5 rounded-lg font-medium flex items-center justify-center gap-1 cursor-pointer ${
            onboardMode === "create"
              ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
              : "text-[var(--ink-2)] border border-transparent"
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
              ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
              : "text-[var(--ink-2)] border border-transparent"
          }`}
        >
          <UserPlus className="w-3.5 h-3.5" /> Unisciti
        </button>
      </div>

      {onboardMode === "create" ? (
        <label className="block space-y-1">
          <span className="text-[var(--ink-2)]">Nome gruppo</span>
          <input
            type="text"
            required
            value={groupNameInput}
            onChange={(e) => setGroupNameInput(e.target.value)}
            className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-3 py-2 text-[var(--ink-1)]"
          />
        </label>
      ) : (
        <label className="block space-y-1">
          <span className="text-[var(--ink-2)]">Codice invito</span>
          <input
            type="text"
            required
            value={inviteCodeInput}
            onChange={(e) => setInviteCodeInput(e.target.value.toUpperCase())}
            placeholder="es. A1B2C3D4"
            className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-3 py-2 font-mono uppercase text-[var(--ink-1)]"
          />
        </label>
      )}

      <label className="block space-y-1">
        <span className="text-[var(--ink-2)]">Il tuo nome</span>
        <input
          type="text"
          required
          placeholder="es. Marco"
          value={displayNameInput}
          onChange={(e) => setDisplayNameInput(e.target.value)}
          className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-3 py-2 text-[var(--ink-1)]"
        />
      </label>

      <label className="block space-y-1">
        <span className="text-[var(--ink-2)]">Passphrase condivisa E2EE</span>
        <div className="flex gap-1.5">
          <input
            type={showOnboardPass ? "text" : "password"}
            required
            minLength={4}
            value={onboardPassphrase}
            onChange={(e) => setOnboardPassphrase(e.target.value)}
            placeholder="Frase segreta scelta tra voi due"
            className="flex-1 rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-3 py-2 text-[var(--ink-1)]"
          />
          <button
            type="button"
            onClick={() => setShowOnboardPass((v) => !v)}
            className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center px-2.5 rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] text-[var(--ink-1)] cursor-pointer"
            aria-label="Mostra o nascondi passphrase"
          >
            {showOnboardPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </label>

      {onboardMode === "create" && (
        <div className="space-y-1">
          <label className="block space-y-1">
            <span className="text-[var(--ink-2)]">Conferma passphrase</span>
            <input
              type={showOnboardPass ? "text" : "password"}
              required
              minLength={4}
              value={onboardConfirmPassphrase}
              onChange={(e) => setOnboardConfirmPassphrase(e.target.value)}
              placeholder="Ripeti esattamente la passphrase"
              className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-3 py-2 text-[var(--ink-1)]"
            />
          </label>
          <p className="text-[11px] text-[var(--ink-2)]">
            Conservatela entrambi: senza questa frase i log cifrati non sono recuperabili.
          </p>
        </div>
      )}

      <label className="flex items-center gap-2 text-[11px] text-[var(--ink-2)] cursor-pointer">
        <input
          type="checkbox"
          checked={onboardRemember}
          onChange={(e) => setOnboardRemember(e.target.checked)}
          className="accent-[var(--accent)]"
        />
        Ricorda chiave sblocco su questo dispositivo
      </label>

      <button
        type="submit"
        disabled={onboardBusy}
        className="tactile-btn w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-sm font-semibold text-[var(--accent-fg)] cursor-pointer"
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
          className="rounded-xl bg-[var(--danger-soft)] p-2 text-[var(--danger)]"
        >
          {onboardErr}
        </p>
      )}
    </form>
  );

  return (
    <div className="min-h-screen bg-[var(--surface-canvas)] text-[var(--ink-1)] pb-24 sm:pb-8">
      {/* Top Apple HIG Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--hairline)] bg-[var(--surface-sidebar)] backdrop-blur-xl px-4 py-2.5">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shrink-0">
              <svg viewBox="0 0 28 28" className="w-4 h-4" aria-hidden="true">
                <path
                  d="M 14 21 A 7 7 0 0 1 14 7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                />
                <path
                  d="M 14 21 A 7 7 0 0 0 14 7"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.45"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                />
                <circle cx="14" cy="14" r="2.2" fill="currentColor" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm tracking-tight">SpoolSplit</span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium ${
                    realtimeConnected
                      ? "bg-[var(--ok-soft)] text-[var(--ok)]"
                      : "bg-[var(--surface-well)] text-[var(--ink-2)]"
                  }`}
                >
                  <Radio className="w-2.5 h-2.5" />
                  {realtimeConnected ? "Live" : "Sync"}
                </span>
              </div>
              {activeGroup && (
                <p className="text-[11px] text-[var(--ink-2)] truncate">{activeGroup.name}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <nav
              role="tablist"
              aria-label="Navigazione principale"
              className="hidden sm:inline-flex rounded-xl bg-[var(--surface-well)] p-0.5 border border-[var(--hairline)] mr-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "spools"}
                onClick={() => setTab("spools")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  tab === "spools"
                    ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                    : "text-[var(--ink-2)] border border-transparent"
                }`}
              >
                <Disc className="w-3.5 h-3.5 text-[var(--accent)]" /> Bobine
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "history"}
                onClick={() => setTab("history")}
                className={`tactile-btn inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  tab === "history"
                    ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                    : "text-[var(--ink-2)] border border-transparent"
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
                className="tactile-btn hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-xs font-semibold text-[var(--accent-fg)] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Nuova
              </button>
            )}

            {activeGroup && (
              <button
                type="button"
                onClick={() => setGroupDrawerOpen(true)}
                className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-2 rounded-xl bg-[var(--surface-card)] hover:border-[var(--hairline-strong)] border border-[var(--hairline)] text-[var(--ink-1)] cursor-pointer"
                title="Gruppo, Tema e Account"
                aria-label="Gruppo, Tema e Account"
              >
                <Users className="w-4 h-4 text-[var(--partner)]" />
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                activeGroup ? loadGroupData(activeGroup.id) : loadGroupsAndRestore()
              }
              className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-2 rounded-xl bg-[var(--surface-card)] hover:border-[var(--hairline-strong)] border border-[var(--hairline)] text-[var(--ink-1)] cursor-pointer"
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
            className="rounded-2xl bg-[var(--danger-soft)] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--danger)]"
          >
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{groupLoadError}</span>
            </span>
            <button
              type="button"
              onClick={() => loadGroupsAndRestore()}
              className="tactile-btn min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg bg-[var(--danger)] text-white font-semibold cursor-pointer"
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
            className="w-full sm:w-auto rounded-xl bg-[var(--surface-card)] border border-[var(--hairline)] px-3 py-2 text-xs text-[var(--ink-1)]"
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
                className="rounded-xl bg-[var(--danger-soft)] p-2.5 text-xs text-[var(--danger)] flex items-center justify-between gap-2"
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
                  <div className="apple-surface border-[var(--danger)]/45 bg-[var(--danger-soft)] rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-1.5 font-semibold text-[var(--danger)]">
                        <Scale className="w-4 h-4 shrink-0" />
                        <span>Saldo tra amici:</span>
                        <span className="tabular-nums">
                          {friendBalance.net_grams_owed_to_me < 0
                            ? `Devi ${Math.abs(friendBalance.net_grams_owed_to_me).toFixed(1)}g a ${partnerName}`
                            : friendBalance.net_grams_owed_to_me > 0
                              ? `${partnerName} ti deve ${friendBalance.net_grams_owed_to_me.toFixed(1)}g`
                              : "Debiti incrociati in pari"}
                          {Math.abs(friendBalance.net_eur_owed_to_me) >= 0.01 &&
                            ` (€${Math.abs(friendBalance.net_eur_owed_to_me).toFixed(2)})`}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--ink-2)] truncate">
                        {friendBalance.per_spool_debts
                          .map((d) =>
                            d.amount_eur != null && d.amount_eur >= 0.01
                              ? `${d.spool_name}: -${d.amount_grams.toFixed(1)}g (€${d.amount_eur.toFixed(2)})`
                              : `${d.spool_name}: -${d.amount_grams.toFixed(1)}g`,
                          )
                          .join(" · ")}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={settlingBalance}
                      onClick={() => setSettleModalOpen(true)}
                      className="tactile-btn min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg bg-[var(--danger)] text-white font-semibold shrink-0 cursor-pointer"
                    >
                      Compensa quota
                    </button>
                  </div>
                )}

                {/* Search + Filter Pills */}
                <div className="flex flex-wrap items-center gap-2">
                  <label className="relative flex-1 min-w-[180px]">
                    <Search className="w-3.5 h-3.5 text-[var(--ink-3)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={spoolSearch}
                      onChange={(e) => setSpoolSearch(e.target.value)}
                      placeholder="Cerca bobina o materiale..."
                      className="w-full rounded-xl bg-[var(--surface-card)] border border-[var(--hairline)] pl-8 pr-3 py-1.5 text-xs text-[var(--ink-1)]"
                    />
                  </label>
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                    {[
                      { id: "all", label: "Tutte" },
                      { id: "low", label: "In esaurimento" },
                      { id: "setup", label: "Da calibrare" },
                      ...materials.map((m) => ({ id: m, label: m })),
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setSpoolFilter(f.id)}
                        className={`tactile-btn px-2.5 py-1 rounded-full text-xs font-medium border shrink-0 cursor-pointer ${
                          spoolFilter === f.id
                            ? "bg-[var(--accent)] border-transparent text-[var(--accent-fg)] font-semibold"
                            : "bg-[var(--surface-card)] border-[var(--hairline)] text-[var(--ink-2)] hover:text-[var(--ink-1)]"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[var(--ink-1)] flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[var(--accent)]" />
                      Unità ACE Pro (Slot 1–4)
                    </h2>
                  </div>

                  <div ref={bayGridRef} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[1, 2, 3, 4].map((slotNum) => {
                      const spool = filteredMountedSpools.find((s) => s.ace_slot === slotNum);
                      const unFilteredMounted = mountedSpools.find((s) => s.ace_slot === slotNum);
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
                      if (unFilteredMounted && (searchLower || spoolFilter !== "all")) {
                        return null;
                      }
                      return (
                        <div
                          key={`empty-ace-${slotNum}`}
                          data-bench-bay
                          className="apple-surface rounded-2xl border-dashed p-3.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex items-center gap-2.5 text-[var(--ink-2)]">
                            <div className="w-10 h-10 rounded-full border border-dashed border-[var(--hairline-strong)] bg-[var(--surface-well)] flex items-center justify-center shrink-0">
                              <Disc className="w-4 h-4 text-[var(--ink-3)]" />
                            </div>
                            <div>
                              <span className="font-semibold text-[var(--ink-1)] block tabular-nums">
                                ACE 0{slotNum}
                              </span>
                              <span className="text-[11px] text-[var(--ink-2)]">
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
                            className="tactile-btn min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[var(--surface-well)] hover:border-[var(--hairline-strong)] border border-[var(--hairline)] text-[var(--ink-1)] cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-[var(--accent)]" /> Carica
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2.5 pt-2 border-t border-[var(--hairline)]">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[var(--ink-1)] flex items-center gap-2">
                      <PackageOpen className="w-4 h-4 text-[var(--partner)]" />
                      In Scaffale · Memoria ({shelfSpools.length})
                    </h2>
                    <span className="text-[11px] text-[var(--ink-2)]">Tolte dall&apos;ACE</span>
                  </div>

                  {shelfSpools.length === 0 ? (
                    <div className="apple-surface rounded-2xl border-dashed p-5 text-center text-xs text-[var(--ink-2)]">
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
                  <section className="space-y-2 pt-2 border-t border-[var(--hairline)]">
                    <button
                      type="button"
                      onClick={() => setShowArchived((v) => !v)}
                      className="w-full flex items-center justify-between text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink-1)] py-1 cursor-pointer"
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
                              className="apple-surface rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span
                                  className="w-3 h-3 rounded-full border border-[var(--hairline-strong)] shrink-0"
                                  style={{ backgroundColor: spool.color_hex }}
                                />
                                <div className="min-w-0">
                                  <span className="font-medium text-[var(--ink-1)] truncate block">
                                    {spool.name}
                                  </span>
                                  <span className="text-[11px] text-[var(--ink-2)] tabular-nums">
                                    {spool.material} · Residui {rem.toFixed(1)}g
                                  </span>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleArchiveSpool(spool.id, false)}
                                className="tactile-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--surface-well)] hover:border-[var(--hairline-strong)] border border-[var(--hairline)] text-[var(--ink-1)] shrink-0 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3 text-[var(--ok)]" />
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
                myUserId={myUserId}
                groupKey={groupKey}
                onUnlockKey={handleUnlockKey}
                onLockKey={handleLockKey}
                onDone={() => loadGroupData(activeGroup.id)}
              />
            )}
          </>
        ) : null}
      </main>

      {/* Group, Theme & Account Drawer Modal */}
      {groupDrawerOpen && activeGroup && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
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
            className="apple-sheet w-full sm:max-w-md max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-4 space-y-3.5 text-xs pb-safe focus:outline-none"
          >
            <div className="flex items-center justify-between">
              <div
                id="group-drawer-title"
                className="flex items-center gap-2 font-semibold text-sm text-[var(--ink-1)]"
              >
                <Users className="w-4 h-4 text-[var(--accent)]" />
                Gruppo, Aspetto e Account
              </div>
              <button
                type="button"
                disabled={onboardBusy}
                onClick={() => setGroupDrawerOpen(false)}
                className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-[var(--ink-2)] hover:text-[var(--ink-1)] cursor-pointer"
                aria-label="Chiudi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Theme & Accent Section */}
            <div className="apple-well rounded-xl p-3 space-y-2.5">
              <div className="flex items-center gap-1.5 font-medium text-[var(--ink-1)]">
                <SunMoon className="w-3.5 h-3.5 text-[var(--accent)]" />
                Aspetto
              </div>
              <div className="grid grid-cols-3 rounded-xl bg-[var(--surface-card)] p-0.5 border border-[var(--hairline)]">
                {(
                  [
                    { id: "system", label: "Sistema" },
                    { id: "light", label: "Chiaro" },
                    { id: "dark", label: "Scuro" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleThemeChange(m.id, accentColor)}
                    className={`tactile-btn py-1.5 rounded-lg font-medium cursor-pointer ${
                      themeMode === m.id
                        ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                        : "text-[var(--ink-2)]"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-[var(--ink-2)]">Colore accento</span>
                <div className="flex items-center gap-1.5">
                  {ACCENT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleThemeChange(themeMode, opt.id)}
                      title={opt.label}
                      aria-label={opt.label}
                      className={`w-5 h-5 rounded-full cursor-pointer transition-transform ${
                        accentColor === opt.id
                          ? "scale-110 ring-2 ring-[var(--ink-1)] ring-offset-2 ring-offset-[var(--surface-well)]"
                          : "opacity-80 hover:opacity-100"
                      }`}
                      style={{ backgroundColor: opt.lightHex }}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="apple-well rounded-xl p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] text-[var(--ink-2)] block">Gruppo attivo</span>
                  <span className="text-sm font-semibold text-[var(--ink-1)]">{activeGroup.name}</span>
                </div>
                <button
                  type="button"
                  onClick={copyInvite}
                  className="tactile-btn min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--surface-card)] border border-[var(--hairline)] font-mono text-[11px] text-[var(--ink-1)] cursor-pointer"
                >
                  {copiedInvite ? (
                    <Check className="w-3 h-3 text-[var(--ok)]" />
                  ) : (
                    <Copy className="w-3 h-3 text-[var(--partner)]" />
                  )}
                  {copiedInvite ? "Copiato" : activeGroup.invite_code}
                </button>
              </div>

              {groups.length > 1 && (
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--ink-2)]">Cambia gruppo</span>
                  <select
                    aria-label="Cambia gruppo attivo"
                    value={activeGroup.id}
                    onChange={(e) => handleSelectGroup(e.target.value)}
                    className="w-full rounded-lg bg-[var(--surface-card)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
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
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--surface-card)] border border-[var(--hairline)] text-[11px] text-[var(--ink-1)]"
                  >
                    <span>{m.display_name}</span>
                    <span className="text-[10px] uppercase text-[var(--ink-2)]">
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
                  className="tactile-btn min-h-[44px] sm:min-h-0 flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] text-[var(--ink-1)] cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5 text-[var(--warn)]" />
                  Blocca chiave
                </button>
              )}
              <button
                type="button"
                onClick={() => supabase.auth.signOut()}
                className="tactile-btn min-h-[44px] sm:min-h-0 flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-xl bg-[var(--danger-soft)] text-[var(--danger)] font-medium cursor-pointer"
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
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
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
            className="apple-sheet w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 space-y-3.5 text-xs pb-safe focus:outline-none"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id="web-settle-title"
                className="text-sm font-semibold text-[var(--ink-1)] flex items-center gap-2"
              >
                <Scale className="w-4 h-4 text-[var(--danger)]" />
                Conferma compensazione quote
              </h3>
              <button
                type="button"
                disabled={settlingBalance}
                onClick={() => setSettleModalOpen(false)}
                className="tactile-btn min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-[var(--ink-2)] hover:text-[var(--ink-1)] cursor-pointer"
                aria-label="Chiudi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[var(--ink-2)]">
              Verranno registrati log cifrati di compensazione per riequilibrare le quote sforate:
            </p>

            <ul className="apple-well space-y-1.5 rounded-xl p-3">
              {friendBalance.per_spool_debts.map((d) => {
                const debtorName =
                  members.find((m) => m.user_id === d.debtor_user_id)?.display_name ?? "Membro";
                const creditorName =
                  members.find((m) => m.user_id === d.creditor_user_id)?.display_name ?? "Amico";
                return (
                  <li
                    key={d.spool_id}
                    className="flex items-center justify-between gap-2 tabular-nums"
                  >
                    <span className="text-[var(--ink-1)] truncate">{d.spool_name}</span>
                    <span className="text-[var(--danger)] font-medium shrink-0">
                      {debtorName} → {creditorName}: {d.amount_grams.toFixed(1)}g
                      {d.amount_eur != null && d.amount_eur >= 0.01
                        ? ` (€${d.amount_eur.toFixed(2)})`
                        : ""}
                    </span>
                  </li>
                );
              })}
            </ul>

            {!groupKey && (
              <div className="apple-well space-y-2 rounded-xl p-3">
                <label className="block space-y-1">
                  <span className="text-[var(--ink-2)]">
                    Passphrase condivisa (per sbloccare e cifrare il log)
                  </span>
                  <input
                    type="password"
                    required
                    value={settlePassphrase}
                    onChange={(e) => setSettlePassphrase(e.target.value)}
                    placeholder="Passphrase del gruppo"
                    className="w-full rounded-xl bg-[var(--surface-card)] border border-[var(--hairline)] px-2.5 py-2 text-[var(--ink-1)]"
                  />
                </label>
                <label className="flex items-center gap-2 text-[11px] text-[var(--ink-2)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settleRemember}
                    onChange={(e) => setSettleRemember(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  Ricorda chiave sblocco su questo dispositivo
                </label>
              </div>
            )}

            {settleErr && (
              <p
                role="alert"
                className="rounded-xl bg-[var(--danger-soft)] p-2.5 text-xs text-[var(--danger)]"
              >
                {settleErr}
              </p>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={settlingBalance}
                onClick={() => setSettleModalOpen(false)}
                className="tactile-btn min-h-[44px] sm:min-h-0 flex-1 py-2 rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] text-[var(--ink-1)] cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="submit"
                disabled={settlingBalance}
                className="tactile-btn min-h-[44px] sm:min-h-0 flex-1 py-2 rounded-xl bg-[var(--danger)] disabled:opacity-50 text-white font-semibold cursor-pointer"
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
          className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--hairline)] bg-[var(--surface-sidebar)] backdrop-blur-xl px-4 pt-2 pb-safe"
        >
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "spools"}
              onClick={() => setTab("spools")}
              className={`tactile-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium cursor-pointer ${
                tab === "spools"
                  ? "text-[var(--accent)] bg-[var(--surface-card)]"
                  : "text-[var(--ink-2)]"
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
              className="tactile-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-semibold bg-[var(--accent)] text-[var(--accent-fg)] cursor-pointer"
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
                tab === "history"
                  ? "text-[var(--accent)] bg-[var(--surface-card)]"
                  : "text-[var(--ink-2)]"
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

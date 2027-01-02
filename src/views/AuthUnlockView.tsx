import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import type { BootstrapSnapshot } from "../types";
import { api } from "../lib/tauri";
import { formatUserError } from "../lib/errors";

interface AuthUnlockViewProps {
  snapshot: BootstrapSnapshot;
  onUpdated: (snap: BootstrapSnapshot) => void;
}

export function AuthUnlockView({ snapshot, onUpdated }: AuthUnlockViewProps) {
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [groupMode, setGroupMode] = useState<"unlock" | "create" | "join">(
    snapshot.groups.length > 0 ? "unlock" : "create",
  );
  const [selectedGroupId, setSelectedGroupId] = useState(
    snapshot.active_group?.id ?? snapshot.groups[0]?.id ?? "",
  );
  const [groupName, setGroupName] = useState("Kobra 3 Condivisa");
  const [displayName, setDisplayName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [rememberKey, setRememberKey] = useState(snapshot.settings.remember_group_key);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const prevGroupCountRef = useRef(snapshot.groups.length);

  useEffect(() => {
    setRememberKey(snapshot.settings.remember_group_key);
  }, [snapshot.settings.remember_group_key]);

  useEffect(() => {
    const prevCount = prevGroupCountRef.current;
    prevGroupCountRef.current = snapshot.groups.length;
    if (snapshot.groups.length > 0) {
      if (prevCount === 0) {
        setGroupMode("unlock");
      }
      setSelectedGroupId((prev) => {
        if (prev && snapshot.groups.some((g) => g.id === prev)) return prev;
        return snapshot.active_group?.id ?? snapshot.groups[0].id;
      });
    }
  }, [snapshot.groups, snapshot.active_group]);

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (authMode === "signin") {
        const snap = await api.authSignIn(email, password);
        onUpdated(snap);
      } else {
        const snap = await api.authSignUp(email, password);
        if (snap) {
          onUpdated(snap);
        } else {
          setInfo("Account creato! Controlla l'email per confermare, poi accedi.");
          setAuthMode("signin");
        }
      }
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGroupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (groupMode === "unlock") {
        const gid = selectedGroupId || snapshot.groups[0]?.id;
        if (!gid) throw new Error("Seleziona un gruppo");
        const snap = await api.unlockGroup(gid, passphrase, rememberKey);
        onUpdated(snap);
      } else if (groupMode === "create") {
        if (passphrase !== confirmPassphrase) {
          throw new Error("Le due passphrase non coincidono.");
        }
        const snap = await api.createGroup(groupName, displayName, passphrase, rememberKey);
        onUpdated(snap);
      } else {
        const snap = await api.joinGroup(inviteCode, displayName, passphrase, rememberKey);
        onUpdated(snap);
      }
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  const isSignedIn = Boolean(snapshot.session_user_id);

  return (
    <div className="w-full max-w-md mx-auto py-4 space-y-5">
      <div className="space-y-1.5">
        <div className="flex items-center gap-2.5">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{ backgroundColor: "var(--accent-soft)" }}
          >
            <ShieldCheck className="w-5 h-5" style={{ color: "var(--accent)" }} />
          </div>
          <h1 className="text-[22px] font-semibold tracking-tight">
            {isSignedIn ? "Sblocca gruppo E2EE" : "Accedi a SpoolSplit"}
          </h1>
        </div>
        <p className="text-xs leading-relaxed" style={{ color: "var(--ink-2)" }}>
          {isSignedIn
            ? "La passphrase condivisa resta solo su questo PC e deriva la chiave AES-256-GCM con Argon2id. È diversa dalla password del tuo account."
            : "Step 1: accedi o crea il tuo account personale. Step 2: inserisci la passphrase condivisa con il tuo amico per decifrare log e token."}
        </p>
      </div>

      {!isSignedIn && snapshot.last_auth_error && (
        <div
          role="alert"
          className="rounded-xl border p-3 text-xs flex items-start gap-2"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "var(--danger)",
            color: "var(--danger)",
          }}
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{formatUserError(snapshot.last_auth_error)}</span>
        </div>
      )}

      {!isSignedIn ? (
        <form onSubmit={handleAuthSubmit} className="rounded-2xl apple-surface p-5 space-y-3.5">
          <div
            role="tablist"
            aria-label="Modalità accesso"
            className="grid grid-cols-2 rounded-xl apple-well p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "signin"}
              onClick={() => setAuthMode("signin")}
              className="tactile-btn py-1.5 text-xs font-medium rounded-[10px] cursor-pointer"
              style={{
                backgroundColor: authMode === "signin" ? "var(--surface-card)" : "transparent",
                color: authMode === "signin" ? "var(--ink-1)" : "var(--ink-2)",
                boxShadow: authMode === "signin" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
              }}
            >
              Accedi
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "signup"}
              onClick={() => setAuthMode("signup")}
              className="tactile-btn py-1.5 text-xs font-medium rounded-[10px] cursor-pointer"
              style={{
                backgroundColor: authMode === "signup" ? "var(--surface-card)" : "transparent",
                color: authMode === "signup" ? "var(--ink-1)" : "var(--ink-2)",
                boxShadow: authMode === "signup" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
              }}
            >
              Registrati
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-xs" style={{ color: "var(--ink-2)" }}>
              Email personale
            </span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@esempio.it"
              className="w-full rounded-xl apple-well px-3 py-2 text-sm"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs" style={{ color: "var(--ink-2)" }}>
              Password account
            </span>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl apple-well px-3 py-2 text-sm"
            />
          </label>

          <button
            type="submit"
            disabled={busy}
            className="tactile-btn w-full py-2.5 rounded-xl disabled:opacity-50 text-sm font-semibold cursor-pointer"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {busy ? "Connessione..." : authMode === "signin" ? "Accedi" : "Crea account"}
          </button>
        </form>
      ) : (
        <form onSubmit={handleGroupSubmit} className="rounded-2xl apple-surface p-5 space-y-3.5">
          <div className="flex items-center justify-between text-xs" style={{ color: "var(--ink-2)" }}>
            <span>Connesso come {snapshot.session_email}</span>
            <button
              type="button"
              onClick={async () => onUpdated(await api.authSignOut())}
              className="font-medium hover:underline cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              Esci
            </button>
          </div>

          <div
            className={`grid ${
              snapshot.groups.length > 0 ? "grid-cols-3" : "grid-cols-2"
            } rounded-xl apple-well p-0.5`}
          >
            {snapshot.groups.length > 0 && (
              <button
                type="button"
                onClick={() => setGroupMode("unlock")}
                className="tactile-btn py-1.5 text-xs font-medium rounded-[10px] cursor-pointer flex items-center justify-center gap-1"
                style={{
                  backgroundColor: groupMode === "unlock" ? "var(--surface-card)" : "transparent",
                  color: groupMode === "unlock" ? "var(--ink-1)" : "var(--ink-2)",
                  boxShadow: groupMode === "unlock" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                }}
              >
                <Lock className="w-3 h-3" /> Sblocca
              </button>
            )}
            <button
              type="button"
              onClick={() => setGroupMode("create")}
              className="tactile-btn py-1.5 text-xs font-medium rounded-[10px] cursor-pointer flex items-center justify-center gap-1"
              style={{
                backgroundColor: groupMode === "create" ? "var(--surface-card)" : "transparent",
                color: groupMode === "create" ? "var(--ink-1)" : "var(--ink-2)",
                boxShadow: groupMode === "create" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
              }}
            >
              <Users className="w-3 h-3" /> Crea gruppo
            </button>
            <button
              type="button"
              onClick={() => setGroupMode("join")}
              className="tactile-btn py-1.5 text-xs font-medium rounded-[10px] cursor-pointer flex items-center justify-center gap-1"
              style={{
                backgroundColor: groupMode === "join" ? "var(--surface-card)" : "transparent",
                color: groupMode === "join" ? "var(--ink-1)" : "var(--ink-2)",
                boxShadow: groupMode === "join" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
              }}
            >
              <UserPlus className="w-3 h-3" /> Unisciti
            </button>
          </div>

          {groupMode === "unlock" && snapshot.groups.length > 0 && (
            <label className="block space-y-1">
              <span className="text-xs" style={{ color: "var(--ink-2)" }}>
                Gruppo
              </span>
              <select
                value={selectedGroupId || snapshot.groups[0].id}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="w-full rounded-xl apple-well px-3 py-2 text-sm"
              >
                {snapshot.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} (codice: {g.invite_code})
                  </option>
                ))}
              </select>
            </label>
          )}

          {groupMode === "create" && (
            <>
              <label className="block space-y-1">
                <span className="text-xs" style={{ color: "var(--ink-2)" }}>
                  Nome gruppo condiviso
                </span>
                <input
                  type="text"
                  required
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  className="w-full rounded-xl apple-well px-3 py-2 text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs" style={{ color: "var(--ink-2)" }}>
                  Il tuo nome visibile all&apos;amico
                </span>
                <input
                  type="text"
                  required
                  placeholder="es. Marco"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-xl apple-well px-3 py-2 text-sm"
                />
              </label>
            </>
          )}

          {groupMode === "join" && (
            <>
              <label className="block space-y-1">
                <span className="text-xs" style={{ color: "var(--ink-2)" }}>
                  Codice invito gruppo
                </span>
                <input
                  type="text"
                  required
                  placeholder="es. A1B2C3D4"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  className="w-full rounded-xl apple-well px-3 py-2 text-sm font-mono uppercase"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs" style={{ color: "var(--ink-2)" }}>
                  Il tuo nome visibile
                </span>
                <input
                  type="text"
                  required
                  placeholder="es. Luca"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-xl apple-well px-3 py-2 text-sm"
                />
              </label>
            </>
          )}

          <label className="block space-y-1">
            <span className="flex items-center gap-1 text-xs" style={{ color: "var(--ink-2)" }}>
              <KeyRound className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              Passphrase segreta E2E del gruppo
            </span>
            <div className="flex gap-2">
              <input
                type={showPassphrase ? "text" : "password"}
                required
                minLength={4}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Passphrase condivisa (diversa dalla password)"
                className="flex-1 rounded-xl apple-well px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassphrase((v) => !v)}
                className="tactile-btn px-2.5 py-2 rounded-xl apple-well cursor-pointer"
                aria-label="Mostra o nascondi passphrase"
              >
                {showPassphrase ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </label>

          {groupMode === "create" && (
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-xs" style={{ color: "var(--ink-2)" }}>
                  Conferma passphrase
                </span>
                <input
                  type={showPassphrase ? "text" : "password"}
                  required
                  minLength={4}
                  value={confirmPassphrase}
                  onChange={(e) => setConfirmPassphrase(e.target.value)}
                  placeholder="Ripeti esattamente la passphrase"
                  className="w-full rounded-xl apple-well px-3 py-2 text-sm"
                />
              </label>
              <div className="rounded-xl apple-well p-2.5 space-y-1 text-[11px]" style={{ color: "var(--ink-2)" }}>
                <div className="flex items-center gap-1.5 font-medium" style={{ color: "var(--ink-1)" }}>
                  <CheckCircle2 className="w-3.5 h-3.5" style={{ color: "var(--ok)" }} />
                  Checklist per il tuo amico:
                </div>
                <p>1. Inviagli il Codice Invito generato e questa Passphrase su WhatsApp/Signal.</p>
                <p>2. Senza passphrase i log cifrati non sono recuperabili.</p>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: "var(--ink-2)" }}>
            <input
              type="checkbox"
              checked={rememberKey}
              onChange={(e) => setRememberKey(e.target.checked)}
              style={{ accentColor: "var(--accent)" }}
            />
            Ricorda chiave su questo PC (sblocco automatico al riavvio)
          </label>

          <button
            type="submit"
            disabled={busy}
            className="tactile-btn w-full py-2.5 rounded-xl disabled:opacity-50 text-sm font-semibold cursor-pointer"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {busy
              ? "Derivazione chiave Argon2id..."
              : groupMode === "unlock"
                ? "Sblocca gruppo"
                : groupMode === "create"
                  ? "Crea gruppo e genera codice invito"
                  : "Unisciti e sblocca"}
          </button>
        </form>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border p-3 text-xs"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "var(--danger)",
            color: "var(--danger)",
          }}
        >
          {error}
        </div>
      )}
      {info && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border p-3 text-xs"
          style={{
            backgroundColor: "var(--ok-soft)",
            borderColor: "var(--ok)",
            color: "var(--ok)",
          }}
        >
          {info}
        </div>
      )}
    </div>
  );
}

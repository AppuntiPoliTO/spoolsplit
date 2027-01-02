import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, Eye, EyeOff, KeyRound, Lock, ShieldCheck, UserPlus, Users } from "lucide-react";
import type { BootstrapSnapshot } from "../types";
import { api } from "../lib/tauri";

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
      setError(String(err));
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
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const isSignedIn = Boolean(snapshot.session_user_id);

  return (
    <div className="max-w-md mx-auto py-6 space-y-5">
      <div className="space-y-1.5">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#FF5C1B]/15 border border-[#FF5C1B]/45 flex items-center justify-center">
            <ShieldCheck className="w-4 h-4 text-[#FF5C1B]" />
          </div>
          <h1 className="text-lg font-semibold text-[#F3EFEA] tracking-tight">
            {isSignedIn ? "Sblocca i log cifrati" : "Accedi a SpoolSplit"}
          </h1>
        </div>
        <p className="text-xs text-[#A8A095] leading-relaxed">
          {isSignedIn
            ? "La passphrase condivisa resta solo su questo PC e deriva la chiave AES-256-GCM con Argon2id."
            : "Gestisci bobine divise a metà e log di stampa cifrati End-to-End con il tuo amico."}
        </p>
      </div>

      {!isSignedIn && snapshot.last_auth_error && (
        <div
          role="alert"
          className="rounded-xl border border-[#F04438]/50 bg-[#F04438]/10 p-3 text-xs text-[#FECACA] flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-[#F04438] shrink-0 mt-0.5" />
          <span>{snapshot.last_auth_error}</span>
        </div>
      )}

      {!isSignedIn ? (
        <form
          onSubmit={handleAuthSubmit}
          className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5"
        >
          <div
            role="tablist"
            aria-label="Modalità accesso"
            className="grid grid-cols-2 rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "signin"}
              onClick={() => setAuthMode("signin")}
              className={`tactile-btn py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                authMode === "signin"
                  ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                  : "text-[#A8A095] hover:text-[#F3EFEA] border border-transparent"
              }`}
            >
              Accedi
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "signup"}
              onClick={() => setAuthMode("signup")}
              className={`tactile-btn py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                authMode === "signup"
                  ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                  : "text-[#A8A095] hover:text-[#F3EFEA] border border-transparent"
              }`}
            >
              Registrati
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-xs text-[#A8A095]">Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@esempio.it"
              className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm text-[#F3EFEA]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-[#A8A095]">Password</span>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm text-[#F3EFEA]"
            />
          </label>

          <button
            type="submit"
            disabled={busy}
            className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
          >
            {busy
              ? "Connessione..."
              : authMode === "signin"
                ? "Accedi"
                : "Crea account"}
          </button>
        </form>
      ) : (
        <form
          onSubmit={handleGroupSubmit}
          className="rounded-2xl border border-[#2E2A26] bg-[#181614] p-4 space-y-3.5"
        >
          <div className="flex items-center justify-between text-xs text-[#A8A095]">
            <span>Connesso come {snapshot.session_email}</span>
            <button
              type="button"
              onClick={async () => onUpdated(await api.authSignOut())}
              className="text-[#FF5C1B] hover:underline cursor-pointer"
            >
              Esci
            </button>
          </div>

          <div
            className={`grid ${
              snapshot.groups.length > 0 ? "grid-cols-3" : "grid-cols-2"
            } rounded-xl bg-[#0C0B0A] p-0.5 border border-[#2E2A26]`}
          >
            {snapshot.groups.length > 0 && (
              <button
                type="button"
                onClick={() => setGroupMode("unlock")}
                className={`tactile-btn py-1.5 text-xs font-medium rounded-lg cursor-pointer flex items-center justify-center gap-1 ${
                  groupMode === "unlock"
                    ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                    : "text-[#A8A095] hover:text-[#F3EFEA] border border-transparent"
                }`}
              >
                <Lock className="w-3 h-3" /> Sblocca
              </button>
            )}
            <button
              type="button"
              onClick={() => setGroupMode("create")}
              className={`tactile-btn py-1.5 text-xs font-medium rounded-lg cursor-pointer flex items-center justify-center gap-1 ${
                groupMode === "create"
                  ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                  : "text-[#A8A095] hover:text-[#F3EFEA] border border-transparent"
              }`}
            >
              <Users className="w-3 h-3" /> Crea gruppo
            </button>
            <button
              type="button"
              onClick={() => setGroupMode("join")}
              className={`tactile-btn py-1.5 text-xs font-medium rounded-lg cursor-pointer flex items-center justify-center gap-1 ${
                groupMode === "join"
                  ? "bg-[#1E1B18] text-[#F3EFEA] border border-[#433D37]"
                  : "text-[#A8A095] hover:text-[#F3EFEA] border border-transparent"
              }`}
            >
              <UserPlus className="w-3 h-3" /> Unisciti
            </button>
          </div>

          {groupMode === "unlock" && snapshot.groups.length > 0 && (
            <label className="block space-y-1">
              <span className="text-xs text-[#A8A095]">Gruppo</span>
              <select
                value={selectedGroupId || snapshot.groups[0].id}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm text-[#F3EFEA]"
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
                <span className="text-xs text-[#A8A095]">Nome gruppo condiviso</span>
                <input
                  type="text"
                  required
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm text-[#F3EFEA]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A8A095]">
                  Il tuo nome visibile all&apos;amico
                </span>
                <input
                  type="text"
                  required
                  placeholder="es. Marco"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm text-[#F3EFEA]"
                />
              </label>
            </>
          )}

          {groupMode === "join" && (
            <>
              <label className="block space-y-1">
                <span className="text-xs text-[#A8A095]">Codice invito gruppo</span>
                <input
                  type="text"
                  required
                  placeholder="es. A1B2C3D4"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm font-mono uppercase text-[#F3EFEA]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A8A095]">Il tuo nome visibile</span>
                <input
                  type="text"
                  required
                  placeholder="es. Luca"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm text-[#F3EFEA]"
                />
              </label>
            </>
          )}

          <label className="block space-y-1">
            <span className="flex items-center gap-1 text-xs text-[#A8A095]">
              <KeyRound className="w-3.5 h-3.5 text-[#FF5C1B]" />
              Passphrase condivisa E2E
            </span>
            <div className="flex gap-2">
              <input
                type={showPassphrase ? "text" : "password"}
                required
                minLength={4}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Passphrase segreta scelta tra voi due"
                className="flex-1 rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm text-[#F3EFEA]"
              />
              <button
                type="button"
                onClick={() => setShowPassphrase((v) => !v)}
                className="tactile-btn px-2.5 py-2 rounded-xl bg-[#1E1B18] hover:bg-[#26221E] border border-[#2E2A26] text-[#E6DFD6] cursor-pointer"
                aria-label="Mostra o nascondi passphrase"
              >
                {showPassphrase ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </label>

          {groupMode === "create" && (
            <div className="space-y-1.5">
              <label className="block space-y-1">
                <span className="text-xs text-[#A8A095]">Conferma passphrase</span>
                <input
                  type={showPassphrase ? "text" : "password"}
                  required
                  minLength={4}
                  value={confirmPassphrase}
                  onChange={(e) => setConfirmPassphrase(e.target.value)}
                  placeholder="Ripeti esattamente la passphrase"
                  className="w-full rounded-xl bg-[#0C0B0A] border border-[#2E2A26] px-3 py-2 text-sm text-[#F3EFEA]"
                />
              </label>
              <p className="text-[11px] text-[#A8A095]">
                Conservatela entrambi: senza questa frase i log cifrati non sono recuperabili.
              </p>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-[#A8A095] cursor-pointer">
            <input
              type="checkbox"
              checked={rememberKey}
              onChange={(e) => setRememberKey(e.target.checked)}
              className="accent-[#FF5C1B]"
            />
            Ricorda chiave su questo PC (sblocco automatico al riavvio)
          </label>

          <button
            type="submit"
            disabled={busy}
            className="tactile-btn w-full py-2.5 rounded-xl bg-[#FF5C1B] hover:bg-[#E54D10] disabled:opacity-50 text-sm font-semibold text-[#11100F] cursor-pointer"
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
          className="rounded-xl border border-[#F04438]/40 bg-[#F04438]/10 p-3 text-xs text-[#FECACA]"
        >
          {error}
        </div>
      )}
      {info && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#34D399]/40 bg-[#34D399]/10 p-3 text-xs text-[#6EE7B7]"
        >
          {info}
        </div>
      )}
    </div>
  );
}

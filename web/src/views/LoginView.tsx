import { useState, type FormEvent } from "react";
import { Lock, LogIn, UserPlus } from "lucide-react";
import { formatUserError } from "../lib/errors";
import { supabase } from "../lib/supabase";

export function LoginView() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (mode === "signin") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (signInError) {
          setError(formatUserError(signInError.message));
        }
      } else {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (signUpError) {
          setError(formatUserError(signUpError.message));
        } else if (!data.session) {
          setInfo("Account creato! Se hai la conferma attiva, controlla l'email e poi accedi.");
          setMode("signin");
        }
      }
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--surface-canvas)] text-[var(--ink-1)] flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shadow-sm shrink-0">
            <svg viewBox="0 0 28 28" className="w-6 h-6" aria-hidden="true">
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
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[var(--ink-1)]">
              SpoolSplit
            </h1>
            <p className="text-xs text-[var(--ink-2)]">
              Controllo rapido bobine e stampe Kobra 3
            </p>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="apple-surface rounded-2xl p-5 space-y-3.5"
        >
          <div
            role="tablist"
            aria-label="Modalità accesso"
            className="grid grid-cols-2 rounded-xl bg-[var(--surface-well)] p-0.5 border border-[var(--hairline)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signin"}
              onClick={() => {
                setMode("signin");
                setError(null);
              }}
              className={`tactile-btn py-2 sm:py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                mode === "signin"
                  ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                  : "text-[var(--ink-2)] border border-transparent"
              }`}
            >
              Accedi
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signup"}
              onClick={() => {
                setMode("signup");
                setError(null);
              }}
              className={`tactile-btn py-2 sm:py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                mode === "signup"
                  ? "bg-[var(--surface-card)] text-[var(--ink-1)] shadow-xs border border-[var(--hairline)] font-semibold"
                  : "text-[var(--ink-2)] border border-transparent"
              }`}
            >
              Registrati
            </button>
          </div>

          <p className="text-xs text-[var(--ink-2)] leading-relaxed">
            {mode === "signin"
              ? "Usa la stessa email e password dell'app desktop SpoolSplit."
              : "Crea il tuo account personale per dividere le bobine con il tuo amico."}
          </p>

          <label className="block space-y-1">
            <span className="text-xs text-[var(--ink-2)]">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nome@esempio.it"
              className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-3 py-2.5 text-sm text-[var(--ink-1)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-[var(--ink-2)]">Password</span>
            <input
              type="password"
              required
              minLength={6}
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl bg-[var(--surface-well)] border border-[var(--hairline)] px-3 py-2.5 text-sm text-[var(--ink-1)]"
            />
          </label>

          <button
            type="submit"
            disabled={busy}
            className="tactile-btn w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-sm font-semibold text-[var(--accent-fg)] flex items-center justify-center gap-2 cursor-pointer"
          >
            {mode === "signin" ? (
              <LogIn className="w-4 h-4" />
            ) : (
              <UserPlus className="w-4 h-4" />
            )}
            {busy ? "Attendere..." : mode === "signin" ? "Accedi" : "Crea account"}
          </button>

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-[var(--danger-soft)] p-2.5 text-xs text-[var(--danger)]"
            >
              {error}
            </div>
          )}
          {info && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl bg-[var(--ok-soft)] p-2.5 text-xs text-[var(--ok)]"
            >
              {info}
            </div>
          )}
        </form>

        <p className="flex items-center justify-center gap-1.5 text-xs text-[var(--ink-3)]">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          Protetto da Supabase Auth e Row Level Security
        </p>
      </div>
    </div>
  );
}

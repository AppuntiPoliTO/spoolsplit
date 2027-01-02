export function formatUserError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const clean = raw.replace(/^Error:\s*/i, "").trim();
  if (!clean) return "Si è verificato un errore imprevisto. Riprova.";

  const lower = clean.toLowerCase();
  if (lower.includes("invalid login credentials")) {
    return "Email o password errati. Controlla le credenziali e riprova.";
  }
  if (lower.includes("email not confirmed")) {
    return "Account non ancora confermato: verifica la tua casella email prima di accedere.";
  }
  if (lower.includes("already registered")) {
    return "Questa email è già registrata: passa alla scheda Accedi.";
  }
  if (lower.includes("codice invito non valido")) {
    return "Codice invito non trovato. Verifica il codice condiviso dal tuo amico.";
  }
  if (lower.includes("passphrase errata") || lower.includes("decifratura fallita")) {
    return "Passphrase E2E errata: controlla maiuscole/minuscole o eventuali spazi.";
  }
  if (lower.includes("10001") || lower.includes("401") || lower.includes("token anycubic scaduto")) {
    return "Token Anycubic Cloud scaduto o non valido: aggiornalo in Impostazioni → Anycubic Cloud.";
  }
  if (lower.startsWith("timeout ") || lower.startsWith("timeout:")) {
    return clean;
  }
  if (lower.includes("timeout")) {
    return "Richiesta scaduta: controlla la connessione Internet e riprova.";
  }
  if (
    lower.includes("dns error") ||
    lower.includes("connection refused") ||
    lower.includes("rete non raggiungibile") ||
    lower.includes("error sending request")
  ) {
    return "Connessione assente o servizio momentaneamente non raggiungibile. Le modifiche verranno sincronizzate al ripristino.";
  }
  if (lower.includes("sblocca") && lower.includes("passphrase")) {
    return "Sblocca prima il gruppo con la passphrase condivisa.";
  }
  if (lower.includes("already_reverted") || lower.includes("già stato annullato")) {
    return "Questa operazione è già stata annullata in precedenza.";
  }
  return clean;
}

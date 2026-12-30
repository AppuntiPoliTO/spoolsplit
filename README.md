# SpoolSplit

Applicazione desktop Windows ad alte prestazioni (**Tauri v2**, backend 100% **Rust**, frontend compatto **React + TypeScript + Tailwind**) per gestire e dividere bobine di filamento 3D tra due amici su **Anycubic Slicer Next** e **Anycubic Kobra 3 + ACE Pro**, con log cifrati End-to-End (**AES-256-GCM + Argon2id**) sincronizzati su **Supabase**.

---

## Funzionalità Principali

1. **Quote 500g / 500g & Avvisi "Mezzo Chilo":**
   - Ogni bobina ha due barre di progresso separate (tua quota vs quota del tuo amico) e lo slot ACE Pro associato (`1..4`).
   - **Avviso Pre-Stampa:** non appena Anycubic Slicer Next esporta il G-code, `spoolsplit-hook.exe` calcola i grammi per slot e avvisa subito se stai per sforare la tua quota.
   - **Avviso Soglia Residua:** evidenziazione in rosso e notifica Windows nativa quando scendi sotto la soglia (default `50g`).
2. **Calcolo Esatto su Stampa Annullata:**
   - Se annulli una stampa a metà, SpoolSplit **non** usa `grammi_totali * percentuale%`: incrocia l'ultimo `current_layer` ricevuto dalla Kobra 3 via MQTT con la mappa reale `layer -> slot -> grammi` estratta dal G-code, mostrando anche i **grammi risparmiati**.
3. **Crittografia End-to-End & Coda Offline SQLite:**
   - La passphrase condivisa non lascia mai i PC e deriva la chiave AES-256-GCM via Argon2id.
   - I token di sessione sono salvati nel **Windows Credential Manager** (`keyring`).
   - Se manca connessione durante la stampa, il log cifrato resta in SQLite (`%LOCALAPPDATA%\SpoolSplit\cache.db`) e viene sincronizzato automaticamente appena torna internet tramite RPC atomica `record_print_usage`.
4. **Modalità Headless in System Tray (predefinita):**
   - All'avvio `spoolsplit.exe` parte silenziosamente nella **System Tray** di Windows (senza aprire finestre ingombranti) e monitora subito Anycubic Cloud + IPC hook.
   - Per aprire la finestra: fai clic sull'icona SpoolSplit nella System Tray (oppure clic destro → **Apri SpoolSplit**, rilancia `spoolsplit.exe`, o usa il flag `--show`).
   - Cliccando la `X` della finestra SpoolSplit torna in background nella Tray; per uscire completamente usa **Esci** dal menu della Tray.
   - Se usi `spoolsplit-launcher.exe` insieme ad Anycubic Slicer Next e chiudi lo slicer mentre la Kobra 3 è `Printing`/`Paused`, resta in Tray fino al termine e poi si chiude automaticamente.

---

## Configurazione Anycubic Slicer Next (Post-processing script)

1. Apri **SpoolSplit → Impostazioni**.
2. Clicca **Copia comando** nella sezione *Post-processing script Anycubic Slicer Next* (esempio: `"C:\...\spoolsplit-hook.exe"`).
3. In **Anycubic Slicer Next**, vai in **Process → Others → Post-processing Scripts** e incolla il comando.
4. Da questo momento ogni slicing esportato invierà in pochi millisecondi la `GcodeFilamentMap` a SpoolSplit.

---

## Avvio automatico all'apertura di file `.3mf` / `.stl` (opzionale)

Se vuoi che SpoolSplit si avvii automaticamente anche quando apri un `.3mf` o `.stl` facendo doppio clic da Esplora Risorse:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
.\scripts\install-slicer-autostart.ps1
```

---

## Configurazione Anycubic Cloud Token (condiviso tra i due amici)

SpoolSplit usa polling REST leggero su `https://cloud-universe.anycubic.com/p/p/workbench/api` (**nessun MQTT Cloud**, così Anycubic Slicer Next e l'altro PC non vengono mai disconnessi):

1. Apri `https://cloud-universe.anycubic.com/file` e accedi con l'account Anycubic condiviso.
2. Premi `F12` → **Console** ed esegui `window.localStorage["XX-Token"]` (oppure `mo_access_token`).
3. Incolla il token in **SpoolSplit → Impostazioni → Anycubic Cloud Token**, seleziona la Kobra 3 e premi **Salva & Sincronizza col gruppo**.
4. Il token viene cifrato End-to-End (AES-256-GCM) e salvato sul gruppo Supabase: il tuo amico non deve inserirlo sul proprio PC.
5. L'idempotenza su `cloud_project_id` + `active_print_claim` garantisce zero doppi addebiti anche se entrambi i PC vedono terminare la stessa stampa nello stesso istante.

---

## Come compilare i `.exe` di produzione da inviare al tuo amico

Prerequisiti sulla macchina di build:
- Rust MSVC (`rust-toolchain.toml` seleziona automaticamente `stable-x86_64-pc-windows-msvc`)
- Visual Studio Build Tools C++ & Windows SDK
- Node.js 20+

Comandi di build:

```powershell
# 1. Installa dipendenze frontend
npm install

# 2. Compila anche i binari accessori (hook & launcher) in Release
cargo build --manifest-path src-tauri\Cargo.toml --release --bin spoolsplit-hook --bin spoolsplit-launcher

# 3. Compila il bundle desktop Tauri v2 (.exe / NSIS installer)
npm run tauri build
```

Troverai:
- Installer Windows / app principale in `src-tauri\target\release\bundle\nsis\` e `src-tauri\target\release\spoolsplit.exe`
- Hook per slicer in `src-tauri\target\release\spoolsplit-hook.exe`
- Launcher sincronizzato in `src-tauri\target\release\spoolsplit-launcher.exe`

**Cosa inviare al tuo amico:**
Metti nella stessa cartella `spoolsplit.exe`, `spoolsplit-hook.exe` e `spoolsplit-launcher.exe` (oppure l'installer + i due eseguibili accessori nella stessa directory di installazione).  
Il tuo amico dovrà solo:
1. Aprire **SpoolSplit** e creare/accedere col proprio account email/password.
2. Selezionare **Unisciti**, inserire il tuo **codice invito** e la **passphrase condivisa**.
3. Configurare il comando di *Post-processing script* in Anycubic Slicer Next e l'IP locale della Kobra 3.

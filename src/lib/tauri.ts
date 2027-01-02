import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AnycubicPrinterSummary,
  AppSettings,
  BootstrapSnapshot,
  CloudDiagnosticReport,
  DecryptedLogEntry,
  PrePrintWarning,
  PrintAssignment,
  PrinterTelemetry,
  SplitAllocationMode,
  UpdateInfo,
} from "../types";

export const api = {
  getBootstrapState: () => invoke<BootstrapSnapshot>("get_bootstrap_state"),
  authSignIn: (email: string, password: string) =>
    invoke<BootstrapSnapshot>("auth_sign_in", { email, password }),
  authSignUp: (email: string, password: string) =>
    invoke<BootstrapSnapshot | null>("auth_sign_up", { email, password }),
  authSignOut: () => invoke<BootstrapSnapshot>("auth_sign_out"),

  createGroup: (
    groupName: string,
    displayName: string,
    passphrase: string,
    rememberKey?: boolean,
  ) =>
    invoke<BootstrapSnapshot>("create_group", {
      groupName,
      displayName,
      passphrase,
      rememberKey,
    }),
  joinGroup: (
    inviteCode: string,
    displayName: string,
    passphrase: string,
    rememberKey?: boolean,
  ) =>
    invoke<BootstrapSnapshot>("join_group", {
      inviteCode,
      displayName,
      passphrase,
      rememberKey,
    }),
  unlockGroup: (groupId: string, passphrase: string, rememberKey?: boolean) =>
    invoke<BootstrapSnapshot>("unlock_group", { groupId, passphrase, rememberKey }),
  lockGroup: () => invoke<BootstrapSnapshot>("lock_group"),
  switchGroup: (groupId: string) => invoke<BootstrapSnapshot>("switch_group", { groupId }),

  syncNow: () => invoke<BootstrapSnapshot>("sync_now"),

  createSpool: (args: {
    name: string;
    material: string;
    colorHex: string;
    initialTotalGrams: number;
    aceSlot: number | null;
    lowThresholdGrams: number;
    myInitialGrams: number | null;
    actualRemainingGrams?: number | null;
    splitMode?: SplitAllocationMode | null;
    needsSetup?: boolean | null;
    costEur?: number | null;
  }) => invoke<BootstrapSnapshot>("create_spool", args),

  updateSpool: (args: {
    spoolId: string;
    aceSlot: number | null;
    lowThresholdGrams: number;
    archived: boolean;
  }) => invoke<BootstrapSnapshot>("update_spool", args),

  updateSpoolDetails: (args: {
    spoolId: string;
    name: string;
    material: string;
    colorHex: string;
    initialTotalGrams: number;
    aceSlot: number | null;
    lowThresholdGrams: number;
    needsSetup?: boolean | null;
    costEur?: number | null;
  }) => invoke<BootstrapSnapshot>("update_spool_details", args),

  calibrateSpool: (args: {
    spoolId: string;
    nominalTotalGrams: number;
    actualRemainingGrams: number;
    splitMode: SplitAllocationMode;
    customMyRemaining: number | null;
    notes: string | null;
    replayLoggedPrints?: boolean | null;
  }) => invoke<BootstrapSnapshot>("calibrate_spool", args),

  settleFriendBalance: (spoolId?: string | null) =>
    invoke<BootstrapSnapshot>("settle_friend_balance", { spoolId: spoolId ?? null }),

  adjustSpoolManual: (args: {
    spoolId: string;
    targetUserId: string;
    gramsDeltaDeduct: number;
    notes: string;
  }) => invoke<BootstrapSnapshot>("adjust_spool_manual", args),

  undoPrintLog: (logId: string) =>
    invoke<BootstrapSnapshot>("undo_print_log", { logId }),

  replaceAceSpool: (args: {
    oldSpoolId: string;
    name: string;
    material: string;
    colorHex: string;
    initialTotalGrams: number;
    lowThresholdGrams: number;
    myInitialGrams: number | null;
    actualRemainingGrams?: number | null;
    splitMode?: SplitAllocationMode | null;
    costEur?: number | null;
  }) => invoke<BootstrapSnapshot>("replace_ace_spool", args),

  fetchLogsPage: (offset: number, limit: number) =>
    invoke<DecryptedLogEntry[]>("fetch_logs_page", { offset, limit }),

  setPrintAssignment: (assignment: PrintAssignment) =>
    invoke<BootstrapSnapshot>("set_print_assignment", { assignment }),
  saveAnycubicCloudConfig: (args: {
    rawToken: string | null;
    selectedPrinterId: string | null;
  }) => invoke<BootstrapSnapshot>("save_anycubic_cloud_config", args),
  fetchCloudPrinters: () => invoke<AnycubicPrinterSummary[]>("fetch_cloud_printers"),
  testAnycubicCloudConnection: () =>
    invoke<CloudDiagnosticReport>("test_anycubic_cloud_connection"),
  syncAceProNow: () => invoke<BootstrapSnapshot>("sync_ace_pro_now"),
  mountSpoolToAce: (spoolId: string, aceSlot: number | null) =>
    invoke<BootstrapSnapshot>("mount_spool_to_ace", { spoolId, aceSlot }),
  archiveSpool: (spoolId: string, archived: boolean) =>
    invoke<BootstrapSnapshot>("archive_spool", { spoolId, archived }),
  loadGcodeFile: (path: string) =>
    invoke<BootstrapSnapshot>("load_gcode_file", { path }),
  loadGcodeContent: (filename: string, content: string) =>
    invoke<BootstrapSnapshot>("load_gcode_content", { filename, content }),
  clearGcodeMap: () => invoke<BootstrapSnapshot>("clear_gcode_map"),

  saveSettings: (newSettings: AppSettings) =>
    invoke<BootstrapSnapshot>("save_settings", { newSettings }),
  setAutostartEnabled: (enabled: boolean) =>
    invoke<BootstrapSnapshot>("set_autostart_enabled", { enabled }),
  detectSlicerPath: () => invoke<string | null>("detect_slicer_path"),
  launchSlicerNow: () => invoke<void>("launch_slicer_now"),
  installSlicerHook: () => invoke<BootstrapSnapshot>("install_slicer_hook"),
  removeSlicerHook: () => invoke<BootstrapSnapshot>("remove_slicer_hook"),
  fetchCloudHistory: () => invoke<BootstrapSnapshot>("fetch_cloud_history"),
  importCloudProject: (args: {
    projectId: string;
    assignment: PrintAssignment;
    spoolId: string | null;
    slotSpoolOverrides?: Record<number, string> | null;
  }) => invoke<BootstrapSnapshot>("import_cloud_project", args),
  dismissCloudProject: (projectId: string) =>
    invoke<BootstrapSnapshot>("dismiss_cloud_project", { projectId }),
  setGroupHistorySince: (sinceTs: number) =>
    invoke<BootstrapSnapshot>("set_group_history_since", { sinceTs }),
  checkForUpdates: () => invoke<UpdateInfo>("check_for_updates"),
  installAppUpdate: () => invoke<void>("install_app_update"),

  mockStartSamplePrint: (useHeavyGcode: boolean) =>
    invoke<BootstrapSnapshot>("mock_start_sample_print", { useHeavyGcode }),
  mockStepLayers: (delta: number) => invoke<void>("mock_step_layers", { delta }),
  mockPause: () => invoke<void>("mock_pause"),
  mockResume: () => invoke<void>("mock_resume"),
  mockComplete: () => invoke<void>("mock_complete"),
  mockCancelNow: () => invoke<void>("mock_cancel_now"),
  mockResetIdle: () => invoke<void>("mock_reset_idle"),
};

export function subscribeEvents(handlers: {
  onStateUpdated: (snap: BootstrapSnapshot) => void;
  onTelemetry: (t: PrinterTelemetry) => void;
  onPreWarning: (warnings: PrePrintWarning[]) => void;
  onFinalized: (msg: string) => void;
}): Promise<UnlistenFn[]> {
  return Promise.all([
    listen<BootstrapSnapshot>("state:updated", (e) => handlers.onStateUpdated(e.payload)),
    listen<PrinterTelemetry>("printer:telemetry", (e) => handlers.onTelemetry(e.payload)),
    listen<PrePrintWarning[]>("print:pre-warning", (e) => handlers.onPreWarning(e.payload)),
    listen<string>("print:finalized", (e) => handlers.onFinalized(e.payload)),
  ]);
}

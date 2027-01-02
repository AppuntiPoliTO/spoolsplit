export type PrintAssignment = "self_user" | "partner_user" | "split5050";
export type SplitAllocationMode = "split5050" | "all_mine" | "all_partner" | "custom";

export type PrinterState =
  | "disconnected"
  | "idle"
  | "printing"
  | "paused"
  | "completed"
  | "cancelled";

export interface AppSettings {
  use_mock_printer: boolean;
  slicer_path: string;
  default_low_threshold_grams: number;
  sync_lifecycle_with_slicer: boolean;
  active_group_id: string | null;
  remember_group_key: boolean;
  supabase_url: string;
  supabase_publishable_key: string;
  history_since_ts: number;
  telegram_bot_token: string;
  telegram_chat_id: number | null;
  auto_check_updates: boolean;
  auto_configure_slicer_hook: boolean;
}

export interface SlicerHookStatus {
  slicer_config_dir: string | null;
  total_user_profiles: number;
  configured_profiles: number;
  hook_command: string;
  profile_names: string[];
}

export interface CloudMaterialUsage {
  slot: number;
  material_type: string;
  color_hex: string;
  estimated_grams: number;
  counted_grams: number;
}

export interface CloudProjectRecord {
  project_id: string;
  filename: string;
  state: PrinterState;
  current_layer: number;
  total_layers: number;
  progress_pct: number;
  estimated_grams: number;
  used_grams: number;
  created_at_ts: number;
  materials: CloudMaterialUsage[];
  active_slot: number | null;
  preview_url?: string | null;
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_notes: string;
  download_url: string | null;
  html_url: string;
}

export interface AceSlotReading {
  slot_index: number;
  loaded: boolean;
  material: string;
  color_hex: string;
  sku: string | null;
}

export interface AnycubicPrinterSummary {
  id: string;
  name: string;
  model: string;
  online: boolean;
  ace_slots: AceSlotReading[];
}

export interface CloudDiagnosticReport {
  ok: boolean;
  token_expired: boolean;
  summary: string;
  printers: AnycubicPrinterSummary[];
  redacted_dump_json: string;
}

export interface ActivePrintClaim {
  group_id: string;
  cloud_project_id: string | null;
  filename: string | null;
  claimed_by_user_id: string;
  split_mode: "owner" | "shared_50_50" | string;
  updated_at: string;
}

export interface GroupRecord {
  id: string;
  name: string;
  invite_code: string;
  kdf_salt: string;
  key_canary: string | null;
  key_canary_nonce: string | null;
  created_by: string;
  created_at: string;
  encrypted_anycubic_token: string | null;
  anycubic_token_nonce: string | null;
  anycubic_token_updated_at: string | null;
  selected_printer_id: string | null;
  connected_printer_name: string | null;
  connected_printer_online: boolean;
  ace_slots_snapshot: AceSlotReading[];
  dismissed_cloud_ids: string[];
  history_since_ts: number;
}

export interface GroupMemberRecord {
  group_id: string;
  user_id: string;
  display_name: string;
  role: string;
  joined_at: string;
}

export interface SpoolQuota {
  id: string;
  spool_id: string;
  user_id: string;
  display_name: string;
  initial_grams: number;
  remaining_grams: number;
  updated_at: string;
}

export interface Spool {
  id: string;
  group_id: string;
  name: string;
  material: string;
  color_hex: string;
  initial_total_grams: number;
  ace_slot: number | null;
  last_ace_slot: number | null;
  ace_sku: string | null;
  source: string;
  low_threshold_grams: number;
  archived: boolean;
  needs_setup: boolean;
  partner_reserved_remaining: number | null;
  cost_eur: number | null;
  updated_at: string;
  quotas: SpoolQuota[];
}

export interface FriendSpoolDebt {
  spool_id: string;
  spool_name: string;
  debtor_user_id: string;
  creditor_user_id: string;
  amount_grams: number;
  amount_eur: number | null;
}

export interface FriendBalanceSummary {
  net_grams_owed_to_me: number;
  net_eur_owed_to_me: number;
  per_spool_debts: FriendSpoolDebt[];
}

export interface UserDeduction {
  user_id: string;
  grams: number;
}

export interface PrintLogPayload {
  filename: string;
  total_layers: number;
  stopped_at_layer: number | null;
  slot_breakdown_grams: Record<number, number>;
  expected_grams: number;
  actual_grams: number;
  saved_grams: number;
  assignment: PrintAssignment;
  stop_reason: string;
  notes: string;
  undo_deductions?: UserDeduction[] | null;
  thumbnail_data_url?: string | null;
}

export interface DecryptedLogEntry {
  id: string;
  spool_id: string;
  spool_name: string;
  user_id: string;
  user_display_name: string;
  status: "completed" | "cancelled" | "manual_adjustment" | string;
  grams_deducted: number;
  reverted_log_id: string | null;
  created_at: string;
  payload: PrintLogPayload | null;
  decrypt_error: string | null;
}

export interface PrinterTelemetry {
  state: PrinterState;
  filename: string | null;
  cloud_project_id: string | null;
  current_layer: number;
  total_layers: number;
  progress_pct: number;
  active_slot: number;
  estimated_grams: number;
  nozzle_temp_c: number | null;
  bed_temp_c: number | null;
  printer_name: string;
  printer_online: boolean;
  ace_slots: AceSlotReading[];
  is_mock: boolean;
  token_expired: boolean;
  last_error: string | null;
  updated_at: string;
}

export interface GcodeFilamentMap {
  filename: string;
  total_layers: number;
  slot_totals: Record<number, number>;
  layers: Record<number, Record<number, number>>;
  thumbnail_data_url?: string | null;
  created_at: string;
}

export interface PrePrintWarning {
  spool_id: string;
  spool_name: string;
  ace_slot: number;
  required_grams: number;
  remaining_grams: number;
  shortfall_grams: number;
  message: string;
}

export interface LowQuotaAlert {
  spool_id: string;
  spool_name: string;
  remaining_grams: number;
  threshold_grams: number;
  message: string;
}

export interface SpoolSlotHistoryEntry {
  id: string;
  group_id: string;
  spool_id: string;
  ace_slot: number;
  mounted_at: string;
  unmounted_at: string | null;
}

export interface BootstrapSnapshot {
  settings: AppSettings;
  session_email: string | null;
  session_user_id: string | null;
  groups: GroupRecord[];
  active_group: GroupRecord | null;
  group_members: GroupMemberRecord[];
  is_unlocked: boolean;
  anycubic_token_configured: boolean;
  anycubic_token_updated_at: string | null;
  anycubic_token_expired: boolean;
  selected_printer_id: string | null;
  cloud_printers: AnycubicPrinterSummary[];
  pending_cloud_projects: CloudProjectRecord[];
  active_print_claim: ActivePrintClaim | null;
  spools: Spool[];
  slot_history: SpoolSlotHistoryEntry[];
  logs: DecryptedLogEntry[];
  telemetry: PrinterTelemetry;
  active_gcode_map: GcodeFilamentMap | null;
  print_assignment: PrintAssignment;
  pre_print_warnings: PrePrintWarning[];
  low_quota_alerts: LowQuotaAlert[];
  friend_balance: FriendBalanceSummary;
  last_auth_error: string | null;
  autostart_enabled: boolean;
  pending_sync_count: number;
  dead_letter_count: number;
  last_sync_at: string | null;
  pending_exit_after_print: boolean;
  hook_command: string;
  slicer_hook_status: SlicerHookStatus;
  available_update: UpdateInfo | null;
}

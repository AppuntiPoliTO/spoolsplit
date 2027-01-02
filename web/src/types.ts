export type PrintAssignment = "self_user" | "partner_user" | "split5050";

export interface AceSlotSnapshot {
  slot_index: number;
  loaded: boolean;
  material: string;
  color_hex: string;
  sku?: string | null;
}

export interface GroupRecord {
  id: string;
  name: string;
  invite_code: string;
  kdf_salt: string;
  key_canary?: string | null;
  key_canary_nonce?: string | null;
  created_by: string;
  created_at: string;
  connected_printer_name?: string | null;
  connected_printer_online?: boolean;
  ace_slots_snapshot?: AceSlotSnapshot[];
}

export interface GroupMember {
  group_id: string;
  user_id: string;
  display_name: string;
  role: "owner" | "member";
  joined_at: string;
}

export interface SpoolQuotaRow {
  id: string;
  group_id: string;
  spool_id: string;
  user_id: string;
  initial_grams: number;
  remaining_grams: number;
  updated_at: string;
}

export interface SpoolRow {
  id: string;
  group_id: string;
  name: string;
  material: string;
  color_hex: string;
  initial_total_grams: number;
  ace_slot: number | null;
  last_ace_slot?: number | null;
  ace_sku?: string | null;
  source?: string;
  low_threshold_grams: number;
  archived: boolean;
  needs_setup?: boolean;
  cost_eur?: number | null;
  partner_reserved_remaining?: number | null;
  updated_at: string;
  spool_quotas: SpoolQuotaRow[];
}

export interface ActivePrintClaim {
  group_id: string;
  cloud_project_id: string | null;
  filename: string | null;
  claimed_by_user_id: string;
  split_mode: "owner" | "shared_50_50" | string;
  status: "idle" | "printing" | "paused" | "completed" | "cancelled" | string;
  progress_percent: number;
  current_layer: number;
  total_layers: number;
  grams_used_so_far: number;
  estimated_total_grams: number;
  spool_id: string | null;
  updated_at: string;
}

export interface EncryptedPrintLogRow {
  id: string;
  group_id: string;
  spool_id: string;
  user_id: string;
  status: "completed" | "cancelled" | "manual_adjustment" | string;
  grams_deducted: number;
  encrypted_payload: string;
  nonce: string;
  cloud_project_id: string | null;
  reverted_log_id?: string | null;
  created_at: string;
}

export interface UndoDeductionEntry {
  user_id: string;
  grams: number;
}

export interface PrintLogPayload {
  filename: string;
  total_layers: number;
  stopped_at_layer: number | null;
  slot_breakdown_grams?: Record<string, number>;
  expected_grams: number;
  actual_grams: number;
  saved_grams: number;
  assignment: PrintAssignment | string;
  stop_reason: string;
  notes: string;
  undo_deductions?: UndoDeductionEntry[] | null;
  thumbnail_data_url?: string | null;
}

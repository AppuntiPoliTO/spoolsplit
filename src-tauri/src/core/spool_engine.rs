use super::gcode_parser::GcodeFilamentMap;
use crate::printer::anycubic_cloud::AceSlotReading;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

pub const DEFAULT_LOW_THRESHOLD_GRAMS: f64 = 50.0;
pub const DEFAULT_ACE_SPOOL_GRAMS: f64 = 1000.0;

fn default_manual_source() -> String {
    "manual".to_string()
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrintAssignment {
    SelfUser,
    PartnerUser,
    Split5050,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrintLogStatus {
    Completed,
    Cancelled,
    ManualAdjustment,
}

impl PrintLogStatus {
    pub fn as_db_str(&self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::ManualAdjustment => "manual_adjustment",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpoolQuota {
    pub id: Uuid,
    pub spool_id: Uuid,
    pub user_id: Uuid,
    pub display_name: String,
    pub initial_grams: f64,
    pub remaining_grams: f64,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Spool {
    pub id: Uuid,
    pub group_id: Uuid,
    pub name: String,
    pub material: String,
    pub color_hex: String,
    pub initial_total_grams: f64,
    pub ace_slot: Option<u8>,
    #[serde(default)]
    pub last_ace_slot: Option<u8>,
    #[serde(default)]
    pub ace_sku: Option<String>,
    #[serde(default = "default_manual_source")]
    pub source: String,
    pub low_threshold_grams: f64,
    pub archived: bool,
    #[serde(default)]
    pub needs_setup: bool,
    #[serde(default)]
    pub partner_reserved_remaining: Option<f64>,
    #[serde(default)]
    pub cost_eur: Option<f64>,
    pub updated_at: DateTime<Utc>,
    pub quotas: Vec<SpoolQuota>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct QuotaInitSpec {
    pub user_id: Uuid,
    pub initial_grams: f64,
    pub remaining_grams: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SplitAllocationMode {
    Split5050,
    AllMine,
    AllPartner,
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FriendSpoolDebt {
    pub spool_id: Uuid,
    pub spool_name: String,
    pub debtor_user_id: Uuid,
    pub creditor_user_id: Uuid,
    pub amount_grams: f64,
    #[serde(default)]
    pub amount_eur: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct FriendBalanceSummary {
    /// Positive => partner owes me; Negative => I owe partner.
    pub net_grams_owed_to_me: f64,
    #[serde(default)]
    pub net_eur_owed_to_me: f64,
    pub per_spool_debts: Vec<FriendSpoolDebt>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SpoolSlotHistoryEntry {
    pub id: Uuid,
    pub group_id: Uuid,
    pub spool_id: Uuid,
    pub ace_slot: u8,
    pub mounted_at: DateTime<Utc>,
    #[serde(default)]
    pub unmounted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpoolMatchConfidence {
    ExactHistoryMatch,
    ExactSlotAndColor,
    MovedSlot,
    ShelfMatch,
    SimilarColor,
    AmbiguousDuplicate,
    SlotFallback,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SpoolMatchResult {
    pub spool_id: Uuid,
    pub confidence: SpoolMatchConfidence,
    pub color_distance: Option<f64>,
    pub ambiguous_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AceSyncAction {
    MoveToShelf {
        spool_id: Uuid,
    },
    MountFromShelf {
        spool_id: Uuid,
        slot_index: u8,
    },
    CreateNewOnSlot {
        slot_index: u8,
        name: String,
        material: String,
        color_hex: String,
        sku: Option<String>,
    },
}

impl Spool {
    pub fn total_remaining_grams(&self) -> f64 {
        self.quotas.iter().map(|q| q.remaining_grams).sum()
    }

    pub fn quota_for_user(&self, user_id: Uuid) -> Option<&SpoolQuota> {
        self.quotas.iter().find(|q| q.user_id == user_id)
    }

    pub fn partner_quota(&self, my_user_id: Uuid) -> Option<&SpoolQuota> {
        self.quotas.iter().find(|q| q.user_id != my_user_id)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PrePrintWarning {
    pub spool_id: Uuid,
    pub spool_name: String,
    pub ace_slot: u8,
    pub required_grams: f64,
    pub remaining_grams: f64,
    pub shortfall_grams: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LowQuotaAlert {
    pub spool_id: Uuid,
    pub spool_name: String,
    pub remaining_grams: f64,
    pub threshold_grams: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct UserDeduction {
    pub user_id: Uuid,
    pub grams: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SpoolDeductionPlan {
    pub spool_id: Uuid,
    pub spool_name: String,
    pub ace_slot: Option<u8>,
    pub expected_grams: f64,
    pub actual_grams: f64,
    pub saved_grams: f64,
    pub user_deductions: Vec<UserDeduction>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PrintLogPayload {
    pub filename: String,
    pub total_layers: u32,
    pub stopped_at_layer: Option<u32>,
    pub slot_breakdown_grams: BTreeMap<u8, f64>,
    pub expected_grams: f64,
    pub actual_grams: f64,
    pub saved_grams: f64,
    pub assignment: PrintAssignment,
    pub stop_reason: String,
    pub notes: String,
    #[serde(default)]
    pub undo_deductions: Option<Vec<UserDeduction>>,
    #[serde(default)]
    pub thumbnail_data_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LoggedPrintDeductionInput {
    pub id: Uuid,
    pub spool_id: Uuid,
    pub user_id: Uuid,
    pub status: String,
    pub grams_deducted: f64,
    pub reverted_log_id: Option<Uuid>,
    pub payload: Option<PrintLogPayload>,
}

/// Sums active (non-reverted) `completed` and `cancelled` print deductions per user
/// for a given spool so calibrating initial spool weight preserves already-logged prints.
pub fn compute_logged_print_deductions_for_spool(
    spool_id: Uuid,
    logs: &[LoggedPrintDeductionInput],
    member_ids: &[Uuid],
) -> BTreeMap<Uuid, f64> {
    let reverted_ids: HashSet<Uuid> = logs.iter().filter_map(|l| l.reverted_log_id).collect();
    let mut totals: BTreeMap<Uuid, f64> = BTreeMap::new();

    for l in logs {
        if l.spool_id != spool_id {
            continue;
        }
        if l.reverted_log_id.is_some() || reverted_ids.contains(&l.id) {
            continue;
        }
        if l.status != "completed" && l.status != "cancelled" {
            continue;
        }
        if let Some(payload) = &l.payload {
            if let Some(deds) = &payload.undo_deductions {
                if !deds.is_empty() {
                    for d in deds {
                        *totals.entry(d.user_id).or_insert(0.0) += d.grams;
                    }
                    continue;
                }
            }
            if l.grams_deducted.abs() > 0.001 {
                let partner_uid = member_ids.iter().copied().find(|&uid| uid != l.user_id);
                for d in split_user_deductions(
                    l.grams_deducted,
                    payload.assignment,
                    l.user_id,
                    partner_uid,
                ) {
                    *totals.entry(d.user_id).or_insert(0.0) += d.grams;
                }
            }
        }
    }

    for v in totals.values_mut() {
        *v = round2(*v);
    }
    totals
}

/// Builds default 500/500 (or 50/50) split quotas for a new physical spool.
pub fn default_split_quotas(
    total_grams: f64,
    user_a: Uuid,
    user_b: Option<Uuid>,
) -> Vec<(Uuid, f64)> {
    match user_b {
        Some(partner) => {
            let half = round2(total_grams / 2.0);
            let rest = round2(total_grams - half);
            vec![(user_a, half), (partner, rest)]
        }
        None => {
            // Reserve half for the creator so when the friend joins via invite code,
            // join_group_by_invite automatically assigns the other half!
            let half = round2(total_grams / 2.0);
            vec![(user_a, half)]
        }
    }
}

/// Builds quota specifications for partial / scale / custom spool setup,
/// returning `(quotas, partner_reserved_remaining)` so late-joining friends
/// receive the exact reserved remaining filament instead of a full half.
pub fn build_partial_split_quotas(
    nominal_total: f64,
    actual_remaining: f64,
    split_mode: SplitAllocationMode,
    custom_my_remaining: Option<f64>,
    my_user_id: Uuid,
    partner_user_id: Option<Uuid>,
) -> (Vec<QuotaInitSpec>, f64) {
    let nominal = round2(nominal_total.max(1.0));
    let remaining = round2(actual_remaining.max(0.0));

    let (my_rem, partner_rem, my_init, partner_init) = match split_mode {
        SplitAllocationMode::Split5050 => {
            let half_rem = round2(remaining / 2.0);
            let rest_rem = round2((remaining - half_rem).max(0.0));
            let half_init = round2(nominal / 2.0);
            let rest_init = round2((nominal - half_init).max(0.0));
            (half_rem, rest_rem, half_init, rest_init)
        }
        SplitAllocationMode::AllMine => (remaining, 0.0, nominal, 0.0),
        SplitAllocationMode::AllPartner => (0.0, remaining, 0.0, nominal),
        SplitAllocationMode::Custom => {
            let mine = round2(custom_my_remaining.unwrap_or(remaining / 2.0).clamp(0.0, remaining));
            let partner = round2((remaining - mine).max(0.0));
            let (m_init, p_init) = if remaining > 0.001 {
                let m = round2((nominal * (mine / remaining)).clamp(0.0, nominal));
                let p = round2((nominal - m).max(0.0));
                (m, p)
            } else {
                (round2(nominal / 2.0), round2(nominal - round2(nominal / 2.0)))
            };
            (mine, partner, m_init, p_init)
        }
    };

    match partner_user_id {
        Some(partner_id) => (
            vec![
                QuotaInitSpec {
                    user_id: my_user_id,
                    initial_grams: my_init,
                    remaining_grams: my_rem,
                },
                QuotaInitSpec {
                    user_id: partner_id,
                    initial_grams: partner_init,
                    remaining_grams: partner_rem,
                },
            ],
            0.0,
        ),
        None => (
            vec![QuotaInitSpec {
                user_id: my_user_id,
                initial_grams: my_init,
                remaining_grams: my_rem,
            }],
            partner_rem,
        ),
    }
}

/// Computes overage debts across active spools when one user's quota drops below 0g into the partner's filament.
pub fn compute_friend_balance(
    spools: &[Spool],
    my_user_id: Uuid,
    partner_user_id: Option<Uuid>,
) -> FriendBalanceSummary {
    let mut summary = FriendBalanceSummary::default();
    let Some(partner_id) = partner_user_id else {
        return summary;
    };

    for spool in spools.iter().filter(|s| !s.archived) {
        let my_rem = spool
            .quota_for_user(my_user_id)
            .map(|q| q.remaining_grams)
            .unwrap_or(0.0);
        let partner_rem = spool
            .quota_for_user(partner_id)
            .map(|q| q.remaining_grams)
            .unwrap_or(0.0);

        if my_rem < -0.01 {
            let debt = round2(-my_rem);
            let debt_eur = spool
                .cost_eur
                .filter(|&c| c > 0.0 && spool.initial_total_grams > 0.0)
                .map(|c| round2(c * (debt / spool.initial_total_grams)));
            summary.net_grams_owed_to_me = round2(summary.net_grams_owed_to_me - debt);
            if let Some(eur) = debt_eur {
                summary.net_eur_owed_to_me = round2(summary.net_eur_owed_to_me - eur);
            }
            summary.per_spool_debts.push(FriendSpoolDebt {
                spool_id: spool.id,
                spool_name: spool.name.clone(),
                debtor_user_id: my_user_id,
                creditor_user_id: partner_id,
                amount_grams: debt,
                amount_eur: debt_eur,
            });
        }
        if partner_rem < -0.01 {
            let debt = round2(-partner_rem);
            let debt_eur = spool
                .cost_eur
                .filter(|&c| c > 0.0 && spool.initial_total_grams > 0.0)
                .map(|c| round2(c * (debt / spool.initial_total_grams)));
            summary.net_grams_owed_to_me = round2(summary.net_grams_owed_to_me + debt);
            if let Some(eur) = debt_eur {
                summary.net_eur_owed_to_me = round2(summary.net_eur_owed_to_me + eur);
            }
            summary.per_spool_debts.push(FriendSpoolDebt {
                spool_id: spool.id,
                spool_name: spool.name.clone(),
                debtor_user_id: partner_id,
                creditor_user_id: my_user_id,
                amount_grams: debt,
                amount_eur: debt_eur,
            });
        }
    }

    summary
}

/// Checks whether a newly intercepted G-code will exceed the assigned user's quota on any ACE Pro slot.
pub fn evaluate_pre_print(
    map: &GcodeFilamentMap,
    spools: &[Spool],
    assignment: PrintAssignment,
    my_user_id: Uuid,
    partner_user_id: Option<Uuid>,
) -> Vec<PrePrintWarning> {
    let mut warnings = Vec::new();

    for (&slot_idx, &required_total_g) in &map.slot_totals {
        if required_total_g <= 0.01 {
            continue;
        }
        let ace_slot_1based = slot_idx + 1;
        let Some(spool) = spools
            .iter()
            .find(|s| !s.archived && s.ace_slot == Some(ace_slot_1based))
        else {
            continue;
        };

        let check_targets: Vec<(Uuid, f64, &str)> = match assignment {
            PrintAssignment::SelfUser => vec![(my_user_id, required_total_g, "tua")],
            PrintAssignment::PartnerUser => match partner_user_id {
                Some(pid) => vec![(pid, required_total_g, "del tuo amico")],
                None => vec![],
            },
            PrintAssignment::Split5050 => {
                let half = round2(required_total_g / 2.0);
                let mut v = vec![(my_user_id, half, "tua (50%)")];
                if let Some(pid) = partner_user_id {
                    v.push((pid, round2(required_total_g - half), "del tuo amico (50%)"));
                }
                v
            }
        };

        for (target_uid, needed_g, owner_label) in check_targets {
            if let Some(quota) = spool.quota_for_user(target_uid) {
                if needed_g > quota.remaining_grams {
                    let shortfall = round2(needed_g - quota.remaining_grams.max(0.0));
                    let remaining_clamped = round2(quota.remaining_grams);
                    let msg = if target_uid == my_user_id {
                        format!(
                            "Attenzione ({}): stai per sforare la {} quota su Slot {} (richiesti {:.1}g, restano {:.1}g: mancheranno {:.1}g e intaccherai la quota del tuo amico).",
                            spool.name,
                            owner_label,
                            ace_slot_1based,
                            needed_g,
                            remaining_clamped,
                            shortfall
                        )
                    } else {
                        format!(
                            "Attenzione ({}): la stampa supera la quota {} (richiesti {:.1}g, restano {:.1}g: sforamento di {:.1}g).",
                            spool.name, owner_label, needed_g, remaining_clamped, shortfall
                        )
                    };
                    warnings.push(PrePrintWarning {
                        spool_id: spool.id,
                        spool_name: spool.name.clone(),
                        ace_slot: ace_slot_1based,
                        required_grams: round2(needed_g),
                        remaining_grams: remaining_clamped,
                        shortfall_grams: shortfall,
                        message: msg,
                    });
                }
            }
        }
    }

    warnings
}

/// Computes exact per-spool and per-user deductions on completion or cancellation.
/// On `Cancelled`, intersects `stopped_at_layer` with `GcodeFilamentMap` (never `total * %`).
#[allow(clippy::too_many_arguments)]
pub fn compute_usage_deductions(
    map: Option<&GcodeFilamentMap>,
    spools: &[Spool],
    status: PrintLogStatus,
    stopped_at_layer: Option<u32>,
    fallback_telemetry_grams: f64,
    fallback_active_slot: u8,
    assignment: PrintAssignment,
    my_user_id: Uuid,
    partner_user_id: Option<Uuid>,
) -> Vec<SpoolDeductionPlan> {
    let mut plans = Vec::new();

    if let Some(gcode_map) = map {
        let actual_by_slot = match status {
            PrintLogStatus::Cancelled => {
                let layer = stopped_at_layer.unwrap_or(0);
                gcode_map.grams_at_layer(layer)
            }
            PrintLogStatus::Completed | PrintLogStatus::ManualAdjustment => {
                gcode_map.slot_totals.clone()
            }
        };

        for (&slot_idx, &expected_g) in &gcode_map.slot_totals {
            let actual_g = actual_by_slot.get(&slot_idx).copied().unwrap_or(0.0);
            if expected_g <= 0.001 && actual_g <= 0.001 {
                continue;
            }
            let ace_slot_1based = slot_idx + 1;
            let Some(spool) = spools
                .iter()
                .find(|s| !s.archived && s.ace_slot == Some(ace_slot_1based))
                .or_else(|| spools.iter().find(|s| !s.archived))
            else {
                continue;
            };

            let actual_rounded = round2(actual_g);
            let expected_rounded = round2(expected_g);
            let saved_rounded = round2((expected_rounded - actual_rounded).max(0.0));
            let user_deductions =
                split_user_deductions(actual_rounded, assignment, my_user_id, partner_user_id);

            plans.push(SpoolDeductionPlan {
                spool_id: spool.id,
                spool_name: spool.name.clone(),
                ace_slot: spool.ace_slot,
                expected_grams: expected_rounded,
                actual_grams: actual_rounded,
                saved_grams: saved_rounded,
                user_deductions,
            });
        }
    } else if fallback_telemetry_grams > 0.0 {
        // Fallback ONLY if no local G-code map was available
        let ace_slot_1based = fallback_active_slot + 1;
        if let Some(spool) = spools
            .iter()
            .find(|s| !s.archived && s.ace_slot == Some(ace_slot_1based))
            .or_else(|| spools.iter().find(|s| !s.archived))
        {
            let actual_rounded = round2(fallback_telemetry_grams);
            let user_deductions =
                split_user_deductions(actual_rounded, assignment, my_user_id, partner_user_id);
            plans.push(SpoolDeductionPlan {
                spool_id: spool.id,
                spool_name: spool.name.clone(),
                ace_slot: spool.ace_slot,
                expected_grams: actual_rounded,
                actual_grams: actual_rounded,
                saved_grams: 0.0,
                user_deductions,
            });
        }
    }

    plans
}

pub fn split_user_deductions(
    grams: f64,
    assignment: PrintAssignment,
    my_user_id: Uuid,
    partner_user_id: Option<Uuid>,
) -> Vec<UserDeduction> {
    match assignment {
        PrintAssignment::SelfUser => vec![UserDeduction {
            user_id: my_user_id,
            grams: round2(grams),
        }],
        PrintAssignment::PartnerUser => match partner_user_id {
            Some(pid) => vec![UserDeduction {
                user_id: pid,
                grams: round2(grams),
            }],
            None => vec![UserDeduction {
                user_id: my_user_id,
                grams: round2(grams),
            }],
        },
        PrintAssignment::Split5050 => match partner_user_id {
            Some(pid) => {
                let half = round2(grams / 2.0);
                let rest = round2(grams - half);
                vec![
                    UserDeduction {
                        user_id: my_user_id,
                        grams: half,
                    },
                    UserDeduction {
                        user_id: pid,
                        grams: rest,
                    },
                ]
            }
            None => vec![UserDeduction {
                user_id: my_user_id,
                grams: round2(grams),
            }],
        },
    }
}

/// Checks if the current user's remaining quota on any active spool dropped at or below threshold.
pub fn check_low_quota_alerts(spools: &[Spool], my_user_id: Uuid) -> Vec<LowQuotaAlert> {
    spools
        .iter()
        .filter(|s| !s.archived)
        .filter_map(|s| {
            let q = s.quota_for_user(my_user_id)?;
            if q.remaining_grams <= s.low_threshold_grams {
                Some(LowQuotaAlert {
                    spool_id: s.id,
                    spool_name: s.name.clone(),
                    remaining_grams: round2(q.remaining_grams),
                    threshold_grams: round2(s.low_threshold_grams),
                    message: format!(
                        "Soglia residua raggiunta su {}: restano {:.1}g della tua quota (soglia {:.0}g).",
                        s.name, q.remaining_grams, s.low_threshold_grams
                    ),
                })
            } else {
                None
            }
        })
        .collect()
}

pub fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Reconciles live ACE Pro slot readings against existing spools without ever resetting quotas.
/// - Spools removed from an ACE slot that still have remaining filament (> 0.05g) are moved to Shelf (`ace_slot = None`).
/// - Filaments re-inserted into an ACE slot automatically remount matching non-empty Shelf spools.
/// - Brand-new filaments create a 1000g (500/500) spool on that ACE slot.
pub fn reconcile_ace_slots(
    readings: &[AceSlotReading],
    existing_spools: &[Spool],
) -> Vec<AceSyncAction> {
    let mut actions = Vec::new();
    let mut claimed_shelf_ids: HashSet<Uuid> = HashSet::new();
    let mut vacated_ids: HashSet<Uuid> = HashSet::new();

    // Pass 1: Detach spools from slots that are now empty or loaded with a different filament
    for reading in readings {
        if !(1..=4).contains(&reading.slot_index) {
            continue;
        }
        let current = existing_spools
            .iter()
            .find(|s| !s.archived && s.ace_slot == Some(reading.slot_index));

        if let Some(spool) = current {
            let still_matches = reading.loaded && spool_matches_reading(spool, reading);
            if !still_matches && spool.total_remaining_grams() > 0.05 {
                vacated_ids.insert(spool.id);
                actions.push(AceSyncAction::MoveToShelf { spool_id: spool.id });
            }
        }
    }

    // Pass 2: For loaded slots not already occupied by a matching spool, remount from Shelf or create new
    for reading in readings {
        if !reading.loaded || !(1..=4).contains(&reading.slot_index) {
            continue;
        }
        let current_matches = existing_spools.iter().any(|s| {
            !s.archived
                && !vacated_ids.contains(&s.id)
                && s.ace_slot == Some(reading.slot_index)
                && spool_matches_reading(s, reading)
        });
        if current_matches {
            continue;
        }

        // Look in Shelf (unmounted spools OR spools just moved to Shelf in Pass 1) with remaining filament > 0
        let mut shelf_candidates: Vec<&Spool> = existing_spools
            .iter()
            .filter(|s| {
                !s.archived
                    && !claimed_shelf_ids.contains(&s.id)
                    && (s.ace_slot.is_none() || vacated_ids.contains(&s.id))
                    && s.total_remaining_grams() > 0.05
                    && spool_matches_reading(s, reading)
            })
            .collect();

        // Prefer exact SKU match first, then same last_ace_slot, then newest updated_at
        shelf_candidates.sort_by_key(|s| {
            let sku_score = match (&s.ace_sku, &reading.sku) {
                (Some(a), Some(b)) if !a.is_empty() && a.eq_ignore_ascii_case(b) => 0u8,
                _ => 1u8,
            };
            let slot_score = if s.last_ace_slot == Some(reading.slot_index) {
                0u8
            } else {
                1u8
            };
            (sku_score, slot_score, std::cmp::Reverse(s.updated_at))
        });

        if let Some(best) = shelf_candidates.first() {
            claimed_shelf_ids.insert(best.id);
            actions.push(AceSyncAction::MountFromShelf {
                spool_id: best.id,
                slot_index: reading.slot_index,
            });
        } else {
            let mat = if reading.material.trim().is_empty() {
                "PLA".to_string()
            } else {
                reading.material.trim().to_string()
            };
            actions.push(AceSyncAction::CreateNewOnSlot {
                slot_index: reading.slot_index,
                name: format!("ACE #{} · {}", reading.slot_index, mat),
                material: mat,
                color_hex: reading.color_hex.clone(),
                sku: reading.sku.clone(),
            });
        }
    }

    actions
}

fn spool_matches_reading(spool: &Spool, reading: &AceSlotReading) -> bool {
    if let (Some(a), Some(b)) = (&spool.ace_sku, &reading.sku) {
        if !a.trim().is_empty() && !b.trim().is_empty() {
            return a.trim().eq_ignore_ascii_case(b.trim());
        }
    }
    let mat_eq = spool
        .material
        .trim()
        .eq_ignore_ascii_case(reading.material.trim());
    if !mat_eq {
        return false;
    }
    color_distance(&spool.color_hex, &reading.color_hex) <= 42.0
}

fn color_distance(hex_a: &str, hex_b: &str) -> f64 {
    let Some((r1, g1, b1)) = parse_hex_rgb(hex_a) else {
        return 999.0;
    };
    let Some((r2, g2, b2)) = parse_hex_rgb(hex_b) else {
        return 999.0;
    };
    let dr = (r1 as f64) - (r2 as f64);
    let dg = (g1 as f64) - (g2 as f64);
    let db = (b1 as f64) - (b2 as f64);
    (dr * dr + dg * dg + db * db).sqrt()
}

fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let clean = hex.trim().strip_prefix('#')?;
    if clean.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some((r, g, b))
}

fn rank_color_candidates<'a>(
    pool: &[&'a Spool],
    slot: u8,
    mat_norm: &str,
    has_mat: bool,
    color_hex: &str,
    max_dist: f64,
) -> Vec<(&'a Spool, f64)> {
    let mut candidates: Vec<(&'a Spool, f64)> = pool
        .iter()
        .copied()
        .filter(|s| !has_mat || s.material.trim().eq_ignore_ascii_case(mat_norm))
        .filter_map(|s| {
            let d = color_distance(&s.color_hex, color_hex);
            (d <= max_dist).then_some((s, d))
        })
        .collect();

    candidates.sort_by_key(|(s, d)| {
        let loc_rank = if s.ace_slot == Some(slot) {
            0u8
        } else if s.ace_slot.is_some() {
            1u8
        } else if s.last_ace_slot == Some(slot) {
            2u8
        } else {
            3u8
        };
        (loc_rank, (*d * 100.0).round() as i64, std::cmp::Reverse(s.updated_at))
    });
    candidates
}

/// Resolves a Cloud print material/slot reading against active spools (ACE + Shelf) and
/// slot mounting intervals (`spool_slot_history`), preferring historical exact mounts, then
/// material + color match across moved/shelf spools, and flagging ambiguous duplicates.
pub fn match_cloud_material_to_spool(
    slot: u8,
    material_type: &str,
    color_hex: &str,
    print_ts: i64,
    active_spools: &[Spool],
    slot_history: &[SpoolSlotHistoryEntry],
) -> Option<SpoolMatchResult> {
    let pool: Vec<&Spool> = active_spools.iter().filter(|s| !s.archived).collect();
    if pool.is_empty() {
        return None;
    }

    let mat_norm = material_type.trim();
    let has_mat = !mat_norm.is_empty();
    let has_valid_color = parse_hex_rgb(color_hex).is_some();

    // Tier 0: Exact ACE slot mount interval around print timestamp (disambiguates identical spools)
    if print_ts > 0 {
        let mut hist_matches: Vec<&SpoolSlotHistoryEntry> = slot_history
            .iter()
            .filter(|h| {
                h.ace_slot == slot
                    && h.mounted_at.timestamp() <= print_ts + 300
                    && h.unmounted_at
                        .map(|u| print_ts <= u.timestamp() + 600)
                        .unwrap_or(true)
            })
            .collect();
        hist_matches.sort_by_key(|h| std::cmp::Reverse(h.mounted_at));

        for h in hist_matches {
            if let Some(sp) = pool.iter().copied().find(|s| s.id == h.spool_id) {
                let mat_ok = !has_mat || sp.material.trim().eq_ignore_ascii_case(mat_norm);
                let dist_opt = has_valid_color.then(|| color_distance(&sp.color_hex, color_hex));
                let color_ok = dist_opt.map(|d| d <= 95.0).unwrap_or(true);
                if mat_ok && color_ok {
                    return Some(SpoolMatchResult {
                        spool_id: sp.id,
                        confidence: SpoolMatchConfidence::ExactHistoryMatch,
                        color_distance: dist_opt.map(round2),
                        ambiguous_count: 1,
                    });
                }
            }
        }
    }

    // Tier 1 (ΔRGB <= 45) & Tier 2 (ΔRGB <= 95): Match by material + color across ACE & Shelf
    if has_valid_color {
        for (tier_idx, max_dist) in [45.0_f64, 95.0_f64].into_iter().enumerate() {
            let candidates =
                rank_color_candidates(&pool, slot, mat_norm, has_mat, color_hex, max_dist);
            if let Some(&(best, dist)) = candidates.first() {
                let confidence = if candidates.len() > 1 {
                    SpoolMatchConfidence::AmbiguousDuplicate
                } else if tier_idx == 0 {
                    if best.ace_slot == Some(slot) {
                        SpoolMatchConfidence::ExactSlotAndColor
                    } else if best.ace_slot.is_some() {
                        SpoolMatchConfidence::MovedSlot
                    } else {
                        SpoolMatchConfidence::ShelfMatch
                    }
                } else {
                    SpoolMatchConfidence::SimilarColor
                };
                return Some(SpoolMatchResult {
                    spool_id: best.id,
                    confidence,
                    color_distance: Some(round2(dist)),
                    ambiguous_count: candidates.len(),
                });
            }
        }
    }

    // Tier 3: Safe fallback when Cloud color is missing or doesn't match any spool
    let fallback = pool
        .iter()
        .copied()
        .find(|s| {
            s.ace_slot == Some(slot) && (!has_mat || s.material.trim().eq_ignore_ascii_case(mat_norm))
        })
        .or_else(|| pool.iter().copied().find(|s| s.ace_slot == Some(slot)))
        .or_else(|| {
            pool.iter().copied().find(|s| {
                s.last_ace_slot == Some(slot)
                    && (!has_mat || s.material.trim().eq_ignore_ascii_case(mat_norm))
            })
        })
        .or_else(|| {
            has_mat
                .then(|| {
                    pool.iter()
                        .copied()
                        .find(|s| s.material.trim().eq_ignore_ascii_case(mat_norm))
                })
                .flatten()
        })
        .unwrap_or(pool[0]);

    Some(SpoolMatchResult {
        spool_id: fallback.id,
        confidence: SpoolMatchConfidence::SlotFallback,
        color_distance: None,
        ambiguous_count: 1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_spool(user_a: Uuid, user_b: Uuid, rem_a: f64, rem_b: f64, ace_slot: u8) -> Spool {
        let spool_id = Uuid::new_v4();
        Spool {
            id: spool_id,
            group_id: Uuid::new_v4(),
            name: "PLA+ Nero".to_string(),
            material: "PLA+".to_string(),
            color_hex: "#111827".to_string(),
            initial_total_grams: 1000.0,
            ace_slot: Some(ace_slot),
            last_ace_slot: Some(ace_slot),
            ace_sku: None,
            source: "manual".to_string(),
            low_threshold_grams: 50.0,
            archived: false,
            needs_setup: false,
            partner_reserved_remaining: Some(0.0),
            cost_eur: None,
            updated_at: Utc::now(),
            quotas: vec![
                SpoolQuota {
                    id: Uuid::new_v4(),
                    spool_id,
                    user_id: user_a,
                    display_name: "Marco".to_string(),
                    initial_grams: 500.0,
                    remaining_grams: rem_a,
                    updated_at: Utc::now(),
                },
                SpoolQuota {
                    id: Uuid::new_v4(),
                    spool_id,
                    user_id: user_b,
                    display_name: "Luca".to_string(),
                    initial_grams: 500.0,
                    remaining_grams: rem_b,
                    updated_at: Utc::now(),
                },
            ],
        }
    }

    #[test]
    fn default_split_is_500_500() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let q = default_split_quotas(1000.0, a, Some(b));
        assert_eq!(q, vec![(a, 500.0), (b, 500.0)]);
    }

    #[test]
    fn pre_print_warns_when_print_exceeds_half_kilo_quota() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let spool = sample_spool(a, b, 45.0, 500.0, 1);

        let mut slot_totals = BTreeMap::new();
        slot_totals.insert(0u8, 65.0);
        let mut layers = BTreeMap::new();
        layers.insert(1, slot_totals.clone());

        let map = GcodeFilamentMap {
            filename: "supporto.gcode".to_string(),
            total_layers: 1,
            slot_totals,
            layers,
            slot_diameters: BTreeMap::new(),
            slot_densities: BTreeMap::new(),
            thumbnail_data_url: None,
            created_at: Utc::now(),
        };

        let warnings = evaluate_pre_print(&map, &[spool], PrintAssignment::SelfUser, a, Some(b));
        assert_eq!(warnings.len(), 1);
        assert!((warnings[0].shortfall_grams - 20.0).abs() < 1e-4);
        assert!(warnings[0].message.contains("20.0g"));
    }

    #[test]
    fn cancelled_print_uses_layer_map_and_split_5050() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let spool = sample_spool(a, b, 500.0, 500.0, 1);

        let mut slot_totals = BTreeMap::new();
        slot_totals.insert(0u8, 100.0);

        let mut l1 = BTreeMap::new();
        l1.insert(0u8, 25.0);
        let mut l2 = BTreeMap::new();
        l2.insert(0u8, 100.0);
        let mut layers = BTreeMap::new();
        layers.insert(1, l1);
        layers.insert(2, l2);

        let map = GcodeFilamentMap {
            filename: "staffa.gcode".to_string(),
            total_layers: 2,
            slot_totals,
            layers,
            slot_diameters: BTreeMap::new(),
            slot_densities: BTreeMap::new(),
            thumbnail_data_url: None,
            created_at: Utc::now(),
        };

        let plans = compute_usage_deductions(
            Some(&map),
            &[spool],
            PrintLogStatus::Cancelled,
            Some(1),
            999.0,
            0,
            PrintAssignment::Split5050,
            a,
            Some(b),
        );

        assert_eq!(plans.len(), 1);
        assert_eq!(plans[0].actual_grams, 25.0);
        assert_eq!(plans[0].saved_grams, 75.0);
        assert_eq!(
            plans[0].user_deductions,
            vec![
                UserDeduction {
                    user_id: a,
                    grams: 12.5
                },
                UserDeduction {
                    user_id: b,
                    grams: 12.5
                }
            ]
        );
    }

    #[test]
    fn low_quota_alert_triggers_below_50g() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let low = sample_spool(a, b, 42.5, 400.0, 1);
        let ok = sample_spool(a, b, 120.0, 400.0, 2);

        let alerts = check_low_quota_alerts(&[low.clone(), ok], a);
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].spool_id, low.id);
        assert_eq!(alerts[0].remaining_grams, 42.5);
    }

    #[test]
    fn ace_reconciliation_auto_creates_moves_to_shelf_and_remounts_without_losing_grams() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();

        // 1. Fresh ACE Pro with 2 loaded slots -> auto-creates 2 spools
        let initial_readings = vec![
            AceSlotReading {
                slot_index: 1,
                loaded: true,
                material: "PLA+".to_string(),
                color_hex: "#111827".to_string(),
                sku: Some("SKU-BLK".to_string()),
            },
            AceSlotReading {
                slot_index: 2,
                loaded: true,
                material: "PETG".to_string(),
                color_hex: "#F97316".to_string(),
                sku: None,
            },
        ];
        let actions = reconcile_ace_slots(&initial_readings, &[]);
        assert_eq!(actions.len(), 2);
        assert!(matches!(actions[0], AceSyncAction::CreateNewOnSlot { slot_index: 1, .. }));
        assert!(matches!(actions[1], AceSyncAction::CreateNewOnSlot { slot_index: 2, .. }));

        // 2. Spool 1 has 320g + 500g remaining; user removes it from Slot 1 -> moves to Shelf (never deleted!)
        let spool1 = sample_spool(a, b, 320.0, 500.0, 1);
        let removed_readings = vec![AceSlotReading {
            slot_index: 1,
            loaded: false,
            material: "PLA".to_string(),
            color_hex: "#000000".to_string(),
            sku: None,
        }];
        let remove_actions = reconcile_ace_slots(&removed_readings, std::slice::from_ref(&spool1));
        assert_eq!(
            remove_actions,
            vec![AceSyncAction::MoveToShelf { spool_id: spool1.id }]
        );

        // 3. Spool is now on Shelf (ace_slot = None, 320g + 500g intact); user puts it back into Slot 3 -> remounts!
        let mut shelf_spool = spool1.clone();
        shelf_spool.ace_slot = None;
        shelf_spool.last_ace_slot = Some(1);
        let remount_readings = vec![AceSlotReading {
            slot_index: 3,
            loaded: true,
            material: "PLA+".to_string(),
            color_hex: "#121928".to_string(),
            sku: None,
        }];
        let remount_actions = reconcile_ace_slots(&remount_readings, &[shelf_spool.clone()]);
        assert_eq!(
            remount_actions,
            vec![AceSyncAction::MountFromShelf {
                spool_id: shelf_spool.id,
                slot_index: 3
            }]
        );
    }

    #[test]
    fn partial_split_handles_zero_grams_and_late_joiner_reservation() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();

        // 0g for me (100% Partner) on 620g remaining of 1000g nominal, with partner already present
        let (q_all_partner, reserved_present) = build_partial_split_quotas(
            1000.0,
            620.0,
            SplitAllocationMode::AllPartner,
            None,
            me,
            Some(partner),
        );
        assert_eq!(reserved_present, 0.0);
        assert_eq!(q_all_partner[0].remaining_grams, 0.0);
        assert_eq!(q_all_partner[1].remaining_grams, 620.0);

        // Partial 50/50 before partner joins -> reserves 310g for late joiner
        let (q_solo_5050, reserved_solo) = build_partial_split_quotas(
            1000.0,
            620.0,
            SplitAllocationMode::Split5050,
            None,
            me,
            None,
        );
        assert_eq!(q_solo_5050.len(), 1);
        assert_eq!(q_solo_5050[0].initial_grams, 500.0);
        assert_eq!(q_solo_5050[0].remaining_grams, 310.0);
        assert_eq!(reserved_solo, 310.0);

        // 100% Mine before partner joins -> reserves 0g and allocates full 1000g nominal to me so late joiner gets 0g
        let (q_solo_mine, reserved_mine) = build_partial_split_quotas(
            1000.0,
            620.0,
            SplitAllocationMode::AllMine,
            None,
            me,
            None,
        );
        assert_eq!(q_solo_mine[0].initial_grams, 1000.0);
        assert_eq!(q_solo_mine[0].remaining_grams, 620.0);
        assert_eq!(reserved_mine, 0.0);
    }

    #[test]
    fn compute_friend_balance_tracks_negative_overage_debts() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();
        let s1 = sample_spool(me, partner, -24.5, 480.0, 1);
        let s2 = sample_spool(me, partner, 300.0, -10.0, 2);
        let mut archived = sample_spool(me, partner, -99.0, 500.0, 3);
        archived.archived = true;

        let balance = compute_friend_balance(&[s1.clone(), s2.clone(), archived], me, Some(partner));
        assert_eq!(balance.net_grams_owed_to_me, -14.5);
        assert_eq!(balance.per_spool_debts.len(), 2);
        assert_eq!(balance.per_spool_debts[0].debtor_user_id, me);
        assert_eq!(balance.per_spool_debts[0].amount_grams, 24.5);
        assert_eq!(balance.per_spool_debts[1].debtor_user_id, partner);
        assert_eq!(balance.per_spool_debts[1].amount_grams, 10.0);
    }

    #[test]
    fn reconcile_ace_slots_is_idempotent_when_mounted_spools_match() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();
        let slots = [
            (1u8, "PETG", "#212721"),
            (2u8, "PETG", "#FFEC3D"),
            (3u8, "PETG", "#EE00EE"),
            (4u8, "PETG", "#FFFFFF"),
        ];
        let mut spools = Vec::new();
        let mut readings = Vec::new();
        for (idx, mat, hex) in slots {
            let mut sp = sample_spool(me, partner, 500.0, 500.0, idx);
            sp.name = format!("ACE #{idx} · {mat}");
            sp.material = mat.to_string();
            sp.color_hex = hex.to_string();
            spools.push(sp);
            readings.push(AceSlotReading {
                slot_index: idx,
                loaded: true,
                material: mat.to_string(),
                color_hex: hex.to_string(),
                sku: None,
            });
        }

        let actions = reconcile_ace_slots(&readings, &spools);
        assert!(actions.is_empty());
    }

    #[test]
    fn compute_friend_balance_calculates_eur_when_cost_present() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();
        let mut s1 = sample_spool(me, partner, -100.0, 400.0, 1);
        s1.cost_eur = Some(20.0); // 20 EUR / 1000g -> 0.02 EUR/g -> -2.00 EUR

        let balance = compute_friend_balance(&[s1], me, Some(partner));
        assert_eq!(balance.net_grams_owed_to_me, -100.0);
        assert_eq!(balance.net_eur_owed_to_me, -2.0);
        assert_eq!(balance.per_spool_debts[0].amount_eur, Some(2.0));
    }

    #[test]
    fn cloud_material_matches_moved_yellow_spool_from_slot_1_to_slot_2() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();

        let mut black_slot1 = sample_spool(me, partner, 500.0, 500.0, 1);
        black_slot1.name = "ACE #1 · PETG Nero".to_string();
        black_slot1.material = "PETG".to_string();
        black_slot1.color_hex = "#212721".to_string();

        let mut yellow_slot2 = sample_spool(me, partner, 500.0, 500.0, 2);
        yellow_slot2.name = "ACE #2 · PETG Giallo".to_string();
        yellow_slot2.material = "PETG".to_string();
        yellow_slot2.color_hex = "#FFEC3D".to_string();
        yellow_slot2.last_ace_slot = Some(1);

        let res = match_cloud_material_to_spool(
            1,
            "PETG",
            "#FFEC3D",
            1_798_900_000,
            &[black_slot1, yellow_slot2.clone()],
            &[],
        )
        .unwrap();

        assert_eq!(res.spool_id, yellow_slot2.id);
        assert_eq!(res.confidence, SpoolMatchConfidence::MovedSlot);
        assert_eq!(res.color_distance, Some(0.0));
    }

    #[test]
    fn cloud_material_matches_shelf_spool_by_color_and_material() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();

        let mut black_slot1 = sample_spool(me, partner, 500.0, 500.0, 1);
        black_slot1.material = "PETG".to_string();
        black_slot1.color_hex = "#212721".to_string();

        let mut shelf_yellow = sample_spool(me, partner, 300.0, 300.0, 1);
        shelf_yellow.ace_slot = None;
        shelf_yellow.last_ace_slot = Some(1);
        shelf_yellow.material = "PETG".to_string();
        shelf_yellow.color_hex = "#FFEC3D".to_string();

        let res = match_cloud_material_to_spool(
            1,
            "PETG",
            "#FFEC3D",
            1_798_900_000,
            &[black_slot1, shelf_yellow.clone()],
            &[],
        )
        .unwrap();

        assert_eq!(res.spool_id, shelf_yellow.id);
        assert_eq!(res.confidence, SpoolMatchConfidence::ShelfMatch);
    }

    #[test]
    fn cloud_material_disambiguates_two_same_color_spools_using_slot_history() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();

        // Older black spool was in Slot 1 from T-7200s to T-1800s, now on Shelf
        let mut old_shelf_black = sample_spool(me, partner, 200.0, 200.0, 1);
        old_shelf_black.ace_slot = None;
        old_shelf_black.last_ace_slot = Some(1);
        old_shelf_black.material = "PETG".to_string();
        old_shelf_black.color_hex = "#212721".to_string();

        // Newer black spool mounted in Slot 1 at T-1800s
        let mut current_slot1_black = sample_spool(me, partner, 500.0, 500.0, 1);
        current_slot1_black.material = "PETG".to_string();
        current_slot1_black.color_hex = "#212721".to_string();

        let now = Utc::now();
        let history = vec![
            SpoolSlotHistoryEntry {
                id: Uuid::new_v4(),
                group_id: current_slot1_black.group_id,
                spool_id: current_slot1_black.id,
                ace_slot: 1,
                mounted_at: now - chrono::Duration::seconds(1800),
                unmounted_at: None,
            },
            SpoolSlotHistoryEntry {
                id: Uuid::new_v4(),
                group_id: old_shelf_black.group_id,
                spool_id: old_shelf_black.id,
                ace_slot: 1,
                mounted_at: now - chrono::Duration::seconds(7200),
                unmounted_at: Some(now - chrono::Duration::seconds(1800)),
            },
        ];

        // Print happened at T-3600s -> must resolve to the old shelf black spool!
        let print_ts = (now - chrono::Duration::seconds(3600)).timestamp();
        let res = match_cloud_material_to_spool(
            1,
            "PETG",
            "#212721",
            print_ts,
            &[current_slot1_black, old_shelf_black.clone()],
            &history,
        )
        .unwrap();

        assert_eq!(res.spool_id, old_shelf_black.id);
        assert_eq!(res.confidence, SpoolMatchConfidence::ExactHistoryMatch);
    }

    #[test]
    fn cloud_material_flags_ambiguous_duplicate_when_no_slot_history_exists() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();

        let mut sp1 = sample_spool(me, partner, 500.0, 500.0, 1);
        sp1.material = "PETG".to_string();
        sp1.color_hex = "#212721".to_string();

        let mut sp2 = sample_spool(me, partner, 300.0, 300.0, 1);
        sp2.ace_slot = None;
        sp2.material = "PETG".to_string();
        sp2.color_hex = "#212721".to_string();

        let res = match_cloud_material_to_spool(
            1,
            "PETG",
            "#212721",
            1_798_900_000,
            &[sp1.clone(), sp2],
            &[],
        )
        .unwrap();

        assert_eq!(res.spool_id, sp1.id);
        assert_eq!(res.confidence, SpoolMatchConfidence::AmbiguousDuplicate);
        assert_eq!(res.ambiguous_count, 2);
    }

    #[test]
    fn calibration_replay_preserves_logged_prints_and_ignores_reverted_logs() {
        let me = Uuid::new_v4();
        let partner = Uuid::new_v4();
        let spool_id = Uuid::new_v4();
        let other_spool_id = Uuid::new_v4();

        let mk_payload = |filename: &str, assignment: PrintAssignment, deds: Option<Vec<UserDeduction>>| PrintLogPayload {
            filename: filename.to_string(),
            total_layers: 10,
            stopped_at_layer: None,
            slot_breakdown_grams: BTreeMap::new(),
            expected_grams: 10.0,
            actual_grams: 10.0,
            saved_grams: 0.0,
            assignment,
            stop_reason: "Completata".to_string(),
            notes: String::new(),
            undo_deductions: deds,
            thumbnail_data_url: None,
        };

        let reverted_log_id = Uuid::new_v4();
        let logs = vec![
            // Active print by me: -12.5g
            LoggedPrintDeductionInput {
                id: Uuid::new_v4(),
                spool_id,
                user_id: me,
                status: "completed".to_string(),
                grams_deducted: 12.5,
                reverted_log_id: None,
                payload: Some(mk_payload(
                    "mine.gcode",
                    PrintAssignment::SelfUser,
                    Some(vec![UserDeduction { user_id: me, grams: 12.5 }]),
                )),
            },
            // Print imported by me, charged to partner: -30.0g to partner
            LoggedPrintDeductionInput {
                id: Uuid::new_v4(),
                spool_id,
                user_id: me,
                status: "cancelled".to_string(),
                grams_deducted: 30.0,
                reverted_log_id: None,
                payload: Some(mk_payload(
                    "partner.gcode",
                    PrintAssignment::PartnerUser,
                    Some(vec![UserDeduction { user_id: partner, grams: 30.0 }]),
                )),
            },
            // Reverted print (must be ignored!)
            LoggedPrintDeductionInput {
                id: reverted_log_id,
                spool_id,
                user_id: me,
                status: "completed".to_string(),
                grams_deducted: 99.0,
                reverted_log_id: None,
                payload: Some(mk_payload(
                    "undone.gcode",
                    PrintAssignment::SelfUser,
                    Some(vec![UserDeduction { user_id: me, grams: 99.0 }]),
                )),
            },
            LoggedPrintDeductionInput {
                id: Uuid::new_v4(),
                spool_id,
                user_id: me,
                status: "manual_adjustment".to_string(),
                grams_deducted: -99.0,
                reverted_log_id: Some(reverted_log_id),
                payload: Some(mk_payload("undo", PrintAssignment::SelfUser, None)),
            },
            // Different spool (must be ignored!)
            LoggedPrintDeductionInput {
                id: Uuid::new_v4(),
                spool_id: other_spool_id,
                user_id: me,
                status: "completed".to_string(),
                grams_deducted: 50.0,
                reverted_log_id: None,
                payload: Some(mk_payload("other.gcode", PrintAssignment::SelfUser, None)),
            },
        ];

        let summed = compute_logged_print_deductions_for_spool(spool_id, &logs, &[me, partner]);
        assert_eq!(summed.get(&me).copied(), Some(12.5));
        assert_eq!(summed.get(&partner).copied(), Some(30.0));
    }
}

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
    pub updated_at: DateTime<Utc>,
    pub quotas: Vec<SpoolQuota>,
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
}

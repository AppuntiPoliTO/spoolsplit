use super::gcode_parser::GcodeFilamentMap;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

pub const DEFAULT_LOW_THRESHOLD_GRAMS: f64 = 50.0;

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
    pub low_threshold_grams: f64,
    pub archived: bool,
    pub updated_at: DateTime<Utc>,
    pub quotas: Vec<SpoolQuota>,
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
}

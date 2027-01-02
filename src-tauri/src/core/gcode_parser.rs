use anyhow::{Context, Result};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chrono::{DateTime, Utc};
use image::codecs::jpeg::JpegEncoder;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

const DEFAULT_DIAMETER_MM: f64 = 1.75;
const DEFAULT_DENSITY_G_CM3: f64 = 1.24;
const MAX_THUMBNAIL_BYTES: usize = 32 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GcodeFilamentMap {
    pub filename: String,
    pub total_layers: u32,
    /// Slot index (0..=3 for ACE Pro T0..T3) -> total expected grams.
    pub slot_totals: BTreeMap<u8, f64>,
    /// Layer number (1-based) -> (slot index -> cumulative grams up to that layer).
    pub layers: BTreeMap<u32, BTreeMap<u8, f64>>,
    pub slot_diameters: BTreeMap<u8, f64>,
    pub slot_densities: BTreeMap<u8, f64>,
    #[serde(default)]
    pub thumbnail_data_url: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// Decodes raw PNG/JPEG/WebP image bytes, shrinks to fit within 128x128, and encodes as
/// a compact `data:image/jpeg;base64,...` data URL safe for E2EE log payloads.
pub fn encode_thumbnail_bytes(raw: &[u8]) -> Option<String> {
    if raw.is_empty() || raw.len() > 8 * 1024 * 1024 {
        return None;
    }
    let img = image::load_from_memory(raw).ok()?;
    let thumb = img.thumbnail(128, 128).to_rgb8();
    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, 78);
    encoder.encode_image(&thumb).ok()?;
    if out.len() > MAX_THUMBNAIL_BYTES {
        return None;
    }
    Some(format!("data:image/jpeg;base64,{}", BASE64.encode(out)))
}

impl GcodeFilamentMap {
    /// Returns cumulative grams per slot up to the specified layer.
    /// If `layer == 0`, returns empty/zero map; if `layer >= total_layers`, returns `slot_totals`.
    pub fn grams_at_layer(&self, layer: u32) -> BTreeMap<u8, f64> {
        if layer == 0 {
            return self.slot_totals.keys().map(|&k| (k, 0.0)).collect();
        }
        if self.layers.is_empty() {
            return self.slot_totals.clone();
        }
        if let Some(exact) = self.layers.get(&layer) {
            return exact.clone();
        }
        if let Some((_, latest_before)) = self.layers.range(..=layer).next_back() {
            return latest_before.clone();
        }
        self.slot_totals.keys().map(|&k| (k, 0.0)).collect()
    }

    pub fn total_grams(&self) -> f64 {
        self.slot_totals.values().sum()
    }

    pub fn saved_grams_if_cancelled_at(&self, layer: u32) -> f64 {
        let used: f64 = self.grams_at_layer(layer).values().sum();
        (self.total_grams() - used).max(0.0)
    }
}

pub fn parse_gcode_file(path: &Path) -> Result<GcodeFilamentMap> {
    let mut file = File::open(path)
        .with_context(|| format!("Impossibile aprire il file G-code: {}", path.display()))?;
    let filename = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown.gcode".to_string());

    let mut magic = [0u8; 4];
    let n = file.read(&mut magic).unwrap_or(0);
    drop(file);

    let is_3mf = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("3mf"))
        .unwrap_or(false)
        || (n == 4 && magic == [b'P', b'K', 0x03, 0x04]);

    if is_3mf {
        let zip_file = File::open(path)?;
        let mut archive = zip::ZipArchive::new(zip_file)
            .with_context(|| format!("Archivio .gcode.3mf non valido: {}", path.display()))?;
        let mut target_idx: Option<usize> = None;
        let mut thumb_idx: Option<usize> = None;
        let mut thumb_priority: u8 = 99;
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                let name = entry.name().to_ascii_lowercase();
                if name.starts_with("metadata/plate_") && name.ends_with(".gcode") {
                    target_idx = Some(i);
                } else if target_idx.is_none() && name.ends_with(".gcode") {
                    target_idx = Some(i);
                }
                let prio = if name == "metadata/plate_1.png" {
                    0
                } else if name.starts_with("metadata/plate_") && name.ends_with(".png") && !name.contains("no_light") {
                    1
                } else if name.ends_with(".png") && (name.contains("thumbnail") || name.contains("plate_")) {
                    2
                } else {
                    99
                };
                if prio < thumb_priority {
                    thumb_priority = prio;
                    thumb_idx = Some(i);
                }
            }
        }
        let thumb_data_url = if let Some(tidx) = thumb_idx {
            archive.by_index(tidx).ok().and_then(|mut entry| {
                let mut buf = Vec::new();
                entry.read_to_end(&mut buf).ok()?;
                encode_thumbnail_bytes(&buf)
            })
        } else {
            None
        };
        let idx = target_idx.ok_or_else(|| {
            anyhow::anyhow!("Nessun file .gcode trovato dentro {}", path.display())
        })?;
        let entry = archive.by_index(idx)?;
        let reader = BufReader::with_capacity(64 * 1024, entry);
        let mut map = parse_gcode_reader(reader, filename)?;
        if map.thumbnail_data_url.is_none() {
            map.thumbnail_data_url = thumb_data_url;
        }
        return Ok(map);
    }

    let file = File::open(path)
        .with_context(|| format!("Impossibile aprire il file G-code: {}", path.display()))?;
    let reader = BufReader::with_capacity(64 * 1024, file);
    parse_gcode_reader(reader, filename)
}

pub fn parse_gcode_reader<R: BufRead>(mut reader: R, filename: String) -> Result<GcodeFilamentMap> {
    let mut header_totals_g: BTreeMap<u8, f64> = BTreeMap::new();
    let mut slot_diameters: BTreeMap<u8, f64> = BTreeMap::new();
    let mut slot_densities: BTreeMap<u8, f64> = BTreeMap::new();
    let mut declared_total_layers: u32 = 0;

    let mut is_relative = false; // G-code defaults to M82 unless M83 is specified
    let mut active_slot: u8 = 0;
    let mut current_e: f64 = 0.0;

    // Net extruded filament length (mm) per slot across the whole print
    let mut net_mm_by_slot: BTreeMap<u8, f64> = BTreeMap::new();
    // Layer snapshots: 1-based layer -> (slot -> net_mm)
    let mut raw_layers_mm: BTreeMap<u32, BTreeMap<u8, f64>> = BTreeMap::new();

    let mut current_layer: u32 = 0;
    let mut zero_based_layer_offset: Option<u32> = None;
    let mut pending_layer_change_increment = false;
    let mut in_thumb = false;
    let mut current_thumb_b64 = String::new();
    let mut best_thumb_b64 = String::new();

    let mut line = String::with_capacity(256);
    while reader.read_line(&mut line)? > 0 {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            if trimmed.starts_with(';') {
                let lower_thumb = trimmed.to_ascii_lowercase();
                if lower_thumb.starts_with("; thumbnail begin") {
                    in_thumb = true;
                    current_thumb_b64.clear();
                    line.clear();
                    continue;
                } else if lower_thumb.starts_with("; thumbnail end") {
                    in_thumb = false;
                    if current_thumb_b64.len() > best_thumb_b64.len() {
                        best_thumb_b64 = current_thumb_b64.clone();
                    }
                    current_thumb_b64.clear();
                    line.clear();
                    continue;
                } else if in_thumb {
                    if let Some(chunk) = trimmed.strip_prefix(';') {
                        current_thumb_b64.push_str(chunk.trim());
                    }
                    line.clear();
                    continue;
                }
                parse_comment_line(
                    trimmed,
                    &mut header_totals_g,
                    &mut slot_diameters,
                    &mut slot_densities,
                    &mut declared_total_layers,
                    &mut current_layer,
                    &mut zero_based_layer_offset,
                    &mut pending_layer_change_increment,
                    &net_mm_by_slot,
                    &mut raw_layers_mm,
                );
            } else {
                // Strip inline comment
                let code = match trimmed.split_once(';') {
                    Some((left, _)) => left.trim(),
                    None => trimmed,
                };
                if !code.is_empty() {
                    if pending_layer_change_increment {
                        pending_layer_change_increment = false;
                    }
                    parse_command_line(
                        code,
                        &mut is_relative,
                        &mut active_slot,
                        &mut current_e,
                        &mut net_mm_by_slot,
                    );
                }
            }
        }
        line.clear();
    }

    // Ensure final layer snapshot is captured
    if current_layer > 0 {
        raw_layers_mm.insert(current_layer, snapshot_positive(&net_mm_by_slot));
    }

    // Convert mm per slot -> raw grams using diameter & density
    let mut raw_totals_g: BTreeMap<u8, f64> = BTreeMap::new();
    for (&slot, &mm) in &net_mm_by_slot {
        let d = *slot_diameters.get(&slot).unwrap_or(&DEFAULT_DIAMETER_MM);
        let rho = *slot_densities.get(&slot).unwrap_or(&DEFAULT_DENSITY_G_CM3);
        let grams = mm_to_grams(mm.max(0.0), d, rho);
        if grams > 0.0 || header_totals_g.contains_key(&slot) {
            raw_totals_g.insert(slot, grams);
        }
    }

    // Determine final slot totals and per-slot calibration scale factor
    let mut slot_totals: BTreeMap<u8, f64> = BTreeMap::new();
    let mut scale_by_slot: BTreeMap<u8, f64> = BTreeMap::new();

    for slot in 0..4u8 {
        let header_g = header_totals_g.get(&slot).copied().unwrap_or(0.0);
        let raw_g = raw_totals_g.get(&slot).copied().unwrap_or(0.0);

        if header_g > 0.0 {
            slot_totals.insert(slot, round4(header_g));
            if raw_g > 0.0001 {
                scale_by_slot.insert(slot, header_g / raw_g);
            } else {
                scale_by_slot.insert(slot, 1.0);
            }
        } else if raw_g > 0.0001 {
            slot_totals.insert(slot, round4(raw_g));
            scale_by_slot.insert(slot, 1.0);
        }
    }

    // Build calibrated cumulative grams per layer
    let mut layers: BTreeMap<u32, BTreeMap<u8, f64>> = BTreeMap::new();
    for (layer_num, slot_mm_map) in raw_layers_mm {
        let mut layer_g_map = BTreeMap::new();
        for (&slot, &total_g) in &slot_totals {
            let mm = slot_mm_map.get(&slot).copied().unwrap_or(0.0);
            let d = *slot_diameters.get(&slot).unwrap_or(&DEFAULT_DIAMETER_MM);
            let rho = *slot_densities.get(&slot).unwrap_or(&DEFAULT_DENSITY_G_CM3);
            let raw_g = mm_to_grams(mm.max(0.0), d, rho);
            let scale = scale_by_slot.get(&slot).copied().unwrap_or(1.0);
            let calibrated = (raw_g * scale).min(total_g);
            layer_g_map.insert(slot, round4(calibrated));
        }
        layers.insert(layer_num, layer_g_map);
    }

    let max_seen_layer = layers.keys().next_back().copied().unwrap_or(0);
    let total_layers = declared_total_layers.max(max_seen_layer);

    // If header reported totals but there were no layer markers at all, still expose layer 1
    if layers.is_empty() && !slot_totals.is_empty() {
        layers.insert(1, slot_totals.clone());
    }

    let thumbnail_data_url = (!best_thumb_b64.is_empty())
        .then(|| BASE64.decode(best_thumb_b64.as_bytes()).ok())
        .flatten()
        .and_then(|bytes| encode_thumbnail_bytes(&bytes));

    Ok(GcodeFilamentMap {
        filename,
        total_layers,
        slot_totals,
        layers,
        slot_diameters,
        slot_densities,
        thumbnail_data_url,
        created_at: Utc::now(),
    })
}

#[allow(clippy::too_many_arguments)]
fn parse_comment_line(
    trimmed: &str,
    header_totals_g: &mut BTreeMap<u8, f64>,
    slot_diameters: &mut BTreeMap<u8, f64>,
    slot_densities: &mut BTreeMap<u8, f64>,
    declared_total_layers: &mut u32,
    current_layer: &mut u32,
    zero_based_layer_offset: &mut Option<u32>,
    pending_layer_change_increment: &mut bool,
    net_mm_by_slot: &BTreeMap<u8, f64>,
    raw_layers_mm: &mut BTreeMap<u32, BTreeMap<u8, f64>>,
) {
    let lower = trimmed.to_ascii_lowercase();

    if let Some(rest) = strip_prefix_ci(trimmed, ";LAYER_CHANGE") {
        let _ = rest;
        if *current_layer > 0 {
            raw_layers_mm.insert(*current_layer, snapshot_positive(net_mm_by_slot));
        }
        *current_layer += 1;
        *pending_layer_change_increment = true;
        return;
    }

    if let Some(rest) = strip_prefix_ci(trimmed, ";LAYER:") {
        if let Ok(parsed) = rest.trim().parse::<u32>() {
            let offset = *zero_based_layer_offset.get_or_insert_with(|| if parsed == 0 { 1 } else { 0 });
            let normalized = parsed + offset;
            if !*pending_layer_change_increment && *current_layer > 0 {
                raw_layers_mm.insert(*current_layer, snapshot_positive(net_mm_by_slot));
            }
            *current_layer = normalized.max(1);
            *pending_layer_change_increment = false;
        }
        return;
    }

    if let Some((_, val)) = trimmed.split_once('=') {
        let val = val.trim();
        if lower.starts_with("; filament used [g]") {
            parse_slot_floats(val, header_totals_g);
            return;
        }
        if lower.starts_with("; filament_diameter") {
            parse_slot_floats(val, slot_diameters);
            return;
        }
        if lower.starts_with("; filament_density") {
            parse_slot_floats(val, slot_densities);
            return;
        }
        if lower.starts_with("; total_layer_count") || lower.starts_with("; layer_count") {
            if let Ok(n) = val.parse::<u32>() {
                *declared_total_layers = (*declared_total_layers).max(n);
            }
            return;
        }
    }

    if let Some((_, val)) = trimmed.split_once(':') {
        if lower.starts_with("; total layer number")
            || lower.starts_with(";total_layer_count")
            || lower.starts_with(";layer_count")
        {
            if let Ok(n) = val.trim().parse::<u32>() {
                *declared_total_layers = (*declared_total_layers).max(n);
            }
        }
    }
}

fn parse_command_line(
    code: &str,
    is_relative: &mut bool,
    active_slot: &mut u8,
    current_e: &mut f64,
    net_mm_by_slot: &mut BTreeMap<u8, f64>,
) {
    let mut tokens = code.split_whitespace();
    let Some(first) = tokens.next() else {
        return;
    };

    let cmd = first.to_ascii_uppercase();
    match cmd.as_str() {
        "M82" => {
            *is_relative = false;
        }
        "M83" => {
            *is_relative = true;
        }
        "T0" | "T1" | "T2" | "T3" => {
            if let Ok(slot) = cmd[1..].parse::<u8>() {
                *active_slot = slot;
            }
        }
        "G92" => {
            for tok in tokens {
                if let Some(val_str) = tok.strip_prefix('E').or_else(|| tok.strip_prefix('e')) {
                    if let Ok(v) = val_str.parse::<f64>() {
                        *current_e = v;
                    }
                }
            }
        }
        "G0" | "G1" => {
            for tok in tokens {
                if let Some(val_str) = tok.strip_prefix('E').or_else(|| tok.strip_prefix('e')) {
                    if let Ok(v) = val_str.parse::<f64>() {
                        let delta = if *is_relative {
                            v
                        } else {
                            let d = v - *current_e;
                            *current_e = v;
                            d
                        };
                        let entry = net_mm_by_slot.entry(*active_slot).or_insert(0.0);
                        *entry += delta;
                    }
                }
            }
        }
        _ => {}
    }
}

fn parse_slot_floats(val: &str, out: &mut BTreeMap<u8, f64>) {
    for (idx, part) in val.split([',', ';']).enumerate() {
        if idx >= 4 {
            break;
        }
        let cleaned = part.trim().trim_end_matches('g').trim();
        if let Ok(v) = cleaned.parse::<f64>() {
            if v.is_finite() && v >= 0.0 {
                out.insert(idx as u8, v);
            }
        }
    }
}

fn snapshot_positive(map: &BTreeMap<u8, f64>) -> BTreeMap<u8, f64> {
    map.iter().map(|(&k, &v)| (k, v.max(0.0))).collect()
}

fn mm_to_grams(mm: f64, diameter_mm: f64, density_g_cm3: f64) -> f64 {
    let radius = diameter_mm / 2.0;
    let area_mm2 = PI * radius * radius;
    let volume_cm3 = (mm * area_mm2) / 1000.0;
    volume_cm3 * density_g_cm3
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn parses_multicolor_orca_anycubic_gcode_and_exact_cancel_layer() {
        // Fixture simulating Anycubic Slicer Next / OrcaSlicer with ACE Pro T0 & T1,
        // M83 relative extrusion on layer 1, switch to M82 absolute with G92 E0 on layers 2-4,
        // plus retractions (-0.8 / +0.8) that must cancel out.
        let gcode = r#"
; generated by AnycubicSlicerNext 1.3.0
; total layer number: 4
; filament_diameter = 1.75, 1.75
; filament_density = 1.24, 1.24
; filament used [g] = 12.0, 6.0
M83
T0
;LAYER_CHANGE
;Z:0.2
G1 X10 Y10 E200.0 F1500
G1 E-0.8 F1800
G1 X20 Y20
G1 E0.8 F1800
;LAYER_CHANGE
;Z:0.4
M82
G92 E0
G1 X30 Y30 E200.0 F1500
T1
G92 E0
G1 X40 Y40 E100.0 F1500
;LAYER_CHANGE
;Z:0.6
T0
G92 E0
G1 X50 Y50 E400.0 F1500
T1
G92 E0
G1 X60 Y60 E100.0 F1500
;LAYER_CHANGE
;Z:0.8
T0
G92 E0
G1 X70 Y70 E200.0 F1500
T1
G92 E0
G1 X80 Y80 E100.0 F1500
"#;
        // Total extruded mm:
        // T0: layer1=200, layer2=200 (cum 400), layer3=400 (cum 800), layer4=200 (cum 1000)
        // T1: layer1=0,   layer2=100 (cum 100), layer3=100 (cum 200), layer4=100 (cum 300)
        let map = parse_gcode_reader(Cursor::new(gcode), "bicolore.gcode".to_string()).unwrap();

        assert_eq!(map.total_layers, 4);
        assert!((map.slot_totals[&0] - 12.0).abs() < 1e-4);
        assert!((map.slot_totals[&1] - 6.0).abs() < 1e-4);
        assert!((map.total_grams() - 18.0).abs() < 1e-4);

        // Cancel at layer 2:
        // T0 has 400/1000 = 40% of 12.0g -> 4.8g
        // T1 has 100/300  = 33.3333% of 6.0g -> 2.0g
        // Note: naive 50% of 18g would wrongly give 9.0g; exact layer map gives 6.8g!
        let at_l2 = map.grams_at_layer(2);
        assert!((at_l2[&0] - 4.8).abs() < 1e-3);
        assert!((at_l2[&1] - 2.0).abs() < 1e-3);

        let saved = map.saved_grams_if_cancelled_at(2);
        assert!((saved - 11.2).abs() < 1e-3);
    }

    #[test]
    fn handles_zero_indexed_layer_markers_without_header_totals() {
        let gcode = r#"
M82
T0
;LAYER:0
G92 E0
G1 X10 Y10 E500.0
;LAYER:1
G92 E0
G1 X20 Y20 E500.0
"#;
        let map = parse_gcode_reader(Cursor::new(gcode), "single.gcode".to_string()).unwrap();
        assert_eq!(map.total_layers, 2);
        let l1 = map.grams_at_layer(1)[&0];
        let total = map.slot_totals[&0];
        assert!(total > 2.5 && total < 3.5);
        assert!((l1 - total / 2.0).abs() < 1e-3);
    }

    #[test]
    fn handles_profile_change_starting_on_slot_t2_with_zero_unused_headers() {
        let gcode = r#"
; total layer number: 2
; filament used [g] = 0, 0, 24.5, 0
M83
T2
;LAYER_CHANGE
G1 X10 Y10 E300.0
;LAYER_CHANGE
M82
G92 E0
G1 X20 Y20 E700.0
"#;
        let map = parse_gcode_reader(Cursor::new(gcode), "profile_t2.gcode".to_string()).unwrap();
        assert_eq!(map.total_layers, 2);
        assert_eq!(map.slot_totals.len(), 1);
        assert!((map.slot_totals[&2] - 24.5).abs() < 1e-4);
        assert!((map.grams_at_layer(1)[&2] - 7.35).abs() < 1e-3);
    }

    #[test]
    fn parses_gcode_inside_3mf_zip_archive() {
        use std::io::Write;
        let tmp = std::env::temp_dir().join(format!("spoolsplit_test_{}.gcode.3mf", uuid::Uuid::new_v4()));
        {
            let f = File::create(&tmp).unwrap();
            let mut zip = zip::ZipWriter::new(f);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("Metadata/plate_1.gcode", options).unwrap();
            zip.write_all(
                b"; total layer number: 2\n; filament used [g] = 10.0\nM83\nT0\n;LAYER_CHANGE\nG1 E250.0\n;LAYER_CHANGE\nG1 E750.0\n",
            )
            .unwrap();
            zip.finish().unwrap();
        }
        let map = parse_gcode_file(&tmp).unwrap();
        assert_eq!(map.total_layers, 2);
        assert!((map.slot_totals[&0] - 10.0).abs() < 1e-4);
        assert!((map.grams_at_layer(1)[&0] - 2.5).abs() < 1e-3);
        let _ = std::fs::remove_file(tmp);
    }

    #[test]
    fn extracts_thumbnail_from_3mf_and_gcode() {
        use std::io::Write;
        // Build a valid 4x4 RGBA PNG in memory using image crate
        let img = image::RgbaImage::from_pixel(4, 4, image::Rgba([255, 236, 61, 255]));
        let mut png_bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut png_bytes, image::ImageFormat::Png)
            .unwrap();
        let png_raw = png_bytes.into_inner();
        let png_b64 = BASE64.encode(&png_raw);

        // 1) Plain G-code with "; thumbnail begin" block
        let gcode = format!(
            "; thumbnail begin 4x4 {}\n; {}\n; thumbnail end\nM83\nT0\nG1 E100.0\n",
            png_b64.len(),
            png_b64
        );
        let map_gc = parse_gcode_reader(Cursor::new(gcode), "thumb.gcode".to_string()).unwrap();
        assert!(
            map_gc
                .thumbnail_data_url
                .as_deref()
                .unwrap_or("")
                .starts_with("data:image/jpeg;base64,")
        );

        // 2) .gcode.3mf ZIP with Metadata/plate_1.png
        let tmp = std::env::temp_dir().join(format!("spoolsplit_thumb_{}.gcode.3mf", uuid::Uuid::new_v4()));
        {
            let f = File::create(&tmp).unwrap();
            let mut zip = zip::ZipWriter::new(f);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("Metadata/plate_1.png", options).unwrap();
            zip.write_all(&png_raw).unwrap();
            zip.start_file("Metadata/plate_1.gcode", options).unwrap();
            zip.write_all(b"; filament used [g] = 5.0\nM83\nT0\nG1 E200.0\n").unwrap();
            zip.finish().unwrap();
        }
        let map_3mf = parse_gcode_file(&tmp).unwrap();
        assert!(
            map_3mf
                .thumbnail_data_url
                .as_deref()
                .unwrap_or("")
                .starts_with("data:image/jpeg;base64,")
        );
        let _ = std::fs::remove_file(tmp);
    }
}

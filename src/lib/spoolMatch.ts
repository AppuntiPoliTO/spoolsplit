import type { Spool, SpoolSlotHistoryEntry } from "../types";

export type SpoolMatchConfidence =
  | "exact_history_match"
  | "exact_slot_and_color"
  | "moved_slot"
  | "shelf_match"
  | "similar_color"
  | "ambiguous_duplicate"
  | "slot_fallback";

export interface SpoolMatchResult {
  spoolId: string;
  confidence: SpoolMatchConfidence;
  colorDistance: number | null;
  ambiguousCount: number;
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) return null;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return [r, g, b];
}

function colorDistance(hexA: string, hexB: string): number {
  const rgbA = parseHexRgb(hexA);
  const rgbB = parseHexRgb(hexB);
  if (!rgbA || !rgbB) return 999;
  const dr = rgbA[0] - rgbB[0];
  const dg = rgbA[1] - rgbB[1];
  const db = rgbA[2] - rgbB[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function rankColorCandidates(
  pool: Spool[],
  slot: number,
  matNorm: string,
  hasMat: boolean,
  colorHex: string,
  maxDist: number,
): Array<{ spool: Spool; dist: number }> {
  const candidates: Array<{ spool: Spool; dist: number }> = [];
  for (const s of pool) {
    if (hasMat && s.material.trim().toLowerCase() !== matNorm) continue;
    const d = colorDistance(s.color_hex, colorHex);
    if (d <= maxDist) {
      candidates.push({ spool: s, dist: d });
    }
  }

  const locRank = (s: Spool) => {
    if (s.ace_slot === slot) return 0;
    if (s.ace_slot !== null) return 1;
    if (s.last_ace_slot === slot) return 2;
    return 3;
  };

  candidates.sort((a, b) => {
    const la = locRank(a.spool);
    const lb = locRank(b.spool);
    if (la !== lb) return la - lb;
    const da = Math.round(a.dist * 100);
    const db = Math.round(b.dist * 100);
    if (da !== db) return da - db;
    return b.spool.updated_at.localeCompare(a.spool.updated_at);
  });

  return candidates;
}

/**
 * Mirrors Rust `match_cloud_material_to_spool` so LogsView previews the exact
 * spool and confidence before the user confirms attribution.
 */
export function matchCloudMaterialToSpool(args: {
  slot: number;
  materialType: string;
  colorHex: string;
  printTs: number;
  activeSpools: Spool[];
  slotHistory: SpoolSlotHistoryEntry[];
}): SpoolMatchResult | null {
  const pool = args.activeSpools.filter((s) => !s.archived);
  if (pool.length === 0) return null;

  const matNorm = args.materialType.trim().toLowerCase();
  const hasMat = matNorm.length > 0;
  const hasValidColor = parseHexRgb(args.colorHex) !== null;

  if (args.printTs > 0 && args.slotHistory.length > 0) {
    const histMatches = args.slotHistory
      .filter((h) => {
        if (h.ace_slot !== args.slot) return false;
        const mountedSec = Math.floor(Date.parse(h.mounted_at) / 1000);
        if (Number.isNaN(mountedSec) || mountedSec > args.printTs + 300) return false;
        if (h.unmounted_at) {
          const unmountedSec = Math.floor(Date.parse(h.unmounted_at) / 1000);
          if (!Number.isNaN(unmountedSec) && args.printTs > unmountedSec + 600) return false;
        }
        return true;
      })
      .sort((a, b) => Date.parse(b.mounted_at) - Date.parse(a.mounted_at));

    for (const h of histMatches) {
      const sp = pool.find((s) => s.id === h.spool_id);
      if (!sp) continue;
      const matOk = !hasMat || sp.material.trim().toLowerCase() === matNorm;
      const dist = hasValidColor ? colorDistance(sp.color_hex, args.colorHex) : null;
      const colorOk = dist === null || dist <= 95;
      if (matOk && colorOk) {
        return {
          spoolId: sp.id,
          confidence: "exact_history_match",
          colorDistance: dist === null ? null : Math.round(dist * 100) / 100,
          ambiguousCount: 1,
        };
      }
    }
  }

  if (hasValidColor) {
    const tiers: Array<[number, boolean]> = [
      [45, true],
      [95, false],
    ];
    for (const [maxDist, isTier1] of tiers) {
      const candidates = rankColorCandidates(
        pool,
        args.slot,
        matNorm,
        hasMat,
        args.colorHex,
        maxDist,
      );
      if (candidates.length > 0) {
        const best = candidates[0];
        let confidence: SpoolMatchConfidence;
        if (candidates.length > 1) {
          confidence = "ambiguous_duplicate";
        } else if (isTier1) {
          if (best.spool.ace_slot === args.slot) confidence = "exact_slot_and_color";
          else if (best.spool.ace_slot !== null) confidence = "moved_slot";
          else confidence = "shelf_match";
        } else {
          confidence = "similar_color";
        }
        return {
          spoolId: best.spool.id,
          confidence,
          colorDistance: Math.round(best.dist * 100) / 100,
          ambiguousCount: candidates.length,
        };
      }
    }
  }

  const fallback =
    pool.find(
      (s) =>
        s.ace_slot === args.slot &&
        (!hasMat || s.material.trim().toLowerCase() === matNorm),
    ) ??
    pool.find((s) => s.ace_slot === args.slot) ??
    pool.find(
      (s) =>
        s.last_ace_slot === args.slot &&
        (!hasMat || s.material.trim().toLowerCase() === matNorm),
    ) ??
    (hasMat
      ? pool.find((s) => s.material.trim().toLowerCase() === matNorm)
      : undefined) ??
    pool[0];

  return {
    spoolId: fallback.id,
    confidence: "slot_fallback",
    colorDistance: null,
    ambiguousCount: 1,
  };
}

export function spoolRemainingGrams(spool: Spool): number {
  return spool.quotas.reduce((acc, q) => acc + q.remaining_grams, 0);
}

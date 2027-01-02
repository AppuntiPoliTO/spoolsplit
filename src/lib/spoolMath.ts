export type InitialLevelMode = "new_100" | "partial_pct" | "exact_grams" | "scale_tare";
export type QuotaSplitMode = "split_50_50" | "all_mine" | "all_partner" | "custom";

export const NOMINAL_PRESETS_G = [250, 500, 1000, 2000] as const;

export const TARE_PRESETS = [
  { id: "anycubic_plastic", label: "Anycubic Plastica (200g)", grams: 200 },
  { id: "cardboard", label: "Cartone (160g)", grams: 160 },
  { id: "custom", label: "Personalizzata", grams: 200 },
] as const;

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function computeNetFilamentGrams(params: {
  mode: InitialLevelMode;
  nominalGrams: number;
  percent?: number;
  exactGrams?: number;
  grossGrams?: number;
  tareGrams?: number;
}): number {
  const nominal = Math.max(1, Number.isFinite(params.nominalGrams) ? params.nominalGrams : 1000);
  switch (params.mode) {
    case "new_100":
      return round2(nominal);
    case "partial_pct": {
      const pct = Math.max(0, Math.min(100, Number.isFinite(params.percent) ? (params.percent as number) : 50));
      return round2((nominal * pct) / 100);
    }
    case "exact_grams": {
      const exact = Math.max(0, Number.isFinite(params.exactGrams) ? (params.exactGrams as number) : nominal);
      return round2(exact);
    }
    case "scale_tare": {
      const gross = Math.max(0, Number.isFinite(params.grossGrams) ? (params.grossGrams as number) : 0);
      const tare = Math.max(0, Number.isFinite(params.tareGrams) ? (params.tareGrams as number) : 200);
      return round2(Math.max(0, gross - tare));
    }
  }
}

export function mapSplitModeToBackend(
  mode: QuotaSplitMode,
): "split5050" | "all_mine" | "all_partner" | "custom" {
  switch (mode) {
    case "split_50_50":
      return "split5050";
    case "all_mine":
      return "all_mine";
    case "all_partner":
      return "all_partner";
    case "custom":
      return "custom";
  }
}

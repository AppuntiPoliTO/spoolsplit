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

export interface QuotaSpec {
  user_id: string;
  initial_grams: number;
  remaining_grams: number;
}

export function computeQuotaSplit(params: {
  nominalGrams: number;
  actualRemainingGrams: number;
  splitMode: QuotaSplitMode;
  customMyGrams?: number;
  myUserId: string;
  partnerUserId: string | null;
}): { quotas: QuotaSpec[]; partnerReservedRemaining: number } {
  const nominal = round2(Math.max(1, params.nominalGrams));
  const remaining = round2(Math.max(0, params.actualRemainingGrams));

  let myRem: number;
  let partnerRem: number;
  let myInit: number;
  let partnerInit: number;

  switch (params.splitMode) {
    case "split_50_50": {
      myRem = round2(remaining / 2);
      partnerRem = round2(Math.max(0, remaining - myRem));
      myInit = round2(nominal / 2);
      partnerInit = round2(Math.max(0, nominal - myInit));
      break;
    }
    case "all_mine": {
      myRem = remaining;
      partnerRem = 0;
      myInit = nominal;
      partnerInit = 0;
      break;
    }
    case "all_partner": {
      myRem = 0;
      partnerRem = remaining;
      myInit = 0;
      partnerInit = nominal;
      break;
    }
    case "custom": {
      const parsedMine =
        params.customMyGrams !== undefined && Number.isFinite(params.customMyGrams)
          ? params.customMyGrams
          : remaining / 2;
      myRem = round2(Math.max(0, Math.min(remaining, parsedMine)));
      partnerRem = round2(Math.max(0, remaining - myRem));
      if (remaining > 0.001) {
        myInit = round2(Math.max(0, Math.min(nominal, nominal * (myRem / remaining))));
        partnerInit = round2(Math.max(0, nominal - myInit));
      } else {
        myInit = round2(nominal / 2);
        partnerInit = round2(Math.max(0, nominal - myInit));
      }
      break;
    }
  }

  if (params.partnerUserId) {
    return {
      quotas: [
        { user_id: params.myUserId, initial_grams: myInit, remaining_grams: myRem },
        { user_id: params.partnerUserId, initial_grams: partnerInit, remaining_grams: partnerRem },
      ],
      partnerReservedRemaining: 0,
    };
  }

  return {
    quotas: [{ user_id: params.myUserId, initial_grams: myInit, remaining_grams: myRem }],
    partnerReservedRemaining: partnerRem,
  };
}

export interface FriendSpoolDebtItem {
  spool_id: string;
  spool_name: string;
  debtor_user_id: string;
  creditor_user_id: string;
  amount_grams: number;
  amount_eur?: number | null;
}

export interface FriendBalanceResult {
  net_grams_owed_to_me: number;
  net_eur_owed_to_me: number;
  per_spool_debts: FriendSpoolDebtItem[];
}

export function computeFriendBalanceFromQuotas(
  spools: Array<{
    id: string;
    name: string;
    archived: boolean;
    initial_total_grams?: number;
    cost_eur?: number | null;
    quotas: Array<{ user_id: string; remaining_grams: number }>;
  }>,
  myUserId: string,
  partnerUserId: string | null,
): FriendBalanceResult {
  if (!partnerUserId) {
    return { net_grams_owed_to_me: 0, net_eur_owed_to_me: 0, per_spool_debts: [] };
  }

  let net = 0;
  let netEur = 0;
  const debts: FriendSpoolDebtItem[] = [];

  for (const s of spools) {
    if (s.archived) continue;
    const myRem = Number(s.quotas.find((q) => q.user_id === myUserId)?.remaining_grams ?? 0);
    const partnerRem = Number(
      s.quotas.find((q) => q.user_id === partnerUserId)?.remaining_grams ?? 0,
    );
    const nom = s.initial_total_grams && s.initial_total_grams > 0 ? s.initial_total_grams : 1000;
    const eurPerGram =
      s.cost_eur != null && Number.isFinite(s.cost_eur) && s.cost_eur > 0
        ? s.cost_eur / nom
        : null;

    if (myRem < -0.01) {
      const amt = round2(-myRem);
      const amtEur = eurPerGram != null ? round2(amt * eurPerGram) : null;
      net = round2(net - amt);
      if (amtEur != null) netEur = round2(netEur - amtEur);
      debts.push({
        spool_id: s.id,
        spool_name: s.name,
        debtor_user_id: myUserId,
        creditor_user_id: partnerUserId,
        amount_grams: amt,
        amount_eur: amtEur,
      });
    }
    if (partnerRem < -0.01) {
      const amt = round2(-partnerRem);
      const amtEur = eurPerGram != null ? round2(amt * eurPerGram) : null;
      net = round2(net + amt);
      if (amtEur != null) netEur = round2(netEur + amtEur);
      debts.push({
        spool_id: s.id,
        spool_name: s.name,
        debtor_user_id: partnerUserId,
        creditor_user_id: myUserId,
        amount_grams: amt,
        amount_eur: amtEur,
      });
    }
  }

  return {
    net_grams_owed_to_me: net,
    net_eur_owed_to_me: netEur,
    per_spool_debts: debts,
  };
}

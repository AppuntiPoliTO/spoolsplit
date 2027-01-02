import { describe, expect, it } from "vitest";
import {
  computeFriendBalanceFromQuotas,
  computeNetFilamentGrams,
  computeQuotaSplit,
} from "../spoolMath";

describe("SpoolSplit Partial / Scale / Zero-Gram Setup & Friend Balance Math", () => {
  const ME = "11111111-1111-4111-8111-111111111111";
  const PARTNER = "22222222-2222-4222-8222-222222222222";

  it("computes net filament across all 4 initial level modes", () => {
    expect(computeNetFilamentGrams({ mode: "new_100", nominalGrams: 1000 })).toBe(1000);
    expect(computeNetFilamentGrams({ mode: "partial_pct", nominalGrams: 1000, percent: 75 })).toBe(
      750,
    );
    expect(computeNetFilamentGrams({ mode: "exact_grams", nominalGrams: 1000, exactGrams: 620 })).toBe(
      620,
    );
    // Scale (gross - tare) with Anycubic plastic spool 200g and cardboard 160g
    expect(
      computeNetFilamentGrams({
        mode: "scale_tare",
        nominalGrams: 1000,
        grossGrams: 820,
        tareGrams: 200,
      }),
    ).toBe(620);
    expect(
      computeNetFilamentGrams({
        mode: "scale_tare",
        nominalGrams: 1000,
        grossGrams: 150,
        tareGrams: 200,
      }),
    ).toBe(0);
  });

  it("preserves 0g quotas without falling back to half (regression fix for Number(0) || total/2)", () => {
    const resAllPartner = computeQuotaSplit({
      nominalGrams: 1000,
      actualRemainingGrams: 620,
      splitMode: "all_partner",
      myUserId: ME,
      partnerUserId: PARTNER,
    });
    expect(resAllPartner.quotas).toEqual([
      { user_id: ME, initial_grams: 0, remaining_grams: 0 },
      { user_id: PARTNER, initial_grams: 1000, remaining_grams: 620 },
    ]);

    const resCustomZero = computeQuotaSplit({
      nominalGrams: 1000,
      actualRemainingGrams: 620,
      splitMode: "custom",
      customMyGrams: 0,
      myUserId: ME,
      partnerUserId: PARTNER,
    });
    expect(resCustomZero.quotas[0].remaining_grams).toBe(0);
    expect(resCustomZero.quotas[1].remaining_grams).toBe(620);
  });

  it("computes partnerReservedRemaining accurately when friend has not joined yet", () => {
    const soloPartial5050 = computeQuotaSplit({
      nominalGrams: 1000,
      actualRemainingGrams: 620,
      splitMode: "split_50_50",
      myUserId: ME,
      partnerUserId: null,
    });
    expect(soloPartial5050.quotas).toEqual([
      { user_id: ME, initial_grams: 500, remaining_grams: 310 },
    ]);
    expect(soloPartial5050.partnerReservedRemaining).toBe(310);

    const soloAllMine = computeQuotaSplit({
      nominalGrams: 1000,
      actualRemainingGrams: 620,
      splitMode: "all_mine",
      myUserId: ME,
      partnerUserId: null,
    });
    expect(soloAllMine.quotas).toEqual([
      { user_id: ME, initial_grams: 1000, remaining_grams: 620 },
    ]);
    expect(soloAllMine.partnerReservedRemaining).toBe(0);

    const soloZeroSpool = computeQuotaSplit({
      nominalGrams: 1000,
      actualRemainingGrams: 0,
      splitMode: "split_50_50",
      myUserId: ME,
      partnerUserId: null,
    });
    expect(soloZeroSpool.quotas[0].remaining_grams).toBe(0);
    expect(soloZeroSpool.partnerReservedRemaining).toBe(0);
  });

  it("tracks negative overage debts across active spools", () => {
    const balance = computeFriendBalanceFromQuotas(
      [
        {
          id: "sp1",
          name: "PLA Nero",
          archived: false,
          quotas: [
            { user_id: ME, remaining_grams: -24.5 },
            { user_id: PARTNER, remaining_grams: 480 },
          ],
        },
        {
          id: "sp2",
          name: "PETG Arancio",
          archived: false,
          quotas: [
            { user_id: ME, remaining_grams: 300 },
            { user_id: PARTNER, remaining_grams: -10 },
          ],
        },
        {
          id: "sp3",
          name: "Archiviata",
          archived: true,
          quotas: [
            { user_id: ME, remaining_grams: -99 },
            { user_id: PARTNER, remaining_grams: 500 },
          ],
        },
      ],
      ME,
      PARTNER,
    );

    expect(balance.net_grams_owed_to_me).toBe(-14.5);
    expect(balance.net_eur_owed_to_me).toBe(0);
    expect(balance.per_spool_debts).toHaveLength(2);
    expect(balance.per_spool_debts[0]).toEqual({
      spool_id: "sp1",
      spool_name: "PLA Nero",
      debtor_user_id: ME,
      creditor_user_id: PARTNER,
      amount_grams: 24.5,
      amount_eur: null,
    });
  });

  it("computes EUR debt alongside grams when cost_eur is provided", () => {
    const balance = computeFriendBalanceFromQuotas(
      [
        {
          id: "sp1",
          name: "PLA Nero",
          archived: false,
          initial_total_grams: 1000,
          cost_eur: 20,
          quotas: [
            { user_id: ME, remaining_grams: -50 },
            { user_id: PARTNER, remaining_grams: 300 },
          ],
        },
      ],
      ME,
      PARTNER,
    );
    expect(balance.net_grams_owed_to_me).toBe(-50);
    expect(balance.net_eur_owed_to_me).toBe(-1);
    expect(balance.per_spool_debts[0].amount_eur).toBe(1);
  });
});

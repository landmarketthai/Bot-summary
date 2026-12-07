import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type { fetchSalesProduceRows } from "@/lib/sales/load";
import { toScaledDecimal } from "@/lib/produce/exact-line-total";
import { baseTransactionType } from "./transactions";
import { documentProductSection, documentTotals } from "./fruit-coverage";
import { morningBriefMarket } from "./morning-brief-identity";
import { isQaMarketLabel } from "@/lib/sales/qa-scopes";

type Docs = Awaited<ReturnType<typeof fetchSalesProduceRows>>;
type Entry = {
  market: string;
  round: string | null;
  gross: number | null;
  source: "settlement" | "sheet";
};
export type FruitRemittance = ReturnType<typeof fruitRemittance>;
const sumKnown = (values: (number | null)[]) => {
  const known = values.filter((x): x is number => x !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

export function fruitRemittance(
  docs: Docs,
  entries: Entry[],
  labels: ReadonlyMap<string, string>,
  billsAvailable = true,
  unassigned = 0,
) {
  type Round = { docs: Docs; bills: Entry[] };
  const markets = new Map<string, Map<string, Round>>();
  function bucket(market: string, round: string | null) {
    const rounds = markets.get(market) ?? new Map<string, Round>();
    markets.set(market, rounds);
    const key = round ?? "";
    const group = rounds.get(key) ?? { docs: [], bills: [] };
    rounds.set(key, group);
    return group;
  }
  const returns = new Map<
    string,
    { name: string; unit: string; milli: number }
  >();
  const fruitReturns: Docs = [];
  const conflictingLabels = new Set<string>();
  let invalidQuantities = 0;
  for (const doc of docs) {
    const market =
      labels.get(doc.accountability_round_id ?? "") ||
      morningBriefMarket(doc.market_name);
    if (!market) {
      unassigned++;
      continue;
    }
    const rawMarket = morningBriefMarket(doc.market_name);
    if (rawMarket !== market) {
      conflictingLabels.add(market);
      conflictingLabels.add(rawMarket);
    }
    bucket(market, doc.accountability_round_id).docs.push(doc);
    if (baseTransactionType(doc.transaction_type) !== "คืน") continue;
    const name = doc.product_name?.trim(),
      unit = doc.unit?.trim();
    if (documentProductSection(name ?? "", unit ?? "") !== "fruit") continue;
    fruitReturns.push(doc);
    const qty = toScaledDecimal(doc.quantity, 3);
    if (!name || !unit || qty == null || qty < 0) {
      invalidQuantities++;
      continue;
    }
    const key = JSON.stringify([unit, name]);
    const value = returns.get(key) ?? { name, unit, milli: 0 };
    value.milli += Number(qty);
    returns.set(key, value);
  }
  for (const bill of entries) {
    const raw = morningBriefMarket(bill.market);
    const market = bill.round ? labels.get(bill.round) : raw;
    if (isQaMarketLabel(bill.market) || market === "พาซิโอ้ผัก") continue;
    if (!market || (raw && market !== raw)) {
      unassigned++;
      continue;
    }
    bucket(market, bill.round).bills.push(bill);
  }
  const rows = [...markets]
    .map(([market, rounds]) => {
      // A saved legacy settlement can cover exactly one complete bound round.
      // Keep the original entries intact; only this local comparison uses the association.
      const legacy = rounds.get("");
      if (unassigned === 0 && !conflictingLabels.has(market) && rounds.size === 2 &&
          legacy?.docs.length === 0 && legacy.bills.length === 1 &&
          legacy.bills[0]?.source === "settlement" && legacy.bills[0].gross != null) {
        const bound = [...rounds].find(([id]) => id !== "")?.[1];
        const kinds = new Set(bound?.docs.map(d => baseTransactionType(d.transaction_type)));
        if (bound && !bound.bills.length && kinds.has("เบิก") && kinds.has("คืน")
            && documentTotals(bound.docs).netSatang != null) {
          bound.bills.push(legacy.bills[0]);
          rounds.delete("");
        }
      }
      const dues: (number | null)[] = [],
        bills: (number | null)[] = [];
      let hasReturn = false;
      let incompleteDocs = false,
        incompleteBills = false;
      const differences: number[] = [];
      // Without a round an older entry cannot be deduplicated against a bound bill.
      const ambiguousBills = Boolean(
        rounds.get("")?.bills.length &&
        [...rounds].some(([id, g]) => id && g.bills.length),
      );
      for (const [id, g] of rounds) {
        const kinds = new Set(
          g.docs.map((d) => baseTransactionType(d.transaction_type)),
        );
        hasReturn ||= kinds.has("คืน");
        const due =
          kinds.has("เบิก") && kinds.has("คืน")
            ? documentTotals(g.docs).netSatang
            : null;
        const saved = g.bills.filter((b) => b.source === "settlement");
        const selected = saved.length ? saved : g.bills;
        const gross =
          billsAvailable && !ambiguousBills && selected.length === 1
            ? selected[0]!.gross
            : null;
        dues.push(due);
        bills.push(gross);
        incompleteDocs ||= due == null;
        incompleteBills ||= gross == null;
        if (id && due != null && gross != null) differences.push(gross - due);
      }
      const due = sumKnown(dues),
        bill = sumKnown(bills);
      return {
        market,
        due,
        bill,
        hasReturn,
        incompleteDocs,
        incompleteBills,
        variance: sumKnown(differences),
        partialPair: differences.length > 0 && differences.length < rounds.size,
      };
    })
    .sort((a, b) => a.market.localeCompare(b.market, "th"));
  const total = documentTotals(fruitReturns);
  const recorded = documentTotals(docs);
  return {
    rows,
    recorded,
    billsAvailable,
    unassigned,
    invalidQuantities,
    goods: fruitReturns.length && !total.unknown ? total.returnSatang : null,
    due: sumKnown(rows.map((r) => r.due)),
    bill: sumKnown(rows.map((r) => r.bill)),
    variance: sumKnown(rows.map((r) => r.variance)),
    returns: [...returns.values()].sort(
      (a, b) =>
        a.unit.localeCompare(b.unit, "th") ||
        a.name.localeCompare(b.name, "th"),
    ),
  };
}

export async function loadFruitRemittance(
  db: SupabaseClient<Database>,
  day: string,
  docs: Docs,
  labels: ReadonlyMap<string, string>,
  unassigned: number,
  qa: ReadonlySet<string>,
) {
  const entries: Entry[] = [];
  try {
    // An upserted settlement is the saved gross ledger. A finalized digital sheet
    // can supply an otherwise missing round. Drafts and reconciliation rows never contribute.
    const pageSize = 500;
    for (let start = 0; ; start += pageSize) {
      const result = await db
        .from("settlement_entries")
        .select(
          "id,market_name,accountability_round_id,money_cash,money_transfer,expenses,labor",
        )
        .eq("settlement_date", day)
        .order("id")
        .range(start, start + pageSize - 1);
      if (result.error)
        return fruitRemittance(docs, [], labels, false, unassigned);
      for (const s of result.data ?? []) {
        if (qa.has(s.accountability_round_id ?? "")) continue;
        const parts = [s.money_cash, s.money_transfer, s.expenses, s.labor].map(
          (n) => toScaledDecimal(n, 2),
        );
        entries.push({
          market: s.market_name,
          round: s.accountability_round_id,
          source: "settlement",
          gross: parts.every((n) => n != null)
            ? parts.reduce<number>((a, n) => a + Number(n), 0)
            : null,
        });
      }
      if ((result.data?.length ?? 0) < pageSize) break;
    }
    for (let start = 0; ; start += pageSize) {
      const result = await db
        .from("digital_white_sheet_cash_entries")
        .select(
          "id,market_label_normalized,accountability_round_id,white_sheet_sales,finalized_at",
        )
        .eq("business_date", day)
        .order("id")
        .range(start, start + pageSize - 1);
      if (result.error)
        return fruitRemittance(docs, [], labels, false, unassigned);
      for (const s of result.data ?? []) {
        if (!s.finalized_at || qa.has(s.accountability_round_id ?? ""))
          continue;
        const gross = toScaledDecimal(s.white_sheet_sales, 2);
        entries.push({
          market: s.market_label_normalized,
          round: s.accountability_round_id,
          source: "sheet",
          gross: gross == null ? null : Number(gross),
        });
      }
      if ((result.data?.length ?? 0) < pageSize) break;
    }
  } catch {
    return fruitRemittance(docs, [], labels, false, unassigned);
  }
  return fruitRemittance(docs, entries, labels, true, unassigned);
}

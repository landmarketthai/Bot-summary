import { reviewedFlowerReturn, reviewedPackReturns, type ReviewedReturnAdjustment } from "@/lib/produce/reviewed-vegetable-documents";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { APPROVED_PRODUCT_SPELLINGS, matchingSpellingForUnit, reviewedMatchingSpellingForUnit } from "@/lib/produce/approved-product-spellings";
import { exactLineTotalScaled, scaledToSatang, toScaledDecimal } from "@/lib/produce/exact-line-total";
import { filteredProductNameCandidates } from "@/lib/produce/semantic-name-advice";
import { normalizeUnitAlias } from "@/lib/parsers/weigh-session/units";
import { isStrictBusinessDate } from "@/lib/sales/cron";
import { fetchSalesProduceRows } from "@/lib/sales/load";
import { isQaMarketLabel } from "@/lib/sales/qa-scopes";
import { canonicalMarketLabel } from "@/lib/market";
import { morningBriefMarket } from "@/lib/summary/morning-brief-identity";
import { codeTableCategory, produceSectionOf } from "@/lib/summary/produce-section";
import { normalizeProductName } from "@/lib/summary/remaining-fruit";
import { baseTransactionType } from "@/lib/summary/transactions";
import { groupProduceReviewReasons } from "./produce-review-areas";

type Context = { roundMarkets: Record<string, string | null>; qaRoundIds: string[] };
type Reason = "category" | "spelling" | "unmatched_return" | "unmatched_withdrawal"
  | "return_above_issue" | "return_price_mismatch" | "pineapple_form_review";
type MoneyScope = "fruit_documents" | "vegetable_documents" | "outside_scope" | "missing_value";
type Rows = Awaited<ReturnType<typeof fetchSalesProduceRows>>;
export const RETURN_PRICE_EVIDENCE_LABELS = {
  price_matches: "พบราคาคืนในใบเบิกของรอบ",
  price_differs: "มีใบเบิกที่เทียบได้ แต่ไม่พบราคาคืนในใบเบิกของรอบ",
  no_comparable_withdrawal: "ไม่พบใบเบิกที่เทียบได้ในตลาดและรอบนี้",
  incompatible_unit: "เทียบราคาไม่ได้ เพราะหน่วยต่างกันหรือไม่ระบุหน่วย",
  return_price_unavailable: "มีใบเบิกที่เทียบได้ แต่ราคาคืนต่อหน่วยไม่พร้อมให้เทียบ",
  withdrawal_prices_incomplete: "เทียบราคาไม่ได้ เพราะราคาต่อหน่วยในใบเบิกไม่ครบ",
  unknown_scope: "เทียบราคาไม่ได้ เพราะระบุสินค้าหรือตลาดและรอบไม่ได้",
} as const;

type ReturnPriceEvidence = {
  status: keyof typeof RETURN_PRICE_EVIDENCE_LABELS;
  unit: string | null;
  withdrawalUnitPrices: string[];
  returnUnitPrice: string | null;
};

export type ProduceAlert = {
  key: string;
  date: string;
  market: string | null;
  recordedMarket: string | null;
  round: string | null;
  originalName: string | null;
  unit: string | null;
  reasons: Reason[];
  suggestions: string[];
  lines: { id: string; quantity: number | string | null; kind: string | null;
    valueSatang: number | null; moneyScope: MoneyScope; priceEvidence?: ReturnPriceEvidence; returnAdjustment?: ReviewedReturnAdjustment }[];
};

const textKey = (value: string | null) => value?.normalize("NFC").replace(/\s+/g, " ").trim() ?? "";
const identity = (name: string, unit: string | null) =>
  matchingSpellingForUnit(name, unit) ?? normalizeProductName(name);

// A price with a separate basis cannot establish a comparable per-unit rate.
const recordedUnitPrice = (row: Rows[number]) =>
  row.basis_quantity == null && row.basis_price == null ? toScaledDecimal(row.price_per_unit, 2) : null;

function returnPriceEvidence(
  row: Rows[number], canonical: string, roundKey: string | null, sameProductWithdrawals: Rows,
): ReturnPriceEvidence {
  const unit = normalizeUnitAlias(row.unit ?? "");
  const returned = recordedUnitPrice(row);
  const format = (price: bigint) => (Number(price) / 100).toFixed(2);
  const comparable = roundKey && canonical && unit
    ? sameProductWithdrawals.filter(issue => normalizeUnitAlias(issue.unit ?? "") === unit)
    : [];
  const issuePrices = [...new Set(comparable.map(recordedUnitPrice))];
  const pricedIssues = issuePrices.filter((price): price is bigint => price != null && price >= BigInt(0));
  const returnPrice = returned != null && returned >= BigInt(0) ? returned : null;

  let status: ReturnPriceEvidence["status"];
  if (!roundKey || !canonical) status = "unknown_scope";
  else if (!unit || (!comparable.length && sameProductWithdrawals.length)) status = "incompatible_unit";
  else if (!comparable.length) status = "no_comparable_withdrawal";
  else if (returnPrice != null && pricedIssues.includes(returnPrice)) status = "price_matches";
  else if (returnPrice == null) status = "return_price_unavailable";
  else if (pricedIssues.length !== issuePrices.length) status = "withdrawal_prices_incomplete";
  else status = "price_differs";

  return {
    status, unit: unit || null,
    withdrawalUnitPrices: pricedIssues.sort((a, b) => a < b ? -1 : a > b ? 1 : 0).map(format),
    returnUnitPrice: returnPrice == null ? null : format(returnPrice),
  };
}

function documentIssues(rows: Rows): Reason[] {
  const issues: Reason[] = [];
  const withdrawals = rows.filter(row => baseTransactionType(row.transaction_type) === "เบิก");
  const returns = rows.filter(row => {
    const kind = baseTransactionType(row.transaction_type);
    return kind === "คืน" || kind === "คืนเสีย";
  });
  if (!withdrawals.length || !returns.length) return issues;

  const totalQuantity = (lines: Rows) => {
    const quantities = lines.map(row => toScaledDecimal(row.quantity, 3));
    return quantities.some(quantity => quantity == null || quantity < BigInt(0))
      ? null : quantities.reduce<bigint>((sum, quantity) => sum + quantity!, BigInt(0));
  };
  const issueQuantity = totalQuantity(withdrawals);
  const returnQuantity = totalQuantity(returns);
  if (issueQuantity != null && returnQuantity != null && returnQuantity > issueQuantity) {
    issues.push("return_above_issue");
  }
  // Compare recorded per-unit prices only. Basis-priced rows remain subject
  // to the report's existing evidence checks.
  const issuePrices = new Set(withdrawals.map(recordedUnitPrice));
  if (!issuePrices.has(null) && returns.some(row => {
    const price = recordedUnitPrice(row);
    return price != null && !issuePrices.has(price);
  })) issues.push("return_price_mismatch");
  return issues;
}

function groupAlerts(rows: Rows, date: string, context: Context): ProduceAlert[] {
  const qa = new Set(context.qaRoundIds);
  const groups = new Map<string, ProduceAlert>();
  const withdrawals = new Map<string, Set<string>>();
  const cohorts = new Map<string, Rows>();
  const withdrawalsByProduct = new Map<string, Rows>();
  const evidence = rows.filter(row => !qa.has(row.accountability_round_id ?? "")
    && !isQaMarketLabel(canonicalMarketLabel(row.market_name)));
  const roundMarket = (round: string) => context.roundMarkets[round];
  const packReturns = reviewedPackReturns(evidence, roundMarket);
  const approvedReturn = reviewedFlowerReturn(evidence, date, roundMarket);
  const matchingRow = (row: Rows[number]) => {
    const match = row.id ? packReturns.get(row.id) : undefined;
    return match ? { ...row, ...match } : row;
  };
  const roundMarketKey = (row: Rows[number]) => {
    const round = row.accountability_round_id;
    const market = round && context.roundMarkets[round];
    const recorded = textKey(row.market_name);
    return market && recorded ? JSON.stringify([round, market, recorded]) : null;
  };
  const itemKey = (row: Rows[number]) => {
    const match = matchingRow(row);
    return JSON.stringify([identity(textKey(match.product_name), match.unit), normalizeUnitAlias(match.unit ?? "")]);
  };

  const cohortKey = (marketKey: string, row: Rows[number]) => JSON.stringify([marketKey, itemKey(row)]);
  const productKey = (marketKey: string, canonical: string) => JSON.stringify([marketKey, canonical]);
  for (const row of evidence) {
    const key = roundMarketKey(row);
    if (key) {
      const id = cohortKey(key, row);
      const group = cohorts.get(id) ?? [];
      group.push(row);
      cohorts.set(id, group);
    }
    if (!key || baseTransactionType(row.transaction_type) !== "เบิก") continue;
    const items = withdrawals.get(key) ?? new Set<string>();
    items.add(itemKey(row));
    withdrawals.set(key, items);
    const priceKey = productKey(key, identity(textKey(row.product_name), row.unit));
    const productWithdrawals = withdrawalsByProduct.get(priceKey) ?? [];
    productWithdrawals.push(row);
    withdrawalsByProduct.set(priceKey, productWithdrawals);
  }
  const cohortIssues = new Map<string, Reason[]>();
  for (const row of evidence) {
    if (!row.id) continue;
    const original = row.product_name;
    const name = textKey(original);
    const comparison = matchingRow(row);
    const canonical = identity(textKey(comparison.product_name), comparison.unit);
    const categoryUnknown = produceSectionOf(canonical, row.unit) === "other" && !codeTableCategory(canonical);
    const approved = APPROVED_PRODUCT_SPELLINGS.find(entry => entry.alias === name);
    const unitMismatch = !!approved && !matchingSpellingForUnit(name, row.unit);
    const suggestions = canonical === name && !approved ? filteredProductNameCandidates(name) : [];
    const kind = baseTransactionType(row.transaction_type);
    const roundKey = roundMarketKey(row);
    const issued = roundKey ? withdrawals.get(roundKey) : undefined;
    const unmatched = issued && (kind === "คืน" || kind === "คืนเสีย") && !issued.has(itemKey(row));
    const reasons: Reason[] = [];
    if (categoryUnknown) reasons.push("category");
    if (unitMismatch || suggestions.length) reasons.push("spelling");
    if (unmatched) reasons.push("unmatched_return");
    const returnAdjustment = approvedReturn?.rowId === row.id ? approvedReturn.adjustment : undefined;
    if (returnAdjustment) reasons.push("return_above_issue");
    const unit = normalizeUnitAlias(comparison.unit ?? "");
    // Use the Rios identity already on main. Draft-only alias families do
    // not participate in these read-side checks.
    const reviewedRios = unit === "โล" && canonical === "องุ่นไร้ออส";
    const bagUnit = unit === "ถุง";
    const genericPineappleInBagUnit = bagUnit && (canonical === "สับปะรด" || name === "ส้บปะรด");
    if (roundKey && (reviewedRios || comparison !== row ||
      (bagUnit && (genericPineappleInBagUnit || canonical === "สับปะรดถุง")))) {
      const id = cohortKey(roundKey, row);
      const cohort = cohorts.get(id) ?? [];
      const lacksCounterpart = kind === "เบิก"
        ? !cohort.some(doc => baseTransactionType(doc.transaction_type) === "คืน")
        : !issued?.has(itemKey(row));
      if (genericPineappleInBagUnit && lacksCounterpart) reasons.push("pineapple_form_review");
      if (kind === "เบิก" && reviewedMatchingSpellingForUnit(name, row.unit)
        && lacksCounterpart) {
        reasons.push("unmatched_withdrawal");
      }
      if (kind === "คืน" || kind === "คืนเสีย") {
        const issues = cohortIssues.get(id) ?? documentIssues(cohort);
        cohortIssues.set(id, issues);
        reasons.push(...issues);
      }
    }
    if (genericPineappleInBagUnit && !roundKey) reasons.push("pineapple_form_review");
    if (!reasons.length) continue;

    const round = row.accountability_round_id;
    const market = round ? context.roundMarkets[round] || null : morningBriefMarket(row.market_name) || null;
    const key = JSON.stringify([date, market, row.market_name, round, original, row.unit]);
    const group = groups.get(key) ?? {
      key, date, market, recordedMarket: row.market_name, round, originalName: original, unit: row.unit,
      reasons: [], suggestions, lines: [],
    };
    const scaled = exactLineTotalScaled({ quantity: row.quantity, pricePerUnit: row.price_per_unit,
      basisQuantity: row.basis_quantity, basisPrice: row.basis_price });
    const moneyScope = scaled == null || !kind ? "missing_value"
      : !market ? "outside_scope" : market === "พาซิโอ้ผัก" ? "vegetable_documents" : "fruit_documents";
    group.reasons = [...new Set([...group.reasons, ...reasons])];
    const priceEvidence = (kind === "คืน" || kind === "คืนเสีย") && groupProduceReviewReasons(reasons).documents.length > 0
      ? returnPriceEvidence(comparison, canonical, roundKey, roundKey ? withdrawalsByProduct.get(productKey(roundKey, canonical)) ?? [] : [])
      : undefined;
    group.lines.push({ id: row.id, quantity: row.quantity, kind,
      valueSatang: scaled == null ? null : Number(scaledToSatang(scaled)), moneyScope,
      ...(priceEvidence ? { priceEvidence } : {}), ...(returnAdjustment ? { returnAdjustment } : {}) });
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) =>
    (a.market ?? a.recordedMarket ?? "").localeCompare(b.market ?? b.recordedMarket ?? "", "th")
    || (a.originalName ?? "").localeCompare(b.originalName ?? "", "th"));
}

/** Reassess persisted evidence on every read, including historic dates.
 * A warning remains open as long as the source rows and current rules reproduce it. */
export async function loadProduceAlerts(supabase: SupabaseClient<Database>, date: string) {
  if (!isStrictBusinessDate(date)) throw new Error("Invalid business date");
  const [rows, result] = await Promise.all([
    fetchSalesProduceRows(supabase, date),
    (supabase as SupabaseClient).rpc("morning_brief_context", { p_date: date, p_scope: "fruit" }),
  ]);
  const context = result.data as Context | null;
  if (result.error || !context?.roundMarkets || !Array.isArray(context.qaRoundIds)) {
    throw new Error("Produce alert report context unavailable");
  }
  return groupAlerts(rows, date, context);
}

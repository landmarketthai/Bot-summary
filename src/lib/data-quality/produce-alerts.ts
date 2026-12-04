import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { APPROVED_PRODUCT_SPELLINGS, approvedSpellingForUnit } from "@/lib/produce/approved-product-spellings";
import { exactLineTotalScaled, scaledToSatang } from "@/lib/produce/exact-line-total";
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

type Context = { roundMarkets: Record<string, string | null>; qaRoundIds: string[] };
type Reason = "category" | "spelling" | "unmatched_return";
type MoneyScope = "fruit_documents" | "vegetable_documents" | "outside_scope" | "missing_value";
type Rows = Awaited<ReturnType<typeof fetchSalesProduceRows>>;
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
    valueSatang: number | null; moneyScope: MoneyScope }[];
};

const textKey = (value: string | null) => value?.normalize("NFC").replace(/\s+/g, " ").trim() ?? "";
const identity = (name: string, unit: string | null) =>
  approvedSpellingForUnit(name, unit) ?? normalizeProductName(name);

function groupAlerts(rows: Rows, date: string, context: Context): ProduceAlert[] {
  const qa = new Set(context.qaRoundIds);
  const groups = new Map<string, ProduceAlert>();
  const withdrawals = new Map<string, Set<string>>();
  const evidence = rows.filter(row => !qa.has(row.accountability_round_id ?? "")
    && !isQaMarketLabel(canonicalMarketLabel(row.market_name)));
  const roundMarketKey = (row: Rows[number]) => {
    const round = row.accountability_round_id;
    const market = round && context.roundMarkets[round];
    const recorded = textKey(row.market_name);
    return market && recorded ? JSON.stringify([round, market, recorded]) : null;
  };
  const itemKey = (row: Rows[number]) =>
    JSON.stringify([identity(textKey(row.product_name), row.unit), normalizeUnitAlias(row.unit ?? "")]);

  for (const row of evidence) {
    const key = roundMarketKey(row);
    if (!key || baseTransactionType(row.transaction_type) !== "เบิก") continue;
    const items = withdrawals.get(key) ?? new Set<string>();
    items.add(itemKey(row));
    withdrawals.set(key, items);
  }
  for (const row of evidence) {
    if (!row.id) continue;
    const original = row.product_name;
    const name = textKey(original);
    const canonical = identity(name, row.unit);
    const categoryUnknown = produceSectionOf(canonical) === "other" && !codeTableCategory(canonical);
    const approved = APPROVED_PRODUCT_SPELLINGS.find(entry => entry.alias === name);
    const unitMismatch = !!approved && !approvedSpellingForUnit(name, row.unit);
    const suggestions = canonical === name && !approved ? filteredProductNameCandidates(name) : [];
    const kind = baseTransactionType(row.transaction_type);
    const roundKey = roundMarketKey(row);
    const issued = roundKey ? withdrawals.get(roundKey) : undefined;
    const unmatched = issued && (kind === "คืน" || kind === "คืนเสีย") && !issued.has(itemKey(row));
    const reasons: Reason[] = [];
    if (categoryUnknown) reasons.push("category");
    if (unitMismatch || suggestions.length) reasons.push("spelling");
    if (unmatched) reasons.push("unmatched_return");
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
    group.lines.push({ id: row.id, quantity: row.quantity, kind,
      valueSatang: scaled == null ? null : Number(scaledToSatang(scaled)), moneyScope });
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

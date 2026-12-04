import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";
import {
  buildHouseStockReport,
  fetchAuthoritativeHouseStockItems,
} from "@/lib/physical-inventory/house-stock-report";
import { quantityTimesSatang, salesRoundMarketKey, toMilliQuantity, type SalesIdentityRow } from "@/lib/sales/calculate";
import { fetchSalesProduceRows, loadSalesReport, loadProduceFailureScan, type SalesMarketFilter } from "@/lib/sales/load";
import { matchingSpellingForUnit } from "@/lib/produce/approved-product-spellings";
import { normalizeUnitAlias } from "@/lib/parsers/weigh-session/units";
import { normalizeProductName } from "./remaining-fruit";
import { canonicalMarketLabel } from "@/lib/market";
import { morningBriefMarket } from "./morning-brief-identity";
import { isQaMarketLabel } from "@/lib/sales/qa-scopes";
import { fetchReconciliationReport } from "@/lib/reconciliation-report-service";
import { summarizeReconciliationReport } from "@/lib/reconciliation-report";
import { baseTransactionType } from "@/lib/summary/transactions";
import { exactLineTotalScaled, scaledToSatang, toScaledDecimal } from "@/lib/produce/exact-line-total";
import { loadPurchasePlanningReport } from "@/lib/summary/purchase-planning-service";
import {
  morningBriefProductIdentity,
  summarizePurchasePlanning,
  summarizeSales,
  type MorningBriefHouseStock,
  type MorningBriefHouseStockItem,
  type MorningBriefReconciliation,
  type MorningBriefReport,
  type MorningBriefProduceReadiness,
  type MorningBriefWhiteSheetStatus,
  type MorningBriefScope,
} from "@/lib/summary/morning-brief";

import { PRODUCE_SECTIONS, produceSectionOf, type ProduceSection } from "@/lib/summary/produce-section";

import { loadFruitRemittance } from "./fruit-remittance";
import { fruitCoverage, documentTotals } from "./fruit-coverage";

type Supabase = SupabaseClient<Database>;
type HouseRow = Database["public"]["Tables"]["physical_inventory_items"]["Row"];

function summarizeHouseStockRows(rows: readonly HouseRow[]): MorningBriefHouseStockItem[] {
  const groups = new Map<string, MorningBriefHouseStockItem & { quantityMilli: bigint }>();
  for (const row of rows) {
    const rawProduct = row.normalized_product?.trim() || row.raw_product_description?.trim();
    const unit = row.normalized_unit?.trim() || row.raw_unit?.trim();
    if (!rawProduct || !unit) continue;
    const quantity = Number(row.quantity);
    const unitPriceSatang = Number(row.unit_price_satang);
    const quantityMilli = toMilliQuantity(quantity);
    const valueSatang = quantityTimesSatang(quantity, unitPriceSatang);
    if (quantityMilli === null || valueSatang === null || !Number.isSafeInteger(unitPriceSatang)) continue;

    const identity = morningBriefProductIdentity(rawProduct, unit);
    const key = JSON.stringify([rawProduct, unit, unitPriceSatang]);
    const group = groups.get(key) ?? {
      productName: identity.productName,
      category: identity.category,
      unit,
      quantity: 0,
      quantityMilli: BigInt(0),
      unitPriceSatang,
      valueSatang: 0,
    };
    group.quantityMilli += quantityMilli;
    group.quantity = Number(group.quantityMilli) / 1000;
    group.valueSatang += valueSatang;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ quantityMilli, ...group }) => {
    void quantityMilli;
    return group;
  });
}

async function loadHouseStock(
  supabase: Supabase,
  businessDate: string,
  reportScope?: MorningBriefScope,
): Promise<MorningBriefHouseStock> {
  // The warehouse snapshot has no allocation to the vegetable market.
  if (reportScope === "vegetable") return { status: "missing" };
  try {
    const snapshot = await fetchAuthoritativeHouseStockItems(supabase, businessDate);
    if (!snapshot) return { status: "missing" };
    const report = buildHouseStockReport(snapshot.businessDate, snapshot.items);
    return {
      status: "available",
      groupCount: report.groupCount,
      totalValueSatang: report.totalValueSatang,
      items: summarizeHouseStockRows(snapshot.items),
    };
  } catch (error) {
    logger.warn("morning brief house stock unavailable", {
      businessDate,
      error: error instanceof Error ? error.message : String(error),
    });
    return { status: "unavailable" };
  }
}

async function loadReconciliation(
  supabase: Supabase,
  businessDate: string,
  marketFilter?: SalesMarketFilter,
): Promise<MorningBriefReconciliation> {
  try {
    const report = await fetchReconciliationReport(supabase, {
      fromDate: businessDate,
      toDate: businessDate,
    });
    const rows = report.rows.filter((row) => !marketFilter || marketFilter(row.market, row.accountability_round_id));
    if (rows.length === 0) return { status: "missing" };
    const summary = summarizeReconciliationReport(rows);
    return {
      status: "available",
      submittedTransferBaht: summary.submitted_transfer_total,
      checkedSlipBaht: summary.checked_slip_total,
      differenceBaht: summary.difference_total,
      needsReviewCount: summary.needs_review_count,
      rows: rows.map((row) => ({
        market: row.market,
        submittedTransferBaht: row.submitted_transfer_total,
        checkedSlipBaht: row.checked_slip_total,
        differenceBaht: row.difference,
        status: row.status,
      })),
    };
  } catch (error) {
    logger.warn("morning brief reconciliation unavailable", {
      businessDate,
      error: error instanceof Error ? error.message : String(error),
    });
    return { status: "unavailable" };
  }
}

async function loadWhiteSheetStatus(
  supabase: Supabase,
  businessDate: string,
  marketFilter?: SalesMarketFilter,
): Promise<MorningBriefWhiteSheetStatus> {
  try {
    const { data, error } = await supabase
      .from("digital_white_sheet_cash_entries")
      .select("white_sheet_sales, market_label_normalized, accountability_round_id")
      .eq("business_date", businessDate);
    if (error) throw error;
    return (data ?? []).some((row) => row.white_sheet_sales !== null
      && (!marketFilter || marketFilter(row.market_label_normalized, row.accountability_round_id)))
      ? "entered"
      : "missing";
  } catch (error) {
    logger.warn("morning brief white sheet unavailable", {
      businessDate,
      error: error instanceof Error ? error.message : String(error),
    });
    return "unavailable";
  }
}

export function summarizeProduceFinancial(
  salesReport: Awaited<ReturnType<typeof loadSalesReport>>,
  houseStock: MorningBriefHouseStock,
  section: ProduceSection,
  verified?: ReadonlyMap<SalesIdentityRow, number>,
) {
  const markets = salesReport.markets.flatMap((market) => {
    const sectionRows = market.rows.filter(
      (row) => produceSectionOf(verified ? row.productName : morningBriefProductIdentity(row.productName, row.unit).productName) === section,
    );
    if (sectionRows.length === 0) return [];

    let withdrawalValueSatang = 0;
    let salesValueSatang = 0;
    let pendingReviewSalesSatang = 0;
    let unavailableCount = 0;
    let awaitingReturnCount = 0;
    let goodReturnValueSatang = 0;
    for (const row of sectionRows) {
      const priceSatang = row.enteredPriceSatang ?? row.centralPriceSatang;
      withdrawalValueSatang += row.recordedWithdrawalSatang !== undefined
        ? row.recordedWithdrawalSatang ?? 0
        : priceSatang == null ? 0 : quantityTimesSatang(row.withdrawnQuantity, priceSatang) ?? 0;
      goodReturnValueSatang += row.recordedGoodReturnSatang !== undefined
        ? row.recordedGoodReturnSatang ?? 0
        : priceSatang == null ? 0 : quantityTimesSatang(row.goodReturnQuantity, priceSatang) ?? 0;
      salesValueSatang += (verified ? verified.get(row) : row.expectedSalesSatang) ?? 0;
      pendingReviewSalesSatang += row.pendingReviewSalesSatang ?? 0;
      if (row.valueStatus === "UNAVAILABLE") unavailableCount += 1;
      if (row.reasons.includes("missing_return_evidence")) awaitingReturnCount += 1;
    }

    return [{
      marketLabel: market.marketLabel,
      verifiedCount: sectionRows.filter(row => row.expectedSalesSatang != null && (!verified || verified.has(row))).length,
      withdrawalValueSatang,
      salesValueSatang,
      pendingReviewSalesSatang,
      unavailableCount,
      awaitingReturnCount,
      goodReturnValueSatang,
    }];
  });

  const withdrawalValueSatang = markets.reduce((sum, market) => sum + market.withdrawalValueSatang, 0);
  const salesValueSatang = markets.reduce((sum, market) => sum + market.salesValueSatang, 0);
  const goodReturnValueSatang = markets.reduce((sum, market) => sum + market.goodReturnValueSatang, 0);
  const houseStockValueSatang = houseStock.status === "available"
    ? (houseStock.items ?? [])
      .filter((item) => produceSectionOf(morningBriefProductIdentity(item.productName, item.unit).productName) === section)
      .reduce((sum, item) => sum + item.valueSatang, 0)
    : null;

  return {
    withdrawalValueSatang,
    salesValueSatang,
    pendingReviewSalesSatang: markets.reduce((sum, market) => sum + market.pendingReviewSalesSatang, 0),
    unavailableCount: markets.reduce((sum, market) => sum + market.unavailableCount, 0),
    awaitingReturnCount: markets.reduce((sum, market) => sum + market.awaitingReturnCount, 0),
    goodReturnValueSatang,
    houseStockValueSatang,
    readyValueSatang: houseStockValueSatang == null ? null : goodReturnValueSatang + houseStockValueSatang,
    markets,
  };
}

/** Recorded documents are evidence, not confirmation of completeness. */
export function summarizeReadiness(rows: readonly Pick<Awaited<ReturnType<typeof fetchSalesProduceRows>>[number], "market_name" | "base_transaction_type">[]): MorningBriefProduceReadiness {
  const markets = new Map<string, MorningBriefProduceReadiness["markets"][number]>();
  let transactionCount = 0;
  for (const row of rows) {
    const label = canonicalMarketLabel(row.market_name) || "ตลาดไม่ชัด";
    if (isQaMarketLabel(label)) continue;
    transactionCount += 1;
    const entry = markets.get(label) ?? { marketLabel: label, hasWithdrawal: false, hasReturn: false };
    if (row.base_transaction_type === "เบิก") entry.hasWithdrawal = true;
    // Damaged returns ("เสีย") are not evidence of a good-return weighing sheet.
    if (row.base_transaction_type === "คืน") entry.hasReturn = true;
    markets.set(label, entry);
  }
  return { transactionCount, markets: [...markets.values()].sort((a,b) => a.marketLabel.localeCompare(b.marketLabel, "th")) };
}

type DocumentRows = Awaited<ReturnType<typeof fetchSalesProduceRows>>;

function compatibleDocumentPrices(rows: DocumentRows) {
  const rate = (doc: DocumentRows[number]) => {
    const basis = doc.basis_quantity != null || doc.basis_price != null;
    const price = toScaledDecimal(basis ? doc.basis_price : doc.price_per_unit, 2);
    const quantity = toScaledDecimal(basis ? doc.basis_quantity : 1, 3);
    if (price == null || price < 0 || quantity == null || quantity <= 0) return null;
    if (basis && normalizeUnitAlias(doc.basis_unit ?? "") !== normalizeUnitAlias(doc.unit ?? "")) return null;
    return { price, quantity };
  };
  const first = rows[0] && rate(rows[0]);
  return !!first && rows.every(doc => {
    const next = rate(doc);
    return next != null && next.price * first.quantity === first.price * next.quantity;
  });
}

/** For mixed unit prices, each return must be covered at its own recorded rate.
 * Every price lot needs its own good-return record, including explicit zero.
 * Basis-priced documents keep their existing single-rate gate. */
function verifiedPriceLots(group: DocumentRows, expected: number): number | null {
  if (compatibleDocumentPrices(group)) return expected;
  const lots = new Map<number, { issued: bigint; returned: bigint; hasGoodReturn: boolean }>();
  for (const doc of group) {
    if (doc.basis_quantity != null || doc.basis_price != null || doc.price_per_unit == null) return null;
    const kind = baseTransactionType(doc.transaction_type);
    const qty = toScaledDecimal(doc.quantity, 3);
    const price = toScaledDecimal(doc.price_per_unit, 2);
    if (qty == null || qty < 0 || price == null || price < 0 || !kind) return null;
    const rate = Number(price);
    const lot = lots.get(rate) ?? { issued: BigInt(0), returned: BigInt(0), hasGoodReturn: false };
    if (kind === "เบิก") lot.issued += qty;
    else {
      lot.returned += qty;
      if (kind === "คืน") lot.hasGoodReturn = true;
    }
    lots.set(rate, lot);
  }
  let documented = BigInt(0);
  for (const [rate, lot] of lots) {
    if (!lot.hasGoodReturn || lot.issued === BigInt(0) || lot.returned > lot.issued) return null;
    documented += (lot.issued - lot.returned) * BigInt(rate);
  }
  return lots.size > 0 && Number(scaledToSatang(documented)) === expected ? expected : null;
}

/** Confirm only calculator rows backed by matching issue and good-return documents. */
function verifiedFruitRows(rows: DocumentRows, sales: SalesIdentityRow[]) {
  const key = (round: string, product: string, unit: string) => JSON.stringify([round, product, normalizeUnitAlias(unit)]);
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!row.accountability_round_id || !row.product_name || !row.unit) continue;
    const name = matchingSpellingForUnit(row.product_name, row.unit) ?? normalizeProductName(row.product_name);
    const id = key(salesRoundMarketKey(row.accountability_round_id), name, row.unit);
    const group = groups.get(id) ?? [];
    group.push(row);
    groups.set(id, group);
  }
  const verified = new Map<SalesIdentityRow, number>();
  for (const row of sales) {
    if (row.expectedSalesSatang == null || row.soldQuantity == null || row.status !== "TRUSTED") continue;
    const group = groups.get(key(row.marketKey, row.productName, row.unit));
    if (!group?.length || new Set(group.map(doc => doc.market_name?.trim())).size !== 1) continue;
    // A calculator aggregate may also include converted units or a broader legacy
    // spelling. Require the strict evidence group to account for every quantity.
    const quantities = new Map<string, bigint>();
    for (const doc of group) {
      const kind = baseTransactionType(doc.transaction_type);
      const quantity = toScaledDecimal(doc.quantity, 3);
      if (!kind || quantity == null || quantity < 0) { quantities.clear(); break; }
      quantities.set(kind, (quantities.get(kind) ?? BigInt(0)) + quantity);
    }
    const complete = quantities.has("เบิก") && quantities.has("คืน")
      && quantities.get("เบิก") === toScaledDecimal(row.withdrawnQuantity, 3)
      && quantities.get("คืน") === toScaledDecimal(row.goodReturnQuantity, 3)
      && (quantities.get("คืนเสีย") ?? BigInt(0)) === toScaledDecimal(row.damagedReturnQuantity, 3);
    if (!complete) continue;
    const amount = verifiedPriceLots(group, row.expectedSalesSatang);
    if (amount != null) verified.set(row, amount);
  }
  return verified;
}

/** Report-only alias. A compatible opposite document must identify the same packaged item. */
export function matchFruitReportAliases(rows: DocumentRows) {
  const canonical = "สับปะรดถุง";
  const alias = "ส้บปะรด";
  const key = (row: typeof rows[number]) => JSON.stringify([
    row.accountability_round_id, row.market_name?.trim(), normalizeUnitAlias(row.unit ?? ""),
  ]);
  const candidates = new Map<string, typeof rows>();
  for (const row of rows) {
    if (![alias, canonical].includes(row.product_name?.trim() ?? "") || !row.accountability_round_id
      || !row.market_name?.trim() || !row.unit?.trim()) continue;
    const group = candidates.get(key(row)) ?? [];
    group.push(row);
    candidates.set(key(row), group);
  }
  return rows.map(row => {
    if (row.product_name?.trim() !== alias) return row;
    const group = candidates.get(key(row));
    const kind = baseTransactionType(row.transaction_type);
    if (!group || (kind !== "เบิก" && kind !== "คืน") || !group.some(other =>
      other.product_name?.trim() === canonical && baseTransactionType(other.transaction_type) === (kind === "เบิก" ? "คืน" : "เบิก")
    )) return row;
    if (!compatibleDocumentPrices(group)) return row;
    return { ...row, product_name: canonical };
  });
}

export async function loadMorningBriefReport(
  supabase: Supabase,
  businessDate: string,
  reportScope?: MorningBriefScope,
): Promise<MorningBriefReport> {
  const allRows = await fetchSalesProduceRows(supabase, businessDate);
  const roundMarkets = new Map<string, string>();
  const roundIssues = new Map<string, string>();
  const qaRoundIds = new Set<string>();
  let scopeReadiness: MorningBriefReport["readiness"];
  if (reportScope) {
    // The same authority is used before pg_net invokes this route. Includes
    // known rounds and unresolved pending documents. This is an as-of snapshot,
    // not a guarantee against future late amendments.
    const { data, error } = await (supabase as SupabaseClient).rpc("morning_brief_context", { p_date: businessDate, p_scope: reportScope });
    if (error || !["ready", "not_ready"].includes(data?.readiness?.status) || !data?.roundMarkets) throw new Error("morning brief scope context unavailable");
    scopeReadiness = data.readiness;
    for (const [id, label] of Object.entries(data.roundMarkets)) roundMarkets.set(id, typeof label === "string" ? label : "");
    for (const [id, reason] of Object.entries(data.roundIssues ?? {})) roundIssues.set(id, String(reason));
    for (const id of data.qaRoundIds ?? []) qaRoundIds.add(String(id));
  }
  const marketFilter: SalesMarketFilter | undefined = reportScope ? (market, roundId) => {
    if (isQaMarketLabel(canonicalMarketLabel(market)) || qaRoundIds.has(roundId ?? "")) return false;
    const label = roundId ? roundMarkets.get(roundId) : morningBriefMarket(market);
    if (!label || isQaMarketLabel(label)) return false;
    const vegetable = label === "พาซิโอ้ผัก";
    return reportScope === "vegetable" ? vegetable : !vegetable;
  } : undefined;
  const produceRows = allRows.filter((row) => !marketFilter || marketFilter(row.market_name, row.accountability_round_id));
  // The full review bucket is shown once, to Fruit's authorized recipients.
  const unassignedRows = reportScope === "fruit" ? allRows.filter((row) =>
    !isQaMarketLabel(canonicalMarketLabel(row.market_name))
    && !qaRoundIds.has(row.accountability_round_id ?? "")
    && !(row.accountability_round_id ? roundMarkets.get(row.accountability_round_id) : morningBriefMarket(row.market_name))) : [];
  let unassigned: MorningBriefReport["unassigned"];
  if (unassignedRows.length) {
    const unassignedFilter: SalesMarketFilter = (market, roundId) => !isQaMarketLabel(canonicalMarketLabel(market))
      && !qaRoundIds.has(roundId ?? "")
      && !(roundId ? roundMarkets.get(roundId) : morningBriefMarket(market));
    const evidence = await loadSalesReport(supabase, businessDate, {
      rows: unassignedRows, marketFilter: unassignedFilter, requireReturnEvidence: true,
    });
    const summary = summarizeSales(evidence);
    const withdrawals = unassignedRows.filter((row) => baseTransactionType(row.transaction_type) === "เบิก").map((row) =>
      exactLineTotalScaled({ quantity: row.quantity, pricePerUnit: row.price_per_unit, basisQuantity: row.basis_quantity, basisPrice: row.basis_price }));
    const reasons: Record<string, number> = {};
    for (const row of unassignedRows) {
      const reason = row.accountability_round_id
        ? roundIssues.get(row.accountability_round_id) ?? (roundMarkets.has(row.accountability_round_id) ? "unreviewed_market_identity" : "missing_round")
        : "unbound_unreviewed_identity";
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
    unassigned = { transactionCount: unassignedRows.length, reasons,
      confirmedSalesSatang: summary.confirmedSalesSatang, pendingReviewSalesSatang: summary.pendingReviewSalesSatang,
      withdrawalValueSatang: withdrawals.some((value) => value === null) ? null
        : Number(scaledToSatang(withdrawals.reduce<bigint>((sum, value) => sum + value!, BigInt(0)))),
      unavailableCount: summary.excludedFromSalesCount,
      sourceTransactions: unassignedRows.map((row) => ({ id: row.id, sessionId: row.session_id, accountabilityRoundId: row.accountability_round_id })),
    };
  }
  const [houseStock, failures] = await Promise.all([
    loadHouseStock(supabase, businessDate, reportScope),
    loadProduceFailureScan(supabase, businessDate, marketFilter),
  ]);
  const salesRows = reportScope === "fruit" ? matchFruitReportAliases(produceRows) : produceRows;
  const [purchasePlanning, sales, reconciliation, whiteSheetStatus] = await Promise.all([
    loadPurchasePlanningReport(supabase, businessDate, { rows: salesRows, marketFilter, failures,
      houseStock: reportScope === "vegetable" ? { status: "none" } : undefined }),
    loadSalesReport(supabase, businessDate, { requireReturnEvidence: true, rows: salesRows, marketFilter, failures, roundMarketLabels: roundMarkets }),
    loadReconciliation(supabase, businessDate, marketFilter),
    loadWhiteSheetStatus(supabase, businessDate, marketFilter),
  ]);
  // The general Sales reader retains historical market spellings. This split
  // report alone presents the reviewed vegetable scope under its canonical name.
  if (reportScope === "vegetable") {
    for (const market of sales.markets) {
      market.marketLabel = "พาซิโอ้ผัก";
      for (const row of market.rows) row.marketLabel = "พาซิโอ้ผัก";
    }
  }
  const salesSummary = summarizeSales(sales);
  // A market can have several distinct rounds. Roll up the display once while
  // retaining all round rows and source identities in the reference data.
  const markets = new Map<string, NonNullable<typeof salesSummary.markets>[number]>();
  for (const market of salesSummary.markets ?? []) {
    const previous = markets.get(market.marketLabel);
    if (!previous) { markets.set(market.marketLabel, { ...market }); continue; }
    for (const key of ["awaitingReturnCount", "totalSalesSatang", "confirmedSalesSatang", "pendingReviewSalesSatang", "adjustmentSatang",
      "trustedCount", "unresolvedCount", "soldOutCount", "priceIssueCount", "incompleteReturnIssueCount", "excludedFromSalesCount"] as const) {
      previous[key] = (previous[key] ?? 0) + (market[key] ?? 0);
    }
    previous.valueAuthoritative = previous.valueAuthoritative && market.valueAuthoritative;
  }
  salesSummary.markets = [...markets.values()];

  const verified = reportScope === "fruit" ? verifiedFruitRows(salesRows, sales.markets.flatMap(market => market.rows)) : undefined;
  const produceFinancial: NonNullable<MorningBriefReport["produceFinancial"]> = {};
  for (const section of PRODUCE_SECTIONS) {
    const summary = summarizeProduceFinancial(sales, houseStock, section, section === "fruit" ? verified : undefined);
    // A section with neither sales rows nor actual house stock has no page or heading.
    if (summary.markets.length > 0 || (summary.houseStockValueSatang ?? 0) !== 0
      || (houseStock.status === "available" && (houseStock.items ?? []).some((item) =>
        item.quantity > 0 && produceSectionOf(morningBriefProductIdentity(item.productName, item.unit).productName) === section))) {
      produceFinancial[section] = summary;
    }
  }

  return {
    ...(reportScope ? {
      reportScope,
      readiness: (() => {
        const local = morningBriefReadiness(produceRows, reportScope);
        const reasons = [...new Set([...(scopeReadiness?.reasons ?? []), ...local.reasons])];
        return { status: reasons.length ? "not_ready" as const : "ready" as const, reasons };
      })(),
      salesDetails: sales.markets.flatMap((market) => market.rows),
      sourceTransactions: produceRows.map((row) => ({ id: row.id, sessionId: row.session_id, accountabilityRoundId: row.accountability_round_id })),
    } : {}),
    businessDate,
    ...(reportScope === "fruit" ? { fruitRemittance: await loadFruitRemittance(supabase,businessDate,produceRows,roundMarkets,unassignedRows.length,qaRoundIds) } : {}),
    ...(verified ? { verifiedFruitReturns: [...verified.keys()].filter(row => produceSectionOf(row.productName) === "fruit")
      .map(row => ({ name: row.productName, unit: row.unit, quantity: row.goodReturnQuantity })) } : {}),
    ...(reportScope ? { documentTotals: documentTotals(produceRows) } : {}),
    ...(unassigned ? { unassigned } : {}),
    purchasePlanning: summarizePurchasePlanning(purchasePlanning),
    sales: salesSummary,
    fruitFinancial: produceFinancial.fruit,
    ...(reportScope === "fruit" ? { fruitCoverage: fruitCoverage(produceRows, produceFinancial, unassignedRows, summarizePurchasePlanning(purchasePlanning), roundMarkets) } : {}),
    produceFinancial,
    houseStock,
    whiteSheetStatus,
    produceReadiness: summarizeReadiness(produceRows.map((row) => ({ ...row,
      market_name: (row.accountability_round_id && roundMarkets.get(row.accountability_round_id)) || row.market_name }))),
    reconciliation,
  };
}

/** Both document kinds must share a non-legacy round; never join by market alone. */
export function morningBriefReadiness(
  rows: readonly Pick<Awaited<ReturnType<typeof fetchSalesProduceRows>>[number], "accountability_round_id" | "transaction_type">[],
  reportScope: MorningBriefScope,
): NonNullable<MorningBriefReport["readiness"]> {
  if (reportScope === "fruit") return { status: "ready", reasons: [] };
  const withdrawals = new Set<string>();
  const returns = new Set<string>();
  let unboundRound = false;
  for (const row of rows) {
    if (!row.accountability_round_id) {
      unboundRound = true;
      continue;
    }
    const kind = baseTransactionType(row.transaction_type);
    if (kind === "เบิก") withdrawals.add(row.accountability_round_id);
    if (kind === "คืน") returns.add(row.accountability_round_id);
  }
  const reasons: string[] = [];
  if (unboundRound) reasons.push("unbound_accountability_round");
  if (withdrawals.size === 0) reasons.push("missing_withdrawal");
  if (returns.size === 0) reasons.push("missing_good_return");
  if (withdrawals.size && returns.size && ![...withdrawals].some((id) => returns.has(id))) reasons.push("no_matching_accountability_round");
  if ([...new Set([...withdrawals, ...returns])].some((id) => !withdrawals.has(id) || !returns.has(id))) reasons.push("incomplete_known_round");
  return { status: reasons.length ? "not_ready" : "ready", reasons };
}

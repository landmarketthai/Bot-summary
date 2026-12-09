import { canonicalMarketLabel } from "@/lib/market";
import { isSoldOutByAbsentReturn, satangToBahtText, type SalesReport, type SalesIdentityRow } from "@/lib/sales/calculate";
import type { SalesValueStatus } from "@/lib/sales/calculate";
import { approvedCategoryFor, DICTIONARY_CATEGORY_NAME } from "@/lib/produce/product-code/category";
import { PRODUCT_CODE_ENTRIES } from "@/lib/produce/product-code/dictionary";
import { reviewedMatchingSpellingForUnit } from "@/lib/produce/approved-product-spellings";
import { canonicalProduceProductIdentity } from "@/lib/produce/product-vocabulary";
import type {
  PurchasePlanningReport,
  PurchaseStatus,
  PurchaseUncertaintyReason,
} from "@/lib/summary/purchase-planning";
import { produceSectionOf, type ProduceSection } from "@/lib/summary/produce-section";
import { stockCategoryFor } from "@/lib/summary/stock-categories";

const CATEGORY_BY_PRODUCT = new Map(
  PRODUCT_CODE_ENTRIES
    .filter((entry) => entry.enabled)
    .map((entry) => [entry.canonicalName, entry.category] as const),
);

export interface MorningBriefPurchaseItem {
  productName: string;
  originalProductName: string | null;
  category: string;
  unit: string;
  uncertaintyReasons: PurchaseUncertaintyReason[];
  /** ของดีชั่งคืนที่ยังอยู่ฝั่งตลาดและพร้อมขายต่อวันถัดไป */
  marketStockQuantity?: number;
  /** ของที่ยังอยู่บ้าน/คลังหลังเบิก; null เมื่อไม่มี snapshot ที่เชื่อถือได้ */
  houseStockQuantity?: number | null;
  /** marketStockQuantity + houseStockQuantity; null เมื่อฝั่งบ้านยังไม่ทราบ */
  totalRemainingQuantity?: number | null;
}

export interface MorningBriefPurchaseGroup {
  count: number;
  productNames: string[];
  items?: MorningBriefPurchaseItem[];
}

export type MorningBriefPurchasePlanning = Record<PurchaseStatus, MorningBriefPurchaseGroup>;

export function morningBriefProductIdentity(productName: string, unit: string): {
  productName: string;
  category: string;
} {
  const canonical = reviewedMatchingSpellingForUnit(productName, unit) ?? canonicalProduceProductIdentity(productName, unit);
  const section = produceSectionOf(canonical, unit);
  const approved = approvedCategoryFor(canonical);
  const category = approved
    ? DICTIONARY_CATEGORY_NAME[approved]
    : CATEGORY_BY_PRODUCT.get(canonical) ?? stockCategoryFor(canonical, unit);
  return {
    productName: canonical,
    // Special packs contain both fruit and vegetables; assign their explicit section.
    category: category === "รายการพิเศษ" && section !== "other"
      ? section === "fruit" ? "ผลไม้" : "ผัก"
      : category,
  };
}

/** Keep every classified item; LINE/PDF presentation decides display size. */
export function summarizePurchasePlanning(
  report: Pick<PurchasePlanningReport, "items">,
): MorningBriefPurchasePlanning {
  const empty = (): MorningBriefPurchaseGroup => ({ count: 0, productNames: [], items: [] });
  const summary: MorningBriefPurchasePlanning = {
    strong: empty(), surplus: empty(), reduce: empty(), unknown: empty(),
  };

  for (const item of report.items) {
    const group = summary[item.status];
    const identity = morningBriefProductIdentity(item.productName, item.unit);
    group.count += 1;
    group.productNames.push(identity.productName);
    group.items!.push({
      productName: identity.productName,
      originalProductName: identity.productName === item.productName ? null : item.productName,
      category: identity.category,
      unit: item.unit,
      uncertaintyReasons: [...item.uncertaintyReasons],
      marketStockQuantity: item.goodReturnQuantity,
      houseStockQuantity: item.houseStockQuantity,
      totalRemainingQuantity: item.nextDayGoodStockQuantity,
    });
  }

  return summary;
}

export interface MorningBriefSalesReviewItem {
  marketLabel: string;
  productName: string;
  unit: string;
  status: string;
  valueStatus: SalesValueStatus;
  reasons: string[];
  soldQuantity: number | null;
  enteredPriceSatang: number | null;
  centralPriceSatang: number | null;
  confirmedSalesSatang: number | null;
  pendingReviewSalesSatang: number | null;
  adjustmentSatang: number;
  returnEvidenceIncomplete: boolean;
}

export interface MorningBriefSalesMarket {
  awaitingReturnCount?: number;
  marketLabel: string;
  totalSalesSatang: number;
  confirmedSalesSatang: number;
  pendingReviewSalesSatang: number;
  adjustmentSatang: number;
  valueAuthoritative: boolean;
  trustedCount: number;
  unresolvedCount: number;
  soldOutCount: number;
  priceIssueCount: number;
  incompleteReturnIssueCount: number;
  excludedFromSalesCount: number;
}

export interface MorningBriefSales {
  awaitingReturnCount?: number;
  totalSalesSatang: number;
  confirmedSalesSatang: number;
  pendingReviewSalesSatang: number;
  adjustmentSatang: number;
  valueAuthoritative: boolean;
  trustedCount: number;
  unresolvedCount: number;
  soldOutCount: number;
  priceConflictCount: number;
  priceConflictMarketCount: number;
  priceIssueCount: number;
  incompleteReturnIssueCount: number;
  excludedFromSalesCount: number;
  /** true when the daily sales report contains the dedicated พาซิโอ้ผัก market. */
  vegetableMarketDataPresent?: boolean;
  reviewItems?: MorningBriefSalesReviewItem[];
  markets?: MorningBriefSalesMarket[];
}

/** Read headline facts from SalesReport; never recalculate sales or sold-out rules. */
export function summarizeSales(report: SalesReport): MorningBriefSales {
  let soldOutCount = 0;
  let priceConflictCount = 0;
  const conflictMarkets = new Set<string>();
  const rows = report.markets.flatMap((market) => market.rows);

  const hasPriceIssue = (reasons: readonly string[]) =>
    reasons.includes("central_price_conflict") || reasons.includes("missing_central_price") || reasons.includes("return_price_mismatch");
  const hasReturnIssue = (row: (typeof rows)[number]) =>
    row.reasons.includes("missing_return_evidence") || row.reasons.includes("product_return_absent") || Boolean(row.returnEvidenceIncomplete);

  for (const market of report.markets) {
    for (const row of market.rows) {
      if (isSoldOutByAbsentReturn(row)) soldOutCount += 1;
      if (row.reasons.includes("central_price_conflict")) {
        priceConflictCount += 1;
        conflictMarkets.add(row.marketKey);
      }
    }
  }

  return {
    awaitingReturnCount: rows.filter((row) => row.reasons.includes("missing_return_evidence")).length,
    totalSalesSatang: report.allMarkets.totalSalesSatang,
    confirmedSalesSatang: report.allMarkets.expectedSalesSatang,
    pendingReviewSalesSatang: report.allMarkets.pendingReviewSalesSatang,
    adjustmentSatang: report.allMarkets.adjustmentSatang,
    valueAuthoritative: report.allMarkets.valueAuthoritative,
    trustedCount: report.allMarkets.trustedRowCount,
    unresolvedCount: report.allMarkets.valueBlockedRowCount + report.allMarkets.quantityBlockedRowCount,
    soldOutCount,
    priceConflictCount,
    priceConflictMarketCount: conflictMarkets.size,
    priceIssueCount: rows.filter((row) => hasPriceIssue(row.reasons)).length,
    incompleteReturnIssueCount: rows.filter(hasReturnIssue).length,
    excludedFromSalesCount: rows.filter((row) => row.valueStatus === "UNAVAILABLE").length,
    vegetableMarketDataPresent: report.markets.some(
      (market) => canonicalMarketLabel(market.marketLabel) === "พาซิโอ้ผัก",
    ),
    markets: report.markets.map((market) => ({
      awaitingReturnCount: market.rows.filter((row) => row.reasons.includes("missing_return_evidence")).length,
      marketLabel: market.marketLabel,
      totalSalesSatang: market.total.totalSalesSatang,
      confirmedSalesSatang: market.total.expectedSalesSatang,
      pendingReviewSalesSatang: market.total.pendingReviewSalesSatang,
      adjustmentSatang: market.total.adjustmentSatang,
      valueAuthoritative: market.total.valueAuthoritative,
      trustedCount: market.total.trustedRowCount,
      unresolvedCount: market.total.valueBlockedRowCount + market.total.quantityBlockedRowCount,
      soldOutCount: market.rows.filter(isSoldOutByAbsentReturn).length,
      priceIssueCount: market.rows.filter((row) => hasPriceIssue(row.reasons)).length,
      incompleteReturnIssueCount: market.rows.filter(hasReturnIssue).length,
      excludedFromSalesCount: market.rows.filter((row) => row.valueStatus === "UNAVAILABLE").length,
    })),
    reviewItems: rows.filter((row) => row.status !== "TRUSTED" || row.returnEvidenceIncomplete).map((row) => ({
      marketLabel: row.marketLabel,
      productName: morningBriefProductIdentity(row.productName, row.unit).productName,
      unit: row.unit,
      status: row.status,
      valueStatus: row.valueStatus,
      reasons: [...row.reasons],
      soldQuantity: row.soldQuantity,
      enteredPriceSatang: row.enteredPriceSatang,
      centralPriceSatang: row.centralPriceSatang,
      confirmedSalesSatang: row.expectedSalesSatang,
      pendingReviewSalesSatang: row.pendingReviewSalesSatang,
      adjustmentSatang: row.adjustmentSatang,
      returnEvidenceIncomplete: Boolean(row.returnEvidenceIncomplete),
    })),
  };
}

export interface MorningBriefHouseStockItem {
  productName: string;
  category: string;
  unit: string;
  quantity: number;
  unitPriceSatang: number;
  valueSatang: number;
}

export type MorningBriefHouseStock =
  | { status: "available"; groupCount: number; totalValueSatang: number; items?: MorningBriefHouseStockItem[] }
  | { status: "missing" }
  | { status: "unavailable" };

export interface MorningBriefReconciliationRow {
  market: string;
  submittedTransferBaht: number | null;
  checkedSlipBaht: number | null;
  differenceBaht: number | null;
  status: "matched" | "transfer_short" | "transfer_over" | "pending_review" | "missing_data";
}

export type MorningBriefReconciliation =
  | {
      status: "available";
      submittedTransferBaht: number;
      checkedSlipBaht: number;
      differenceBaht: number;
      needsReviewCount: number;
      rows: MorningBriefReconciliationRow[];
    }
  | { status: "missing" }
  | { status: "unavailable" };

export interface MorningBriefFruitMarketSummary {
  verifiedCount?: number;
  pendingReviewSalesSatang?: number;
  unavailableCount?: number;
  awaitingReturnCount?: number;
  marketLabel: string;
  withdrawalValueSatang: number;
  salesValueSatang: number;
  goodReturnValueSatang: number;
}

export interface MorningBriefFruitFinancialSummary {
  pendingReviewSalesSatang?: number;
  unavailableCount?: number;
  awaitingReturnCount?: number;
  withdrawalValueSatang: number;
  salesValueSatang: number;
  goodReturnValueSatang: number;
  houseStockValueSatang: number | null;
  readyValueSatang: number | null;
  markets: MorningBriefFruitMarketSummary[];
}

/** Observed evidence only: both messages existing never proves a market is complete. */
export interface MorningBriefProduceReadiness {
  transactionCount: number;
  markets: {
    marketLabel: string;
    hasWithdrawal: boolean;
    hasReturn: boolean;
  }[];
}

export type MorningBriefWhiteSheetStatus = "entered" | "missing" | "unavailable";
export type MorningBriefScope = "fruit" | "vegetable";

export interface MorningBriefReport {
  marketPdf?: import("./morning-market-pdf-data").MorningMarketPdfData;
  /** Recorded document totals for assigned scope only, not sales confirmation. */
  documentTotals?: ReturnType<typeof import("./fruit-coverage").documentTotals>;
  reconciliationDocumentTotals?: MorningBriefReport["documentTotals"];
  returnAdjustment?: import("@/lib/produce/reviewed-vegetable-documents").ReviewedReturnAdjustment;
  /** Read-only raw source coverage for fruit-market reports. */
  fruitRemittance?: import("./fruit-remittance").FruitRemittance;
  fruitCoverage?: ReturnType<typeof import("./fruit-coverage").fruitCoverage>;
  /** Fruit/authorized combined context only; outside both assigned totals. */
  unassigned?: {
    transactionCount: number;
    reasons: Record<string, number>;
    confirmedSalesSatang: number;
    pendingReviewSalesSatang: number;
    withdrawalValueSatang: number | null;
    unavailableCount: number;
    sourceTransactions: { id: string | null; sessionId: string | null; accountabilityRoundId: string | null }[];
  };
  reportScope?: MorningBriefScope;
  /** Original calculator rows, including round identity and damage, without recomputing money. */
  salesDetails?: SalesIdentityRow[];
  verifiedFruitReturns?: { name: string; unit: string; quantity: number }[];
  sourceTransactions?: { id: string | null; sessionId: string | null; accountabilityRoundId: string | null }[];
  readiness?: { status: "ready" | "not_ready"; reasons: string[] };
  businessDate: string;
  purchasePlanning: MorningBriefPurchasePlanning;
  sales: MorningBriefSales;
  houseStock: MorningBriefHouseStock;
  whiteSheetStatus?: MorningBriefWhiteSheetStatus;
  produceReadiness?: MorningBriefProduceReadiness;
  fruitFinancial?: MorningBriefFruitFinancialSummary;
  /** Only populated sections; each total includes exclusively that section. */
  produceFinancial?: Partial<Record<ProduceSection, MorningBriefFruitFinancialSummary>>;
  reconciliation?: MorningBriefReconciliation;
}

export function documentNetLine(report:MorningBriefReport):string|null {
  // Keep a fruit-only cover separate from outside/unassigned market evidence.
  if(report.reportScope==="fruit" && (report.fruitCoverage?.outside.count || report.fruitCoverage?.unassigned.count))return null;
  const total=report.reconciliationDocumentTotals ?? report.documentTotals;
  if(!total?.count)return null;
  if(total.netSatang==null)return "ยอดตามเอกสารเบิก–คืน: ยังสรุปไม่ได้ (มูลค่าหรือประเภทไม่ครบ)";
  const adjustment = report.returnAdjustment;
  if (adjustment) return `ยอดกระทบยอดเบิก–คืน–คืนเสีย ${satangToBahtText(total.netSatang)} บาท · ${adjustment.productName} คืนจริง ${adjustment.recordedQuantity} ${adjustment.unit} ใช้ ${adjustment.appliedQuantity} ${adjustment.unit} แยกส่วนเกิน ${adjustment.excludedQuantity} ${adjustment.unit}`;
  return `ยอดตามเอกสารเบิก–คืน–คืนเสีย ${satangToBahtText(total.netSatang)} บาท (ไม่ใช่ยอดขายยืนยันแล้ว)`;
}
/** Review evidence appears once in Fruit/authorized combined context, outside assigned totals. */
export function fruitCoverageNeedsReview(report: MorningBriefReport): boolean {
  const c = report.fruitCoverage;
  return Boolean(report.unassigned?.transactionCount || (c && (
    c.outside.count || c.all.unknown || c.unassigned.count || c.withdrawalDeltaSatang || c.returnDeltaSatang
    || c.stockDifferences.length || c.duplicateStockKeys || c.invalidStockRows
  )));
}

export function fruitCoverageLines(report: MorningBriefReport): string[] {
  const c = report.fruitCoverage;
  if (report.reportScope !== "fruit" || !c || (!c.all.count && !c.unassigned.count)) return [];
  const money = (s: number) => satangToBahtText(s);
  const lines = [
    `ตรวจยอดตามข้อมูลดิบ: ${c.all.count} รายการในตลาดผลไม้`,
    `เบิกรวม ${money(c.all.withdrawalSatang)} บาท / ชั่งคืน ${money(c.all.returnSatang)} บาท / คืนเสีย ${money(c.all.damageSatang)} บาท`,
  ];
  if(c.outside.count) lines.push(`ไม่รวมในยอดเฉพาะผลไม้ ${c.outside.count} รายการ: เบิก ${money(c.outside.withdrawalSatang)} บาท / คืน ${money(c.outside.returnSatang)} บาท / คืนเสีย ${money(c.outside.damageSatang)} บาท (รายละเอียดท้าย PDF)`);
  if(c.withdrawalDeltaSatang || c.returnDeltaSatang) lines.push(`ตรวจส่วนต่างยอดรายงานกับข้อมูลดิบ: เบิก ${money(c.withdrawalDeltaSatang)} บาท / คืน ${money(c.returnDeltaSatang)} บาท (รวมผลปัดเศษ)`);
  if(c.unassigned.count) lines.push(`รอตรวจขอบเขตตลาด ${c.unassigned.count} รายการ (ไม่รวมยอดข้างต้น): เบิก ${money(c.unassigned.withdrawalSatang)} บาท / คืน ${money(c.unassigned.returnSatang)} บาท / คืนเสีย ${money(c.unassigned.damageSatang)} บาท`);
  if(c.unassigned.unknown) lines.push(`ข้อมูลรอตรวจขอบเขตมี ${c.unassigned.unknown} รายการที่มูลค่าหรือประเภทไม่ครบ`);
  if(c.stockDifferences.length || c.duplicateStockKeys || c.invalidStockRows) lines.push(`ตรวจยอดคงเหลือ: ต่างจากต้นทาง ${c.stockDifferences.length} รายการ / ชื่อหน่วยซ้ำ ${c.duplicateStockKeys} รายการ / ข้อมูลจำนวนไม่ครบ ${c.invalidStockRows} รายการ`);
  if(c.all.unknown) lines.push(`พบ ${c.all.unknown} รายการที่มูลค่าหรือประเภทไม่ครบ ยอดดิบแสดงเฉพาะส่วนที่คำนวณได้`);
  return lines;
}

export function morningBriefUnassignedLines(report: MorningBriefReport): string[] {
  const review = report.unassigned;
  if (report.reportScope === "vegetable" || !review?.transactionCount) return [];
  return [
    `⚠️ ยังไม่จัดขอบเขต ${review.transactionCount} รายการ`,
    "ไม่รวมในยอดผลไม้หรือผัก",
    `ยอดตามหลักฐาน ${satangToBahtText(review.confirmedSalesSatang)} บาท`,
    `ยอดรอตรวจ ${satangToBahtText(review.pendingReviewSalesSatang)} บาท`,
    `มูลค่าเบิกที่บันทึก ${review.withdrawalValueSatang == null ? "ยังคำนวณไม่ได้" : `${satangToBahtText(review.withdrawalValueSatang)} บาท`}`,
    `ยังคำนวณยอดขายไม่ได้ ${review.unavailableCount} รายการ`,
    ...(review.unavailableCount ? ["ยอดรวมส่วนนี้ยังสรุปไม่ได้"] : []),
    "โปรดตรวจตลาด ผู้ขาย รอบ และวันที่ก่อนจัดขอบเขต",
    "แสดงครั้งเดียวในรายงานผลไม้ ห้ามบวกซ้ำกับยอดที่จัดขอบเขตภายหลัง",
  ];
}

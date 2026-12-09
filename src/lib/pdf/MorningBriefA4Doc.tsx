import React from "react";
import { MorningMarketDoc } from "./MorningMarketDoc";
import { FruitRemittanceDoc } from "./FruitRemittanceDoc";
import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { formatThaiDate } from "@/lib/date";
import { morningBriefProductIdentity, morningBriefUnassignedLines, fruitCoverageLines, fruitCoverageNeedsReview, documentNetLine, type MorningBriefReport, type MorningBriefFruitFinancialSummary } from "@/lib/summary/morning-brief";
import { PRODUCE_SECTIONS, PRODUCE_SECTION_LABEL, produceSectionOf } from "@/lib/summary/produce-section";

function bahtFromSatang(satang: number): string {
  return (satang / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function qty(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

function thaiNumericDate(businessDate: string): string {
  const [year, month, day] = businessDate.split("-").map(Number);
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year + 543}`;
}

const S = StyleSheet.create({
  page: {
    fontFamily: "SarabunPDF",
    fontSize: 20,
    paddingTop: 22,
    paddingBottom: 42,
    paddingHorizontal: 24,
    color: "#111827",
  },
  header: { marginBottom: 8 },
  title: { fontSize: 26, fontWeight: "bold" },
  subtitle: { fontSize: 20, color: "#6B7280", marginTop: 2 },
  kpiGrid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -2, marginBottom: 5, alignItems: "stretch" },
  kpi: { width: "50%", paddingHorizontal: 2, marginBottom: 4 },
  kpiBox: { borderWidth: 0.9, borderColor: "#C7C9CE", padding: 8, minHeight: 90, borderRadius: 3, justifyContent: "space-between" },
  kpiContent: { flexDirection: "column", justifyContent: "flex-end", alignItems: "flex-end" },
  kpiSales: { backgroundColor: "#FFF0BF", borderColor: "#D7AC3D" },
  kpiWithdrawal: { backgroundColor: "#DFEDFA", borderColor: "#6EACD5" },
  kpiReturn: { backgroundColor: "#DDF2DC", borderColor: "#6CAD76" },
  kpiHouse: { backgroundColor: "#FFE7C4", borderColor: "#E8AD65" },
  kpiReady: { backgroundColor: "#E6E4F7", borderColor: "#9E98D4" },
  kpiUnknownValue: { fontSize: 20, fontWeight: "bold", color: "#92400E", textAlign: "right", marginTop: 3 },
  stockWarning: { backgroundColor: "#FFF8E8", borderLeftWidth: 2, borderLeftColor: "#D09A39", padding: 5, marginTop: 4 },
  kpiLabel: { fontSize: 20, lineHeight: 1.25, color: "#374151" },
  kpiValue: { fontSize: 24, fontWeight: "bold", textAlign: "right" },
  kpiUnit: { fontSize: 20, color: "#6B7280", textAlign: "right", marginTop: 1 },
  financialCategory: { marginTop: 10 },
  financialCategoryTitle: { fontSize: 20, fontWeight: "bold", marginBottom: 5, backgroundColor: "#E9EFF7", borderLeftWidth: 4, borderLeftColor: "#477FA8", paddingVertical: 3, paddingHorizontal: 6 },
  summaryTitle: { fontSize: 26, fontWeight: "bold" },
  dailyOverview: {
    borderWidth: 1, borderColor: "#D6A84B", borderRadius: 4,
    backgroundColor: "#FFF9E9", padding: 9, marginBottom: 8,
  },
  dailyOverviewTitle: { fontSize: 20, fontWeight: "bold", color: "#704C15" },
  dailyOverviewTotal: { fontSize: 36, fontWeight: "bold", color: "#111827", marginTop: 2 },
  dailyOverviewDetails: { fontSize: 20, marginTop: 4, color: "#374151" },
  dailyOverviewWarning: { fontSize: 20, marginTop: 4, color: "#92400E" },
  emptyPreviewTag: { backgroundColor: "#F1E7FB", borderWidth: 0.7, borderColor: "#9A76BE", padding: 7, marginBottom: 10 },
  emptyPreviewText: { fontSize: 20, fontWeight: "bold", color: "#6A437F" },
  emptyHeader: { marginBottom: 17, borderBottomWidth: 1.2, borderBottomColor: "#CBD5E1", paddingBottom: 11 },
  emptyHeaderKicker: { fontSize: 20, fontWeight: "bold", color: "#477FA8", marginBottom: 4 },
  emptyHeaderTitle: { fontSize: 20.5, fontWeight: "bold" },
  emptyHeaderSubtitle: { fontSize: 20, color: "#6B7280", marginTop: 5 },
  emptyHero: { backgroundColor: "#FFF7E7", borderWidth: 1, borderColor: "#D6A84B",
    borderRadius: 6, paddingVertical: 17, paddingHorizontal: 16, marginBottom: 19 },
  emptyHeroLabel: { fontSize: 20, fontWeight: "bold", color: "#946217", marginBottom: 6 },
  emptyHeroTitle: { fontSize: 20, lineHeight: 1.35, fontWeight: "bold", color: "#5B4018", marginBottom: 8 },
  emptyHeroDescription: { fontSize: 20, lineHeight: 1.45, color: "#74552B" },
  emptySectionTitle: { fontSize: 20, fontWeight: "bold", marginBottom: 8 },
  emptyCardRow: { flexDirection: "row", marginHorizontal: -4, marginBottom: 8 },
  emptyCardOuter: { width: "50%", paddingHorizontal: 4 },
  emptyCard: { borderWidth: 0.8, borderColor: "#D7DEE7", backgroundColor: "#F8FAFC",
    borderRadius: 5, padding: 12, minHeight: 102, justifyContent: "space-between" },
  emptyCardTitle: { fontSize: 20, fontWeight: "bold", color: "#35455A" },
  emptyCardValue: { fontSize: 20, fontWeight: "bold", color: "#946217", marginTop: 6 },
  emptyCardValueAvailable: { fontSize: 20, fontWeight: "bold", color: "#326A48", marginTop: 6 },
  emptyCardValueUnavailable: { fontSize: 20, fontWeight: "bold", color: "#6B7280", marginTop: 6 },
  emptyCardNote: { fontSize: 20, color: "#6B7280", marginTop: 5 },
  emptyNotice: { backgroundColor: "#EDF4FB", borderLeftWidth: 3, borderLeftColor: "#477FA8",
    marginTop: 13, paddingVertical: 12, paddingHorizontal: 13 },
  emptyNoticeTitle: { fontSize: 20, fontWeight: "bold", marginBottom: 5, color: "#254F75" },
  emptyNoticeText: { fontSize: 20, lineHeight: 1.45, color: "#374151" },

  coverSectionTitle: { fontSize: 22, fontWeight: "bold", marginTop: 7, marginBottom: 4 },
  coverCategory: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 5, paddingHorizontal: 8, borderBottomWidth: 0.6, borderBottomColor: "#DEE3E9" },
  coverCategoryName: { fontSize: 20 },
  coverCategoryValue: { fontSize: 20, fontWeight: "bold" },
  coverMarketHeader: { flexDirection: "row", paddingVertical: 5, paddingHorizontal: 8, backgroundColor: "#E9EFF7" },
  coverMarketRow: { flexDirection: "row", paddingVertical: 4, paddingHorizontal: 8, borderBottomWidth: 0.6, borderBottomColor: "#DEE3E9" },
  coverMarketName: { width: "65%", fontSize: 20 },
  coverMarketAmount: { width: "35%", fontSize: 20, textAlign: "right" },
  explanation: {
    borderLeftWidth: 2.5,
    borderLeftColor: "#777B80",
    backgroundColor: "#F8F8F7",
    paddingVertical: 7,
    paddingHorizontal: 8,
    marginBottom: 9,
  },
  explanationTitle: { fontWeight: "bold", fontSize: 22, marginBottom: 2 },
  explanationText: { fontSize: 20, lineHeight: 1.35 },
  sectionTitle: {
    fontSize: 20,
    fontWeight: "bold",
    borderTopWidth: 0.7,
    borderTopColor: "#B6BAC0",
    paddingTop: 6,
    marginBottom: 4,
  },
  table: { borderLeftWidth: 0.6, borderTopWidth: 0.6, borderColor: "#B6BAC0" },
  tr: { flexDirection: "row" },
  cell: {
    borderRightWidth: 0.6,
    borderBottomWidth: 0.6,
    borderColor: "#B6BAC0",
    paddingVertical: 3.8,
    paddingHorizontal: 5,
  },
  th: { fontWeight: "bold", fontSize: 20, backgroundColor: "#E8E8E8" },
  totalRow: { backgroundColor: "#E8E8E8", fontWeight: "bold" },
  marketTitle: {
    fontSize: 20,
    fontWeight: "bold",
    borderTopWidth: 0.7,
    borderTopColor: "#B6BAC0",
    paddingTop: 5,
    marginBottom: 4,
  },
  marketCell: {
    borderRightWidth: 0.6,
    borderBottomWidth: 0.6,
    borderColor: "#CBD5E1",
    paddingVertical: 4,
    paddingHorizontal: 5,
    fontSize: 20,
    textAlign: "center",
  },
  marketHeader: { fontWeight: "bold", fontSize: 20 },
  marketName: { backgroundColor: "#F4F5F7" },
  marketWithdrawal: { backgroundColor: "#E5F0FD" },
  marketSales: { backgroundColor: "#F8F0CD" },
  marketReturn: { backgroundColor: "#E4F2E1" },
  marketTotal: { fontWeight: "bold", fontSize: 20 },
  // Row padding leaves Thai tone marks clear without reserving blank space.
  matrixCell: { paddingVertical: 4, paddingHorizontal: 4, fontSize: 20 },
  stockUnit: { fontSize: 20, color: "#4B5563" },
  matrixName: { backgroundColor: "#FFFFFF" },
  matrixAlternate: { backgroundColor: "#F4F7F4" },
  matrixTotal: { backgroundColor: "#DCEBD5" },
  matrixMarket: { backgroundColor: "#D9E7EC" },
  matrixHouse: { backgroundColor: "#FFF0C9" },
  matrixMarketText: { color: "#D92D20" },
  center: { textAlign: "center" },
  right: { textAlign: "right" },
  noteBox: { borderWidth: 0.7, borderColor: "#8E9298", padding: 5, marginTop: 5 },
  note: { fontSize: 20, color: "#4B5563" },
  stockHeader: {
    borderBottomWidth: 1.4,
    borderBottomColor: "#111827",
    paddingBottom: 2,
    marginBottom: 2,
  },
  footer: {
    position: "absolute",
    bottom: 10,
    left: 24,
    right: 24,
    flexDirection: "row",
    justifyContent: "space-between",
    fontSize: 20,
    color: "#6B7280",
  },
});

const thaiWords = new Intl.Segmenter("th", { granularity: "word" });
function TableLabel({ children }: { children: string }) {
  // Near-zero-width spaces give textkit word boundaries without its inserted hyphens.
  return <>{children.split(/(\s+)/).map((word, index) => word.length > 24 && /\p{Script=Thai}/u.test(word)
    ? Array.from(thaiWords.segment(word), ({ segment }, part) => <React.Fragment key={`${index}-${part}`}>
        {part > 0 ? <Text style={{ fontSize: 0.01 }}> </Text> : null}{segment}
      </React.Fragment>)
    : word)}</>;
}

function MarketCell({
  width,
  children,
  tone,
  header = false,
  total = false,
}: {
  width: string;
  children?: React.ReactNode;
  tone: "name" | "withdrawal" | "sales" | "return";
  header?: boolean;
  total?: boolean;
}) {
  const toneStyle = tone === "withdrawal"
    ? S.marketWithdrawal
    : tone === "sales"
      ? S.marketSales
      : tone === "return"
        ? S.marketReturn
        : S.marketName;
  return <View style={[S.marketCell, toneStyle, header ? S.marketHeader : {}, total ? S.marketTotal : {}, { width }]}>
    <Text style={header || tone === "name" ? S.center : S.right}>
      {tone === "name" && typeof children === "string" ? <TableLabel>{children}</TableLabel> : children}
    </Text>
  </View>;
}

function MatrixCell({
  width,
  children,
  header = false,
  tone = "name",
  right = false,
  center = false,
  alternate = false,
}: {
  width: string;
  children?: React.ReactNode;
  header?: boolean;
  tone?: "name" | "total" | "market" | "house";
  right?: boolean;
  center?: boolean;
  alternate?: boolean;
}) {
  const toneStyle = tone === "total"
    ? S.matrixTotal
    : tone === "market"
      ? S.matrixMarket
      : tone === "house"
        ? S.matrixHouse
        : S.matrixName;

  return <View style={[S.cell, S.matrixCell, header ? S.th : {}, toneStyle, alternate && tone === "name" ? S.matrixAlternate : {}, { width }]}>
    <Text style={[
      right ? S.right : center ? S.center : {},
      tone === "market" && !header ? S.matrixMarketText : {},
    ]}>{children}</Text>
  </View>;
}

const STOCK_CATEGORIES = ["ผลไม้", "ผัก", "อื่นๆ"] as const;
type StockPageCategory = typeof STOCK_CATEGORIES[number];

type StockMatrixItem = {
  productName: string;
  originalProductName?: string | null;
  category: string;
  unit: string;
  houseStockQuantity: number | null;
  marketStockQuantity: number | null;
  totalRemainingQuantity: number | null;
};

function stockCategory(item: StockMatrixItem): StockPageCategory {
  const identity = morningBriefProductIdentity(item.productName, item.unit);
  return PRODUCE_SECTION_LABEL[produceSectionOf(identity.productName, item.unit)] as StockPageCategory;
}

function stockMatrixKey(productName: string, unit: string): string {
  return `${productName}\u0000${displayUnit(unit)}`;
}

function stockMatrixItems(report: MorningBriefReport, fruitDaily = false): StockMatrixItem[] {
  const byKey = new Map<string, StockMatrixItem>();

  for (const item of (["strong", "surplus", "reduce", "unknown"] as const)
    .flatMap((status) => report.purchasePlanning[status].items ?? [])) {
    byKey.set(stockMatrixKey(item.productName, item.unit), {
      productName: item.productName,
      originalProductName: item.originalProductName,
      category: item.category,
      unit: item.unit,
      houseStockQuantity: item.houseStockQuantity ?? null,
      marketStockQuantity: item.marketStockQuantity ?? null,
      totalRemainingQuantity: item.totalRemainingQuantity ?? null,
    });
  }

  if (fruitDaily && report.fruitCoverage && report.verifiedFruitReturns) {
    const returned = new Map<string, number>();
    for (const item of report.verifiedFruitReturns) {
      const key = stockMatrixKey(item.name, item.unit);
      if (!byKey.has(key)) byKey.set(key, { productName: item.name, unit: item.unit, category: "ผลไม้",
        marketStockQuantity: null, houseStockQuantity: null, totalRemainingQuantity: null });
      returned.set(key, (returned.get(key) ?? 0) + Math.round(item.quantity * 1000));
    }
    for (const [key, item] of byKey) {
      const milli = returned.get(key);
      item.marketStockQuantity = milli == null ? null : milli / 1000;
      item.totalRemainingQuantity = milli == null || item.houseStockQuantity == null ? null
        : (milli + Math.round(item.houseStockQuantity * 1000)) / 1000;
    }
  }

  if (report.houseStock.status === "available") {
    // House groups are split by unit price, so one product can arrive as
    // several groups. Sum them (in milli-units) before filling the matrix.
    const houseMilliByKey = new Map<string, number>();
    for (const item of report.houseStock.items ?? []) {
      const key = stockMatrixKey(item.productName, item.unit);
      houseMilliByKey.set(key, (houseMilliByKey.get(key) ?? 0) + Math.round(item.quantity * 1000));
      if (!byKey.has(key)) {
        byKey.set(key, {
          productName: item.productName,
          category: item.category,
          unit: item.unit,
          houseStockQuantity: null,
          marketStockQuantity: fruitDaily ? null : 0,
          totalRemainingQuantity: null,
        });
      }
    }
    for (const [key, milli] of houseMilliByKey) {
      const row = byKey.get(key)!;
      if (row.houseStockQuantity != null) continue;
      row.houseStockQuantity = milli / 1000;
      row.totalRemainingQuantity = row.marketStockQuantity == null ? null : (milli + Math.round(row.marketStockQuantity * 1000)) / 1000;
    }
  }

  return [...byKey.values()];
}

function stockQuantity(value: number | null | undefined): string {
  if (value == null) return "-";
  return qty(value);
}

function displayUnit(unit: string): string {
  return unit === "โล" ? "กก." : unit || "ไม่ระบุหน่วย";
}

function StockMatrix({ items, startIndex }: { items: ReturnType<typeof stockMatrixItems>; startIndex: number }) {
  const totals = Array.from(new Set(items.map((item) => displayUnit(item.unit)))).map((unit) => {
      // โล and กก. are one unit; never print two partial "รวม (กก.)" rows.
      const unitItems = items.filter((item) => displayUnit(item.unit) === unit);
      const houseKnown = unitItems.every((item) => item.houseStockQuantity != null);
      const sum = (key: "houseStockQuantity" | "marketStockQuantity" | "totalRemainingQuantity") =>
        unitItems.every((item) => item[key] != null)
          ? qty(unitItems.reduce((total, item) => total + item[key]!, 0))
          : "-";
      return <View style={S.tr} key={`total-${unit}`} wrap={false}>
        <MatrixCell width="40%" tone="total" center>{`รวม (${unit})`}</MatrixCell>
        <MatrixCell width="20%" tone="total" right>{houseKnown ? sum("houseStockQuantity") : "-"}</MatrixCell>
        <MatrixCell width="20%" tone="total" right>{sum("marketStockQuantity")}</MatrixCell>
        <MatrixCell width="20%" tone="total" right>{houseKnown ? sum("totalRemainingQuantity") : "-"}</MatrixCell>
      </View>;
    });
  return <View style={S.table}>
    {items.map((item, index) => {
      const unitLabel = displayUnit(item.unit) || "ไม่ระบุหน่วย";
      const row = <View style={S.tr} key={`${item.productName}-${item.unit}-${index}`} wrap={false}>
        <MatrixCell width="40%" center alternate={index % 2 === 1}>
          <TableLabel>{`${startIndex + index + 1}. ${item.productName}`}</TableLabel> <Text style={S.stockUnit}>{`(${unitLabel})`}</Text>
        </MatrixCell>
        <MatrixCell width="20%" tone="house" right>{stockQuantity(item.houseStockQuantity)}</MatrixCell>
        <MatrixCell width="20%" tone="market" right>{stockQuantity(item.marketStockQuantity)}</MatrixCell>
        <MatrixCell width="20%" tone="total" right>{stockQuantity(item.totalRemainingQuantity)}</MatrixCell>
      </View>;
      // Measure the complete final row and unit totals together instead of guessing 35 pt.
      return index === items.length - 1
        ? <View key="last-row-and-totals" wrap={false}>{row}{totals}</View> : row;
    })}
  </View>;
}

function EmptyEvidenceCard({ title, status, note }: {
  title: string;
  status: "available" | "missing" | "unavailable";
  note: string;
}) {
  const label = status === "available" ? "มีข้อมูลแล้ว"
    : status === "unavailable" ? "ตรวจสอบไม่ได้ขณะนี้" : "ยังไม่มีข้อมูล";
  const valueStyle = status === "available" ? S.emptyCardValueAvailable
    : status === "unavailable" ? S.emptyCardValueUnavailable : S.emptyCardValue;
  return <View style={S.emptyCardOuter}>
    <View style={S.emptyCard} wrap={false}>
      <Text style={S.emptyCardTitle}>{title}</Text>
      <Text style={valueStyle}>{label}</Text>
      <Text style={S.emptyCardNote}>{note}</Text>
    </View>
  </View>;
}

function DataFooter({ generatedText, compact = false }: { generatedText: string; compact?: boolean }) {
  return <View style={compact ? [S.footer, F.footer] : S.footer} fixed>
    <Text>สร้างเมื่อ {generatedText}</Text>
    <Text render={({ pageNumber, totalPages }) => `หน้า ${pageNumber}/${totalPages}`} />
  </View>;
}

function MarketReadiness({ report }: { report: MorningBriefReport }) {
  if (!report.produceReadiness) return null;
  const markets = report.produceReadiness.markets;
  const flagged = markets.filter((market) => {
    const sales = report.sales.markets?.find(row => row.marketLabel === market.marketLabel);
    return !market.hasWithdrawal || !market.hasReturn || (sales && (sales.pendingReviewSalesSatang !== 0
      || sales.unresolvedCount > 0 || sales.excludedFromSalesCount > 0 || sales.priceIssueCount > 0
      || sales.incompleteReturnIssueCount > 0 || (sales.awaitingReturnCount ?? 0) > 0
      || sales.valueAuthoritative === false));
  });
  return <View style={{ marginBottom: 9 }}>
    <Text style={S.explanationTitle} minPresenceAhead={30}>สถานะข้อมูลตามตลาด (ยังไม่ยืนยันความครบทุกตลาด)</Text>
    {markets.length === 0 ? <Text style={S.explanationText}>ยังไม่มีข้อมูลเบิก–ชั่งคืน</Text> : <Text style={S.explanationText}>
      พบ {markets.length} ตลาด • มีเบิก {markets.filter(market => market.hasWithdrawal).length} ตลาด • มีชั่งคืน {markets.filter(market => market.hasReturn).length} ตลาด • พบทั้งสองประเภท {markets.filter(market => market.hasWithdrawal && market.hasReturn).length} ตลาด
    </Text>}
    {flagged.map(market => {
      const sales = report.sales.markets?.find(row => row.marketLabel === market.marketLabel);
      return <Text key={market.marketLabel} style={S.dailyOverviewWarning} wrap={false}>
        <TableLabel>{market.marketLabel}</TableLabel>: {market.hasWithdrawal ? "เบิกมี" : "ไม่พบเบิก"} / {market.hasReturn ? "ชั่งคืนมี" : "ไม่พบชั่งคืน"}
        {sales?.pendingReviewSalesSatang ? ` • ยอดรอตรวจ ${bahtFromSatang(sales.pendingReviewSalesSatang)} บาท` : ""}
        {sales?.unresolvedCount ? ` • รายการยังไม่ยืนยัน ${sales.unresolvedCount}` : ""}
        {sales?.excludedFromSalesCount ? ` • ยังไม่คำนวณ ${sales.excludedFromSalesCount} รายการ` : ""}
        {sales?.priceIssueCount ? ` • ประเด็นราคา ${sales.priceIssueCount} รายการ` : ""}
        {sales?.incompleteReturnIssueCount ? ` • ปัญหาชั่งคืน ${sales.incompleteReturnIssueCount} รายการ` : ""}
        {sales?.awaitingReturnCount ? ` • รอชั่งคืน ${sales.awaitingReturnCount} รายการ` : ""}
        {sales?.valueAuthoritative === false ? " • ยอดตลาดยังไม่ยืนยัน" : ""}
      </Text>;
    })}
    <Text style={S.note}>พบข้อมูลทั้งสองประเภทไม่ได้หมายความว่ายืนยันครบ และยังไม่ทราบรายชื่อตลาดที่ไม่ได้ส่งข้อมูล</Text>
  </View>;
}

/**
 * The same five money fields are reused for the daily headline and for each
 * produce category immediately above its physical-stock table.
 * Null house/ready values stay unknown, never fabricated as zero.
 */
function FinancialKpis({ label, financial, showTitle = true, compact = false, showDataQuality = true }: {
  label: string;
  financial: MorningBriefFruitFinancialSummary;
  showTitle?: boolean;
  compact?: boolean;
  showDataQuality?: boolean;
}) {
  // Category names appear in the section title, not repeatedly in narrow cards.
  // Short, consistent labels make every row legible on an A4 printout.
  const cards = [
    { label: "ยอดขายยืนยันแล้ว", value: bahtFromSatang(financial.salesValueSatang), hint: "บาท", tone: S.kpiSales },
    { label: "ยอดเบิกไปขาย", value: bahtFromSatang(financial.withdrawalValueSatang), hint: "บาท", tone: S.kpiWithdrawal },
    { label: "ยอดชั่งคืนดี", value: bahtFromSatang(financial.goodReturnValueSatang), hint: "บาท", tone: S.kpiReturn },
    { label: "สต็อกที่บ้าน", value: financial.houseStockValueSatang == null ? (showDataQuality ? "รอข้อมูล" : "-") : bahtFromSatang(financial.houseStockValueSatang),
      hint: financial.houseStockValueSatang == null && showDataQuality ? "ยังไม่มียอดบ้าน" : "บาท", tone: S.kpiHouse, unknown: financial.houseStockValueSatang == null },
    { label: "คงเหลือพร้อมขาย", value: financial.readyValueSatang == null ? (showDataQuality ? "รอยอดบ้าน" : "-") : bahtFromSatang(financial.readyValueSatang),
      hint: "ชั่งคืนดี + สต็อกบ้าน", tone: S.kpiReady, unknown: financial.readyValueSatang == null },
  ];
  return <View wrap={false} style={{ marginTop: compact ? 0 : 5 }}>
    {showTitle ? <Text style={S.coverSectionTitle}>{label === "รวมทุกสินค้า" ? "ภาพรวมมูลค่าทุกหมวด" : `หมวด${label}`}</Text> : null}
    {compact ? <>
      <Text style={S.explanationText}>{cards.slice(0, 3).map((card) => `${card.label} ${card.value} บาท`).join(" • ")}</Text>
      <Text style={S.explanationText}>{cards.slice(3).map((card) => `${card.label} ${card.value}${card.unknown ? "" : " บาท"}`).join(" • ")}</Text>
    </> : <View style={S.kpiGrid}>
      {cards.slice(1).map((card, i) => <View style={S.kpi} key={i}>
        <View style={[S.kpiBox, card.tone]}>
          <Text style={S.kpiLabel}>{card.label}</Text>
          <View style={S.kpiContent}>
            <Text style={card.unknown ? S.kpiUnknownValue : S.kpiValue}>{card.value}</Text>
            <Text style={S.kpiUnit}>{card.hint}</Text>
          </View>
        </View>
      </View>)}
    </View>}
    {showDataQuality && (!compact || financial.pendingReviewSalesSatang || financial.unavailableCount || financial.awaitingReturnCount) ? <Text style={S.explanationText}>ยอดรอตรวจ {bahtFromSatang(financial.pendingReviewSalesSatang ?? 0)} บาท • ยังไม่คำนวณ {financial.unavailableCount ?? 0} รายการ{financial.awaitingReturnCount ? ` • รอชั่งคืน ${financial.awaitingReturnCount} รายการ` : ""}</Text> : null}
    {showDataQuality && financial.pendingReviewSalesSatang ? <Text style={S.explanationText}>ยอดขายคำนวณได้ (รวมรอตรวจ) {bahtFromSatang(financial.salesValueSatang + financial.pendingReviewSalesSatang)} บาท • {financial.pendingReviewSalesSatang < 0 ? "ผลต่างติดลบจากราคา/จำนวนคืนต้องตรวจสอบ ยังไม่ยืนยัน" : "ยังไม่ใช่ยอดขายยืนยันแล้ว"}</Text> : null}
  </View>;
}

const F = StyleSheet.create({
  page: { fontSize: 13 },
  coverPage: { paddingTop: 80 },
  coverHeading: { position: "absolute", top: 22, left: 24, right: 24 },
  title: { fontSize: 23, fontWeight: "bold", marginBottom: 3 },
  note: { fontSize: 12, color: "#4B5563" },
  hero: { backgroundColor: "#FFF8E5", borderColor: "#E8D49C", borderWidth: 1, borderRadius: 6,
    paddingHorizontal: 14, paddingVertical: 8, marginBottom: 9 },
  heroValue: { fontSize: 27, fontWeight: "bold", color: "#654518" },
  cards: { flexDirection: "row", gap: 8, marginBottom: 12 },
  card: { flex: 1, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 7 },
  cardLabel: { fontSize: 13, color: "#374151" },
  cardValue: { fontSize: 17, fontWeight: "bold" },
  sectionTitle: { fontSize: 16, fontWeight: "bold", marginBottom: 4 },
  row: { flexDirection: "row" },
  cell: { paddingHorizontal: 8, paddingVertical: 5, justifyContent: "center",
    borderBottomWidth: 0.6, borderRightWidth: 0.6, borderColor: "#CBD5E1" },
  firstCell: { borderLeftWidth: 0.6 },
  headerCell: { borderTopWidth: 0.6 },
  stockCell: { fontSize: 14, minHeight: 29 },
  group: { backgroundColor: "#EEF2F6", fontWeight: "bold", paddingHorizontal: 8, paddingVertical: 4 },
  footer: { fontSize: 11 },
});

const FRUIT_MARKET_COLUMNS = [
  { width: "34%", color: "#F4F5F7", label: "ตลาด/ผู้ขาย" },
  { width: "22%", color: "#E0EEFB", label: "เบิกไปขาย (บาท)" },
  { width: "22%", color: "#FFF0BF", label: "ยอดขายยืนยัน (บาท)" },
  { width: "22%", color: "#DDF1DE", label: "ชั่งคืนดี (บาท)" },
];
const FRUIT_STOCK_COLUMNS = [
  { width: "46%", color: "#FAFBFC", label: "รายการผลไม้ / หน่วย" },
  { width: "18%", color: "#FFF0C9", label: "บ้านเจ๊" },
  { width: "18%", color: "#D9E7EC", label: "ในตลาด" },
  { width: "18%", color: "#DCEBD5", label: "รวมคงเหลือ" },
];

function FruitTableRow({ columns, values, stock = false, total = false }: {
  columns: typeof FRUIT_MARKET_COLUMNS;
  values?: string[];
  stock?: boolean;
  total?: boolean;
}) {
  return <View style={F.row} wrap={false}>
    {columns.map(({ width, color, label }, index) => <View key={label} style={[
      F.cell, index === 0 ? F.firstCell : {}, values ? {} : F.headerCell, stock ? F.stockCell : {},
      { width, backgroundColor: color },
    ]}>
      <Text style={[
        index > 0 ? (values ? S.right : S.center) : {},
        !values || total ? { fontWeight: "bold" } : {},
      ]}><TableLabel>{values?.[index] ?? label}</TableLabel></Text>
    </View>)}
  </View>;
}

function FruitDailyDoc({ report, generatedText, previewLabel }: {
  report: MorningBriefReport;
  generatedText: string;
  previewLabel?: string;
}) {
  const date = formatThaiDate(report.businessDate);
  const hasProduce = report.produceReadiness?.transactionCount !== 0;
  const financial = report.produceFinancial?.fruit ?? report.fruitFinancial;
  const marketFinancial = new Map<string, MorningBriefFruitFinancialSummary["markets"][number]>();
  for (const market of financial?.markets ?? []) {
    const previous = marketFinancial.get(market.marketLabel);
    marketFinancial.set(market.marketLabel, previous ? {
      marketLabel: market.marketLabel,
      verifiedCount: market.verifiedCount == null || previous.verifiedCount == null ? undefined : previous.verifiedCount + market.verifiedCount,
      withdrawalValueSatang: previous.withdrawalValueSatang + market.withdrawalValueSatang,
      salesValueSatang: previous.salesValueSatang + market.salesValueSatang,
      goodReturnValueSatang: previous.goodReturnValueSatang + market.goodReturnValueSatang,
      awaitingReturnCount: (previous.awaitingReturnCount ?? 0) + (market.awaitingReturnCount ?? 0),
    } : market);
  }
  const readiness = new Map(report.produceReadiness?.markets.map((market) => [market.marketLabel, market]));
  const salesMarkets = new Map(report.sales.markets?.map((market) => [market.marketLabel, market]));
  const documents = new Map(report.fruitCoverage?.markets?.filter(m => m.fruit?.count).map(m => [m.market, m]));
  const fruit = report.fruitCoverage?.fruit;
  const hasSectionBreakdown = financial != null || report.produceFinancial != null;
  const marketLabels = hasProduce
    ? hasSectionBreakdown ? [...new Set([...marketFinancial.keys(), ...documents.keys()])] : [...new Set([...salesMarkets.keys(), ...readiness.keys()])]
    : [];
  const money = (value: number | null | undefined) => value == null ? "-" : bahtFromSatang(value);
  const moneyWithUnit = (value: number | null | undefined) => value == null ? "-" : `${money(value)} บาท`;
  // Older scoped reports may carry only the daily sales rollup.
  const dailySales = financial?.salesValueSatang ?? (report.produceFinancial == null
    && (report.sales.confirmedSalesSatang !== 0 || salesMarkets.size > 0) ? report.sales.confirmedSalesSatang : null);
  const hasReturn = (label: string) => readiness.get(label)?.hasReturn
    ?? ((marketFinancial.get(label)?.goodReturnValueSatang ?? 0) !== 0);
  const hasAnyReturn = marketLabels.some(hasReturn);
  const allReturnsComplete = marketLabels.length > 0 && marketLabels.every((label) =>
    hasReturn(label) && (salesMarkets.get(label)?.awaitingReturnCount ?? 0) === 0
    && (salesMarkets.get(label)?.incompleteReturnIssueCount ?? 0) === 0);
  const hasVerified = [...marketFinancial.values()].some(market => market.verifiedCount == null
    ? market.salesValueSatang !== 0 || hasReturn(market.marketLabel) : market.verifiedCount > 0);
  const sales = hasProduce && (hasVerified || dailySales !== 0 || (!financial && hasAnyReturn)) ? dailySales : null;
  const verifiedByMarket = new Map(marketLabels.map(label => {
    const market = marketFinancial.get(label);
    const summary = salesMarkets.get(label);
    const complete = hasReturn(label) && !market?.awaitingReturnCount && !summary?.awaitingReturnCount
      && !summary?.incompleteReturnIssueCount;
    const verified = market?.verifiedCount == null ? complete : market.verifiedCount > 0;
    const value = market?.salesValueSatang ?? (report.produceFinancial == null ? summary?.confirmedSalesSatang : null);
    return [label, verified ? value : null] as const;
  }));
  const marketSubtotal = [...verifiedByMarket.values()].reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const cards = [
    { label: "ยอดขายตามรายงาน", value: sales, color: "#FFF0BF" },
    { label: fruit && hasProduce ? "เบิกผลไม้ตามเอกสาร" : "ยอดเบิกไปขาย", value: hasProduce ? fruit?.withdrawalSatang ?? financial?.withdrawalValueSatang : null, color: "#E0EEFB" },
    { label: fruit && hasProduce ? "คืนดีผลไม้ตามเอกสาร" : "ยอดชั่งคืนดี", value: hasProduce && (report.fruitCoverage?.hasFruitReturn ?? (hasAnyReturn || financial?.goodReturnValueSatang))
      ? fruit?.returnSatang ?? financial?.goodReturnValueSatang : null, color: "#DDF1DE" },
    { label: "สต็อกบ้านเจ๊", value: financial?.houseStockValueSatang, color: "#FFE8C8" },
  ];
  const groups = new Map<string, StockMatrixItem[]>();
  for (const item of stockMatrixItems(report, true)) {
    const category = stockCategory(item);
    if (category !== "ผลไม้" && !(category === "อื่นๆ" && item.category === "ผลไม้")) continue;
    const unit = displayUnit(item.unit);
    const group = groups.get(unit) ?? [];
    group.push(item);
    groups.set(unit, group);
  }
  const stockGroups = [...groups].sort(([a], [b]) => a.localeCompare(b, "th"));
  const totalQuantity = (item: StockMatrixItem) => item.houseStockQuantity == null || item.marketStockQuantity == null
    ? null : item.totalRemainingQuantity ?? (Math.round(item.houseStockQuantity * 1000) + Math.round(item.marketStockQuantity * 1000)) / 1000;

  return <Document title={`Morning Brief ผลไม้ ${report.businessDate}`}>
    <Page size="A4" orientation="landscape" style={[S.page, F.page, F.coverPage]}>
      <View style={F.coverHeading}>
        <Text style={F.title}>สรุปยอดขายประจำวัน (ผลไม้) - {date}</Text>
        <Text style={F.note}>ข้อมูลวันที่ {thaiNumericDate(report.businessDate)} • พบ {marketLabels.length} ตลาด</Text>
      </View>
      <View fixed style={F.coverHeading} render={({ pageNumber }) => pageNumber > 1
        ? <>
          <Text style={F.sectionTitle}>สรุปยอดตามตลาด - {date}</Text>
          <FruitTableRow columns={FRUIT_MARKET_COLUMNS} />
        </> : null} />
      <View wrap={false}>
        {previewLabel ? <Text style={[F.note, { marginBottom: 4 }]}>{previewLabel}</Text> : null}
        <View style={F.hero}>
          <Text style={F.heroValue}>{moneyWithUnit(sales)}</Text>
          <Text style={F.note}>{sales == null ? "ยังไม่มีข้อมูลสำหรับสรุปยอดขาย" : "ยอดขายผลไม้ที่ผ่านเกณฑ์ยืนยันของระบบ"}</Text>
        </View>
        <View style={F.cards}>
          {cards.map(({ label, value, color }, index) => <View key={label} style={[F.card, { backgroundColor: color }]}>
            <Text style={F.cardLabel}>{label}</Text>
            <Text style={F.cardValue}>{moneyWithUnit(value)}</Text>
            {index === 3 && hasProduce ? <Text style={F.note}>พร้อมขาย {moneyWithUnit(financial?.readyValueSatang)}</Text> : null}
          </View>)}
        </View>
      </View>
      {report.fruitCoverage?.fruit.count ? <Text style={F.note}>ผลไม้ตามเอกสาร (ยังไม่ยืนยันยอดขาย) • เบิก {money(report.fruitCoverage.fruit.withdrawalSatang)} บาท • คืนดี {report.fruitCoverage.hasFruitReturn === false ? "ยังไม่มีใบคืน" : moneyWithUnit(report.fruitCoverage.fruit.returnSatang)} • คืนเสีย {money(report.fruitCoverage.fruit.damageSatang)} บาท</Text> : null}
      {financial && !allReturnsComplete && sales != null ? <Text style={F.note}>ยอดยืนยันรวมเฉพาะรายการที่ตรวจได้ บางตลาดยังมีรายการรอผล</Text> : null}
      {sales != null && marketSubtotal !== sales ? <Text style={F.note}>ยอดยืนยันที่แจกแจงรายตลาดได้ {moneyWithUnit(marketSubtotal)} • ยอดหน้าแรก {moneyWithUnit(sales)} • ยังแจกแจงไม่ครบ</Text> : null}
      {documentNetLine(report) ? <Text style={[F.note,{marginTop:4}]}>{documentNetLine(report)}</Text> : null}
      {fruitCoverageNeedsReview(report)
        ? <Text style={[F.note,{marginTop:4}]}>มีข้อมูลนอกยอดผลไม้หรือส่วนต่างที่ต้องตรวจ กรุณาดูหน้าตรวจข้อมูลท้ายรายงาน</Text> : null}
      {marketLabels.length > 0 ? <>
        <View wrap={false} minPresenceAhead={32}>
          <Text style={F.sectionTitle}>สรุปยอดตามตลาด</Text>
          <FruitTableRow columns={FRUIT_MARKET_COLUMNS} />
        </View>
        {marketLabels.map((label) => {
          const market = marketFinancial.get(label);
          const document = documents.get(label);
          const evidence = readiness.get(label);
          return <FruitTableRow key={label} columns={FRUIT_MARKET_COLUMNS} values={[
            label,
            money(evidence?.hasWithdrawal === false ? null : document?.fruit?.withdrawalSatang ?? market?.withdrawalValueSatang),
            money(verifiedByMarket.get(label)),
            money((document?.hasFruitReturn ?? hasReturn(label)) ? document?.fruit?.returnSatang ?? market?.goodReturnValueSatang : null),
          ]} />;
        })}
        <FruitTableRow columns={FRUIT_MARKET_COLUMNS} total values={[
          "รวมทุกตลาด",
          money(fruit?.withdrawalSatang ?? financial?.withdrawalValueSatang),
          money(sales),
          money(report.fruitCoverage?.hasFruitReturn ? fruit?.returnSatang : allReturnsComplete ? financial?.goodReturnValueSatang : null),
        ]} />
      </> : null}
      <DataFooter generatedText={generatedText} compact />
    </Page>
    {stockGroups.length > 0 ? <Page size="A4" orientation="landscape" style={[S.page, F.page, { paddingTop: 109 }]}>
      <View fixed style={F.coverHeading}>
        <Text style={F.title}>รายการผลไม้คงเหลือ - {date}</Text>
        <Text style={[F.note, { marginBottom: 6 }]}>ในตลาดแสดงเฉพาะยอดชั่งคืนที่ยืนยันได้ • รวมเมื่อมีทั้งยอดบ้านเจ๊และยอดในตลาด • - หมายถึงไม่มีข้อมูล</Text>
        <FruitTableRow columns={FRUIT_STOCK_COLUMNS} stock />
      </View>
      {stockGroups.map(([unit, items], groupIndex) => {
        const start = stockGroups.slice(0, groupIndex).reduce((count, [, rows]) => count + rows.length, 0);
        const sum = (getQuantity: (item: StockMatrixItem) => number | null) => {
          const values = items.map(getQuantity);
          return unit === displayUnit("") || values.some((value) => value == null) ? "-"
            : qty(values.reduce<number>((total, value) => total + (value ?? 0), 0));
        };
        const subtotal = <FruitTableRow columns={FRUIT_STOCK_COLUMNS} stock total values={[
          `รวม (${unit})`, sum((item) => item.houseStockQuantity), sum((item) => item.marketStockQuantity), sum(totalQuantity),
        ]} />;
        return <React.Fragment key={unit}>
          {items.map((item, index) => <View key={index} wrap={false}>
            {index === 0 ? <Text style={F.group}>หน่วย {unit}</Text> : null}
            <FruitTableRow columns={FRUIT_STOCK_COLUMNS} stock values={[
              `${start + index + 1}. ${item.originalProductName ?? item.productName} (${unit})`,
              stockQuantity(item.houseStockQuantity), stockQuantity(item.marketStockQuantity), stockQuantity(totalQuantity(item)),
            ]} />
            {index === items.length - 1 ? subtotal : null}
          </View>)}
        </React.Fragment>;
      })}
      <DataFooter generatedText={generatedText} compact />
    </Page> : null}
    {fruitCoverageNeedsReview(report) || report.fruitCoverage?.markets?.length ? <Page size="A4" orientation="landscape" style={[S.page, F.page]} wrap>
      <Text style={F.title}>ตรวจข้อมูลนอกยอดผลไม้ - {date}</Text>
      {fruitCoverageLines(report).map((line,index)=><Text key={index} style={[S.explanationText,{marginTop:6}]}>{line}</Text>)}
      {report.fruitCoverage?.unclassified?.count ? <Text style={F.note}>รอจัดหมวด {report.fruitCoverage.unclassified.count} รายการ • เบิก {money(report.fruitCoverage.unclassified.withdrawalSatang)} • คืนดี {money(report.fruitCoverage.unclassified.returnSatang)} • คืนเสีย {money(report.fruitCoverage.unclassified.damageSatang)} บาท</Text> : null}
      {(report.fruitCoverage?.markets ?? []).map(market => <Text key={market.market} style={F.note}>{market.market} • ตามเอกสารทุกหมวด (ยังไม่ยืนยันยอดขาย) • เบิก {money(market.withdrawalSatang)} • คืนดี {market.hasReturn ? money(market.returnSatang) : "ยังไม่มีใบคืน"} • คืนเสียที่บันทึก {money(market.damageSatang)} บาท</Text>)}
      {(report.fruitCoverage?.stockDifferences ?? []).map((item,index)=><Text key={index} style={[S.explanationText,{marginTop:6}]}>{item.name} ({item.unit}) ต้นทาง {qty(item.rawQuantity)} / รายงาน {stockQuantity(item.reportQuantity)}</Text>)}
      {(report.fruitCoverage?.details ?? []).map((item,index)=><View key={index} wrap={false} style={{marginTop:8}}>
        <Text style={F.note}>{item.market} - {item.name} ({item.unit}) - {PRODUCE_SECTION_LABEL[item.section]} - {item.count} รายการ</Text>
        <Text style={S.explanationText}>เบิก {bahtFromSatang(item.withdrawalSatang)} บาท / คืน {bahtFromSatang(item.returnSatang)} บาท / คืนเสีย {bahtFromSatang(item.damageSatang)} บาท{item.unknown ? ` / ข้อมูลไม่ครบ ${item.unknown} รายการ` : ""}</Text>
      </View>)}
      {(report.fruitCoverage?.unassignedMarkets ?? []).map((item,index)=><Text key={index} style={[S.explanationText,{marginTop:6}]}>รอตรวจตลาด {item.market} - {item.count} รายการ / เบิก {bahtFromSatang(item.withdrawalSatang)} บาท / คืน {bahtFromSatang(item.returnSatang)} บาท / คืนเสีย {bahtFromSatang(item.damageSatang)} บาท</Text>)}
      {report.fruitCoverage && report.unassigned?.transactionCount ? <View wrap={false}>
        <Text style={[S.explanationText,{marginTop:6}]}>ยังไม่จัดขอบเขต - ยอดตามหลักฐาน {bahtFromSatang(report.unassigned.confirmedSalesSatang)} บาท / รอตรวจ {bahtFromSatang(report.unassigned.pendingReviewSalesSatang)} บาท / คำนวณยอดขายไม่ได้ {report.unassigned.unavailableCount} รายการ</Text>
        <Text style={S.explanationText}>โปรดตรวจตลาด ผู้ขาย รอบ และวันที่ก่อนจัดขอบเขต ห้ามบวกซ้ำในยอดผลไม้</Text>
      </View> : morningBriefUnassignedLines(report).map((line,index)=><Text key={index} style={[S.explanationText,{marginTop:6}]}>{line}</Text>)}
      <DataFooter generatedText={generatedText} compact />
    </Page> : null}
  </Document>;
}

export function MorningBriefA4Doc({ report, generatedAt, previewLabel, scheduledMarketLayout = false }: { report: MorningBriefReport; generatedAt: Date; previewLabel?: string; scheduledMarketLayout?: boolean }) {
  const generatedText = new Intl.DateTimeFormat("th-TH", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Bangkok",
  }).format(generatedAt);
  if (scheduledMarketLayout && report.marketPdf && report.marketPdf.scope === report.reportScope) return <MorningMarketDoc data={report.marketPdf} date={report.businessDate} previewLabel={previewLabel} />;
  if (report.reportScope === "fruit" && report.fruitRemittance) return <FruitRemittanceDoc data={report.fruitRemittance} date={report.businessDate} unknown={report.fruitCoverage?.unclassified} />;
  if (report.reportScope === "fruit") return <FruitDailyDoc report={report} generatedText={generatedText} previewLabel={previewLabel} />;
  const financialBySection = report.produceFinancial ?? (report.fruitFinancial ? { fruit: report.fruitFinancial } : {});
  const financialSections = PRODUCE_SECTIONS.flatMap((section) => {
    const financial = financialBySection[section];
    // Retain zero-valued evidence; omit a category only when it has no activity or rows.
    const hasFinanceActivity = financial && (
      financial.withdrawalValueSatang !== 0 ||
      financial.salesValueSatang !== 0 ||
      financial.goodReturnValueSatang !== 0 ||
      (financial.houseStockValueSatang ?? 0) !== 0 ||
      (financial.readyValueSatang ?? 0) !== 0 ||
      financial.markets.some((market) =>
        market.withdrawalValueSatang !== 0 || market.salesValueSatang !== 0 || market.goodReturnValueSatang !== 0)
    );
    return financial && (hasFinanceActivity || financial.markets.length > 0) ? [{ section, financial }] : [];
  });
  // Unclassified/other money is included in these totals, but NEVER forced into
  // fruit or vegetable to make the front page look clean.
  const financialTotal = (key: "withdrawalValueSatang" | "goodReturnValueSatang") =>
    financialSections.reduce((total, entry) => total + entry.financial[key], 0);
  const knownTotal = (key: "houseStockValueSatang" | "readyValueSatang"): number | null =>
    financialSections.length > 0 && financialSections.every(({ financial }) => financial[key] != null)
      ? financialSections.reduce((total, { financial }) => total + financial[key]!, 0)
      : null;
  const combined: MorningBriefFruitFinancialSummary = {
    salesValueSatang: report.sales.confirmedSalesSatang,
    pendingReviewSalesSatang: report.sales.pendingReviewSalesSatang,
    unavailableCount: report.sales.excludedFromSalesCount,
    awaitingReturnCount: report.sales.awaitingReturnCount,
    withdrawalValueSatang: financialTotal("withdrawalValueSatang"),
    goodReturnValueSatang: financialTotal("goodReturnValueSatang"),
    houseStockValueSatang: knownTotal("houseStockValueSatang"),
    readyValueSatang: knownTotal("readyValueSatang"),
    markets: [],
  };
  const unclassified = financialSections.find(({ section }) => section === "other")?.financial;
  const coverMarketTotals = new Map<string, { withdrawal: number; goodReturn: number; sales: number }>();
  for (const { financial } of financialSections) {
    for (const market of financial.markets) {
      const current = coverMarketTotals.get(market.marketLabel) ?? { withdrawal: 0, goodReturn: 0, sales: 0 };
      current.withdrawal += market.withdrawalValueSatang;
      current.goodReturn += market.goodReturnValueSatang;
      current.sales += market.salesValueSatang;
      coverMarketTotals.set(market.marketLabel, current);
    }
  }
  // Fall back to section market data only when older reports lack daily market rows.
  const marketRows = report.sales.markets?.length
    ? report.sales.markets
    : [...coverMarketTotals.entries()].map(([marketLabel, totals]) => ({
        marketLabel, totalSalesSatang: totals.sales, confirmedSalesSatang: totals.sales, awaitingReturnCount: 0,
      }));
  const stockItems = stockMatrixItems(report);
  // The day-wide sales report is the source of truth for the headline. Section
  // totals remain a breakdown, never a substitute for the whole-day result.
  const sectionSalesTotalSatang = financialSections.reduce(
    (sum, { financial }) => sum + financial.salesValueSatang, 0,
  );
  // No saved produce rows means "not reported yet", never a business-zero day.
  const noProduceEvidence = report.produceReadiness?.transactionCount === 0;
  const hasDailyActivity = !noProduceEvidence && ((report.salesDetails?.length ?? 0) > 0 || financialSections.length > 0
    || stockItems.length > 0
    || report.sales.totalSalesSatang !== 0
    || report.sales.confirmedSalesSatang !== 0
    || report.sales.pendingReviewSalesSatang !== 0);
  const salesBreakdownDiffers = report.produceFinancial != null
    && financialSections.length > 0
    && sectionSalesTotalSatang !== report.sales.confirmedSalesSatang;
  const stockSections = STOCK_CATEGORIES.flatMap((category) => {
    const items = stockItems.filter((item) => stockCategory(item) === category);
    const financial = category === "ผลไม้" ? financialBySection.fruit
      : category === "ผัก" ? financialBySection.vegetable : undefined;
    // Finance without physical stock stays on the overview, never an empty detail page.
    const hasStock = items.length > 0;
    return hasStock ? [{ category, items, financial, hasStock }] : [];
  });

  // Vegetable PDFs are operational summaries: keep review evidence in the report/JSON,
  // but omit diagnostic prose from the printed document (17 Nov clean reference).
  const showDataQuality = report.reportScope !== "vegetable";
  const hasQualityDetail = report.sales.pendingReviewSalesSatang !== 0 || report.sales.excludedFromSalesCount > 0
    || !report.sales.valueAuthoritative || salesBreakdownDiffers || Boolean(unclassified)
    || Boolean(report.produceReadiness?.markets.length);
  const scopeLabel = report.reportScope === "vegetable" ? "ผัก" : "";
  return <Document title={`Morning Brief ${scopeLabel} ${report.businessDate}`}>
    {hasDailyActivity ? <><Page size="A4" orientation="landscape" style={S.page} wrap>
      <View style={S.header}>
        <Text style={S.summaryTitle}>สรุปยอดขายประจำวัน{scopeLabel ? ` (${scopeLabel})` : ""} - {formatThaiDate(report.businessDate)}</Text>
        <Text style={S.subtitle}>Bot-summary | ข้อมูลวันที่ {thaiNumericDate(report.businessDate)} | {report.reportScope === "vegetable" ? "เฉพาะตลาดพาซิโอ้ผัก" : "ภาพรวมยอดขายทุกหมวดและรายละเอียดตามตลาด"}</Text>
      </View>
      <View style={S.dailyOverview} wrap={false}>
        <Text style={S.dailyOverviewTitle}>
          ยอดขายยืนยันแล้ว — {thaiNumericDate(report.businessDate)}
        </Text>
        <Text style={S.dailyOverviewTotal}>{bahtFromSatang(report.sales.confirmedSalesSatang)} บาท</Text>
        <Text style={S.dailyOverviewDetails}>{report.reportScope ? "ทุกสินค้าในขอบเขตรายงาน" : "ทุกหมวดสินค้าและทุกตลาด • ยอดรอตรวจและรอชั่งคืนแสดงแยกด้านล่าง"}</Text>
        {report.reportScope !== "vegetable" && report.unassigned?.transactionCount ? <Text style={S.dailyOverviewWarning}>มีรายการยังไม่จัดขอบเขต {report.unassigned.transactionCount} รายการ • ดูหน้ารอตรวจ</Text> : null}
        {showDataQuality && report.sales.pendingReviewSalesSatang !== 0 ? <Text style={S.dailyOverviewDetails}>ยอดขายคำนวณได้ (รวมรอตรวจ) {bahtFromSatang(report.sales.totalSalesSatang)} บาท</Text> : null}
      </View>
      {documentNetLine(report) ? <Text style={S.dailyOverviewDetails}>{documentNetLine(report)}</Text> : null}
      <FinancialKpis label="รวมทุกสินค้า" financial={combined} showDataQuality={showDataQuality} />
      <DataFooter generatedText={generatedText} />
    </Page>
    {marketRows.length > 0 || (showDataQuality && hasQualityDetail) ? <Page size="A4" orientation="landscape" style={[S.page, { paddingTop: marketRows.length ? 120 : 75 }]} wrap>
      <View fixed style={{ position: "absolute", top: 22, left: 24, right: 24 }}>
        <Text style={{ fontSize: 24, fontWeight: "bold", marginBottom: 6 }}>{marketRows.length ? "สรุปยอดตามตลาด" : "สถานะข้อมูล"} - {formatThaiDate(report.businessDate)}</Text>
        {marketRows.length ? <View style={S.tr}>
          <MarketCell width="28%" tone="name" header>ตลาด</MarketCell>
          <MarketCell width="24%" tone="withdrawal" header>เบิกไปขาย</MarketCell>
          <MarketCell width="24%" tone="sales" header>ยืนยันแล้ว</MarketCell>
          <MarketCell width="24%" tone="return" header>ชั่งคืนดี</MarketCell>
        </View> : null}
      </View>
      {marketRows.length > 0 ? <View style={{ marginTop: 4 }}>
        <Text style={S.coverSectionTitle}>สรุปยอดตามตลาด (ทุกสินค้า)</Text>
        <View style={S.table}>
          {marketRows.map((market, index) => {
            const totals = coverMarketTotals.get(market.marketLabel);
            return <View key={`${market.marketLabel}-${index}`} style={S.tr} wrap={false}>
              <MarketCell width="28%" tone="name">{market.marketLabel}</MarketCell>
              <MarketCell width="24%" tone="withdrawal">{totals ? bahtFromSatang(totals.withdrawal) : "-"}</MarketCell>
              <MarketCell width="24%" tone="sales">{bahtFromSatang(market.confirmedSalesSatang)}{showDataQuality && market.awaitingReturnCount ? " • รอชั่งคืน" : ""}</MarketCell>
              <MarketCell width="24%" tone="return">{totals ? bahtFromSatang(totals.goodReturn) : "-"}</MarketCell>
            </View>;
          })}
          <View style={S.tr} wrap={false}>
            <MarketCell width="28%" tone="name" total>รวมทุกตลาด</MarketCell>
            <MarketCell width="24%" tone="withdrawal" total>{bahtFromSatang(combined.withdrawalValueSatang)}</MarketCell>
            <MarketCell width="24%" tone="sales" total>{bahtFromSatang(report.sales.confirmedSalesSatang)}</MarketCell>
            <MarketCell width="24%" tone="return" total>{bahtFromSatang(combined.goodReturnValueSatang)}</MarketCell>
          </View>
        </View>
      </View> : null}
      {showDataQuality ? <><View style={[S.explanation, { marginTop: 9 }]} wrap={false}>
        <Text style={S.explanationTitle}>รายละเอียดการตรวจข้อมูล</Text>
        {unclassified && (unclassified.withdrawalValueSatang !== 0 || unclassified.goodReturnValueSatang !== 0 || unclassified.salesValueSatang !== 0) ? <Text style={S.explanationText}>มูลค่าสินค้ารอจัดหมวด {bahtFromSatang(unclassified.salesValueSatang)} บาท (รวมในยอดขายหน้าแรกแล้ว ไม่เพิ่มยอดซ้ำ) • เบิก {bahtFromSatang(unclassified.withdrawalValueSatang)} บาท • ชั่งคืน {bahtFromSatang(unclassified.goodReturnValueSatang)} บาท</Text> : null}
        <Text style={S.explanationText}>ยอดขายยืนยันแล้ว {bahtFromSatang(report.sales.confirmedSalesSatang)} บาท • ยอดรอตรวจ {bahtFromSatang(report.sales.pendingReviewSalesSatang)} บาท</Text>
        {report.sales.adjustmentSatang !== 0 ? <Text style={S.explanationText}>ยอดปรับราคา {bahtFromSatang(report.sales.adjustmentSatang)} บาท</Text> : null}
        {report.sales.excludedFromSalesCount > 0 ? <Text style={S.dailyOverviewWarning}>มี {report.sales.excludedFromSalesCount} รายการที่คำนวณยอดขายไม่ได้ รวมอยู่ในยอดรายงานไม่ได้</Text> : null}
        {salesBreakdownDiffers ? <Text style={S.dailyOverviewWarning}>ยอดแยกหมวดรวม {bahtFromSatang(sectionSalesTotalSatang)} บาท ต่างจากยอดขายยืนยันแล้วในระบบ {bahtFromSatang(report.sales.confirmedSalesSatang)} บาท — โปรดตรวจสอบความครบถ้วนของข้อมูล ห้ามถือว่าเป็นยอดยืนยันเพิ่ม</Text> : null}
        {!report.sales.valueAuthoritative || report.sales.excludedFromSalesCount > 0 ? <Text style={S.dailyOverviewWarning}>ยอดขายมีรายการที่ยังไม่ครบหรือรอตรวจ กรุณาดูยอดยืนยันแล้วแยกต่างหาก</Text> : null}
      </View>
      <MarketReadiness report={report} /></> : null}
      {financialSections.filter(({ section }) => section !== "other"
        && !stockSections.some(({ category }) => category === PRODUCE_SECTION_LABEL[section]))
        .map(({ section, financial }) => <FinancialKpis key={section} label={PRODUCE_SECTION_LABEL[section]} financial={financial} compact showDataQuality={showDataQuality} />)}
      <DataFooter generatedText={generatedText} />
    </Page> : null}
    {stockSections.length > 0 ? <Page size="A4" orientation="landscape" style={[S.page, { paddingTop: 120 }]} wrap>
      <View fixed style={{ position: "absolute", top: 22, left: 24, right: 24 }}>
        <Text style={{ fontSize: 24, fontWeight: "bold", marginBottom: 6 }}>สินค้าคงเหลือ - {formatThaiDate(report.businessDate)}</Text>
        <View style={S.tr}>
          <MatrixCell width="40%" header center>รายการ / หน่วย</MatrixCell>
          <MatrixCell width="20%" header tone="house" center>บ้านเจ๊</MatrixCell>
          <MatrixCell width="20%" header tone="market" center>ในตลาด</MatrixCell>
          <MatrixCell width="20%" header tone="total" center>รวมคงเหลือ</MatrixCell>
        </View>
      </View>
      {/* Keep category headings with their first rows; small categories share a page. */}
      {stockSections.map(({ category, items, financial, hasStock }, index) => <React.Fragment key={category}>
        <View wrap={false} minPresenceAhead={items.length > 1 ? 70 : 40}>
          <View style={[S.stockHeader, { marginTop: index === 0 ? 0 : 4 }]}>
            <Text style={{ fontSize: 24, fontWeight: "bold" }}>{`หมวด${category} - ${formatThaiDate(report.businessDate)}`}</Text>
            {index === 0 ? <Text style={[S.note, { marginTop: 3 }]}>
              รวมคงเหลือ = คงเหลือในบ้าน + ในตลาด • ในตลาด = ของดีชั่งคืน • ไม่ทราบยอดบ้านแสดง “-”
            </Text> : null}
          </View>
          {financial ? <FinancialKpis label={category} financial={financial} showTitle={false} compact showDataQuality={showDataQuality} /> : null}
        </View>
        {hasStock ? [...new Set(items.map((item) => displayUnit(item.unit)))].sort().map((unit, unitIndex, units) => {
          const unitItems = items.filter((item) => displayUnit(item.unit) === unit);
          const startIndex = stockSections.slice(0, index).reduce((sum, group) => sum + group.items.length, 0)
            + items.filter((item) => units.slice(0, unitIndex).includes(displayUnit(item.unit))).length;
          return <View key={unit}>
            <Text minPresenceAhead={80} style={{ fontSize: 20, fontWeight: "bold", marginTop: 6 }}>หน่วย {unit}</Text>
            <StockMatrix items={unitItems} startIndex={startIndex} />
          </View>;
        }) : null}
      </React.Fragment>)}
      <DataFooter generatedText={generatedText} />
    </Page> : null}
    {report.reportScope !== "vegetable" && report.unassigned?.transactionCount ? <Page size="A4" orientation="landscape" style={S.page} wrap>
      <Text style={S.summaryTitle}>รายการรอตรวจขอบเขต - {formatThaiDate(report.businessDate)}</Text>
      {morningBriefUnassignedLines(report).map((line, index) => <Text key={index} style={[S.explanationText, { marginTop: 14 }]}>{line.replace("⚠️ ", "")}</Text>)}
      <DataFooter generatedText={generatedText} />
    </Page> : null}
    </> : <Page size="A4" orientation="landscape" style={S.page}>
      {noProduceEvidence ? <>
        {previewLabel ? <View style={S.emptyPreviewTag}><Text style={S.emptyPreviewText}>{previewLabel}</Text></View> : null}
        <View style={S.emptyHeader}>
          <Text style={S.emptyHeaderKicker}>MORNING BRIEF / สถานะข้อมูลประจำวัน</Text>
          <Text style={S.emptyHeaderTitle}>สรุปเช้า - {formatThaiDate(report.businessDate)}</Text>
          <Text style={S.emptyHeaderSubtitle}>สรุปสถานะจากข้อมูลที่บันทึกในระบบ ณ เวลาสร้างรายงาน</Text>
        </View>

        <View style={S.emptyHero}>
          <Text style={S.emptyHeroLabel}>สถานะรายงาน  •  รอข้อมูล</Text>
          <Text style={S.emptyHeroTitle}>ยังไม่มีข้อมูลสำหรับสรุปยอดขาย</Text>
          <Text style={S.emptyHeroDescription}>
            ไม่พบรายการเบิกหรือชั่งคืนที่บันทึกสำเร็จสำหรับวันที่นี้
            จึงยังไม่สามารถรายงานยอดขายได้ โดยไม่ตีความว่าขายได้ 0 บาท
          </Text>
        </View>

        <Text style={S.emptySectionTitle}>สถานะข้อมูลแต่ละส่วน</Text>
        <View style={S.emptyCardRow} wrap={false}>
          <EmptyEvidenceCard title="รายการเบิกสินค้า" status="missing"
            note="ยังไม่พบรายการเบิกที่บันทึกสำเร็จ" />
          <EmptyEvidenceCard title="รายการชั่งคืน" status="missing"
            note="ยังไม่พบรายการชั่งคืนที่บันทึกสำเร็จ" />
        </View>
        <View style={S.emptyCardRow} wrap={false}>
          <EmptyEvidenceCard title="ใบขาว"
            status={report.whiteSheetStatus === "entered" ? "available"
              : report.whiteSheetStatus === "unavailable" ? "unavailable" : "missing"}
            note={report.whiteSheetStatus === "entered" ? "พบการกรอกใบขาวแล้ว"
              : "ยังไม่มีใบขาวที่บันทึกยืนยันได้"} />
          <EmptyEvidenceCard title="สต็อกบ้าน"
            status={report.houseStock.status}
            note={report.houseStock.status === "available" ? "พบข้อมูลสต็อกบ้านแล้ว"
              : "ยังไม่พบข้อมูลสต็อกบ้านที่ยืนยันได้"} />
        </View>

        <View style={S.emptyNotice}>
          <Text style={S.emptyNoticeTitle}>การอ่านรายงานฉบับนี้</Text>
          <Text style={S.emptyNoticeText}>
            ยังสรุปยอดขายไม่ได้ (ไม่ใช่ยอดขาย 0 บาท) และยังไม่ทราบว่าทุกตลาดส่งข้อมูลครบหรือไม่
            ข้อมูลส่วนที่ยังไม่พบจะแสดงตามสถานะจริง ไม่ใช้ยอดเงินศูนย์แทน
          </Text>
        </View>
      </> : <Text>ยังไม่มีข้อมูลสินค้าในระบบ</Text>}
      {morningBriefUnassignedLines(report).map((line, index) => <Text key={index} style={[S.explanationText, { marginTop: 14 }]}>{line.replace("⚠️ ", "")}</Text>)}
      <DataFooter generatedText={generatedText} />
    </Page>}
  </Document>;
}

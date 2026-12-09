import React from "react";
import { describe, expect, test } from "bun:test";
import { renderToBuffer } from "@react-pdf/renderer";
import { PRODUCT_CODE_ENTRIES } from "@/lib/produce/product-code/dictionary";
import { registerFonts } from "@/lib/pdf/fonts";
import { MorningBriefA4Doc } from "@/lib/pdf/MorningBriefA4Doc";
import type { MorningBriefReport } from "@/lib/summary/morning-brief";
import { morningBriefLayoutFixture } from "../../../docs/handoffs/pr184-pdf-layout-20261020/fixtures";
import { DATE, scopeFixture } from "../../../docs/handoffs/split-morning-brief-20261021/fixtures";
import { loadMorningBriefReport } from "./morning-brief-service";
import {
  buildMorningBriefReferenceData,
  createMorningBriefPdfArtifact,
  MORNING_BRIEF_REFERENCE_SCHEMA_VERSION,
  morningBriefPdfFilename,
  morningBriefPdfLineMessage,
  morningBriefPdfPath,
  morningBriefReferencePath,
} from "@/lib/summary/morning-brief-pdf";

const report: MorningBriefReport = {
  businessDate: "2026-09-19",
  purchasePlanning: {
    strong: {
      count: 2,
      productNames: ["พุทราจีน", "แอปเปิ้ล"],
      items: [
        { productName: "พุทราจีน", originalProductName: null, category: "ผลไม้", unit: "โล", uncertaintyReasons: [], marketStockQuantity: 10.1, houseStockQuantity: 0, totalRemainingQuantity: 10.1 },
        { productName: "แอปเปิ้ล", originalProductName: null, category: "ผลไม้", unit: "ลูก", uncertaintyReasons: [], marketStockQuantity: 372, houseStockQuantity: 40, totalRemainingQuantity: 412 },
      ],
    },
    surplus: { count: 1, productNames: ["แก้วมังกร"], items: [{ productName: "แก้วมังกร", originalProductName: null, category: "ผลไม้", unit: "โล", uncertaintyReasons: [], marketStockQuantity: 170, houseStockQuantity: 0, totalRemainingQuantity: 170 }] },
    reduce: { count: 1, productNames: ["สาลี่หิมะ"] },
    unknown: { count: 0, productNames: [] },
  },
  sales: {
    totalSalesSatang: 130456,
    confirmedSalesSatang: 123456,
    pendingReviewSalesSatang: 7000,
    adjustmentSatang: -500,
    valueAuthoritative: true,
    trustedCount: 12,
    unresolvedCount: 1,
    soldOutCount: 2,
    priceConflictCount: 0,
    priceConflictMarketCount: 0,
    priceIssueCount: 1,
    incompleteReturnIssueCount: 0,
    excludedFromSalesCount: 0,
  },
  houseStock: {
    status: "available",
    groupCount: 5,
    totalValueSatang: 580400,
  },
  fruitFinancial: {
    withdrawalValueSatang: 8_680_866,
    salesValueSatang: 2_251_158,
    goodReturnValueSatang: 6_075_583,
    houseStockValueSatang: 1_003_320,
    readyValueSatang: 7_078_903,
    markets: [
      { marketLabel: "ทรัพย์พันธ์2", withdrawalValueSatang: 1_215_216, salesValueSatang: 294_229, goodReturnValueSatang: 887_550 },
      { marketLabel: "พาซิโอ้ผลไม้", withdrawalValueSatang: 1_722_917, salesValueSatang: 302_505, goodReturnValueSatang: 1_360_300 },
    ],
  },
};

function collectText(node: React.ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (React.isValidElement(node)) {
    const element = node as React.ReactElement<Record<string, unknown>>;
    if (typeof element.type === "function") {
      return collectText((element.type as (props: Record<string, unknown>) => React.ReactNode)(element.props));
    }
    return collectText((element.props as { children?: React.ReactNode }).children);
  }
  return "";
}

type PdfRenderCallback = (context: { pageNumber: number; totalPages: number }) => React.ReactNode;

function collectRenderCallbacks(node: React.ReactNode): PdfRenderCallback[] {
  if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return [];
  if (Array.isArray(node)) return node.flatMap(collectRenderCallbacks);
  if (!React.isValidElement(node)) return [];

  const element = node as React.ReactElement<Record<string, unknown>>;
  if (typeof element.type === "function") {
    return collectRenderCallbacks((element.type as (props: Record<string, unknown>) => React.ReactNode)(element.props));
  }

  const props = element.props as { children?: React.ReactNode; render?: PdfRenderCallback };
  return [
    ...(typeof props.render === "function" ? [props.render] : []),
    ...collectRenderCallbacks(props.children),
  ];
}

describe("Morning Brief A4 PDF", () => {
  test("vegetable LINE, PDF and reference JSON discard an accidentally supplied full review bucket", async () => {
    const scoped = await loadMorningBriefReport(scopeFixture().client, DATE, "vegetable");
    scoped.unassigned = { transactionCount: 9876, reasons: { private_reason: 1 }, confirmedSalesSatang: 91234567,
      pendingReviewSalesSatang: 92345678, withdrawalValueSatang: 93456789, unavailableCount: 1,
      sourceTransactions: [{ id: "private-source", sessionId: "private-session", accountabilityRoundId: "private-round" }] };
    const before = JSON.stringify(scoped);
    const text = collectText(MorningBriefA4Doc({ report: scoped, generatedAt: new Date("2026-11-17T07:00:00Z") }));
    expect(text).not.toContain("รายการรอตรวจขอบเขต");
    expect(text).not.toContain("9876");
    const { buildMorningBriefMessages } = await import("./morning-brief-message");
    expect(buildMorningBriefMessages(scoped).join("\n")).not.toContain("9876");
    const reference = buildMorningBriefReferenceData(scoped, new Date(), { bucket: "synthetic", path: "synthetic.pdf", filename: "synthetic.pdf" });
    expect(reference.report.unassigned).toBeUndefined();
    expect(JSON.stringify(reference)).not.toContain("private-source");
    expect(JSON.stringify(scoped)).toBe(before);
  });
  test("legacy reference keeps fruit cover separate and exposes unassigned review in appendix and reference", async () => {
    const scoped = await loadMorningBriefReport(scopeFixture({ alias: "พาซิโอ้" }).client, DATE, "fruit");
    delete scoped.fruitRemittance; // Historical references predate the large-print comparison.
    const snapshot = JSON.stringify(scoped);
    const doc = MorningBriefA4Doc({ report: scoped, generatedAt: new Date("2026-11-17T07:00:00Z") });
    const text = collectText(doc);
    expect(text).toContain("80.00");
    const tree = (doc.type as (props: typeof doc.props) => React.ReactElement<{children: React.ReactNode}>)(doc.props);
    const [cover, , appendix] = React.Children.toArray(tree.props.children).map(collectText);
    for (const excluded of ["140.00", "680.00"]) expect(cover).not.toContain(excluded);
    expect(appendix).toContain("ตรวจข้อมูลนอกยอดผลไม้");
    expect(appendix).toContain("ยังไม่จัดขอบเขต");
    expect(appendix).toContain("140.00");
    expect(appendix).toContain("ผักบุ้ง");
    const reference = buildMorningBriefReferenceData(scoped, new Date(), { bucket: "synthetic", path: "synthetic.pdf", filename: "synthetic.pdf" });
    expect(reference.report.unassigned).toEqual(scoped.unassigned);
    expect(reference.report.sales).toEqual(scoped.sales);
    registerFonts();
    const bytes = await renderToBuffer(doc);
    expect((bytes.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(3);
    expect(JSON.stringify(scoped)).toBe(snapshot);
  });
  test("stock-only evidence does not create an empty market page", async () => {
    const scoped = await loadMorningBriefReport(scopeFixture().client, DATE, "fruit");
    scoped.sales = { ...scoped.sales, confirmedSalesSatang: 0, totalSalesSatang: 0, markets: [] };
    scoped.fruitRemittance = undefined; scoped.fruitCoverage = undefined; scoped.documentTotals = undefined; // The fixture replaces source-derived totals.
    scoped.produceFinancial = {};
    scoped.fruitFinancial = undefined;
    scoped.produceReadiness = { transactionCount: 1, markets: [] };
    const doc = MorningBriefA4Doc({ report: scoped, generatedAt: new Date("2026-11-17T07:00:00Z") });
    expect(collectText(doc)).not.toContain("สรุปยอดตามตลาด");
    registerFonts();
    const bytes = await renderToBuffer(doc);
    expect((bytes.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(2);
  });
  test("places the fruit KPIs and market table on the cover, then groups 31 stock rows by unit", async () => {
    const base = await loadMorningBriefReport(scopeFixture().client, DATE, "fruit");
    const fixture = morningBriefLayoutFixture(base, 5, 31, 0, 0);
    const financial = fixture.produceFinancial!.fruit!;
    financial.houseStockValueSatang = null;
    financial.readyValueSatang = null;
    financial.markets.push({ ...financial.markets[0]!, withdrawalValueSatang: 200, salesValueSatang: 150, goodReturnValueSatang: 50 });
    financial.withdrawalValueSatang += 200;
    financial.salesValueSatang += 150;
    financial.goodReturnValueSatang += 50;
    const items = fixture.purchasePlanning.strong.items!;
    for (const [index, item] of items.entries()) {
      item.productName = `ผลไม้ทดสอบ-${String(index + 1).padStart(2, "0")}`;
      item.unit = index < 3 ? ["โล", "กก.", "กล่อง"][index]! : index < 20 ? "ถุง" : "ลูก";
      item.houseStockQuantity = 1;
      item.marketStockQuantity = 2;
      item.totalRemainingQuantity = 3;
    }
    items[0]!.originalProductName = "ผมไม้ทดสอบ-01";
    items[2]!.houseStockQuantity = null;
    items[3]!.marketStockQuantity = undefined;
    const snapshot = structuredClone(fixture);
    const doc = MorningBriefA4Doc({ report: fixture, generatedAt: new Date("2026-10-20T12:15:00+07:00") });
    const document = (doc.type as (props: typeof doc.props) => React.ReactElement<{ children: React.ReactNode }>)(doc.props);
    const [cover, stock] = React.Children.toArray(document.props.children).map((page) => collectText(page).replace(/\s+/g, " "));

    expect(cover).toContain("สรุปยอดขายประจำวัน (ผลไม้) - 19 ตุลาคม 2569");
    expect(cover).toContain("19/10/2569 • พบ 5 ตลาด");
    expect(cover).toContain("ยอดขายตามรายงาน 51.50 บาท ยอดเบิกไปขาย 152.00 บาท ยอดชั่งคืนดี 100.50 บาท สต็อกบ้านเจ๊ - พร้อมขาย -");
    expect(cover).toContain("ตลาด/ผู้ขาย เบิกไปขาย (บาท) ยอดขายยืนยัน (บาท) ชั่งคืนดี (บาท)");
    expect(cover).toContain("ตลาดทดสอบ1 32.00 11.50 20.50");
    expect(cover).toContain("รวมทุกตลาด 152.00 51.50 100.50");
    expect(cover).not.toContain("รายการผลไม้คงเหลือ");
    expect(stock).toContain("1. ผมไม้ทดสอบ-01 (กก.) 1 2 3");
    expect(stock).toContain("รวม (กก.) 2 4 6");
    expect(stock).toContain("ผลไม้ทดสอบ-03 (กล่อง) - 2 - รวม (กล่อง) - 2 -");
    expect(stock).toContain("ผลไม้ทดสอบ-04 (ถุง) 1 - -");
    expect(stock).toContain("รวม (ถุง) 17 - -");
    expect(stock).toContain("31. ผลไม้ทดสอบ-31 (ลูก) 1 2 3 รวม (ลูก) 11 22 33");

    registerFonts();
    const pdf = await renderToBuffer(doc);
    expect((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(4);
    expect(fixture).toEqual(snapshot);
  });

  test("scoped PDFs preserve source inputs and distinguish days without sales evidence", async () => {
    for (const scope of ["fruit", "vegetable"] as const) {
      for (const options of [{ damage: true }, { pending: true }, { invalidQuantity: true }]) {
        const scoped = await loadMorningBriefReport(scopeFixture(options).client, DATE, scope);
        delete scoped.fruitRemittance; // Exercise historical reference rendering.
        scoped.sales.markets!.forEach(market => { market.awaitingReturnCount = 1; });
        const before = JSON.stringify(scoped);
        const text = collectText(MorningBriefA4Doc({ report: scoped, generatedAt: new Date("2026-10-20T13:00:00+07:00") }));
        expect(text).toContain(scope === "vegetable" ? "ยอดขายยืนยันแล้ว" : "ยอดขายตามรายงาน");
        expect(text).toContain("สรุปยอดตามตลาด");
        expect(text).toContain(scope === "vegetable" ? "เฉพาะตลาดพาซิโอ้ผัก" : "ผลไม้");
        if (!options.invalidQuantity) expect(text).toContain("รวมคงเหลือ");
        if (scope === "vegetable") {
          for (const phrase of ["รายละเอียดการตรวจข้อมูล", "สถานะข้อมูลตามตลาด", "ยอดรอตรวจ",
            "รอชั่งคืน", "ยังไม่คำนวณ", "ยอดขายคำนวณได้", "รอยอดบ้าน", "รอข้อมูล",
            "ปัญหาชั่งคืน", "ยอดตลาดยังไม่ยืนยัน"]) {
            expect(text).not.toContain(phrase);
          }
          expect(text).toContain("สต็อกที่บ้าน");
          expect(text).toContain("ชั่งคืนดี");
        } else {
          expect(text).not.toContain("รายละเอียดการตรวจข้อมูล");
          expect(text).not.toContain("สถานะข้อมูลตามตลาด");
        }
        for (const phrase of ["รายละเอียดสินค้าและสถานะยอดขาย", "สินค้า / หน่วย",
          "รายละเอียดสินค้าและสถานะยอดขายซ้ำ"]) {
          expect(text).not.toContain(phrase);
        }
        expect(JSON.stringify(scoped)).toBe(before);
      }
      const empty = await loadMorningBriefReport(scopeFixture().client, DATE, scope);
      delete empty.fruitRemittance;
      empty.produceReadiness!.transactionCount = 0;
      const text = collectText(MorningBriefA4Doc({ report: empty, generatedAt: new Date("2026-10-20T13:00:00+07:00") }));
      expect(text).toContain("ยังไม่มีข้อมูลสำหรับสรุปยอดขาย");
      if (scope === "vegetable") {
        expect(text).toContain("สถานะ");
        expect(text).not.toContain("0.00");
      } else {
        expect(text.replace(/\s+/g, " ")).toContain("ยอดขายตามรายงาน - ยอดเบิกไปขาย - ยอดชั่งคืนดี -");
      }
    }
  });
  for (const count of [3, 10, 30]) {
    test(`summarizes ${count} fruit markets and uses dashes for missing return evidence`, async () => {
      const base = await loadMorningBriefReport(scopeFixture().client, DATE, "fruit");
      const fixture = morningBriefLayoutFixture(base, count, 6, 3, 2);
      const healthy = collectText(MorningBriefA4Doc({ report: fixture, generatedAt: new Date("2026-10-20T12:15:00+07:00") })).replace(/\s+/g, " ");
      expect(healthy).toContain(`พบ ${count} ตลาด`);
      expect(healthy).toContain(`ตลาดทดสอบ${count} 30.00 10.00 20.00`);
      fixture.produceReadiness!.markets[count - 1]!.hasReturn = false;
      fixture.sales.markets![0]!.pendingReviewSalesSatang = -21_000;
      fixture.sales.markets![0]!.unresolvedCount = 1;
      fixture.sales.markets![1]!.valueAuthoritative = false;
      fixture.sales.markets![count - 1]!.incompleteReturnIssueCount = 1;
      const text = collectText(MorningBriefA4Doc({ report: fixture, generatedAt: new Date("2026-10-20T12:15:00+07:00") })).replace(/\s+/g, " ");
      expect(text).toContain(`ตลาดทดสอบ${count} 30.00 - -`);
      expect(text).toContain("ตลาดทดสอบ1 30.00 10.00 20.00");
      expect(text).not.toContain("-210.00");
      expect(text).not.toContain("สถานะข้อมูลตามตลาด");
    });
  }

  test("paginates 48 fruit rows and excludes the 16 non-fruit rows in the same report", async () => {
    const base = await loadMorningBriefReport(scopeFixture().client, DATE, "fruit");
    const fixture = morningBriefLayoutFixture(base, 30, 48, 12, 4);
    const snapshot = JSON.stringify(fixture);
    const doc = MorningBriefA4Doc({ report: fixture, generatedAt: new Date("2026-10-20T12:15:00+07:00") });
    const text = collectText(doc).replace(/\s+/g, "");
    const items = fixture.purchasePlanning.strong.items!;
    for (const item of items.slice(0, 48)) expect(text).toContain(item.productName.replace(/\s+/g, ""));
    for (const item of items.slice(48)) expect(text).not.toContain(item.productName.replace(/\s+/g, ""));
    registerFonts();
    const pdf = await renderToBuffer(doc);
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(5);
    expect(pages).toBeLessThanOrEqual(7);
    expect(JSON.stringify(fixture)).toBe(snapshot);
  });

  for (const scope of ["fruit", "vegetable"] as const) {
    test(`renders synthetic ${scope} as landscape A4 with financial values unchanged`, async () => {
      const fixture = await loadMorningBriefReport(scopeFixture({ damage: true }).client, DATE, scope);
      delete fixture.fruitRemittance; // Archived landscape layout.
      const snapshot = JSON.stringify(fixture);
      const doc = MorningBriefA4Doc({ report: fixture, generatedAt: new Date("2026-10-20T12:15:00+07:00") });
      const text = collectText(doc).replace(/\s+/g, " ");
      expect(text).toContain(scope === "fruit" ? "80.00" : "120.00");
      for (const diagnostic of ["รายละเอียดการตรวจข้อมูล", "สถานะข้อมูลตามตลาด"]) {
        expect(text).not.toContain(diagnostic);
      }
      for (const group of Object.values(fixture.purchasePlanning)) {
        for (const item of group.items ?? []) {
          if (scope === "vegetable" || item.category === "ผลไม้") expect(text).toContain(item.originalProductName ?? item.productName);
        }
      }
      registerFonts();
      const pdf = await renderToBuffer(doc);
      const mediaBoxes = [...pdf.toString("latin1").matchAll(/\/MediaBox \[([^\]]+)\]/g)];
      expect(mediaBoxes.length).toBeGreaterThan(0);
      for (const [, box] of mediaBoxes) {
        const [x, y, width, height] = box.trim().split(/\s+/).map(Number);
        expect([x, y]).toEqual([0, 0]);
        expect(width).toBeCloseTo(841.89, 1);
        expect(height).toBeCloseTo(595.28, 1);
      }
      expect((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(3); // Fruit now includes the non-fruit review appendix.
      expect(JSON.stringify(fixture)).toBe(snapshot);
    });
  }

  test("preserves financial category labels and canonical stock identity when packing pages", async () => {
    const empty = { count: 0, productNames: [], items: [] };
    const summary = { withdrawalValueSatang: 200, salesValueSatang: 100, goodReturnValueSatang: 100,
      houseStockValueSatang: 300, readyValueSatang: 400, markets: [] };
    const mixed: MorningBriefReport = {
      ...report, produceFinancial: { vegetable: summary, other: { ...summary, salesValueSatang: 900 } },
      purchasePlanning: { strong: empty, surplus: empty, reduce: empty, unknown: empty },
      houseStock: { status: "available", groupCount: 2, totalValueSatang: 600, items: [
        { productName: "ใบกุยช่าย", category: "ไม่ระบุหมวด", unit: "แพค", quantity: 3, unitPriceSatang: 100, valueSatang: 300 },
        { productName: "หมอนทอง", category: "ผลไม้", unit: "โล", quantity: 3, unitPriceSatang: 100, valueSatang: 300 },
      ] },
    };
    const tree = MorningBriefA4Doc({ report: mixed, generatedAt: new Date("2026-10-07T08:00:00+07:00") });
    const text = collectText(tree);
    expect(text).toContain("ยอดขายยืนยันแล้ว");
    expect(text).toContain("มูลค่าสินค้ารอจัดหมวด");
    expect(text).not.toContain("สรุปอื่นๆคงเหลือเพื่อสั่งซื้อ");
    expect(text).toContain("หมวดผลไม้ -");
    expect(text).toContain("หมวดผัก -");
    expect(text).not.toContain("หมวดอื่นๆ -");
    expect(text).not.toContain("ไม่ระบุหมวด");
    expect(text.indexOf("หมอนทอง")).toBeGreaterThan(text.indexOf("หมวดผลไม้ -"));
    expect(text.indexOf("หมอนทอง")).toBeLessThan(text.indexOf("หมวดผัก -"));
    expect(text.indexOf("ใบกุยช่าย")).toBeGreaterThan(text.indexOf("หมวดผัก -"));
    registerFonts();
    const buffer = await renderToBuffer(tree);
    expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
  });

  test("uses deterministic date-based PDF and reference paths", () => {
    expect(morningBriefPdfFilename("2026-09-19")).toBe("morning-brief-2026-09-19.pdf");
    expect(morningBriefPdfPath("2026-09-19")).toBe("2026-09-19/morning-brief-2026-09-19.pdf");
    expect(morningBriefReferencePath("2026-09-19")).toBe("2026-09-19/morning-brief-2026-09-19.ref.json");
  });

  test("builds stable daily reference data from the same Morning Brief report", () => {
    const generatedAt = new Date("2026-09-20T08:00:00+07:00");
    const ref = buildMorningBriefReferenceData(report, generatedAt, {
      bucket: "morning-brief-pdfs",
      path: morningBriefPdfPath(report.businessDate),
      filename: morningBriefPdfFilename(report.businessDate),
    });

    expect(ref.schemaVersion).toBe(MORNING_BRIEF_REFERENCE_SCHEMA_VERSION);
    expect(ref.businessDate).toBe("2026-09-19");
    expect(ref.generatedAt).toBe(generatedAt.toISOString());
    expect(ref.pdf.path).toBe("2026-09-19/morning-brief-2026-09-19.pdf");
    expect(ref.report).toBe(report);
  });

  test("LINE download message contains the signed URL and expiry hint", () => {
    const text = morningBriefPdfLineMessage("https://example.test/signed.pdf");
    expect(text).toContain("PDF สำหรับพิมพ์ A4");
    expect(text).toContain("https://example.test/signed.pdf");
    expect(text).toContain("7 วัน");
  });

  test("shows the missing House Stock as pending without fabricating Stock plus good returns", async () => {
    const missingStock: MorningBriefReport = {
      ...report,
      houseStock: { status: "missing" },
      fruitFinancial: { ...report.fruitFinancial!, houseStockValueSatang: null, readyValueSatang: null },
    };
    const doc = MorningBriefA4Doc({ report: missingStock, generatedAt: new Date("2026-10-13T08:00:00+07:00") });
    const text = collectText(doc);
    expect(text).toContain("รอข้อมูล");
    expect(text).toContain("รอยอดบ้าน");
    expect(text).toContain("ยังไม่มียอดบ้าน");
    expect(text).not.toContain("ยังไม่มี Stock บ้านที่ปิดยืนยัน");
    expect(text).toContain("60,755.83");
    expect(text).not.toContain("ยอดพร้อมขายยังสรุปไม่ได้");
    registerFonts();
    const buffer = await renderToBuffer(doc);
    expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
  });

  test("still shows financial Stock and ready totals when an authoritative snapshot exists", () => {
    const text = collectText(MorningBriefA4Doc({ report, generatedAt: new Date("2026-09-20T08:00:00+07:00") }));
    expect(text).toContain("10,033.20");
    expect(text).toContain("70,789.03");
    expect(text).not.toContain("ยอดพร้อมขายยังสรุปไม่ได้");
  });
  test("restores whole-day sales on page one before splitting the 13 October categories", async () => {
    const fruit = {
      withdrawalValueSatang: 4_378_553,
      salesValueSatang: 1_125_352, pendingReviewSalesSatang: 50_000,
      goodReturnValueSatang: 3_235_524,
      houseStockValueSatang: null, readyValueSatang: null, markets: [],
    };
    const vegetable = {
      withdrawalValueSatang: 37_000,
      salesValueSatang: 11_000,
      goodReturnValueSatang: 26_000,
      houseStockValueSatang: null, readyValueSatang: null, markets: [],
    };
    const other = {
      withdrawalValueSatang: 875_200,
      salesValueSatang: 263_800,
      goodReturnValueSatang: 611_400,
      houseStockValueSatang: null, readyValueSatang: null, markets: [],
    };
    const daily: MorningBriefReport = {
      ...report,
      businessDate: "2026-10-13",
      sales: {
        ...report.sales,
        totalSalesSatang: 1_450_152,
        confirmedSalesSatang: 1_400_152,
        pendingReviewSalesSatang: 50_000,
        valueAuthoritative: false,
      adjustmentSatang: 0,
      },
      produceFinancial: { fruit, vegetable, other },
      fruitFinancial: fruit,
      houseStock: { status: "missing" },
    };
    const doc = MorningBriefA4Doc({ report: daily, generatedAt: new Date("2026-10-14T08:05:00+07:00") });
    const text = collectText(doc);
    const normalized = text.replace(/\s+/g, " ").trim();
    expect(text).toContain("ยอดขายยืนยันแล้ว");
    expect(text).toContain("14,001.52");
    expect(text.indexOf("14,001.52")).toBeLessThan(text.indexOf("หมวดผลไม้ -"));
    expect(normalized).toContain("ยืนยันแล้ว 14,001.52 บาท");
    expect(normalized).toContain("รอตรวจ 500.00 บาท");
    expect(normalized).toContain("ยอดขายยืนยันแล้ว 11,253.52 บาท");
    expect(normalized).toContain("ยอดขายยืนยันแล้ว 110.00 บาท");
    expect(normalized).toContain("มูลค่าสินค้ารอจัดหมวด 2,638.00 บาท");
    expect(text).not.toContain("สรุปอื่นๆคงเหลือเพื่อสั่งซื้อ");
    expect(text).not.toContain("ต่างจากยอดขายยืนยันแล้วในระบบ");
    registerFonts();
    const buffer = await renderToBuffer(doc);
    expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
  });

  test("places fruit and vegetable money fields directly above their own stock table, never on the overview cover", async () => {
    const fruit = {
      withdrawalValueSatang: 4_832_434, salesValueSatang: 1_548_075, goodReturnValueSatang: 3_284_382,
      houseStockValueSatang: null, readyValueSatang: null,
      markets: [{ marketLabel: "พาซิโอ้ผลไม้", withdrawalValueSatang: 4_832_434,
        salesValueSatang: 1_548_075, goodReturnValueSatang: 3_284_382 }],
    };
    const vegetable = {
      withdrawalValueSatang: 50_000, salesValueSatang: 50_000, goodReturnValueSatang: 0,
      houseStockValueSatang: null, readyValueSatang: null,
      markets: [{ marketLabel: "พาซิโอ้ผลไม้", withdrawalValueSatang: 50_000,
        salesValueSatang: 50_000, goodReturnValueSatang: 0 }],
    };
    const data: MorningBriefReport = {
      ...report, businessDate: "2026-10-11",
      sales: { ...report.sales, totalSalesSatang: 1_598_075, confirmedSalesSatang: 1_598_075,
        pendingReviewSalesSatang: 0, excludedFromSalesCount: 1 },
      produceFinancial: { fruit, vegetable },
      fruitFinancial: fruit,
      houseStock: { status: "missing" },
      purchasePlanning: {
        ...report.purchasePlanning,
        strong: { count: 2, productNames: ["มังคุด", "มะเขือราชินี"], items: [
          { productName: "มังคุด", originalProductName: null, category: "ผลไม้", unit: "โล",
            uncertaintyReasons: [], marketStockQuantity: 3, houseStockQuantity: null, totalRemainingQuantity: null },
          { productName: "มะเขือราชินี", originalProductName: null, category: "ผัก", unit: "โล",
            uncertaintyReasons: [], marketStockQuantity: 2.2, houseStockQuantity: null, totalRemainingQuantity: null },
        ] },
        surplus: { count: 0, productNames: [], items: [] },
      },
    };
    const doc = MorningBriefA4Doc({ report: data, generatedAt: new Date("2026-10-12T08:00:00+07:00") });
    const fragment = (doc as React.ReactElement<{ children: React.ReactNode }>).props.children;
    const pages = React.Children.toArray((fragment as React.ReactElement<{ children: React.ReactNode }>).props.children);
    expect(pages).toHaveLength(3);
    const cover = collectText(pages[0]).replace(/\s+/g, " ");
    const detail = collectText(pages[2]).replace(/\s+/g, " ");
    for (const amount of ["15,980.75", "48,824.34", "32,843.82"]) expect(cover).toContain(amount);
    for (const phrase of ["หมวดผลไม้", "หมวดผัก"]) {
      expect(cover).not.toContain(phrase);
      expect(detail).toContain(phrase);
    }
    const fruitHeader = detail.indexOf("หมวดผลไม้ -");
    const fruitKpis = detail.indexOf("ยอดขายยืนยันแล้ว", fruitHeader);
    const fruitTable = detail.indexOf("หน่วย", fruitKpis);
    const vegHeader = detail.indexOf("หมวดผัก -");
    const vegKpis = detail.indexOf("ยอดขายยืนยันแล้ว", vegHeader);
    const vegTable = detail.indexOf("หน่วย", vegKpis);
    expect(fruitHeader).toBeGreaterThanOrEqual(0);
    expect(fruitKpis).toBeGreaterThan(fruitHeader);
    expect(fruitTable).toBeGreaterThan(fruitKpis);
    expect(vegHeader).toBeGreaterThan(fruitTable);
    expect(vegKpis).toBeGreaterThan(vegHeader);
    expect(vegTable).toBeGreaterThan(vegKpis);
    for (const phrase of ["48,324.34", "32,843.82", "สต็อกที่บ้าน", "รอข้อมูล",
      "รอยอดบ้าน", "คงเหลือพร้อมขาย", "500.00", "0.00"]) expect(detail).toContain(phrase);
    expect(cover).toContain("ยืนยันแล้ว");
    expect(cover).toContain("รอตรวจ");
    expect(collectText(pages[1])).toContain("รายละเอียดการตรวจข้อมูล");
    expect(detail).not.toContain("คำอธิบายตัวเลข");
    registerFonts();
    const buffer = await renderToBuffer(doc);
    expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
  });

  test("balances all five KPI cards with concise titles and no overflowing old labels", () => {
    const text = collectText(MorningBriefA4Doc({ report, generatedAt: new Date("2026-10-16T08:00:00+07:00") }));
    for (const title of ["ยอดขายยืนยันแล้ว", "ยอดเบิกไปขาย", "ยอดชั่งคืนดี", "สต็อกที่บ้าน", "คงเหลือพร้อมขาย"]) {
      expect(text).toContain(title);
    }
    expect(text).not.toContain("รวมทุกสินค้าที่เบิกออกไปขายเมื่อวาน");
    expect(text).not.toContain("ชั่งคืนดีจากตลาด + Stock บ้าน");
  });

  test("shows an informational A4 page, not a fabricated zero sale, when no produce arrived", async () => {
    const empty: MorningBriefReport = {
      ...report,
      sales: { ...report.sales, totalSalesSatang: 0, confirmedSalesSatang: 0,
        pendingReviewSalesSatang: 0, valueAuthoritative: true },
      produceReadiness: { transactionCount: 0, markets: [] },
      produceFinancial: {},
      fruitFinancial: undefined,
      houseStock: { status: "missing" },
      whiteSheetStatus: "missing",
    };
    const doc = MorningBriefA4Doc({ report: empty, generatedAt: new Date("2026-10-16T08:00:00+07:00") });
    const text = collectText(doc);
    expect(text).toContain("ยังไม่มีข้อมูลสำหรับสรุปยอดขาย");
    expect(text).toContain("รายการเบิกสินค้า");
    expect(text).toContain("ยังไม่มีข้อมูล");
    expect(text).toContain("สถานะข้อมูลแต่ละส่วน");
    expect(text).toContain("การอ่านรายงานฉบับนี้");
    expect(text).toContain("ใบขาว");
    expect(text).toContain("ยังไม่มีใบขาวที่บันทึกยืนยันได้");
    expect(text).not.toContain("0.00 บาท");
    registerFonts();
    const bytes = await renderToBuffer(doc);
    expect((bytes.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(2);
  });

  test("separates confirmed, pending and unavailable values on the cover and detail pages", () => {
    const withPending: MorningBriefReport = {
      ...report,
      sales: { ...report.sales, excludedFromSalesCount: 2, valueAuthoritative: false },
      produceFinancial: { fruit: report.fruitFinancial! },
    };
    const doc = MorningBriefA4Doc({ report: withPending, generatedAt: new Date("2026-10-14T08:00:00+07:00") });
    const fragment = (doc as React.ReactElement<{ children: React.ReactNode }>).props.children;
    const pages = React.Children.toArray((fragment as React.ReactElement<{ children: React.ReactNode }>).props.children);
    expect(pages).toHaveLength(3);
    const cover = collectText(pages[0]);
    const details = collectText(pages[2]);
    expect(cover).toContain("ยอดขายยืนยันแล้ว");
    expect(cover).toContain("1,234.56");
    for (const text of ["ยอดขายยืนยันแล้ว"]) {
      expect(cover).toContain(text);
    }
    expect(details).toContain("ยอดขายยืนยันแล้ว");
    expect(cover).toContain("ยอดรอตรวจ");
    expect(collectText(pages[1])).toContain("ยอดปรับราคา");
    expect(collectText(pages[1]).replace(/\s+/g, " ")).toContain("มี 2 รายการที่คำนวณยอดขายไม่ได้");
  });

  test("warns when category sums disagree with the authoritative daily sales instead of silently replacing it", () => {
    const daily: MorningBriefReport = {
      ...report,
      produceFinancial: {
        fruit: { ...report.fruitFinancial!, salesValueSatang: 1_000 },
        vegetable: { ...report.fruitFinancial!, salesValueSatang: 2_000 },
        other: { ...report.fruitFinancial!, salesValueSatang: 3_000 },
      },
      sales: { ...report.sales, totalSalesSatang: 7_000, confirmedSalesSatang: 7_000, pendingReviewSalesSatang: 0 },
    };
    const text = collectText(MorningBriefA4Doc({ report: daily, generatedAt: new Date("2026-10-14T08:05:00+07:00") }));
    expect(text).toContain("ยอดขายยืนยันแล้ว");
    expect(text.replace(/\s+/g, " ")).toContain("ยอดแยกหมวดรวม 60.00 บาท ต่างจากยอดขายยืนยันแล้วในระบบ");
    expect(text.replace(/\s+/g, " ")).toContain("70.00 บาท");
  });

  test("retains the daily sales headline when no financial section is available", () => {
    const daily: MorningBriefReport = {
      ...report,
      produceFinancial: {},
      fruitFinancial: undefined,
      sales: { ...report.sales, totalSalesSatang: 12_345, confirmedSalesSatang: 12_345, pendingReviewSalesSatang: 0 },
    };
    const text = collectText(MorningBriefA4Doc({ report: daily, generatedAt: new Date("2026-10-14T08:05:00+07:00") }));
    expect(text).toContain("ยอดขายยืนยันแล้ว");
    expect(text.replace(/\s+/g, " ")).toContain("123.45 บาท");
    expect(text).not.toContain("ยังไม่มีข้อมูลสินค้าในระบบ");
  });

  test("shows yesterday sales total in the top KPI row", () => {
    const text = collectText(MorningBriefA4Doc({ report, generatedAt: new Date("2026-09-19T08:00:00+07:00") }));
    expect(text).toContain("ยอดขายยืนยันแล้ว");
    expect(text).toContain("22,511.58");
  });

  test("keeps five operational KPIs and drops the explanatory prose", () => {
    const text = collectText(MorningBriefA4Doc({ report, generatedAt: new Date("2026-09-19T08:00:00+07:00") }));
    expect(text).toContain("คงเหลือพร้อมขาย");
    expect(text).toContain("ชั่งคืนดี + สต็อกบ้าน");
    expect(text).not.toContain("คงเหลือพร้อมขาย (ชั่งคืนดี + บ้าน)");
    expect(text).toContain("สต็อกที่บ้าน");
    expect(text).not.toContain("คำอธิบายตัวเลข");
    expect(text).not.toContain("มูลค่าสินค้าที่นำออกตลาดก่อนเริ่มขาย");
  });

  test("uses the requested stock columns and remaps บ้านเจ๊, market, then total", () => {
    const layoutReport: MorningBriefReport = { ...report, businessDate: "2026-09-22" };
    const text = collectText(MorningBriefA4Doc({ report: layoutReport, generatedAt: new Date("2026-09-23T08:00:00+07:00") }));
    const normalized = text.replace(/\s+/g, " ").trim();
    expect(normalized).toContain("หมวดผลไม้ - 22 กันยายน 2569");

    expect(normalized).toContain("รายการ / หน่วย บ้านเจ๊ ในตลาด รวมคงเหลือ");

    const apple = text.indexOf("แอปเปิ้ล");
    const house = text.indexOf("40", apple);
    const market = text.indexOf("372", house);
    const total = text.indexOf("412", market);
    expect(apple).toBeGreaterThanOrEqual(0);
    expect(house).toBeGreaterThan(apple);
    expect(market).toBeGreaterThan(house);
    expect(total).toBeGreaterThan(market);
  });

  test("renders only non-empty categories in order and keeps house-only products visible", () => {
    const categoryReport: MorningBriefReport = {
      ...report,
      houseStock: {
        status: "available",
        groupCount: 3,
        totalValueSatang: 1_000,
        items: [
          { productName: "เห็ดนางฟ้า", category: "เห็ด", unit: "กก.", quantity: 3, unitPriceSatang: 100, valueSatang: 300 },
          { productName: "ปลาทู", category: "ปลา / อาหารแห้ง / ของแห้ง", unit: "ตัว", quantity: 5, unitPriceSatang: 100, valueSatang: 500 },
          { productName: "สินค้าใหม่", category: "พิเศษ", unit: "ถุง", quantity: 2, unitPriceSatang: 100, valueSatang: 200 },
        ],
      },
    };
    const text = collectText(MorningBriefA4Doc({ report: categoryReport, generatedAt: new Date("2026-09-20T08:00:00+07:00") }));
    const headings = [
      "หมวดผลไม้ - 19 กันยายน 2569",
      "หมวดผัก - 19 กันยายน 2569",
      "หมวดอื่นๆ - 19 กันยายน 2569",
    ];
    const positions = headings.map((heading) => text.indexOf(heading));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(text).not.toContain("หมวดทุเรียน");
    expect(text).not.toContain("ยังไม่มีข้อมูลสินค้า");
    expect(text.indexOf("เห็ดนางฟ้า")).toBeGreaterThan(text.indexOf("หมวดผัก"));
    expect(text.indexOf("ปลาทู")).toBeGreaterThan(text.indexOf("หมวดอื่นๆ"));
    expect(text.indexOf("สินค้าใหม่")).toBeGreaterThan(text.indexOf("หมวดอื่นๆ"));
  });

  test("skips a category with no rows", () => {
    const text = collectText(MorningBriefA4Doc({ report, generatedAt: new Date("2026-09-20T08:00:00+07:00") }));
    expect(text).toContain("หมวดผลไม้ - 19 กันยายน 2569");
    expect(text).not.toContain("หมวดทุเรียน");
    expect(text).not.toContain("ยังไม่มีข้อมูลสินค้า");
  });

  test("retains known zero quantities instead of hiding them", () => {
    const zeroOnlyReport: MorningBriefReport = {
      ...report,
      houseStock: {
        status: "available",
        groupCount: 1,
        totalValueSatang: 0,
        items: [
          { productName: "ขนมจีน", category: "ของแห้ง", unit: "ถุง", quantity: 0, unitPriceSatang: 100, valueSatang: 0 },
        ],
      },
    };
    const text = collectText(MorningBriefA4Doc({ report: zeroOnlyReport, generatedAt: new Date("2026-09-20T08:00:00+07:00") }));
    expect(text).toContain("หมวดอื่นๆ");
    expect(text).toContain("ขนมจีน");
    expect(text).not.toContain("ยังไม่มีข้อมูลสินค้า");
  });

  test("keeps a category when at least one row has a positive quantity", () => {
    const mixedReport: MorningBriefReport = {
      ...report,
      houseStock: {
        status: "available",
        groupCount: 2,
        totalValueSatang: 200,
        items: [
          { productName: "ขนมจีน", category: "ของแห้ง", unit: "ถุง", quantity: 0, unitPriceSatang: 100, valueSatang: 0 },
          { productName: "ปลาทู", category: "ของแห้ง", unit: "ตัว", quantity: 2, unitPriceSatang: 100, valueSatang: 200 },
        ],
      },
    };
    const text = collectText(MorningBriefA4Doc({ report: mixedReport, generatedAt: new Date("2026-09-20T08:00:00+07:00") }));
    expect(text).toContain("หมวดอื่นๆ - 19 กันยายน 2569");
    expect(text).toContain("ขนมจีน");
    expect(text).toContain("ปลาทู");
  });

  test("recalculates total pages and footer page numbers after skipped categories", async () => {
    const zeroOnlyReport: MorningBriefReport = {
      ...report,
      houseStock: {
        status: "available",
        groupCount: 1,
        totalValueSatang: 0,
        items: [
          { productName: "ขนมจีน", category: "ของแห้ง", unit: "ถุง", quantity: 0, unitPriceSatang: 100, valueSatang: 0 },
        ],
      },
    };
    const doc = MorningBriefA4Doc({ report: zeroOnlyReport, generatedAt: new Date("2026-09-20T08:00:00+07:00") });

    registerFonts();
    const buffer = await renderToBuffer(doc);
    const totalPages = (buffer.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    // The clean executive summary has its own page; stock follows on page two.
    expect(totalPages).toBeGreaterThanOrEqual(3);

    // Both document sections have page-number footers with the same total.
    const footerRenders = collectRenderCallbacks(doc);
    expect(footerRenders).toHaveLength(3);
    expect(footerRenders[0]?.({ pageNumber: 1, totalPages })).toBe(`หน้า 1/${totalPages}`);
    expect(footerRenders[1]?.({ pageNumber: 2, totalPages })).toBe(`หน้า 2/${totalPages}`);
  });

  test("flows a long category as one table with every row exactly once", async () => {
    const items = Array.from({ length: 31 }, (_, index) => ({
      productName: PRODUCT_CODE_ENTRIES.filter((entry) => entry.enabled && entry.category === "ผลไม้")[index]!.canonicalName,
      originalProductName: null,
      category: "ผลไม้",
      unit: "กก.",
      uncertaintyReasons: [],
      marketStockQuantity: index + 1,
      houseStockQuantity: 0,
      totalRemainingQuantity: index + 1,
    }));
    const pagedReport: MorningBriefReport = {
      ...report,
      purchasePlanning: {
        strong: { count: items.length, productNames: items.map((item) => item.productName), items },
        surplus: { count: 0, productNames: [], items: [] },
        reduce: { count: 0, productNames: [], items: [] },
        unknown: { count: 0, productNames: [], items: [] },
      },
      houseStock: { status: "missing" },
    };
    const text = collectText(MorningBriefA4Doc({ report: pagedReport, generatedAt: new Date("2026-09-20T08:00:00+07:00") }));
    // One heading per category; the fixed column header repeats on each
    // physical page instead of artificial 15-row "1/3" sections.
    expect((text.match(/หมวดผลไม้ - 19 กันยายน 2569/g) ?? []).length).toBe(1);
    expect(text).not.toContain("หมวดผลไม้ 1/");
    const tokens = text.split(/\s+/);
    for (const item of items) {
      expect(tokens.filter((token) => token === item.productName)).toHaveLength(1);
    }
    expect((text.match(/รวม \(กก\.\)/g) ?? []).length).toBe(1);
    expect(text.replace(/\s+/g, " ")).toContain("รวม (กก.) 0 496 496");

    registerFonts();
    const buffer = await renderToBuffer(
      <MorningBriefA4Doc report={pagedReport} generatedAt={new Date("2026-09-20T08:00:00+07:00")} />,
    );
    // Executive cover comes first; detail tables still flow without a new page per category.
    expect((buffer.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBeLessThanOrEqual(8);
  });

  test("packs the 11 October shape without empty vegetable-finance pages or lost stock rows", async () => {
    const zeroFinancial = {
      withdrawalValueSatang: 0, salesValueSatang: 0, goodReturnValueSatang: 0,
      houseStockValueSatang: null, readyValueSatang: null,
      markets: [{ marketLabel: "พาซิโอ้ผลไม้", withdrawalValueSatang: 0, salesValueSatang: 0, goodReturnValueSatang: 0 }],
    };
    const marketLabels = ["พาซิโอ้ผลไม้", "ราชพฤกษ์", "โรงถ่าน", "วัดตะกล่ำ", "วัดทุ่งลานนา"];
    const fruitItems = PRODUCT_CODE_ENTRIES
      .filter((entry) => entry.enabled && entry.category === "ผลไม้")
      .slice(0, 25)
      .map((entry, index) => ({
        productName: entry.canonicalName, originalProductName: null,
        category: "ผลไม้", unit: "โล", uncertaintyReasons: [],
        marketStockQuantity: index + 1, houseStockQuantity: null, totalRemainingQuantity: null,
      }));
    const layoutReport: MorningBriefReport = {
      ...report,
      businessDate: "2026-10-11",
      produceFinancial: {
        fruit: {
          ...report.fruitFinancial!,
          markets: marketLabels.map((marketLabel, index) => ({
            marketLabel, withdrawalValueSatang: 100_000 + index * 1000,
            salesValueSatang: 25_000 + index * 1000, goodReturnValueSatang: 75_000,
          })),
        },
        vegetable: zeroFinancial,
        other: {
          withdrawalValueSatang: 374_000, salesValueSatang: 98_400, goodReturnValueSatang: 275_600,
          houseStockValueSatang: null, readyValueSatang: null,
          markets: marketLabels.map((marketLabel) => ({
            marketLabel, withdrawalValueSatang: 74_800,
            salesValueSatang: 19_680, goodReturnValueSatang: 55_120,
          })),
        },
      },
      purchasePlanning: {
        strong: { count: fruitItems.length, productNames: fruitItems.map((item) => item.productName), items: fruitItems },
        surplus: { count: 0, productNames: [], items: [] },
        reduce: { count: 0, productNames: [], items: [] },
        unknown: { count: 0, productNames: [] },
      },
      houseStock: {
        status: "available", groupCount: 2, totalValueSatang: 0,
        items: [
          { productName: "มะเขือราชินี", category: "ผัก", unit: "โล", quantity: 2.2, unitPriceSatang: 0, valueSatang: 0 },
          { productName: "ปลาทู", category: "ของแห้ง", unit: "ตัว", quantity: 5, unitPriceSatang: 0, valueSatang: 0 },
        ],
      },
    };
    const doc = MorningBriefA4Doc({ report: layoutReport, generatedAt: new Date("2026-10-12T08:05:00+07:00") });
    const text = collectText(doc);
    expect(text).toContain("ยอดขายยืนยันแล้ว");
    expect(text).toContain("มูลค่าสินค้ารอจัดหมวด");
    expect(text).not.toContain("สรุปอื่นๆคงเหลือเพื่อสั่งซื้อ");
    expect(text).toContain("ยอดขายยืนยันแล้ว");
    expect(text).toContain("หมวดผัก");
    expect(text).toContain("มะเขือราชินี");
    expect(text).toContain("2.2");
    expect(text).toContain("หมวดอื่นๆ");
    expect(text).toContain("ปลาทู");
    expect(text).toContain("พาซิโอ้ผลไม้");
    for (const item of fruitItems) expect(text).toContain(item.productName);
    registerFonts();
    const buffer = await renderToBuffer(doc);
    expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
    const pages = (buffer.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    // One executive cover plus flow-paginated financial and stock details.
    // No extra standalone page is forced for the small vegetable stock.
    expect(pages).toBeLessThanOrEqual(9);
    expect(pages).toBeGreaterThanOrEqual(2);
  });

  test("keeps three active financial categories together when space permits", async () => {
    const small = { withdrawalValueSatang: 1000, salesValueSatang: 300,
      goodReturnValueSatang: 700, houseStockValueSatang: null, readyValueSatang: null,
      markets: [{ marketLabel: "ตลาดทดสอบ", withdrawalValueSatang: 1000, salesValueSatang: 300, goodReturnValueSatang: 700 }] };
    const allActive: MorningBriefReport = {
      ...report,
      produceFinancial: { fruit: small, vegetable: small, other: small },
      purchasePlanning: { strong: { count: 0, productNames: [], items: [] }, surplus: { count: 0, productNames: [], items: [] },
        reduce: { count: 0, productNames: [], items: [] }, unknown: { count: 0, productNames: [] } },
      houseStock: { status: "missing" },
    };
    const doc = MorningBriefA4Doc({ report: allActive, generatedAt: new Date("2026-09-20T08:00:00+07:00") });
    const content = collectText(doc);
    for (const label of ["ผลไม้", "ผัก"]) {
      expect(content).toContain(`หมวด${label}`);
      expect(content).not.toContain(`รายการ (${label})`);
    }
    expect(content).not.toContain("สรุปอื่นๆคงเหลือเพื่อสั่งซื้อ");
    expect(content).toContain("มูลค่าสินค้ารอจัดหมวด");
    registerFonts();
    const buffer = await renderToBuffer(doc);
    expect((buffer.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBeLessThanOrEqual(8);
  });

  test("paginates unusually long market tables and stock units without dropping rows", async () => {
    const markets = Array.from({ length: 22 }, (_, i) => ({
      marketLabel: `ตลาดทดสอบ${i + 1}`, withdrawalValueSatang: 2000,
      salesValueSatang: 600, goodReturnValueSatang: 1400,
    }));
    const items = PRODUCT_CODE_ENTRIES
      .filter((entry) => entry.enabled && entry.category === "ผลไม้")
      .slice(0, 20)
      .map((entry, i) => ({
        productName: entry.canonicalName, originalProductName: null,
        category: "ผลไม้", unit: `หน่วย${i}`, uncertaintyReasons: [],
        marketStockQuantity: i + 1, houseStockQuantity: 0, totalRemainingQuantity: i + 1,
      }));
    const busy: MorningBriefReport = {
      ...report,
      fruitFinancial: {
        withdrawalValueSatang: 44_000, salesValueSatang: 13_200,
        goodReturnValueSatang: 30_800, houseStockValueSatang: null,
        readyValueSatang: null, markets,
      },
      purchasePlanning: {
        strong: { count: items.length, productNames: items.map((item) => item.productName), items },
        surplus: { count: 0, productNames: [], items: [] },
        reduce: { count: 0, productNames: [], items: [] },
        unknown: { count: 0, productNames: [] },
      },
      houseStock: { status: "missing" },
    };
    const doc = MorningBriefA4Doc({ report: busy, generatedAt: new Date("2026-09-20T08:00:00+07:00") });
    const text = collectText(doc);
    for (const market of markets) expect(text).toContain(market.marketLabel);
    for (const item of items) expect(text).toContain(item.productName);
    registerFonts();
    const pdf = await renderToBuffer(doc);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThan(2);
  });

  test("falls back to one informational page only when all categories lack real data", async () => {
    const empty: MorningBriefReport = {
      ...report,
      fruitFinancial: undefined,
      produceFinancial: undefined,
      sales: {
        ...report.sales,
        totalSalesSatang: 0, confirmedSalesSatang: 0,
        pendingReviewSalesSatang: 0, adjustmentSatang: 0,
      },
      purchasePlanning: {
        strong: { count: 0, productNames: [], items: [] },
        surplus: { count: 0, productNames: [], items: [] },
        reduce: { count: 0, productNames: [], items: [] },
        unknown: { count: 0, productNames: [] },
      },
      houseStock: { status: "missing" },
    };
    const doc = MorningBriefA4Doc({ report: empty, generatedAt: new Date("2026-09-20T08:00:00+07:00") });
    expect(collectText(doc)).toContain("ยังไม่มีข้อมูลสินค้าในระบบ");
    registerFonts();
    const pdf = await renderToBuffer(doc);
    expect((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(1);
  });

  test("persists one upserted reference sidecar for the business date", async () => {
    const uploads: Array<{
      path: string;
      body: Uint8Array;
      options: { contentType?: string; cacheControl?: string; upsert?: boolean };
    }> = [];
    const bucket = {
      upload: async (
        path: string,
        body: Uint8Array,
        options: { contentType?: string; cacheControl?: string; upsert?: boolean },
      ) => {
        uploads.push({ path, body, options });
        return { error: null };
      },
      createSignedUrl: async () => ({
        data: { signedUrl: "https://example.test/morning-brief.pdf?token=signed" },
        error: null,
      }),
    };
    const fakeSupabase = {
      storage: { from: () => bucket },
    } as unknown as Parameters<typeof createMorningBriefPdfArtifact>[0];
    const generatedAt = new Date("2026-09-20T08:00:00+07:00");

    const artifact = await createMorningBriefPdfArtifact(fakeSupabase, report, generatedAt);

    expect(uploads.map((upload) => upload.path)).toEqual([
      "2026-09-19/morning-brief-2026-09-19.pdf",
      "2026-09-19/morning-brief-2026-09-19.ref.json",
    ]);
    expect(uploads[1]?.options.upsert).toBe(true);
    expect(uploads[1]?.options.contentType).toBe("application/json");
    const saved = JSON.parse(new TextDecoder().decode(uploads[1]?.body));
    expect(saved.businessDate).toBe("2026-09-19");
    expect(saved.generatedAt).toBe(generatedAt.toISOString());
    expect(saved.report.fruitFinancial.readyValueSatang).toBe(7_078_903);
    expect(artifact.referencePath).toBe("2026-09-19/morning-brief-2026-09-19.ref.json");
  });

  test("keeps the clean daily summary separate from the short stock table", async () => {
    registerFonts();
    const buffer = await renderToBuffer(
      <MorningBriefA4Doc report={report} generatedAt={new Date("2026-09-19T08:00:00+07:00")} />,
    );
    expect(buffer.subarray(0, 4).toString("ascii")).toBe("%PDF");
    expect(buffer.length).toBeGreaterThan(5_000);
    expect((buffer.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  test("a replacement lease writes a distinct artifact and invalid paths fail before storage", async () => {
    const paths: string[] = [];
    const client = { storage: { from: () => ({
      upload: async (path: string) => { paths.push(path); return { error: null }; },
      createSignedUrl: async () => ({ data: { signedUrl: "https://example.test/synthetic" }, error: null }),
    }) } } as unknown as Parameters<typeof createMorningBriefPdfArtifact>[0];
    await expect(createMorningBriefPdfArtifact(client, report, new Date(), "../invalid")).rejects.toThrow("invalid morning brief artifact identity");
    expect(paths).toHaveLength(0);
    const prefix = "a".repeat(64);
    const old = await createMorningBriefPdfArtifact(client, report, new Date(), `${prefix}-00000000-0000-4000-8000-000000000001`);
    const replacement = await createMorningBriefPdfArtifact(client, report, new Date(), `${prefix}-00000000-0000-4000-8000-000000000002`);
    expect(old.path).not.toBe(replacement.path);
    expect(new Set(paths).size).toBe(4);
    expect(old.referencePath).toBe(old.path.replace(/\.pdf$/, ".ref.json"));
  });

  test("sums house Stock groups split by unit price instead of keeping only the first", () => {
    const empty = { count: 0, productNames: [], items: [] };
    const split: MorningBriefReport = {
      ...report,
      purchasePlanning: { strong: empty, surplus: empty, reduce: empty, unknown: empty },
      houseStock: { status: "available", groupCount: 2, totalValueSatang: 0, items: [
        { productName: "มังคุด", category: "ผลไม้", unit: "กก.", quantity: 2.25, unitPriceSatang: 8_000, valueSatang: 18_000 },
        { productName: "มังคุด", category: "ผลไม้", unit: "โล", quantity: 3.5, unitPriceSatang: 9_000, valueSatang: 31_500 },
      ] },
    };
    const normalized = collectText(MorningBriefA4Doc({ report: split, generatedAt: new Date("2026-09-20T08:00:00+07:00") }))
      .replace(/\s+/g, " ");
    expect(normalized).toContain("มังคุด (กก.) 5.75 0 5.75");
    expect(normalized).not.toContain("มังคุด 2.25");
    expect((normalized.match(/มังคุด/g) ?? []).length).toBe(1);
  });

  test("labels every stock product row with its own unit, including unknown units", () => {
    const empty = { count: 0, productNames: [], items: [] };
    const labeled: MorningBriefReport = {
      ...report,
      purchasePlanning: { strong: empty, surplus: empty, reduce: empty, unknown: empty },
      houseStock: { status: "available", groupCount: 3, totalValueSatang: 0, items: [
        { productName: "แตงไทย", category: "ผลไม้", unit: "ลูก", quantity: 3, unitPriceSatang: 0, valueSatang: 0 },
        { productName: "มะเขือราชินี", category: "ผัก", unit: "โล", quantity: 2.2, unitPriceSatang: 0, valueSatang: 0 },
        { productName: "สินค้าทดสอบไม่ทราบหน่วย", category: "อื่นๆ", unit: "", quantity: 1, unitPriceSatang: 0, valueSatang: 0 },
      ] },
    };
    const normalized = collectText(MorningBriefA4Doc({
      report: labeled, generatedAt: new Date("2026-09-20T08:00:00+07:00"),
    })).replace(/\s+/g, " ");
    expect(normalized).toContain("แตงไทย (ลูก) 3 0 3");
    expect(normalized).toContain("มะเขือราชินี (กก.) 2.2 0 2.2");
    expect(normalized).toContain("สินค้าทดสอบไม่ทราบหน่วย (ไม่ระบุหน่วย) 1 0 1");
  });

  test("totals โล and กก. rows in one รวม (กก.) row, never two partial rows", () => {
    const planned: MorningBriefReport = {
      ...report,
      houseStock: { status: "available", groupCount: 1, totalValueSatang: 0, items: [
        { productName: "มังคุด", category: "ผลไม้", unit: "กก.", quantity: 4, unitPriceSatang: 100, valueSatang: 400 },
      ] },
    };
    const normalized = collectText(MorningBriefA4Doc({ report: planned, generatedAt: new Date("2026-09-20T08:00:00+07:00") }))
      .replace(/\s+/g, " ");
    // พุทราจีน 0+10.1, แก้วมังกร 0+170 (both โล) and house-only มังคุด 4 กก.
    expect((normalized.match(/รวม \(กก\.\)/g) ?? []).length).toBe(1);
    expect(normalized).toContain("รวม (กก.) 4 180.1 184.1");
    expect(normalized).toContain("รวม (ลูก) 40 372 412");
  });

  test("never clips stock rows: tall tables split across pages and headings keep their rows", async () => {
    const empty = { count: 0, productNames: [], items: [] };
    const items = Array.from({ length: 15 }, (_, i) => ({
      productName: `สินค้าทดสอบ${i} ชื่อยาวมากเป็นพิเศษสำหรับทดสอบการตัดบรรทัดในตาราง`,
      originalProductName: null, category: "อื่นๆ", unit: "ถุง", uncertaintyReasons: [],
      marketStockQuantity: i + 1, houseStockQuantity: null, totalRemainingQuantity: null,
    }));
    const tall: MorningBriefReport = {
      ...report,
      purchasePlanning: { strong: { count: items.length, productNames: [], items }, surplus: empty, reduce: empty, unknown: empty },
      houseStock: { status: "missing" },
    };
    const doc = MorningBriefA4Doc({ report: tall, generatedAt: new Date("2026-09-20T08:00:00+07:00") });

    // Structure: no unbreakable block contains a stock or market table, and
    // every section heading asks react-pdf to keep rows after it.
    const unbreakable: string[] = [];
    const headingPresence: number[] = [];
    let wordBoundaries = 0;
    const walk = (node: React.ReactNode): void => {
      if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return;
      if (Array.isArray(node)) return node.forEach(walk);
      if (!React.isValidElement(node)) return;
      const element = node as React.ReactElement<Record<string, unknown>>;
      if (typeof element.type === "function") {
        return walk((element.type as (props: Record<string, unknown>) => React.ReactNode)(element.props));
      }
      const props = element.props as { wrap?: boolean; minPresenceAhead?: number; children?: React.ReactNode; style?: { fontSize?: number } };
      if (props.style?.fontSize === 0.01) {
        expect(props.children).toBe(" ");
        wordBoundaries++;
      }
      const text = collectText(props.children);
      if (props.wrap === false) unbreakable.push(text);
      if (props.wrap === false && props.minPresenceAhead != null && text.includes("รวมคงเหลือ =")) headingPresence.push(props.minPresenceAhead);
      walk(props.children);
    };
    walk(doc);
    expect(wordBoundaries).toBeGreaterThan(0);
    expect(unbreakable.some(text => text.includes("สินค้าทดสอบ14") && text.includes("รวม (ถุง)"))).toBe(true);
    expect(unbreakable.some((text) => text.includes("สินค้าทดสอบ0") && text.includes("สินค้าทดสอบ1"))).toBe(false);
    // Market and stock rows are individually wrappable, never locked into
    // one huge container that could clip later pages.
    expect(unbreakable.some((text) => text.includes("ทรัพย์พันธ์2") && text.includes("พาซิโอ้ผลไม้"))).toBe(false);
    expect(headingPresence.length).toBeGreaterThanOrEqual(1);
    // Finance-only categories legitimately have minPresenceAhead=0 (no stock table).
    expect(headingPresence.some((points) => points >= 70)).toBe(true);
    expect(headingPresence.every((points) => points === 0 || points >= 70)).toBe(true);

    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
    try {
      registerFonts();
      const pdf = await renderToBuffer(doc);
      expect((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(3);
    } finally {
      console.warn = originalWarn;
    }
    expect(warnings.filter((warning) => warning.includes("can't wrap"))).toEqual([]);
    for (const item of items) expect(collectText(doc).replace(/\s+/g, "")).toContain(item.productName.replace(/\s+/g, ""));
  });
});

test("synthetic scoped PDF keeps document exposure and shows partial verified fruit by market", async () => {
  const day = "2026-08-22";
  const { db, client } = scopeFixture();
  for (const round of db.rows("accountability_rounds")) round.business_date = day;
  const transactions = db.rows("produce_transactions");
  const seeds = [...transactions];
  transactions.splice(0);
  function add(scope: string, kind: string, name: string, quantity: number, unit = "โล") {
    const seed = seeds.find(row => row.accountability_round_id === scope && row.transaction_type === kind)!;
    transactions.push({ ...seed, id: String(transactions.length), transaction_date: day,
      product_name: name, unit, quantity, price_per_unit: 1 });
  }
  for (const session of db.rows("produce_sessions")) session.session_date = day;
  add("durian", "เบิก", "สับปะรดถุง", 8400, "ถุง");
  add("durian", "คืน", "สับปะรดถุง", 2650.50, "ถุง");
  add("fruit", "เบิก", "ผักบุ้ง", 5400.35);
  add("fruit", "คืน", "ผักบุ้ง", 2444.25);
  add("durian", "เบิก", "องุ่นไรออส", 5002);
  for (let i = 0; i < 8; i++) add("durian", "เบิก", "สินค้าใหม่", 1);
  add("durian", "คืน", "องุ่น", 1800.50);
  for (let i = 0; i < 7; i++) add("durian", "คืน", "สินค้าใหม่รับคืน", 1);
  for (const session of db.rows("produce_sessions"))
    session.total_items = transactions.filter(row => row.session_id === session.id).length;
  const result = await loadMorningBriefReport(client, day, "fruit");
  expect(result.fruitCoverage!.all).toMatchObject({count:21, withdrawalSatang:1881035,returnSatang:690225,damageSatang:0});
  expect(result.fruitFinancial?.salesValueSatang).toBe(574950);
  expect(result.verifiedFruitReturns).toEqual([{name:"สับปะรดถุง",unit:"ถุง",quantity:2650.5}]);
  expect(result.fruitFinancial?.markets.reduce((sum, market) => sum + market.salesValueSatang, 0)).toBe(574950);
  const pdf = MorningBriefA4Doc({report: result, generatedAt: new Date("2026-08-23T03:00:00Z")});
  const text = collectText(pdf).replace(/\s+/g," ");
  expect(text).not.toContain("5,749.50");
  expect(text).toContain("11,908.10");
  expect(text).toContain("18,810.35");
  expect(text).toContain("6,902.25");
  expect(text).toContain("รอจัดหมวด");
  expect(text).not.toContain("3,099.00");
  const files = new Map<string, Uint8Array>();
  const storage = { storage: { from: () => ({
    upload: async (path: string, data: Uint8Array) => { files.set(path,data); return {error:null}; },
    createSignedUrl: async () => ({data:{signedUrl:"fixture-only"}}),
  }) } };
  const artifact = await createMorningBriefPdfArtifact(storage as never, result, new Date("2026-08-23T03:00:00Z"));
  const bytes = files.get(artifact.path)!;
  expect(new TextDecoder().decode(bytes.slice(0,4))).toBe("%PDF");
  if (process.env.FRUIT_FIXTURE_PDF) await Bun.write(process.env.FRUIT_FIXTURE_PDF,bytes);
});

test("scheduled opt-in switches layout without replacing the existing fruit renderer", async () => {
  const { client } = scopeFixture();
  const result = await loadMorningBriefReport(client, DATE, "fruit");
  expect(result.marketPdf?.totals.goodReturn.satang).toBe(22000);
  const generatedAt = new Date("2026-10-20T03:00:00Z");
  const old = collectText(MorningBriefA4Doc({ report: result, generatedAt }));
  const scheduled = MorningBriefA4Doc({ report: result, generatedAt, scheduledMarketLayout: true });
  const updated = collectText(scheduled).replace(/\s+/g, " ");
  expect(old).not.toContain("รายงานผลไม้รายตลาด");
  expect(updated).toContain("รายงานผลไม้รายตลาด");
  expect(updated).toContain("220.00");
  expect(updated).toContain("ผักบุ้ง");
  expect(updated).toContain("ผลไม้กล่องและสับปะรดถุง");
  expect(updated).not.toContain("ใบขาว");
  registerFonts();
  expect((await renderToBuffer(scheduled)).subarray(0, 4).toString()).toBe("%PDF");
});

test("registered golden melon uses its own piece quantity and recorded money in the scheduled fruit PDF", async () => {
  const { db, client } = scopeFixture();
  const transactions = db.rows("produce_transactions");
  const seeds = transactions.filter(row => row.accountability_round_id === "fruit");
  transactions.splice(0);
  for (const [name, withdrawn, returned] of [["แตงสีทอง", 6, 2], ["แตงไทย", 5, 3], ["แตงโม", 4, 1]] as const) {
    for (const seed of seeds) {
      transactions.push({ ...seed, id: `${name}-${seed.transaction_type}`, product_name: name, unit: "ลูก",
        quantity: seed.transaction_type === "เบิก" ? withdrawn : returned, price_per_unit: 43 });
    }
  }
  db.seed("accountability_rounds", db.rows("accountability_rounds").filter(row => row.id === "fruit"));
  db.seed("produce_sessions", db.rows("produce_sessions").filter(row => seeds.some(seed => seed.session_id === row.id))
    .map(row => ({ ...row, total_items: 3 })));
  const report = await loadMorningBriefReport(client, DATE, "fruit");
  expect(report.fruitCoverage?.fruit).toMatchObject({ count: 6, withdrawalSatang: 64500, returnSatang: 25800 });
  expect(report.verifiedFruitReturns).toContainEqual({ name: "แตงสีทอง", unit: "ลูก", quantity: 2 });
  expect(report.marketPdf?.returns).toContainEqual(expect.objectContaining({ name: "แตงสีทอง", unit: "ลูก", milli: 2000, satang: 8600 }));
  expect(report.marketPdf?.returns).toHaveLength(3);

  const generatedAt = new Date("2026-10-20T03:00:00Z");
  const doc = MorningBriefA4Doc({ report, generatedAt, scheduledMarketLayout: true });
  const text = collectText(doc);
  for (const name of ["แตงสีทอง", "แตงไทย", "แตงโม"]) expect(text).toContain(name);
  registerFonts();
  expect((await renderToBuffer(doc)).subarray(0, 4).toString()).toBe("%PDF");
});

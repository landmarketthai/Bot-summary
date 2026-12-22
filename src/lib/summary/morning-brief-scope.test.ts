import { describe, expect, test } from "bun:test";
import { DATE, scopeFixture } from "../../../docs/handoffs/split-morning-brief-20261021/fixtures";
import { documentNetLine } from "./morning-brief";
import { reviewedPackReturns } from "@/lib/produce/reviewed-vegetable-documents";
import { canonicalMarketLabel } from "@/lib/market";
import { loadMorningBriefReport, morningBriefReadiness } from "./morning-brief-service";
import { createMorningBriefPdfArtifact, morningBriefPdfPath, morningBriefReferencePath } from "./morning-brief-pdf";
import { morningBriefPdfRetryKey, morningBriefRetryKey, resolveStockSummaryDate } from "./daily-stock-cron";

describe("market-scoped Morning Brief UAT (synthetic, no network)", () => {
  test("market identity, not product classification, partitions every source and all financial fields", async () => {
    const { client, rows, db } = scopeFixture({ damage: true });
    const fruit = await loadMorningBriefReport(client, DATE, "fruit");
    const vegetable = await loadMorningBriefReport(client, DATE, "vegetable");
    const legacy = await loadMorningBriefReport(client, DATE);
    expect(fruit.sales.markets?.map((market) => canonicalMarketLabel(market.marketLabel))).toEqual(["พาซิโอ้ทุเรียน", "พาซิโอ้ผลไม้"]);
    expect(vegetable.sales.markets?.map((market) => canonicalMarketLabel(market.marketLabel))).toEqual(["พาซิโอ้ผัก"]);
    expect(fruit.sales.confirmedSalesSatang + vegetable.sales.confirmedSalesSatang).toBe(legacy.sales.confirmedSalesSatang);
    expect(vegetable.sales.confirmedSalesSatang).toBe(12_000);
    expect(vegetable.salesDetails?.[0]).toMatchObject({ withdrawnQuantity: 10, goodReturnQuantity: 3, damagedReturnQuantity: 1, soldQuantity: 6 });
    expect(vegetable.readiness).toEqual({ status: "ready", reasons: [] });
    expect(vegetable.houseStock).toEqual({ status: "missing" });
    expect(vegetable.produceFinancial?.vegetable?.houseStockValueSatang).toBeNull();
    expect(vegetable.produceFinancial?.vegetable?.readyValueSatang).toBeNull();
    expect(Object.values(vegetable.purchasePlanning).flatMap((group) => group.items ?? []).every((item) => item.houseStockQuantity === null && item.totalRemainingQuantity === null)).toBe(true);
    expect(vegetable.sourceTransactions?.map((row) => row.id).sort()).toEqual(rows.filter((row) => row.accountability_round_id === "vegetable").map((row) => String(row.id)).sort());
    expect(db.appendCalls).toBe(0);
  });

  test.each(["พาซีโอ้ผัก", "ตลาดพาซิโอ้ผัก", "พาชิโอ้ผัก", "พาสิโอ้ผัก"])("reviewed alias %s is included", async (alias) => {
    const report = await loadMorningBriefReport(scopeFixture({ alias }).client, DATE, "vegetable");
    expect(report.readiness?.status).toBe("ready");
    expect(report.sourceTransactions).toHaveLength(2);
  });

  test("round market overrides a misleading transaction display label", async () => {
    const { client } = scopeFixture({ rawMarket: "พาซิโอ้ผลไม้" });
    const vegetable = await loadMorningBriefReport(client, DATE, "vegetable");
    expect(vegetable.sourceTransactions).toHaveLength(2);
    expect(vegetable.sales.confirmedSalesSatang).toBe(14_000);
    expect(vegetable.produceReadiness?.markets[0].marketLabel).toBe("พาซิโอ้ผัก");
  });

  test("voided and superseded evidence cannot re-enter through the archive view", async () => {
    const { client, db } = scopeFixture({ goodReturn: false });
    db.seed("produce_transactions_all", [
      { id: "voided-return", transaction_date: DATE, market_name: "พาซิโอ้ผัก", transaction_type: "คืน", accountability_round_id: "vegetable", voided_at: "2026-10-20T01:00:00Z" },
      { id: "superseded-return", transaction_date: DATE, market_name: "พาซิโอ้ผัก", transaction_type: "คืน", accountability_round_id: "vegetable", voided_at: "2026-10-20T01:00:00Z", replacement_session_id: "replacement" },
    ]);
    const report = await loadMorningBriefReport(client, DATE, "vegetable");
    expect(report.readiness?.status).toBe("not_ready");
    expect(report.sourceTransactions).toHaveLength(1);
    expect(report.sourceTransactions?.[0].id).toBe("vegetable-เบิก");
  });

  test("white-sheet status and reconciliation use the same market scope", async () => {
    const { client, db } = scopeFixture();
    db.seed("digital_white_sheet_cash_entries", [{ business_date: DATE, market_label_normalized: "พาซิโอ้ผลไม้", white_sheet_sales: 0 }]);
    db.seed("transfer_reconciliations", [{ source_id: "Csynthetic", business_date: DATE, submitted_transfer_total: 100,
      checked_slip_total: 100, ai_verified_total: 100, manual_slip_total: 0, difference: 0 }]);
    db.seed("settlement_entries", [{ source_id: "Csynthetic", settlement_date: DATE, market_name: "พาซิโอ้ผลไม้" }]);
    const vegetable = await loadMorningBriefReport(client, DATE, "vegetable");
    const fruit = await loadMorningBriefReport(client, DATE, "fruit");
    expect(vegetable.whiteSheetStatus).toBe("missing");
    expect(vegetable.reconciliation).toEqual({ status: "missing" });
    expect(fruit.whiteSheetStatus).toBe("entered");
    expect(fruit.reconciliation?.status).toBe("available");
  });

  test.each([
    [{ goodReturn: false }, "missing_good_return"],
    [{ withdrawal: false }, "missing_withdrawal"],
    [{ withdrawal: false, goodReturn: false }, "missing_withdrawal"],
    [{ goodReturn: false, damage: true }, "missing_good_return"],
    [{ differentRound: true }, "no_matching_accountability_round"],
  ] as const)("incomplete or different-round evidence is not_ready: %j", async (options, reason) => {
    const report = await loadMorningBriefReport(scopeFixture(options).client, DATE, "vegetable");
    expect(report.readiness?.status).toBe("not_ready");
    expect(report.readiness?.reasons).toContain(reason);
    expect(report.sales.confirmedSalesSatang).toBe(0);
    await expect(createMorningBriefPdfArtifact({} as never, report)).rejects.toThrow("not_ready");
  });

  test("a normal day needs no damage document", async () => {
    const report = await loadMorningBriefReport(scopeFixture().client, DATE, "vegetable");
    expect(report.readiness?.status).toBe("ready");
    expect(report.sales.confirmedSalesSatang).toBe(14_000);
  });

  test("both documents do not override pending return review", async () => {
    const report = await loadMorningBriefReport(scopeFixture({ pending: true }).client, DATE, "vegetable");
    expect(report.readiness?.status).toBe("not_ready");
    expect(report.readiness?.reasons).toContain("unresolved_vegetable_document");
    expect(report.sales.confirmedSalesSatang).toBe(0);
    expect(report.sales.pendingReviewSalesSatang).toBe(12_500);
    expect(report.sales.valueAuthoritative).toBe(false);
  });

  test("unusable quantities remain unavailable despite both document kinds", async () => {
    const report = await loadMorningBriefReport(scopeFixture({ invalidQuantity: true }).client, DATE, "vegetable");
    expect(report.readiness?.status).toBe("ready");
    expect(report.sales.confirmedSalesSatang).toBe(0);
    expect(report.sales.excludedFromSalesCount).toBeGreaterThan(0);
    expect(report.salesDetails?.[0].soldQuantity).toBeNull();
  });

  test("late arrival is attributed to the sale date and a later manual run becomes ready", async () => {
    const { client, db } = scopeFixture({ late: true });
    const lateReturn = db.rows("produce_transactions").find((row) => row.id === "vegetable-คืน")!;
    db.rows("produce_transactions").splice(db.rows("produce_transactions").indexOf(lateReturn), 1);
    expect((await loadMorningBriefReport(client, DATE, "vegetable")).readiness?.status).toBe("not_ready");
    db.rows("produce_transactions").push(lateReturn);
    const report = await loadMorningBriefReport(client, DATE, "vegetable");
    expect(report.readiness?.status).toBe("ready");
    expect(report.businessDate).toBe(DATE);
    expect(resolveStockSummaryDate(null, Date.parse("2026-10-20T14:00:00+07:00"))).toBe(DATE);
    expect(resolveStockSummaryDate(null, Date.parse("2026-10-20T08:00:00+07:00"))).toBe(DATE);
  });

  test("legacy unbound documents never satisfy vegetable readiness", () => {
    expect(morningBriefReadiness([{ accountability_round_id: null, transaction_type: "เบิก" },
      { accountability_round_id: null, transaction_type: "คืน" }], "vegetable").status).toBe("not_ready");
  });

  test("one ready round cannot authorize pairing additional unbound legacy documents", async () => {
    const { client, db } = scopeFixture();
    const copy = db.rows("produce_transactions").filter((row) => row.accountability_round_id === "vegetable")
      .map((row) => ({ ...row, id: `legacy-${row.id}`, accountability_round_id: null }));
    db.rows("produce_transactions").push(...copy);
    const report = await loadMorningBriefReport(client, DATE, "vegetable");
    expect(report.readiness?.status).toBe("not_ready");
    expect(report.readiness?.reasons).toContain("unbound_accountability_round");
    await expect(createMorningBriefPdfArtifact({} as never, report)).rejects.toThrow("not_ready");
  });

  test("PDF and reference paths preserve old consumers and isolate both new scopes", () => {
    const paths = [undefined, "fruit", "vegetable"].flatMap((scope) => [
      morningBriefPdfPath(DATE, scope as "fruit" | "vegetable" | undefined),
      morningBriefReferencePath(DATE, scope as "fruit" | "vegetable" | undefined),
    ]);
    expect(new Set(paths).size).toBe(6);
    expect(paths[0]).toBe(`${DATE}/morning-brief-${DATE}.pdf`);
  });

  test("the real artifact writer keeps each PDF and reference JSON in its own scope", async () => {
    const uploads: { path: string; body: Uint8Array }[] = [];
    const storage = { storage: { from: () => ({
      upload: async (path: string, body: Uint8Array) => { uploads.push({ path, body }); return { error: null }; },
      createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://example.test/${path}` }, error: null }),
    }) } } as unknown as Parameters<typeof createMorningBriefPdfArtifact>[0];
    const { client } = scopeFixture({ damage: true });
    for (const scope of ["fruit", "vegetable"] as const) {
      const report = await loadMorningBriefReport(client, DATE, scope);
      await createMorningBriefPdfArtifact(storage, report, new Date("2026-10-20T14:00:00+07:00"));
    }
    expect(new Set(uploads.map((upload) => upload.path)).size).toBe(4);
    const references = uploads.filter((upload) => upload.path.endsWith(".json"))
      .map((upload) => JSON.parse(new TextDecoder().decode(upload.body)));
    expect(references.map((reference) => reference.report.reportScope)).toEqual(["fruit", "vegetable"]);
    expect(references.every((reference) => reference.report.sourceTransactions.length > 0)).toBe(true);
    expect(uploads.every((upload) => upload.path.includes("-fruit-") || upload.path.includes("-vegetable-"))).toBe(true);
  });

  test("the fruit report separates Hom banana bunches and pieces using recorded prices", async () => {
    const bananaRow = (id: string, name: string, kind: string, unit: string, quantity: number, price: number) => ({
      id, session_id: id, raw_message_id: `raw-${id}`, session_kind: "supplement",
      accountability_round_id: "fruit", market_name: "พาซิโอ้ผลไม้", transaction_date: DATE,
      product_name: name, unit, quantity, transaction_type: kind, base_transaction_type: kind,
      price_per_unit: price, basis_quantity: null, basis_unit: null, basis_price: null,
    });
    const rows = [
      bananaRow("bunch-issued", "กล้วยหอม", "เบิก", "หวี", 2, 80),
      bananaRow("piece-issued", "กล้วยหอมลูก", "เบิก", "ลูก", 13, 7),
      bananaRow("bunch-returned", "กล้วยหอม", "คืน", "หวี", 2, 80),
      bananaRow("piece-returned", "กล่วยหอมลูก", "คืน", "ลูก", 10, 7),
    ];
    const { client, db } = scopeFixture({ extraRows: rows });
    const raw = JSON.stringify(db.rows("produce_transactions"));
    const report = await loadMorningBriefReport(client, DATE, "fruit");
    const bananas = report.salesDetails?.filter(row => row.productName === "กล้วยหอม");
    expect(bananas).toHaveLength(2);
    expect(bananas).toEqual(expect.arrayContaining([
      expect.objectContaining({ unit: "หวี", withdrawnQuantity: 2, goodReturnQuantity: 2, soldQuantity: 0, expectedSalesSatang: 0 }),
      expect.objectContaining({ unit: "ลูก", withdrawnQuantity: 13, goodReturnQuantity: 10, soldQuantity: 3, expectedSalesSatang: 2100 }),
    ]));
    expect(JSON.stringify(db.rows("produce_transactions"))).toBe(raw);

    const missing = await loadMorningBriefReport(scopeFixture({ extraRows: [rows[0]!, rows[3]!] }).client, DATE, "fruit");
    const pending = missing.salesDetails?.filter(row => row.productName === "กล้วยหอม");
    expect(pending).toHaveLength(2);
    expect(pending).toEqual(expect.arrayContaining([
      expect.objectContaining({ unit: "หวี", soldQuantity: null, expectedSalesSatang: null, reasons: expect.arrayContaining(["missing_return_evidence"]) }),
      expect.objectContaining({ unit: "ลูก", soldQuantity: null, expectedSalesSatang: null, reasons: expect.arrayContaining(["return_without_withdrawal"]) }),
    ]));
  });

  const vegetableRow = (id: string, product: string, kind: string, unit: string, quantity: number, price: number) => ({
    id, session_id: id, raw_message_id: `raw-${id}`, session_kind: "supplement",
    accountability_round_id: "vegetable", market_name: "พาซิโอ้ผัก", transaction_date: DATE,
    product_name: product, unit, quantity, transaction_type: kind, base_transaction_type: kind,
    price_per_unit: price, basis_quantity: null, basis_unit: null, basis_price: null,
  });

  test("the vegetable loader retains original tofu units without pairing them", async () => {
    const rows = [
      vegetableRow("sheet-issued", "เต้าหู้แผ่น", "เบิก", "แผ่น", 6, 19),
      vegetableRow("sheet-returned", "เต้าหู้แผ่น", "คืน", "แผ่น", 2, 19),
      vegetableRow("bag-returned", "เต้าหู้แผ่น", "คืน", "ถุง", 3, 19),
      vegetableRow("tube-issued", "เต้าหู้หลอด", "เบิก", "หลอด", 7, 17),
      vegetableRow("piece-issued", "เต้าหู้หลอด", "เบิก", "อัน", 4, 25),
      vegetableRow("tube-returned", "เต้าหู้หลอด", "คืน", "หลอด", 3, 17),
      vegetableRow("piece-returned", "เต้าหู้หลอด", "คืน", "อัน", 1, 25),
      vegetableRow("piece-damaged", "เต้าหู้หลอด", "คืนเสีย", "อัน", 1, 25),
    ];
    const fixtures = scopeFixture({ withdrawal: false, goodReturn: false, extraRows: rows });
    const report = await loadMorningBriefReport(fixtures.client, DATE, "vegetable");
    expect(report.salesDetails).toHaveLength(4);
    expect(report.salesDetails).toEqual(expect.arrayContaining([
      expect.objectContaining({ productName: "เต้าหู้แผ่น", unit: "แผ่น", withdrawnQuantity: 6, goodReturnQuantity: 2, soldQuantity: 4 }),
      expect.objectContaining({ productName: "เต้าหู้แผ่น", unit: "ถุง", goodReturnQuantity: 3, soldQuantity: null }),
      expect.objectContaining({ productName: "เต้าหู้หลอด", unit: "หลอด", withdrawnQuantity: 7, goodReturnQuantity: 3, soldQuantity: 4 }),
      expect.objectContaining({ productName: "เต้าหู้หลอด", unit: "อัน", withdrawnQuantity: 4, goodReturnQuantity: 1, soldQuantity: 2 }),
    ]));
    expect(report.documentTotals?.netSatang).toBe(13_700);
  });

  test("the real vegetable loader matches both pack forms and adjusts only the authorized documentary net", async () => {
    const records = [
      vegetableRow("curry-issue", "ชุดแกงเปราะ", "เบิก", "ชุด", 5, 31),
      vegetableRow("curry-return", "แกงเปอะ", "คืน", "แพค", 3, 31),
      vegetableRow("soup-issue", "ชุดเครื่องต้มจึด", "เบิก", "ชุด", 4, 23),
      vegetableRow("soup-return", "เครื่องต้มจึด", "คืน", "แพค", 2, 23),
      vegetableRow("flower-issue", "ดอกผักปลัง", "เบิก", "โล", 2.3, 50),
      vegetableRow("flower-return", "ดอกผักปลัง", "คืน", "โล", 2.9, 50),
    ];
    const fixtures = scopeFixture({ withdrawal: false, goodReturn: false, extraRows: records });
    const envName = "REVIEWED_VEGETABLE_RETURN_ADJUSTMENT";
    const saved = process.env[envName];
    try {
      delete process.env[envName];
      const raw = await loadMorningBriefReport(fixtures.client, DATE, "vegetable");
      expect(raw.documentTotals?.netSatang).toBe(7800);
      expect(raw.reconciliationDocumentTotals).toBeUndefined();
      expect(raw.sales.confirmedSalesSatang).toBe(10800);
      expect(raw.salesDetails).toContainEqual(expect.objectContaining({
        productName: "ชุดแกงเปราะ", unit: "ชุด", withdrawnQuantity: 5, goodReturnQuantity: 3, soldQuantity: 2,
      }));
      expect(raw.salesDetails).toContainEqual(expect.objectContaining({
        productName: "ชุดเครื่องต้มจึด", unit: "ชุด", withdrawnQuantity: 4, goodReturnQuantity: 2, soldQuantity: 2,
      }));
      const approval = { businessDate: DATE, roundId: "vegetable", withdrawalQuantity: "2.3", returnQuantity: "2.9", unitPrice: "50" };
      process.env[envName] = JSON.stringify(approval);
      const report = await loadMorningBriefReport(fixtures.client, DATE, "vegetable");
      expect(report.documentTotals).toEqual(raw.documentTotals);
      expect(report.reconciliationDocumentTotals).toMatchObject({ returnSatang: 25400, netSatang: 10800 });
      expect(report.returnAdjustment).toMatchObject({ recordedQuantity: 2.9, appliedQuantity: 2.3, excludedQuantity: 0.6, excludedSatang: 3000 });
      expect(report.salesDetails).toContainEqual(expect.objectContaining({
        productName: "ดอกผักปลัง", goodReturnQuantity: 2.9, reasons: expect.arrayContaining(["returns_exceed_withdrawal"]),
      }));
      expect(documentNetLine(report)).toContain("คืนจริง 2.9 โล ใช้ 2.3 โล แยกส่วนเกิน 0.6 โล");
      expect(report.whiteSheetStatus).toBe(raw.whiteSheetStatus);
      expect(report.reconciliation).toEqual(raw.reconciliation);
      expect((await loadMorningBriefReport(fixtures.client, DATE, "fruit")).returnAdjustment).toBeUndefined();
      for (const stale of [{ businessDate: "2026-10-18" }, { roundId: "other-round" }, { returnQuantity: "3.1" }, { unitPrice: "55" }]) {
        process.env[envName] = JSON.stringify({ ...approval, ...stale });
        expect((await loadMorningBriefReport(fixtures.client, DATE, "vegetable")).returnAdjustment).toBeUndefined();
      }
      expect(fixtures.db.rows("produce_transactions").filter(row => records.some(record => record.id === row.id))).toEqual(records);
    } finally {
      if (saved === undefined) delete process.env[envName]; else process.env[envName] = saved;
    }
  });

  test("reviewed pack matches do not carry across markets or rounds or apply to other products and units", () => {
    const issued = vegetableRow("issued", "ชุดแกงเปราะ", "เบิก", "ชุด", 7, 39);
    const returned = vegetableRow("returned", "แกงเปอะ", "คืน", "แพค", 4, 39);
    const market = (round: string) => round === "vegetable" || round === "another" ? "พาซิโอ้ผัก" : null;
    expect(reviewedPackReturns([issued, returned], market).get("returned")).toEqual({ product_name: "ชุดแกงเปราะ", unit: "ชุด" });
    for (const wrong of [{ market_name: "ตลาดสมมติ" }, { accountability_round_id: "another" },
      { unit: "ถุง" }, { product_name: "แกงเปราะสมมติ" }, { transaction_type: "เบิก" }]) {
      expect(reviewedPackReturns([issued, { ...returned, ...wrong }], market).size).toBe(0);
    }
    expect(reviewedPackReturns([issued, returned], () => null).size).toBe(0);
  });

  test("delivery keys are stable, scope-specific, and PDF-independent of text pagination", () => {
    const fruit = morningBriefPdfRetryKey(DATE, "Csynthetic", "fruit");
    expect(fruit).toBe(morningBriefPdfRetryKey(DATE, "Csynthetic", "fruit"));
    expect(fruit).not.toBe(morningBriefPdfRetryKey(DATE, "Csynthetic", "vegetable"));
    expect(morningBriefRetryKey(DATE, "Csynthetic", 0)).not.toBe(morningBriefRetryKey(DATE, "Csynthetic", 0, undefined, "vegetable"));
    for (let part = 0; part < 5; part++) expect(fruit).not.toBe(morningBriefRetryKey(DATE, "Csynthetic", part));
  });

  test("moving Vegetable from 13:00 to 14:00 keeps the business date and LINE delivery identities", () => {
    const dates = ["13:00", "14:00"].map(time =>
      resolveStockSummaryDate(null, Date.parse(`2026-10-20T${time}:00+07:00`)));
    expect(dates).toEqual([DATE, DATE]);
    const pdfKeys = dates.map(date => morningBriefPdfRetryKey(date, "Csynthetic", "vegetable"));
    expect(new Set(pdfKeys).size).toBe(1);
    for (let part = 0; part < 5; part++) {
      const keys = dates.map(date => morningBriefRetryKey(date, "Csynthetic", part, undefined, "vegetable"));
      expect(new Set(keys).size).toBe(1);
    }
    expect(resolveStockSummaryDate(null, Date.parse("2026-10-20T07:00:00Z"))).toBe(DATE);
  });
});

describe("scheduled fruit PDF recovers reviewed round labels", () => {
  type Market = { id: string; label: string; resolved: string | null; status?: string; date?: string };
  const rowTemplate = scopeFixture().rows[0];
  const product = (market: Market, kind: string, name: string, unit: string, quantity: number, price: number) => ({
    ...rowTemplate,
    id: `${market.id}-${kind}-${name}`, session_id: `${market.id}-${kind}`,
    market_name: market.label, accountability_round_id: market.id, transaction_date: DATE,
    transaction_type: kind, base_transaction_type: kind, product_name: name, unit, quantity, price_per_unit: price,
  });

  const reportFixture = (markets: Market[], rows: ReturnType<typeof product>[]) => {
    const { client, db } = scopeFixture();
    db.seed("accountability_rounds", markets.map(({ id, label, status, date }) =>
      ({ id, market_label: label, status: status ?? "open", business_date: date ?? DATE })));
    db.seed("produce_transactions", rows);
    db.seed("produce_sessions", rows.map(row => ({ id: row.session_id, session_date: DATE,
      session_title: row.market_name, total_items: 1, parser_errors: [], voided_at: null })));
    const rpc = db.rpc.bind(db);
    db.rpc = (name, args) => name !== "morning_brief_context" ? rpc(name, args) : Promise.resolve({
      data: {
        readiness: { status: "ready", reasons: [] },
        roundMarkets: Object.fromEntries(markets.filter(m => m.status !== "cancelled" && !m.date).map(m => [m.id, m.resolved])),
        roundIssues: Object.fromEntries(markets.filter(m => m.status === "cancelled" || m.date)
          .map(m => [m.id, m.date ? "round_date_mismatch" : "cancelled_round"])),
        qaRoundIds: [],
      },
      error: null,
    });
    return client;
  };

  test("loads and renders six markets with exact alias, separate fruit2 and unknown shift, and correct document totals", async () => {
    const markets: Market[] = [
      { id: "a", label: "เฉลิมฯ72", resolved: "เฉลิมฯ72" },
      { id: "b", label: "พาซิโอ้1ผลไม้", resolved: null },
      { id: "c", label: "พาซิโอ้ผลไม้2", resolved: "พาซิโอ้ผลไม้2" },
      { id: "d", label: "ราชพฤกษ์", resolved: "ราชพฤกษ์" },
      { id: "e", label: "โรงถ่าน", resolved: null },
      { id: "f", label: "วัดตะกล่ำ", resolved: "วัดตะกล่ำ" },
    ];
    const rows = markets.flatMap(market => [
      product(market, "เบิก", "มะละกอ", "ลูก", 8, 12),
      product(market, "คืน", "มะละกอ", "ลูก", 3, 12),
      product(market, "คืนเสีย", "มะละกอ", "ลูก", 1, 12),
    ]);
    rows.push(
      product(markets[1], "เบิก", "ผลไม้กล่อง", "กล่อง", 5, 27),
      product(markets[1], "คืน", "ผลไม้กล่อง", "กล่อง", 2, 27),
      product(markets[4], "เบิก", "สับปะรดถุง", "ถุง", 4, 16),
      product(markets[4], "คืน", "สับปะรดถุง", "ถุง", 1, 16),
      product(markets[4], "คืนเสีย", "สับปะรดถุง", "ถุง", 1, 16),
      product(markets[4], "เบิก", "สับปะรด", "ลูก", 2, 30),
      product(markets[4], "คืน", "สับปะรด", "ลูก", 1, 30),
    );
    const report = await loadMorningBriefReport(reportFixture(markets, rows), DATE, "fruit");
    expect(report.unassigned).toBeUndefined();
    expect(new Set(report.sourceTransactions?.map(row => row.id)).size).toBe(rows.length);
    expect(report.sourceTransactions).toHaveLength(rows.length);
    expect(report.marketPdf?.markets.map(row => row.market).sort()).toEqual([
      "เฉลิมฯ72", "พาซิโอ้ผลไม้1", "พาซิโอ้ผลไม้2", "ราชพฤกษ์", "โรงถ่าน (ไม่ระบุกะ)", "วัดตะกล่ำ",
    ].sort());
    expect(report.marketPdf?.totals).toMatchObject({
      withdrawal: { satang: 83_500 }, goodReturn: { satang: 31_600 }, damagedReturn: { satang: 8_800 },
      netSatang: 43_100, netPartial: false,
    });
    expect(report.marketPdf?.special.map(row => [row.product, row.total.withdrawal.milli, row.total.goodReturn.milli, row.total.damagedReturn.milli]))
      .toEqual([["boxes", 5000, 2000, 0], ["bags", 4000, 1000, 1000]]);
    const uploads = new Map<string, Uint8Array>();
    const storage = { storage: { from: () => ({
      upload: async (path: string, body: Uint8Array) => { uploads.set(path, body); return { error: null }; },
      createSignedUrl: async () => ({ data: { signedUrl: "https://example.test/synthetic.pdf" }, error: null }),
    }) } } as unknown as Parameters<typeof createMorningBriefPdfArtifact>[0];
    const artifact = await createMorningBriefPdfArtifact(storage, report, new Date("2026-10-20T10:00:00+07:00"),
      undefined, { scheduledMarketLayout: true });
    expect(new TextDecoder().decode(uploads.get(artifact.path)?.slice(0, 5))).toBe("%PDF-");
    expect(uploads.size).toBe(2);
  });

  test("requires same-round fruit evidence, refuses mixed, cancelled and lookalike labels, and keeps confirmed charcoal rounds separate", async () => {
    const charcoal = (id: string, status?: string, date?: string): Market => ({ id, label: "โรงถ่าน", resolved: null, status, date });
    const markets = [
      charcoal("first"), charcoal("second"), charcoal("issue-only"), charcoal("return-only"), charcoal("mixed"),
      charcoal("cancelled", "cancelled"), charcoal("other-day", "open", "2026-10-18"),
      { id: "paseo-like", label: "พาซิโอ้1ผลไม้พิเศษ", resolved: null },
      { id: "veg", label: "พาซิโอ้ผัก", resolved: "พาซิโอ้ผัก" },
      charcoal("wrong-unit"),
    ];
    const pair = (m: Market) => [product(m, "เบิก", "มะละกอ", "ลูก", 5, 10), product(m, "คืน", "มะละกอ", "ลูก", 3, 10)];
    const rows = markets.flatMap(m => m.id === "issue-only" ? pair(m).slice(0, 1) : m.id === "return-only" ? pair(m).slice(1) : pair(m));
    for (const row of rows) {
      if (row.accountability_round_id === "paseo-like") row.market_name = "พาซิโอ้1ผลไม้";
      if (row.accountability_round_id === "wrong-unit" && row.base_transaction_type === "คืน") row.unit = "โล";
    }
    rows.push(product(markets[4], "เบิก", "ผักบุ้ง", "โล", 2, 14));
    const client = reportFixture(markets, rows);
    const fruit = await loadMorningBriefReport(client, DATE, "fruit");
    expect([...new Set(fruit.sourceTransactions?.map(row => row.accountabilityRoundId))].sort()).toEqual(["first", "second"]);
    expect(fruit.marketPdf?.markets.map(m => [m.market, m.netSatang])).toEqual([
      ["โรงถ่าน (ไม่ระบุกะ) · รอบ 1", 2_000], ["โรงถ่าน (ไม่ระบุกะ) · รอบ 2", 2_000],
    ]);
    expect(fruit.unassigned?.transactionCount).toBe(13);
    const vegetable = await loadMorningBriefReport(client, DATE, "vegetable");
    expect(vegetable.sourceTransactions?.map(row => row.accountabilityRoundId)).toEqual(["veg", "veg"]);
  });
});

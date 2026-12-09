import { describe, expect, mock, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FakeDatabase } from "@/lib/summary/test-fake-supabase";
import { ProduceAlertExportButton } from "@/components/data-quality/ProduceAlertExportButton";
import { ProduceAlertTable } from "@/components/data-quality/ProduceAlertTable";
import { loadProduceAlerts } from "./produce-alerts";

const DATE = "2026-10-20";
const row = (id: string, product: string, overrides = {}) => ({
  id, market_name: "ราชพฤกษ์", accountability_round_id: "round-a", product_name: product,
  unit: "โล", price_per_unit: 25, quantity: 3, transaction_type: "เบิก",
  transaction_date: DATE, item_created_at: DATE, ...overrides,
});

class ReadOnlyDashboardDatabase extends FakeDatabase {
  override from(table: string) {
    if (table !== "produce_transactions") throw new Error("Unexpected database table");
    const query = super.from(table);
    const rejectWrite = () => { throw new Error("Dashboard must never write"); };
    return { ...query, insert: rejectWrite, upsert: rejectWrite, update: rejectWrite, delete: rejectWrite };
  }
}

function fixture() {
  const db = new ReadOnlyDashboardDatabase().seed("produce_transactions", [
    row("unknown-1", "ตัวอย่างสวนทดสอบ"),
    row("unknown-2", "ตัวอย่างสวนทดสอบ", { quantity: 2, price_per_unit: null }),
    row("unknown-3", "ตัวอย่างสวนทดสอบ", { accountability_round_id: "round-b", market_name: "พาซิโอ้ผัก" }),
    row("unknown-4", "ตัวอย่างสวนทดสอบ", { accountability_round_id: "round-c" }),
    row("unbound", "ตัวอย่างไม่ทราบ", { accountability_round_id: "missing" }),
    row("qa", "ตัวอย่างไม่ควรแสดง", { accountability_round_id: "qa" }),
    row("other-date", "ตัวอย่างวันอื่น", { transaction_date: "2026-10-19" }),
    row("alias-issue", "ฝรั่ง"),
    row("alias-return", "ฝรัง", { transaction_type: "คืน" }),
    row("wrong-unit", "ฝรัง", { unit: "ถุง" }),
    row("known-issue", "ส้มจีน"),
    row("unpaired-return", "มะม่วงเบา", { transaction_type: "คืน" }),
    row("recognized-other", "ปลาทู", { unit: "แพค" }),
  ]);
  db.rpc = async (name, args) => {
    if (name !== "morning_brief_context" || args?.p_scope !== "fruit") {
      throw new Error("Dashboard attempted an unexpected RPC");
    }
    db.rpcCalls.push(name);
    return { data: { roundMarkets: {
    "round-a": "ราชพฤกษ์", "round-b": "พาซิโอ้ผัก", "round-c": "ราชพฤกษ์",
  }, qaRoundIds: ["qa"] }, error: null };
  };
  return db;
}

let role: "admin" | "viewer" | null = "admin";
let reads = 0;
let db = fixture();
mock.module("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () =>
    ({ data: { user: role ? { id: "synthetic-user", app_metadata: { role } } : null } }) } }),
  createServiceClient: () => { reads++; return db; },
}));
const { default: page } = await import("@/app/(dashboard)/admin/data-quality/produce/page");
const props = { searchParams: Promise.resolve({ date: DATE }) };
function findElement<Props>(
  node: ReactElement<{ children?: unknown }>, component: (props: Props) => ReactElement,
): ReactElement<Props> | undefined {
  if (node.type === component) return node as ReactElement<Props>;
  const children = [node.props.children].flat(Infinity).filter(child => child && typeof child === "object" && "props" in child);
  for (const child of children) {
    const found = findElement(child as ReactElement<{ children?: unknown }>, component);
    if (found) return found;
  }
}

const panel = (node: ReactElement<{ children?: unknown }>) => findElement(node, ProduceAlertTable);
const exportButton = (node: ReactElement<{ children?: unknown }>) => findElement(node, ProduceAlertExportButton);

describe("authenticated produce alerts", () => {
  test("the admin page groups persisted evidence and labels documentary scope", async () => {
    const view = panel(await page(props));
    expect(view).toBeDefined();
    const alerts = view!.props.alerts;
    const repeated = alerts.filter(alert => alert.originalName === "ตัวอย่างสวนทดสอบ");
    expect(repeated.map(alert => alert.lines.length).sort()).toEqual([1, 1, 2]);
    expect(repeated.find(alert => alert.round === "round-a")?.lines).toMatchObject([
      { id: "unknown-1", quantity: 3, valueSatang: 7500, moneyScope: "fruit_documents" },
      { id: "unknown-2", quantity: 2, valueSatang: null, moneyScope: "missing_value" },
    ]);
    expect(repeated.find(alert => alert.round === "round-b")?.lines[0]?.moneyScope).toBe("vegetable_documents");
    expect(alerts.find(alert => alert.round === "missing")?.lines[0]?.moneyScope).toBe("outside_scope");
    expect(alerts.find(alert => alert.originalName === "ฝรัง")?.unit).toBe("ถุง");
    expect(alerts.find(alert => alert.originalName === "มะม่วงเบา")?.reasons).toContain("unmatched_return");
    const ids = alerts.flatMap(alert => alert.lines.map(line => line.id));
    for (const excluded of ["alias-return", "alias-issue", "qa", "other-date", "recognized-other"]) {
      expect(ids).not.toContain(excluded);
    }
    const html = renderToStaticMarkup(view!);
    expect(html).toContain("อยู่ในยอดเอกสารตลาดผัก");
    expect(html).toContain("ยังไม่มียอดเอกสารที่ใช้ได้");
  });

  test("Markdown from the page includes collapsed evidence, UTF-8 Thai, zero and unknown", async () => {
    const name = "ชื่อทดสอบ ```\n<script> & | \u202e";
    const docs = db.rows("produce_transactions");
    db.seed("produce_transactions", [...docs,
      row("private-doc-id", name, {
        quantity: 0, price_per_unit: 10, transaction_type: "คืน",
        raw_text: "private chat body", raw_message_id: "private raw message ID",
        staff_name: "private staff name", account_number: "private account number",
      }),
    ]);
    try {
      const view = await page(props);
      expect(renderToStaticMarkup(panel(view)!)).toContain("<details><summary");
      const download = exportButton(view);
      expect(download?.props.filename).toBe(`produce-review-${DATE}.md`);
      expect(renderToStaticMarkup(download!)).toContain("Export Markdown (.md)");
      const markdown = new TextDecoder().decode(new TextEncoder().encode(download!.props.markdown));
      expect(markdown).toBe(download!.props.markdown);
      expect(markdown).toContain("รายการสินค้าที่ต้องตรวจสอบ");
      expect(markdown.match(/```/g)).toHaveLength(2);
      for (const excluded of ["<script>", "\u202e", "private-doc-id", "private chat body",
        "private raw message ID", "private staff name", "private account number",
        "unknown-1", "round-a", "ตัวอย่างวันอื่น"]) {
        expect(markdown).not.toContain(excluded);
      }
      const data = JSON.parse(markdown.split("```")[1]!.slice(4));
      expect(data.business_date).toBe(DATE);
      expect(data.groups).toContainEqual({
        recorded_name: name, market: "ราชพฤกษ์", recorded_market: "ราชพฤกษ์",
        round_in_file: expect.stringMatching(/^รอบ [0-9]+$/),
        review_areas: ["classification", "documents"],
        reasons: expect.arrayContaining(["category"]), advisory_spelling_suggestions: [],
        lines: [{
          kind: "คืน", quantity: 0, unit: "โล", recorded_value_baht: "0.00", document_coverage: "fruit_documents",
          price_evidence: { status: "no_comparable_withdrawal", unit: "โล", withdrawal_unit_prices_baht: [], return_unit_price_baht: "10.00" },
        }],
      });
      expect(data.groups).toContainEqual(expect.objectContaining({
        recorded_name: "ตัวอย่างสวนทดสอบ", market: "ราชพฤกษ์",
        lines: [
          { kind: "เบิก", quantity: 3, unit: "โล", recorded_value_baht: "75.00", document_coverage: "fruit_documents" },
          { kind: "เบิก", quantity: 2, unit: "โล", recorded_value_baht: null, document_coverage: "missing_value" },
        ],
      }));
      expect(exportButton(await page(props))?.props.markdown).toBe(markdown);
    } finally {
      db = fixture();
    }
  });

  test("the download button saves the selected page data as a UTF-8 Markdown blob", async () => {
    const { filename, markdown } = exportButton(await page(props))!.props;
    const link = { href: "", download: "", click: mock(() => {}), remove: mock(() => {}) };
    const append = mock(() => {});
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const createUrl = spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic");
    const revokeUrl = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      createElement: () => link, body: { append },
    } });
    Object.defineProperty(globalThis, "window", { configurable: true, value: {
      setTimeout: (callback: () => void) => callback(),
    } });
    try {
      const button = ProduceAlertExportButton({ filename, markdown });
      const { onClick } = button.props as { onClick: () => void };
      onClick();
      const blob = createUrl.mock.calls[0]?.[0];
      if (!(blob instanceof Blob)) throw new Error("Expected a Markdown Blob");
      expect(blob?.type).toBe("text/markdown;charset=utf-8");
      expect(await blob?.text()).toBe(markdown);
      expect(link.download).toBe(filename);
      expect(append).toHaveBeenCalledWith(link);
      expect(link.click).toHaveBeenCalledTimes(1);
      expect(link.remove).toHaveBeenCalledTimes(1);
      expect(revokeUrl).toHaveBeenCalledWith("blob:synthetic");
    } finally {
      if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
      else Reflect.deleteProperty(globalThis, "document");
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
      createUrl.mockRestore();
      revokeUrl.mockRestore();
    }
  });

  test("changing the business date changes the filename and the downloaded data", async () => {
    const otherDate = "2026-10-19";
    const download = exportButton(await page({ searchParams: Promise.resolve({ date: otherDate }) }));
    expect(download?.props.filename).toBe(`produce-review-${otherDate}.md`);
    expect(download?.props.markdown).toContain("ตัวอย่างวันอื่น");
    expect(download?.props.markdown).not.toContain("ตัวอย่างสวนทดสอบ");
  });

  test("reviewed names clear name alerts without dropping independent documentary exceptions", async () => {
    db.seed("produce_transactions", [
      row("juk-issued", "ส้มจุก"),
      row("pineapple-issued", "สับปะรดถุง", { unit: "ถุง" }),
      row("pineapple-returned", "สับปะรดถุง", { unit: "ถุง", transaction_type: "คืน", price_per_unit: 27 }),
      row("grapes-issued", "องุ่นไรออส"),
      row("grapes-returned", "องุ่นไรออส", { transaction_type: "คืน", quantity: 4 }),
      row("separate-grapes", "องุ่นไร้แดง", { transaction_type: "คืน", quantity: 1 }),
      row("green-only", "แอปเปิ้ลเขียว", { unit: "ลูก" }),
      row("plain-return", "แอปเปิ้ล", { unit: "ลูก", transaction_type: "คืน" }),
    ]);
    try {
      const pageView = await page(props);
      const alerts = panel(pageView)!.props.alerts;
      expect(alerts).toHaveLength(4);
      const reasons = Object.fromEntries(alerts.map(alert => [alert.originalName, alert.reasons]));
      expect(reasons).toEqual({
        "สับปะรดถุง": ["return_price_mismatch"],
        "องุ่นไรออส": ["return_above_issue"],
        "องุ่นไร้แดง": ["unmatched_return"],
        "แอปเปิ้ล": ["unmatched_return"],
      });
      const markdown = exportButton(pageView)!.props.markdown;
      expect(markdown).not.toContain('"recorded_name": "ส้มจุก"');
      expect(markdown).toContain('"recorded_value_baht": "81.00"');
    } finally {
      db = fixture();
    }
  });

  test("same-price bag-unit names stay separate in the dashboard and export", async () => {
    db.seed("produce_transactions", [
      row("generic-issue", "สับปะรด", { unit: "ถุง" }),
      row("bag-return", "สับปะรดถุง", { unit: "ถุง", transaction_type: "คืน" }),
      row("exact-issue", "สับปะรดถุง", { unit: "ถุง", accountability_round_id: "round-c" }),
      row("exact-return", "สับปะรดถุง", { unit: "ถุง", transaction_type: "คืน", accountability_round_id: "round-c" }),
    ]);
    try {
      const view = await page(props);
      const alerts = panel(view)!.props.alerts;
      expect(alerts).toHaveLength(2);
      expect(alerts).toContainEqual(expect.objectContaining({
        originalName: "สับปะรด", reasons: ["pineapple_form_review"],
      }));
      expect(alerts).toContainEqual(expect.objectContaining({
        originalName: "สับปะรดถุง", reasons: ["unmatched_return"],
      }));
      const markdown = exportButton(view)!.props.markdown;
      expect(markdown).toContain('"recorded_name": "สับปะรด"');
      expect(markdown).toContain('"recorded_name": "สับปะรดถุง"');
      expect(markdown.match(/"recorded_value_baht": "75.00"/g)).toHaveLength(2);
    } finally {
      db = fixture();
    }
  });

  test("the page and Markdown show all same-unit withdrawal prices and preserve amounts and badges", async () => {
    const source = [
      row("lot-1", "องุ่นไรออส", { price_per_unit: 18 }),
      row("lot-2", "องุ่นไร้ออส", { unit: "กก.", price_per_unit: 27 }),
      row("lot-3", "องุ่นไร้ออส", { price_per_unit: 18 }),
      row("return", "องุ่นไร้ออส", { transaction_type: "คืน", price_per_unit: 36, quantity: 2 }),
      row("other-unit", "องุ่นไร้ออส", { unit: "ขีด", price_per_unit: 36 }),
      row("other-variety", "องุ่นไร้แดง", { price_per_unit: 36 }),
      row("other-market", "องุ่นไร้ออส", { market_name: "ตลาดสมมติอื่น", price_per_unit: 36 }),
      row("other-round", "องุ่นไร้ออส", { accountability_round_id: "round-c", price_per_unit: 36 }),
      row("other-day", "องุ่นไร้ออส", { transaction_date: "2026-10-19", price_per_unit: 36 }),
    ];
    db.seed("produce_transactions", source);
    try {
      const view = await page(props);
      const table = panel(view)!;
      const html = renderToStaticMarkup(table);
      const alert = table.props.alerts.find(group => group.lines.some(line => line.id === "return"));
      expect(alert?.reasons).toEqual(["return_price_mismatch"]);
      expect(alert?.lines).toMatchObject([{ valueSatang: 7200, moneyScope: "fruit_documents",
        priceEvidence: { status: "price_differs", unit: "โล", withdrawalUnitPrices: ["18.00", "27.00"], returnUnitPrice: "36.00" } }]);
      expect(html).toContain("มีใบเบิกที่เทียบได้ แต่ไม่พบราคาคืนในใบเบิกของรอบ");
      expect(html).toContain("ราคาเบิก 18.00, 27.00 บาท/โล");
      expect(html).toContain("ราคาคืน 36.00 บาท/โล");
      const data = JSON.parse(exportButton(view)!.props.markdown.split("```")[1]!.slice(4));
      expect(data.groups).toContainEqual(expect.objectContaining({
        recorded_name: "องุ่นไร้ออส", review_areas: ["documents"], reasons: ["return_price_mismatch"],
        lines: [{ kind: "คืน", quantity: 2, unit: "โล", recorded_value_baht: "72.00", document_coverage: "fruit_documents",
          price_evidence: { status: "price_differs", unit: "โล", withdrawal_unit_prices_baht: ["18.00", "27.00"], return_unit_price_baht: "36.00" } }],
      }));
      expect(db.rows("produce_transactions")).toEqual(source);
    } finally {
      db = fixture();
    }
  });

  test("separates a missing withdrawal, incompatible unit and missing recorded return price", async () => {
    db.seed("produce_transactions", [
      row("other-product", "แอปเปิ้ลเขียว", { unit: "ลูก", price_per_unit: 13 }),
      row("absent-issue", "แอปเปิ้ล", { unit: "ลูก", price_per_unit: 13, transaction_type: "คืน" }),
      row("other-unit", "น้อยหน่า", { unit: "ลูก", price_per_unit: 13 }),
      row("different-unit", "น้อยหน่า", { unit: "โล", price_per_unit: 13, transaction_type: "คืน" }),
      row("matching-issue", "องุ่นไร้ออส", { price_per_unit: 19, quantity: 1 }),
      row("unknown-return-price", "องุ่นไร้ออส", { price_per_unit: null, quantity: 2, transaction_type: "คืน" }),
      row("known-return-price", "องุ่นไร้ออส", { price_per_unit: 19, quantity: 2, transaction_type: "คืน" }),
    ]);
    try {
      const view = await page(props);
      const table = panel(view)!;
      const lines = Object.fromEntries(table.props.alerts.flatMap(alert => alert.lines.map(line => [line.id, line])));
      expect(lines["absent-issue"]?.priceEvidence).toEqual({
        status: "no_comparable_withdrawal", unit: "ลูก", withdrawalUnitPrices: [], returnUnitPrice: "13.00",
      });
      expect(lines["different-unit"]?.priceEvidence).toEqual({
        status: "incompatible_unit", unit: "โล", withdrawalUnitPrices: [], returnUnitPrice: "13.00",
      });
      expect(lines["unknown-return-price"]?.priceEvidence).toEqual({
        status: "return_price_unavailable", unit: "โล", withdrawalUnitPrices: ["19.00"], returnUnitPrice: null,
      });
      expect(lines["known-return-price"]?.priceEvidence).toEqual({
        status: "price_matches", unit: "โล", withdrawalUnitPrices: ["19.00"], returnUnitPrice: "19.00",
      });
      expect(lines["unknown-return-price"]?.valueSatang).toBeNull();
      const html = renderToStaticMarkup(table);
      expect(html).toContain("ไม่พบใบเบิกที่เทียบได้ในตลาดและรอบนี้");
      expect(html).toContain("เทียบราคาไม่ได้ เพราะหน่วยต่างกันหรือไม่ระบุหน่วย");
      expect(html).toContain("มีใบเบิกที่เทียบได้ แต่ราคาคืนต่อหน่วยไม่พร้อมให้เทียบ");
      expect(html).not.toContain("มีใบเบิกที่เทียบได้ แต่ไม่พบราคาคืนในใบเบิกของรอบ");
    } finally {
      db = fixture();
    }
  });

  test("reviewed sets pair without hiding price mismatches, and an approved excess keeps the raw line", async () => {
    const vegetable = { market_name: "พาซิโอ้ผัก", accountability_round_id: "round-b" };
    const records = [
      row("curry-issue", "ชุดแกงเปราะ", { ...vegetable, unit: "ชุด", price_per_unit: 31 }),
      row("curry-return", "แกงเปอะ", { ...vegetable, unit: "แพค", price_per_unit: 31, transaction_type: "คืน" }),
      row("soup-issue", "ชุดเครื่องต้มจึด", { ...vegetable, unit: "ชุด", price_per_unit: 23 }),
      row("soup-return", "เครื่องต้มจึด", { ...vegetable, unit: "แพค", price_per_unit: 27, transaction_type: "คืน" }),
      row("flower-issue", "ดอกผักปลัง", { ...vegetable, quantity: 2.3, price_per_unit: 50 }),
      row("flower-return", "ดอกผักปลัง", { ...vegetable, quantity: 2.9, price_per_unit: 50, transaction_type: "คืน" }),
    ];
    db.seed("produce_transactions", records);
    const envName = "REVIEWED_VEGETABLE_RETURN_ADJUSTMENT";
    const saved = process.env[envName];
    process.env[envName] = JSON.stringify({
      businessDate: DATE, roundId: "round-b", withdrawalQuantity: "2.3", returnQuantity: "2.9", unitPrice: "50",
    });
    try {
      const view = await page(props);
      const table = panel(view)!;
      const curry = table.props.alerts.find(group => group.originalName === "แกงเปอะ");
      expect(curry?.reasons ?? []).not.toContain("unmatched_return");
      const soup = table.props.alerts.find(group => group.originalName === "เครื่องต้มจึด");
      expect(soup?.reasons).toContain("return_price_mismatch");
      expect(soup?.reasons).not.toContain("unmatched_return");
      expect(soup).toMatchObject({ originalName: "เครื่องต้มจึด", unit: "แพค", lines: [
        { valueSatang: 8100, priceEvidence: { status: "price_differs", unit: "ชุด", returnUnitPrice: "27.00", withdrawalUnitPrices: ["23.00"] } },
      ] });
      const flower = table.props.alerts.find(group => group.lines.some(line => line.id === "flower-return"));
      expect(flower?.reasons).toContain("return_above_issue");
      expect(flower?.lines.find(line => line.id === "flower-return")).toMatchObject({ quantity: 2.9, valueSatang: 14500,
        returnAdjustment: { appliedQuantity: 2.3, excludedQuantity: 0.6, excludedSatang: 3000 } });
      expect(renderToStaticMarkup(table)).toContain("แยกส่วนเกิน 0.6 โล");
      const md = exportButton(view)!.props.markdown;
      expect(md).toContain('"excluded_value_baht": "30.00"');
      expect(md).toContain('"recorded_value_baht": "145.00"');
      expect(db.rows("produce_transactions")).toEqual(records);
    } finally {
      db = fixture();
      if (saved === undefined) delete process.env[envName]; else process.env[envName] = saved;
    }
  });

  test("the dashboard uses the current catalog and only the approved bag unit", async () => {
    db.seed("produce_transactions", [
      row("juk", "ส้มจุก"),
      row("bag", "สับปะรดถุง", { unit: "ถุง" }),
      row("wrong-bag-unit", "สับปะรดถุง", { unit: "ลูก" }),
      row("draft-only-alias", "เเอปเปิ้ลเขียว", { unit: "ลูก" }),
    ]);
    try {
      const view = await page(props);
      const alerts = panel(view)!.props.alerts;
      expect(alerts.map(alert => alert.lines[0]?.id).sort()).toEqual(["draft-only-alias", "wrong-bag-unit"]);
      for (const alert of alerts) expect(alert.reasons).toContain("category");
    } finally {
      db = fixture();
    }
  });

  test("shows classification, document discrepancies, and their overlap without duplicating a group", async () => {
    const rows = [
      row("classification-only", "ตัวอย่างสวนทดสอบ", { quantity: 2, price_per_unit: 11 }),
      row("rios-issue", "องุ่นไรออส", { quantity: 3 }),
      row("rios-return", "องุ่นไร้ออส", { quantity: 4, transaction_type: "คืน" }),
      row("both-reasons", "ตัวอย่างไม่ทราบ", { quantity: 3, price_per_unit: 17, transaction_type: "คืน" }),
    ];
    db.seed("produce_transactions", rows);
    try {
      const view = await page(props);
      const table = panel(view)!;
      expect(table.props.alerts).toHaveLength(3);
      const html = renderToStaticMarkup(table);
      expect(html).toContain("กลุ่มที่ต้องตรวจทั้งหมด</dt><dd class=\"font-semibold\">3 กลุ่ม");
      expect(html).toContain("ตกหมวด</dt><dd class=\"font-semibold\">2 กลุ่ม");
      expect(html).toContain("ยอดต้องตรวจ</dt><dd class=\"font-semibold\">2 กลุ่ม");
      expect(html).toContain("มี 1 กลุ่มที่อยู่ทั้งสองประเภท นับกลุ่มละหนึ่งครั้งในยอดรวม");
      const rowHtml = (name: string) => html.split("</tr>").find(line => line.includes(name));
      expect(rowHtml("ตัวอย่างสวนทดสอบ")).toContain("ตกหมวด");
      expect(rowHtml("ตัวอย่างสวนทดสอบ")).not.toContain("ยอดต้องตรวจ");
      expect(rowHtml("องุ่นไร้ออส")).toContain("ยอดต้องตรวจ");
      expect(rowHtml("องุ่นไร้ออส")).not.toContain("ตกหมวด");
      expect(rowHtml("ตัวอย่างไม่ทราบ")).toContain("ตกหมวด");
      expect(rowHtml("ตัวอย่างไม่ทราบ")).toContain("ยอดต้องตรวจ");

      const markdown = exportButton(view)!.props.markdown;
      const data = JSON.parse(markdown.split("```")[1]!.slice(4));
      expect(data.groups).toHaveLength(3);
      expect(data.groups).toContainEqual(expect.objectContaining({
        recorded_name: "ตัวอย่างสวนทดสอบ", reasons: ["category"], review_areas: ["classification"],
        lines: [expect.objectContaining({ recorded_value_baht: "22.00" })],
      }));
      expect(data.groups).toContainEqual(expect.objectContaining({
        recorded_name: "องุ่นไร้ออส", reasons: ["return_above_issue"], review_areas: ["documents"],
        lines: [expect.objectContaining({ recorded_value_baht: "100.00" })],
      }));
      expect(data.groups).toContainEqual(expect.objectContaining({
        recorded_name: "ตัวอย่างไม่ทราบ", reasons: ["category", "unmatched_return"], review_areas: ["classification", "documents"],
        lines: [expect.objectContaining({ recorded_value_baht: "51.00" })],
      }));
      expect(db.rows("produce_transactions")).toEqual(rows);
      expect(db.rpcCalls).toEqual(["morning_brief_context"]);
    } finally {
      db = fixture();
    }
  });

  test("a non-admin causes no privileged data read", async () => {
    const before = reads;
    try {
      for (const deniedRole of ["viewer", null] as const) {
        role = deniedRole;
        await expect(page(props)).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
        expect(reads).toBe(before);
      }
    } finally {
      role = "admin";
    }
  });

  test("historical alerts recur until the persisted evidence passes current rules", async () => {
    const replay = fixture();
    const read = () => loadProduceAlerts(replay as never, DATE);
    expect(await read()).toEqual(await read());
    const docs = replay.rows("produce_transactions");
    replay.seed("produce_transactions", docs.map(doc => doc.id === "unpaired-return"
      ? { ...doc, product_name: "ส้มจีน" } : doc));
    expect((await read()).flatMap(alert => alert.lines.map(line => line.id))).not.toContain("unpaired-return");
    expect((await read()).flatMap(alert => alert.lines.map(line => line.id))).toContain("unknown-1");
  });

  test("context failure is reported separately from an empty result", async () => {
    db = fixture();
    db.rpc = async () => { throw new Error("Produce alert report context unavailable"); };
    try {
      const view = await page(props);
      expect(panel(view)).toBeUndefined();
      expect(exportButton(view)).toBeUndefined();
      await expect(loadProduceAlerts(db as never, DATE)).rejects.toThrow("context unavailable");
    } finally {
      db = fixture();
    }
  });
});

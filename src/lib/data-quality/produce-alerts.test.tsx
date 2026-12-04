import { describe, expect, mock, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FakeDatabase } from "@/lib/summary/test-fake-supabase";
import { ProduceAlertTable } from "@/components/data-quality/ProduceAlertTable";
import { loadProduceAlerts } from "./produce-alerts";

const DATE = "2026-10-20";
const row = (id: string, product: string, overrides = {}) => ({
  id, market_name: "ราชพฤกษ์", accountability_round_id: "round-a", product_name: product,
  unit: "โล", price_per_unit: 25, quantity: 3, transaction_type: "เบิก",
  transaction_date: DATE, item_created_at: DATE, ...overrides,
});

function fixture() {
  const db = new FakeDatabase().seed("produce_transactions", [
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
  db.rpc = async () => ({ data: { roundMarkets: {
    "round-a": "ราชพฤกษ์", "round-b": "พาซิโอ้ผัก", "round-c": "ราชพฤกษ์",
  }, qaRoundIds: ["qa"] }, error: null });
  return db;
}

let admin = true;
let reads = 0;
let db = fixture();
mock.module("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () =>
    ({ data: { user: { id: "synthetic-user", app_metadata: { role: admin ? "admin" : "viewer" } } } }) } }),
  createServiceClient: () => { reads++; return db; },
}));
const { default: page } = await import("@/app/(dashboard)/admin/data-quality/produce/page");
const props = { searchParams: Promise.resolve({ date: DATE }) };
function panel(node: ReactElement<{ children?: unknown }>): ReactElement<Parameters<typeof ProduceAlertTable>[0]> | undefined {
  if (node.type === ProduceAlertTable) return node as ReactElement<Parameters<typeof ProduceAlertTable>[0]>;
  const children = [node.props.children].flat(Infinity).filter(child => child && typeof child === "object" && "props" in child);
  for (const child of children) {
    const found = panel(child as ReactElement<{ children?: unknown }>);
    if (found) return found;
  }
}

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

  test("a non-admin causes no privileged data read", async () => {
    const before = reads;
    admin = false;
    try {
      await expect(page(props)).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
      expect(reads).toBe(before);
    } finally {
      admin = true;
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
      expect(panel(await page(props))).toBeUndefined();
      await expect(loadProduceAlerts(db as never, DATE)).rejects.toThrow("context unavailable");
    } finally {
      db = fixture();
    }
  });
});

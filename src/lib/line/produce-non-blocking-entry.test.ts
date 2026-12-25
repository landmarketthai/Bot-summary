/**
 * Non-financial entry issues never block a produce session.
 *
 * If product + quantity + unit + price are readable, the line is calculable
 * and the session must finalize: duplicate / missing / out-of-order item
 * numbers are renumbered by the parser, and unknown products or unit
 * mismatches against the round are recorded for reconciliation only.
 * Missing quantity or price still blocks, because the amount is unknown.
 */
import { describe, expect, it } from "bun:test";
import { finalizePendingGeneration } from "./pending-session-finalizer";
import type { PendingSession } from "./pending-session-service";
import { parseWeighSession, getWeighSessionFinalizationErrors } from "@/lib/parsers/weigh-session/parser";
import type { WeighSession } from "@/lib/parsers/weigh-session/types";
import { validateProduceEntry, type RoundMasterRow } from "@/lib/produce/entry-validation";
import { approvedProductCode, canonicalProduceIntakeIdentity, canonicalProduceProductIdentity } from "@/lib/produce/product-vocabulary";
import { reportCategoryHeading } from "@/lib/produce/product-code/category";
import { resolveProduceCategory } from "@/lib/summary/produce-category-totals";
import { documentProductSection } from "@/lib/summary/fruit-coverage";
import { exactLineTotalScaled, scaledToBaht } from "@/lib/produce/exact-line-total";

const DATE = "2026-10-06";

function numbered(numbers: number[], header = "ดำ-ตลาด เบิก 6/10/2569"): WeighSession {
  const products = ["องุ่นแดง", "มะม่วง", "ส้ม", "ทุเรียน", "กล้วย", "มะละกอ", "เงาะ", "ลำไย"];
  const lines = [header];
  numbers.forEach((number, index) => {
    lines.push(`${number}.${products[index % products.length]}${(index + 1) * 10}บาท`, "2โล");
  });
  return parseWeighSession(lines.join("\n"), DATE);
}

const numbers = (parsed: WeighSession) => parsed.items.map((item) => item.item_number);
const originals = (parsed: WeighSession) => parsed.items.map((item) => item.original_item_number);

function validate(parsed: WeighSession, roundRows: RoundMasterRow[] = []) {
  return validateProduceEntry({ parsed, roundRows, roundBound: true });
}

describe("item numbering is input metadata, never a blocker", () => {
  it("renumbers a duplicate 12 into one sequential list (10..15)", () => {
    const parsed = numbered([10, 11, 12, 12, 13, 14]);
    expect(numbers(parsed)).toEqual([10, 11, 12, 13, 14, 15]);
    expect(originals(parsed)).toEqual([undefined, undefined, undefined, 12, 13, 14]);
    expect(getWeighSessionFinalizationErrors(parsed)).toEqual([]);
    expect(validate(parsed).status).toBe("clean");
  });

  it("renumbers 4, 4, 4", () => {
    const parsed = numbered([4, 4, 4]);
    expect(numbers(parsed)).toEqual([4, 5, 6]);
    expect(originals(parsed)).toEqual([undefined, 4, 4]);
    expect(validate(parsed).status).toBe("clean");
  });

  it("closes missing numbers instead of reporting a gap", () => {
    const parsed = numbered([1, 2, 4, 6, 7]);
    expect(numbers(parsed)).toEqual([1, 2, 3, 4, 5]);
    expect(originals(parsed)).toEqual([undefined, undefined, 4, 6, 7]);
    expect(validate(parsed).blocking).toEqual([]);
  });

  it("numbers out-of-order lines in message order", () => {
    const parsed = numbered([3, 1, 2]);
    expect(parsed.items.map((item) => item.product_name)).toEqual(["องุ่นแดง", "มะม่วง", "ส้ม"]);
    expect(numbers(parsed)).toEqual([1, 2, 3]);
    expect(originals(parsed)).toEqual([3, 1, 2]);
    expect(validate(parsed).status).toBe("clean");
  });

  it("leaves normal, already-sequential input exactly as before", () => {
    const parsed = numbered([1, 2, 3]);
    expect(numbers(parsed)).toEqual([1, 2, 3]);
    expect(parsed.items.every((item) => !("original_item_number" in item))).toBe(true);
    expect(validate(parsed)).toMatchObject({ status: "clean", blocking: [], reviews: [] });
  });
});

describe("financially complete lines save; mismatches are recorded internally", () => {
  it("saves an unknown product with complete quantity, unit and price", () => {
    const parsed = parseWeighSession(
      ["ดำ-ตลาด เบิก 6/10/2569", "1.ผักกูดป่าพิเศษ35บาท", "2ถุง"].join("\n"),
      DATE,
    );
    const result = validate(parsed);
    expect(result.status).toBe("clean");
    expect(result.reviews).toEqual([]);
    expect(result.reconciliation).toMatchObject([
      { kind: "unknown_product_vocabulary", itemNumber: 1, productName: "ผักกูดป่าพิเศษ" },
    ]);
  });

  it("saves a return booked in another unit (แพค → ถุง) without converting it", () => {
    const withdrawn: RoundMasterRow[] = [
      { product_name: "องุ่นแดง", unit: "แพค", quantity: 5, price_per_unit: 120, transaction_type: "เบิก" },
    ];
    const parsed = parseWeighSession(
      ["ดำ-ตลาด ชั่งคืน 6/10/2569", "1.องุ่นแดง120บาท", "3ถุง"].join("\n"),
      DATE,
    );
    const result = validate(parsed, withdrawn);
    expect(result.status).toBe("clean");
    expect(parsed.items[0]).toMatchObject({ quantity: 3, unit: "ถุง", price_per_unit: 120 });
    expect(result.reconciliation).toEqual([{
      kind: "unit_not_withdrawn",
      itemNumber: 1,
      productName: "องุ่นแดง",
      unit: "ถุง",
      withdrawnUnits: ["แพค"],
    }]);
  });

  it("normalizes the confirmed typo ส้มเชียวหวาน to ส้มเขียวหวาน", () => {
    expect(canonicalProduceProductIdentity("ส้มเชียวหวาน", "โล")).toBe("ส้มเขียวหวาน");
  });

  it("handles a duplicate number and an unknown product together", () => {
    const parsed = parseWeighSession(
      ["ดำ-ตลาด เบิก 6/10/2569", "1.มังคุด60บาท", "2โล", "1.ผักกูดป่าพิเศษ35บาท", "2ถุง"].join("\n"),
      DATE,
    );
    expect(numbers(parsed)).toEqual([1, 2]);
    const result = validate(parsed);
    expect(result.status).toBe("clean");
    expect(result.reconciliation.map((entry) => "itemNumber" in entry ? entry.itemNumber : null)).toEqual([2]);
  });

  it("still blocks a line whose price is missing — the amount is unknown", () => {
    const parsed = parseWeighSession(["ดำ-ตลาด เบิก 6/10/2569", "1.มังคุด", "2โล"].join("\n"), DATE);
    expect(getWeighSessionFinalizationErrors(parsed).length).toBeGreaterThan(0);
  });
});

// ── Real case: ดำ-วัดทุ่งลานนา ชั่งคืน 6/10/2569 — 19 lines, 12 typed twice ──
//
// FIELD_TEXT is the operator's item text verbatim. The header and closer
// lines around it are the session's own (the field text arrived inside them).

const FIELD_TEXT = `1.น้อยหน่า40บาท
13.1โล
2.แก้วมังกร40บาท
8โล
3.สาลี่หอม40บาท
15.3โล
4.ส้มเชียวหวาน45บาท
7.9โล
5.พุทราจีน130บาท
0.3โล
6.เงาะ55บาท
3โล
7.ลองกอง40บาท
2.4โล
8.ไชมัส60บาท
5.7โล
9.องุ่นแดง60บาท
0.6โล
10.องุ่นแดง80บาท
0.8โล
11.ไชมัส120บาท
1.6โล
12.องุ่นคิมสัน120บาท
3.7โล
12.ไชมัส120บาท
0.8โล
13.ฝรั่งแดง45บาท
8.5โล
14.ฝรั่ง35บาท
24.2โล
15.แตงโม30บาท
3ลูก
16.แตงไทย16บาท
1ลูก
17.สาลี่10บาท
14ลูก
18.แอปเปิ้ล8บาท
45ลูก`;

const REAL_CASE = ["ดำ-วัดทุ่งลานนา ชั่งคืน 6/10/2569", FIELD_TEXT, "จบรายการชั่งคืน"].join("\n");

type Row = Record<string, unknown>;

/** Minimal Supabase stand-in; same shape as pending-session-finalizer-multiline-item.test.ts. */
class FinalizerDouble {
  rpcCalls: Array<{ name: string; args: Row }> = [];
  constructor(private readonly tables: Record<string, Row[]>) {}

  from = (table: string) => {
    const rows = this.tables[table] ?? [];
    const filters: Array<(row: Row) => boolean> = [];
    const orderBy: string[] = [];
    const result = () => rows
      .filter((row) => filters.every((f) => f(row)))
      .sort((a, b) => {
        for (const column of orderBy) {
          const [x, y] = [a[column] as string | number, b[column] as string | number];
          if (x !== y) return x < y ? -1 : 1;
        }
        return 0;
      });
    const builder = {
      select: () => builder,
      upsert: () => builder,
      update: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return builder;
      },
      lte: (column: string, value: unknown) => {
        filters.push((row) => Number(row[column]) <= Number(value));
        return builder;
      },
      not: () => builder,
      order: (column: string) => {
        orderBy.push(column);
        return builder;
      },
      limit: () => builder,
      maybeSingle: async () => ({ data: result()[0] ?? null, error: null }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: result(), error: null }).then(resolve),
    };
    return builder;
  };

  rpc = async (name: string, args: Row) => {
    this.rpcCalls.push({ name, args });
    if (name === "try_finalize_pending_generation") {
      return { data: { status: "finalized", session_id: "produce-1", notification_id: "notify-1" }, error: null };
    }
    if (name === "upsert_data_quality_issues") return { data: [], error: null };
    if (name === "bind_plain_text_accountability_round") {
      return { data: { outcome: "bound", accountability_round_id: ROUND_ID, market_label: "วัดทุ่งลานนา" }, error: null };
    }
    return { data: null, error: null };
  };
}

const SESSION_KEY = "group:group-1:user:user-1";
const GENERATION = "44444444-4444-4444-8444-444444444444";
const ROUND_ID = "round-1";

function snapshot(text: string, closeTimestampMs = 2_000): PendingSession {
  const now = new Date().toISOString();
  return {
    id: "pending-1",
    session_key: SESSION_KEY,
    source_id: "group-1",
    accumulated_text: text,
    latest_reply_token: null,
    line_user_id: "user-1",
    created_at: now,
    updated_at: now,
    session_generation: GENERATION,
    close_event_timestamp_ms: closeTimestampMs,
    close_requested_at: now,
    close_line_event_id: "close-event-1",
    close_finalize_started_at: null,
    terminalized: false,
    next_attempt_at: now,
    close_deadline_at: now,
    close_session_generation: GENERATION,
    expected_item_count: null,
    ingest_revision: 2,
    runtime_environment: "development",
  };
}

describe("real case: ดำ-วัดทุ่งลานนา ชั่งคืน 6/10/2569", () => {
  it("finalizes 19 sequential items worth 5,121.00 THB without any correction", async () => {
    const db = new FinalizerDouble({
      pending_session_ingest: [{
        session_key: SESSION_KEY,
        session_generation: GENERATION,
        line_event_id: "event-1",
        line_timestamp_ms: 1_000,
        raw_text: REAL_CASE,
      }],
      raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
      // Part of the morning withdrawal. ไซมัส went out short (5 โล against
      // 8.1 returned) and most returned lines have no withdrawal here at all:
      // both are reconciled later, neither refuses the session.
      produce_transactions: [
        { accountability_round_id: ROUND_ID, product_name: "ไซมัส", unit: "โล", quantity: 5, price_per_unit: 60, transaction_type: "เบิก" },
        { accountability_round_id: ROUND_ID, product_name: "องุ่นแดง", unit: "โล", quantity: 3, price_per_unit: 60, transaction_type: "เบิก" },
        { accountability_round_id: ROUND_ID, product_name: "แตงโม", unit: "ลูก", quantity: 10, price_per_unit: 30, transaction_type: "เบิก" },
      ],
      daily_summaries: [],
      produce_entry_validation_reviews: [],
    });

    const result = await finalizePendingGeneration(db as never, snapshot(REAL_CASE), async () => ({}));
    expect(result.status).toBe("finalized");

    const call = db.rpcCalls.find((c) => c.name === "try_finalize_pending_generation")!;
    const session = call.args.p_session as Row;
    const items = call.args.p_items as Row[];

    expect(session.validation_errors).toEqual([]);
    expect(items).toHaveLength(19);
    expect(items.map((item) => item.item_number)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
    // Typed 12 twice: the second becomes 13 and everything after shifts by one.
    expect(items[11]).toMatchObject({ item_number: 12, product_name: "องุ่นคิมสัน", quantity: 3.7 });
    expect(items[12]).toMatchObject({ item_number: 13, product_name: "ไซมัส", quantity: 0.8, price_per_unit: 120 });
    expect(items[13]).toMatchObject({ item_number: 14, product_name: "ฝรั่งแดง" });
    expect(items[18]).toMatchObject({ item_number: 19, product_name: "แอปเปิ้ล", quantity: 45, unit: "ลูก" });
    expect(items[3]).toMatchObject({ item_number: 4, product_name: "ส้มเขียวหวาน" });

    const total = scaledToBaht(items.reduce<bigint>((sum, item) => sum + exactLineTotalScaled({
      quantity: item.quantity as number,
      pricePerUnit: item.price_per_unit as number,
      basisQuantity: item.basis_quantity as number | null,
      basisPrice: item.basis_price as number | null,
    })!, BigInt(0)));
    expect(total).toBe(5121);

    const notification = String(session.notification_payload);
    expect(notification.startsWith("บันทึกแล้ว ✅")).toBe(true);
    expect(notification).toContain("13. ไซมัส");
    expect(notification).not.toMatch(/12[AB]/);
    expect(notification).toContain("รวมคืน: 5,121.00 บาท");
    expect(notification).not.toContain("แก้ข้อ");

    // Non-blocking issues are persisted for audit (ADVISORY), never shown.
    const audit = db.rpcCalls.find((c) => c.name === "upsert_data_quality_issues");
    const rows = (audit?.args.p_candidates ?? []) as Array<{
      category: string; severity: string; business_date: string; technical_context: Record<string, unknown>;
    }>;
    expect(new Set(rows.map((row) => row.severity))).toEqual(new Set(["ADVISORY"]));
    expect(rows.every((row) => row.business_date === "2026-10-06")).toBe(true);
    const renumbered = rows.filter((row) => row.category === "produce_item_renumbered");
    expect(renumbered.map((row) => [row.technical_context.original_item_number, row.technical_context.item_number]))
      .toEqual([[12, 13], [13, 14], [14, 15], [15, 16], [16, 17], [17, 18], [18, 19]]);
    expect(renumbered[0]!.technical_context).toMatchObject({
      produce_session_id: "produce-1",
      pending_session_key: SESSION_KEY,
      pending_session_generation: GENERATION,
      product_name: "ไซมัส",
      quantity: 0.8,
      unit: "โล",
    });
    const excess = rows.filter((row) => row.category === "produce_return_exceeds_withdrawal");
    expect(excess.map((row) => row.technical_context)).toMatchObject([{
      product_name: "ไซมัส", unit: "โล", withdrawn_quantity: 5, good_return_quantity: 8.1, excess_quantity: 3.1,
    }]);
    expect(rows.some((row) => row.category === "produce_unknown_product")).toBe(true);
    expect(notification).toContain("ไซมัส — เบิก 5 โล → คืน 8.1 โล");
  });
});

// ── Late LINE events: transport ordering, never human numbering ─────────────
//
// The finalizer rebuilds the document from pending_session_ingest by LINE
// timestamp up to the immutable close boundary. A straggler that was SENT
// before the close but DELIVERED after it is still included; an item sent
// after the close never is. This holds no matter how the items are numbered.

describe("late LINE events are reconciled by event timestamp", () => {
  it("includes a pre-close straggler delivered late and excludes a post-close item", async () => {
    const CLOSE_MS = 3_000;
    const row = (lineEventId: string, ms: number, rawText: string) => ({
      session_key: SESSION_KEY,
      session_generation: GENERATION,
      line_event_id: lineEventId,
      line_timestamp_ms: ms,
      raw_text: rawText,
    });
    // Table order = arrival order. The 15/16 message (sent at 2 s) arrived
    // after the close (sent at 3 s); the 19 message was sent after the close.
    const ingest = [
      row("event-a", 1_000, "ป้อม-ราชพฤกษ์ ชั่งคืน 3/9/2569\n14.องุ่น10บาท\n1โล"),
      row("event-c", 1_500, "17.มะม่วง10บาท\n1โล\n18.ส้ม10บาท\n1โล"),
      row("close-event-1", CLOSE_MS, "จบรายการชั่งคืน"),
      row("event-late-after", 4_000, "19.ลำไย10บาท\n1โล"),
      row("event-straggler", 2_000, "15.กล้วย10บาท\n1โล\n16.เงาะ10บาท\n1โล"),
    ];
    const db = new FinalizerDouble({
      pending_session_ingest: ingest,
      raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
      produce_transactions: [],
      daily_summaries: [],
      produce_entry_validation_reviews: [],
    });
    // The snapshot the close saw did not have 15/16 yet.
    const stale = [ingest[0].raw_text, ingest[1].raw_text, ingest[2].raw_text].join("\n");

    const result = await finalizePendingGeneration(db as never, snapshot(stale, CLOSE_MS), async () => ({}));
    expect(result.status).toBe("finalized");

    const call = db.rpcCalls.find((c) => c.name === "try_finalize_pending_generation")!;
    const items = call.args.p_items as Row[];
    expect((call.args.p_session as Row).validation_errors).toEqual([]);
    // LINE-timestamp order: 14, 17, 18, then the straggler's 15, 16. No 19.
    expect(items.map((item) => item.product_name)).toEqual(["องุ่น", "มะม่วง", "ส้ม", "กล้วย", "เงาะ"]);
    expect(items.map((item) => item.item_number)).toEqual([14, 15, 16, 17, 18]);
  });
});

it("finalizes the exact Rios spelling under fruit in the LINE receipt while keeping the original row", async () => {
  const text = "คนขายจำลอง-วัดทุ่งลานนา ชั่งคืน 6/10/2569\n1.องุ่นไรออส37บาท\n2.4โล\nจบรายการชั่งคืน";
  const db = new FinalizerDouble({
    pending_session_ingest: [{
      session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "event-1",
      line_timestamp_ms: 1_000, raw_text: text,
    }],
    raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
    produce_transactions: [{
      accountability_round_id: ROUND_ID, product_name: "องุ่นไร้ออส", unit: "โล",
      quantity: 5, price_per_unit: 37, transaction_type: "เบิก",
    }],
    daily_summaries: [],
    produce_entry_validation_reviews: [],
  });
  const result = await finalizePendingGeneration(db as never, snapshot(text), async () => ({}));
  expect(result.status).toBe("finalized");
  const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
  expect(call.args.p_items).toMatchObject([
    { product_name: "องุ่นไรออส", quantity: 2.4, unit: "โล", price_per_unit: 37 },
  ]);
  const payload = String((call.args.p_session as Row).notification_payload);
  expect(payload).toContain("🍉 ผลไม้\n1. องุ่นไรออส");
  expect(payload).toContain("รวมคืน: 88.80 บาท");
  expect(payload).not.toContain("ไม่จัดหมวด");
  expect(payload).not.toContain("ระบบแก้ชื่อสินค้าอัตโนมัติ");
  expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
});

it("finalizes bagged pineapple under fruit while keeping its own name and money", async () => {
  const text = ["คนขายจำลอง-วัดทุ่งลานนา เบิก 6/10/2569",
    "1.สับปะรดถุง23บาท", "3ถุง", "จบรายการเบิก"].join("\n");
  const db = new FinalizerDouble({
    pending_session_ingest: [{
      session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "event-1",
      line_timestamp_ms: 1_000, raw_text: text,
    }],
    raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
    produce_transactions: [],
    daily_summaries: [],
    produce_entry_validation_reviews: [],
  });
  const result = await finalizePendingGeneration(db as never, snapshot(text), async () => ({}));
  expect(result.status).toBe("finalized");
  const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
  expect(call.args.p_items).toMatchObject([
    { product_name: "สับปะรดถุง", quantity: 3, unit: "ถุง", price_per_unit: 23 },
  ]);
  const notification = String((call.args.p_session as Row).notification_payload);
  expect(notification).toContain("🍉 ผลไม้\n1. สับปะรดถุง");
  expect(notification).toContain("รวมเบิก: 69.00 บาท");
  expect(notification).not.toContain("ไม่จัดหมวด");
  expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
});

it("finalizes Juk orange under fruit while retaining the recorded name and money", async () => {
  const text = ["คนขายจำลอง-วัดทุ่งลานนา เบิก 6/10/2569",
    "1.ส้มจุก41บาท", "3โล", "จบรายการเบิก"].join("\n");
  const db = new FinalizerDouble({
    pending_session_ingest: [{
      session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "event-1",
      line_timestamp_ms: 1_000, raw_text: text,
    }],
    raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
    produce_transactions: [],
    daily_summaries: [],
    produce_entry_validation_reviews: [],
  });
  const result = await finalizePendingGeneration(db as never, snapshot(text), async () => ({}));
  expect(result.status).toBe("finalized");
  const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
  expect(call.args.p_items).toMatchObject([
    { product_name: "ส้มจุก", quantity: 3, unit: "โล", price_per_unit: 41 },
  ]);
  const notification = String((call.args.p_session as Row).notification_payload);
  expect(notification).toContain("🍉 ผลไม้\n1. ส้มจุก");
  expect(notification).toContain("รวมเบิก: 123.00 บาท");
  expect(notification).not.toContain("ไม่จัดหมวด");
  expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
});

describe("queen tomato vocabulary in LINE intake", () => {
  const short = "มะเขือราชินี";
  const full = "มะเขือเทศราชินี";
  const textFor = (name: string) =>
    ["คนขายจำลอง-ตลาดสมมติ ชั่งคืน 6/10/2569", `1.${name} 29บาท`, "2โล", "จบรายการชั่งคืน"].join("\n");
  const withdrawn = (name: string, unit = "โล"): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 4, price_per_unit: 29, transaction_type: "เบิก" });

  it.each([short, full, "ผ70"])("finalizes %s under vegetables using the existing code and recorded money", async (name) => {
    const text = textFor(name);
    const db = new FinalizerDouble({
      pending_session_ingest: [{
        session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "event-queen",
        line_timestamp_ms: 1000, raw_text: text,
      }],
      raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
      produce_transactions: [{ ...withdrawn(full), accountability_round_id: ROUND_ID }],
      daily_summaries: [],
      produce_entry_validation_reviews: [],
    });
    const result = await finalizePendingGeneration(db as never, snapshot(text), async () => ({}));
    expect(result.status).toBe("finalized");
    const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
    expect(call.args.p_items).toMatchObject([{ product_name: full, unit: "โล", quantity: 2, price_per_unit: 29 }]);
    expect(approvedProductCode(full)).toBe("ผ70");
    const receipt = String((call.args.p_session as Row).notification_payload);
    expect(receipt).toContain(`🥬 ผัก\n1. ${full}`);
    expect(receipt).toContain("รวมคืน: 58.00 บาท");
    expect(receipt).not.toContain("ไม่จัดหมวด");
    if (name === short) expect(receipt).toContain(`${short} → ${full}`);
    expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
  });

  it("matches the two exact spellings in either direction without changing the recorded unit", () => {
    for (const [entered, master] of [[short, full], [full, short]]) {
      const parsed = parseWeighSession(textFor(entered), DATE);
      expect(parsed.items[0]?.product_name).toBe(entered);
      expect(validate(parsed, [withdrawn(master)]).reconciliation).toEqual([]);
    }
    const wrongUnit = validate(parseWeighSession(textFor(short), DATE), [withdrawn(full, "ถุง")]);
    expect(wrongUnit.reconciliation).toContainEqual(expect.objectContaining({ kind: "unit_not_withdrawn", unit: "โล" }));
  });

  it.each(["มะเขือเทศเล็ก", "มะเขือเทศใหญ่", "มะเขือเปราะ", "มะเขือราชินีพิเศษ"])(
    "leaves %s distinct from ผ70",
    (name) => {
      const parsed = parseWeighSession(textFor(name), DATE);
      const result = validate(parsed, [withdrawn(full)]);
      expect(result.reconciliation).toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: name }));
    },
  );

  it("leaves the old report read identity separate", () => {
    expect(canonicalProduceProductIdentity(short, "โล")).toBe(short);
  });
});

describe("additional reviewed LINE intake aliases", () => {
  const cases = [
    ["ส้มสาย", "ส้มสายน้ำผึ้ง", "ม100", "🍉 ผลไม้", "ส้มจีน"],
    ["แก้วแดง", "แก้วมังกรแดง", "ม07", "🍉 ผลไม้", "แก้วมังกรขาว"],
  ] as const;
  const returnText = (name: string) =>
    ["ผู้ทดสอบ-ตลาดสมมติ ชั่งคืน 6/10/2569", `1.${name} 47บาท`, "3โล", "จบรายการชั่งคืน"].join("\n");
  const issue = (name: string, unit = "โล"): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 8, price_per_unit: 47, transaction_type: "เบิก" });

  it.each(cases)("finalizes %s and its full name against either recorded spelling", async (alias, canonical, code, category) => {
    expect(approvedProductCode(canonical)).toBe(code);
    const withdrawal = parseWeighSession(returnText(alias).replaceAll("ชั่งคืน", "เบิก"), DATE);
    expect(withdrawal.items[0]?.transaction_type).toBe("เบิก");
    expect(validate(withdrawal).reconciliation).toEqual([]);
    for (const [entered, master] of [[alias, canonical], [canonical, alias]]) {
      const text = returnText(entered);
      const parsed = parseWeighSession(text, DATE);
      expect(parsed.items[0]?.product_name).toBe(entered);
      expect(validate(parsed, [issue(master)]).reconciliation).toEqual([]);
      const db = new FinalizerDouble({
        pending_session_ingest: [{
          session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-alias",
          line_timestamp_ms: 1000, raw_text: text,
        }],
        raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
        produce_transactions: [{ ...issue(master), accountability_round_id: ROUND_ID }],
        daily_summaries: [],
        produce_entry_validation_reviews: [],
      });
      const result = await finalizePendingGeneration(db as never, snapshot(text), async () => ({}));
      expect(result.status).toBe("finalized");
      const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
      expect(call.args.p_items).toMatchObject([{ product_name: canonical, unit: "โล", quantity: 3, price_per_unit: 47 }]);
      const receipt = String((call.args.p_session as Row).notification_payload);
      expect(receipt).toContain(`${category}\n1. ${canonical}`);
      expect(receipt).toContain("รวมคืน: 141.00 บาท");
      if (entered === alias) expect(receipt).toContain(`${alias} → ${canonical}`);
      expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
    }
  });

  it.each(cases)("keeps %s scoped to its approved product and a comparable unit", (alias, canonical, _code, _category, other) => {
    const parsed = parseWeighSession(returnText(alias), DATE);
    expect(validate(parsed, [issue(other)]).reconciliation).toContainEqual(expect.objectContaining({
      kind: "product_not_withdrawn", productName: alias,
    }));
    expect(validate(parsed, [issue(canonical, "ถุง")]).reconciliation).toContainEqual(expect.objectContaining({
      kind: "unit_not_withdrawn", productName: alias,
    }));
    const longerName = `${alias}พิเศษ`;
    expect(validate(parseWeighSession(returnText(longerName), DATE), [issue(canonical)]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: longerName }));
    expect(canonicalProduceProductIdentity(alias, "โล")).toBe(alias);
  });
});

describe("reviewed green apple spelling in LINE intake", () => {
  const alias = "แอปเปื้ลเขียว";
  const full = "แอปเปิ้ลเขียว";
  const textFor = (name: string, unit = "ลูก") =>
    ["ผู้ทดสอบ-ตลาดสมมติ ชั่งคืน 6/10/2569", `1.${name} 17บาท`, `2${unit}`, "จบรายการชั่งคืน"].join("\n");
  const withdrawal = (name: string, unit = "ลูก"): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 7, price_per_unit: 17, transaction_type: "เบิก" });

  it("finalizes the exact alias under fruit and matches the two spellings in either direction", async () => {
    expect(approvedProductCode(full)).toBe("ม82");
    const issue = parseWeighSession(textFor(alias).replaceAll("ชั่งคืน", "เบิก"), DATE);
    expect(issue.items[0]?.transaction_type).toBe("เบิก");
    expect(validate(issue).reconciliation).toEqual([]);
    for (const [entered, recorded] of [[alias, full], [full, alias]]) {
      const text = textFor(entered);
      const parsed = parseWeighSession(text, DATE);
      expect(parsed.items[0]?.product_name).toBe(entered);
      expect(validate(parsed, [withdrawal(recorded)]).reconciliation).toEqual([]);
      const db = new FinalizerDouble({
        pending_session_ingest: [{
          session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-green-apple",
          line_timestamp_ms: 1000, raw_text: text,
        }],
        raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
        produce_transactions: [{ ...withdrawal(recorded), accountability_round_id: ROUND_ID }],
        daily_summaries: [],
        produce_entry_validation_reviews: [],
      });
      const result = await finalizePendingGeneration(db as never, snapshot(text), async () => ({}));
      expect(result.status).toBe("finalized");
      const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
      expect(call.args.p_items).toMatchObject([{ product_name: full, unit: "ลูก", quantity: 2, price_per_unit: 17 }]);
      const receipt = String((call.args.p_session as Row).notification_payload);
      expect(receipt).toContain(`🍉 ผลไม้\n1. ${full}`);
      expect(receipt).toContain("รวมคืน: 34.00 บาท");
      if (entered === alias) expect(receipt).toContain(`${alias} → ${full}`);
      expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
    }
  });

  it("keeps other apple names, units and historical identity separate", () => {
    const parsed = parseWeighSession(textFor(alias), DATE);
    for (const other of ["แอปเปิ้ล", "แอปเปิ้ลฟูจิ"]) {
      expect(validate(parsed, [withdrawal(other)]).reconciliation).toContainEqual(
        expect.objectContaining({ kind: "product_not_withdrawn", productName: alias }),
      );
    }
    expect(validate(parsed, [withdrawal(full, "ถุง")]).reconciliation).toContainEqual(
      expect.objectContaining({ kind: "unit_not_withdrawn", unit: "ลูก" }),
    );
    expect(validate(parseWeighSession(textFor(alias, "ถุง"), DATE), [withdrawal(full, "ถุง")]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: alias }));
    const otherSpelling = `${alias}พิเศษ`;
    expect(validate(parseWeighSession(textFor(otherSpelling), DATE), [withdrawal(full)]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: otherSpelling }));
    expect(canonicalProduceProductIdentity(alias, "ลูก")).toBe(alias);
  });
});

describe("reviewed mango shorthand and new golden melon in LINE intake", () => {
  const mango = "มะม่วงแก้วขมิ้น";
  const melon = "แตงสีทอง";
  const weighText = (name: string, unit: string, kind: "เบิก" | "ชั่งคืน") =>
    ["ผู้ทดสอบ-ตลาดสมมติ " + kind + " 6/10/2569", `1.${name} 53บาท`, `2${unit}`, "จบรายการ" + kind].join("\n");
  const master = (name: string, unit: string): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 7, price_per_unit: 53, transaction_type: "เบิก" });
  const finalize = async (text: string, issued: RoundMasterRow[] = []) => {
    const db = new FinalizerDouble({
      pending_session_ingest: [{
        session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-reviewed-fruit",
        line_timestamp_ms: 1000, raw_text: text,
      }],
      raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
      produce_transactions: issued.map(row => ({ ...row, accountability_round_id: ROUND_ID })),
      daily_summaries: [],
      produce_entry_validation_reviews: [],
    });
    expect((await finalizePendingGeneration(db as never, snapshot(text), async () => ({}))).status).toBe("finalized");
    const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
    expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
    return { items: call.args.p_items, receipt: String((call.args.p_session as Row).notification_payload) };
  };

  it("recognizes แก้วขมิ้น as ม72 only in the existing kilogram unit and matches both ways", async () => {
    expect(approvedProductCode(mango)).toBe("ม72");
    for (const [entered, recorded] of [["แก้วขมิ้น", mango], [mango, "แก้วขมิ้น"]]) {
      const text = weighText(entered, "โล", "ชั่งคืน");
      const issue = master(recorded, "กก.");
      expect(validate(parseWeighSession(text, DATE), [issue]).reconciliation).toEqual([]);
      const result = await finalize(text, [issue]);
      expect(result.items).toMatchObject([{ product_name: mango, quantity: 2, unit: "โล", price_per_unit: 53 }]);
      expect(result.receipt).toContain(`🍉 ผลไม้\n1. ${mango}`);
      expect(result.receipt).toContain("รวมคืน: 106.00 บาท");
    }
    const typed = parseWeighSession(weighText("แก้วขมิ้น", "กก", "ชั่งคืน"), DATE);
    expect(typed.items[0]).toMatchObject({ unit: "โล", quantity: 2 });
    expect(validate(typed, [master(mango, "โล")]).reconciliation).toEqual([]);
    for (const other of ["แก้วมังกร", "แก้วมังกรแดง", "มะม่วงฟ้าลั่น"]) {
      expect(validate(typed, [master(other, "โล")]).reconciliation)
        .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
    }
    const wrongUnit = parseWeighSession(weighText("แก้วขมิ้น", "ลูก", "ชั่งคืน"), DATE);
    expect(validate(wrongUnit, [master(mango, "ลูก")]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
    expect(canonicalProduceProductIdentity("แก้วขมิ้น", "โล")).toBe("แก้วขมิ้น");
  });

  it("accepts golden melon by name and code as a distinct fruit without a preset price", async () => {
    const text = weighText(melon, "ลูก", "เบิก");
    expect(approvedProductCode(melon)).toBe("ม103");
    expect(validate(parseWeighSession(text, DATE)).reconciliation).toEqual([]);
    const issue = await finalize(text);
    expect(issue.items).toMatchObject([{ product_name: melon, quantity: 2, unit: "ลูก", price_per_unit: 53 }]);
    expect(issue.receipt).toContain(`🍉 ผลไม้\n1. ${melon}`);
    expect(issue.receipt).toContain("รวมเบิก: 106.00 บาท");
    const byCode = await finalize(weighText("ม103", "ลูก", "เบิก"));
    expect(byCode.items).toEqual(issue.items);
    expect(byCode.receipt).toContain(`🍉 ผลไม้\n1. ${melon}`);
    const returned = parseWeighSession(weighText(melon, "ลูก", "ชั่งคืน"), DATE);
    expect(validate(returned, [master(melon, "ลูก")]).reconciliation).toEqual([]);
    for (const other of ["แตงไทย", "แตงโม"]) {
      expect(validate(returned, [master(other, "ลูก")]).reconciliation)
        .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
    }
    const wrongUnit = parseWeighSession(weighText(melon, "ถุง", "เบิก"), DATE);
    expect(validate(wrongUnit).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "unknown_product_vocabulary" }));
    expect(resolveProduceCategory(melon, undefined, "ลูก")).toBe("ม");
    expect(resolveProduceCategory(melon, undefined, "ถุง")).toBe("uncategorized");
  });
});

describe("five reviewed unit-scoped aliases in LINE intake", () => {
  const textFor = (name: string, unit: string, kind: "เบิก" | "ชั่งคืน") =>
    [`ผู้ทดสอบ-ตลาดสมมติ ${kind} 6/10/2569`, `1.${name} 29บาท`, `2${unit}`, `จบรายการ${kind}`].join("\n");
  const issued = (name: string, unit: string): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 7, price_per_unit: 29, transaction_type: "เบิก" });

  it.each([
    ["แตงโมสีทอง", "แตงสีทอง", "ม103", "ลูก", "แตงโม", "🍉 ผลไม้"],
    ["องุุ่นไรออส", "องุ่นไร้ออส", "ม76", "โล", "องุ่นไร้แดง", "🍉 ผลไม้"],
    ["แตงไทน", "แตงไทย", "ม13", "ลูก", "แตงสีทอง", "🍉 ผลไม้"],
    ["ผลไมักล่อง", "ผลไม้กล่อง", "พ01", "กล่อง", "เมล่อนกล่อง", "📦 รายการพิเศษ"],
    ["กวางตุ้งญึ่ปุ่น", "กวางตุ้งญี่ปุ่น", "ผ14", "หัว", "กวางตุ้ง", "🥬 ผัก"],
  ])("finalizes %s against its registered identity %s", async (alias, canonical, code, unit, other, category) => {
    expect(approvedProductCode(canonical)).toBe(code);
    expect(validate(parseWeighSession(textFor(alias, unit, "เบิก"), DATE)).reconciliation).toEqual([]);
    for (const [entered, recorded] of [[alias, canonical], [canonical, alias]]) {
      const parsed = parseWeighSession(textFor(entered, unit, "ชั่งคืน"), DATE);
      expect(parsed.items[0]?.product_name).toBe(entered);
      expect(validate(parsed, [issued(recorded, unit)]).reconciliation).toEqual([]);
    }

    for (const kind of ["เบิก", "ชั่งคืน"] as const) {
      const text = textFor(alias, unit, kind);
      const db = new FinalizerDouble({
        pending_session_ingest: [{
          session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-reviewed-unit-alias",
          line_timestamp_ms: 1000, raw_text: text,
        }],
        raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
        produce_transactions: kind === "เบิก" ? [] : [{ ...issued(canonical, unit), accountability_round_id: ROUND_ID }],
        daily_summaries: [],
        produce_entry_validation_reviews: [],
      });
      expect((await finalizePendingGeneration(db as never, snapshot(text), async () => ({}))).status).toBe("finalized");
      const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
      expect(call.args.p_items).toMatchObject([{ product_name: canonical, unit, quantity: 2, price_per_unit: 29 }]);
      const receipt = String((call.args.p_session as Row).notification_payload);
      expect(receipt).toContain(`${category}\n1. ${canonical}`);
      expect(receipt).toContain(`${alias} → ${canonical}`);
      expect(receipt).toContain(`รวม${kind === "เบิก" ? "เบิก" : "คืน"}: 58.00 บาท`);
      expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
    }

    const wrongUnit = parseWeighSession(textFor(alias, "ถุง", "เบิก"), DATE);
    expect(validate(wrongUnit).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "unknown_product_vocabulary", productName: alias }));
    for (const [entered, master, comparedUnit] of [[alias, other, unit], [alias, canonical, "ถุง"], [`${alias}พิเศษ`, canonical, unit]]) {
      const parsed = parseWeighSession(textFor(entered, comparedUnit, "ชั่งคืน"), DATE);
      expect(validate(parsed, [issued(master, comparedUnit)]).reconciliation)
        .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: entered }));
    }
    expect(canonicalProduceProductIdentity(alias, unit)).toBe(alias);
  });
});

describe("reviewed weight-only aliases in LINE intake", () => {
  const textFor = (name: string, unit: string, kind: "เบิก" | "ชั่งคืน") =>
    [`ผู้ทดสอบ-ตลาดสมมติ ${kind} 6/10/2569`, `1.${name} 31บาท`, `2${unit}`, `จบรายการ${kind}`].join("\n");
  const issue = (name: string, unit: string): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 6, price_per_unit: 31, transaction_type: "เบิก" });

  it.each([
    ["เชียนท้อ", "เซียนท้อ", "ม12", "🍉 ผลไม้", "พุทราจีน"],
    ["มะเขือราชีนี", "มะเขือเทศราชินี", "ผ70", "🥬 ผัก", "มะเขือเทศเล็ก"],
  ])("finalizes %s as %s only in the approved weight unit", async (alias, canonical, code, category, otherProduct) => {
    expect(approvedProductCode(canonical)).toBe(code);
    expect(validate(parseWeighSession(textFor(alias, "กก", "เบิก"), DATE)).reconciliation).toEqual([]);
    for (const [entered, recorded] of [[alias, canonical], [canonical, alias]]) {
      const parsed = parseWeighSession(textFor(entered, "โล", "ชั่งคืน"), DATE);
      expect(parsed.items[0]?.product_name).toBe(entered);
      expect(validate(parsed, [issue(recorded, "กก.")]).reconciliation).toEqual([]);
    }

    for (const kind of ["เบิก", "ชั่งคืน"] as const) {
      const text = textFor(alias, kind === "เบิก" ? "กก" : "โล", kind);
      const db = new FinalizerDouble({
        pending_session_ingest: [{
          session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-weight-alias",
          line_timestamp_ms: 1000, raw_text: text,
        }],
        raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
        produce_transactions: kind === "เบิก" ? [] : [{ ...issue(canonical, "กก."), accountability_round_id: ROUND_ID }],
        daily_summaries: [],
        produce_entry_validation_reviews: [],
      });
      expect((await finalizePendingGeneration(db as never, snapshot(text), async () => ({}))).status).toBe("finalized");
      const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
      expect(call.args.p_items).toMatchObject([{ product_name: canonical, unit: "โล", quantity: 2, price_per_unit: 31 }]);
      const receipt = String((call.args.p_session as Row).notification_payload);
      expect(receipt).toContain(`${category}\n1. ${canonical}`);
      expect(receipt).toContain(`${alias} → ${canonical}`);
      expect(receipt).toContain(`รวม${kind === "เบิก" ? "เบิก" : "คืน"}: 62.00 บาท`);
      expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
    }

    const wrongUnit = parseWeighSession(textFor(alias, "ลูก", "เบิก"), DATE);
    expect(validate(wrongUnit).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "unknown_product_vocabulary", productName: alias }));
    const nearName = `${alias}พิเศษ`;
    for (const [entered, recorded, unit] of [[alias, canonical, "ลูก"], [alias, otherProduct, "โล"], [nearName, canonical, "โล"]]) {
      const parsed = parseWeighSession(textFor(entered, unit, "ชั่งคืน"), DATE);
      expect(validate(parsed, [issue(recorded, unit)]).reconciliation)
        .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: entered }));
    }
    expect(canonicalProduceProductIdentity(alias, "โล")).toBe(alias);
  });
});

describe("unit-specific vegetable spelling in LINE intake", () => {
  const textFor = (name: string, unit: string) =>
    ["ผู้ทดสอบ-ตลาดสมมติ ชั่งคืน 6/10/2569", `1.${name} 37บาท`, `2${unit}`, "จบรายการชั่งคืน"].join("\n");
  const withdrawal = (name: string, unit: string): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 7, price_per_unit: 37, transaction_type: "เบิก" });

  it.each([
    ["สาระแหน่", "สะระแหน่", "ผ104", "กำ"],
    ["บล็อกโคลี่", "บรอกโคลี", "ผ49", "หัว"],
    ["ไชยเท้า", "หัวไชเท้า", "ผ93", "หัว"],
    ["ดอกสโหน", "ดอกโสน", "ผ33", "โล"],
    ["ตั้งโอ๋", "ใบตั้งโอ๋", "ผ99", "กำ"],
  ])("finalizes %s as %s (%s) in %s only", async (alias, name, code, unit) => {
    expect(approvedProductCode(name)).toBe(code);
    for (const [entered, recorded] of [[alias, name], [name, alias]]) {
      const parsed = parseWeighSession(textFor(entered, unit), DATE);
      expect(parsed.items[0]?.product_name).toBe(entered);
      expect(validate(parsed, [withdrawal(recorded, unit)]).reconciliation).toEqual([]);
    }

    const text = textFor(alias, unit);
    const db = new FinalizerDouble({
      pending_session_ingest: [{
        session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-vegetable-alias",
        line_timestamp_ms: 1000, raw_text: text,
      }],
      raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
      produce_transactions: [{ ...withdrawal(name, unit), accountability_round_id: ROUND_ID }],
      daily_summaries: [],
      produce_entry_validation_reviews: [],
    });
    expect((await finalizePendingGeneration(db as never, snapshot(text), async () => ({}))).status).toBe("finalized");
    const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
    expect(call.args.p_items).toMatchObject([{ product_name: name, unit, quantity: 2, price_per_unit: 37 }]);
    const receipt = String((call.args.p_session as Row).notification_payload);
    expect(receipt).toContain(`🥬 ผัก\n1. ${name}`);
    expect(receipt).toContain(`${alias} → ${name}`);
    expect(receipt).toContain("รวมคืน: 74.00 บาท");
    expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);

    for (const [otherName, otherUnit] of [[alias, "ถุง"], [`${alias}พิเศษ`, unit]]) {
      const parsed = parseWeighSession(textFor(otherName, otherUnit), DATE);
      expect(validate(parsed, [withdrawal(name, otherUnit)]).reconciliation)
        .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: otherName }));
    }
    expect(canonicalProduceProductIdentity(alias, unit)).toBe(alias);
  });
});

describe("reviewed whole pineapple spelling in LINE intake", () => {
  const alias = "สะบปะรด";
  const full = "สับปะรด";
  const textFor = (name: string, unit = "ลูก") =>
    ["ผู้ทดสอบ-ตลาดสมมติ ชั่งคืน 6/10/2569", `1.${name} 19บาท`, `2${unit}`, "จบรายการชั่งคืน"].join("\n");
  const withdrawal = (name: string, unit = "ลูก"): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 7, price_per_unit: 19, transaction_type: "เบิก" });

  it("finalizes the exact alias under fruit and matches the two spellings in either direction", async () => {
    expect(approvedProductCode(full)).toBe("ม49");
    const issue = parseWeighSession(textFor(alias).replaceAll("ชั่งคืน", "เบิก"), DATE);
    expect(issue.items[0]?.transaction_type).toBe("เบิก");
    expect(validate(issue).reconciliation).toEqual([]);
    for (const [entered, recorded] of [[alias, full], [full, alias]]) {
      const text = textFor(entered);
      const parsed = parseWeighSession(text, DATE);
      expect(parsed.items[0]?.product_name).toBe(entered);
      expect(validate(parsed, [withdrawal(recorded)]).reconciliation).toEqual([]);
      const db = new FinalizerDouble({
        pending_session_ingest: [{
          session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-whole-pineapple",
          line_timestamp_ms: 1000, raw_text: text,
        }],
        raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
        produce_transactions: [{ ...withdrawal(recorded), accountability_round_id: ROUND_ID }],
        daily_summaries: [],
        produce_entry_validation_reviews: [],
      });
      const result = await finalizePendingGeneration(db as never, snapshot(text), async () => ({}));
      expect(result.status).toBe("finalized");
      const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
      expect(call.args.p_items).toMatchObject([{ product_name: full, unit: "ลูก", quantity: 2, price_per_unit: 19 }]);
      const receipt = String((call.args.p_session as Row).notification_payload);
      expect(receipt).toContain(`🍉 ผลไม้\n1. ${full}`);
      expect(receipt).toContain("รวมคืน: 38.00 บาท");
      if (entered === alias) expect(receipt).toContain(`${alias} → ${full}`);
      expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
    }
  });

  it("keeps bagged pineapple, head and bag units, and historical names distinct", () => {
    const parsed = parseWeighSession(textFor(alias), DATE);
    expect(validate(parsed, [withdrawal("สับปะรดถุง")]).reconciliation).toContainEqual(
      expect.objectContaining({ kind: "product_not_withdrawn", productName: alias }),
    );
    for (const unit of ["หัว", "ถุง"]) {
      expect(validate(parsed, [withdrawal(full, unit)]).reconciliation).toContainEqual(
        expect.objectContaining({ kind: "unit_not_withdrawn", unit: "ลูก" }),
      );
      const otherUnit = parseWeighSession(textFor(alias, unit), DATE);
      expect(validate(otherUnit, [withdrawal(full, unit)]).reconciliation).toContainEqual(
        expect.objectContaining({ kind: "product_not_withdrawn", productName: alias }),
      );
    }
    const bagReturn = parseWeighSession(textFor(alias, "ถุง"), DATE);
    expect(validate(bagReturn, [withdrawal("สับปะรดถุง", "ถุง")]).reconciliation).toContainEqual(
      expect.objectContaining({ kind: "product_not_withdrawn", productName: alias }),
    );
    const longerName = `${alias}พิเศษ`;
    expect(validate(parseWeighSession(textFor(longerName), DATE), [withdrawal(full)]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: longerName }));
    expect(canonicalProduceProductIdentity(alias, "ลูก")).toBe(alias);
  });
});

describe("reviewed unit-scoped spellings for withdrawals and both kinds of return", () => {
  const documents = [
    { command: "เบิก", kind: "เบิก", total: "รวมเบิก" },
    { command: "ชั่งคืน", kind: "คืน", total: "รวมคืน" },
    { command: "คืนเสีย", kind: "คืนเสีย", total: "รวมเสีย" },
  ] as const;
  const textFor = (name: string, unit: string, command: typeof documents[number]["command"]) =>
    [`ผู้ทดสอบ-ตลาดสมมติ ${command} 6/10/2569`, `1.${name} 23บาท`, `2${unit}`, `จบรายการ${command}`].join("\n");
  const issue = (name: string, unit: string): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 11, price_per_unit: 23, transaction_type: "เบิก" });

  it.each([
    ["เชียนทีอ", "เซียนท้อ", "ม12", "โล"],
    ["ดอกหอท", "ดอกหอม", "ผ34", "กำ"],
    ["กะหล่ำม่วง", "กะหล่ำปลีม่วง", "ผ149", "หัว"],
    ["กะกล่ำม่วง", "กะหล่ำปลีม่วง", "ผ149", "หัว"],
  ])("finalizes %s as %s (%s) in %s only", async (alias, canonical, code, unit) => {
    expect(approvedProductCode(canonical)).toBe(code);
    const enteredUnit = unit === "โล" ? "กก" : unit === "แพค" ? "แพ็ค" : unit;
    const section = code.startsWith("ม") ? "🍉 ผลไม้" : "🥬 ผัก";

    for (const { command, kind, total } of documents) {
      const text = textFor(alias, enteredUnit, command);
      const parsed = parseWeighSession(text, DATE);
      expect(parsed.items[0]).toMatchObject({ product_name: alias, transaction_type: kind, unit });
      const master = kind === "เบิก" ? [] : [issue(canonical, unit)];
      expect(validate(parsed, master).reconciliation).toEqual([]);
      if (kind !== "เบิก") {
        expect(validate(parseWeighSession(textFor(canonical, unit, command), DATE), [issue(alias, enteredUnit)]).reconciliation)
          .toEqual([]);
      }

      const db = new FinalizerDouble({
        pending_session_ingest: [{
          session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-reviewed-produce",
          line_timestamp_ms: 1000, raw_text: text,
        }],
        raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
        produce_transactions: master.map(row => ({ ...row, accountability_round_id: ROUND_ID })),
        daily_summaries: [],
        produce_entry_validation_reviews: [],
      });
      expect((await finalizePendingGeneration(db as never, snapshot(text), async () => ({}))).status).toBe("finalized");
      const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
      expect(call.args.p_items).toMatchObject([{ product_name: canonical, transaction_type: kind, unit, quantity: 2, price_per_unit: 23 }]);
      const receipt = String((call.args.p_session as Row).notification_payload);
      expect(receipt).toContain(`${section}\n1. ${canonical}`);
      expect(receipt).toContain(`${alias} → ${canonical}`);
      expect(receipt).toContain(`${total}: 46.00 บาท`);
      expect(db.rpcCalls.some(entry => entry.name === "upsert_data_quality_issues")).toBe(false);
    }

    const wrongIssue = parseWeighSession(textFor(alias, "ถุง", "เบิก"), DATE);
    expect(validate(wrongIssue).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "unknown_product_vocabulary", productName: alias }));
    for (const command of ["ชั่งคืน", "คืนเสีย"] as const) {
      const wrongReturn = parseWeighSession(textFor(alias, "ถุง", command), DATE);
      expect(validate(wrongReturn, [issue(canonical, "ถุง")]).reconciliation)
        .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: alias }));
    }
    const nearName = `${alias}พิเศษ`;
    expect(validate(parseWeighSession(textFor(nearName, unit, "ชั่งคืน"), DATE), [issue(canonical, unit)]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: nearName }));
    expect(canonicalProduceProductIdentity(alias, unit)).toBe(alias);
  });

  it("keeps registered purple cabbage separate from ordinary cabbage and other units", async () => {
    const purple = "กะหล่ำปลีม่วง";
    expect(approvedProductCode("กะหล่ำปลี")).toBe("ผ09");
    expect(canonicalProduceProductIdentity("กะหล่ำปลี", "หัว")).toBe("กะหล่ำปลี");
    for (const kind of ["ชั่งคืน", "คืนเสีย"] as const) {
      const parsed = parseWeighSession(textFor(purple, "หัว", kind), DATE);
      expect(validate(parsed, [issue("กะหล่ำปลี", "หัว")]).reconciliation)
        .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: purple }));
    }
    expect(resolveProduceCategory(purple, undefined, "หัว")).toBe("ผ");
    expect(resolveProduceCategory(purple, undefined, "โล")).toBe("uncategorized");
    expect(validate(parseWeighSession(textFor(purple, "โล", "เบิก"), DATE)).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "unknown_product_vocabulary", productName: purple }));

    const byCode = textFor("ผ149", "หัว", "เบิก");
    const db = new FinalizerDouble({
      pending_session_ingest: [{
        session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-purple-code",
        line_timestamp_ms: 1000, raw_text: byCode,
      }],
      raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
      produce_transactions: [],
      daily_summaries: [],
      produce_entry_validation_reviews: [],
    });
    expect((await finalizePendingGeneration(db as never, snapshot(byCode), async () => ({}))).status).toBe("finalized");
    const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
    expect(call.args.p_items).toMatchObject([{ product_name: purple, unit: "หัว", quantity: 2, price_per_unit: 23 }]);
    expect(String((call.args.p_session as Row).notification_payload)).toContain(`🥬 ผัก
1. ${purple}`);
  });
});

describe("reviewed catalog entries and unit-bound aliases through LINE intake", () => {
  const documents = [
    { command: "เบิก", kind: "เบิก", total: "รวมเบิก" },
    { command: "ชั่งคืน", kind: "คืน", total: "รวมคืน" },
    { command: "คืนเสีย", kind: "คืนเสีย", total: "รวมเสีย" },
  ] as const;
  type Command = typeof documents[number]["command"];
  const textFor = (name: string, unit: string, command: Command) =>
    [`ผู้ทดสอบ-ตลาดสมมติ ${command} 6/10/2569`, `1.${name} 41บาท`, `2${unit}`, `จบรายการ${command}`].join("\n");
  const issue = (name: string, unit: string): RoundMasterRow =>
    ({ product_name: name, unit, quantity: 8, price_per_unit: 41, transaction_type: "เบิก" });

  async function finalize(text: string, roundRows: RoundMasterRow[]) {
    const db = new FinalizerDouble({
      pending_session_ingest: [{
        session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "synthetic-catalog-followup",
        line_timestamp_ms: 1000, raw_text: text,
      }],
      raw_messages: [{ id: "raw-close-1", line_event_id: "close-event-1" }],
      produce_transactions: roundRows.map(row => ({ ...row, accountability_round_id: ROUND_ID })),
      daily_summaries: [],
      produce_entry_validation_reviews: [],
    });
    expect((await finalizePendingGeneration(db as never, snapshot(text), async () => ({}))).status).toBe("finalized");
    const call = db.rpcCalls.find(entry => entry.name === "try_finalize_pending_generation")!;
    return { items: call.args.p_items, receipt: String((call.args.p_session as Row).notification_payload) };
  }

  const products = [
    ["สาลึ่", "สาลี่", "ม50", "ลูก", "สาลี่หิมะ"],
    ["ฝรุั่ง", "ฝรั่ง", "ม18", "โล", "ฝรั่งกิมจู"],
    ["กล้วยหักมุก", "กล้วยหักมุก", "ม105", "หวี", "กล้วยหอม"],
    ["กล้วยหอมลูก", "กล้วยหอม", "ม03", "ลูก", "กล้วยน้ำว้า"],
    ["กล่วยหอมลูก", "กล้วยหอม", "ม03", "ลูก", "กล้วยไข่"],
    ["เลมอน", "เลมอน", "ม106", "โล", "เมล่อน"],
    ["แอปเปิ้ลนางฟ้า", "แอปเปิ้ลนางฟ้า", "ม107", "โล", "แอปเปิ้ลเจ้าหญิง"],
    ["มะม่วงเบา", "มะม่วงเบา", "ม108", "โล", "มะม่วงแก้วขมิ้น"],
    ["ผักโขมป๊อบอาย", "ผักโขมป๊อบอาย", "ผ167", "กำ", "ผักโขมเล็ก"],
    ["ถั่วฝักยาวดำ", "ถั่วฝักยาวดำ", "ผ168", "กำ", "ถั่วฝักยาว"],
    ["ผักแพครวม", "ผักแพครวม", "ผ169", "แพค", "กะหล่ำปลี"],
    ["ผักกาดแก้ว", "ผักกาดแก้ว", "ผ170", "หัว", "ผักกาดขาว"],
    ["แอปเปิ้งนางฟ้า", "แอปเปิ้ลนางฟ้า", "ม107", "โล", "แอปเปิ้ล"],
    ["เรม่อน", "เลมอน", "ม106", "โล", "เมล่อน"],
    ["เรมอท", "เลมอน", "ม106", "โล", "มะนาว"],
    ["เซึยนทัอ", "เซียนท้อ", "ม12", "โล", "พุทราจีน"],
    ["มะม่วงเขียวเสวย", "มะม่วงเขียวเสวย", "ม109", "โล", "มะม่วงแก้วขมิ้น"],
    ["แคนตาลูป", "แคนตาลูป", "ม110", "ลูก", "แตงไทย"],
    ["ละมุด", "ละมุด", "ม111", "โล", "ลูกพลับ"],
    ["เขียวเสวย", "มะม่วงเขียวเสวย", "ม109", "โล", "มะม่วงแก้วขมิ้น"],
    ["แคนตาลุป", "แคนตาลูป", "ม110", "ลูก", "แตงไทย"],
    ["ถั่วฝักยาวเขียว", "ถั่วฝักยาว", "ผ42", "กำ", "ถั่วฝักยาวดำ"],
    ["พริกไทยอ่อน", "พริกไทยอ่อน", "ผ171", "แพค", "พริกสด"],
    ["พริกไทย", "พริกไทยอ่อน", "ผ171", "แพค", "พริกสด"],
    ["แก้งขมิ้น", "มะม่วงแก้วขมิ้น", "ม72", "โล", "มะม่วงเบา"],
    ["แอปเป้ลนางฟ้า", "แอปเปิ้ลนางฟ้า", "ม107", "โล", "แอปเปิ้ลเจ้าหญิง"],
    ["เมลอน", "เลมอน", "ม106", "โล", "เมล่อน"],
    ["กนะชายซอย", "กระชายซอย", "ผ03", "แพค", "กระชาย"],
    ["เรมอ่น", "เลมอน", "ม106", "โล", "เมล่อน"],
    ["บอคเคอรี่", "บรอกโคลี", "ผ49", "หัว", "กะหล่ำดอก"],
    ["แตงกวายึ่ปุ่น", "แตงกวาญี่ปุ่น", "ผ38", "แพค", "แตงกวา"],
    ["แตงกวายี่ปุ่น", "แตงกวาญี่ปุ่น", "ผ38", "แพค", "แตงกวา"],
    ["หน่อไม้ตัมเหลืองซอย", "หน่อไม้ต้มเหลืองซอย", "ผ147", "ถุง", "หน่อไม้ต้มเหลืองกลม"],
    ["บวบเหลึ่ยม", "บวบเหลี่ยม", "ผ48", "ลูก", "บวบหอม"],
    ["เครืีองผัดฉ่า", "เครื่องผัดฉ่า", "ผ116", "แพค", "เครื่องต้มยำ"],
    ["แตงกวาญึ่ปุ่น", "แตงกวาญี่ปุ่น", "ผ38", "แพค", "แตงกวา"],
    ["มะระขึ้นก", "มะระขี้นก", "ผ80", "แพค", "มะระจีน"],
    ["มพเขือยาวม่วง", "มะเขือยาวม่วง", "ผ76", "แพค", "มะเขือยาวเขียว"],
    ["ผักกาดขาวกำ", "ผักกาดขาวกำ", "ผ150", "กำ", "ผักกาดขาว"],
    ["เต้าหุ้แผ่น", "เต้าหู้แผ่น", "ผ151", "แผ่น", "เต้าหู้หลอด"],
    ["เต้าหุ้หลอด", "เต้าหู้หลอด", "ผ152", "หลอด", "เต้าหู้พวง"],
    ["เต้าหุ้พวง", "เต้าหู้พวง", "ผ153", "พวง", "เต้าหู้แผ่น"],
    ["พริกแห้งทอด", "พริกแห้งทอด", "ผ154", "แพค", "พริกแห้ง"],
    ["แตงโมอ่อน", "แตงโมอ่อน", "ผ155", "แพค", "แตงโม"],
    ["มะเขือเล็กรวม", "มะเขือเล็กรวม", "ผ156", "แพค", "มะเขือเทศเล็ก"],
    ["ข่า", "ข่า", "ผ157", "แพค", "ข่าอ่อน"],
    ["พริกขี้หนู", "พริกขี้หนู", "ผ158", "แพค", "พริกสวน"],
    ["หน่อไม้ต้มเหลือง", "หน่อไม้ต้มเหลือง", "ผ159", "ถุง", "หน่อไม้ต้มเหลืองกลม"],
    ["พริกชีฟ้่า", "พริกชีฟ้า", "ผ160", "แพค", "พริกชีฟ้าแดง"],
    ["ดอกผักปลัง", "ดอกผักปลัง", "ผ161", "โล", "ผักปลัง"],
    ["กล่วยไข่", "กล้วยไข่", "ม01", "หวี", "กล้วยหอม"],
    ["กล่วยน้ำหว้า", "กล้วยน้ำว้า", "ม02", "หวี", "กล้วยหักมุก"],
    ["โหระพา", "ใบโหระพา", "ผ103", "กำ", "ใบแมงลัก"],
    ["ใบสะระแหน่", "สะระแหน่", "ผ104", "กำ", "ใบโหระพา"],
    ["สลัดคอตใบนิีม", "สลัดคอตนิ่ม", "ผ128", "หัว", "สลัดคอตใบแข็ง"],
    ["ข่าวคั่ว", "ข้าวคั่ว", "ผ118", "ถุง", "ข้าวสาร"],
    ["แกัวขมิ้น", "มะม่วงแก้วขมิ้น", "ม72", "โล", "แก้วมังกรแดง"],
    ["สาลีี", "สาลี่", "ม50", "ลูก", "สาลี่หิมะ"],
    ["ส้มสายน้ำผึ่ง", "ส้มสายน้ำผึ้ง", "ม100", "โล", "ส้มจีน"],
    ["กล้วยน้ำห้วา", "กล้วยน้ำว้า", "ม02", "หวี", "กล้วยหักมุก"],
    ["ใบตั่งโอ้", "ใบตั้งโอ๋", "ผ99", "กำ", "ใบคื่นช่าย"],
    ["กะหลำ่ปลี", "กะหล่ำปลี", "ผ09", "หัว", "กะหล่ำปลีม่วง"],
    ["พรืกแห้ง", "พริกแห้ง", "ผ113", "ถุง", "พริกแห้งทอด"],
    ["ข้าวโพด", "ข้าวโพด", "ผ162", "แพค", "ข้าวโพดอ่อน"],
    ["เห็ดฮิเมจิ", "เห็ดฮิเมจิ", "ห07", "แพค", "เห็ดเข็มทอง"],
    ["มะระลูก", "มะระลูก", "ผ163", "ลูก", "มะระลูกใหญ่"],
    ["ดอกสลิด", "ดอกสลิด", "ผ164", "โล", "ดอกขจร"],
    ["ผักกาดลุ่ย", "ผักกาดลุ้ย", "ผ119", "หัว", "ผักกาดขาว"],
    ["ผักชีใบเลืีอย", "ผักชีใบเลื่อย", "ผ60", "กำ", "ผักชีไทย"],
    ["พรืกป่น", "พริกป่น", "ผ114", "ถุง", "พริกแห้ง"],
    ["แตงโมออ่น", "แตงโมอ่อน", "ผ155", "แพค", "แตงโม"],
    ["้ข้าวโพดอ่อน", "ข้าวโพดอ่อน", "ผ19", "แพค", "ข้าวโพด"],
    ["แตงสึทอง", "แตงสีทอง", "ม103", "ลูก", "แตงโม"],
    ["ลำใย", "ลำไย", "ม40", "โล", "ลำไยอบแห้ง"],
    ["แตฃไทย", "แตงไทย", "ม13", "ลูก", "แตงสีทอง"],
    ["แตงไทบ", "แตงไทย", "ม13", "ลูก", "แตงสีทอง"],
    ["ลุูกไหน", "ลูกไหน", "ม43", "โล", "ลูกไหนแดง"],
    ["สัมสายน้ำผึ้ง", "ส้มสายน้ำผึ้ง", "ม100", "โล", "ส้มจีน"],
    ["ใบยึ่หร่า", "ใบยี่หร่า", "ผ138", "กำ", "ใบโหระพา"],
    ["พรืกชีฟ้า", "พริกชีฟ้า", "ผ160", "แพค", "พริกสด"],
    ["หน่อไม้ต้มเหลือวงกลม", "หน่อไม้ต้มเหลืองกลม", "ผ146", "ถุง", "หน่อไม้ต้มเหลืองซอย"],
    ["ส้มเขียวหวาย", "ส้มเขียวหวาน", "ม45", "โล", "ส้มจีน"],
    ["แอบเปิ้ล", "แอปเปิ้ล", "ม62", "ลูก", "แอปเปิ้ลเขียว"],
    ["กะหล่ำหัวใจ", "กะหล่ำปลีหัวใจ", "ผ11", "หัว", "กะหล่ำปลี"],
    ["พรืกสด", "พริกสด", "ผ110", "แพค", "พริกป่น"],
    ["มะชามเปีก", "มะขามเปียก", "ผ117", "แพค", "มะขามป้อม"],
    ["เห็ดแพค", "เห็ดแพค", "ห08", "แพค", "เห็ดฮิเมจิ"],
    ["แคบหมู", "แคบหมู", "ป38", "ถุง", "พริกแห้ง"],
    ["ผัดกาดดำ", "ผัดกาดดำ", "ผ165", "กำ", "ผักกาดขาวกำ"],
    ["ผักกาดกำ", "ผัดกาดดำ", "ผ165", "กำ", "ผักกาดขาวกำ"],
    ["แตงญี่ปุ่น", "แตงญี่ปุ่น", "ผ166", "แพค", "แตงกวาญี่ปุ่น"],
    ["แตงยี่ปุ่น", "แตงญี่ปุ่น", "ผ166", "แพค", "แตงกวาญี่ปุ่น"],
  ] as const;

  it.each(products)("resolves %s to %s (%s) in %s and keeps %s separate", async (typed, name, code, unit, otherName) => {
    expect(approvedProductCode(name)).toBe(code);
    const enteredUnit = unit === "โล" ? "กก" : unit === "แพค" ? "แพ็ค" : unit;
    const categoryCode = code[0] as "ม" | "ผ" | "ห" | "ป";
    const category = reportCategoryHeading(categoryCode);
    for (const { command, kind, total } of documents) {
      const text = textFor(typed, enteredUnit, command);
      const parsed = parseWeighSession(text, DATE);
      expect(parsed.items[0]).toMatchObject({ product_name: typed, transaction_type: kind, unit });
      const roundRows = kind === "เบิก" ? [] : [issue(name, unit)];
      expect(validate(parsed, roundRows).reconciliation).toEqual([]);
      if (kind !== "เบิก") {
        expect(validate(parseWeighSession(textFor(name, unit, command), DATE), [issue(typed, enteredUnit)]).reconciliation)
          .toEqual([]);
        expect(validate(parsed, [issue(otherName, unit)]).reconciliation)
          .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: typed }));
      }
      const finalized = await finalize(text, roundRows);
      expect(finalized.items).toMatchObject([{ product_name: name, transaction_type: kind, unit, quantity: 2, price_per_unit: 41 }]);
      expect(finalized.receipt).toContain(`${category}\n1. ${name}`);
      expect(finalized.receipt).toContain(`${total}: 82.00 บาท`);
      if (typed !== name) expect(finalized.receipt).toContain(`${typed} → ${name}`);
    }

    const wrongUnit = "ขวด";
    const wrongIssue = parseWeighSession(textFor(typed, wrongUnit, "เบิก"), DATE);
    expect(validate(wrongIssue).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "unknown_product_vocabulary", productName: typed }));
    const wrongReturn = parseWeighSession(textFor(typed, wrongUnit, "คืนเสีย"), DATE);
    const mismatch = typed === name || name.startsWith("เต้าหู้") ? "unit_not_withdrawn" : "product_not_withdrawn";
    expect(validate(wrongReturn, [issue(name, unit)]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: mismatch, productName: typed }));
    expect(canonicalProduceIntakeIdentity(`${typed}พิเศษ`, unit)).toBe(`${typed}พิเศษ`);
  });

  it.each([
    ["สาลีี", "โล"],
    ["ส้มสายน้ำผึ่ง", "ลูก"],
    ["กล้วยน้ำห้วา", "เครือ"],
    ["พริกไทยอ่อน", "ถุง"],
    ["แอปเปิ้ลนางฟ้า", "ขวด"],
    ["มะม่วงเบา", "ขวด"],
    ["ผักโขมป๊อบอาย", "ขวด"],
    ["ถั่วฝักยาวดำ", "ขวด"],
    ["ผักแพครวม", "ขวด"],
    ["ผักกาดแก้ว", "ขวด"],
  ])("keeps %s unresolved in the finalized LINE receipt for unit %s", async (typed, unit) => {
    const result = await finalize(textFor(typed, unit, "เบิก"), []);
    expect(result.items).toMatchObject([{ product_name: typed, unit, quantity: 2, price_per_unit: 41 }]);
    expect(result.receipt).toContain(`❓ ไม่จัดหมวด\n1. ${typed}`);
  });

  it.each([
    ["กล้วยหอมลูก", "กล้วยหอม", "ลูก", "หวี"],
    ["กล่วยหอมลูก", "กล้วยหอม", "ลูก", "หวี"],
    ["ใบตั่งโอ้", "ใบตั้งโอ๋", "กำ", "โล"],
    ["เรมอ่น", "เลมอน", "โล", "ลูก"],
    ["แอปเปิ้งนางฟ้า", "แอปเปิ้ลนางฟ้า", "โล", "ลูก"],
    ["เรม่อน", "เลมอน", "โล", "ลูก"],
    ["เรมอท", "เลมอน", "โล", "แพค"],
    ["เซึยนทัอ", "เซียนท้อ", "โล", "ลูก"],
    ["เขียวเสวย", "มะม่วงเขียวเสวย", "โล", "ลูก"],
    ["แคนตาลุป", "แคนตาลูป", "ลูก", "โล"],
    ["ถั่วฝักยาวเขียว", "ถั่วฝักยาว", "กำ", "แพค"],
    ["พริกไทย", "พริกไทยอ่อน", "แพค", "ถุง"],
    ["แก้งขมิ้น", "มะม่วงแก้วขมิ้น", "โล", "ลูก"],
    ["แอปเป้ลนางฟ้า", "แอปเปิ้ลนางฟ้า", "โล", "ลูก"],
    ["เมลอน", "เลมอน", "โล", "ลูก"],
    ["กะหลำ่ปลี", "กะหล่ำปลี", "หัว", "กำ"],
    ["ผักกาดลุ่ย", "ผักกาดลุ้ย", "หัว", "กำ"],
    ["ผักชีใบเลืีอย", "ผักชีใบเลื่อย", "กำ", "แพค"],
    ["พรืกป่น", "พริกป่น", "ถุง", "แพค"],
    ["หน่อไม้ตัมเหลืองซอย", "หน่อไม้ต้มเหลืองซอย", "ถุง", "แพค"],
    ["บวบเหลึ่ยม", "บวบเหลี่ยม", "ลูก", "โล"],
    ["เครืีองผัดฉ่า", "เครื่องผัดฉ่า", "แพค", "ถุง"],
    ["แตงกวาญึ่ปุ่น", "แตงกวาญี่ปุ่น", "แพค", "ลูก"],
    ["แตงโมออ่น", "แตงโมอ่อน", "แพค", "ลูก"],
    ["้ข้าวโพดอ่อน", "ข้าวโพดอ่อน", "แพค", "หัว"],
    ["แตงสึทอง", "แตงสีทอง", "ลูก", "แพค"],
    ["ลำใย", "ลำไย", "โล", "ลูก"],
    ["แตฃไทย", "แตงไทย", "ลูก", "แพค"],
    ["แตงไทบ", "แตงไทย", "ลูก", "แพค"],
    ["ลุูกไหน", "ลูกไหน", "โล", "ลูก"],
    ["สัมสายน้ำผึ้ง", "ส้มสายน้ำผึ้ง", "โล", "ลูก"],
    ["ใบยึ่หร่า", "ใบยี่หร่า", "กำ", "แพค"],
    ["พรืกชีฟ้า", "พริกชีฟ้า", "แพค", "ถุง"],
    ["หน่อไม้ต้มเหลือวงกลม", "หน่อไม้ต้มเหลืองกลม", "ถุง", "แพค"],
    ["ส้มเขียวหวาย", "ส้มเขียวหวาน", "โล", "ลูก"],
    ["แอบเปิ้ล", "แอปเปิ้ล", "ลูก", "โล"],
    ["กะหล่ำหัวใจ", "กะหล่ำปลีหัวใจ", "หัว", "แพค"],
    ["พรืกสด", "พริกสด", "แพค", "ถุง"],
    ["มะชามเปีก", "มะขามเปียก", "แพค", "ถุง"],
    ["พรืกแห้ง", "พริกแห้ง", "ถุง", "แพค"],
    ["ผักกาดกำ", "ผัดกาดดำ", "กำ", "หัว"],
    ["แตงยี่ปุ่น", "แตงญี่ปุ่น", "แพค", "ถุง"],
  ])("keeps %s unclassified and unpaired in LINE outside its reviewed unit", async (typed, canonical, approvedUnit, wrongUnit) => {
    for (const { command, kind, total } of documents) {
      const text = textFor(typed, wrongUnit, command);
      const roundRows = kind === "เบิก" ? [] : [issue(canonical, approvedUnit), issue(canonical, wrongUnit)];
      const result = await finalize(text, roundRows);
      expect(result.items).toMatchObject([{ product_name: typed, transaction_type: kind, unit: wrongUnit, quantity: 2, price_per_unit: 41 }]);
      expect(result.receipt).toContain(`❓ ไม่จัดหมวด\n1. ${typed}`);
      expect(result.receipt).toContain(`${total}: 82.00 บาท`);
      if (kind !== "เบิก") {
        expect(validate(parseWeighSession(text, DATE), roundRows).reconciliation)
          .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
      }
    }
  });

  it.each([
    ["ลุูกไหน", "ลูกไหนเขียว", "โล"],
    ["ผักโขมป๊อบอาย", "ผักโขมใหญ่", "กำ"],
    ["แอปเปิ้งนางฟ้า", "แอปเปิ้ลเจ้าหญิง", "โล"],
    ["ลุูกไหน", "ลูกไหนดำ", "โล"],
    ["ลุูกไหน", "ลูกไหนดำแดง", "โล"],
    ["แอบเปิ้ล", "แอปเปิ้ลแคระ", "ลูก"],
    ["แอบเปิ้ล", "แอปเปิ้ลเจ้าหญิง", "ลูก"],
    ["กะหล่ำหัวใจ", "กะหล่ำปลีม่วง", "หัว"],
    ["หน่อไม้ต้มเหลือวงกลม", "หน่อไม้ต้มเหลือง", "ถุง"],
  ])("does not pair %s with %s", (typed, otherName, unit) => {
    const returned = parseWeighSession(textFor(typed, unit, "ชั่งคืน"), DATE);
    expect(validate(returned, [issue(otherName, unit)]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
  });

  it("keeps recorded prices when the reviewed orange spelling matches the product", async () => {
    const text = textFor("ส้มเขียวหวาย", "โล", "ชั่งคืน");
    const parsed = parseWeighSession(text, DATE);
    const first = issue("ส้มเขียวหวาน", "โล");
    const second = { ...first, price_per_unit: 57 };
    expect(validate(parsed, [second]).advisories)
      .toContainEqual(expect.objectContaining({ kind: "price_not_withdrawn", enteredPrice: 41, withdrawnPrices: [57] }));
    expect(validate(parsed, [first, second]).advisories).toEqual([]);
    expect((await finalize(text, [first, second])).items)
      .toMatchObject([{ product_name: "ส้มเขียวหวาน", unit: "โล", price_per_unit: 41 }]);
  });

  it("keeps the pending lemon spelling unresolved", () => {
    expect(canonicalProduceIntakeIdentity("เรม่อท", "โล")).toBe("เรม่อท");
  });

  it("keeps Hom banana bunch and piece withdrawals independent in the round master", async () => {
    const bunches = { ...issue("กล้วยหอม", "หวี"), quantity: 2, price_per_unit: 80 };
    const pieces = { ...issue("กล้วยหอมลูก", "ลูก"), quantity: 13, price_per_unit: 7 };
    const text = [
      "ผู้ทดสอบ-ตลาดสมมติ ชั่งคืน 6/10/2569",
      "1.กล้วยหอม 80บาท", "2หวี",
      "2.กล่วยหอมลูก 7บาท", "10ลูก",
      "จบรายการชั่งคืน",
    ].join("\n");
    const parsed = parseWeighSession(text, DATE);
    expect(validate(parsed, [bunches, pieces]).reconciliation).toEqual([]);
    expect(validate(parsed, [bunches]).reconciliation).toContainEqual(
      expect.objectContaining({ kind: "unit_not_withdrawn", unit: "ลูก" }),
    );
    const result = await finalize(text, [bunches, pieces]);
    expect(result.items).toMatchObject([
      { product_name: "กล้วยหอม", unit: "หวี", quantity: 2, price_per_unit: 80 },
      { product_name: "กล้วยหอม", unit: "ลูก", quantity: 10, price_per_unit: 7 },
    ]);
    expect(result.receipt).toContain("กล่วยหอมลูก → กล้วยหอม");
  });

  it.each(["เมล่อน", "เมล่อนกล่อง", "มะนาว"])("keeps เรมอ่น separate from %s", (otherName) => {
    const name = "เรมอ่น";
    const returned = parseWeighSession(textFor(name, "โล", "ชั่งคืน"), DATE);
    expect(validate(returned, [issue(otherName, "โล")]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn", productName: name }));
  });

  it("keeps the registered Japanese cucumber in the LINE vegetable receipt", async () => {
    const name = "แตงกวาญี่ปุ่น";
    const text = textFor(name, "แพ็ค", "ชั่งคืน");
    expect(approvedProductCode(name)).toBe("ผ38");
    expect(canonicalProduceIntakeIdentity("แตงกวายี่ปุ่น", "ถุง")).toBe("แตงกวายี่ปุ่น");
    expect(resolveProduceCategory(name, undefined, "แพค")).toBe("ผ");
    const alias = parseWeighSession(textFor("แตงกวายี่ปุ่น", "แพค", "ชั่งคืน"), DATE);
    expect(validate(alias, [issue("แตงญี่ปุ่น", "แพค")]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
    const roundRows = [issue(name, "แพค")];
    expect(validate(parseWeighSession(text, DATE), roundRows).reconciliation).toEqual([]);
    const result = await finalize(text, roundRows);
    expect(result.items).toMatchObject([{ product_name: name, unit: "แพค", quantity: 2, price_per_unit: 41 }]);
    expect(result.receipt).toContain(`🥬 ผัก\n1. ${name}`);
    expect(result.receipt).not.toContain("ไม่จัดหมวด");
  });

  it.each([
    ["เต้าหุ้แผ่น", "เต้าหู้แผ่น", "แพค"],
    ["เต้าหุ้หลอด", "เต้าหู้หลอด", "ขวด"],
  ])("corrects %s while retaining the actual wrong unit", async (typed, canonical, unit) => {
    const result = await finalize(textFor(typed, unit, "เบิก"), []);
    expect(result.items).toMatchObject([{ product_name: canonical, unit, quantity: 2, price_per_unit: 41 }]);
    expect(result.receipt).toContain(`${typed} → ${canonical}`);
    expect(result.receipt).toContain("ไม่จัดหมวด");
    expect(result.receipt).toContain("รวมเบิก: 82.00 บาท");
  });

  it.each([
    ["ผ151", "เต้าหุ้แผ่น", "เต้าหู้แผ่น", "แผ่น", "ถุง"],
    ["ผ152", "เต้าหุ้หลอด", "เต้าหู้หลอด", "หลอด", "อัน"],
  ])("uses the same product code %s for both approved units without pairing them", async (code, alias, name, firstUnit, secondUnit) => {
    for (const [unit, otherUnit] of [[firstUnit, secondUnit], [secondUnit, firstUnit]]) {
      for (const { command, kind, total } of documents) {
        const text = textFor(kind === "เบิก" ? code : alias, unit, command);
        const parsed = parseWeighSession(text, DATE);
        const roundRows = kind === "เบิก" ? [] : [issue(name, unit)];
        expect(validate(parsed, roundRows).reconciliation).toEqual([]);
        if (kind !== "เบิก") {
          expect(validate(parsed, [issue(name, otherUnit)]).reconciliation)
            .toContainEqual(expect.objectContaining({ kind: "unit_not_withdrawn" }));
        }
        const result = await finalize(text, roundRows);
        expect(result.items).toMatchObject([{ product_name: name, transaction_type: kind, unit, quantity: 2, price_per_unit: 41 }]);
        expect(result.receipt).toContain(`🥬 ผัก\n1. ${name}`);
        expect(result.receipt).toContain(`${total}: 82.00 บาท`);
      }
    }
  });

  it("keeps ผักกาดหัว in review and does not pair it with หัวไชเท้า", async () => {
    const name = "ผักกาดหัว";
    const withdrawal = textFor(name, "หัว", "เบิก");
    expect(validate(parseWeighSession(withdrawal, DATE)).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "unknown_product_vocabulary", productName: name }));
    const result = await finalize(withdrawal, []);
    expect(result.items).toMatchObject([{ product_name: name, unit: "หัว" }]);
    expect(result.receipt).toContain(`ไม่จัดหมวด\n1. ${name}`);
    expect(validate(parseWeighSession(textFor(name, "หัว", "ชั่งคืน"), DATE), [issue("หัวไชเท้า", "หัว")]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
  });

  it("does not pair มะระลูก with plain มะระ even if the units agree", () => {
    const returned = parseWeighSession(textFor("มะระลูก", "ลูก", "ชั่งคืน"), DATE);
    expect(validate(returned, [issue("มะระ", "ลูก")]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
  });

  it.each(["ลูก", "กล่อง"])("keeps เมลอน unresolved in context-free LINE intake for %s", async (unit) => {
    expect(canonicalProduceIntakeIdentity("เมลอน", unit)).toBe("เมลอน");
    const result = await finalize(textFor("เมลอน", unit, "เบิก"), []);
    expect(result.items).toMatchObject([{ product_name: "เมลอน", unit, quantity: 2, price_per_unit: 41 }]);
    expect(result.receipt).toContain("ไม่จัดหมวด");
  });

  it.each([
    ["เซึยนทัอ", "โล", "เซียนท้อ", "fruit"],
    ["เขียวเสวย", "กก", "มะม่วงเขียวเสวย", "fruit"],
    ["แคนตาลุป", "ลูก", "แคนตาลูป", "fruit"],
    ["ละมุด", "โล", "ละมุด", "fruit"],
    ["ถั่วฝักยาวเขียว", "กำ", "ถั่วฝักยาว", "vegetable"],
    ["ถั่วฝักยาวดำ", "กำ", "ถั่วฝักยาวดำ", "vegetable"],
  ] as const)("classifies the finalized LINE product %s in report totals", async (typed, unit, name, section) => {
    const result = await finalize(textFor(typed, unit, "เบิก"), []);
    const [item] = result.items as WeighSession["items"];
    expect(item.product_name).toBe(name);
    expect(item.unit).toBe(unit === "กก" ? "โล" : unit);
    expect(documentProductSection(item.product_name, item.unit ?? "")).toBe(section);
  });

  it("accepts the distinct lemon code and keeps melon and lime separate", async () => {
    const result = await finalize(textFor("ม106", "กก", "เบิก"), []);
    expect(result.items).toMatchObject([{ product_name: "เลมอน", unit: "โล", quantity: 2, price_per_unit: 41 }]);
    expect(result.receipt).toContain("🍉 ผลไม้\n1. เลมอน");
    for (const [code, name, unit] of [["ม94", "เมล่อน", "โล"], ["ม78", "เมล่อนกล่อง", "กล่อง"]]) {
      expect(approvedProductCode(name)).toBe(code);
      const distinct = await finalize(textFor(name, unit, "เบิก"), []);
      expect(distinct.items).toMatchObject([{ product_name: name, unit }]);
    }
    for (const name of ["เมล่อน", "เมล่อนกล่อง", "มะนาว"]) {
      expect(canonicalProduceIntakeIdentity(name, "โล")).not.toBe("เลมอน");
      const returned = parseWeighSession(textFor(name, "โล", "ชั่งคืน"), DATE);
      expect(validate(returned, [issue("เลมอน", "โล")]).reconciliation)
        .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
    }
  });

  it("keeps an unreviewed leading Thai tone mark visible in the LINE receipt", async () => {
    const name = "้เรมอท";
    const result = await finalize(textFor(name, "โล", "เบิก"), []);
    expect(result.items).toMatchObject([{ product_name: name, unit: "โล" }]);
    expect(result.receipt).toContain(`❓ ไม่จัดหมวด\n1. ${name}`);
  });

  it("accepts the new Hak Muk banana code while leaving the withdrawn draft code unused", async () => {
    const result = await finalize(textFor("ม105", "หวี", "เบิก"), []);
    expect(result.items).toMatchObject([{ product_name: "กล้วยหักมุก", unit: "หวี" }]);
    expect(approvedProductCode("กล้วยน้ำว้า")).toBe("ม02");
    expect(approvedProductCode("กล้วยหอม")).toBe("ม03");
    const ordinary = parseWeighSession(textFor("กล้วยหักมุก", "หวี", "ชั่งคืน"), DATE);
    expect(validate(ordinary, [issue("กล้วยน้ำว้า", "หวี")]).reconciliation)
      .toContainEqual(expect.objectContaining({ kind: "product_not_withdrawn" }));
    expect(getWeighSessionFinalizationErrors(parseWeighSession(textFor("ม104", "หวี", "เบิก"), DATE))).not.toEqual([]);
  });
});

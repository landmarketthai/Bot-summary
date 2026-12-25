import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { finalizePendingGeneration } from "./pending-session-finalizer";
import type { PendingSession } from "./pending-session-service";
import { sendProduceNameCards } from "./produce-name-card-sender";
import type { ProduceValidationReconciliation } from "@/lib/produce/entry-validation";
import { PRODUCE_NAME_CARD_ENV } from "@/lib/produce/name-corrections";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

const ROUND = "round-1";
const SESSION = "produce-1";
const TYPO = "กะหล่ำปลีมวง";
const RIGHT = "กะหล่ำปลีม่วง";
const UNKNOWN = "ซซซซซซซซ";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

class Db {
  reads: string[] = [];
  inserts: Row[] = [];
  rpcCalls: { name: string; args: Row }[] = [];
  insertError: Row | null = null;
  rpcResult: Row = { status: "finalized", session_id: SESSION, notification_id: "notify-1" };

  constructor(readonly tables: Record<string, Row[]>) {}

  from = (table: string) => {
    this.reads.push(table);
    const filters: ((row: Row) => boolean)[] = [];
    const rows = () => (this.tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
    const where = (filter: (row: Row) => boolean) => (filters.push(filter), builder);
    const builder: any = {
      select: () => builder,
      update: () => builder,
      upsert: () => builder,
      order: () => builder,
      limit: () => builder,
      range: () => builder,
      not: () => builder,
      is: (c: string, v: unknown) => where((r) => (r[c] ?? null) === v),
      eq: (c: string, v: unknown) => where((r) => r[c] === v),
      lte: (c: string, v: unknown) => where((r) => Number(r[c]) <= Number(v)),
      in: (c: string, v: unknown[]) => where((r) => v.includes(r[c])),
      insert: async (added: Row[]) => {
        if (!this.insertError) this.inserts.push(...added);
        return { error: this.insertError };
      },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: rows(), error: null }).then(resolve),
    };
    return builder;
  };

  rpc = async (name: string, args: Row) => {
    this.rpcCalls.push({ name, args });
    if (name === "try_finalize_pending_generation") return { data: this.rpcResult, error: null };
    if (name === "bind_plain_text_accountability_round") {
      return { data: { outcome: "bound", accountability_round_id: ROUND, market_label: "ทดสอบ" }, error: null };
    }
    return { data: null, error: null };
  };
}

const item = (n: number, name: string, patch: Row = {}): Row => ({
  id: uuid(n), session_id: SESSION, item_number: n, product_name: name, unit: "หัว",
  transaction_type: "เบิก", price_per_unit: 20, basis_quantity: null, basis_price: null, ...patch,
});
const answer = (name: string, canonical: string | null): Row => ({
  id: 1, produce_item_id: uuid(900), typed_name: name, unit: "หัว", canonical_name: canonical,
  decided_by: "person", answered_at: "2026-12-24T00:00:00Z",
});
const db = (items: Row[], extra: Record<string, Row[]> = {}) => new Db({
  // Item 900 is where the earlier answers were given.
  produce_items: [...items, item(900, "เดิม", { session_id: "earlier" })],
  produce_sessions: [
    { id: SESSION, accountability_round_id: ROUND, voided_at: null },
    { id: "earlier", accountability_round_id: "round-0", voided_at: null },
  ],
  ...extra,
});
const vocabulary = (n: number, name: string, choices: string[] = [RIGHT]): ProduceValidationReconciliation => ({
  kind: "unknown_product_vocabulary", itemNumber: n, productName: name,
  suggestions: choices.map((canonicalName) => ({ canonicalName })),
} as ProduceValidationReconciliation);
const notWithdrawn = (n: number, name: string, choices: string[] = []): ProduceValidationReconciliation => ({
  kind: "product_not_withdrawn", itemNumber: n, productName: name, unit: "หัว", suggestions: choices,
});

interface Sent { to: string; text: string; retryKey?: string; message?: any; signal?: AbortSignal }

function recorder(failFirst = false) {
  const sent: Sent[] = [];
  const push = async (to: string, text: string, retryKey?: string, options: any = {}) => {
    sent.push({ to, text, retryKey, message: options.message, signal: options.signal });
    if (failFirst && sent.length === 1) throw new Error("LINE down");
    return {};
  };
  return { sent, push };
}

async function send(client: Db, issues: ProduceValidationReconciliation[], failFirst = false) {
  const { sent, push } = recorder(failFirst);
  await sendProduceNameCards({
    client: client as never, sessionId: SESSION, accountabilityRoundId: ROUND, chatId: "group-1",
    businessDate: "2026-12-25", marketLabel: "ตลาด", sellerLabel: "คนขาย", issues, push,
  });
  return sent;
}

const bubbles = (sent: Sent[]) => sent.flatMap((s) => s.message?.contents.contents ?? []);
const title = (bubble: any) => bubble.body.contents[0].text;
const buttons = (bubble: any) => bubble.footer.contents.map((b: any) => [b.style, b.action.label]);

let previous: string | undefined;
beforeEach(() => { previous = process.env[PRODUCE_NAME_CARD_ENV]; process.env[PRODUCE_NAME_CARD_ENV] = "true"; });
afterEach(() => {
  if (previous === undefined) delete process.env[PRODUCE_NAME_CARD_ENV];
  else process.env[PRODUCE_NAME_CARD_ENV] = previous;
});

describe("produce name card sender", () => {
  it("does nothing with the feature off or without a name issue", async () => {
    const client = db([item(1, TYPO)]);
    expect(await send(client, [])).toEqual([]);
    delete process.env[PRODUCE_NAME_CARD_ENV];
    expect(await send(client, [vocabulary(1, TYPO)])).toEqual([]);
    expect(client.reads).toEqual([]);
  });

  it("asks about a new misspelling in the chat and stores nothing", async () => {
    const client = db([item(1, TYPO)]);
    const sent = await send(client, [vocabulary(1, TYPO)]);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("group-1");
    expect(sent[0].signal).toBeInstanceOf(AbortSignal);
    expect(bubbles(sent).map(buttons)).toEqual([[["primary", RIGHT], ["secondary", "ชื่อนี้ถูกแล้ว"]]]);
    expect(client.inserts).toEqual([]);
  });

  it("applies a learned name to the whole round with one row and offers undo", async () => {
    const client = db([item(1, TYPO), item(2, TYPO)], { produce_name_corrections: [answer(TYPO, RIGHT)] });
    const sent = await send(client, [vocabulary(1, TYPO)]);
    expect(client.inserts.map((r) => [
      r.produce_item_id, r.accountability_round_id, r.typed_name, r.canonical_name, r.decided_by,
    ])).toEqual([[uuid(1), ROUND, TYPO, RIGHT, "learned"]]);
    const [bubble] = bubbles(sent);
    expect(title(bubble)).toBe("แก้ชื่อให้แล้ว");
    expect(bubble.body.contents[1].text).toBe(`ข้อ 1 · ${TYPO} → ${RIGHT}`);
    expect(buttons(bubble)).toEqual([["secondary", "ใช้ชื่อเดิม"]]);
    expect(bubble.footer.contents[0].action.data).toBe(`pnc1:${uuid(1)}:k:`);
    // A seeded central price cannot be undone, so a learned name seeds none.
    expect(client.rpcCalls).toEqual([]);
  });

  it("shows the round's own answer without writing again", async () => {
    const client = db([item(1, TYPO)], {
      produce_name_corrections: [{ ...answer(TYPO, RIGHT), accountability_round_id: ROUND }],
    });
    const sent = await send(client, [vocabulary(1, TYPO)]);
    expect(bubbles(sent).map(title)).toEqual(["แก้ชื่อให้แล้ว"]);
    expect(client.inserts).toEqual([]);
  });

  it("asks when the learned target was not withdrawn in this round", async () => {
    const client = db([item(1, TYPO, { transaction_type: "คืน" })], {
      produce_name_corrections: [answer(TYPO, RIGHT)],
      produce_transactions: [{
        accountability_round_id: ROUND, product_name: "กะหล่ำปลี", unit: "หัว", quantity: 5,
        price_per_unit: 20, transaction_type: "เบิก",
      }],
    });
    const sent = await send(client, [vocabulary(1, TYPO), notWithdrawn(1, TYPO, ["กะหล่ำปลี"])]);
    expect(client.inserts).toEqual([]);
    expect(bubbles(sent).map(title)).toEqual(["ไม่พบชื่อนี้ในใบเบิกรอบนี้"]);
  });

  it("applies a learned name to a return whose target was withdrawn", async () => {
    const client = db([item(1, TYPO, { transaction_type: "คืน" })], {
      produce_name_corrections: [answer(TYPO, RIGHT)],
      produce_transactions: [{
        accountability_round_id: ROUND, product_name: RIGHT, unit: "หัว", quantity: 5,
        price_per_unit: 20, transaction_type: "เบิก",
      }],
    });
    const sent = await send(client, [vocabulary(1, TYPO), notWithdrawn(1, TYPO, [RIGHT])]);
    expect(client.inserts).toHaveLength(1);
    expect(bubbles(sent).map(title)).toEqual(["แก้ชื่อให้แล้ว"]);
  });

  it("stays quiet for a learned keep", async () => {
    const client = db([item(1, TYPO)], { produce_name_corrections: [answer(TYPO, null)] });
    expect(await send(client, [vocabulary(1, TYPO)])).toEqual([]);
    expect(client.inserts).toEqual([]);
  });

  it("asks with the learned name when the learned write fails", async () => {
    const client = db([item(1, TYPO)], { produce_name_corrections: [answer(TYPO, RIGHT)] });
    client.insertError = { code: "XX000", message: "down" };
    const sent = await send(client, [vocabulary(1, TYPO, [])]);
    expect(bubbles(sent).map(buttons)).toEqual([[["primary", RIGHT], ["secondary", "ชื่อนี้ถูกแล้ว"]]]);
  });

  it("sends one text for names with no suggestion", async () => {
    const sent = await send(
      db([item(1, UNKNOWN), item(2, TYPO, { transaction_type: "คืน" })]),
      [vocabulary(1, UNKNOWN, []), notWithdrawn(2, TYPO)],
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toBeUndefined();
    expect(sent[0].text).toContain(`ข้อ 1 ${UNKNOWN} — ไม่มีในพจนานุกรมสินค้า`);
    expect(sent[0].text).toContain(`ข้อ 2 ${TYPO} — ไม่มีในใบเบิกรอบนี้`);
    expect(sent[0].text).toContain("แจ้งผู้ดูแล");
  });

  it("matches repeated item numbers by name", async () => {
    const client = db([item(1, "มะม่วง"), item(1, TYPO, { id: uuid(2), transaction_type: "คืน" })]);
    const sent = await send(client, [vocabulary(1, TYPO)]);
    expect(bubbles(sent)[0].footer.contents[0].action.data).toBe(`pnc1:${uuid(2)}:r:${RIGHT}`);
  });

  it("splits more than twelve names into carousels", async () => {
    const names = Array.from({ length: 13 }, (_, i) => `ชื่อ${i}`);
    const sent = await send(db(names.map((n, i) => item(i + 1, n))), names.map((n, i) => vocabulary(i + 1, n)));
    expect(sent.map((s) => s.message.contents.contents.length)).toEqual([12, 1]);
    expect(new Set(sent.map((s) => s.retryKey)).size).toBe(2);
  });

  it("keeps pushing after a failed push and never throws", async () => {
    const sent = await send(
      db([item(1, TYPO), item(2, UNKNOWN)]),
      [vocabulary(1, TYPO), vocabulary(2, UNKNOWN, [])],
      true,
    );
    expect(sent).toHaveLength(2);
    const broken = { from: () => { throw new Error("db down"); } } as unknown as Db;
    expect(await send(broken, [vocabulary(1, TYPO)])).toEqual([]);
  });

  it("derives stable UUID retry keys from the content", async () => {
    const key = async (name: string) => (await send(db([item(1, name)]), [vocabulary(1, name)]))[0].retryKey!;
    expect(await key(TYPO)).toBe(await key(TYPO));
    expect(await key(TYPO)).not.toBe(await key(UNKNOWN));
    expect(await key(TYPO)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("finalizer with the product name card", () => {
  const GENERATION = "44444444-4444-4444-8444-444444444444";
  const SESSION_KEY = "group:group-1:user:user-1";
  const text = `ดำ-ตลาด เบิก 25/12/2569\n1.${TYPO} 20บาท\n2หัว\nจบรายการเบิก`;

  function snapshot(): PendingSession {
    const now = "2026-12-25T01:00:00.000Z";
    return {
      id: "pending-1", session_key: SESSION_KEY, source_id: "group-1", accumulated_text: text,
      latest_reply_token: null, line_user_id: "user-1", created_at: now, updated_at: now,
      session_generation: GENERATION, close_event_timestamp_ms: 2_000, close_requested_at: now,
      close_line_event_id: "close-1", close_finalize_started_at: null, terminalized: false,
      next_attempt_at: now, close_deadline_at: now, close_session_generation: GENERATION,
      expected_item_count: null, ingest_revision: 2, runtime_environment: "development",
    };
  }

  async function run(options: { feature?: boolean; status?: string; noCards?: boolean; pushFails?: boolean } = {}) {
    if (options.feature === false) delete process.env[PRODUCE_NAME_CARD_ENV];
    else process.env[PRODUCE_NAME_CARD_ENV] = "true";
    const client = db([item(1, TYPO)], {
      pending_session_ingest: [{
        session_key: SESSION_KEY, session_generation: GENERATION, line_event_id: "event-1",
        line_timestamp_ms: 1_000, raw_text: text,
      }],
      raw_messages: [{ id: "raw-1", line_event_id: "close-1" }],
    });
    if (options.status) client.rpcResult = { status: options.status, session_id: SESSION };
    const { sent, push } = recorder(options.pushFails);
    let advised = 0;
    const advisor = async () => { advised += 1; return null; };
    const result = await finalizePendingGeneration(
      client as never, snapshot(), push, advisor, options.noCards ? null : undefined,
    );
    const call = client.rpcCalls.find((c) => c.name === "try_finalize_pending_generation")!;
    const session = { ...(call.args.p_session as Row) };
    const notification = String(session.notification_payload);
    delete session.notification_payload;
    delete session.finalization_started_at;
    delete session.transaction_time;
    const args = { ...call.args, p_session: session };
    return { client, sent, advised, result, notification, args };
  }

  it("leaves the notification, advisor and reads alone with the feature off", async () => {
    const off = await run({ feature: false });
    expect(off.notification).toContain("ตรวจสอบชื่อสินค้า (บันทึกตามที่กรอกแล้ว)");
    expect(off.advised).toBe(1);
    expect(off.sent).toEqual([]);
    expect(off.client.reads).not.toContain("produce_items");
    expect(off.client.reads).not.toContain("produce_name_corrections");
  });

  it("changes only the notification text and sends the card", async () => {
    const off = await run({ feature: false });
    const on = await run();
    expect(on.args).toEqual(off.args);
    expect(on.notification).toContain("\n\n⚠️ มีชื่อสินค้าที่ต้องตรวจ 1 ชื่อ ถ้ามีการ์ดถามชื่อ กดเลือกชื่อที่ถูกได้เลย");
    expect(on.notification).not.toContain("ตรวจสอบชื่อสินค้า (บันทึก");
    expect(on.advised).toBe(0);
    expect(bubbles(on.sent)).toHaveLength(1);
    expect(on.sent[0].to).toBe("group-1");
  });

  it("returns the same result when the push fails", async () => {
    expect((await run({ pushFails: true })).result).toEqual((await run()).result);
  });

  it("keeps today's text when cards are skipped for time", async () => {
    const skipped = await run({ noCards: true });
    expect(skipped.notification).toBe((await run({ feature: false })).notification);
    expect(skipped.sent).toEqual([]);
  });

  it.each(["duplicate", "failed_closed"])("sends no card for a %s document", async (status) => {
    const outcome = await run({ status });
    expect(bubbles(outcome.sent)).toEqual([]);
    expect(outcome.client.reads).not.toContain("produce_items");
  });
});

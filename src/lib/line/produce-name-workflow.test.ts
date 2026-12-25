/**
 * The product-name card end to end with the real parser, gate, sender, button
 * handler and sales calculation: only the database and LINE are stand-ins.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { parseWeighSession } from "@/lib/parsers/weigh-session/parser";
import { validateProduceEntry } from "@/lib/produce/entry-validation";
import { loadRoundMasterRows } from "@/lib/produce/entry-validation-gate";
import { PRODUCE_NAME_CARD_ENV } from "@/lib/produce/name-corrections";
import { calculateSalesReport } from "@/lib/sales/calculate";
import { sendProduceNameCards } from "./produce-name-card-sender";
import { handleProduceNamePostback } from "./produce-name-postback";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

const TYPED = "กะหล่ำปลีมวง";
const RIGHT = "กะหล่ำปลีม่วง";
const DATE = "2026-12-25";
const CHAT = "group-1";
const SENDER = "user-1";

class World {
  tables: Record<string, Row[]> = {
    produce_items: [], produce_sessions: [], raw_messages: [], produce_name_corrections: [],
  };
  private documents = 0;
  private presses = 0;

  /** Same rule as the migration's view: the latest answer, NULL keeps the typed name. */
  view(): Row[] {
    return this.tables.produce_items.map((item) => {
      const latest = this.tables.produce_name_corrections
        .filter((row) => row.produce_item_id === item.id)
        .sort((a, b) => Date.parse(b.answered_at) - Date.parse(a.answered_at) || b.id - a.id)[0];
      const session = this.tables.produce_sessions.find((row) => row.id === item.session_id)!;
      return {
        ...item,
        product_name: latest?.canonical_name ?? item.product_name,
        accountability_round_id: session.accountability_round_id,
      };
    });
  }

  from = (table: string) => {
    let rows = table === "produce_transactions" ? this.view() : this.tables[table];
    if (!rows) throw new Error(`unexpected table ${table}`);
    const keep = (filter: (row: Row) => boolean) => { rows = rows.filter(filter); return query; };
    const query: any = {
      select: () => query,
      limit: () => query,
      order: () => query,
      range: () => query,
      is: (column: string, value: unknown) => keep((row) => row[column] === value),
      eq: (column: string, value: unknown) => keep((row) => row[column] === value),
      in: (column: string, values: unknown[]) => keep((row) => values.includes(row[column])),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      insert: async (added: Row[]) => {
        for (const row of added) this.tables[table].push({ id: this.tables[table].length + 1, ...row });
        return { error: null };
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return query;
  };

  /** Validate, save as typed, then send cards: the finalizer's order. */
  async document(round: string, body: string): Promise<any[]> {
    const parsed = parseWeighSession(body, null);
    expect(parsed.parse_errors).toEqual([]);
    const { reconciliation } = validateProduceEntry({
      parsed, roundRows: await loadRoundMasterRows(this as never, round), roundBound: true,
    });
    const n = (this.documents += 1);
    const id = `session-${n}`;
    this.tables.raw_messages.push({ id: `raw-${n}`, source_id: CHAT });
    this.tables.produce_sessions.push({
      id, raw_message_id: `raw-${n}`, line_user_id: SENDER, voided_at: null, accountability_round_id: round,
    });
    parsed.items.forEach((item, index) => this.tables.produce_items.push({
      id: `00000000-0000-4000-8000-${String(n * 100 + index).padStart(12, "0")}`,
      session_id: id, item_number: item.item_number, product_name: item.product_name, unit: item.unit,
      quantity: item.quantity, price_per_unit: item.price_per_unit, transaction_type: item.transaction_type,
    }));
    const sent: any[] = [];
    await sendProduceNameCards({
      client: this as never, sessionId: id, accountabilityRoundId: round, chatId: CHAT, businessDate: DATE,
      marketLabel: "ทุ่งลานนา", sellerLabel: "ดำ", issues: reconciliation,
      push: async (_to, _text, _key, options) => { sent.push((options?.message as any)?.contents); },
    });
    return sent.flatMap((carousel) => carousel.contents);
  }

  async press(bubble: any, label: string): Promise<string> {
    const button = bubble.footer.contents.find((entry: any) => entry.action.label === label);
    expect(button).toBeDefined();
    const n = (this.presses += 1);
    const reply = await handleProduceNamePostback(this as never, {
      data: button.action.data, sourceId: CHAT, lineUserId: SENDER, eventId: `press-${n}`,
      timestampMs: Date.now() + n * 1000,
    });
    return (reply as any)[0].text;
  }

  /** What the sales report says per product of one round. */
  sales(round: string): Row {
    const report = calculateSalesReport({
      businessDate: DATE,
      rows: this.view().filter((row) => row.accountability_round_id === round).map((row) => ({
        sourceId: CHAT, accountabilityRoundId: round, marketName: "ทุ่งลานนา", sessionId: row.session_id,
        sessionKind: "main", productName: row.product_name, unit: row.unit, quantity: row.quantity,
        transactionType: row.transaction_type,
        enteredPriceSatang: row.transaction_type === "เบิก" ? row.price_per_unit * 100 : null,
      })),
      persistedReturnRounds: new Set([round]),
      roundMarketLabels: new Map([[round, "ทุ่งลานนา"]]),
    });
    return Object.fromEntries(report.markets.flatMap((market) => market.rows)
      .map((row) => [row.productName, [row.soldQuantity, row.expectedSalesSatang]]));
  }
}

const withdraw = (name: string) => `ดำ-ทุ่งลานนา เบิก 25/12/2569\n1.${name} 20บาท\n10หัว\nจบรายการเบิก`;
const giveBack = (name: string) => `ดำ-ทุ่งลานนา ชั่งคืน 25/12/2569\n1.${name} 20บาท\n4หัว\nจบรายการชั่งคืน`;
const heading = (bubble: any) => bubble.body.contents[0].text;
const labels = (bubble: any) => bubble.footer.contents.map((entry: any) => entry.action.label);

let previous: string | undefined;
beforeEach(() => { previous = process.env[PRODUCE_NAME_CARD_ENV]; process.env[PRODUCE_NAME_CARD_ENV] = "true"; });
afterEach(() => {
  if (previous === undefined) delete process.env[PRODUCE_NAME_CARD_ENV];
  else process.env[PRODUCE_NAME_CARD_ENV] = previous;
});

test("a pressed name moves the withdrawal and its return together", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  expect(labels(card)).toContain(RIGHT);
  expect(await world.document("r1", giveBack(TYPED))).toEqual([]);
  expect(world.sales("r1")).toEqual({ [TYPED]: [6, 12_000] });

  expect(await world.press(card, RIGHT)).toContain("แก้ 2 รายการ");
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
  expect(world.tables.produce_items.map((row) => row.product_name)).toEqual([TYPED, TYPED]);
});

test("a return sent after the press is matched without asking again", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, RIGHT);
  const [notice] = await world.document("r1", giveBack(TYPED));
  expect(heading(notice)).toBe("แก้ชื่อให้แล้ว");
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
});

test("the next round is corrected by itself, and undoing it makes the bot ask again", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, RIGHT);

  const [notice] = await world.document("r2", withdraw(TYPED));
  expect(heading(notice)).toBe("แก้ชื่อให้แล้ว");
  expect(Object.keys(world.sales("r2"))).toEqual([RIGHT]);

  await world.press(notice, "ใช้ชื่อเดิม");
  expect(Object.keys(world.sales("r2"))).toEqual([TYPED]);
  expect(Object.keys(world.sales("r1"))).toEqual([RIGHT]);

  const [asked] = await world.document("r3", withdraw(TYPED));
  expect(labels(asked)).toContain(RIGHT);
  expect(labels(asked)).toContain("ชื่อนี้ถูกแล้ว");
});

test("a wrong press is fixed on the same card and the right name is learned", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  const wrong = labels(card).find((label: string) => label !== RIGHT && label !== "ชื่อนี้ถูกแล้ว");
  expect(wrong).toBeDefined();
  await world.press(card, wrong);
  await world.press(card, RIGHT);
  expect(Object.keys(world.sales("r1"))).toEqual([RIGHT]);
  await world.document("r2", withdraw(TYPED));
  expect(Object.keys(world.sales("r2"))).toEqual([RIGHT]);
});

test("a misspelt return of a correctly withdrawn product finds its withdrawal", async () => {
  const world = new World();
  expect(await world.document("r1", withdraw(RIGHT))).toEqual([]);
  const [card] = await world.document("r1", giveBack(TYPED));
  expect(heading(card)).toBe("ไม่พบชื่อนี้ในใบเบิกรอบนี้");
  expect(world.sales("r1")[RIGHT]).not.toEqual([6, 12_000]);
  await world.press(card, RIGHT);
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
});

test("keeping the typed name stops the question", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, "ชื่อนี้ถูกแล้ว");
  expect(await world.document("r2", withdraw(TYPED))).toEqual([]);
  expect(Object.keys(world.sales("r2"))).toEqual([TYPED]);
});

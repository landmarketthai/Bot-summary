/**
 * The product-name card end to end with the real parser, gate, sender, button
 * handler and sales calculation: only the database and LINE are stand-ins.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { parseWeighSession } from "@/lib/parsers/weigh-session/parser";
import { validateProduceEntry } from "@/lib/produce/entry-validation";
import { loadRoundMasterRows } from "@/lib/produce/entry-validation-gate";
import { buildReplacementSeedText, findReplacementCandidate } from "@/lib/produce/replacement-draft";
import { loadRoundAnswers, PRODUCE_NAME_CARD_ENV } from "@/lib/produce/name-corrections";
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

  /**
   * Same rule as the migration's view: a person's answer first, then the latest; NULL keeps the typed
   * name; one more step when the chosen name was itself corrected in the round.
   */
  view(): Row[] {
    return this.tables.produce_items.map((item) => {
      const session = this.tables.produce_sessions.find((row) => row.id === item.session_id)!;
      const ofRound = (row: Row, name: string) => row.accountability_round_id != null
        && row.accountability_round_id === session.accountability_round_id && row.typed_name === name;
      const winner = (matches: (row: Row) => boolean) => this.tables.produce_name_corrections.filter(matches)
        .sort((a, b) => Number(b.decided_by === "person") - Number(a.decided_by === "person")
          || Date.parse(b.answered_at) - Date.parse(a.answered_at) || b.id - a.id)[0]?.canonical_name;
      const chosen = winner((row) => row.produce_item_id === item.id || ofRound(row, item.product_name));
      const followed = chosen ? winner((row) => ofRound(row, chosen)) : null;
      return {
        ...item,
        product_name: followed ?? chosen ?? item.product_name,
        accountability_round_id: session.accountability_round_id,
        voided_at: session.voided_at,
        transaction_date: DATE, staff_name: "ดำ", market_name: "ทุ่งลานนา",
        base_transaction_type: item.transaction_type,
      };
    });
  }

  /** What produce_transactions returns: voided documents are gone. */
  live(): Row[] {
    return this.view().filter((row) => !row.voided_at);
  }

  from = (table: string) => {
    let rows = table === "produce_transactions" ? this.live()
      : table === "produce_transactions_all" ? this.view() : this.tables[table];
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
  async document(round: string, body: string, { cards = true } = {}): Promise<any[]> {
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
      basis_quantity: item.basis_quantity, basis_unit: item.basis_unit, basis_price: item.basis_price,
    }));
    const sent: any[] = [];
    if (!cards) return sent;
    await sendProduceNameCards({
      client: this as never, sessionId: id, accountabilityRoundId: round, chatId: CHAT, businessDate: DATE,
      marketLabel: "ทุ่งลานนา", sellerLabel: "ดำ", issues: reconciliation,
      push: async (_to, _text, _key, options) => { sent.push((options?.message as any)?.contents); },
    });
    return sent.flatMap((carousel) => carousel?.contents ?? []); // a text notice has no card
  }

  async press(bubble: any, label: string): Promise<string> {
    return (await this.pressAll(bubble, label))[0]!;
  }

  async pressAll(bubble: any, label: string): Promise<string[]> {
    const button = bubble.footer.contents.find((entry: any) => entry.action.label === label);
    expect(button).toBeDefined();
    const n = (this.presses += 1);
    // Real time, one step apart: a press must not look newer than what follows it.
    await Bun.sleep(2);
    const reply = await handleProduceNamePostback(this as never, {
      data: button.action.data, sourceId: CHAT, lineUserId: SENDER, eventId: `press-${n}`,
      timestampMs: Date.now(),
    });
    await Bun.sleep(2);
    return (reply as any).map((message: any) => message.text);
  }

  /** What the sales report says per product of one round. */
  sales(round: string): Row {
    const report = calculateSalesReport({
      businessDate: DATE,
      rows: this.live().filter((row) => row.accountability_round_id === round).map((row) => ({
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
const twoUnits = `ดำ-ทุ่งลานนา เบิก 25/12/2569\n1.${TYPED} 20บาท\n10หัว\n2.${TYPED} 30บาท\n5โล\nจบรายการเบิก`;
const inKilos = `ดำ-ทุ่งลานนา เบิก 25/12/2569\n1.${TYPED} 30บาท\n5โล\nจบรายการเบิก`;
const damaged = `ดำ-ทุ่งลานนา คืนเสีย 25/12/2569\n1.${TYPED} 20บาท\n2หัว\nจบรายการคืนเสีย`;
const wrongChoice = (bubble: any): string =>
  labels(bubble).find((label: string) => label !== RIGHT && label !== "ชื่อนี้ถูกแล้ว");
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

  expect(await world.press(card, RIGHT)).toContain("ใช้กับทุกรายการที่พิมพ์ชื่อนี้ในรอบเดียวกัน");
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

test("every later return of the round is matched, not only the first", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, RIGHT);
  await world.document("r1", giveBack(TYPED));
  await world.document("r1", damaged);
  expect(world.sales("r1")).toEqual({ [RIGHT]: [4, 8_000] });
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
  const wrong = wrongChoice(card);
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

test("a return saved without the card sender still matches", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, RIGHT);
  await world.document("r1", giveBack(TYPED), { cards: false });
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
});

test("undo in one market's round neither breaks nor changes another round", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, RIGHT);
  const [notice] = await world.document("r2", withdraw(TYPED));
  await world.press(notice, "ใช้ชื่อเดิม");

  const [again] = await world.document("r1", giveBack(TYPED));
  expect(heading(again)).toBe("แก้ชื่อให้แล้ว");
  expect(await world.document("r2", giveBack(TYPED))).toEqual([]);
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
  expect(world.sales("r2")).toEqual({ [TYPED]: [6, 12_000] });
});

test("a wrong answer on a document that is then voided is not learned", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, wrongChoice(card));
  world.tables.produce_sessions[0].voided_at = `${DATE}T05:00:00Z`;
  const [asked] = await world.document("r2", withdraw(TYPED));
  expect(heading(asked)).not.toBe("แก้ชื่อให้แล้ว");
  expect(Object.keys(world.sales("r2"))).toEqual([TYPED]);
});

test("a learned row never overrides a person's answer", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, "ชื่อนี้ถูกแล้ว");
  world.tables.produce_name_corrections.push({
    id: 99, produce_item_id: world.tables.produce_items[0].id, accountability_round_id: "r1", typed_name: TYPED,
    unit: "หัว", canonical_name: RIGHT, decided_by: "learned", answered_at: "2027-01-01T00:00:00Z",
  });
  expect(Object.keys(world.sales("r1"))).toEqual([TYPED]);
});

test("a name in two units with only one learned asks", async () => {
  const world = new World();
  const [card] = await world.document("r0", withdraw(TYPED));
  await world.press(card, RIGHT);
  const [asked] = await world.document("r1", twoUnits);
  expect(labels(asked)).toContain("ชื่อนี้ถูกแล้ว");
  expect(Object.keys(world.sales("r1"))).toEqual([TYPED]);
});

test("a learned name does not reach an unanswered line in another unit of the round", async () => {
  const world = new World();
  const [card] = await world.document("r0", withdraw(TYPED));
  await world.press(card, RIGHT);
  await world.document("r1", inKilos);
  const [asked] = await world.document("r1", withdraw(TYPED));
  expect(labels(asked)).toContain("ชื่อนี้ถูกแล้ว");
  expect(Object.keys(world.sales("r1"))).toEqual([TYPED]);
});

test("a return matched to another misspelling follows when that one is corrected, and back", async () => {
  const world = new World();
  const other = "กะหล่ำปลมวง";
  const [withdrawalCard] = await world.document("r1", withdraw(TYPED));
  const [returnCard] = await world.document("r1", giveBack(other));
  await world.press(returnCard, TYPED);
  expect(world.sales("r1")).toEqual({ [TYPED]: [6, 12_000] });

  await world.press(withdrawalCard, RIGHT);
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
  const answers = await loadRoundAnswers(world as never, "r1", [other]);
  expect(answers.get(other)).toEqual({ kind: "rename", canonicalName: RIGHT });

  await world.press(withdrawalCard, "ชื่อนี้ถูกแล้ว");
  expect(world.sales("r1")).toEqual({ [TYPED]: [6, 12_000] });
});

test("a return card still works after the withdrawal card was answered first", async () => {
  const world = new World();
  const other = "กะหล่ำปลมวง";
  const [withdrawalCard] = await world.document("r1", withdraw(TYPED));
  const [returnCard] = await world.document("r1", giveBack(other));
  await world.press(withdrawalCard, RIGHT);
  expect(await world.press(returnCard, TYPED)).toContain(RIGHT);
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });

  await world.press(withdrawalCard, "ชื่อนี้ถูกแล้ว");
  expect(world.sales("r1")).toEqual({ [TYPED]: [6, 12_000] });
});

test("a mistaken keep on the return card can be taken back after both were answered", async () => {
  const world = new World();
  const other = "กะหล่ำปลมวง";
  const [withdrawalCard] = await world.document("r1", withdraw(TYPED));
  const [returnCard] = await world.document("r1", giveBack(other));
  await world.press(returnCard, TYPED);
  await world.press(withdrawalCard, RIGHT);
  await world.press(returnCard, "ชื่อนี้ถูกแล้ว");
  await world.press(returnCard, TYPED);
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
});

// These dictionary names are matched under another reviewed spelling.
test.each([["อินทผลัม", "อินทผลัมน", "อิทผลัม"], ["หมอน", "หมอนน", "หมน"]])(
  "%s: the return matches without a second question, whichever card is answered first",
  async (right, typed, other) => {
    const world = new World();
    const [withdrawalCard] = await world.document("r1", withdraw(typed));
    await world.press(withdrawalCard, right);
    const [notice] = await world.document("r1", giveBack(typed));
    expect(heading(notice)).toBe("แก้ชื่อให้แล้ว");
    expect(Object.values(world.sales("r1"))).toEqual([[6, 12_000]]);

    const [secondCard] = await world.document("r2", withdraw(other));
    const [returnCard] = await world.document("r2", giveBack(typed));
    await world.press(secondCard, right);
    expect(await world.press(returnCard, other)).toContain(right);
    expect(Object.values(world.sales("r2"))).toEqual([[6, 12_000]]);
  },
);

test("a press that would swap two names in the round is refused", async () => {
  const world = new World();
  const other = "กะหล่ำปลมวง";
  await world.document("r1", withdraw(TYPED));
  const [returnCard] = await world.document("r1", giveBack(other));
  world.tables.produce_name_corrections.push({
    id: 99, produce_item_id: world.tables.produce_items[0].id, accountability_round_id: "r1", typed_name: TYPED,
    unit: "หัว", canonical_name: other, decided_by: "person", answered_at: `${DATE}T01:00:00Z`,
  });
  expect(await world.press(returnCard, TYPED)).toBe("ปุ่มนี้ใช้ไม่ได้แล้ว");
  expect(world.tables.produce_name_corrections).toHaveLength(1);
});

test("voiding the document with the newest answer does not bring back the wrong older one", async () => {
  const world = new World();
  const [first] = await world.document("r1", withdraw(TYPED));
  const [second] = await world.document("r1", withdraw(TYPED));
  const wrong = labels(first).find((label: string) => label !== RIGHT && label !== "ชื่อนี้ถูกแล้ว");
  await world.press(first, wrong);
  await world.press(second, RIGHT);
  world.tables.produce_sessions[1].voided_at = `${DATE}T05:00:00Z`;
  const [asked] = await world.document("r2", withdraw(TYPED));
  expect(heading(asked)).toBe("ชื่อสินค้าไม่ตรงพจนานุกรม");
});

test("the sender picks a person's answer over a newer learned one, as the view does", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, RIGHT);
  world.tables.produce_name_corrections.unshift({
    ...world.tables.produce_name_corrections[0], id: 99, decided_by: "learned", canonical_name: "กะหล่ำปลี",
    answered_at: new Date(Date.now() + 60_000).toISOString(),
  });
  const answers = await loadRoundAnswers(world as never, "r1", [TYPED]);
  expect(answers.get(TYPED)).toEqual({ kind: "rename", canonicalName: RIGHT });
  expect(Object.keys(world.sales("r1"))).toEqual([RIGHT]);
});

test("a wrong press is still fixed on the old card after the document was replaced", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  const wrong = labels(card).find((label: string) => label !== RIGHT && label !== "ชื่อนี้ถูกแล้ว");
  await world.press(card, wrong);
  await world.document("r1", withdraw(TYPED));
  world.tables.produce_sessions[0].voided_at = `${DATE}T05:00:00Z`;
  await world.press(card, RIGHT);
  await world.document("r1", giveBack(TYPED));
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
});

test("a replaced document stores the typed name and keeps its correction", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  await world.press(card, RIGHT);

  const found = await findReplacementCandidate(world as never, {
    type: "เบิก", staff: "ดำ", market: "ทุ่งลานนา", date: DATE,
  });
  if (found.kind !== "found") throw new Error(found.kind);
  const seed = buildReplacementSeedText(found.items);
  await world.document("r1", `ดำ-ทุ่งลานนา เบิก 25/12/2569\n${seed}\nจบรายการเบิก`);
  world.tables.produce_sessions[0].voided_at = `${DATE}T05:00:00Z`;
  await world.document("r1", giveBack(TYPED));

  expect(world.tables.produce_items.map((row) => row.product_name)).toEqual([TYPED, TYPED, TYPED]);
  expect(world.sales("r1")).toEqual({ [RIGHT]: [6, 12_000] });
});

const DONE = "✅ ตรวจชื่อครบแล้ว ไม่ต้องกดอะไรเพิ่ม";
const left = (...lines: string[]) =>
  `\n\nเหลืออีก ${lines.length} ชื่อ\n${lines.map((line) => `• ${line}`).join("\n")}\n`
    + "ปัดการ์ดแล้วกดต่อได้เลย ถ้าไม่มีการ์ดของชื่อนี้ ให้แจ้งผู้ดูแล";
const document = (kind: "เบิก" | "ชั่งคืน", ...names: string[]) =>
  `ดำ-ทุ่งลานนา ${kind} 25/12/2569\n${names.map((name, i) => `${i + 1}.${name} 20บาท\n10หัว`).join("\n")}\nจบรายการ${kind}`;

test("two misspelt names: the other is listed, then a fresh summary with both corrected", async () => {
  const world = new World();
  const [first, second] = await world.document("r1", document("เบิก", TYPED, "หมอนน"));

  const partly = await world.pressAll(first, RIGHT);
  expect(partly).toHaveLength(1);
  expect(partly[0]).toEndWith(left("ข้อ 2 หมอนน"));

  const done = await world.pressAll(second, "หมอน");
  expect(done).toHaveLength(2);
  expect(done[0]).toStartWith("บันทึกแล้ว: หมอนน → หมอน");
  expect(done[0]).not.toContain("เหลืออีก");
  expect(done[1]).toStartWith(`${DONE}\n\nดำ`);
  expect(done[1]).not.toContain("บันทึกแล้ว");
  expect(done[1]).toContain(`1. ${RIGHT} 10.00 หัว × 20.00 = 200.00`);
  expect(done[1]).toContain("2. หมอน 10.00 หัว × 20.00 = 200.00");
  expect(done[1]).toContain("รวมเบิก: 400.00 บาท");
  expect(done[1]).not.toContain(TYPED);
  expect(done[1]).not.toContain("หมอนน");
});

test("one name finishes at once, and changing the answer sends the summary again", async () => {
  const world = new World();
  const [card] = await world.document("r1", withdraw(TYPED));
  const done = await world.pressAll(card, RIGHT);
  expect(done[1]).toStartWith(DONE);
  const again = await world.pressAll(card, "ชื่อนี้ถูกแล้ว");
  expect(again[1]).toStartWith(DONE);
  expect(again[1]).toContain(`1. ${TYPED} `);
  expect(again[1]).not.toContain(RIGHT);
});

test("keeping a name settles it", async () => {
  const world = new World();
  const [first, second] = await world.document("r1", document("เบิก", TYPED, "หมอนน"));
  await world.press(first, "ชื่อนี้ถูกแล้ว");
  expect((await world.pressAll(second, "หมอน"))[1]).toStartWith(DONE);
});

test("a name kept in an earlier round has no card and is not listed as remaining", async () => {
  const world = new World();
  const [kept] = await world.document("r0", withdraw(TYPED));
  await world.press(kept, "ชื่อนี้ถูกแล้ว");
  const cards = await world.document("r1", document("เบิก", TYPED, "หมอนน"));
  expect(cards).toHaveLength(1);
  expect((await world.pressAll(cards[0], "หมอน"))[1]).toStartWith(DONE);
});

test("the same misspelling on two lines counts once", async () => {
  const world = new World();
  const cards = await world.document("r1", document("เบิก", "หมอนน", TYPED, TYPED));
  expect(cards).toHaveLength(2);
  expect(await world.press(cards[0], "หมอน")).toEndWith(left(`ข้อ 2 ${TYPED}`));
});

test("a name with no suggestion is reported, not called finished", async () => {
  const world = new World();
  const [card] = await world.document("r1", document("เบิก", TYPED, "ผักสมมติม่วง"));
  const [, second] = await world.pressAll(card, RIGHT);
  expect(second).toStartWith(
    "✅ กดครบแล้ว\n⚠️ ยังมี 1 ชื่อที่ระบบไม่รู้จัก กรุณาแจ้งผู้ดูแล\n• ข้อ 2 ผักสมมติม่วง\n\nดำ",
  );
  expect(second).not.toContain("ไม่ต้องกดอะไรเพิ่ม");
});

test("a return name that was not withdrawn counts as remaining", async () => {
  const world = new World();
  await world.document("r1", document("เบิก", RIGHT, "อินทผลัม"));
  const [first] = await world.document("r1", document("ชั่งคืน", TYPED, "อินทผลัมน"));
  expect(await world.press(first, RIGHT)).toEndWith(left("ข้อ 2 อินทผลัมน"));
});

test("a document without a round", async () => {
  const world = new World();
  const cards = await world.document("r1", document("เบิก", TYPED, "หมอนน"));
  world.tables.produce_sessions[0].accountability_round_id = null;
  expect(await world.press(cards[0], RIGHT)).toEndWith(left("ข้อ 2 หมอนน"));
  const done = await world.pressAll(cards[1], "หมอน");
  expect(done[1]).toStartWith(DONE);
  expect(done[1]).toContain("รวมเบิก: 400.00 บาท");
});

test("a keep on an earlier return does not hide this return's open card", async () => {
  const world = new World();
  await world.document("r1", document("เบิก", RIGHT, "อินทผลัม"));
  const [kept] = await world.document("r1", document("ชั่งคืน", "กะหล่ำปลีมวง"));
  await world.press(kept, "ชื่อนี้ถูกแล้ว");
  const cards = await world.document("r1", document("ชั่งคืน", "กะหล่ำปลีมวง", "อินทผลัมน"));
  expect(cards).toHaveLength(2);
  const replies = await world.pressAll(cards[1], labels(cards[1])[0]);
  expect(replies).toHaveLength(1);
  expect(replies[0]).toEndWith(left("ข้อ 1 กะหล่ำปลีมวง"));
  expect((await world.pressAll(cards[0], RIGHT))[1]).toStartWith(DONE);
});

test("a return name that never had a button stays listed, with the summary", async () => {
  const world = new World();
  await world.document("r1", document("เบิก", RIGHT));
  const cards = await world.document("r1", document("ชั่งคืน", "กะหล่ำปลีมวง", "ผักสมมติม่วง"));
  expect(cards).toHaveLength(1);
  const replies = await world.pressAll(cards[0], RIGHT);
  expect(replies).toHaveLength(2);
  expect(replies[0]).toEndWith(left("ข้อ 2 ผักสมมติม่วง"));
  expect(replies[1]).toStartWith("สรุปใบนี้ตอนนี้\n\nดำ");
  expect(replies[1]).toContain(`1. ${RIGHT} `);
  expect(replies.join()).not.toContain("✅");
});

test("keeping an unmatched return's name on its own card settles it", async () => {
  const world = new World();
  await world.document("r1", document("เบิก", RIGHT));
  const [card] = await world.document("r1", document("ชั่งคืน", "กะหล่ำปลีมวง"));
  expect((await world.pressAll(card, "ชื่อนี้ถูกแล้ว"))[1]).toStartWith(DONE);
});

test("a return card whose suggestion was renamed since is still open", async () => {
  const world = new World();
  const [w] = await world.document("r1", document("เบิก", "กะหล่ำปลีมวง", "อินทผลัม"));
  const cards = await world.document("r1", document("ชั่งคืน", "กะหลำปลมวง", "อินทผลัมน"));
  expect(cards).toHaveLength(2);
  await world.press(w, RIGHT);
  const replies = await world.pressAll(cards[1], labels(cards[1])[0]);
  expect(replies[0]).toEndWith(left("ข้อ 1 กะหลำปลมวง"));
  expect(replies.join()).not.toContain("✅");
  expect((await world.pressAll(cards[0], "กะหล่ำปลีมวง"))[1]).toStartWith(DONE);
});

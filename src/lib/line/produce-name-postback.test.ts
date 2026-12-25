import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PRODUCE_NAME_CARD_ENV } from "@/lib/produce/name-corrections";
import { encodeProduceNamePostback } from "./produce-name-card";
import { handleProduceNamePostback, PRODUCE_NAME_CARD_ADMIN_ENV } from "./produce-name-postback";
import { withNameProgress } from "./produce-name-progress";
import { DATE, ITEM, ProduceNameFakeDb, RIGHT, TYPED } from "./produce-name-test-db";

const INVALID = "ปุ่มนี้ใช้ไม่ได้แล้ว";
const FORBIDDEN = "ตอบได้เฉพาะคนที่ส่งรายการนี้หรือแอดมินเท่านั้น";
const NOT_SAVED = "ยังไม่ได้บันทึก กรุณากดอีกครั้ง";
const ROUND_WIDE = "ใช้กับทุกรายการที่พิมพ์ชื่อนี้ในรอบเดียวกัน";
const ONE_DOCUMENT = "แก้เฉพาะใบนี้";
const CHANGE = "ถ้ากดผิด กดปุ่มอื่นในการ์ดเดิมเพื่อเปลี่ยนได้";

const saved = [PRODUCE_NAME_CARD_ENV, PRODUCE_NAME_CARD_ADMIN_ENV].map(
  (key) => [key, process.env[key]] as const,
);
beforeEach(() => {
  process.env[PRODUCE_NAME_CARD_ENV] = "true";
  process.env[PRODUCE_NAME_CARD_ADMIN_ENV] = " U-other-admin , U-admin ";
});
afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** Round 1: a withdrawal and its return misspelt in two documents. Plus rows that must not move. */
function setup() {
  const db = new ProduceNameFakeDb();
  db.addDocument({ itemId: ITEM.withdrawal });
  db.addDocument({ itemId: ITEM.return, type: "คืน" });
  db.addDocument({ itemId: ITEM.otherRound, roundId: "round-2" });
  db.addDocument({ itemId: ITEM.voided, voided: true });
  return db;
}

const rename = (itemId: string = ITEM.withdrawal, canonicalName: string = RIGHT) =>
  encodeProduceNamePostback({ produceItemId: itemId, canonicalName })!;
const keep = (itemId: string = ITEM.withdrawal) =>
  encodeProduceNamePostback({ produceItemId: itemId, canonicalName: null })!;

type Patch = { sourceId?: string; lineUserId?: string | null; eventId?: string; timestampMs?: number };

async function pressAll(db: ProduceNameFakeDb, data: string, patch: Patch = {}) {
  const messages = await handleProduceNamePostback(db.asClient(), {
    data,
    sourceId: "G-1",
    lineUserId: "U-owner",
    eventId: "event-1",
    timestampMs: Date.parse(`${DATE}T10:00:00Z`),
    ...patch,
  });
  return messages === null ? null : messages.map((m) => (m as unknown as { text: string }).text);
}

async function press(db: ProduceNameFakeDb, data: string, patch: Patch = {}) {
  return (await pressAll(db, data, patch))?.join("\n") ?? null;
}

const ids = (db: ProduceNameFakeDb) => db.recorded.map((row) => row.produce_item_id).sort();

describe("product-name postback", () => {
  test("another feature's data is not ours", async () => {
    const db = setup();
    expect(await press(db, "gpm1:abc")).toBeNull();
    expect(db.reads).toEqual([]);
  });

  test("feature off stays out of the way", async () => {
    process.env[PRODUCE_NAME_CARD_ENV] = "false";
    const db = setup();
    expect(await press(db, rename())).toBeNull();
    expect(await press(db, "pnc1:broken")).toBeNull();
    expect(db.reads).toEqual([]);
    expect(db.recorded).toEqual([]);
  });

  test("malformed data of ours", async () => {
    const db = setup();
    expect(await press(db, "pnc1:broken")).toBe(INVALID);
    expect(db.recorded).toEqual([]);
  });

  test("missing item, and a voided document whose answer covers only itself", async () => {
    const db = setup();
    for (const session of db.tables.produce_sessions) if (session.voided_at) session.accountability_round_id = null;
    expect(await press(db, keep("00000000-0000-4000-8000-000000000099"))).toBe(INVALID);
    expect(await press(db, keep(ITEM.voided))).toBe(INVALID);
    expect(db.recorded).toEqual([]);
  });

  test("another chat, or a document whose chat is unknown", async () => {
    const db = setup();
    expect(await press(db, rename(), { sourceId: "G-2" })).toBe(INVALID);
    db.tables.raw_messages = [];
    expect(await press(db, rename())).toBe(INVALID);
    expect(db.recorded).toEqual([]);
  });

  test("a stranger and a missing user id are refused", async () => {
    const db = setup();
    expect(await press(db, rename(), { lineUserId: "U-stranger" })).toBe(FORBIDDEN);
    expect(await press(db, rename(), { lineUserId: null })).toBe(FORBIDDEN);
    db.tables.produce_sessions[0]!.line_user_id = null;
    expect(await press(db, rename(), { lineUserId: null })).toBe(FORBIDDEN);
    expect(db.recorded).toEqual([]);
  });

  test("a configured admin may answer", async () => {
    const db = setup();
    await press(db, rename(), { lineUserId: "U-admin" });
    expect(db.recorded[0]!.answered_by_line_user_id).toBe("U-admin");
  });

  test("the sender's rename is one row for the whole round", async () => {
    const db = setup();
    expect((await pressAll(db, rename()))![0]).toBe(`บันทึกแล้ว: ${TYPED} → ${RIGHT}\n${ROUND_WIDE}\n${CHANGE}`);
    expect(db.recorded).toEqual([{
      produce_item_id: ITEM.withdrawal,
      accountability_round_id: "round-1",
      typed_name: TYPED,
      unit: "หัว",
      canonical_name: RIGHT,
      decided_by: "person",
      answered_by_line_user_id: "U-owner",
      source_id: "G-1",
      line_event_id: "event-1",
      answered_at: `${DATE}T10:00:00.000Z`,
    }]);
  });

  test("an approved typed name covers only the pressed document", async () => {
    const db = new ProduceNameFakeDb();
    db.addDocument({ itemId: ITEM.withdrawal, name: "กะหล่ำปลี" });
    db.addDocument({ itemId: ITEM.return, name: "กะหล่ำปลี", type: "คืน" });
    expect(await press(db, rename(ITEM.return))).toContain(ONE_DOCUMENT);
    await press(db, keep(ITEM.return), { eventId: "event-2" });
    expect(ids(db)).toEqual([ITEM.return, ITEM.return]);
    expect(db.recorded.map((row) => row.accountability_round_id)).toEqual([null, null]);
  });

  test("keep covers the same round as a rename, also after a rename", async () => {
    const db = setup();
    await press(db, rename());
    expect((await pressAll(db, keep(), { eventId: "event-2" }))![0]).toBe(`บันทึกแล้ว: ใช้ชื่อ ${TYPED}`);
    expect(db.recorded.slice(1).map((row) => [row.accountability_round_id, row.canonical_name]))
      .toEqual([["round-1", null]]);
  });

  test("a withdrawn name outside the dictionary is a valid target", async () => {
    const db = setup();
    db.addDocument({ itemId: "00000000-0000-4000-8000-000000000005", name: "ผักสมมติม่วง" });
    expect(await press(db, rename(ITEM.return, "ผักสมมติม่วง"))).toContain(ROUND_WIDE);
  });

  test("a document without a round takes its own withdrawals as targets", async () => {
    const db = new ProduceNameFakeDb();
    const shared = { roundId: null, sessionId: "solo" };
    db.addDocument({ ...shared, itemId: ITEM.withdrawal, name: "ผักสมมติม่วง" });
    db.addDocument({ ...shared, itemId: ITEM.return, type: "คืน" });
    expect(await press(db, rename(ITEM.return, "ผักสมมติม่วง"))).toContain(ONE_DOCUMENT);
  });

  test("a target neither in the dictionary nor withdrawn this round", async () => {
    const db = setup();
    db.addDocument({ itemId: "00000000-0000-4000-8000-000000000005", name: "ผักรอบอื่น", roundId: "round-2" });
    db.addDocument({ itemId: "00000000-0000-4000-8000-000000000006", name: "ผักคืนอย่างเดียว", type: "คืน" });
    for (const name of ["ผักไม่มีจริง", "ผักรอบอื่น", "ผักคืนอย่างเดียว"]) {
      expect(await press(db, rename(ITEM.withdrawal, name))).toBe(INVALID);
    }
    expect(db.recorded).toEqual([]);
  });

  test("a redelivery gets the same reply and records once", async () => {
    const db = setup();
    const first = await press(db, rename());
    expect(await press(db, rename())).toBe(first!);
    expect(db.recorded).toHaveLength(1);
  });

  test.each(["produce_items", "produce_sessions", "raw_messages", "produce_transactions"])(
    "a %s read error never claims success",
    async (table) => {
      const db = setup();
      db.selectErrors[table] = { message: "boom" };
      expect(await press(db, rename(ITEM.withdrawal, "ผักไม่มีจริง"))).toBe(NOT_SAVED);
      expect(db.recorded).toEqual([]);
    },
  );

  test("an insert error never claims success", async () => {
    const db = setup();
    db.insertError = { code: "XX000", message: "boom" };
    expect(await press(db, rename())).toBe(NOT_SAVED);
  });

  test("long names are clipped in the reply", async () => {
    const long = "ก".repeat(150);
    const db = new ProduceNameFakeDb();
    db.addDocument({ itemId: ITEM.withdrawal, name: long });
    expect((await pressAll(db, keep()))![0]).toBe(`บันทึกแล้ว: ใช้ชื่อ ${"ก".repeat(59)}…`);
  });
});

describe("what is left after a press", () => {
  const DONE = "✅ ตรวจชื่อครบแล้ว ไม่ต้องกดอะไรเพิ่ม";
  const KEPT = `บันทึกแล้ว: ใช้ชื่อ ${TYPED}`;
  const row = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;

  /** One document: the pressed misspelling on line 1, then these rows. */
  function oneDocument(...rows: Array<Partial<Parameters<ProduceNameFakeDb["addDocument"]>[0]>>) {
    const db = new ProduceNameFakeDb();
    db.addDocument({ itemId: ITEM.withdrawal, sessionId: "doc" });
    rows.forEach((options, index) => db.addDocument({ sessionId: "doc", itemId: row(index), ...options }));
    return db;
  }

  test.each(["produce_transactions", "produce_transactions_all"])(
    "a %s read failure after recording leaves today's reply, and the answer is stored",
    async (table) => {
      const db = oneDocument();
      db.selectErrors[table] = { message: "boom" };
      expect(await pressAll(db, keep())).toEqual([KEPT]);
      expect(db.recorded).toHaveLength(1);
    },
  );

  test("a read that never answers still leaves the confirmation", async () => {
    const db = oneDocument();
    const from = db.from.bind(db);
    db.from = ((table: string) => {
      const query = from(table);
      if (table === "produce_transactions_all") query.then = () => new Promise(() => {}) as never;
      return query;
    }) as typeof db.from;
    expect(await withNameProgress(db.asClient(), "doc", "round-1", KEPT, 20)).toEqual([{ type: "text", text: KEPT }]);
  });

  test("a voided document gets today's reply only", async () => {
    const db = setup();
    expect(await pressAll(db, keep(ITEM.voided))).toEqual([KEPT]);
    expect(db.recorded).toHaveLength(1);
  });

  test("a summary too long for one LINE message is left out", async () => {
    const db = oneDocument(...Array.from({ length: 90 }, () => ({ name: "กะหล่ำปลี" })));
    expect((await pressAll(db, keep()))![1]!.startsWith(`${DONE}\n\n`)).toBe(true);
    for (let n = 90; n < 160; n += 1) db.addDocument({ sessionId: "doc", itemId: `extra-${n}`, name: "กะหล่ำปลี" });
    expect(await pressAll(db, keep(), { eventId: "event-2" })).toEqual([KEPT, DONE]);
  });

  test.each([{ quantity: null }, { price: null }])("an unknown value leaves the summary out: %j", async (missing) => {
    const db = oneDocument({ name: "กะหล่ำปลี", ...missing });
    expect(await pressAll(db, keep())).toEqual([KEPT, DONE]);
  });

  test("a long list of unknown names is cut at ten", async () => {
    const db = oneDocument(...Array.from({ length: 12 }, (_, index) => ({ name: `ผักสมมติ${"ก".repeat(index + 4)}` })));
    const second = (await pressAll(db, keep()))![1]!;
    expect(second).toContain("⚠️ ยังมี 12 ชื่อที่ระบบไม่รู้จัก กรุณาแจ้งผู้ดูแล");
    expect(second.split("\n\n")[0]!.split("\n").filter((line) => line.startsWith("• "))).toHaveLength(10);
    expect(second).toContain("…และอีก 2 ชื่อ");
  });
});

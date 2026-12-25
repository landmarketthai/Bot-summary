import { describe, expect, test } from "bun:test";
import { measureFlexBubbleUtf8Bytes } from "./guided-menu/messages";
import type { LineFlexBubble } from "./guided-menu/ux-types";
import {
  buildProduceNameCards,
  encodeProduceNamePostback,
  isProduceNamePostback,
  parseProduceNamePostback,
} from "./produce-name-card";
import type { NameQuestion } from "@/lib/produce/name-corrections";

/* eslint-disable @typescript-eslint/no-explicit-any */

const ID = "0b9d7c1e-5a42-4f0e-9c7a-1f2e3d4c5b6a";

function question(patch: Partial<NameQuestion> = {}, productName = "กะหล่ำม่วง"): NameQuestion {
  return {
    item: { id: ID, itemNumber: 3, productName, unit: "หัว" },
    kind: "unknown_product_vocabulary",
    choices: ["กะหล่ำปลีม่วง", "กะหล่ำปลี"],
    ...patch,
  };
}

const build = (ask: NameQuestion[]): any[] =>
  buildProduceNameCards({ ask, businessDate: "2026-12-25", marketLabel: "ทุ่งลานนา", sellerLabel: "ดำ" });

const distinct = (n: number, patch: Partial<NameQuestion> = {}) =>
  Array.from({ length: n }, (_, i) => question(patch, `ชื่อ${i}`));

describe("produce name postback data", () => {
  test("round trips keep and rename", () => {
    for (const canonicalName of [null, "กะหล่ำปลีม่วง", "a:b"]) {
      const input = { produceItemId: ID, canonicalName };
      const data = encodeProduceNamePostback(input)!;
      expect(data).toBe(`pnc1:${ID}:${canonicalName === null ? "k:" : `r:${canonicalName}`}`);
      expect(parseProduceNamePostback(data)).toEqual(input);
    }
  });

  test.each([
    "",
    "pnc1:",
    `rsa1:${ID}:k:`,
    "pnc1:not-a-uuid:k:",
    `pnc1:${ID}:x:`,
    `pnc1:${ID}:k`,
    `pnc1:${ID}:k:name`,
    `pnc1:${ID}:r:`,
    `pnc1:${ID}:r:   `,
    `pnc1:${ID}:r:${"ก".repeat(300)}`,
  ])("rejects %p", (data) => {
    expect(parseProduceNamePostback(data)).toBeNull();
  });

  test("refuses to encode past 300 characters", () => {
    const room = 300 - `pnc1:${ID}:r:`.length;
    expect(encodeProduceNamePostback({ produceItemId: ID, canonicalName: "ก".repeat(room) })).toHaveLength(300);
    expect(encodeProduceNamePostback({ produceItemId: ID, canonicalName: "ก".repeat(room + 1) })).toBeNull();
  });

  test("prefix check", () => {
    expect(isProduceNamePostback("pnc1:junk")).toBe(true);
    expect(isProduceNamePostback("rsa1:junk")).toBe(false);
  });
});

describe("produce name cards", () => {
  test("one bubble carries the name, round and buttons", () => {
    const [message] = build([question()]);
    expect(message.type).toBe("flex");
    const [bubble] = message.contents.contents;
    expect(bubble.body.contents.map((c: any) => c.text)).toEqual([
      "ชื่อสินค้าไม่ตรงพจนานุกรม",
      "ข้อ 3 · กะหล่ำม่วง",
      "ทุ่งลานนา · ดำ",
      "25 ธันวาคม 2569",
    ]);
    expect(bubble.footer.contents.map((b: any) => [b.style, b.action.label, b.action.data])).toEqual([
      ["primary", "กะหล่ำปลีม่วง", `pnc1:${ID}:r:กะหล่ำปลีม่วง`],
      ["primary", "กะหล่ำปลี", `pnc1:${ID}:r:กะหล่ำปลี`],
      ["secondary", "ชื่อนี้ถูกแล้ว", `pnc1:${ID}:k:`],
    ]);
    expect(bubble.footer.contents[0].action.displayText).toBe("กะหล่ำม่วง คือ กะหล่ำปลีม่วง");
    expect(bubble.footer.contents[2].action.displayText).toBe("กะหล่ำม่วง · ชื่อนี้ถูกแล้ว");
  });

  test("heading for a return that was never withdrawn", () => {
    const [message] = build([question({ kind: "product_not_withdrawn" })]);
    expect(message.contents.contents[0].body.contents[0].text).toBe("ไม่พบชื่อนี้ในใบเบิกรอบนี้");
  });

  test("one bubble per name and at most twelve per carousel", () => {
    expect(build([])).toEqual([]);
    expect(build([question(), question()])[0].contents.contents).toHaveLength(1);
    expect(build(distinct(13)).map((m) => m.contents.contents.length)).toEqual([12, 1]);
  });

  test("long names are clipped in labels but not in data, and oversize choices dropped", () => {
    const long = "ก".repeat(100);
    const [message] = build([question({ choices: [long, "ก".repeat(400)] })]);
    const buttons = message.contents.contents[0].footer.contents;
    expect(buttons).toHaveLength(2);
    expect([...buttons[0].action.label]).toHaveLength(40);
    expect(buttons[0].action.data).toBe(`pnc1:${ID}:r:${long}`);
  });

  test("stays within LINE limits for very long text", () => {
    const long = "ชื่อยาวมาก".repeat(500);
    const ask = Array.from({ length: 12 }, (_, i) =>
      question({ choices: ["ก", "ข", "ค"].map((c) => c.repeat(250)) }, `${i}${long}`));
    const messages = buildProduceNameCards({
      ask, businessDate: "2026-12-25", marketLabel: long, sellerLabel: long,
    }) as any[];
    expect(messages.flatMap((m) => m.contents.contents)).toHaveLength(12);
    for (const message of messages) {
      expect([...message.altText].length).toBeLessThanOrEqual(400);
      expect(Buffer.byteLength(JSON.stringify(message.contents), "utf8")).toBeLessThanOrEqual(50 * 1024);
      for (const bubble of message.contents.contents) {
        expect(measureFlexBubbleUtf8Bytes(bubble as LineFlexBubble)).toBeLessThanOrEqual(30 * 1024);
        for (const button of bubble.footer.contents) {
          expect(button.action.data.length).toBeLessThanOrEqual(300);
          expect(button.action.displayText.length).toBeLessThanOrEqual(300);
        }
      }
    }
  });
});

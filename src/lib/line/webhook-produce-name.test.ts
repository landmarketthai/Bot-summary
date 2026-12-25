import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PRODUCE_NAME_CARD_ENV } from "@/lib/produce/name-corrections";
import { WebhookService } from "./webhook-service";
import type { LinePostbackEvent } from "./types";
import type { LineApiMessage } from "./reply";
import { buildInvalidMenuMessage, GuidedMenuUxHandler } from "./guided-menu";
import { GuidedMenuFakeDatabase } from "./guided-menu/test-fake-db";
import { encodeProduceNamePostback } from "./produce-name-card";
import { ITEM, PRODUCE_NAME_TABLES, ProduceNameFakeDb, RIGHT } from "./produce-name-test-db";

const DATA = encodeProduceNamePostback({ produceItemId: ITEM.withdrawal, canonicalName: RIGHT })!;

const original = process.env[PRODUCE_NAME_CARD_ENV];
beforeEach(() => {
  process.env[PRODUCE_NAME_CARD_ENV] = "true";
});
afterEach(() => {
  if (original === undefined) delete process.env[PRODUCE_NAME_CARD_ENV];
  else process.env[PRODUCE_NAME_CARD_ENV] = original;
});

function event(data: string): LinePostbackEvent {
  return {
    type: "postback",
    webhookEventId: "pb-pnc-1",
    deliveryContext: { isRedelivery: false },
    timestamp: Date.parse("2026-12-25T18:00:00+07:00"),
    source: { type: "group", groupId: "G-1", userId: "U-owner" },
    mode: "active",
    replyToken: "reply-pb",
    postback: { data },
  };
}

function setup() {
  const menu = new GuidedMenuFakeDatabase();
  const names = new ProduceNameFakeDb();
  names.addDocument({ itemId: ITEM.withdrawal });
  const base = menu.asClient();
  const client = {
    // raw_messages is written by the webhook, and read back for the document's chat.
    from: (table: string) => {
      if ((PRODUCE_NAME_TABLES as readonly string[]).includes(table)) return names.from(table);
      if (table !== "raw_messages") return base.from(table as never);
      const stored = base.from(table as never);
      return { ...stored, insert: stored.insert.bind(stored), select: () => names.from(table) };
    },
  } as unknown as typeof base;
  const replies: LineApiMessage[][] = [];
  const service = new WebhookService(client, {
    guidedMenuHandler: new GuidedMenuUxHandler(client),
    replyApiMessages: async (_token, messages) => {
      replies.push(messages);
    },
  });
  return { menu, names, service, replies };
}

describe("webhook product-name postback", () => {
  test("replies once and records once", async () => {
    const { service, names, replies, menu } = setup();
    const [result] = await service.processEvents([event(DATA)], "dest");
    expect(result!.status).toBe("saved");
    expect(replies).toHaveLength(1);
    expect(JSON.stringify(replies[0])).toContain("บันทึกแล้ว");
    expect(names.recorded).toHaveLength(1);
    expect(menu.tables.raw_messages).toHaveLength(1);
  });

  test("feature off leaves a pnc1 postback ignored as before", async () => {
    delete process.env[PRODUCE_NAME_CARD_ENV];
    const { service, names, replies, menu } = setup();
    const [result] = await service.processEvents([event(DATA)], "dest");
    expect(result!.status).toBe("saved");
    expect(replies).toHaveLength(0);
    expect(names.reads).toHaveLength(0);
    expect(menu.tables.raw_messages).toHaveLength(1);
  });

  test("a guided-menu postback is unaffected", async () => {
    const { service, names, replies } = setup();
    await service.processEvents([event("gpm1:not-a-real-token")], "dest");
    expect(replies).toEqual([[buildInvalidMenuMessage() as LineApiMessage]]);
    expect(names.reads).toHaveLength(0);
  });
});

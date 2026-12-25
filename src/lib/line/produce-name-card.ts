/**
 * The LINE card asking which product a name meant, and the postback data its
 * buttons carry. Pure: no database, no environment.
 */

import { FLEX_BUTTON_LABEL_MAX } from "@/lib/line/guided-menu/ux-types";
import type { LineApiMessage } from "@/lib/line/reply";
import { formatThaiDate } from "@/lib/date";
import type { NameIssueKind, NameQuestion } from "@/lib/produce/name-corrections";

const PREFIX = "pnc1:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** LINE's limit for postback data. */
const DATA_MAX = 300;
const BUBBLES_PER_CAROUSEL = 12;
const CAROUSEL_MAX_BYTES = 50 * 1024;
/** Keeps altText (400) and displayText (300) within LINE's limits. */
const TEXT_MAX = 100;

const HEADING: Record<NameIssueKind, string> = {
  unknown_product_vocabulary: "ชื่อสินค้าไม่ตรงพจนานุกรม",
  product_not_withdrawn: "ไม่พบชื่อนี้ในใบเบิกรอบนี้",
};
const KEEP_LABEL = "ชื่อนี้ถูกแล้ว";
const UNDO_LABEL = "ใช้ชื่อเดิม";

export interface ProduceNamePostbackData {
  produceItemId: string;
  /** Null means the typed name is right. */
  canonicalName: string | null;
}

export function isProduceNamePostback(data: string): boolean {
  return data.startsWith(PREFIX);
}

/** Null when the name does not fit: a shortened name would be a different product. */
export function encodeProduceNamePostback(input: ProduceNamePostbackData): string | null {
  const answer = input.canonicalName === null ? "k:" : `r:${input.canonicalName}`;
  const data = `${PREFIX}${input.produceItemId}:${answer}`;
  return data.length <= DATA_MAX ? data : null;
}

export function parseProduceNamePostback(data: string): ProduceNamePostbackData | null {
  if (!isProduceNamePostback(data) || data.length > DATA_MAX) return null;
  const [produceItemId, letter, ...rest] = data.slice(PREFIX.length).split(":");
  if (!UUID.test(produceItemId) || rest.length === 0) return null;
  const name = rest.join(":");
  if (letter === "k" && name === "") return { produceItemId, canonicalName: null };
  if (letter === "r" && name.trim()) return { produceItemId, canonicalName: name };
  return null;
}

function clip(text: string, max = TEXT_MAX): string {
  const chars = [...text.trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

function button(style: "primary" | "secondary", label: string, data: string, displayText: string) {
  return {
    type: "button",
    style,
    height: "sm",
    action: { type: "postback", label: clip(label, FLEX_BUTTON_LABEL_MAX), data, displayText },
  };
}

function frame(texts: [string, string, string, string], buttons: ReturnType<typeof button>[]) {
  const [heading, line, place, date] = texts;
  return {
    type: "bubble",
    body: {
      type: "box",
      layout: "vertical",
      contents: [
        { type: "text", text: heading, weight: "bold", wrap: true },
        { type: "text", text: line, size: "lg", wrap: true },
        { type: "text", text: place, size: "sm", wrap: true },
        { type: "text", text: date, size: "sm", wrap: true },
      ],
    },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: buttons },
  };
}

type Renamed = { item: NameQuestion["item"]; canonicalName: string };

/** A learned name already applied; the keep answer undoes it. */
function renamedBubble({ item, canonicalName }: Renamed, place: string, date: string) {
  const typed = clip(item.productName);
  const keep = encodeProduceNamePostback({ produceItemId: item.id, canonicalName: null })!;
  return frame(
    ["แก้ชื่อให้แล้ว", `ข้อ ${item.itemNumber} · ${typed} → ${clip(canonicalName)}`, place, date],
    [button("secondary", UNDO_LABEL, keep, `${typed} · ${UNDO_LABEL}`)],
  );
}

function bubble(question: NameQuestion, place: string, date: string) {
  const { item, kind, choices } = question;
  const typed = clip(item.productName);
  const buttons = choices.flatMap((choice) => {
    const data = encodeProduceNamePostback({ produceItemId: item.id, canonicalName: choice });
    // displayText is shown in the group chat, so everyone sees the answer.
    return data ? [button("primary", choice, data, `${typed} คือ ${clip(choice)}`)] : [];
  });
  const keep = encodeProduceNamePostback({ produceItemId: item.id, canonicalName: null })!;
  return frame(
    [HEADING[kind], `ข้อ ${item.itemNumber} · ${typed}`, place, date],
    [...buttons, button("secondary", KEEP_LABEL, keep, `${typed} · ${KEEP_LABEL}`)],
  );
}

/** One bubble per name, packed into carousels within LINE's count and size limits. */
export function buildProduceNameCards(input: {
  automatic?: readonly Renamed[];
  ask: readonly NameQuestion[];
  businessDate: string;
  marketLabel: string;
  sellerLabel: string;
}): LineApiMessage[] {
  const place = [clip(input.marketLabel) || "ไม่ระบุตลาด", clip(input.sellerLabel)]
    .filter(Boolean)
    .join(" · ");
  const date = formatThaiDate(input.businessDate);
  const names = new Map<string, NameQuestion>();
  for (const question of input.ask) {
    const key = JSON.stringify([question.kind, question.item.productName]);
    if (!names.has(key)) names.set(key, question);
  }

  const bubbles = [
    ...(input.automatic ?? []).map((renamed) => renamedBubble(renamed, place, date)),
    ...[...names.values()].map((question) => bubble(question, place, date)),
  ];
  const carousels: ReturnType<typeof frame>[][] = [];
  for (const next of bubbles) {
    const current = carousels.at(-1);
    if (
      current
      && current.length < BUBBLES_PER_CAROUSEL
      && Buffer.byteLength(JSON.stringify({ type: "carousel", contents: [...current, next] }), "utf8")
        <= CAROUSEL_MAX_BYTES
    ) {
      current.push(next);
    } else {
      carousels.push([next]);
    }
  }

  return carousels.map((contents) => ({
    type: "flex",
    altText: `ตรวจชื่อสินค้า ${contents.length} รายการ — ${date}`,
    contents: { type: "carousel", contents },
  }));
}

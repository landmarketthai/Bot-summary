/**
 * After an answer is stored: say what in the pressed document still needs a
 * name, or that it is finished and how it reads now. Best effort: anything
 * unknown leaves the reply as it was.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { buildWeighSessionSummary, type LineApiMessage } from "@/lib/line/reply";
import { logger } from "@/lib/logger";
import type { WeighSession, WeighSessionItem } from "@/lib/parsers/weigh-session/types";
import { buildWithdrawalMaster, validateProduceEntry } from "@/lib/produce/entry-validation";
import { loadRoundMasterRows } from "@/lib/produce/entry-validation-gate";
import {
  learnedNameKey,
  loadLearnedNames,
  loadRoundAnswers,
  resolveNameIssues,
  type LearnedName,
  type NamedItem,
  type NameQuestion,
} from "@/lib/produce/name-corrections";
import { countCodePoints, LINE_TEXT_MESSAGE_HARD_MAX_CODE_POINTS } from "@/lib/summary/line-chunking";
import { issuesByItem } from "./produce-name-card-sender";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any>;

const MAX_LISTED = 10;
const CHUNK = 100;
/** A stalled read must not cost the sender the confirmation. */
const TIMEOUT_MS = 10_000;

export function clip(value: string): string {
  const chars = [...value.trim()];
  return chars.length > 60 ? `${chars.slice(0, 59).join("")}…` : chars.join("");
}

type ItemRow = Omit<WeighSessionItem, "section" | "pricing_mode"> & { id: string };

const ITEM_COLUMNS = "item_number, product_name, unit, quantity, price_per_unit, basis_quantity, basis_unit, basis_price";

function sessionOf(items: WeighSessionItem[], date: string | null, staffName: string): WeighSession {
  return {
    date, staff_name: staffName, sender_name: null, transaction_time: null, session_title: null,
    session_kind: "main", declared_transaction_type: null, items, parse_errors: [],
  };
}

function weighItem(row: Omit<ItemRow, "id">): WeighSessionItem {
  return { ...row, section: "", pricing_mode: row.basis_quantity == null ? "unit" : "basis" };
}

function listed(questions: readonly NameQuestion[]): string[] {
  const lines = questions.slice(0, MAX_LISTED)
    .map(({ item }) => `• ข้อ ${item.itemNumber} ${clip(item.productName)}`);
  const hidden = questions.length - lines.length;
  return hidden > 0 ? [...lines, `…และอีก ${hidden} ชื่อ`] : lines;
}

/**
 * The document's names still without an answer. `noChoice` never had a button.
 * Read from the round as it is now, so a name in `ask` may have no card.
 */
async function openQuestions(client: AnyClient, sessionId: string, roundId: string | null) {
  const [saved, roundRows] = await Promise.all([
    client.from("produce_items").select(`id, transaction_type, ${ITEM_COLUMNS}`).eq("session_id", sessionId),
    roundId ? loadRoundMasterRows(client, roundId) : Promise.resolve([]),
  ]);
  if (saved.error) throw new Error(`saved item lookup failed: ${saved.error.message}`);
  const rows = (saved.data ?? []) as ItemRow[];
  if (rows.length === 0) throw new Error("saved document has no items");

  const { reconciliation } = validateProduceEntry({
    parsed: sessionOf(rows.map(weighItem), null, ""),
    roundRows,
    roundBound: roundId !== null,
  });
  const byItem = issuesByItem(reconciliation, rows.map((row): NamedItem => ({
    id: row.id, itemNumber: row.item_number, productName: row.product_name, unit: row.unit,
  })));
  const issueItems = [...byItem.keys()];

  const answeredItems = async () => {
    const ids = new Set<string>();
    for (let start = 0; start < issueItems.length; start += CHUNK) {
      const { data, error } = await client
        .from("produce_name_corrections")
        .select("produce_item_id")
        .in("produce_item_id", issueItems.slice(start, start + CHUNK).map((item) => item.id));
      if (error) throw new Error(`document answer lookup failed: ${error.message}`);
      for (const row of (data ?? []) as { produce_item_id: string }[]) ids.add(row.produce_item_id);
    }
    return ids;
  };
  const [ids, roundAnswers] = await Promise.all([
    answeredItems(),
    roundId
      ? loadRoundAnswers(client, roundId, [...new Set(issueItems.map((item) => item.productName))])
      : new Map<string, LearnedName>(),
  ]);
  // Answered on this document's own card. An answer from elsewhere in the round
  // counts only where the sender lets it: a keep does not match a return.
  const answeredHere = new Set(issueItems.filter((item) => ids.has(item.id)).map((item) => item.productName));
  const open = issueItems.filter((item) => !answeredHere.has(item.productName));
  const learned = await loadLearnedNames(client, open
    .filter((item) => !roundAnswers.has(item.productName))
    .map((item) => ({ typedName: item.productName, unit: item.unit })));

  const withdrawn = [...buildWithdrawalMaster(roundRows).unitsByProduct.keys()];
  const resolved = open.map((item) => {
    const key = learnedNameKey(item.productName, item.unit);
    // A learned rename is stored when it is applied; only a learned keep leaves no row.
    const kept = learned.get(key)?.kind === "keep" ? learned.get(key) : undefined;
    const answer = roundAnswers.get(item.productName) ?? kept;
    return resolveNameIssues({
      issues: [{ ...byItem.get(item)!, itemNumber: item.itemNumber }],
      learned: new Map(answer ? [[key, answer]] : []),
      items: [item],
      roundProductNames: withdrawn,
    });
  });

  // One line per name, and a name with a card is not also one without.
  const ask = new Map<string, NameQuestion>();
  const noChoice = new Map<string, NameQuestion>();
  const byNumber = (a: NameQuestion, b: NameQuestion) => a.item.itemNumber - b.item.itemNumber;
  // A return's card stays usable after the name it offers was itself corrected.
  const asked = resolved.flatMap((result) => [
    ...result.ask, ...result.noChoice.filter((question) => question.kind === "product_not_withdrawn"),
  ]);
  for (const question of asked.sort(byNumber)) {
    if (!ask.has(question.item.productName)) ask.set(question.item.productName, question);
  }
  for (const question of resolved.flatMap((result) => result.noChoice).sort(byNumber)) {
    const name = question.item.productName;
    if (!ask.has(name) && !noChoice.has(name)) noChoice.set(name, question);
  }
  return { ask: [...ask.values()], noChoice: [...noChoice.values()] };
}

/** The document as it reads now, or null when any amount in it is unknown. */
async function summaryOf(client: AnyClient, sessionId: string): Promise<string | null> {
  const { data, error } = await client
    .from("produce_transactions_all")
    .select(`transaction_date, staff_name, base_transaction_type, ${ITEM_COLUMNS}`)
    .eq("session_id", sessionId);
  if (error) throw new Error(`document summary lookup failed: ${error.message}`);
  const rows = (data ?? []) as (Omit<ItemRow, "id" | "transaction_type"> & {
    transaction_date: string | null;
    staff_name: string;
    base_transaction_type: WeighSessionItem["transaction_type"];
  })[];
  if (rows.length === 0 || rows.some((row) => row.quantity == null || row.price_per_unit == null)) return null;
  const items = [...rows]
    .sort((a, b) => a.item_number - b.item_number)
    .map((row) => weighItem({ ...row, transaction_type: row.base_transaction_type }));
  // Without the "saved" first line and the blank one after it.
  return buildWeighSessionSummary(sessionOf(items, rows[0]!.transaction_date, rows[0]!.staff_name))
    .split("\n").slice(2).join("\n");
}

async function progress(
  client: AnyClient, sessionId: string, roundId: string | null, reply: string,
): Promise<string[]> {
  const { ask, noChoice } = await openQuestions(client, sessionId, roundId);
  // One oversized message would make LINE reject the confirmation as well.
  const fits = (text: string) => countCodePoints(text) <= LINE_TEXT_MESSAGE_HARD_MAX_CODE_POINTS;
  if (ask.length > 0) {
    const remaining = [
      `${reply}\n`,
      `เหลืออีก ${ask.length} ชื่อ`,
      ...listed(ask),
      "ปัดการ์ดแล้วกดต่อได้เลย ถ้าไม่มีการ์ดของชื่อนี้ ให้แจ้งผู้ดูแล",
    ].join("\n");
    if (ask.some((question) => question.choices.length > 0)) return [remaining];
    // Possibly no button left to press, so this may be the last reply.
    const summary = await summaryOf(client, sessionId);
    const now = `สรุปใบนี้ตอนนี้\n\n${summary}`;
    return summary !== null && fits(now) ? [remaining, now] : [remaining];
  }
  const heading = noChoice.length === 0
    ? "✅ ตรวจชื่อครบแล้ว ไม่ต้องกดอะไรเพิ่ม"
    : [
        "✅ กดครบแล้ว",
        `⚠️ ยังมี ${noChoice.length} ชื่อที่ระบบไม่รู้จัก กรุณาแจ้งผู้ดูแล`,
        ...listed(noChoice),
      ].join("\n");
  const summary = await summaryOf(client, sessionId);
  const full = summary === null ? heading : `${heading}\n\n${summary}`;
  return [reply, fits(full) ? full : heading];
}

export async function withNameProgress(
  client: AnyClient,
  sessionId: string,
  roundId: string | null,
  reply: string,
  timeoutMs = TIMEOUT_MS,
): Promise<LineApiMessage[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let texts = [reply];
  try {
    texts = await Promise.race([
      progress(client, sessionId, roundId, reply),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      }),
    ]);
  } catch (error) {
    logger.warn("product-name progress could not be worked out", {
      produceSessionId: sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    clearTimeout(timer);
  }
  return texts.map((text) => ({ type: "text", text }));
}

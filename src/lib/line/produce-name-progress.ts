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
  resolveNameIssues,
  roundWinners,
  type NamedItem,
  type NameQuestion,
} from "@/lib/produce/name-corrections";
import { countCodePoints, LINE_TEXT_MESSAGE_HARD_MAX_CODE_POINTS } from "@/lib/summary/line-chunking";
import { issuesByItem } from "./produce-name-card-sender";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any>;

const MAX_LISTED = 10;
const CHUNK = 100;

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

/** The document's names still without an answer, split as the cards were. */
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
      ? roundWinners(client, roundId, [...new Set(issueItems.map((item) => item.productName))])
      : new Map<string, unknown>(),
  ]);
  const settled = new Set([
    ...roundAnswers.keys(),
    ...issueItems.filter((item) => ids.has(item.id)).map((item) => item.productName),
  ]);
  const open = issueItems.filter((item) => !settled.has(item.productName));
  // A learned "keep" leaves no row for this document, yet no card asked about it.
  const learned = await loadLearnedNames(
    client, open.map((item) => ({ typedName: item.productName, unit: item.unit })),
  );
  const keeps = new Map([...learned].filter(([, answer]) => answer.kind === "keep"));

  const withdrawn = [...buildWithdrawalMaster(roundRows).unitsByProduct.keys()];
  const resolved = open.map((item) => resolveNameIssues({
    issues: [{ ...byItem.get(item)!, itemNumber: item.itemNumber }],
    learned: keeps.has(learnedNameKey(item.productName, item.unit)) ? keeps : new Map(),
    items: [item],
    roundProductNames: withdrawn,
  }));

  // One line per name, and a name with a card is not also one without.
  const ask = new Map<string, NameQuestion>();
  const noChoice = new Map<string, NameQuestion>();
  const byNumber = (a: NameQuestion, b: NameQuestion) => a.item.itemNumber - b.item.itemNumber;
  for (const question of resolved.flatMap((result) => result.ask).sort(byNumber)) {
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

export async function withNameProgress(
  client: AnyClient,
  sessionId: string,
  roundId: string | null,
  reply: string,
): Promise<LineApiMessage[]> {
  try {
    const { ask, noChoice } = await openQuestions(client, sessionId, roundId);
    if (ask.length > 0) {
      const remaining = [`เหลืออีก ${ask.length} ชื่อ ปัดการ์ดแล้วกดต่อได้เลย`, ...listed(ask)].join("\n");
      return [{ type: "text", text: `${reply}\n\n${remaining}` }];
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
    // One oversized message would make LINE reject the confirmation as well.
    const second = countCodePoints(full) > LINE_TEXT_MESSAGE_HARD_MAX_CODE_POINTS ? heading : full;
    return [{ type: "text", text: reply }, { type: "text", text: second }];
  } catch (error) {
    logger.warn("product-name progress could not be worked out", {
      produceSessionId: sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [{ type: "text", text: reply }];
  }
}

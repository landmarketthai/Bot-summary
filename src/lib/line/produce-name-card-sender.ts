/**
 * After a document is saved: apply the product names people already answered
 * for, and ask in the chat about the rest. Stored names are never changed.
 * Best effort throughout — the document is already saved.
 */

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildProduceNameCards } from "@/lib/line/produce-name-card";
import { pushLineMessage } from "@/lib/line/reply";
import { logger } from "@/lib/logger";
import {
  buildWithdrawalMaster,
  type ProduceValidationReconciliation,
  type RoundMasterRow,
} from "@/lib/produce/entry-validation";
import { loadRoundMasterRows } from "@/lib/produce/entry-validation-gate";
import {
  isProduceNameCardEnabled,
  learnedNameKey,
  loadLearnedNames,
  loadRoundAnswers,
  recordNameCorrections,
  resolveNameIssues,
  type LearnedName,
  type NamedItem,
  type NameQuestion,
} from "@/lib/produce/name-corrections";
import { canonicalProduceIntakeIdentity } from "@/lib/produce/product-vocabulary";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any>;

const PUSH_TIMEOUT_MS = 3_000;
const MAX_TEXT_LINES = 30;

export interface ProduceNameCardInput {
  client: AnyClient;
  sessionId: string;
  accountabilityRoundId: string | null;
  chatId: string;
  businessDate: string;
  marketLabel: string;
  sellerLabel: string;
  issues: readonly ProduceValidationReconciliation[];
  push?: (...args: Parameters<typeof pushLineMessage>) => Promise<unknown>;
}

type NameIssue = Extract<
  ProduceValidationReconciliation,
  { kind: "unknown_product_vocabulary" | "product_not_withdrawn" }
>;

function isNameIssue(issue: ProduceValidationReconciliation): issue is NameIssue {
  return issue.kind === "unknown_product_vocabulary" || issue.kind === "product_not_withdrawn";
}

/** How many different names the saved-document message says need a look. */
export function countNameIssueNames(issues: readonly ProduceValidationReconciliation[]): number {
  return new Set(issues.filter(isNameIssue).map((issue) => issue.productName)).size;
}

function logFailure(message: string, sessionId: string, error: unknown): void {
  logger.warn(message, {
    produceSessionId: sessionId,
    error: error instanceof Error ? error.message : String(error),
  });
}

function retryKey(sessionId: string, content: unknown): string {
  const bytes = createHash("sha256")
    .update(JSON.stringify(["produce-name-card", sessionId, content]))
    .digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x80; // UUID v8 (custom name hash)
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex", 0, 16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * One issue per saved row. An item number can repeat across sections, so the
 * name decides. A return that was never withdrawn outranks the dictionary
 * complaint: a learned name may only be applied if the round holds its target.
 */
export function issuesByItem(
  issues: readonly ProduceValidationReconciliation[],
  items: readonly NamedItem[],
): Map<NamedItem, NameIssue> {
  const byItem = new Map<NamedItem, NameIssue>();
  for (const issue of issues.filter(isNameIssue)) {
    const numbered = items.filter((item) => item.itemNumber === issue.itemNumber);
    const item = numbered.find((row) => row.productName === issue.productName)
      ?? numbered.find((row) => row.productName === canonicalProduceIntakeIdentity(issue.productName, row.unit))
      ?? (numbered.length === 1 ? numbered[0] : undefined);
    if (!item) continue;
    const current = byItem.get(item);
    if (!current) {
      byItem.set(item, issue);
      continue;
    }
    const [missing, other] = issue.kind === "product_not_withdrawn" ? [issue, current] : [current, issue];
    if (missing.kind !== "product_not_withdrawn") continue;
    byItem.set(item, missing.suggestions.length > 0 || other.kind !== "unknown_product_vocabulary"
      ? missing
      : { ...missing, suggestions: other.suggestions.map((suggestion) => suggestion.canonicalName) });
  }
  return byItem;
}

/** One row covers the round; without a round, each row of the document. */
async function recordLearnedName(
  input: ProduceNameCardInput,
  pressed: NamedItem,
  sameName: readonly NamedItem[],
  canonicalName: string,
): Promise<boolean> {
  const answeredAt = new Date().toISOString();
  const roundId = input.accountabilityRoundId;
  try {
    await recordNameCorrections(input.client, (roundId ? [pressed] : sameName).map(({ id, unit }) => ({
      produce_item_id: id,
      accountability_round_id: roundId,
      typed_name: pressed.productName,
      unit,
      canonical_name: canonicalName,
      decided_by: "learned" as const,
      answered_at: answeredAt,
    })));
    return true;
  } catch (error) {
    logFailure("learned produce name could not be applied", input.sessionId, error);
    return false;
  }
}

function noSuggestionText(questions: readonly NameQuestion[]): string {
  const lines = questions.slice(0, MAX_TEXT_LINES).map(({ item, kind }) => {
    const name = [...item.productName].slice(0, 80).join("");
    const reason = kind === "product_not_withdrawn" ? "ไม่มีในใบเบิกรอบนี้" : "ไม่มีในพจนานุกรมสินค้า";
    return `• ข้อ ${item.itemNumber} ${name} — ${reason}`;
  });
  const hidden = questions.length - lines.length;
  return [
    "⚠️ ไม่พบชื่อสินค้าที่ใกล้เคียง (บันทึกตามที่กรอกแล้ว)",
    ...lines,
    ...(hidden > 0 ? [`…และอีก ${hidden} รายการ`] : []),
    "กรุณาแจ้งผู้ดูแล",
  ].join("\n");
}

async function send(input: ProduceNameCardInput): Promise<void> {
  const { client, sessionId, chatId } = input;
  const { data, error } = await client
    .from("produce_items")
    .select("id, item_number, product_name, unit")
    .eq("session_id", sessionId);
  if (error) throw new Error(`saved item lookup failed: ${error.message}`);
  const items: NamedItem[] = ((data ?? []) as {
    id: string; item_number: number; product_name: string; unit: string | null;
  }[]).map((row) => ({
    id: row.id, itemNumber: row.item_number, productName: row.product_name, unit: row.unit,
  }));
  const byItem = issuesByItem(input.issues, items);
  if (byItem.size === 0) return;

  const names = [...new Set([...byItem.keys()].map((item) => item.productName))];
  const roundId = input.accountabilityRoundId;
  // A failed read only costs an automatic answer: ask instead.
  let roundRows: RoundMasterRow[] | null = [];
  if (roundId) {
    try {
      roundRows = await loadRoundMasterRows(client, roundId);
    } catch (error) {
      roundRows = null;
      logFailure("round produce rows could not be read", sessionId, error);
    }
  }
  const withdrawn = [...buildWithdrawalMaster(roundRows ?? []).unitsByProduct.keys()];
  // Every line a learned name would reach: this document's, and the round's
  // lines still shown under the typed name.
  const lines = [
    ...items.map((item) => ({ typedName: item.productName, unit: item.unit })),
    ...(roundRows ?? []).map((row) => ({ typedName: row.product_name, unit: row.unit })),
  ].filter((line) => names.includes(line.typedName));

  let answers = new Map<string, LearnedName>();
  let learned = new Map<string, LearnedName>();
  try {
    if (roundId) answers = await loadRoundAnswers(client, roundId, names);
    if (roundRows) learned = await loadLearnedNames(client, lines.filter((line) => !answers.has(line.typedName)));
  } catch (error) {
    logFailure("produce name answers could not be read", sessionId, error);
  }

  const resolved = [...byItem].map(([item, issue]) => {
    const key = learnedNameKey(item.productName, item.unit);
    const answer = answers.get(item.productName) ?? learned.get(key);
    return resolveNameIssues({
      issues: [{ ...issue, itemNumber: item.itemNumber }],
      learned: new Map(answer ? [[key, answer]] : []),
      items: [item],
      roundProductNames: withdrawn,
    });
  });
  const automatic = resolved.flatMap((result) => result.automatic);
  const ask = resolved.flatMap((result) => result.ask);
  const noChoice = resolved.flatMap((result) => result.noChoice);

  const applied: typeof automatic = [];
  const handled = new Set<string>();
  for (const entry of automatic) {
    const typedName = entry.item.productName;
    if (handled.has(typedName)) continue;
    handled.add(typedName);
    // The view already shows the round's own answer. A learned one is written
    // only if every unit it would reach learned the same name.
    const done = answers.has(typedName) || (
      lines.filter((line) => line.typedName === typedName).every((line) => {
        const other = learned.get(learnedNameKey(line.typedName, line.unit));
        return other?.kind === "rename" && other.canonicalName === entry.canonicalName;
      })
      && await recordLearnedName(
        input, entry.item, items.filter((item) => item.productName === typedName), entry.canonicalName,
      )
    );
    if (done) applied.push(entry);
    else ask.push({ item: entry.item, kind: "unknown_product_vocabulary", choices: [entry.canonicalName] });
  }

  const settled = new Set(applied.map((entry) => entry.item.productName));
  const questions = new Map<string, NameQuestion>();
  for (const question of ask) {
    const name = question.item.productName;
    if (!settled.has(name) && !questions.has(name)) questions.set(name, question);
  }
  const unmatched = new Map<string, NameQuestion>();
  for (const question of noChoice) {
    const name = question.item.productName;
    if (!settled.has(name) && !questions.has(name)) unmatched.set(name, question);
  }

  const messages: { text: string; message?: ReturnType<typeof buildProduceNameCards>[number] }[] =
    buildProduceNameCards({
      automatic: applied,
      ask: [...questions.values()],
      businessDate: input.businessDate,
      marketLabel: input.marketLabel,
      sellerLabel: input.sellerLabel,
    }).map((message) => ({ text: "", message }));
  if (unmatched.size > 0) messages.push({ text: noSuggestionText([...unmatched.values()]) });

  const push = input.push ?? pushLineMessage;
  for (const { text, message } of messages) {
    try {
      await push(chatId, text, retryKey(sessionId, message ?? text), {
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
        message,
      });
    } catch (error) {
      logFailure("produce name card push failed", sessionId, error);
    }
  }
}

/** Never throws. */
export async function sendProduceNameCards(input: ProduceNameCardInput): Promise<void> {
  if (!isProduceNameCardEnabled() || !input.issues.some(isNameIssue)) return;
  try {
    await send(input);
  } catch (error) {
    logFailure("produce name card failed", input.sessionId, error);
  }
}

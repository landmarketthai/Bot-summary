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
import { buildWithdrawalMaster, type ProduceValidationReconciliation } from "@/lib/produce/entry-validation";
import { loadRoundMasterRows } from "@/lib/produce/entry-validation-gate";
import {
  isProduceNameCardEnabled,
  loadLearnedNames,
  loadSameNameItems,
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
function issuesByItem(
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

async function applyLearnedName(
  input: ProduceNameCardInput,
  typedName: string,
  canonicalName: string,
): Promise<boolean> {
  try {
    const rows = await loadSameNameItems(input.client, {
      sessionId: input.sessionId,
      accountabilityRoundId: input.accountabilityRoundId,
      typedName,
    });
    if (rows.length === 0) return false;
    const answeredAt = new Date().toISOString();
    await recordNameCorrections(input.client, rows.map(({ id, unit }) => ({
      produce_item_id: id,
      typed_name: typedName,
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

  // A failed read only costs an automatic answer: ask instead.
  let learned = new Map<string, LearnedName>();
  try {
    learned = await loadLearnedNames(client, [...byItem.keys()].map((item) => (
      { typedName: item.productName, unit: item.unit }
    )));
  } catch (error) {
    logFailure("learned produce names could not be read", sessionId, error);
  }
  let withdrawn: string[] = [];
  if (input.accountabilityRoundId && [...byItem.values()].some((issue) => issue.kind === "product_not_withdrawn")) {
    try {
      const rows = await loadRoundMasterRows(client, input.accountabilityRoundId);
      withdrawn = [...buildWithdrawalMaster(rows).unitsByProduct.keys()];
    } catch (error) {
      logFailure("withdrawn produce names could not be read", sessionId, error);
    }
  }

  const resolved = [...byItem].map(([item, issue]) => resolveNameIssues({
    issues: [{ ...issue, itemNumber: item.itemNumber }],
    learned,
    items: [item],
    roundProductNames: withdrawn,
  }));
  const automatic = resolved.flatMap((result) => result.automatic);
  const ask = resolved.flatMap((result) => result.ask);
  const noChoice = resolved.flatMap((result) => result.noChoice);

  // One write per name: it covers every row of the round under that name.
  const applied: typeof automatic = [];
  const handled = new Set<string>();
  for (const entry of automatic) {
    const typedName = entry.item.productName;
    if (handled.has(typedName)) continue;
    handled.add(typedName);
    const agreed = automatic.every((other) =>
      other.item.productName !== typedName || other.canonicalName === entry.canonicalName);
    if (agreed && await applyLearnedName(input, typedName, entry.canonicalName)) {
      applied.push(entry);
      continue;
    }
    ask.push({ item: entry.item, kind: "unknown_product_vocabulary", choices: [entry.canonicalName] });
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

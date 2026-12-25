/**
 * One press of a product-name card button. Returns the reply, or null when the
 * postback is not ours (another feature's data, or the feature is off).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { LineApiMessage } from "@/lib/line/reply";
import { logger } from "@/lib/logger";
import { buildWithdrawalMaster, canonicalProductIdentity } from "@/lib/produce/entry-validation";
import { loadRoundMasterRows } from "@/lib/produce/entry-validation-gate";
import {
  isProduceNameCardEnabled,
  loadSameNameItems,
  recordNameCorrections,
  roundWinners,
} from "@/lib/produce/name-corrections";
import { isApprovedProductName, resolveApprovedProductName } from "@/lib/produce/product-vocabulary";
import {
  isProduceNamePostback,
  parseProduceNamePostback,
  type ProduceNamePostbackData,
} from "./produce-name-card";
import { clip, withNameProgress } from "./produce-name-progress";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any>;

export const PRODUCE_NAME_CARD_ADMIN_ENV = "PRODUCE_NAME_CARD_ADMIN_LINE_USER_IDS";

export interface ProduceNamePostbackInput {
  data: string;
  sourceId: string;
  lineUserId: string | null;
  eventId: string;
  timestampMs: number;
}

interface SessionRow {
  raw_message_id: string | null;
  line_user_id: string | null;
  voided_at: string | null;
  accountability_round_id: string | null;
}

const text = (value: string): LineApiMessage[] => [{ type: "text", text: value }];
const invalid = () => text("ปุ่มนี้ใช้ไม่ได้แล้ว");

export async function handleProduceNamePostback(
  client: AnyClient,
  input: ProduceNamePostbackInput,
): Promise<LineApiMessage[] | null> {
  if (!isProduceNamePostback(input.data) || !isProduceNameCardEnabled()) return null;
  const parsed = parseProduceNamePostback(input.data);
  if (!parsed) return invalid();

  try {
    return await answer(client, input, parsed);
  } catch (error) {
    logger.error("product-name postback failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return text("ยังไม่ได้บันทึก กรุณากดอีกครั้ง");
  }
}

async function findOne<T>(client: AnyClient, table: string, columns: string, id: string): Promise<T | null> {
  const { data, error } = await client.from(table).select(columns).eq("id", id).maybeSingle();
  if (error) throw new Error(`${table} lookup failed: ${error.message}`);
  return data as T | null;
}

async function answer(
  client: AnyClient,
  input: ProduceNamePostbackInput,
  { produceItemId, canonicalName }: ProduceNamePostbackData,
): Promise<LineApiMessage[]> {
  // The base table: the views already show the corrected name.
  const item = await findOne<{ session_id: string; product_name: string; unit: string | null }>(
    client, "produce_items", "session_id, product_name, unit", produceItemId,
  );
  if (!item) return invalid();
  const session = await findOne<SessionRow>(
    client,
    "produce_sessions",
    "raw_message_id, line_user_id, voided_at, accountability_round_id",
    item.session_id,
  );
  if (!session?.raw_message_id) return invalid();
  const typedName = item.product_name;
  // A real product may rightly appear elsewhere in the round, so an approved
  // typed name is corrected in the pressed document only.
  const roundId = isApprovedProductName(typedName) ? null : session.accountability_round_id;
  // A round answer outlives a replaced document, so its card can still fix it.
  if (session.voided_at && !roundId) return invalid();
  const raw = await findOne<{ source_id: string }>(
    client, "raw_messages", "source_id", session.raw_message_id,
  );
  if (raw?.source_id !== input.sourceId) return invalid();

  const userId = input.lineUserId;
  const admins = (process.env[PRODUCE_NAME_CARD_ADMIN_ENV] ?? "").split(",").map((id) => id.trim());
  if (!userId || (userId !== session.line_user_id && !admins.includes(userId))) {
    return text("ตอบได้เฉพาะคนที่ส่งรายการนี้หรือแอดมินเท่านั้น");
  }

  // The name the reports will show for this answer.
  let shownName = canonicalName;
  if (canonicalName !== null && resolveApprovedProductName(canonicalName)?.canonicalName !== canonicalName) {
    const round = session.accountability_round_id;
    const withdrawn = await withdrawnNames(client, item.session_id, round);
    if (!withdrawn.has(canonicalName)) {
      // The round may have renamed this name since the card was sent, and the
      // view follows it. A rename back to the typed name would only swap the two.
      const renamed = round ? (await roundWinners(client, round, [canonicalName])).get(canonicalName) : undefined;
      if (
        renamed?.kind !== "rename"
        || !withdrawn.has(canonicalProductIdentity(renamed.canonicalName, item.unit))
        || renamed.canonicalName === typedName
      ) {
        return invalid();
      }
      shownName = renamed.canonicalName;
    }
  }

  // A round answer is one row; it also covers documents saved later.
  const covered = roundId
    ? [{ id: produceItemId, unit: item.unit }]
    : await loadSameNameItems(client, { sessionId: item.session_id, typedName });
  // "duplicate" is a redelivery of an answer already stored: same reply.
  await recordNameCorrections(client, covered.map((row) => ({
    produce_item_id: row.id,
    accountability_round_id: roundId,
    typed_name: typedName,
    unit: row.unit,
    canonical_name: canonicalName,
    decided_by: "person" as const,
    answered_by_line_user_id: userId,
    source_id: input.sourceId,
    line_event_id: input.eventId,
    answered_at: new Date(input.timestampMs).toISOString(),
  })));

  const scope = roundId ? "ใช้กับทุกรายการที่พิมพ์ชื่อนี้ในรอบเดียวกัน" : "แก้เฉพาะใบนี้";
  // ponytail: no central price is seeded under the new name. Seeding cannot be
  // undone, and a missing fallback price asks for review while a wrong press
  // would confirm wrong sales.
  const reply = shownName === null
    ? `บันทึกแล้ว: ใช้ชื่อ ${clip(typedName)}`
    : `บันทึกแล้ว: ${clip(typedName)} → ${clip(shownName)}\n${scope}\n`
      + "ถ้ากดผิด กดปุ่มอื่นในการ์ดเดิมเพื่อเปลี่ยนได้";
  if (session.voided_at) return text(reply);
  return withNameProgress(client, item.session_id, session.accountability_round_id, reply);
}

/** A document with no round can only be judged against its own withdrawals. */
async function withdrawnNames(
  client: AnyClient,
  sessionId: string,
  roundId: string | null,
): Promise<ReadonlyMap<string, unknown>> {
  if (roundId) {
    return buildWithdrawalMaster(await loadRoundMasterRows(client, roundId)).unitsByProduct;
  }
  const { data, error } = await client
    .from("produce_transactions")
    .select("product_name, unit, quantity, price_per_unit, transaction_type")
    .eq("session_id", sessionId);
  if (error) throw new Error(`document item lookup failed: ${error.message}`);
  return buildWithdrawalMaster(data ?? []).unitsByProduct;
}

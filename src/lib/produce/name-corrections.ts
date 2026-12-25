/**
 * Answers to the LINE product-name card (produce_name_corrections): writing
 * them, learning from the ones people gave, and deciding what to apply or ask.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeUnitAlias } from "@/lib/parsers/weigh-session/units";
import type { ProduceValidationReconciliation } from "./entry-validation";
import {
  isApprovedProductName,
  resolveApprovedProductName,
  suggestDictionaryProducts,
} from "./product-vocabulary";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any>;

export const PRODUCE_NAME_CARD_ENV = "PRODUCE_NAME_CARD_ENABLED";

export function isProduceNameCardEnabled(): boolean {
  return process.env[PRODUCE_NAME_CARD_ENV] === "true";
}

const TABLE = "produce_name_corrections";
/** Small because Thai names are long once URL-encoded. */
const CHUNK = 100;
const PAGE = 1000;
const MAX_CHOICES = 3;

export interface NameCorrectionRow {
  produce_item_id: string;
  /** The stored produce_items.product_name. */
  typed_name: string;
  unit: string | null;
  /** Null means the typed name is right. */
  canonical_name: string | null;
  decided_by: "person" | "learned";
  answered_by_line_user_id?: string | null;
  source_id?: string | null;
  line_event_id?: string | null;
  answered_at: string;
}

export async function recordNameCorrections(
  client: AnyClient,
  rows: readonly NameCorrectionRow[],
): Promise<"recorded" | "duplicate"> {
  if (rows.length === 0) return "recorded";
  const { error } = await client.from(TABLE).insert([...rows]);
  if (!error) return "recorded";
  if (error.code === "23505") return "duplicate";
  throw new Error(`produce name correction insert failed: ${error.message}`);
}

export type LearnedName = { kind: "rename"; canonicalName: string } | { kind: "keep" };

export function learnedNameKey(typedName: string, unit: string | null): string {
  return JSON.stringify([typedName, normalizeUnitAlias(unit ?? "")]);
}

interface StoredRow {
  id: number;
  produce_item_id: string;
  typed_name: string;
  unit: string | null;
  canonical_name: string | null;
  decided_by: string;
  answered_at: string;
}

function isLater(a: StoredRow, b: StoredRow): boolean {
  return (Date.parse(a.answered_at) - Date.parse(b.answered_at) || a.id - b.id) > 0;
}

/** What people's latest answers agree on. Any disagreement teaches nothing. */
export async function loadLearnedNames(
  client: AnyClient,
  names: readonly { typedName: string; unit: string | null }[],
): Promise<Map<string, LearnedName>> {
  const wanted = new Set(names.map((name) => learnedNameKey(name.typedName, name.unit)));
  const typed = [...new Set(names.map((name) => name.typedName))];
  const latestByItem = new Map<string, StoredRow>();

  for (let start = 0; start < typed.length; start += CHUNK) {
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await client
        .from(TABLE)
        .select("id, produce_item_id, typed_name, unit, canonical_name, decided_by, answered_at")
        .in("typed_name", typed.slice(start, start + CHUNK))
        .order("id", { ascending: true })
        .range(offset, offset + PAGE - 1);
      if (error) {
        // The app may be deployed before the migration is applied.
        if (error.code === "42P01" || error.code === "PGRST205") return new Map();
        throw new Error(`produce name correction lookup failed: ${error.message}`);
      }
      const page = (data ?? []) as StoredRow[];
      for (const row of page) {
        const current = latestByItem.get(row.produce_item_id);
        if (!current || isLater(row, current)) latestByItem.set(row.produce_item_id, row);
      }
      if (page.length < PAGE) break;
    }
  }

  // key -> the agreed canonical name (null = keep), or undefined once disputed.
  const agreed = new Map<string, { typedName: string; canonicalName: string | null } | undefined>();
  for (const row of latestByItem.values()) {
    if (row.decided_by !== "person") continue;
    const key = learnedNameKey(row.typed_name, row.unit);
    if (!wanted.has(key)) continue;
    if (!agreed.has(key)) {
      agreed.set(key, { typedName: row.typed_name, canonicalName: row.canonical_name });
    } else if (agreed.get(key)?.canonicalName !== row.canonical_name) {
      agreed.set(key, undefined);
    }
  }

  const learned = new Map<string, LearnedName>();
  for (const [key, answer] of agreed) {
    if (!answer) continue;
    const { typedName, canonicalName } = answer;
    if (canonicalName === null) {
      learned.set(key, { kind: "keep" });
    } else if (
      !isApprovedProductName(typedName)
      && resolveApprovedProductName(canonicalName)?.canonicalName === canonicalName
    ) {
      learned.set(key, { kind: "rename", canonicalName });
    }
  }
  return learned;
}

/** A saved produce_items row. */
export interface NamedItem {
  id: string;
  itemNumber: number;
  productName: string;
  unit: string | null;
}

export type NameIssueKind = "unknown_product_vocabulary" | "product_not_withdrawn";

export interface NameQuestion {
  item: NamedItem;
  kind: NameIssueKind;
  choices: string[];
}

export function resolveNameIssues(input: {
  issues: readonly ProduceValidationReconciliation[];
  learned: ReadonlyMap<string, LearnedName>;
  items: readonly NamedItem[];
  roundProductNames: Iterable<string>;
}): {
  automatic: { item: NamedItem; canonicalName: string }[];
  ask: NameQuestion[];
  noChoice: NameQuestion[];
} {
  const items = new Map(input.items.map((item) => [item.itemNumber, item]));
  const withdrawn = new Set(input.roundProductNames);
  const automatic: { item: NamedItem; canonicalName: string }[] = [];
  const ask: NameQuestion[] = [];
  const noChoice: NameQuestion[] = [];

  for (const issue of input.issues) {
    if (issue.kind !== "unknown_product_vocabulary" && issue.kind !== "product_not_withdrawn") continue;
    const item = items.get(issue.itemNumber);
    if (!item) continue;

    const answer = input.learned.get(learnedNameKey(item.productName, item.unit));
    const vocabulary = issue.kind === "unknown_product_vocabulary";
    if (answer?.kind === "keep" && vocabulary) continue;
    if (answer?.kind === "rename" && (vocabulary || withdrawn.has(answer.canonicalName))) {
      automatic.push({ item, canonicalName: answer.canonicalName });
      continue;
    }

    const suggested = issue.kind === "unknown_product_vocabulary"
      ? issue.suggestions.map((suggestion) => suggestion.canonicalName)
      // A return is compared with the round's names by typing distance alone;
      // the dictionary also knows dropped words (กะหล่ำม่วง for กะหล่ำปลีม่วง).
      : [
          ...issue.suggestions,
          ...suggestDictionaryProducts(item.productName)
            .map((suggestion) => suggestion.canonicalName)
            .filter((name) => withdrawn.has(name)),
        ];
    const choices = [...new Set(suggested)].slice(0, MAX_CHOICES);
    (choices.length > 0 ? ask : noChoice).push({ item, kind: issue.kind, choices });
  }

  return { automatic, ask, noChoice };
}

/** A saved row carrying the name in question. */
export interface SameNameItem {
  id: string;
  unit: string | null;
}

/**
 * Every live row of the round stored under this typed name, or of the one
 * document when it has no round. An answer must cover them all: correcting only
 * the withdrawal would leave its misspelt return unmatched, and the returned
 * goods would count as sold. Units may differ; the name is what was wrong.
 */
export async function loadSameNameItems(
  client: AnyClient,
  input: { sessionId: string; accountabilityRoundId: string | null; typedName: string },
): Promise<SameNameItem[]> {
  let sessionIds = [input.sessionId];
  if (input.accountabilityRoundId) {
    const { data, error } = await client
      .from("produce_sessions")
      .select("id")
      .eq("accountability_round_id", input.accountabilityRoundId)
      .is("voided_at", null);
    if (error) throw new Error(`round session lookup failed: ${error.message}`);
    sessionIds = ((data ?? []) as { id: string }[]).map((row) => row.id);
    if (sessionIds.length === 0) return [];
  }
  // The base table: the views already show the corrected name.
  const { data, error } = await client
    .from("produce_items")
    .select("id, unit")
    .in("session_id", sessionIds)
    .eq("product_name", input.typedName);
  if (error) throw new Error(`same-name item lookup failed: ${error.message}`);
  return (data ?? []) as SameNameItem[];
}

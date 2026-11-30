/**
 * Deterministic Thai product WORD matching. Pure function: no I/O, network, AI,
 * database, environment reads, clocks or randomness, and inputs are never mutated.
 *
 * Safety contract:
 * - Scores are integer string similarity 0..100, NOT a probability of correctness.
 * - `status: "exact"` (the only result with `needsHumanReview: false`) requires the
 *   normalized query name to equal exactly one compatible entry's canonical name or
 *   explicitly approved alias, with an identical normalized unit and a compatible
 *   category (equal when the query supplies one). Anything else is review/no_match.
 * - Exact-name conflicts (duplicate names, alias vs. canonical, same name in two
 *   categories when the query omits a category) and spacing-only look-alikes never
 *   auto-select.
 * - Units are never paired across values (no "กก." ~ "กิโลกรัม" folding); unit
 *   synonyms are the caller's catalog responsibility.
 * - Normalization is NFC + whitespace/ZWSP collapse + trim only. No case folding,
 *   NFKC, Thai/Arabic digit folding, or removal of vowels, tone marks, diacritics,
 *   numbers, grades, varieties or sizes. Those modifiers additionally lower fuzzy
 *   ranking when they differ, but fuzzy matches are always human review.
 * - Invalid, oversized or unknown inputs abstain with an empty `no_match`.
 * - `exact` is a product-identity match only. It is never a price, quantity,
 *   payment or financial approval.
 *
 * This module owns the single ranker contract consumed downstream (e.g. by
 * product-matching-advice): the types below plus the score scale constants.
 * Contract invariants of every result:
 * - status "exact"    => needsHumanReview false, exactly one candidate, kind
 *                        "exact" | "alias", score EXACT_MATCH_SCORE (100).
 * - status "review"   => needsHumanReview true, 1..MAX_PRODUCT_WORD_CANDIDATES
 *                        candidates. Any exact/alias candidate here signals a
 *                        conflict (duplicate name, alias collision, look-alike).
 * - status "no_match" => needsHumanReview true, zero candidates.
 * - Candidate score: exact/alias => exactly 100; fuzzy => integer 0..MAX_FUZZY_SCORE.
 */

export type MatchingCatalogEntry = {
  id: string;
  name: string;
  unit: string;
  category: string;
  aliases?: readonly string[];
};

export type MatchingQuery = { name: string; unit: string; category?: string };

export type ProductWordMatchKind = "exact" | "alias" | "fuzzy";
export type ProductWordMatchStatus = "exact" | "review" | "no_match";

export type ProductWordCandidate = Readonly<{
  id: string;
  name: string;
  unit: string;
  category: string;
  score: number;
  kind: ProductWordMatchKind;
}>;

export type ProductWordMatchResult = Readonly<{
  status: ProductWordMatchStatus;
  candidates: readonly ProductWordCandidate[];
  needsHumanReview: boolean;
}>;

export const MAX_PRODUCT_WORD_CANDIDATES = 20;
export const MAX_MATCHING_CATALOG_ENTRIES = 1000;
export const MAX_MATCHING_ALIASES_PER_ENTRY = 10;
/** Applies to query names, catalog names and aliases (Unicode code points, post-normalization). */
export const MAX_MATCHING_NAME_CODE_POINTS = 80;
/** Applies to units and categories. */
export const MAX_MATCHING_LABEL_CODE_POINTS = 40;
export const MAX_MATCHING_ID_LENGTH = 128;
/** Upper bound of the integer score scale; reserved for exact/alias equality. */
export const EXACT_MATCH_SCORE = 100;
/** Highest score a fuzzy (character-edit) candidate can receive. */
export const MAX_FUZZY_SCORE = 99;
/** Fuzzy candidates below this similarity are dropped (spacing look-alikes excepted). */
export const MIN_FUZZY_SCORE = 50;

/** Per differing modifier group (numbers, Latin grade tokens, Thai size/grade words). */
const MODIFIER_PENALTY = 15;
/** Reject absurd raw strings before paying for normalization. */
const RAW_LENGTH_FACTOR = 4;

// Controlled spacing: JS whitespace (incl. NBSP, BOM) plus Thai word-break
// zero-width space and word joiner collapse to one ASCII space.
// Built from code points so no invisible characters live in the source text.
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const WORD_JOINER = String.fromCharCode(0x2060);
const SPACING = new RegExp(`[\\s${ZERO_WIDTH_SPACE}${WORD_JOINER}]+`, "gu");
// Remaining controls, format chars (bidi overrides, ZWJ/ZWNJ, soft hyphen),
// lone surrogates and private use are rejected rather than silently stripped.
const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/u;
// Arabic digits and Thai digits ๐-๙ (U+0E50..U+0E59), kept distinct (never folded).
const NUMBER = /[0-9๐-๙]+(?:[.,/][0-9๐-๙]+)*/gu;
const LATIN = /[A-Za-z]+/g;
// Thai grade/size/ripeness markers. Used only to penalize fuzzy ranking when the
// sets differ; never stripped from or added to any comparison key.
const THAI_MARKERS: readonly string[] = [
  "เกรด", "ตกเกรด", "เบอร์", "ไซส์", "ไซซ์", "จัมโบ้", "ใหญ่", "กลาง", "เล็ก",
  "จิ๋ว", "พิเศษ", "คัด", "ดิบ", "สุก", "ห่าม",
];
const SEP = String.fromCharCode(1);

const NO_MATCH: ProductWordMatchResult = Object.freeze({
  status: "no_match",
  candidates: Object.freeze([]) as readonly ProductWordCandidate[],
  needsHumanReview: true,
});

type Signature = Readonly<{ numbers: string; latin: string; markers: string }>;

type PreparedKey = Readonly<{
  kind: "exact" | "alias";
  text: string;
  points: readonly string[];
  spaceless: string;
  signature: Signature;
}>;

type PreparedEntry = Readonly<{
  id: string;
  name: string;
  unit: string;
  category: string;
  nameKey: string;
  unitKey: string;
  categoryKey: string;
  keys: readonly PreparedKey[];
}>;

type PreparedQuery = Readonly<{ key: PreparedKey; unit: string; category: string | null }>;

type Scored = { entry: PreparedEntry; score: number; kind: ProductWordMatchKind };

function normalizeLabel(value: unknown, maxCodePoints: number): string | null {
  if (typeof value !== "string" || value.length > maxCodePoints * RAW_LENGTH_FACTOR) return null;
  const text = value.normalize("NFC").replace(SPACING, " ").trim();
  if (text.length === 0 || FORBIDDEN.test(text) || Array.from(text).length > maxCodePoints) return null;
  return text;
}

function signature(text: string): Signature {
  return {
    numbers: [...(text.match(NUMBER) ?? [])].sort().join(SEP),
    latin: [...(text.match(LATIN) ?? [])].sort().join(SEP),
    markers: THAI_MARKERS.filter((marker) => text.includes(marker)).join(SEP),
  };
}

function prepareKey(text: string, kind: PreparedKey["kind"]): PreparedKey {
  return { kind, text, points: Array.from(text), spaceless: text.replace(/ /g, ""), signature: signature(text) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function prepareQuery(query: unknown): PreparedQuery | null {
  if (!isRecord(query)) return null;
  const rawName = query.name;
  const rawUnit = query.unit;
  const rawCategory = query.category;
  const name = normalizeLabel(rawName, MAX_MATCHING_NAME_CODE_POINTS);
  const unit = normalizeLabel(rawUnit, MAX_MATCHING_LABEL_CODE_POINTS);
  if (name === null || unit === null) return null;
  let category: string | null = null;
  if (rawCategory !== undefined) {
    category = normalizeLabel(rawCategory, MAX_MATCHING_LABEL_CODE_POINTS);
    if (category === null) return null;
  }
  return { key: prepareKey(name, "exact"), unit, category };
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_MATCHING_ID_LENGTH &&
    value === value.trim() && !FORBIDDEN.test(value);
}

/** Any malformed entry anywhere abstains the whole call: skipping it could hide a conflict. */
function prepareCatalog(catalog: unknown): PreparedEntry[] | null {
  if (!Array.isArray(catalog) || catalog.length > MAX_MATCHING_CATALOG_ENTRIES) return null;
  const ids = new Set<string>();
  const prepared: PreparedEntry[] = [];
  for (let index = 0; index < catalog.length; index++) {
    const raw: unknown = catalog[index];
    if (!isRecord(raw)) return null;
    const { id, name, unit, category, aliases } = raw;
    if (!validId(id) || ids.has(id)) return null;
    const nameKey = normalizeLabel(name, MAX_MATCHING_NAME_CODE_POINTS);
    const unitKey = normalizeLabel(unit, MAX_MATCHING_LABEL_CODE_POINTS);
    const categoryKey = normalizeLabel(category, MAX_MATCHING_LABEL_CODE_POINTS);
    if (nameKey === null || unitKey === null || categoryKey === null) return null;
    const keys: PreparedKey[] = [prepareKey(nameKey, "exact")];
    if (aliases !== undefined) {
      if (!Array.isArray(aliases) || aliases.length > MAX_MATCHING_ALIASES_PER_ENTRY) return null;
      const seen = new Set<string>([nameKey]);
      for (let aliasIndex = 0; aliasIndex < aliases.length; aliasIndex++) {
        const alias = normalizeLabel(aliases[aliasIndex], MAX_MATCHING_NAME_CODE_POINTS);
        if (alias === null) return null;
        if (!seen.has(alias)) {
          seen.add(alias);
          keys.push(prepareKey(alias, "alias"));
        }
      }
    }
    ids.add(id);
    prepared.push({
      id, name: name as string, unit: unit as string, category: category as string,
      nameKey, unitKey, categoryKey, keys,
    });
  }
  return prepared;
}

/**
 * The ranker's own name normalization (NFC + controlled spacing collapse + trim, no
 * folding), or null when invalid or oversized. Exposed so callers compare names with
 * exactly the same rules as rankProductWords.
 */
export function normalizeMatchingName(value: unknown): string | null {
  try { return normalizeLabel(value, MAX_MATCHING_NAME_CODE_POINTS); } catch { return null; }
}

/** Same normalization for units and categories (compared exactly; never folded). */
export function normalizeMatchingLabel(value: unknown): string | null {
  try { return normalizeLabel(value, MAX_MATCHING_LABEL_CODE_POINTS); } catch { return null; }
}

/**
 * True when two names carry identical modifier groups under the ranker's own rules
 * (number runs, Latin grade tokens, Thai grade/size/ripeness markers; no folding).
 * Lets callers refuse identity changes that alter a grade, size or number.
 */
export function matchingModifiersEqual(a: string, b: string): boolean {
  try {
    const x = signature(a);
    const y = signature(b);
    return x.numbers === y.numbers && x.latin === y.latin && x.markers === y.markers;
  } catch {
    return false;
  }
}

/** True exactly when rankProductWords would accept this catalog (it abstains on any malformed entry). */
export function isValidMatchingCatalog(catalog: unknown): boolean {
  try { return prepareCatalog(catalog) !== null; } catch { return false; }
}

/**
 * Banded (Ukkonen) Levenshtein over code-point arrays. Returns the exact distance
 * when it is <= bound, otherwise bound + 1. O(min(n, m) * bound) time, O(m) space.
 */
export function boundedLevenshtein(a: readonly string[], b: readonly string[], bound: number): number {
  if (!Number.isInteger(bound) || bound < 0) throw new RangeError("bound must be a non-negative integer");
  const over = bound + 1;
  if (Math.abs(a.length - b.length) > bound) return over;
  if (a.length === 0 || b.length === 0) return Math.max(a.length, b.length);
  let previous = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) previous[j] = j <= bound ? j : over;
  for (let i = 1; i <= a.length; i++) {
    const current = new Array<number>(b.length + 1).fill(over);
    current[0] = i <= bound ? i : over;
    let rowMin = current[0];
    const lo = Math.max(1, i - bound);
    const hi = Math.min(b.length, i + bound);
    for (let j = lo; j <= hi; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost, over);
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > bound) return over;
    previous = current;
  }
  return Math.min(previous[b.length], over);
}

function modifierPenalty(a: Signature, b: Signature): number {
  return MODIFIER_PENALTY * (Number(a.numbers !== b.numbers) + Number(a.latin !== b.latin) + Number(a.markers !== b.markers));
}

/** Integer 0..MAX_FUZZY_SCORE (EXACT_MATCH_SCORE is reserved for exact/alias equality). */
function fuzzyScore(query: PreparedKey, key: PreparedKey, fullBound: boolean): number {
  const length = Math.max(query.points.length, key.points.length);
  // With length <= MAX_MATCHING_NAME_CODE_POINTS, distance <= floor(length / 2)
  // is exactly the set of distances whose rounded similarity is >= MIN_FUZZY_SCORE.
  const bound = fullBound ? length : Math.floor(length / 2);
  const distance = boundedLevenshtein(query.points, key.points, bound);
  if (distance > bound) return 0;
  const base = Math.min(MAX_FUZZY_SCORE, Math.round((EXACT_MATCH_SCORE * (length - distance)) / length));
  return Math.max(0, base - modifierPenalty(query.signature, key.signature));
}

const KIND_RANK: Readonly<Record<ProductWordMatchKind, number>> = { exact: 0, alias: 1, fuzzy: 2 };

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Total order (IDs are unique), so output is independent of catalog order. */
function compareScored(a: Scored, b: Scored): number {
  return b.score - a.score || KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
    compareText(a.entry.nameKey, b.entry.nameKey) || compareText(a.entry.id, b.entry.id);
}

function toCandidate({ entry, score, kind }: Scored): ProductWordCandidate {
  return Object.freeze({ id: entry.id, name: entry.name, unit: entry.unit, category: entry.category, score, kind });
}

export function rankProductWords(
  query: MatchingQuery,
  catalog: readonly MatchingCatalogEntry[],
): ProductWordMatchResult {
  let prepared: PreparedQuery | null;
  let entries: PreparedEntry[] | null;
  try {
    prepared = prepareQuery(query);
    entries = prepared === null ? null : prepareCatalog(catalog);
  } catch {
    return NO_MATCH;
  }
  if (prepared === null || entries === null) return NO_MATCH;
  const q = prepared;

  const hits: Scored[] = [];
  const others: Scored[] = [];
  let spacingLookAlike = false;
  for (const entry of entries) {
    if (entry.unitKey !== q.unit) continue;
    if (q.category !== null && entry.categoryKey !== q.category) continue;
    const hit = entry.keys.find((key) => key.text === q.key.text);
    if (hit) {
      hits.push({ entry, score: EXACT_MATCH_SCORE, kind: hit.kind });
      continue;
    }
    const lookAlike = entry.keys.some((key) => key.spaceless === q.key.spaceless);
    let best = 0;
    for (const key of entry.keys) best = Math.max(best, fuzzyScore(q.key, key, lookAlike));
    if (lookAlike) spacingLookAlike = true;
    if (lookAlike || best >= MIN_FUZZY_SCORE) others.push({ entry, score: best, kind: "fuzzy" });
  }

  if (hits.length === 1 && !spacingLookAlike) return finish("exact", [toCandidate(hits[0])]);
  const ranked = [...hits, ...others].sort(compareScored).slice(0, MAX_PRODUCT_WORD_CANDIDATES).map(toCandidate);
  return ranked.length === 0 ? NO_MATCH : finish("review", ranked);
}

function finish(status: "exact" | "review", candidates: ProductWordCandidate[]): ProductWordMatchResult {
  const result: ProductWordMatchResult = {
    status,
    candidates: Object.freeze(candidates),
    needsHumanReview: status !== "exact",
  };
  return Object.freeze(result);
}

import { APPROVED_PRODUCT_SPELLINGS } from "@/lib/produce/approved-product-spellings";
import {
  DEFAULT_MAX_ADVICE_CANDIDATES,
  adviseProductMatch,
  type ProductMatchAdvice,
  type ProductMatchAdviceOptions,
} from "./product-matching-advice";
import {
  MAX_MATCHING_ALIASES_PER_ENTRY,
  MAX_MATCHING_CATALOG_ENTRIES,
  MAX_MATCHING_NAME_CODE_POINTS,
  MAX_PRODUCT_WORD_CANDIDATES,
  isValidMatchingCatalog,
  matchingModifiersEqual,
  normalizeMatchingLabel,
  normalizeMatchingName,
  rankProductWords,
  type MatchingCatalogEntry,
  type MatchingQuery,
  type ProductWordCandidate,
  type ProductWordMatchResult,
} from "./product-word-matching";

/**
 * Local product-name review: approved alias lookup plus typed warning/review proposals.
 * Pure local logic on a caller-supplied catalog. No network, environment reads, logging,
 * database, LINE delivery or state writes; inputs are snapshotted and never mutated.
 *
 * Contract:
 * - "resolved" only for (a) a unique exact canonical name, (b) a unique alias listed on
 *   the supplied catalog entry (existing rankProductWords contract), or (c) a name in
 *   APPROVED_PRODUCT_ALIASES whose canonical name is present exactly once in the same
 *   normalized unit (and category, when given) with no colliding entry. Product identity
 *   only: never a price, quantity, payment or financial approval.
 * - Everything else is a "warning" with needsHumanReview: true, the original name, and a
 *   kind that distinguishes "no_candidate", "suggested_candidate" and "conflict". Nothing
 *   is silently dropped, no SKU is invented (candidates come only from the supplied
 *   catalog), fuzzy matches are never auto-applied, and units are never paired across values.
 * - An approved alias whose canonical product is absent, ambiguous or in another unit
 *   warns and does NOT fall back to fuzzy ranking (e.g. a generic pomelo entry).
 * - Fuzzy rankings go through adviseProductMatch (AI off by default; synthetic-only
 *   opaque-handle gate when enabled). The synthetic OpenAI semantic adapter is NOT
 *   used or integrated here, and no production path calls any AI provider.
 * - gateSpellingAutoCorrection (below) is the only way a proposed spelling correction
 *   can be applied without a human: it requires authoritative evidence, never a score.
 */

export type ApprovedProductAlias = Readonly<{ alias: string; canonicalName: string }>;

/**
 * Closed registry of user-approved spelling corrections (product names only, not
 * transaction records). Add an entry only on explicit user approval of that exact
 * spelling; never infer neighbouring spellings, which stay fuzzy human review
 * and may only be proposed for approval.
 * Each entry is a pure spelling fix: same product, so number/grade/size modifiers
 * must be identical (enforced below).
 */
export const APPROVED_PRODUCT_ALIASES: readonly ApprovedProductAlias[] = Object.freeze(
  APPROVED_PRODUCT_SPELLINGS.map(({alias,canonicalName})=>Object.freeze({alias,canonicalName})),
);

const APPROVED_CANONICAL_NAMES: ReadonlySet<string> = new Set(APPROVED_PRODUCT_ALIASES.map((entry) => entry.canonicalName));

// Registry invariants are a programming contract: fail loudly at load if violated.
const ALIAS_TO_CANONICAL: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const { alias, canonicalName } of APPROVED_PRODUCT_ALIASES) {
    if (normalizeMatchingName(alias) !== alias || normalizeMatchingName(canonicalName) !== canonicalName) {
      throw new Error("approved product aliases: names must already be normalized");
    }
    if (alias === canonicalName || APPROVED_CANONICAL_NAMES.has(alias) || map.has(alias)) {
      throw new Error("approved product aliases: aliases must be unique and distinct from canonical names");
    }
    if (!matchingModifiersEqual(alias, canonicalName)) {
      throw new Error("approved product aliases: a spelling fix must not change numbers, grades or sizes");
    }
    map.set(alias, canonicalName);
  }
  return map;
})();

/** Canonical name for an approved alias (exact match after ranker normalization), else null. */
export function lookupApprovedProductAlias(name: unknown): string | null {
  const key = normalizeMatchingName(name);
  return key === null ? null : ALIAS_TO_CANONICAL.get(key) ?? null;
}

export type ProductNameCandidate = Readonly<{ id: string; name: string; unit: string; category: string }>;

export type ProductNameResolution = Readonly<{
  status: "resolved";
  /** "catalog_alias": alias listed on the supplied entry; "approved_alias": APPROVED_PRODUCT_ALIASES. */
  resolution: "exact" | "catalog_alias" | "approved_alias";
  originalName: string;
  /** Registry canonical name for "approved_alias", else null. */
  canonicalName: string | null;
  candidate: ProductNameCandidate;
  /** Identity only (ranker "exact" contract); never a financial approval. */
  needsHumanReview: false;
}>;

export type ProductNameWarningKind = "no_candidate" | "suggested_candidate" | "conflict";

export type ProductNameWarningReason =
  | "invalid_input" | "invalid_catalog"
  | "unknown_name" | "low_similarity" | "ai_abstained" | "advice_unavailable"
  | "fuzzy_review"
  | "ambiguous_name" | "ambiguous_fuzzy" | "ai_disagreed" | "incompatible_unit"
  | "alias_canonical_absent" | "alias_canonical_ambiguous" | "alias_canonical_wrong_unit";

export type ProductNameWarning = Readonly<{
  status: "warning";
  kind: ProductNameWarningKind;
  reason: ProductNameWarningReason;
  /** Caller's name verbatim (null only when it is not a bounded string). */
  originalName: string | null;
  /** Registry canonical name when the name is an approved alias, else null. */
  canonicalName: string | null;
  /** Set only for kind "suggested_candidate": a proposal for a human to confirm, never applied. */
  candidate: ProductNameCandidate | null;
  /** Supplied-catalog entries a reviewer may consider (may be other-unit entries for unit warnings). */
  reviewCandidates: readonly ProductNameCandidate[];
  /** Concise Thai review copy. Not delivered anywhere by this module. */
  messageTh: string;
  needsHumanReview: true;
}>;

export type ProductNameReview = ProductNameResolution | ProductNameWarning;

const WARNING_KIND: Record<ProductNameWarningReason, ProductNameWarningKind> = {
  invalid_input: "no_candidate",
  invalid_catalog: "no_candidate",
  unknown_name: "no_candidate",
  low_similarity: "no_candidate",
  ai_abstained: "no_candidate",
  advice_unavailable: "no_candidate",
  alias_canonical_absent: "no_candidate",
  fuzzy_review: "suggested_candidate",
  ambiguous_name: "conflict",
  ambiguous_fuzzy: "conflict",
  ai_disagreed: "conflict",
  incompatible_unit: "conflict",
  alias_canonical_ambiguous: "conflict",
  alias_canonical_wrong_unit: "conflict",
};
export const PRODUCT_NAME_WARNING_KIND: Readonly<Record<ProductNameWarningReason, ProductNameWarningKind>> = Object.freeze(WARNING_KIND);

type Context = Readonly<{
  originalName: string;
  name: string;
  unit: string;
  category: string | null;
  query: MatchingQuery;
}>;

const MAX_ORIGINAL_NAME_LENGTH = MAX_MATCHING_NAME_CODE_POINTS * 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Reads each query field once; the ranker only ever sees the normalized copy. */
function readQuery(query: unknown): Readonly<{ originalName: string | null; context: Context | null }> {
  if (!isRecord(query)) return { originalName: null, context: null };
  const rawName = query.name;
  const rawUnit = query.unit;
  const rawCategory = query.category;
  const originalName = typeof rawName === "string" && rawName.length <= MAX_ORIGINAL_NAME_LENGTH ? rawName : null;
  const name = normalizeMatchingName(rawName);
  const unit = normalizeMatchingLabel(rawUnit);
  const category = rawCategory === undefined ? null : normalizeMatchingLabel(rawCategory);
  if (originalName === null || name === null || unit === null || (rawCategory !== undefined && category === null)) {
    return { originalName, context: null };
  }
  const normalized: MatchingQuery = category === null ? { name, unit } : { name, unit, category };
  return { originalName, context: { originalName, name, unit, category, query: normalized } };
}

/** Plain one-read copy of the catalog, accepted only if the ranker accepts it as a whole. */
function snapshotCatalog(catalog: unknown): MatchingCatalogEntry[] | null {
  if (!Array.isArray(catalog) || catalog.length > MAX_MATCHING_CATALOG_ENTRIES) return null;
  const copy: Record<string, unknown>[] = [];
  for (let index = 0; index < catalog.length; index++) {
    const raw: unknown = catalog[index];
    if (!isRecord(raw)) return null;
    const { id, name, unit, category, aliases } = raw;
    const entry: Record<string, unknown> = { id, name, unit, category };
    if (aliases !== undefined) {
      if (!Array.isArray(aliases) || aliases.length > MAX_MATCHING_ALIASES_PER_ENTRY) return null;
      entry.aliases = [...aliases];
    }
    copy.push(entry);
  }
  return isValidMatchingCatalog(copy) ? (copy as unknown as MatchingCatalogEntry[]) : null;
}

function toCandidate(entry: Readonly<{ id: string; name: string; unit: string; category: string }>): ProductNameCandidate {
  return Object.freeze({ id: entry.id, name: entry.name, unit: entry.unit, category: entry.category });
}

/** Entries carrying exactly this normalized name in a different unit (category-compatible). */
function sameNameInOtherUnits(
  entries: readonly MatchingCatalogEntry[],
  target: string,
  context: Context,
  includeCatalogAliases: boolean,
): ProductNameCandidate[] {
  return entries
    .filter((entry) =>
      normalizeMatchingLabel(entry.unit) !== context.unit &&
      (context.category === null || normalizeMatchingLabel(entry.category) === context.category) &&
      (normalizeMatchingName(entry.name) === target ||
        (includeCatalogAliases && (entry.aliases ?? []).some((alias) => normalizeMatchingName(alias) === target))))
    .sort((a, b) => compareText(a.id, b.id))
    .slice(0, MAX_PRODUCT_WORD_CANDIDATES)
    .map(toCandidate);
}

function display(value: string, normalize: (raw: unknown) => string | null): string {
  return normalize(value) ?? value;
}

function message(
  reason: ProductNameWarningReason,
  context: Context | null,
  canonicalName: string | null,
  candidate: ProductNameCandidate | null,
): string {
  const name = context?.name ?? "";
  const unit = context?.unit ?? "";
  const canonical = canonicalName ?? "";
  const suggestion = candidate === null ? "" : display(candidate.name, normalizeMatchingName);
  const suggestionUnit = candidate === null ? "" : display(candidate.unit, normalizeMatchingLabel);
  switch (reason) {
    case "invalid_input": return "ข้อมูลชื่อหรือหน่วยสินค้าไม่ถูกต้อง โปรดตรวจสอบ";
    case "invalid_catalog": return `รายการสินค้าไม่ถูกต้อง ยังจับคู่ "${name}" ไม่ได้`;
    case "unknown_name": return `ไม่พบ "${name}" (${unit}) ในรายการสินค้า โปรดตรวจสอบ`;
    case "low_similarity": return `ไม่พบสินค้าที่ใกล้เคียง "${name}" (${unit}) พอ โปรดตรวจสอบ`;
    case "ai_abstained": return `ยังระบุสินค้าของ "${name}" (${unit}) ไม่ได้ โปรดตรวจสอบ`;
    case "advice_unavailable": return `ยังจับคู่ "${name}" (${unit}) ไม่ได้ โปรดตรวจสอบ`;
    case "fuzzy_review": return `"${name}" อาจเป็น "${suggestion}" (${suggestionUnit}) โปรดยืนยัน`;
    case "ambiguous_name": return `"${name}" ตรงกับสินค้าหลายรายการ โปรดเลือกรายการที่ถูกต้อง`;
    case "ambiguous_fuzzy": return `"${name}" ใกล้เคียงสินค้าหลายรายการ โปรดเลือกรายการที่ถูกต้อง`;
    case "ai_disagreed": return `"${name}" ยังสรุปไม่ได้ว่าเป็นสินค้าใด โปรดตรวจสอบ`;
    case "incompatible_unit": return `พบ "${name}" แต่ไม่มีหน่วย "${unit}" โปรดตรวจสอบหน่วย`;
    case "alias_canonical_absent": return `"${name}" หมายถึง "${canonical}" แต่ไม่พบในรายการสินค้า โปรดตรวจสอบ`;
    case "alias_canonical_ambiguous": return `"${name}" หมายถึง "${canonical}" แต่พบหลายรายการ โปรดเลือกรายการที่ถูกต้อง`;
    case "alias_canonical_wrong_unit": return `"${name}" หมายถึง "${canonical}" แต่ไม่มีหน่วย "${unit}" โปรดตรวจสอบหน่วย`;
  }
}

type WarningInput = Readonly<{
  originalName: string | null;
  context?: Context;
  canonicalName?: string | null;
  candidate?: ProductNameCandidate | null;
  reviewCandidates?: readonly ProductNameCandidate[];
}>;

function warning(reason: ProductNameWarningReason, input: WarningInput): ProductNameWarning {
  const kind = WARNING_KIND[reason];
  // Only a suggestion may carry a candidate, and a suggestion must carry one.
  const candidate = kind === "suggested_candidate" ? input.candidate ?? null : null;
  if (kind === "suggested_candidate" && candidate === null) return warning("advice_unavailable", input);
  const canonicalName = input.canonicalName ?? null;
  const value: ProductNameWarning = {
    status: "warning",
    kind,
    reason,
    originalName: input.originalName,
    canonicalName,
    candidate,
    reviewCandidates: Object.freeze([...(input.reviewCandidates ?? [])]),
    messageTh: message(reason, input.context ?? null, canonicalName, candidate),
    needsHumanReview: true,
  };
  return Object.freeze(value);
}

function resolved(
  context: Context,
  resolution: ProductNameResolution["resolution"],
  hit: ProductWordCandidate,
  canonicalName: string | null,
): ProductNameResolution {
  const value: ProductNameResolution = {
    status: "resolved",
    resolution,
    originalName: context.originalName,
    canonicalName,
    candidate: toCandidate(hit),
    needsHumanReview: false,
  };
  return Object.freeze(value);
}

function uniqueById(candidates: readonly ProductWordCandidate[]): ProductWordCandidate[] {
  const seen = new Set<string>();
  const unique: ProductWordCandidate[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    unique.push(candidate);
  }
  return unique;
}

const spaceless = (text: string) => text.replace(/ /g, "");

/** Approved alias: resolve to the unique same-unit canonical entry or warn. Never fuzzy-falls back. */
function reviewApprovedAlias(context: Context, canonicalName: string, entries: readonly MatchingCatalogEntry[]): ProductNameReview {
  const canonicalQuery: MatchingQuery = context.category === null
    ? { name: canonicalName, unit: context.unit }
    : { name: canonicalName, unit: context.unit, category: context.category };
  const canonical = rankProductWords(canonicalQuery, entries);
  const canonicalHits = canonical.candidates.filter((candidate) => candidate.kind !== "fuzzy");
  // Entries that themselves carry the alias text (as a name or catalog alias) in this unit.
  const aliasHits = rankProductWords(context.query, entries).candidates.filter((candidate) => candidate.kind !== "fuzzy");
  const base = { originalName: context.originalName, context, canonicalName };

  const [unique] = canonicalHits;
  if (canonical.status === "exact" && unique !== undefined && unique.kind === "exact" && aliasHits.every((hit) => hit.id === unique.id)) {
    return resolved(context, "approved_alias", unique, canonicalName);
  }
  const conflicting = uniqueById([...canonicalHits, ...aliasHits]);
  if (conflicting.length > 0) {
    // Spacing look-alikes of the canonical name are part of the conflict; other fuzzy names are not.
    const lookAlikes = canonical.candidates.filter((candidate) =>
      candidate.kind === "fuzzy" && spaceless(normalizeMatchingName(candidate.name) ?? "") === spaceless(canonicalName));
    return warning("alias_canonical_ambiguous", { ...base, reviewCandidates: uniqueById([...conflicting, ...lookAlikes]).map(toCandidate) });
  }
  const otherUnits = sameNameInOtherUnits(entries, canonicalName, context, false);
  if (otherUnits.length > 0) return warning("alias_canonical_wrong_unit", { ...base, reviewCandidates: otherUnits });
  return warning("alias_canonical_absent", base);
}

type LocalStep =
  | Readonly<{ done: true; review: ProductNameReview }>
  | Readonly<{ done: false; context: Context; ranking: ProductWordMatchResult }>;

const done = (review: ProductNameReview): LocalStep => ({ done: true, review });

function reviewLocally(query: unknown, catalog: unknown): LocalStep {
  const { originalName, context } = readQuery(query);
  if (context === null) return done(warning("invalid_input", { originalName }));
  const entries = snapshotCatalog(catalog);
  if (entries === null) return done(warning("invalid_catalog", { originalName, context }));
  return reviewSnapshot(context, entries);
}

/** Local review of an already-read query against an already-snapshotted catalog. */
function reviewSnapshot(context: Context, entries: readonly MatchingCatalogEntry[]): LocalStep {
  const originalName = context.originalName;
  const canonicalName = ALIAS_TO_CANONICAL.get(context.name);
  if (canonicalName !== undefined) return done(reviewApprovedAlias(context, canonicalName, entries));

  const ranking = rankProductWords(context.query, entries);
  const base = { originalName, context };
  if (ranking.status === "exact") {
    const [hit] = ranking.candidates;
    return done(resolved(context, hit.kind === "alias" ? "catalog_alias" : "exact", hit, null));
  }
  if (ranking.candidates.some((candidate) => candidate.kind !== "fuzzy")) {
    return done(warning("ambiguous_name", { ...base, reviewCandidates: ranking.candidates.map(toCandidate) }));
  }
  const otherUnits = sameNameInOtherUnits(entries, context.name, context, true);
  if (otherUnits.length > 0) return done(warning("incompatible_unit", { ...base, reviewCandidates: otherUnits }));
  if (ranking.status === "no_match") return done(warning("unknown_name", base));
  return { done: false, context, ranking };
}

function fromAdvice(context: Context, ranking: ProductWordMatchResult, advice: ProductMatchAdvice | null): ProductNameWarning {
  const byId = new Map(ranking.candidates.map((candidate) => [candidate.id, toCandidate(candidate)] as const));
  const fallback = ranking.candidates.slice(0, DEFAULT_MAX_ADVICE_CANDIDATES).map(toCandidate);
  const base = { originalName: context.originalName, context };
  if (advice === null) return warning("advice_unavailable", { ...base, reviewCandidates: fallback });
  const listed = advice.reviewCandidateIds
    .map((id) => byId.get(id))
    .filter((candidate): candidate is ProductNameCandidate => candidate !== undefined);
  const reviewCandidates = listed.length > 0 ? listed : fallback;
  const input = { ...base, reviewCandidates };
  if (advice.decision === "suggested") {
    const candidate = advice.candidateId === null ? undefined : byId.get(advice.candidateId);
    return candidate === undefined ? warning("advice_unavailable", input) : warning("fuzzy_review", { ...input, candidate });
  }
  switch (advice.reason) {
    case "low_confidence": return warning("low_similarity", input);
    case "ambiguous": return warning("ambiguous_fuzzy", input);
    case "provider_abstained": return warning("ai_abstained", input);
    case "provider_disagreed": return warning("ai_disagreed", input);
    default: return warning("advice_unavailable", input);
  }
}

/**
 * Reviews one product name against a supplied catalog. Never throws, never approves
 * anything financial, and returns either a resolution or a typed warning for review.
 * `adviceOptions` is passed to adviseProductMatch for fuzzy rankings only (AI off by default).
 */
export async function reviewProductName(
  query: MatchingQuery,
  catalog: readonly MatchingCatalogEntry[],
  adviceOptions: ProductMatchAdviceOptions = {},
): Promise<ProductNameReview> {
  let step: LocalStep;
  try { step = reviewLocally(query, catalog); } catch { return warning("invalid_input", { originalName: null }); }
  if (step.done) return step.review;
  let advice: ProductMatchAdvice | null;
  try { advice = await adviseProductMatch(step.ranking, adviceOptions); } catch { advice = null; }
  try { return fromAdvice(step.context, step.ranking, advice); } catch {
    return warning("advice_unavailable", { originalName: step.context.originalName, context: step.context });
  }
}

// ---------------------------------------------------------------------------
// Spelling auto-correction gate (product identity only)
// ---------------------------------------------------------------------------
//
// Why no similarity or confidence threshold can auto-apply a correction:
// - A string-similarity score counts differing characters; it does not say whether two
//   strings name the same product. One character can separate a typo from a different
//   variety, grade, size or pack, so no cutoff separates "typo" from "other product".
// - An AI answer (and any self-reported confidence) is an assertion over the candidates
//   it was shown, not evidence about this catalog. It can be confidently wrong, and a
//   threshold on it only moves the error rate; it does not establish identity.
// Identity therefore needs authoritative evidence: an explicitly approved spelling
// mapping (APPROVED_PRODUCT_ALIASES), an alias the catalog owner listed on that very
// entry, or a unique exact name, all in the same unit. Anything else is refused with a
// Thai warning and, for a local fuzzy match, a proposedMapping a human may approve once;
// after approval that typo is corrected automatically every time, with no prompt.
//
// A correction only states which supplied-catalog product a typed name refers to. It is
// not a financial approval of any price, quantity, payment, total or record, and it never
// changes the SKU, unit, category, variety, grade, size or packaging of the product.
// The gate is synchronous and local: it calls no AI provider (synthetic or otherwise).

export type SpellingCorrectionEvidence = "approved_spelling_mapping" | "catalog_alias" | "exact_name";

export type SpellingAutoCorrection = Readonly<{
  status: "corrected";
  evidence: SpellingCorrectionEvidence;
  /** Caller's name verbatim. */
  originalName: string;
  /** Catalog entry name verbatim (equal to the normalized original for "exact_name"). */
  correctedName: string;
  candidate: ProductNameCandidate;
  scope: "product_identity_only";
  needsHumanReview: false;
  /** Concise Thai audit note. Not delivered anywhere by this module. */
  messageTh: string;
}>;

export type SpellingCorrectionRefusalReason =
  | "invalid_input" | "invalid_catalog"
  /** Proposal id is absent from the supplied catalog or its fields were altered. */
  | "proposal_not_in_catalog"
  | "unit_change" | "category_change"
  /** Numbers, Latin grade tokens or Thai grade/size markers differ. */
  | "modifier_change"
  /** The name has an approved mapping to a different canonical name. */
  | "conflicts_with_approved_mapping"
  /** Authoritative local evidence resolves the name to a different SKU. */
  | "proposal_mismatch"
  /** Local review found duplicates, collisions or unit conflicts. */
  | "conflict"
  /** Only similarity and/or a model assertion support the proposal. */
  | "no_authoritative_evidence";

export type SpellingCorrectionRefusal = Readonly<{
  status: "not_corrected";
  reason: SpellingCorrectionRefusalReason;
  originalName: string | null;
  /** The proposal as found unaltered in the supplied catalog, else null. */
  proposal: ProductNameCandidate | null;
  /** Local review warning that blocked correction, when there was one. */
  reviewReason: ProductNameWarningReason | null;
  /** Spelling mapping a human may approve into APPROVED_PRODUCT_ALIASES. Never applied here. */
  proposedMapping: ApprovedProductAlias | null;
  reviewCandidates: readonly ProductNameCandidate[];
  scope: "product_identity_only";
  messageTh: string;
  needsHumanReview: true;
}>;

export type SpellingAutoCorrectionDecision = SpellingAutoCorrection | SpellingCorrectionRefusal;

const CORRECTION_EVIDENCE: Readonly<Record<ProductNameResolution["resolution"], SpellingCorrectionEvidence>> = {
  exact: "exact_name",
  catalog_alias: "catalog_alias",
  approved_alias: "approved_spelling_mapping",
};

/** Reads each proposal field once; accepted only if it is an unaltered supplied-catalog entry. */
function readProposal(raw: unknown, entries: readonly MatchingCatalogEntry[]): ProductNameCandidate | null {
  if (!isRecord(raw)) return null;
  const { id, name, unit, category } = raw;
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry === undefined || entry.name !== name || entry.unit !== unit || entry.category !== category) return null;
  return toCandidate(entry);
}

function stepCandidates(step: LocalStep): readonly ProductNameCandidate[] {
  if (!step.done) return step.ranking.candidates.slice(0, DEFAULT_MAX_ADVICE_CANDIDATES).map(toCandidate);
  return step.review.status === "resolved" ? [step.review.candidate] : step.review.reviewCandidates;
}

function proposeMapping(alias: string, canonicalName: string): ApprovedProductAlias | null {
  if (alias === canonicalName || APPROVED_CANONICAL_NAMES.has(alias) || ALIAS_TO_CANONICAL.has(alias) ||
    ALIAS_TO_CANONICAL.has(canonicalName) || !matchingModifiersEqual(alias, canonicalName)) return null;
  return Object.freeze({ alias, canonicalName });
}

type RefusalInput = Readonly<{
  originalName: string | null;
  context?: Context;
  proposal?: ProductNameCandidate | null;
  canonicalName?: string;
  reviewReason?: ProductNameWarningReason | null;
  proposedMapping?: ApprovedProductAlias | null;
  reviewCandidates?: readonly ProductNameCandidate[];
}>;

function refusalMessage(reason: SpellingCorrectionRefusalReason, input: RefusalInput): string {
  const name = input.context?.name ?? "";
  const unit = input.context?.unit ?? "";
  const proposal = input.proposal ?? null;
  const proposed = proposal === null ? "" : display(proposal.name, normalizeMatchingName);
  const proposedUnit = proposal === null ? "" : display(proposal.unit, normalizeMatchingLabel);
  const tail = "ไม่แก้ชื่ออัตโนมัติ โปรดตรวจสอบ";
  switch (reason) {
    case "invalid_input": return `ข้อมูลชื่อหรือหน่วยสินค้าไม่ถูกต้อง ${tail}`;
    case "invalid_catalog": return `รายการสินค้าไม่ถูกต้อง ไม่แก้ชื่อ "${name}" อัตโนมัติ โปรดตรวจสอบ`;
    case "proposal_not_in_catalog": return `สินค้าที่เสนอสำหรับ "${name}" ไม่ตรงกับรายการสินค้า ${tail}`;
    case "unit_change": return `"${name}" (${unit}) ถูกเสนอเป็น "${proposed}" (${proposedUnit}) ซึ่งเปลี่ยนหน่วย ${tail}`;
    case "category_change": return `"${name}" ถูกเสนอเป็น "${proposed}" ซึ่งอยู่คนละหมวด ${tail}`;
    case "modifier_change": return `"${name}" ถูกเสนอเป็น "${proposed}" ซึ่งเบอร์ เกรด หรือขนาดไม่ตรงกัน ${tail}`;
    case "conflicts_with_approved_mapping": return `"${name}" อนุมัติให้หมายถึง "${input.canonicalName ?? ""}" ไม่ใช่ "${proposed}" ${tail}`;
    case "proposal_mismatch": return `"${name}" ตรงกับสินค้าอื่นในรายการ ไม่ใช่ "${proposed}" ${tail}`;
    case "conflict": return `"${name}" มีข้อขัดแย้งในรายการสินค้า ${tail}`;
    case "no_authoritative_evidence": return `"${name}" อาจเป็น "${proposed}" (${proposedUnit}) แต่คำสะกดนี้ยังไม่ได้รับอนุมัติ ไม่แก้ชื่ออัตโนมัติ โปรดยืนยัน`;
  }
}

function refusal(reason: SpellingCorrectionRefusalReason, input: RefusalInput): SpellingCorrectionRefusal {
  const value: SpellingCorrectionRefusal = {
    status: "not_corrected",
    reason,
    originalName: input.originalName,
    proposal: input.proposal ?? null,
    reviewReason: input.reviewReason ?? null,
    proposedMapping: reason === "no_authoritative_evidence" ? input.proposedMapping ?? null : null,
    reviewCandidates: Object.freeze([...(input.reviewCandidates ?? [])]),
    scope: "product_identity_only",
    messageTh: refusalMessage(reason, input),
    needsHumanReview: true,
  };
  return Object.freeze(value);
}

function correction(context: Context, local: ProductNameResolution): SpellingAutoCorrection {
  const evidence = CORRECTION_EVIDENCE[local.resolution];
  const name = context.name;
  const corrected = display(local.candidate.name, normalizeMatchingName);
  const unit = display(local.candidate.unit, normalizeMatchingLabel);
  const messageTh = evidence === "approved_spelling_mapping"
    ? `แก้ "${name}" เป็น "${corrected}" (${unit}) อัตโนมัติตามคำสะกดที่อนุมัติแล้ว`
    : evidence === "catalog_alias"
      ? `แก้ "${name}" เป็น "${corrected}" (${unit}) อัตโนมัติตามชื่อเรียกในรายการสินค้า`
      : `"${name}" ตรงกับ "${corrected}" (${unit}) ในรายการสินค้า`;
  const value: SpellingAutoCorrection = {
    status: "corrected",
    evidence,
    originalName: context.originalName,
    correctedName: local.candidate.name,
    candidate: local.candidate,
    scope: "product_identity_only",
    needsHumanReview: false,
    messageTh,
  };
  return Object.freeze(value);
}

function gate(query: unknown, catalog: unknown, rawProposal: unknown): SpellingAutoCorrectionDecision {
  const { originalName, context } = readQuery(query);
  if (context === null) return refusal("invalid_input", { originalName });
  const entries = snapshotCatalog(catalog);
  if (entries === null) return refusal("invalid_catalog", { originalName, context });
  const proposal = readProposal(rawProposal, entries);
  const step = reviewSnapshot(context, entries);
  const reviewReason = step.done && step.review.status === "warning" ? step.review.reason : null;
  const base = { originalName, context, proposal, reviewReason, reviewCandidates: stepCandidates(step) };

  if (proposal === null) return refusal("proposal_not_in_catalog", base);
  if (normalizeMatchingLabel(proposal.unit) !== context.unit) return refusal("unit_change", base);
  if (context.category !== null && normalizeMatchingLabel(proposal.category) !== context.category) {
    return refusal("category_change", base);
  }
  const proposedName = normalizeMatchingName(proposal.name);
  if (proposedName === null) return refusal("proposal_not_in_catalog", base);
  if (!matchingModifiersEqual(context.name, proposedName)) return refusal("modifier_change", base);
  const approvedCanonical = ALIAS_TO_CANONICAL.get(context.name);
  if (approvedCanonical !== undefined && approvedCanonical !== proposedName) {
    return refusal("conflicts_with_approved_mapping", { ...base, canonicalName: approvedCanonical });
  }

  if (step.done) {
    const local = step.review;
    if (local.status === "resolved") {
      return local.candidate.id === proposal.id ? correction(context, local) : refusal("proposal_mismatch", base);
    }
    return refusal(local.kind === "conflict" ? "conflict" : "no_authoritative_evidence", base);
  }
  // Fuzzy only: similarity (and any AI agreement) is not identity. Offer the mapping for
  // human approval only when the local ranker itself surfaced this proposal.
  const surfaced = step.ranking.candidates.some((candidate) => candidate.id === proposal.id);
  return refusal("no_authoritative_evidence", {
    ...base,
    proposedMapping: surfaced ? proposeMapping(context.name, proposedName) : null,
  });
}

/**
 * Decides whether a proposed product (e.g. a fuzzy suggestion or a review candidate
 * picked by AI advice) may replace a typed name WITHOUT human confirmation. Only the
 * proposal's id/name/unit/category are read; any score, confidence or "approved" flag
 * attached to it is ignored by design. Never throws, never calls a provider, and never
 * approves anything financial.
 */
export function gateSpellingAutoCorrection(
  query: MatchingQuery,
  catalog: readonly MatchingCatalogEntry[],
  proposal: ProductNameCandidate,
): SpellingAutoCorrectionDecision {
  try { return gate(query, catalog, proposal); } catch { return refusal("invalid_input", { originalName: null }); }
}

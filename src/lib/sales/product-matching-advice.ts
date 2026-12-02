import {
  EXACT_MATCH_SCORE,
  MAX_FUZZY_SCORE,
  MAX_MATCHING_ID_LENGTH,
  MAX_PRODUCT_WORD_CANDIDATES,
  MIN_FUZZY_SCORE,
  type ProductWordMatchKind,
  type ProductWordMatchResult,
  type ProductWordMatchStatus,
} from "./product-word-matching";
import {
  MAX_REVIEW_AI_CANDIDATES,
  selectReviewAiCandidate,
  type ReviewAiCandidate,
  type ReviewAiCandidateInput,
  type ReviewAiCandidateResult,
} from "./review-ai-candidate";

// Score scale: the ranker's integer 0..100 string-similarity scale (see
// product-word-matching). Scores are character-edit similarity, NOT a probability
// of correctness and NOT semantic similarity. All thresholds below use the same scale.

/** Local leader must score at least this (integer, ranker scale) to be suggested. */
export const DEFAULT_MIN_SCORE = 60;
/** Leader must beat the runner-up by at least this many points; exact ties always abstain. */
export const DEFAULT_AMBIGUITY_MARGIN = 5;
/** Fuzzy scores at or above this are sent to the provider as the coarse "strong" band. */
export const STRONG_SIMILARITY_SCORE = 85;
export const DEFAULT_MAX_ADVICE_CANDIDATES = 5;
const MAX_TEXT_LENGTH = 1000;
const HANDLE = /^c_[a-f0-9]{32}$/;

export type ProductMatchAdviceOptions = Readonly<{
  /** AI is off unless this is exactly `true`. */
  enabled?: boolean;
  /** Must be "synthetic" when enabled; "real" is always refused. */
  environment?: "synthetic" | "real";
  /** Injected synthetic-only provider. Receives opaque handles and coarse features only. */
  provider?: (input: ReviewAiCandidateInput) => unknown | Promise<unknown>;
  timeoutMs?: number;
  /** Integer MIN_FUZZY_SCORE..EXACT_MATCH_SCORE on the ranker scale. Fractions (0..1 scale) are rejected. */
  minScore?: number;
  /** Integer 0..EXACT_MATCH_SCORE on the ranker scale. Fractions (0..1 scale) are rejected. */
  ambiguityMargin?: number;
  /** Max candidates surfaced for review and sent to the provider (1..MAX_REVIEW_AI_CANDIDATES). */
  maxCandidates?: number;
  /** "random" (default) uses crypto-random handles; "deterministic" uses rank-position counters. */
  handleMode?: "random" | "deterministic";
}>;

export type ProductMatchAdviceReason =
  | "invalid_input" | "invalid_options" | "prohibited_environment"
  | "no_match" | "exact_known" | "low_confidence" | "ambiguous"
  | "disabled" | "no_provider" | "handle_error" | "provider_error" | "invalid_result"
  | "provider_agreed" | "provider_abstained" | "provider_disagreed";

export type ProductMatchAdvice = Readonly<{
  /**
   * "exact_known": unique exact/approved-alias name in the same unit (identity only).
   * "suggested": clear local fuzzy leader, for a human to check.
   * "abstain": no suggestion.
   * None of these is a price, quantity, payment or financial approval.
   */
  decision: "exact_known" | "suggested" | "abstain";
  /** Local catalog ID of the suggestion, or null when abstaining. Never an approval. */
  candidateId: string | null;
  /** Local catalog IDs a human reviewer should consider, best first. */
  reviewCandidateIds: readonly string[];
  /** Advice never approves anything; a human (or the caller's own exact-match policy) decides. */
  needsHumanReview: true;
  source: "none" | "local_exact" | "local_ranking" | "provider";
  reason: ProductMatchAdviceReason;
}>;

type Candidate = Readonly<{ id: string; category: string; score: number; kind: ProductWordMatchKind }>;
type Ranking = Readonly<{ status: ProductWordMatchStatus; candidates: readonly Candidate[] }>;
type Config = Readonly<{
  enabled: boolean;
  environment: "synthetic" | "real" | undefined;
  provider: ProductMatchAdviceOptions["provider"];
  timeoutMs: number | undefined;
  minScore: number;
  ambiguityMargin: number;
  maxCandidates: number;
  handleMode: "random" | "deterministic";
}>;

const MISSING = Symbol("missing");

function plainObject(value: unknown): value is object {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

/** Reads an own data property without ever invoking an accessor. */
function data(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : MISSING;
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function integerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/** Ranker contract: exact/alias are exactly 100; fuzzy is an integer 0..99. */
function validScore(kind: ProductWordMatchKind, score: unknown): score is number {
  return kind === "fuzzy" ? integerIn(score, 0, MAX_FUZZY_SCORE) : score === EXACT_MATCH_SCORE;
}

/**
 * Accepts only values satisfying the rankProductWords result contract. Anything
 * else (wrong scale, inconsistent status, accessors, oversized lists) is rejected.
 */
function parseRanking(value: unknown): Ranking | null {
  if (!plainObject(value)) return null;
  const status = data(value, "status");
  const needsHumanReview = data(value, "needsHumanReview");
  const list = data(value, "candidates");
  if (status !== "exact" && status !== "review" && status !== "no_match") return null;
  if (typeof needsHumanReview !== "boolean" || needsHumanReview !== (status !== "exact")) return null;
  if (!Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype || list.length > MAX_PRODUCT_WORD_CANDIDATES) return null;
  if (status === "no_match" ? list.length !== 0 : list.length === 0) return null;
  if (status === "exact" && list.length !== 1) return null;
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (let index = 0; index < list.length; index++) {
    const item = data(list, String(index));
    if (!plainObject(item)) return null;
    const id = data(item, "id");
    const name = data(item, "name");
    const unit = data(item, "unit");
    const category = data(item, "category");
    const score = data(item, "score");
    const kind = data(item, "kind");
    if (!boundedString(id, MAX_MATCHING_ID_LENGTH) || id.trim() === "" || seen.has(id)) return null;
    // name and unit are validated for contract shape but deliberately dropped here.
    if (!boundedString(name, MAX_TEXT_LENGTH) || !boundedString(unit, MAX_TEXT_LENGTH) || !boundedString(category, MAX_TEXT_LENGTH)) return null;
    if (kind !== "exact" && kind !== "alias" && kind !== "fuzzy") return null;
    if (!validScore(kind, score)) return null;
    if (status === "exact" && kind === "fuzzy") return null;
    seen.add(id);
    candidates.push(Object.freeze({ id, category, score, kind }));
  }
  return Object.freeze({ status, candidates: Object.freeze(candidates) });
}

const OPTION_KEYS = ["enabled", "environment", "provider", "timeoutMs", "minScore", "ambiguityMargin", "maxCandidates", "handleMode"];

function parseOptions(value: unknown): Config | null {
  if (!plainObject(value)) return null;
  const source: object = value;
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key !== "string" || !OPTION_KEYS.includes(key) || data(source, key) === MISSING) return null;
  }
  const get = (key: string) => (Object.prototype.hasOwnProperty.call(source, key) ? data(source, key) : undefined);
  const enabled = get("enabled");
  const environment = get("environment");
  const provider = get("provider");
  const timeoutMs = get("timeoutMs");
  const minScore = get("minScore");
  const ambiguityMargin = get("ambiguityMargin");
  const maxCandidates = get("maxCandidates");
  const handleMode = get("handleMode");
  if (enabled !== undefined && typeof enabled !== "boolean") return null;
  if (environment !== undefined && environment !== "synthetic" && environment !== "real") return null;
  if (provider !== undefined && typeof provider !== "function") return null;
  if (timeoutMs !== undefined && !integerIn(timeoutMs, 1, 1000)) return null;
  // Lower bound MIN_FUZZY_SCORE also rejects legacy 0..1 values such as 0 or 1.
  if (minScore !== undefined && !integerIn(minScore, MIN_FUZZY_SCORE, EXACT_MATCH_SCORE)) return null;
  if (ambiguityMargin !== undefined && !integerIn(ambiguityMargin, 0, EXACT_MATCH_SCORE)) return null;
  if (maxCandidates !== undefined && !integerIn(maxCandidates, 1, MAX_REVIEW_AI_CANDIDATES)) return null;
  if (handleMode !== undefined && handleMode !== "random" && handleMode !== "deterministic") return null;
  return Object.freeze({
    enabled: enabled === true,
    environment: environment as Config["environment"],
    provider: provider as Config["provider"],
    timeoutMs: timeoutMs as number | undefined,
    minScore: (minScore as number | undefined) ?? DEFAULT_MIN_SCORE,
    ambiguityMargin: (ambiguityMargin as number | undefined) ?? DEFAULT_AMBIGUITY_MARGIN,
    maxCandidates: (maxCandidates as number | undefined) ?? DEFAULT_MAX_ADVICE_CANDIDATES,
    handleMode: (handleMode as Config["handleMode"] | undefined) ?? "random",
  });
}

const KIND_RANK: Readonly<Record<ProductWordMatchKind, number>> = { exact: 0, alias: 1, fuzzy: 2 };

/** Total order (IDs are unique) so advice is independent of candidate order. */
function compare(a: Candidate, b: Candidate): number {
  return b.score - a.score || KIND_RANK[a.kind] - KIND_RANK[b.kind] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function randomHandle(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return `c_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Opaque handles carry no product name, ID, unit, category or score information. */
function makeHandles(count: number, mode: Config["handleMode"]): string[] | null {
  const handles: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < count; index++) {
    const handle = mode === "deterministic" ? `c_${(index + 1).toString(16).padStart(32, "0")}` : randomHandle();
    if (!HANDLE.test(handle) || seen.has(handle)) return null;
    seen.add(handle);
    handles.push(handle);
  }
  return handles;
}

function advice(
  decision: ProductMatchAdvice["decision"],
  candidateId: string | null,
  reviewCandidateIds: readonly string[],
  source: ProductMatchAdvice["source"],
  reason: ProductMatchAdviceReason,
): ProductMatchAdvice {
  return Object.freeze({
    decision, candidateId, reviewCandidateIds: Object.freeze([...reviewCandidateIds]), needsHumanReview: true, source, reason,
  });
}

/**
 * Orchestrates match advice on top of a rankProductWords result.
 *
 * - Exact known matches (ranker status "exact": one exact/approved-alias candidate in the
 *   same unit) skip AI entirely. This is product identity only, never financial approval.
 * - No match, exact-name conflicts (any exact/alias candidate in a "review" ranking), low
 *   confidence and ambiguity (ties / within margin) abstain without calling the provider.
 * - Otherwise the clear local fuzzy leader is suggested for human review. If an injected
 *   synthetic-only provider is explicitly enabled, it is consulted through the strict
 *   opaque-handle gate as a second opinion over coarse string-similarity bands only (it
 *   cannot judge meaning): agreement keeps the suggestion, null or disagreement abstains,
 *   any failure or timeout falls back to the local suggestion.
 * - Never approves: every result has needsHumanReview: true. No I/O, network, environment
 *   reads, or state writes; caller input is never mutated. Input is re-validated at runtime
 *   against the ranker contract; anything else abstains with "invalid_input".
 */
export async function adviseProductMatch(
  ranking: ProductWordMatchResult,
  options: ProductMatchAdviceOptions = {},
): Promise<ProductMatchAdvice> {
  let parsedOrNull: Ranking | null;
  let configOrNull: Config | null;
  try { parsedOrNull = parseRanking(ranking); } catch { parsedOrNull = null; }
  if (!parsedOrNull) return advice("abstain", null, [], "none", "invalid_input");
  try { configOrNull = parseOptions(options); } catch { configOrNull = null; }
  if (!configOrNull) return advice("abstain", null, [], "none", "invalid_options");
  const parsed: Ranking = parsedOrNull;
  const config: Config = configOrNull;
  if (config.environment === "real" || (config.enabled && config.environment !== "synthetic")) {
    return advice("abstain", null, [], "none", "prohibited_environment");
  }

  if (parsed.status === "no_match") return advice("abstain", null, [], "none", "no_match");
  if (parsed.status === "exact") {
    const [known] = parsed.candidates;
    return advice("exact_known", known.id, [known.id], "local_exact", "exact_known");
  }

  const sorted = [...parsed.candidates].sort(compare);
  const topIds = sorted.slice(0, config.maxCandidates).map((candidate) => candidate.id);
  // In a review ranking, exact/alias candidates only appear when the ranker found a
  // conflict (duplicate name, alias collision, spacing look-alike): never pick one.
  if (sorted.some((candidate) => candidate.kind !== "fuzzy")) return advice("abstain", null, topIds, "none", "ambiguous");

  const [top, second] = sorted;
  if (top.score < config.minScore) return advice("abstain", null, topIds, "none", "low_confidence");
  if (second) {
    const gap = top.score - second.score;
    if (gap === 0 || gap < config.ambiguityMargin) return advice("abstain", null, topIds, "none", "ambiguous");
  }

  const local = (reason: ProductMatchAdviceReason) => advice("suggested", top.id, topIds, "local_ranking", reason);
  if (!config.enabled) return local("disabled");
  if (!config.provider) return local("no_provider");

  const eligible = sorted.filter((candidate) => candidate.score >= config.minScore).slice(0, config.maxCandidates);
  let handles: string[] | null;
  try { handles = makeHandles(eligible.length, config.handleMode); } catch { handles = null; }
  if (!handles) return local("handle_error");
  const byHandle = new Map<string, Candidate>();
  const gated: ReviewAiCandidate[] = [];
  for (let index = 0; index < eligible.length; index++) {
    byHandle.set(handles[index], eligible[index]);
    gated.push({
      id: handles[index],
      // Coarse string-similarity band and a category-equality bit; no names, IDs, units,
      // categories or numeric scores leave this module.
      features: {
        similarity: eligible[index].score >= STRONG_SIMILARITY_SCORE ? "strong" : "weak",
        sameCategory: eligible[index].category === top.category,
      },
    });
  }
  const payload: ReviewAiCandidateInput = { synthetic: true, allowedCandidateIds: handles, candidates: gated };

  let response: ReviewAiCandidateResult;
  try {
    response = await selectReviewAiCandidate(payload, {
      enabled: true,
      environment: "synthetic",
      provider: config.provider,
      ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
    });
  } catch {
    return local("provider_error");
  }
  if (response.source !== "provider" || response.reason !== "selected") {
    return local(response.reason === "invalid_result" ? "invalid_result" : "provider_error");
  }
  if (response.candidateId === null) return advice("abstain", null, topIds, "none", "provider_abstained");
  const chosen = byHandle.get(response.candidateId);
  if (!chosen) return local("invalid_result");
  if (chosen.id !== top.id) return advice("abstain", null, topIds, "none", "provider_disagreed");
  return advice("suggested", top.id, topIds, "provider", "provider_agreed");
}

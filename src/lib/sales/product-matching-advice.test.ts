import { describe, expect, test } from "bun:test";
import {
  DEFAULT_AMBIGUITY_MARGIN,
  DEFAULT_MAX_ADVICE_CANDIDATES,
  DEFAULT_MIN_SCORE,
  STRONG_SIMILARITY_SCORE,
  adviseProductMatch,
  type ProductMatchAdvice,
  type ProductMatchAdviceOptions,
} from "./product-matching-advice";
import {
  MAX_MATCHING_ID_LENGTH,
  MAX_PRODUCT_WORD_CANDIDATES,
  rankProductWords,
  type MatchingCatalogEntry,
  type ProductWordCandidate,
  type ProductWordMatchKind,
  type ProductWordMatchResult,
} from "./product-word-matching";
import { MAX_REVIEW_AI_CANDIDATES, type ReviewAiCandidateInput } from "./review-ai-candidate";

// All fixtures are synthetic placeholders; no real catalog, seller, market or LINE data.
// Scores use the ranker's integer 0..100 string-similarity scale.
const HANDLE = /^c_[a-f0-9]{32}$/;
const THAI = /[฀-๿]/;
const ADVICE_KEYS = ["candidateId", "decision", "needsHumanReview", "reason", "reviewCandidateIds", "source"];

const cand = (id: string, score: number, kind: ProductWordMatchKind = "fuzzy", category = "synthetic-cat-a"): ProductWordCandidate => ({
  id, name: `Synthetic Item ${id}`, unit: "synthetic-unit", category, score, kind,
});
const review = (candidates: ProductWordCandidate[]): ProductWordMatchResult => ({ status: "review", candidates, needsHumanReview: true });
const exactRanking = (candidate: ProductWordCandidate): ProductWordMatchResult => ({ status: "exact", candidates: [candidate], needsHumanReview: false });
const noMatch = (): ProductWordMatchResult => ({ status: "no_match", candidates: [], needsHumanReview: true });
const clear = () => review([cand("syn-sku-002", 80), cand("syn-sku-001", 95), cand("syn-sku-003", 55, "fuzzy", "synthetic-cat-b")]);
const enabled = { enabled: true, environment: "synthetic" } as const;
/** For deliberately invalid values only; runtime validation is what is under test. */
const adviseUnchecked = (ranking: unknown, options?: unknown) =>
  adviseProductMatch(ranking as ProductWordMatchResult, options as ProductMatchAdviceOptions | undefined);

function counting(respond: (input: ReviewAiCandidateInput) => unknown = () => ({ candidateId: null })) {
  const payloads: ReviewAiCandidateInput[] = [];
  const provider = (input: ReviewAiCandidateInput) => { payloads.push(input); return respond(input); };
  return { provider, payloads };
}
const confirmTop = (input: ReviewAiCandidateInput) => ({ candidateId: input.candidates[0].id });

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    const target: object = value;
    for (const key of Reflect.ownKeys(target)) deepFreeze(Reflect.get(target, key));
    Object.freeze(target);
  }
  return value;
}

/** Every leaf value of a JSON-like structure. */
function leaves(value: unknown, out: unknown[] = []): unknown[] {
  if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value)) leaves(Reflect.get(value, key), out);
  } else {
    out.push(value);
  }
  return out;
}

/** Whitelist: the provider payload may contain only opaque handles, coarse bands and booleans. */
function expectOpaquePayload(payload: ReviewAiCandidateInput) {
  expect(Object.keys(payload).sort()).toEqual(["allowedCandidateIds", "candidates", "synthetic"]);
  expect(payload.synthetic).toBe(true);
  expect(payload.allowedCandidateIds).toEqual(payload.candidates.map((c) => c.id));
  for (const candidate of payload.candidates) {
    expect(candidate.id).toMatch(HANDLE);
    expect(Object.keys(candidate).sort()).toEqual(["features", "id"]);
    expect(Object.keys(candidate.features).sort()).toEqual(["sameCategory", "similarity"]);
    expect(["strong", "weak"]).toContain(candidate.features.similarity);
  }
  for (const leaf of leaves(payload)) {
    const allowed = typeof leaf === "boolean" ||
      (typeof leaf === "string" && (HANDLE.test(leaf) || leaf === "strong" || leaf === "weak"));
    expect(allowed).toBe(true);
  }
  // No numeric scores in any form, and no Thai text at all.
  expect(leaves(payload).some((leaf) => typeof leaf === "number")).toBe(false);
  expect(JSON.stringify(payload)).not.toMatch(THAI);
}

function expectNeverApproves(output: ProductMatchAdvice) {
  expect(Object.keys(output).sort()).toEqual(ADVICE_KEYS);
  expect(output.needsHumanReview).toBe(true);
  expect(output).not.toHaveProperty("approved");
  expect(Object.isFrozen(output)).toBe(true);
  expect(Object.isFrozen(output.reviewCandidateIds)).toBe(true);
}

describe("advice thresholds share the ranker's integer scale", () => {
  test("defaults are 60 / 5 / 85 integers", () => {
    expect([DEFAULT_MIN_SCORE, DEFAULT_AMBIGUITY_MARGIN, STRONG_SIMILARITY_SCORE]).toEqual([60, 5, 85]);
    for (const value of [DEFAULT_MIN_SCORE, DEFAULT_AMBIGUITY_MARGIN, STRONG_SIMILARITY_SCORE]) expect(Number.isInteger(value)).toBe(true);
  });
});

describe("product matching advice orchestration", () => {
  test("exact known matches skip AI entirely, even when AI is enabled", async () => {
    for (const kind of ["exact", "alias"] as const) {
      const { provider, payloads } = counting(confirmTop);
      const output = await adviseProductMatch(exactRanking(cand("syn-sku-001", 100, kind)), { ...enabled, provider });
      expect(output).toEqual({
        decision: "exact_known", candidateId: "syn-sku-001", reviewCandidateIds: ["syn-sku-001"],
        needsHumanReview: true, source: "local_exact", reason: "exact_known",
      });
      expectNeverApproves(output);
      expect(payloads).toHaveLength(0);
    }
  });

  test("exact/alias conflicts inside a review ranking abstain without AI", async () => {
    const { provider, payloads } = counting(confirmTop);
    const conflicts = [
      review([cand("syn-sku-002", 100, "alias"), cand("syn-sku-001", 100, "exact")]),
      review([cand("syn-sku-001", 100, "exact"), cand("syn-sku-002", 100, "exact"), cand("syn-sku-003", 70)]),
      // Spacing look-alike: one exact hit plus a high fuzzy neighbour, ranker refused auto-select.
      review([cand("syn-sku-001", 100, "exact"), cand("syn-sku-002", 60)]),
    ];
    for (const input of conflicts) {
      const output = await adviseProductMatch(input, { ...enabled, provider });
      expect(output).toMatchObject({ decision: "abstain", candidateId: null, reason: "ambiguous", source: "none" });
      expect(output.reviewCandidateIds.slice(0, 2)).toEqual(["syn-sku-001", "syn-sku-002"]);
      expectNeverApproves(output);
    }
    expect(payloads).toHaveLength(0);
  });

  test("no match and low confidence abstain without calling the provider", async () => {
    const { provider, payloads } = counting(confirmTop);
    const cases: [ProductWordMatchResult, string][] = [
      [noMatch(), "no_match"],
      [review([cand("syn-sku-001", 59), cand("syn-sku-002", 20)]), "low_confidence"],
    ];
    for (const [input, reason] of cases) {
      const output = await adviseProductMatch(input, { ...enabled, provider });
      expect(output).toMatchObject({ decision: "abstain", candidateId: null, source: "none", reason });
      expectNeverApproves(output);
    }
    expect(payloads).toHaveLength(0);
    const low = await adviseProductMatch(review([cand("syn-sku-001", 90)]), { minScore: 95 });
    expect(low.reason).toBe("low_confidence");
    expect(low.reviewCandidateIds).toEqual(["syn-sku-001"]);
    // Boundary: exactly the minimum score is enough.
    expect(await adviseProductMatch(review([cand("syn-sku-001", 60)]))).toMatchObject({ decision: "suggested", reason: "disabled" });
  });

  test("ties and near-ties abstain as ambiguous regardless of order and never reach the provider", async () => {
    const { provider, payloads } = counting(confirmTop);
    const tie = [cand("syn-sku-002", 90), cand("syn-sku-001", 90)];
    const near = [cand("syn-sku-001", 90), cand("syn-sku-002", 87)];
    const justInside = [cand("syn-sku-001", 90), cand("syn-sku-002", 86)];
    for (const list of [tie, [...tie].reverse(), near, [...near].reverse(), justInside]) {
      const output = await adviseProductMatch(review(list), { ...enabled, provider });
      expect(output).toMatchObject({ decision: "abstain", candidateId: null, reason: "ambiguous" });
      expect(output.reviewCandidateIds).toEqual(["syn-sku-001", "syn-sku-002"]);
    }
    expect(payloads).toHaveLength(0);
    // Gap of exactly the 5-point margin is a clear leader.
    expect(await adviseProductMatch(review([cand("syn-sku-001", 90), cand("syn-sku-002", 85)]))).toMatchObject({
      decision: "suggested", candidateId: "syn-sku-001", reason: "disabled",
    });
    // Exact tie is ambiguous even with a zero margin.
    expect((await adviseProductMatch(review(tie), { ambiguityMargin: 0 })).reason).toBe("ambiguous");
    expect((await adviseProductMatch(review(near), { ambiguityMargin: 1 })).reason).toBe("disabled");
  });

  test("AI is disabled by default: injected provider is ignored and local ranking suggests", async () => {
    const { provider, payloads } = counting(confirmTop);
    for (const options of [undefined, {}, { provider }, { enabled: false, provider }, { enabled: false, environment: "synthetic", provider }]) {
      const output = await adviseUnchecked(clear(), options);
      expect(output).toEqual({
        decision: "suggested", candidateId: "syn-sku-001", reviewCandidateIds: ["syn-sku-001", "syn-sku-002", "syn-sku-003"],
        needsHumanReview: true, source: "local_ranking", reason: "disabled",
      });
    }
    expect(await adviseProductMatch(clear(), enabled)).toMatchObject({ source: "local_ranking", reason: "no_provider", candidateId: "syn-sku-001" });
    expect(payloads).toHaveLength(0);
  });

  test("requires synthetic environment for AI and always refuses real", async () => {
    const { provider, payloads } = counting(confirmTop);
    for (const options of [{ enabled: true, provider }, { enabled: true, environment: "real", provider }, { environment: "real" }]) {
      expect(await adviseUnchecked(clear(), options)).toEqual({
        decision: "abstain", candidateId: null, reviewCandidateIds: [], needsHumanReview: true, source: "none", reason: "prohibited_environment",
      });
    }
    expect(payloads).toHaveLength(0);
  });

  test("rejects values outside the ranker contract, including legacy 0..1 scores", async () => {
    let getterCalls = 0;
    const base = clear();
    const accessor = { ...base };
    Object.defineProperty(accessor, "status", { enumerable: true, get() { getterCalls++; return "review"; } });
    const accessorCandidate = { ...cand("syn-sku-001", 90) };
    Object.defineProperty(accessorCandidate, "score", { enumerable: true, get() { getterCalls++; return 90; } });
    class RankingClass { status = "review"; candidates: unknown[] = []; needsHumanReview = true; }
    const invalid: unknown[] = [
      undefined, null, [], {}, "review", new RankingClass(), Object.create(null), accessor,
      { ...base, status: "maybe" }, { ...base, needsHumanReview: "true" }, { ...base, candidates: "none" },
      { ...base, candidates: Array(1) }, { ...base, candidates: [null] }, { ...base, candidates: [accessorCandidate] },
      { ...base, candidates: [cand("syn-sku-001", 90), cand("syn-sku-001", 50)] },
      { ...base, candidates: Array.from({ length: MAX_PRODUCT_WORD_CANDIDATES + 1 }, (_, i) => cand(`syn-${i}`, 50)) },
      // Legacy 0..1 scale is never silently reinterpreted.
      review([cand("syn-sku-001", 0.95), cand("syn-sku-002", 0.8)]),
      exactRanking(cand("syn-sku-001", 1, "exact")),
      exactRanking(cand("syn-sku-001", 1, "alias")),
      // Kind/score consistency: exact/alias are exactly 100; fuzzy is at most 99.
      review([cand("syn-sku-001", 100)]),
      review([cand("syn-sku-001", 99, "exact")]),
      exactRanking(cand("syn-sku-001", 99, "alias")),
      // Status consistency.
      { status: "exact", candidates: [cand("syn-sku-001", 100, "exact")], needsHumanReview: true },
      { status: "exact", candidates: [cand("syn-sku-001", 95)], needsHumanReview: false },
      { status: "exact", candidates: [cand("syn-sku-001", 100, "exact"), cand("syn-sku-002", 70)], needsHumanReview: false },
      { status: "exact", candidates: [], needsHumanReview: false },
      { status: "review", candidates: [cand("syn-sku-001", 90)], needsHumanReview: false },
      { status: "review", candidates: [], needsHumanReview: true },
      { status: "no_match", candidates: [cand("syn-sku-001", 90)], needsHumanReview: true },
      { status: "no_match", candidates: [], needsHumanReview: false },
    ];
    for (const score of [NaN, Infinity, -1, 60.5, 0.6, "90", null]) invalid.push({ ...base, candidates: [{ ...cand("syn-sku-001", 0), score }] });
    for (const id of ["", "   ", 7, "x".repeat(MAX_MATCHING_ID_LENGTH + 1)]) invalid.push({ ...base, candidates: [{ ...cand("syn-sku-001", 90), id }] });
    for (const field of ["name", "unit", "category"]) invalid.push({ ...base, candidates: [{ ...cand("syn-sku-001", 90), [field]: 1 }] });
    invalid.push({ ...base, candidates: [{ ...cand("syn-sku-001", 90), kind: "partial" }] });
    const { provider, payloads } = counting(confirmTop);
    for (const value of invalid) {
      expect(await adviseUnchecked(value, { ...enabled, provider })).toEqual({
        decision: "abstain", candidateId: null, reviewCandidateIds: [], needsHumanReview: true, source: "none", reason: "invalid_input",
      });
    }
    expect(getterCalls).toBe(0);
    expect(payloads).toHaveLength(0);
    const boundary = review([cand("syn-top", 99), ...Array.from({ length: MAX_PRODUCT_WORD_CANDIDATES - 1 }, (_, i) => cand(`syn-${i}`, 50))]);
    expect((await adviseProductMatch(boundary)).candidateId).toBe("syn-top");
    // Integer extremes of the fuzzy range are valid.
    expect((await adviseProductMatch(review([cand("syn-sku-001", 99), cand("syn-sku-002", 0)]))).reason).toBe("disabled");
  });

  test("strictly validates options without calling the provider", async () => {
    const { provider, payloads } = counting(confirmTop);
    const accessor = { ...enabled, provider };
    Object.defineProperty(accessor, "enabled", { enumerable: true, get: () => true });
    const invalid: unknown[] = [null, [], "on", accessor, { enabled: "true" }, { environment: "production" }, { ...enabled, provider: true },
      { ...enabled, provider, approved: true }, { ...enabled, provider, autoApprove: true }, { [Symbol("x")]: true },
      { handleMode: "sequential" }, { handleMode: "name" }];
    for (const timeoutMs of [0, -1, 1001, NaN, 1.5, "5"]) invalid.push({ ...enabled, provider, timeoutMs });
    // Legacy 0..1 thresholds (0.6, 0, 1) and anything off the integer scale are rejected.
    for (const minScore of [0.6, 0, 1, 49, 101, 60.5, NaN, Infinity, "60"]) invalid.push({ minScore });
    for (const ambiguityMargin of [0.05, -1, 101, 2.5, Infinity, "5"]) invalid.push({ ambiguityMargin });
    for (const maxCandidates of [0, MAX_REVIEW_AI_CANDIDATES + 1, 1.5, "3"]) invalid.push({ maxCandidates });
    for (const options of invalid) {
      expect(await adviseUnchecked(clear(), options)).toMatchObject({ decision: "abstain", candidateId: null, reason: "invalid_options" });
    }
    expect(payloads).toHaveLength(0);
    for (const options of [{ minScore: 50 }, { minScore: 100 }, { ambiguityMargin: 0 }, { ambiguityMargin: 100 }]) {
      expect((await adviseProductMatch(clear(), options)).reason).not.toBe("invalid_options");
    }
  });

  test("provider sees only opaque handles and coarse features, never names, IDs, units, categories or scores", async () => {
    const { provider, payloads } = counting(confirmTop);
    const input = review([cand("syn-sku-001", 95), cand("syn-sku-002", 70, "fuzzy", "synthetic-cat-b"), cand("syn-sku-003", 65), cand("syn-sku-004", 10)]);
    await adviseProductMatch(input, { ...enabled, provider });
    await adviseProductMatch(input, { ...enabled, provider });
    expect(payloads).toHaveLength(2);
    const forbidden = input.candidates.flatMap((c) => [c.id, c.name, c.unit, c.category, c.kind]);
    forbidden.push("syn-", "Synthetic", "score", "name", "unit", "cat-", "fuzzy");
    for (const payload of payloads) {
      expectOpaquePayload(payload);
      // Only candidates at or above minScore are sent; the score-10 candidate is withheld.
      expect(payload.candidates.map((c) => c.features)).toEqual([
        { similarity: "strong", sameCategory: true },
        { similarity: "weak", sameCategory: false },
        { similarity: "weak", sameCategory: true },
      ]);
      const serialized = JSON.stringify(payload);
      for (const value of forbidden) expect(serialized).not.toContain(value);
    }
    // Default random handles are unlinkable across calls.
    const [first, second] = payloads.map((p) => p.allowedCandidateIds);
    expect(first.some((handle) => second.includes(handle))).toBe(false);
  });

  test("strong band starts exactly at 85", async () => {
    const { provider, payloads } = counting(confirmTop);
    await adviseProductMatch(review([cand("syn-sku-001", 85), cand("syn-sku-002", 79)]), { ...enabled, provider });
    await adviseProductMatch(review([cand("syn-sku-001", 84), cand("syn-sku-002", 79)]), { ...enabled, provider });
    expect(payloads.map((p) => p.candidates.map((c) => c.features.similarity))).toEqual([["strong", "weak"], ["weak", "weak"]]);
  });

  test("deterministic handle mode is stable and encodes only rank position", async () => {
    const { provider, payloads } = counting(confirmTop);
    const options = { ...enabled, provider, handleMode: "deterministic" } as const;
    await adviseProductMatch(clear(), options);
    await adviseProductMatch(review([cand("syn-other-9", 99), cand("syn-other-8", 70)]), options);
    const expected = [`c_${"0".repeat(31)}1`, `c_${"0".repeat(31)}2`];
    expect(payloads.map((p) => p.allowedCandidateIds)).toEqual([expected, expected]);
  });

  test("provider agreement keeps the suggestion; null abstains; disagreement abstains", async () => {
    const agreed = await adviseProductMatch(clear(), { ...enabled, provider: confirmTop });
    expect(agreed).toEqual({
      decision: "suggested", candidateId: "syn-sku-001", reviewCandidateIds: ["syn-sku-001", "syn-sku-002", "syn-sku-003"],
      needsHumanReview: true, source: "provider", reason: "provider_agreed",
    });
    const abstained = await adviseProductMatch(clear(), { ...enabled, provider: () => ({ candidateId: null }) });
    expect(abstained).toMatchObject({ decision: "abstain", candidateId: null, source: "none", reason: "provider_abstained" });
    const disagreed = await adviseProductMatch(clear(), { ...enabled, provider: (input: ReviewAiCandidateInput) => ({ candidateId: input.candidates[1].id }) });
    expect(disagreed).toMatchObject({ decision: "abstain", candidateId: null, source: "none", reason: "provider_disagreed" });
    for (const output of [agreed, abstained, disagreed]) expectNeverApproves(output);
  });

  test("malformed, out-of-allowlist and approval-bearing responses fall back to local ranking", async () => {
    const responses: unknown[] = [
      undefined, null, [], {}, { candidateId: 1 }, { candidateId: `c_${"f".repeat(32)}` }, { candidateId: "syn-sku-001" },
      { candidateIds: ["syn-sku-001"] }, Object.create({ candidateId: null }),
    ];
    for (const response of responses) {
      expect(await adviseProductMatch(clear(), { ...enabled, provider: () => response })).toMatchObject({
        decision: "suggested", candidateId: "syn-sku-001", source: "local_ranking", reason: "invalid_result",
      });
    }
    for (const extra of [{ approved: true }, { needsHumanReview: false }, { explanation: "synthetic" }]) {
      const output = await adviseProductMatch(clear(), { ...enabled, provider: (input: ReviewAiCandidateInput) => ({ ...confirmTop(input), ...extra }) });
      expect(output).toMatchObject({ source: "local_ranking", reason: "invalid_result" });
      expectNeverApproves(output);
    }
  });

  test("throws, rejections and timeouts fall back to local ranking without leaking errors", async () => {
    for (const provider of [
      () => { throw new Error("synthetic error detail"); },
      () => Promise.reject(new Error("synthetic error detail")),
      () => new Promise<never>(() => {}),
      () => new Promise((resolve) => setTimeout(() => resolve({ candidateId: null }), 30)),
    ]) {
      const output = await adviseProductMatch(clear(), { ...enabled, provider, timeoutMs: 5 });
      expect(output).toEqual({
        decision: "suggested", candidateId: "syn-sku-001", reviewCandidateIds: ["syn-sku-001", "syn-sku-002", "syn-sku-003"],
        needsHumanReview: true, source: "local_ranking", reason: "provider_error",
      });
      expect(JSON.stringify(output)).not.toContain("synthetic error detail");
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  });

  test("candidate limits bound both review list and provider payload", async () => {
    const many = review([
      cand("syn-top", 99),
      ...Array.from({ length: MAX_PRODUCT_WORD_CANDIDATES - 1 }, (_, i) => cand(`syn-${String(i).padStart(2, "0")}`, 90 - i)),
    ]);
    const { provider, payloads } = counting(confirmTop);
    const byDefault = await adviseProductMatch(many, { ...enabled, provider });
    expect(byDefault.reviewCandidateIds).toHaveLength(DEFAULT_MAX_ADVICE_CANDIDATES);
    expect(payloads[0].candidates).toHaveLength(DEFAULT_MAX_ADVICE_CANDIDATES);
    const limited = await adviseProductMatch(many, { ...enabled, provider, maxCandidates: 3 });
    expect(limited.reviewCandidateIds).toEqual(["syn-top", "syn-00", "syn-01"]);
    expect(payloads[1].candidates).toHaveLength(3);
    await adviseProductMatch(many, { ...enabled, provider, maxCandidates: MAX_REVIEW_AI_CANDIDATES });
    expect(payloads[2].candidates).toHaveLength(Math.min(MAX_REVIEW_AI_CANDIDATES, MAX_PRODUCT_WORD_CANDIDATES));
    expect(limited.candidateId).toBe("syn-top");
  });

  test("never mutates caller input or options and is order-independent", async () => {
    const input = deepFreeze(clear());
    const { provider } = counting(confirmTop);
    const options = deepFreeze({ ...enabled, provider, maxCandidates: 4 });
    const before = JSON.stringify(input);
    const output = await adviseProductMatch(input, options);
    expect(output.reason).toBe("provider_agreed");
    expect(JSON.stringify(input)).toBe(before);
    const mutable = clear();
    const snapshot = JSON.stringify(mutable);
    await adviseProductMatch(mutable, { ...enabled, provider });
    expect(JSON.stringify(mutable)).toBe(snapshot);
    const reversed = review([...clear().candidates].reverse());
    expect(await adviseProductMatch(reversed)).toEqual(await adviseProductMatch(clear()));
  });
});

// ---------------------------------------------------------------------------
// End-to-end with the real rankProductWords. Every name, unit, category and ID is
// made up for testing ("สมมุติ" = hypothetical); none is a real product or market record.
// ---------------------------------------------------------------------------
const NBSP = String.fromCharCode(0xa0);
const ZWSP = String.fromCharCode(0x200b);
const E2E_CATALOG: readonly MatchingCatalogEntry[] = deepFreeze([
  { id: "syn-e2e-01", name: "ผลสมมุติดาวเหนือ เกรด A", unit: "กก.", category: "ผลไม้สมมุติ", aliases: ["ดาวเหนือเอ"] },
  { id: "syn-e2e-02", name: "ผลสมมุติดาวเหนือ เกรด B", unit: "กก.", category: "ผลไม้สมมุติ" },
  { id: "syn-e2e-03", name: "ผลสมมุติดาวเหนือ เกรด A", unit: "ลัง", category: "ผลไม้สมมุติ" },
  { id: "syn-e2e-04", name: "ผักสมมุติฟ้าคราม", unit: "กก.", category: "ผักสมมุติ" },
  { id: "syn-e2e-05", name: "ผักสมมุติฟ้าใส", unit: "กก.", category: "ผักสมมุติ" },
  { id: "syn-e2e-06", name: "ผักสมมุติทะเลทราย", unit: "กก.", category: "ผักสมมุติ" },
]);
const rank = (name: string, unit = "กก.", catalog: readonly MatchingCatalogEntry[] = E2E_CATALOG, category?: string) =>
  rankProductWords(category === undefined ? { name, unit } : { name, unit, category }, catalog);
// One dropped vowel from syn-e2e-04: a clear fuzzy leader.
const TYPO = "ผักสมมุติฟ้าครม";

describe("end-to-end: real rankProductWords feeding advice", () => {
  test("exact name, approved alias and normalized spacing are exact_known and never call the provider", async () => {
    const { provider, payloads } = counting(confirmTop);
    const cases: [string, string, string][] = [
      ["ผลสมมุติดาวเหนือ เกรด A", "กก.", "syn-e2e-01"],
      ["ดาวเหนือเอ", "กก.", "syn-e2e-01"],
      [`  ผลสมมุติดาวเหนือ${NBSP} เกรด${ZWSP} A `, "กก.", "syn-e2e-01"],
      ["ผลสมมุติดาวเหนือ เกรด B", "กก.", "syn-e2e-02"],
      // Same name, other unit: resolves to the entry in that unit only.
      ["ผลสมมุติดาวเหนือ เกรด A", "ลัง", "syn-e2e-03"],
    ];
    for (const [name, unit, id] of cases) {
      const ranking = rank(name, unit);
      expect(ranking.status).toBe("exact");
      expect(ranking.candidates).toHaveLength(1);
      expect(ranking.candidates[0]).toMatchObject({ id, score: 100, unit });
      const output = await adviseProductMatch(ranking, { ...enabled, provider });
      expect(output).toEqual({
        decision: "exact_known", candidateId: id, reviewCandidateIds: [id], needsHumanReview: true, source: "local_exact", reason: "exact_known",
      });
      expectNeverApproves(output);
    }
    expect(payloads).toHaveLength(0);
  });

  test("a different grade never matches: competing grades tie and abstain", async () => {
    const { provider, payloads } = counting(confirmTop);
    const ranking = rank("ผลสมมุติดาวเหนือ เกรด C");
    expect(ranking.status).toBe("review");
    expect(ranking.candidates.every((c) => c.kind === "fuzzy" && c.score < 100)).toBe(true);
    const [first, second] = ranking.candidates;
    expect([first.id, second.id].sort()).toEqual(["syn-e2e-01", "syn-e2e-02"]);
    expect(first.score).toBe(second.score);
    const output = await adviseProductMatch(ranking, { ...enabled, provider });
    expect(output).toMatchObject({ decision: "abstain", candidateId: null, source: "none", reason: "ambiguous" });
    expect(output.reviewCandidateIds.slice(0, 2)).toEqual(["syn-e2e-01", "syn-e2e-02"]);
    expect(payloads).toHaveLength(0);
  });

  test("clear fuzzy leader is suggested for human review; AI stays off by default", async () => {
    const ranking = rank(TYPO);
    expect(ranking.status).toBe("review");
    expect(ranking.needsHumanReview).toBe(true);
    expect(ranking.candidates[0]).toMatchObject({ id: "syn-e2e-04", kind: "fuzzy" });
    expect(ranking.candidates[0].score).toBeGreaterThanOrEqual(STRONG_SIMILARITY_SCORE);
    expect(ranking.candidates[0].score).toBeLessThan(100);
    expect(ranking.candidates[0].score - ranking.candidates[1].score).toBeGreaterThanOrEqual(DEFAULT_AMBIGUITY_MARGIN);
    const output = await adviseProductMatch(ranking);
    expect(output).toMatchObject({ decision: "suggested", candidateId: "syn-e2e-04", source: "local_ranking", reason: "disabled" });
    expect(output.reviewCandidateIds[0]).toBe("syn-e2e-04");
    expectNeverApproves(output);
  });

  test("synthetic provider gets only opaque handles and coarse bands; agreement keeps human review", async () => {
    const { provider, payloads } = counting((input) => ({ candidateId: input.candidates.find((c) => c.features.similarity === "strong")?.id ?? null }));
    const output = await adviseProductMatch(rank(TYPO), { ...enabled, provider, timeoutMs: 50 });
    expect(output).toMatchObject({ decision: "suggested", candidateId: "syn-e2e-04", source: "provider", reason: "provider_agreed" });
    expectNeverApproves(output);
    expect(payloads).toHaveLength(1);
    const payload = payloads[0];
    expectOpaquePayload(payload);
    expect(payload.candidates[0].features).toEqual({ similarity: "strong", sameCategory: true });
    const serialized = JSON.stringify(payload);
    for (const item of E2E_CATALOG) {
      for (const value of [item.id, item.name, item.unit, item.category, ...(item.aliases ?? [])]) expect(serialized).not.toContain(value);
    }
  });

  test("provider disagreement or abstention abstains; timeout falls back to the local suggestion", async () => {
    const disagree = counting((input) => ({ candidateId: input.candidates.find((c) => c.features.similarity === "weak")?.id ?? null }));
    const disagreed = await adviseProductMatch(rank(TYPO), { ...enabled, provider: disagree.provider });
    expect(disagree.payloads).toHaveLength(1);
    expect(disagree.payloads[0].candidates.length).toBeGreaterThanOrEqual(2);
    expect(disagreed).toMatchObject({ decision: "abstain", candidateId: null, source: "none", reason: "provider_disagreed" });
    expect(disagreed.reviewCandidateIds[0]).toBe("syn-e2e-04");

    const abstained = await adviseProductMatch(rank(TYPO), { ...enabled, provider: () => ({ candidateId: null }) });
    expect(abstained).toMatchObject({ decision: "abstain", candidateId: null, reason: "provider_abstained" });

    const timedOut = await adviseProductMatch(rank(TYPO), { ...enabled, provider: () => new Promise<never>(() => {}), timeoutMs: 5 });
    expect(timedOut).toMatchObject({ decision: "suggested", candidateId: "syn-e2e-04", source: "local_ranking", reason: "provider_error" });
    for (const output of [disagreed, abstained, timedOut]) expectNeverApproves(output);
  });

  test("duplicate names, spacing look-alikes and cross-category names abstain without AI", async () => {
    const { provider, payloads } = counting(confirmTop);
    const duplicate = [...E2E_CATALOG, { id: "syn-e2e-07", name: "ผักสมมุติฟ้าคราม", unit: "กก.", category: "ผักสมมุติ" }];
    const lookAlike = [...E2E_CATALOG, { id: "syn-e2e-08", name: "ผักสมมุติ ฟ้าคราม", unit: "กก.", category: "ผักสมมุติ" }];
    const crossCategory = [...E2E_CATALOG, { id: "syn-e2e-09", name: "ผักสมมุติฟ้าคราม", unit: "กก.", category: "ของฝากสมมุติ" }];
    for (const catalog of [duplicate, lookAlike, crossCategory]) {
      const ranking = rank("ผักสมมุติฟ้าคราม", "กก.", catalog);
      expect(ranking.status).toBe("review");
      const output = await adviseProductMatch(ranking, { ...enabled, provider });
      expect(output).toMatchObject({ decision: "abstain", candidateId: null, source: "none", reason: "ambiguous" });
      expect(output.reviewCandidateIds).toContain("syn-e2e-04");
    }
    expect(payloads).toHaveLength(0);
    // Supplying the category disambiguates to a unique exact match.
    const scoped = rank("ผักสมมุติฟ้าคราม", "กก.", crossCategory, "ของฝากสมมุติ");
    expect(await adviseProductMatch(scoped, { ...enabled, provider })).toMatchObject({ decision: "exact_known", candidateId: "syn-e2e-09" });
    expect(payloads).toHaveLength(0);
  });

  test("unrelated names, unknown units and invalid queries abstain as no_match", async () => {
    const { provider, payloads } = counting(confirmTop);
    const rankings = [
      rank("ซซซซ"),
      rank("ผักสมมุติฟ้าคราม", "หวี"),
      rank("ผักสมมุติฟ้าคราม", "กก"), // "กก" is not "กก."
      rank("   "),
      rankProductWords({ name: "ผักสมมุติฟ้าคราม" } as unknown as { name: string; unit: string }, E2E_CATALOG),
      rankProductWords({ name: "ผักสมมุติฟ้าคราม", unit: "กก." }, null as unknown as MatchingCatalogEntry[]),
    ];
    for (const ranking of rankings) {
      expect(ranking).toEqual({ status: "no_match", candidates: [], needsHumanReview: true });
      const output = await adviseProductMatch(ranking, { ...enabled, provider });
      expect(output).toMatchObject({ decision: "abstain", candidateId: null, reviewCandidateIds: [], reason: "no_match" });
    }
    expect(payloads).toHaveLength(0);
  });

  test("a real ranking rescaled to 0..1 or paired with 0..1 thresholds is rejected, not reinterpreted", async () => {
    const { provider, payloads } = counting(confirmTop);
    for (const ranking of [rank(TYPO), rank("ผลสมมุติดาวเหนือ เกรด A")]) {
      const legacy = { ...ranking, candidates: ranking.candidates.map((c) => ({ ...c, score: c.score / 100 })) };
      expect(await adviseUnchecked(legacy, { ...enabled, provider })).toMatchObject({ decision: "abstain", reason: "invalid_input" });
    }
    for (const options of [{ minScore: 0.6 }, { ambiguityMargin: 0.05 }, { minScore: 1 }]) {
      expect(await adviseUnchecked(rank(TYPO), options)).toMatchObject({ decision: "abstain", reason: "invalid_options" });
    }
    expect(payloads).toHaveLength(0);
  });

  test("does not mutate the frozen catalog or ranking", async () => {
    const before = JSON.stringify(E2E_CATALOG);
    const ranking = rank(TYPO);
    const snapshot = JSON.stringify(ranking);
    await adviseProductMatch(ranking, { ...enabled, provider: confirmTop });
    expect(JSON.stringify(ranking)).toBe(snapshot);
    expect(JSON.stringify(E2E_CATALOG)).toBe(before);
  });
});

import { describe, expect, test } from "bun:test";
import {
  APPROVED_PRODUCT_ALIASES,
  PRODUCT_NAME_WARNING_KIND,
  gateSpellingAutoCorrection,
  lookupApprovedProductAlias,
  reviewProductName,
  type ProductNameCandidate,
  type ProductNameResolution,
  type SpellingAutoCorrection,
  type SpellingAutoCorrectionDecision,
  type SpellingCorrectionEvidence,
  type SpellingCorrectionRefusal,
  type SpellingCorrectionRefusalReason,
  type ProductNameReview,
  type ProductNameWarning,
  type ProductNameWarningKind,
  type ProductNameWarningReason,
} from "./product-name-review";
import type { ProductMatchAdviceOptions } from "./product-matching-advice";
import type { MatchingCatalogEntry, MatchingQuery } from "./product-word-matching";
import type { ReviewAiCandidateInput } from "./review-ai-candidate";

// The only non-synthetic strings here are user-approved product names
// (ส้มโอเซียบ/ส้มโอเซียน -> ส้มโอเชี่ยน, ฝรัง -> ฝรั่ง, แอปเปิัลเขียว -> แอปเปิ้ลเขียว,
// แคนตาลุป -> แคนตาลูป), one unapproved neighbouring spelling and a few product words used
// as never-map guardrails: product vocabulary, not transaction records. Every ID, category
// and other name is a synthetic placeholder. No network, LINE, AI API or database.
const cp = (...codes: number[]) => String.fromCodePoint(...codes);
const NBSP = cp(0xa0);
// Spelled as code points so the approved spellings are unambiguous in review.
const SIAB = cp(0x0e2a, 0x0e49, 0x0e21, 0x0e42, 0x0e2d, 0x0e40, 0x0e0b, 0x0e35, 0x0e22, 0x0e1a); // ส้มโอเซียบ (approved)
const SIAN = cp(0x0e2a, 0x0e49, 0x0e21, 0x0e42, 0x0e2d, 0x0e40, 0x0e0b, 0x0e35, 0x0e22, 0x0e19); // ส้มโอเซียน (approved)
const CHIAN = cp(0x0e2a, 0x0e49, 0x0e21, 0x0e42, 0x0e2d, 0x0e40, 0x0e0a, 0x0e35, 0x0e48, 0x0e22, 0x0e19); // ส้มโอเชี่ยน
// Additional spelling explicitly approved on 2026-11-30.
const SIAN_TONE = cp(0x0e2a, 0x0e49, 0x0e21, 0x0e42, 0x0e2d, 0x0e40, 0x0e0b, 0x0e35, 0x0e48, 0x0e22, 0x0e19); // ส้มโอเซี่ยน
// Further user-approved spelling fixes (alias, canonical), spelled as code points.
const FARANG_TYPO = cp(0x0e1d, 0x0e23, 0x0e31, 0x0e07); // ฝรัง (approved)
const FARANG = cp(0x0e1d, 0x0e23, 0x0e31, 0x0e48, 0x0e07); // ฝรั่ง
const APPLE_TYPO = cp(0x0e41, 0x0e2d, 0x0e1b, 0x0e40, 0x0e1b, 0x0e34, 0x0e31, 0x0e25, 0x0e40, 0x0e02, 0x0e35, 0x0e22, 0x0e27); // แอปเปิัลเขียว (approved)
const APPLE = cp(0x0e41, 0x0e2d, 0x0e1b, 0x0e40, 0x0e1b, 0x0e34, 0x0e49, 0x0e25, 0x0e40, 0x0e02, 0x0e35, 0x0e22, 0x0e27); // แอปเปิ้ลเขียว
const MELON_TYPO = cp(0x0e41, 0x0e04, 0x0e19, 0x0e15, 0x0e32, 0x0e25, 0x0e38, 0x0e1b); // แคนตาลุป (approved)
const MELON = cp(0x0e41, 0x0e04, 0x0e19, 0x0e15, 0x0e32, 0x0e25, 0x0e39, 0x0e1b); // แคนตาลูป
const UNAPPROVED_NEIGHBOR = "ส้มโอเชี่บน";
const FRUIT_ALIASES: readonly (readonly [string, string])[] = [[FARANG_TYPO, FARANG], [APPLE_TYPO, APPLE], [MELON_TYPO, MELON], [SIAN_TONE, CHIAN], ["องุ่นคืมสัน","องุ่นคิมสัน"], ["เซียนทัอ","เซียนท้อ"]];
// Inner-space look-alikes ("ส้มโอ" + space + rest); not equal after normalization.
const spaced = (name: string) => `${name.slice(0, 5)} ${name.slice(5)}`;
const SIAB_SPACED = spaced(SIAB);
const CHIAN_SPACED = spaced(CHIAN);
const THAI = /[฀-๿]/;

const CAT = "หมวดผลไม้สมมติ";
const CAT_B = "หมวดของฝากสมมติ";
const entry = (id: string, name: string, unit = "กก.", category = CAT, aliases?: readonly string[]): MatchingCatalogEntry =>
  (aliases ? { id, name, unit, category, aliases } : { id, name, unit, category });
const query = (name: string, unit = "กก.", category?: string): MatchingQuery =>
  (category === undefined ? { name, unit } : { name, unit, category });

const CHIAN_ENTRY = entry("syn-p-chian", CHIAN);
const THONGDEE = entry("syn-p-thongdee", "ส้มโอ ทองดี");
const KHAO = entry("syn-p-khao", "ส้มโอ ขาวน้ำผึ้ง");
const GENERIC = entry("syn-p-generic", "ส้มโอ");
const WITH_CHIAN = [THONGDEE, CHIAN_ENTRY, KHAO, GENERIC];
const WITHOUT_CHIAN = [THONGDEE, KHAO, GENERIC];

const WARNING_KEYS = ["candidate", "canonicalName", "kind", "messageTh", "needsHumanReview", "originalName", "reason", "reviewCandidates", "status"];
const RESOLUTION_KEYS = ["candidate", "canonicalName", "needsHumanReview", "originalName", "resolution", "status"];
const CANDIDATE_KEYS = ["category", "id", "name", "unit"];

/** Enabled synthetic provider that records calls; local outcomes must never reach it. */
function counting(respond: (input: ReviewAiCandidateInput) => unknown = () => ({ candidateId: null })) {
  const calls: ReviewAiCandidateInput[] = [];
  const options: ProductMatchAdviceOptions = {
    enabled: true, environment: "synthetic", provider: (input) => { calls.push(input); return respond(input); },
  };
  return { options, calls };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    const target: object = value;
    for (const key of Reflect.ownKeys(target)) deepFreeze(Reflect.get(target, key));
    Object.freeze(target);
  }
  return value;
}

const review = (q: unknown, catalog: unknown, options?: ProductMatchAdviceOptions) =>
  reviewProductName(q as MatchingQuery, catalog as readonly MatchingCatalogEntry[], options);

function expectCandidateShape(candidate: unknown) {
  expect(Object.keys(candidate as object).sort()).toEqual(CANDIDATE_KEYS);
  expect(Object.isFrozen(candidate)).toBe(true);
}

function expectResolved(result: ProductNameReview, resolution: ProductNameResolution["resolution"], id: string): ProductNameResolution {
  if (result.status !== "resolved") throw new Error(`expected resolution, got ${result.reason}`);
  expect(Object.keys(result).sort()).toEqual(RESOLUTION_KEYS);
  expect(result.resolution).toBe(resolution);
  expect(result.candidate.id).toBe(id);
  expect(result.needsHumanReview).toBe(false);
  expectCandidateShape(result.candidate);
  expect(Object.isFrozen(result)).toBe(true);
  return result;
}

function expectWarning(result: ProductNameReview, kind: ProductNameWarningKind, reason: ProductNameWarningReason): ProductNameWarning {
  if (result.status !== "warning") throw new Error(`expected warning, got ${result.resolution}`);
  expect(Object.keys(result).sort()).toEqual(WARNING_KEYS);
  expect(result.reason).toBe(reason);
  expect(result.kind).toBe(kind);
  expect(PRODUCT_NAME_WARNING_KIND[result.reason]).toBe(result.kind);
  expect(result.needsHumanReview).toBe(true);
  // Only a suggestion carries a candidate, and it must be one of the review candidates.
  expect(result.candidate !== null).toBe(kind === "suggested_candidate");
  if (result.candidate !== null) {
    expectCandidateShape(result.candidate);
    expect(result.reviewCandidates.map((c) => c.id)).toContain(result.candidate.id);
  }
  for (const candidate of result.reviewCandidates) expectCandidateShape(candidate);
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.reviewCandidates)).toBe(true);
  expect(result.messageTh).toMatch(THAI);
  expect(result.messageTh).not.toMatch(/undefined|null|\[object/);
  return result;
}

const ids = (result: ProductNameWarning) => result.reviewCandidates.map((candidate) => candidate.id);

describe("approved alias registry", () => {
  test("contains exactly the user-approved spellings, NFC and frozen", () => {
    expect(SIAB).toBe("ส้มโอเซียบ");
    expect(SIAN).toBe("ส้มโอเซียน");
    expect(CHIAN).toBe("ส้มโอเชี่ยน");
    expect(SIAN_TONE).toBe("ส้มโอเซี่ยน");
    expect([FARANG_TYPO, FARANG, APPLE_TYPO, APPLE, MELON_TYPO, MELON])
      .toEqual(["ฝรัง", "ฝรั่ง", "แอปเปิัลเขียว", "แอปเปิ้ลเขียว", "แคนตาลุป", "แคนตาลูป"]);
    expect(APPROVED_PRODUCT_ALIASES).toEqual([
      { alias: SIAB, canonicalName: CHIAN },
      { alias: SIAN, canonicalName: CHIAN },
      { alias: FARANG_TYPO, canonicalName: FARANG },
      { alias: APPLE_TYPO, canonicalName: APPLE },
      { alias: MELON_TYPO, canonicalName: MELON },
      { alias: SIAN_TONE, canonicalName: CHIAN },
      { alias: "องุ่นคืมสัน", canonicalName: "องุ่นคิมสัน" },
      { alias: "เซียนทัอ", canonicalName: "เซียนท้อ" },
    ]);
    for (const value of [APPROVED_PRODUCT_ALIASES, ...APPROVED_PRODUCT_ALIASES]) expect(Object.isFrozen(value)).toBe(true);
    for (const text of [SIAB, SIAN, CHIAN, FARANG_TYPO, FARANG, APPLE_TYPO, APPLE, MELON_TYPO, MELON]) expect(text).toBe(text.normalize("NFC"));
    expect(Object.isFrozen(PRODUCT_NAME_WARNING_KIND)).toBe(true);
  });

  test("lookup is exact after ranker normalization only; neighbouring spellings are not inferred", () => {
    expect(lookupApprovedProductAlias(SIAB)).toBe(CHIAN);
    expect(lookupApprovedProductAlias(`  ${SIAB}${NBSP}`)).toBe(CHIAN);
    expect(lookupApprovedProductAlias(SIAN)).toBe(CHIAN);
    expect(lookupApprovedProductAlias(`${NBSP}${SIAN} `)).toBe(CHIAN);
    expect(SIAB_SPACED).toBe("ส้มโอ เซียบ");
    expect(CHIAN_SPACED).toBe("ส้มโอ เชี่ยน");
    for (const name of [UNAPPROVED_NEIGHBOR, CHIAN, SIAB_SPACED, spaced(SIAN), `${SIAB}ส`, `${SIAN}ส`, "ส้มโอ", "", "   ", null, undefined, 1, [SIAB], { name: SIAB }]) {
      expect(lookupApprovedProductAlias(name)).toBeNull();
    }
    for (const [alias, canonical] of FRUIT_ALIASES) {
      expect(lookupApprovedProductAlias(alias)).toBe(canonical);
      expect(lookupApprovedProductAlias(` ${alias}${NBSP}`)).toBe(canonical);
      // Exact only: the canonical itself, or the alias with a modifier/variety word, is not an alias.
      for (const name of [canonical, `${alias} ใหญ่`, `${alias}แดง`, `${alias}ถุง`]) expect(lookupApprovedProductAlias(name)).toBeNull();
    }
    // Guardrails: never-approved variety/package words are not registry aliases.
    for (const name of ["ฝรั่งแดง", "มะม่วงเบา", "สับปะรดถุง"]) expect(lookupApprovedProductAlias(name)).toBeNull();
  });
});

describe("approved alias resolution", () => {
  test("resolves to the unique same-unit canonical entry without calling the provider", async () => {
    const { options, calls } = counting();
    for (const catalog of [WITH_CHIAN, [...WITH_CHIAN].reverse()]) {
      const result = expectResolved(await review(query(SIAB), catalog, options), "approved_alias", "syn-p-chian");
      expect(result).toEqual({
        status: "resolved",
        resolution: "approved_alias",
        originalName: SIAB,
        canonicalName: CHIAN,
        candidate: { id: "syn-p-chian", name: CHIAN, unit: "กก.", category: CAT },
        needsHumanReview: false,
      });
    }
    // Original name is kept verbatim; matching used the normalized copy.
    expect((await review(query(` ${SIAB} `), WITH_CHIAN)).originalName).toBe(` ${SIAB} `);
    expect(calls).toHaveLength(0);
  });

  test("canonical entry that also lists the alias itself still resolves; category must match when given", async () => {
    const listed = [entry("syn-p-chian", CHIAN, "กก.", CAT, [SIAB]), THONGDEE];
    expectResolved(await review(query(SIAB), listed), "approved_alias", "syn-p-chian");
    expectResolved(await review(query(SIAB, "กก.", CAT), WITH_CHIAN), "approved_alias", "syn-p-chian");
    const otherCategory = expectWarning(await review(query(SIAB, "กก.", CAT_B), WITH_CHIAN), "no_candidate", "alias_canonical_absent");
    expect(ids(otherCategory)).toEqual([]);
  });

  test("canonical absent: warns, never falls back to generic pomelo or a spacing look-alike", async () => {
    const { options, calls } = counting(({ candidates }) => ({ candidateId: candidates[0].id }));
    for (const catalog of [WITHOUT_CHIAN, [...WITHOUT_CHIAN, entry("syn-p-spaced", CHIAN_SPACED)], []]) {
      const result = expectWarning(await review(query(SIAB), catalog, options), "no_candidate", "alias_canonical_absent");
      expect(result).toMatchObject({ originalName: SIAB, canonicalName: CHIAN, candidate: null });
      expect(ids(result)).toEqual([]);
      expect(result.messageTh).toBe(`"${SIAB}" หมายถึง "${CHIAN}" แต่ไม่พบในรายการสินค้า โปรดตรวจสอบ`);
    }
    expect(calls).toHaveLength(0);
  });

  test("duplicate canonical entries are a conflict regardless of order; category can disambiguate", async () => {
    const duplicates = [entry("syn-dup-2", CHIAN, "กก.", CAT_B), GENERIC, entry("syn-dup-1", CHIAN, "กก.", CAT)];
    for (const catalog of [duplicates, [...duplicates].reverse()]) {
      const result = expectWarning(await review(query(SIAB), catalog), "conflict", "alias_canonical_ambiguous");
      expect(ids(result)).toEqual(["syn-dup-1", "syn-dup-2"]);
      expect(result.canonicalName).toBe(CHIAN);
      expect(result.messageTh).toBe(`"${SIAB}" หมายถึง "${CHIAN}" แต่พบหลายรายการ โปรดเลือกรายการที่ถูกต้อง`);
    }
    expectResolved(await review(query(SIAB, "กก.", CAT), duplicates), "approved_alias", "syn-dup-1");
  });

  test("a separate entry carrying the alias text, a catalog alias collision or a spacing look-alike is a conflict", async () => {
    const cases: [MatchingCatalogEntry[], string[]][] = [
      [[CHIAN_ENTRY, entry("syn-p-siab", SIAB)], ["syn-p-chian", "syn-p-siab"]],
      [[CHIAN_ENTRY, entry("syn-p-other", "ส้มโอ ทองดี", "กก.", CAT, [SIAB])], ["syn-p-chian", "syn-p-other"]],
      [[CHIAN_ENTRY, entry("syn-p-other", "ส้มโอ ทองดี", "กก.", CAT, [CHIAN])], ["syn-p-chian", "syn-p-other"]],
      [[CHIAN_ENTRY, entry("syn-p-spaced", CHIAN_SPACED)], ["syn-p-chian", "syn-p-spaced"]],
      [[entry("syn-p-siab", SIAB)], ["syn-p-siab"]],
    ];
    for (const [catalog, expected] of cases) {
      const result = expectWarning(await review(query(SIAB), catalog), "conflict", "alias_canonical_ambiguous");
      expect(ids(result)).toEqual(expected);
    }
  });

  test("canonical only in another unit: warns with that entry for review, never paired across units", async () => {
    const catalog = [entry("syn-w-1", CHIAN, "ลูก"), GENERIC, THONGDEE];
    for (const unit of ["กก.", "กก"]) {
      const result = expectWarning(await review(query(SIAB, unit), catalog), "conflict", "alias_canonical_wrong_unit");
      expect(result.candidate).toBeNull();
      expect(ids(result)).toEqual(["syn-w-1"]);
      expect(result.messageTh).toBe(`"${SIAB}" หมายถึง "${CHIAN}" แต่ไม่มีหน่วย "${unit}" โปรดตรวจสอบหน่วย`);
    }
    expectResolved(await review(query(SIAB, "ลูก"), catalog), "approved_alias", "syn-w-1");
  });

  test("ส้มโอเซียน resolves only to the unique same-unit ส้มโอเชี่ยน, without the provider", async () => {
    const { options, calls } = counting(({ candidates }) => ({ candidateId: candidates[0].id }));
    for (const catalog of [WITH_CHIAN, [...WITH_CHIAN].reverse()]) {
      const result = expectResolved(await review(query(SIAN), catalog, options), "approved_alias", "syn-p-chian");
      expect(result).toEqual({
        status: "resolved",
        resolution: "approved_alias",
        originalName: SIAN,
        canonicalName: CHIAN,
        candidate: { id: "syn-p-chian", name: CHIAN, unit: "กก.", category: CAT },
        needsHumanReview: false,
      });
    }
    // Canonical absent: no generic pomelo fallback.
    for (const catalog of [WITHOUT_CHIAN, [GENERIC]]) {
      const absent = expectWarning(await review(query(SIAN), catalog, options), "no_candidate", "alias_canonical_absent");
      expect(absent).toMatchObject({ originalName: SIAN, canonicalName: CHIAN, candidate: null });
      expect(ids(absent)).toEqual([]);
      expect(absent.messageTh).toBe(`"${SIAN}" หมายถึง "${CHIAN}" แต่ไม่พบในรายการสินค้า โปรดตรวจสอบ`);
    }
    // Canonical only in another unit: warning, never paired across units.
    const otherUnit = [entry("syn-w-1", CHIAN, "ลูก"), GENERIC];
    const wrongUnit = expectWarning(await review(query(SIAN), otherUnit, options), "conflict", "alias_canonical_wrong_unit");
    expect(ids(wrongUnit)).toEqual(["syn-w-1"]);
    expectResolved(await review(query(SIAN, "ลูก"), otherUnit, options), "approved_alias", "syn-w-1");
    // Duplicate canonical or a separate entry carrying the alias text: conflict, kept visible.
    const dupes = expectWarning(
      await review(query(SIAN), [entry("syn-dup-2", CHIAN, "กก.", CAT_B), entry("syn-dup-1", CHIAN)], options),
      "conflict", "alias_canonical_ambiguous",
    );
    expect(ids(dupes)).toEqual(["syn-dup-1", "syn-dup-2"]);
    const collision = expectWarning(await review(query(SIAN), [CHIAN_ENTRY, entry("syn-p-sian", SIAN)], options), "conflict", "alias_canonical_ambiguous");
    expect(ids(collision)).toEqual(["syn-p-chian", "syn-p-sian"]);
    expect(calls).toHaveLength(0);
  });

  test("non-approved neighbouring spellings are only fuzzy suggestions for human review", async () => {
    for (const name of [UNAPPROVED_NEIGHBOR, SIAB_SPACED]) {
      const result = expectWarning(await review(query(name), WITH_CHIAN), "suggested_candidate", "fuzzy_review");
      expect(result.canonicalName).toBeNull();
      expect(result.candidate?.id).toBe("syn-p-chian");
      expect(result.messageTh).toBe(`"${name}" อาจเป็น "${CHIAN}" (กก.) โปรดยืนยัน`);
    }
    // Without the canonical entry, a non-approved spelling does not latch onto generic pomelo.
    const weak = expectWarning(await review(query(UNAPPROVED_NEIGHBOR), [GENERIC]), "no_candidate", "unknown_name");
    expect(weak.candidate).toBeNull();
    expect(ids(weak)).toEqual([]);
  });

  test("ฝรัง, แอปเปิัลเขียว and แคนตาลุป resolve only to their unique same-unit canonical entry", async () => {
    const { options, calls } = counting(({ candidates }) => ({ candidateId: candidates[0].id }));
    for (const [alias, canonical] of FRUIT_ALIASES) {
      const target = entry("syn-f-canonical", canonical);
      const sized = entry("syn-f-sized", `${canonical} ใหญ่`);
      for (const catalog of [[sized, target], [target, sized]]) {
        const result = expectResolved(await review(query(alias), catalog, options), "approved_alias", "syn-f-canonical");
        expect(result).toEqual({
          status: "resolved",
          resolution: "approved_alias",
          originalName: alias,
          canonicalName: canonical,
          candidate: { id: "syn-f-canonical", name: canonical, unit: "กก.", category: CAT },
          needsHumanReview: false,
        });
      }
      // Category must match when given.
      expectWarning(await review(query(alias, "กก.", CAT_B), [sized, target], options), "no_candidate", "alias_canonical_absent");
      // Canonical absent: warns, never falls back to a modified variant of it.
      const absent = expectWarning(await review(query(alias), [sized], options), "no_candidate", "alias_canonical_absent");
      expect(absent).toMatchObject({ originalName: alias, canonicalName: canonical, candidate: null });
      expect(ids(absent)).toEqual([]);
      expect(absent.messageTh).toBe(`"${alias}" หมายถึง "${canonical}" แต่ไม่พบในรายการสินค้า โปรดตรวจสอบ`);
      // Canonical only in another unit: warning, never paired across units.
      const otherUnit = [entry("syn-f-unit", canonical, "ลูก"), sized];
      const wrongUnit = expectWarning(await review(query(alias), otherUnit, options), "conflict", "alias_canonical_wrong_unit");
      expect(ids(wrongUnit)).toEqual(["syn-f-unit"]);
      expectResolved(await review(query(alias, "ลูก"), otherUnit, options), "approved_alias", "syn-f-unit");
      // Duplicate canonical or a separate entry carrying the alias text: conflict, kept visible.
      const dupes = expectWarning(
        await review(query(alias), [entry("syn-dup-2", canonical, "กก.", CAT_B), entry("syn-dup-1", canonical)], options),
        "conflict", "alias_canonical_ambiguous",
      );
      expect(ids(dupes)).toEqual(["syn-dup-1", "syn-dup-2"]);
      const collision = expectWarning(await review(query(alias), [target, entry("syn-f-typo", alias)], options), "conflict", "alias_canonical_ambiguous");
      expect(ids(collision)).toEqual(["syn-f-canonical", "syn-f-typo"]);
    }
    expect(calls).toHaveLength(0);
    // Modifiers are preserved: alias + size word is not the approved alias and never resolves.
    for (const [alias, canonical] of FRUIT_ALIASES) {
      const result = await review(query(`${alias} ใหญ่`), [entry("syn-f-canonical", canonical)]);
      expect(result.status).toBe("warning");
      expect(result.needsHumanReview).toBe(true);
    }
  });

  test("variety and package words never resolve to a different product, even with AI agreement", async () => {
    const catalog = [entry("syn-g-1", FARANG), entry("syn-m-1", "มะม่วงฟ้าลั่น"), entry("syn-pa-1", "สับปะรด")];
    const { options } = counting(({ candidates }) => ({ candidateId: candidates[0].id }));
    for (const name of ["ฝรั่งแดง", "มะม่วงเบา", "สับปะรดถุง"]) {
      for (const opts of [undefined, options]) {
        const result = await review(query(name), catalog, opts);
        expect(result.status).toBe("warning");
        expect(result.needsHumanReview).toBe(true);
        expect(result.canonicalName).toBeNull();
      }
    }
  });
});

describe("warnings for every other non-exact name", () => {
  test("exact canonical and catalog-listed aliases resolve locally", async () => {
    const { options, calls } = counting();
    expectResolved(await review(query(CHIAN), WITH_CHIAN, options), "exact", "syn-p-chian");
    const aliased = [entry("syn-x", "ส้มโอ ทองดี", "กก.", CAT, ["ส้มโอทองดี"]), KHAO];
    const result = expectResolved(await review(query("ส้มโอทองดี"), aliased, options), "catalog_alias", "syn-x");
    expect(result.canonicalName).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("unknown name: no candidate, nothing invented", async () => {
    const { options, calls } = counting();
    for (const catalog of [WITH_CHIAN, []]) {
      const result = expectWarning(await review(query("ทุเรียน"), catalog, options), "no_candidate", "unknown_name");
      expect(result).toMatchObject({ originalName: "ทุเรียน", canonicalName: null, candidate: null });
      expect(ids(result)).toEqual([]);
      expect(result.messageTh).toBe(`ไม่พบ "ทุเรียน" (กก.) ในรายการสินค้า โปรดตรวจสอบ`);
    }
    expect(calls).toHaveLength(0);
  });

  test("fuzzy name: suggested candidate for confirmation, never resolved", async () => {
    const result = expectWarning(await review(query("ส้มโอขาวน้ำผึ้ง"), WITH_CHIAN), "suggested_candidate", "fuzzy_review");
    expect(result.candidate).toEqual({ id: "syn-p-khao", name: "ส้มโอ ขาวน้ำผึ้ง", unit: "กก.", category: CAT });
    expect(result.originalName).toBe("ส้มโอขาวน้ำผึ้ง");
    expect(result.messageTh).toBe(`"ส้มโอขาวน้ำผึ้ง" อาจเป็น "ส้มโอ ขาวน้ำผึ้ง" (กก.) โปรดยืนยัน`);
  });

  test("AI abstention keeps the review list but proposes no candidate", async () => {
    const { options, calls } = counting(() => ({ candidateId: null }));
    const result = expectWarning(await review(query("ส้มโอขาวน้ำผึ้ง"), WITH_CHIAN, options), "no_candidate", "ai_abstained");
    expect(calls).toHaveLength(1);
    expect(result.candidate).toBeNull();
    expect(ids(result)).toEqual(["syn-p-khao"]);
    expect(result.messageTh).toBe(`ยังระบุสินค้าของ "ส้มโอขาวน้ำผึ้ง" (กก.) ไม่ได้ โปรดตรวจสอบ`);
  });

  test("advice that cannot run (non-synthetic AI) warns with the local review list", async () => {
    const result = expectWarning(await review(query("ส้มโอขาวน้ำผึ้ง"), WITH_CHIAN, { enabled: true }), "no_candidate", "advice_unavailable");
    expect(ids(result)).toEqual(["syn-p-khao"]);
    expect(result.messageTh).toBe(`ยังจับคู่ "ส้มโอขาวน้ำผึ้ง" (กก.) ไม่ได้ โปรดตรวจสอบ`);
  });

  test("duplicate exact names and tied fuzzy names are conflicts", async () => {
    const duplicate = expectWarning(
      await review(query("ส้มโอ ทองดี"), [entry("syn-d-2", "ส้มโอ ทองดี", "กก.", CAT_B), entry("syn-d-1", "ส้มโอ ทองดี"), KHAO]),
      "conflict", "ambiguous_name",
    );
    expect(ids(duplicate).slice(0, 2)).toEqual(["syn-d-1", "syn-d-2"]);
    expect(duplicate.messageTh).toBe(`"ส้มโอ ทองดี" ตรงกับสินค้าหลายรายการ โปรดเลือกรายการที่ถูกต้อง`);

    const tied = expectWarning(
      await review(query("ส้มเขียวหวาน เบอร์ 1"), [entry("syn-s-5", "ส้มเขียวหวาน เบอร์ 5"), entry("syn-s-3", "ส้มเขียวหวาน เบอร์ 3")]),
      "conflict", "ambiguous_fuzzy",
    );
    expect(ids(tied)).toEqual(["syn-s-3", "syn-s-5"]);
    expect(tied.messageTh).toBe(`"ส้มเขียวหวาน เบอร์ 1" ใกล้เคียงสินค้าหลายรายการ โปรดเลือกรายการที่ถูกต้อง`);
  });

  test("incompatible unit: the name exists only in other units", async () => {
    const { options, calls } = counting();
    const result = expectWarning(await review(query("ส้มโอ ทองดี", "ลูก"), WITH_CHIAN, options), "conflict", "incompatible_unit");
    expect(result.candidate).toBeNull();
    expect(ids(result)).toEqual(["syn-p-thongdee"]);
    expect(result.messageTh).toBe(`พบ "ส้มโอ ทองดี" แต่ไม่มีหน่วย "ลูก" โปรดตรวจสอบหน่วย`);
    expect(calls).toHaveLength(0);
  });

  test("invalid query or catalog warns and keeps the original name when it is a bounded string", async () => {
    const throwing = { unit: "กก." };
    Object.defineProperty(throwing, "name", { enumerable: true, get() { throw new Error("synthetic getter"); } });
    const cases: [unknown, string | null][] = [
      [query(""), ""], [query(SIAB, ""), SIAB], [{ name: 5, unit: "กก." }, null], [null, null], [throwing, null],
      [{ name: SIAB, unit: "กก.", category: "" }, SIAB],
    ];
    for (const [q, originalName] of cases) {
      const result = expectWarning(await review(q, WITH_CHIAN), "no_candidate", "invalid_input");
      expect(result.originalName).toBe(originalName);
      expect(result.messageTh).toBe("ข้อมูลชื่อหรือหน่วยสินค้าไม่ถูกต้อง โปรดตรวจสอบ");
    }
    for (const catalog of [null, [CHIAN_ENTRY, { ...THONGDEE, id: "syn-p-chian" }], [CHIAN_ENTRY, { id: "syn-bad", name: CHIAN }]]) {
      const result = expectWarning(await review(query(SIAB), catalog), "no_candidate", "invalid_catalog");
      expect(result.originalName).toBe(SIAB);
      expect(result.messageTh).toBe(`รายการสินค้าไม่ถูกต้อง ยังจับคู่ "${SIAB}" ไม่ได้`);
    }
  });

  test("candidates only ever come from the supplied catalog, and inputs are not mutated", async () => {
    const catalog = deepFreeze([...WITH_CHIAN.map((e) => ({ ...e })), entry("syn-w-1", CHIAN, "ลูก")]);
    const known = new Set(catalog.map((e) => e.id));
    const before = JSON.stringify(catalog);
    for (const name of [SIAB, SIAN, CHIAN, "ทุเรียน", "ส้มโอขาวน้ำผึ้ง", "ส้มโอ ทองดี"]) {
      for (const unit of ["กก.", "ลูก", "หวี"]) {
        const result = await review(deepFreeze(query(name, unit)), catalog);
        const found = result.status === "resolved" ? [result.candidate] : [...result.reviewCandidates, ...(result.candidate ? [result.candidate] : [])];
        for (const candidate of found) expect(known.has(candidate.id)).toBe(true);
      }
    }
    expect(JSON.stringify(catalog)).toBe(before);
  });
});

describe("spelling auto-correction gate (identity only)", () => {
  const CORRECTION_KEYS = ["candidate", "correctedName", "evidence", "messageTh", "needsHumanReview", "originalName", "scope", "status"];
  const REFUSAL_KEYS = ["messageTh", "needsHumanReview", "originalName", "proposal", "proposedMapping", "reason", "reviewCandidates", "reviewReason", "scope", "status"];
  const asProposal = (e: MatchingCatalogEntry): ProductNameCandidate => ({ id: e.id, name: e.name, unit: e.unit, category: e.category });
  const gate = (q: unknown, catalog: unknown, proposal: unknown) =>
    gateSpellingAutoCorrection(q as MatchingQuery, catalog as readonly MatchingCatalogEntry[], proposal as ProductNameCandidate);

  function expectCorrected(d: SpellingAutoCorrectionDecision, evidence: SpellingCorrectionEvidence, id: string): SpellingAutoCorrection {
    expect(d instanceof Promise).toBe(false);
    if (d.status !== "corrected") throw new Error(`expected correction, got ${d.reason}`);
    expect(Object.keys(d).sort()).toEqual(CORRECTION_KEYS);
    expect(d).toMatchObject({ evidence, scope: "product_identity_only", needsHumanReview: false });
    expect(d.candidate.id).toBe(id);
    expect(d.correctedName).toBe(d.candidate.name);
    expectCandidateShape(d.candidate);
    expect(Object.isFrozen(d)).toBe(true);
    expect(d.messageTh).toMatch(THAI);
    return d;
  }

  function expectRefused(d: SpellingAutoCorrectionDecision, reason: SpellingCorrectionRefusalReason): SpellingCorrectionRefusal {
    expect(d instanceof Promise).toBe(false);
    if (d.status !== "not_corrected") throw new Error(`expected refusal, got ${d.evidence}`);
    expect(Object.keys(d).sort()).toEqual(REFUSAL_KEYS);
    expect(d).toMatchObject({ reason, scope: "product_identity_only", needsHumanReview: true });
    if (reason !== "no_authoritative_evidence") expect(d.proposedMapping).toBeNull();
    if (d.proposal !== null) expectCandidateShape(d.proposal);
    for (const candidate of d.reviewCandidates) expectCandidateShape(candidate);
    expect(Object.isFrozen(d)).toBe(true);
    expect(Object.isFrozen(d.reviewCandidates)).toBe(true);
    expect(d.messageTh).toMatch(THAI);
    expect(d.messageTh).not.toMatch(/undefined|null|\[object/);
    return d;
  }

  test("approved spellings auto-correct to the unique same-unit canonical entry (ส้มโอเซียน and ส้มโอเซียบ)", () => {
    for (const name of [SIAN, SIAB]) {
      for (const catalog of [WITH_CHIAN, [...WITH_CHIAN].reverse()]) {
        const d = expectCorrected(gate(query(name), catalog, asProposal(CHIAN_ENTRY)), "approved_spelling_mapping", "syn-p-chian");
        expect(d).toEqual({
          status: "corrected",
          evidence: "approved_spelling_mapping",
          originalName: name,
          correctedName: CHIAN,
          candidate: { id: "syn-p-chian", name: CHIAN, unit: "กก.", category: CAT },
          scope: "product_identity_only",
          needsHumanReview: false,
          messageTh: `แก้ "${name}" เป็น "${CHIAN}" (กก.) อัตโนมัติตามคำสะกดที่อนุมัติแล้ว`,
        });
      }
    }
    expectCorrected(gate(query(SIAN, "ลูก"), [entry("syn-w-1", CHIAN, "ลูก"), GENERIC], asProposal(entry("syn-w-1", CHIAN, "ลูก"))),
      "approved_spelling_mapping", "syn-w-1");
  });

  test("ฝรัง, แอปเปิัลเขียว and แคนตาลุป auto-correct only to their canonical entry, keeping modifiers", () => {
    for (const [alias, canonical] of FRUIT_ALIASES) {
      const target = entry("syn-f-canonical", canonical);
      const sized = entry("syn-f-sized", `${canonical} ใหญ่`);
      const d = expectCorrected(gate(query(alias), [sized, target], asProposal(target)), "approved_spelling_mapping", "syn-f-canonical");
      expect(d.correctedName).toBe(canonical);
      expect(d.messageTh).toBe(`แก้ "${alias}" เป็น "${canonical}" (กก.) อัตโนมัติตามคำสะกดที่อนุมัติแล้ว`);
      // A size variant is never substituted, and absence of the canonical is not corrected.
      expectRefused(gate(query(alias), [sized, target], asProposal(sized)), "modifier_change");
      expectRefused(gate(query(alias), [sized], asProposal(sized)), "modifier_change");
      const other = entry("syn-f-other", "ผลไม้สมมติ");
      expectRefused(gate(query(alias), [other], asProposal(other)), "conflicts_with_approved_mapping");
      const unit = entry("syn-f-unit", canonical, "ลูก");
      expectRefused(gate(query(alias), [unit], asProposal(unit)), "unit_change");
    }
  });

  test("ฝรั่งแดง, มะม่วงเบา and สับปะรดถุง are never auto-corrected to ฝรั่ง, มะม่วงฟ้าลั่น or generic สับปะรด", () => {
    const guava = entry("syn-g-1", FARANG);
    const mango = entry("syn-m-1", "มะม่วงฟ้าลั่น");
    const pineapple = entry("syn-pa-1", "สับปะรด");
    const catalog = [guava, mango, pineapple];
    const claim = { score: 99, similarity: 0.99, confidence: 1, approved: true, needsHumanReview: false };
    for (const [name, wrong] of [["ฝรั่งแดง", guava], ["มะม่วงเบา", mango], ["สับปะรดถุง", pineapple]] as const) {
      for (const proposal of [asProposal(wrong), { ...asProposal(wrong), ...claim }]) {
        const d = expectRefused(gate(query(name), catalog, proposal), "no_authoritative_evidence");
        expect(d.proposal).toEqual(asProposal(wrong));
      }
    }
  });

  test("unique exact names and catalog-listed aliases are the only other authoritative evidence", () => {
    const exact = expectCorrected(gate(query(CHIAN), WITH_CHIAN, asProposal(CHIAN_ENTRY)), "exact_name", "syn-p-chian");
    expect(exact.messageTh).toBe(`"${CHIAN}" ตรงกับ "${CHIAN}" (กก.) ในรายการสินค้า`);
    const listed = entry("syn-x", "ส้มโอ ทองดี", "กก.", CAT, ["ส้มโอทองดี"]);
    const alias = expectCorrected(gate(query("ส้มโอทองดี"), [listed, KHAO], asProposal(listed)), "catalog_alias", "syn-x");
    expect(alias.messageTh).toBe(`แก้ "ส้มโอทองดี" เป็น "ส้มโอ ทองดี" (กก.) อัตโนมัติตามชื่อเรียกในรายการสินค้า`);
  });

  test("similarity score or model assertion never auto-corrects an unapproved neighboring spelling; it is only proposed for approval", async () => {
    const claimed = { ...asProposal(CHIAN_ENTRY), score: 99, similarity: 0.99, confidence: 1, approved: true, needsHumanReview: false };
    const d = expectRefused(gate(query(UNAPPROVED_NEIGHBOR), WITH_CHIAN, claimed), "no_authoritative_evidence");
    expect(d.proposal).toEqual(asProposal(CHIAN_ENTRY));
    expect(d.proposedMapping).toEqual({ alias: UNAPPROVED_NEIGHBOR, canonicalName: CHIAN });
    expect(Object.isFrozen(d.proposedMapping)).toBe(true);
    expect(d.reviewReason).toBeNull();
    expect(d.messageTh).toBe(`"${UNAPPROVED_NEIGHBOR}" อาจเป็น "${CHIAN}" (กก.) แต่คำสะกดนี้ยังไม่ได้รับอนุมัติ ไม่แก้ชื่ออัตโนมัติ โปรดยืนยัน`);

    // A suggestion the synthetic provider agreed with is still not identity evidence.
    const { options, calls } = counting(({ candidates }) => ({ candidateId: candidates[0].id }));
    const suggested = expectWarning(await review(query(UNAPPROVED_NEIGHBOR), WITH_CHIAN, options), "suggested_candidate", "fuzzy_review");
    expectRefused(gate(query(UNAPPROVED_NEIGHBOR), WITH_CHIAN, suggested.candidate), "no_authoritative_evidence");
    expect(calls.length).toBeLessThanOrEqual(1);

    // Proposing is not approving: the registry and later reviews are unchanged.
    expect(APPROVED_PRODUCT_ALIASES).toHaveLength(8);
    expect(lookupApprovedProductAlias(UNAPPROVED_NEIGHBOR)).toBeNull();
    expectWarning(await review(query(UNAPPROVED_NEIGHBOR), WITH_CHIAN), "suggested_candidate", "fuzzy_review");

    // Spacing look-alikes are likewise only proposals; unrelated AI picks get no mapping.
    expect(expectRefused(gate(query(SIAB_SPACED), WITH_CHIAN, asProposal(CHIAN_ENTRY)), "no_authoritative_evidence").proposedMapping)
      .toEqual({ alias: SIAB_SPACED, canonicalName: CHIAN });
    const unrelated = expectRefused(gate(query(UNAPPROVED_NEIGHBOR), [GENERIC], asProposal(GENERIC)), "no_authoritative_evidence");
    expect(unrelated.proposedMapping).toBeNull();
    expect(unrelated.reviewReason).toBe("unknown_name");
  });

  test("never invents or alters a SKU and never changes unit, category, grade or size", () => {
    const invented = expectRefused(gate(query(SIAN), WITH_CHIAN, { id: "syn-invented", name: CHIAN, unit: "กก.", category: CAT }), "proposal_not_in_catalog");
    expect(invented.proposal).toBeNull();
    for (const altered of [{ ...asProposal(CHIAN_ENTRY), unit: "ลูก" }, { ...asProposal(CHIAN_ENTRY), name: SIAN }, null, "syn-p-chian"]) {
      expectRefused(gate(query(SIAN), WITH_CHIAN, altered), "proposal_not_in_catalog");
    }

    const otherUnit = [entry("syn-w-1", CHIAN, "ลูก"), GENERIC];
    const unit = expectRefused(gate(query(SIAN), otherUnit, asProposal(otherUnit[0])), "unit_change");
    expect(unit.reviewReason).toBe("alias_canonical_wrong_unit");
    expect(unit.reviewCandidates.map((c) => c.id)).toEqual(["syn-w-1"]);
    expect(unit.messageTh).toBe(`"${SIAN}" (กก.) ถูกเสนอเป็น "${CHIAN}" (ลูก) ซึ่งเปลี่ยนหน่วย ไม่แก้ชื่ออัตโนมัติ โปรดตรวจสอบ`);

    expectRefused(gate(query(SIAN, "กก.", CAT_B), WITH_CHIAN, asProposal(CHIAN_ENTRY)), "category_change");

    const grade = entry("syn-s-3", "ส้มเขียวหวาน เบอร์ 3");
    expectRefused(gate(query("ส้มเขียวหวาน เบอร์ 1"), [grade], asProposal(grade)), "modifier_change");
    const size = expectRefused(gate(query("ส้มโอ ทองดี ใหญ่"), WITH_CHIAN, asProposal(THONGDEE)), "modifier_change");
    expect(size.messageTh).toBe(`"ส้มโอ ทองดี ใหญ่" ถูกเสนอเป็น "ส้มโอ ทองดี" ซึ่งเบอร์ เกรด หรือขนาดไม่ตรงกัน ไม่แก้ชื่ออัตโนมัติ โปรดตรวจสอบ`);
  });

  test("no generic pomelo fallback, and conflicts or mismatches stay visible", () => {
    for (const catalog of [WITHOUT_CHIAN, WITH_CHIAN]) {
      const generic = expectRefused(gate(query(SIAN), catalog, asProposal(GENERIC)), "conflicts_with_approved_mapping");
      expect(generic.messageTh).toBe(`"${SIAN}" อนุมัติให้หมายถึง "${CHIAN}" ไม่ใช่ "ส้มโอ" ไม่แก้ชื่ออัตโนมัติ โปรดตรวจสอบ`);
    }
    const duplicates = [entry("syn-dup-2", CHIAN, "กก.", CAT_B), GENERIC, entry("syn-dup-1", CHIAN)];
    const conflict = expectRefused(gate(query(SIAN), duplicates, asProposal(duplicates[2])), "conflict");
    expect(conflict.reviewReason).toBe("alias_canonical_ambiguous");
    expect(conflict.reviewCandidates.map((c) => c.id)).toEqual(["syn-dup-1", "syn-dup-2"]);
    const mismatch = expectRefused(gate(query(CHIAN), WITH_CHIAN, asProposal(KHAO)), "proposal_mismatch");
    expect(mismatch.reviewCandidates.map((c) => c.id)).toEqual(["syn-p-chian"]);
  });

  test("invalid input never throws, and inputs are not mutated", () => {
    const throwing = { id: "syn-p-chian" };
    Object.defineProperty(throwing, "name", { enumerable: true, get() { throw new Error("synthetic getter"); } });
    expectRefused(gate(null, WITH_CHIAN, asProposal(CHIAN_ENTRY)), "invalid_input");
    expectRefused(gate(query(SIAN), null, asProposal(CHIAN_ENTRY)), "invalid_catalog");
    expect(expectRefused(gate(query(SIAN), WITH_CHIAN, throwing), "invalid_input").originalName).toBeNull();
    const catalog = deepFreeze(WITH_CHIAN.map((e) => ({ ...e })));
    const before = JSON.stringify(catalog);
    for (const name of [SIAN, SIAB, SIAN_TONE, CHIAN]) gate(deepFreeze(query(name)), catalog, deepFreeze(asProposal(CHIAN_ENTRY)));
    expect(JSON.stringify(catalog)).toBe(before);
  });
});

describe("static source boundary", () => {
  test("local only: imports just the ranker and advice gate; no env, logging, network or URLs", async () => {
    const source = await Bun.file(`${import.meta.dir}/product-name-review.ts`).text();
    // Only real import/export statements; prose such as `"typo" from "other product"` in comments is ignored.
    const imports = [...source.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm)].map((match) => match[1]).sort();
    expect(imports).toEqual(["./product-matching-advice", "./product-word-matching", "@/lib/produce/approved-product-spellings"]);
    expect(source).not.toMatch(/process\.env|Bun\.env|import\.meta\.env|console\.|fetch|https?:\/\/|Deno\./);
  });
});

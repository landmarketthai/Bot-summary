import { describe, expect, test } from "bun:test";
import {
  EXACT_MATCH_SCORE,
  MAX_FUZZY_SCORE,
  MAX_MATCHING_ALIASES_PER_ENTRY,
  MAX_MATCHING_CATALOG_ENTRIES,
  MAX_MATCHING_NAME_CODE_POINTS,
  MAX_PRODUCT_WORD_CANDIDATES,
  MIN_FUZZY_SCORE,
  boundedLevenshtein,
  rankProductWords,
  type MatchingCatalogEntry,
  type MatchingQuery,
  type ProductWordMatchResult,
} from "./product-word-matching";

// All names, units, categories and IDs below are synthetic fixtures, not market records.
// Invisible/look-alike code points are spelled out so fixtures are reviewable.
const cp = (...codes: number[]) => String.fromCharCode(...codes);
const NBSP = cp(0xa0);
const ZWSP = cp(0x200b);
const entry = (
  id: string, name: string, unit = "กก.", category = "ผลไม้", aliases?: readonly string[],
): MatchingCatalogEntry => (aliases ? { id, name, unit, category, aliases } : { id, name, unit, category });
const query = (name: string, unit = "กก.", category?: string): MatchingQuery =>
  (category === undefined ? { name, unit } : { name, unit, category });
const run = (q: unknown, catalog: unknown): ProductWordMatchResult =>
  rankProductWords(q as MatchingQuery, catalog as readonly MatchingCatalogEntry[]);
// `as const satisfies` keeps status as the literal "no_match" (not widened to string),
// so toEqual(ABSTAIN) type-checks against ProductWordMatchResult (TS2769).
const ABSTAIN = { status: "no_match", candidates: [], needsHumanReview: true } as const satisfies ProductWordMatchResult;
const ids = (result: ProductWordMatchResult) => result.candidates.map((candidate) => candidate.id);

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    const target: object = value;
    for (const key of Reflect.ownKeys(target)) deepFreeze(Reflect.get(target, key));
    Object.freeze(target);
  }
  return value;
}

/** The single ranker contract consumed by product-matching-advice. */
function expectContract(result: ProductWordMatchResult) {
  expect(Object.keys(result).sort()).toEqual(["candidates", "needsHumanReview", "status"]);
  expect(result.needsHumanReview).toBe(result.status !== "exact");
  if (result.status === "no_match") expect(result.candidates).toHaveLength(0);
  if (result.status === "exact") {
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].kind).not.toBe("fuzzy");
  }
  if (result.status === "review") {
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates.length).toBeLessThanOrEqual(MAX_PRODUCT_WORD_CANDIDATES);
  }
  for (const candidate of result.candidates) {
    expect(Number.isInteger(candidate.score)).toBe(true);
    if (candidate.kind === "fuzzy") {
      expect(candidate.score).toBeGreaterThanOrEqual(0);
      expect(candidate.score).toBeLessThanOrEqual(MAX_FUZZY_SCORE);
    } else {
      expect(candidate.score).toBe(EXACT_MATCH_SCORE);
    }
  }
}

function referenceLevenshtein(a: readonly string[], b: readonly string[]): number {
  const table = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      table[i][j] = Math.min(table[i - 1][j] + 1, table[i][j - 1] + 1, table[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return table[a.length][b.length];
}

describe("exact and alias matching", () => {
  test("unique canonical name with identical unit auto-selects as the only exact result", () => {
    const result = run(query("มะม่วง น้ำดอกไม้"), [
      entry("syn-1", "มะม่วง น้ำดอกไม้"),
      entry("syn-2", "มะม่วง เขียวเสวย"),
    ]);
    expect(result).toEqual({
      status: "exact",
      needsHumanReview: false,
      candidates: [{ id: "syn-1", name: "มะม่วง น้ำดอกไม้", unit: "กก.", category: "ผลไม้", score: 100, kind: "exact" }],
    });
  });

  test("explicitly approved alias auto-selects only when unique", () => {
    const catalog = [entry("syn-1", "มะนาว แป้น", "กก.", "ผลไม้", ["มะนาวแป้น", "มะนาว แป้น"]), entry("syn-2", "มะนาว ไข่")];
    const result = run(query("มะนาวแป้น"), catalog);
    expect(result.status).toBe("exact");
    expect(result.needsHumanReview).toBe(false);
    expect(result.candidates).toEqual([{ id: "syn-1", name: "มะนาว แป้น", unit: "กก.", category: "ผลไม้", score: 100, kind: "alias" }]);
  });

  test("substring/containment is never treated as exact", () => {
    const result = run(query("มะนาว"), [entry("syn-1", "มะนาวแป้น")]);
    expect(result.status).not.toBe("exact");
    expect(result.needsHumanReview).toBe(true);
  });

  test("NFC, trim and controlled spacing (NBSP, tab, ZWSP, runs) are the only normalization", () => {
    const decomposed = `ชา Cafe${cp(0x301)}`; // e + combining acute
    const composed = `ชา Caf${cp(0xe9)}`; // precomposed e-acute
    expect(decomposed).not.toBe(composed);
    const catalog = [entry("syn-1", "มะม่วง น้ำดอกไม้"), entry("syn-2", decomposed)];
    expect(run(query(`  มะม่วง${NBSP}\t น้ำดอกไม้${ZWSP} `), catalog).status).toBe("exact");
    const nfc = run(query(composed), catalog);
    expect(nfc.status).toBe("exact");
    expect(ids(nfc)).toEqual(["syn-2"]);
    expect(run(query(`ชา caf${cp(0xe9)}`), catalog).status).not.toBe("exact"); // no case folding
  });
});

describe("conflicts never auto-select", () => {
  test("duplicate canonical names in the same unit go to review regardless of order", () => {
    const catalog = [entry("syn-2", "ส้มโอ ทองดี"), entry("syn-1", "ส้มโอ ทองดี"), entry("syn-3", "ส้มโอ ขาวน้ำผึ้ง")];
    for (const list of [catalog, [...catalog].reverse()]) {
      const result = run(query("ส้มโอ ทองดี"), list);
      expect(result.status).toBe("review");
      expect(result.needsHumanReview).toBe(true);
      expect(result.candidates.slice(0, 2).map((c) => [c.id, c.score, c.kind])).toEqual([["syn-1", 100, "exact"], ["syn-2", 100, "exact"]]);
    }
  });

  test("alias colliding with another entry's canonical name goes to review, canonical ranked first", () => {
    const result = run(query("มะนาว แป้น"), [
      entry("syn-a", "มะนาว ไข่", "กก.", "ผลไม้", ["มะนาว แป้น"]),
      entry("syn-b", "มะนาว แป้น"),
    ]);
    expect(result.status).toBe("review");
    expect(result.candidates.map((c) => [c.id, c.score, c.kind])).toEqual([["syn-b", 100, "exact"], ["syn-a", 100, "alias"]]);
  });

  test("same name across categories: review without category, exact only when category disambiguates", () => {
    const catalog = [entry("syn-1", "ส้มเขียวหวาน", "กก.", "ผลไม้"), entry("syn-2", "ส้มเขียวหวาน", "กก.", "ของฝาก")];
    expect(run(query("ส้มเขียวหวาน"), catalog).status).toBe("review");
    expect(ids(run(query("ส้มเขียวหวาน"), catalog))).toEqual(["syn-1", "syn-2"]);
    const scoped = run(query("ส้มเขียวหวาน", "กก.", "ของฝาก"), catalog);
    expect(scoped.status).toBe("exact");
    expect(ids(scoped)).toEqual(["syn-2"]);
    expect(run(query("ส้มเขียวหวาน", "กก.", "ผัก"), catalog)).toEqual(ABSTAIN);
  });

  test("spacing-only look-alike in the catalog blocks auto-selection", () => {
    const result = run(query("มะม่วงน้ำดอกไม้"), [entry("syn-1", "มะม่วงน้ำดอกไม้"), entry("syn-2", "มะม่วง น้ำดอกไม้")]);
    expect(result.status).toBe("review");
    expect(result.needsHumanReview).toBe(true);
    expect(result.candidates.map((c) => [c.id, c.kind])).toEqual([["syn-1", "exact"], ["syn-2", "fuzzy"]]);
    expect(result.candidates[1].score).toBeLessThan(100);
  });
});

describe("fuzzy is always review and keeps Thai modifiers distinct", () => {
  test("inner spacing difference alone is fuzzy review, not exact", () => {
    const result = run(query("มะม่วงน้ำดอกไม้"), [entry("syn-1", "มะม่วง น้ำดอกไม้")]);
    expect(result).toEqual({
      status: "review",
      needsHumanReview: true,
      candidates: [{ id: "syn-1", name: "มะม่วง น้ำดอกไม้", unit: "กก.", category: "ผลไม้", score: 94, kind: "fuzzy" }],
    });
  });

  test("near-identical 99-score fuzzy still needs human review", () => {
    const result = run(query(`${"ก".repeat(MAX_MATCHING_NAME_CODE_POINTS - 1)}ข`), [entry("syn-1", "ก".repeat(MAX_MATCHING_NAME_CODE_POINTS))]);
    expect(result.status).toBe("review");
    expect(result.needsHumanReview).toBe(true);
    expect(result.candidates[0]).toMatchObject({ id: "syn-1", score: 99, kind: "fuzzy" });
  });

  test("grades are distinguished: exact grade selects, other grade never does", () => {
    const catalog = [entry("syn-a", "มะม่วง เกรด A"), entry("syn-b", "มะม่วง เกรด B")];
    const exact = run(query("มะม่วง เกรด A"), catalog);
    expect(exact.status).toBe("exact");
    expect(ids(exact)).toEqual(["syn-a"]);
    const onlyOther = run(query("มะม่วง เกรด A"), [catalog[1]]);
    expect(onlyOther.status).toBe("review");
    expect(onlyOther.candidates[0].kind).toBe("fuzzy");
    expect(onlyOther.candidates[0].score).toBeLessThan(100);
    const unknownGrade = run(query("มะม่วง เกรด AA"), catalog);
    expect(unknownGrade.status).toBe("review");
    expect(unknownGrade.candidates.every((c) => c.kind === "fuzzy")).toBe(true);
  });

  test("size numbers: differing number ranks below matching number even when edit distance ties", () => {
    // Both are distance 1 from the query; syn-a would win an ID tie-break, so order proves the modifier penalty.
    const result = run(query("มะม่วง เบอร์ 1"), [entry("syn-a", "มะม่วง เบอร์ 2"), entry("syn-b", "มะม่วงเบอร์ 1")]);
    expect(result.status).toBe("review");
    expect(result.candidates.map((c) => [c.id, c.score])).toEqual([["syn-b", 93], ["syn-a", 78]]);
  });

  test("size words, varieties, tone marks, vowels and Thai digits are never stripped or folded", () => {
    // nikhahit + sara aa (U+0E4D U+0E32) is not NFC-equal to sara am (U+0E33)
    const namTanSplit = `น${cp(0x0e49, 0x0e4d, 0x0e32)}ตาล`;
    const namTanAm = `น${cp(0x0e49, 0x0e33)}ตาล`;
    const pairs: [string, string][] = [
      ["ส้ม ใหญ่", "ส้ม เล็ก"],
      ["ทุเรียน หมอนทอง", "ทุเรียน ชะนี"],
      ["ไก", "ไก่"],
      ["ขาวหอมมะลิ", "ข้าวหอมมะลิ"],
      [`มะม่วง เบอร์ ${cp(0x0e51)}`, "มะม่วง เบอร์ 1"], // Thai digit one vs Arabic 1
      [namTanSplit, namTanAm],
      ["มะม่วง ดิบ", "มะม่วง สุก"],
    ];
    for (const [asked, catalogName] of pairs) {
      const result = run(query(asked), [entry("syn-1", catalogName)]);
      expect(result.status).not.toBe("exact");
      expect(result.needsHumanReview).toBe(true);
      expect(result.candidates.every((c) => c.kind === "fuzzy" && c.score < 100)).toBe(true);
    }
    expect(run(query("ไก"), [entry("syn-1", "ไก่")]).candidates[0]).toMatchObject({ score: 67, kind: "fuzzy" });
  });
});

describe("units", () => {
  test("no cross-unit pairing for exact or fuzzy candidates", () => {
    const catalog = [entry("syn-1", "กล้วยหอม", "หวี"), entry("syn-2", "กล้วยหอม", "กก."), entry("syn-3", "กล้วยหอมทอง", "ลัง")];
    const comb = run(query("กล้วยหอม", "หวี"), catalog);
    expect(comb.status).toBe("exact");
    expect(ids(comb)).toEqual(["syn-1"]);
    expect(run(query("กล้วยหอม", "ลูก"), catalog)).toEqual(ABSTAIN);
    expect(run(query("กล้วยหอม", "กก"), catalog)).toEqual(ABSTAIN); // "กก" is not "กก."
    const fuzzy = run(query("กล้วยหอมทอง", "หวี"), catalog);
    expect(fuzzy.status).toBe("review");
    expect(fuzzy.candidates.every((c) => c.unit === "หวี")).toBe(true);
  });
});

describe("ranking, bounds and determinism", () => {
  test("caps at 20 candidates, integer scores in range, stable total order", () => {
    const catalog = Array.from({ length: 25 }, (_, i) => entry(`syn-${String(i + 1).padStart(2, "0")}`, `ผักชุด ${String(i + 1).padStart(2, "0")}`, "ชุด", "ผัก"));
    const result = run(query("ผักชุด 00", "ชุด"), catalog);
    expect(result.status).toBe("review");
    expect(result.candidates).toHaveLength(MAX_PRODUCT_WORD_CANDIDATES);
    for (const candidate of result.candidates) {
      expect(Number.isInteger(candidate.score)).toBe(true);
      expect(candidate.score).toBeGreaterThanOrEqual(MIN_FUZZY_SCORE);
      expect(candidate.score).toBeLessThan(100);
    }
    for (let i = 1; i < result.candidates.length; i++) {
      const [prev, next] = [result.candidates[i - 1], result.candidates[i]];
      expect(prev.score > next.score || (prev.score === next.score && prev.name < next.name)).toBe(true);
    }
    expect(run(query("ผักชุด 00", "ชุด"), [...catalog].reverse())).toEqual(result);
  });

  test("output is identical for any catalog order", () => {
    const catalog = [
      entry("syn-4", "มะม่วง เบอร์ 2"), entry("syn-1", "มะม่วงเบอร์ 1"), entry("syn-3", "มะม่วง เบอร์ 1", "กก.", "ผลไม้", ["มะม่วงเบอร์1"]),
      entry("syn-2", "มะม่วง เบอร์ 1"), entry("syn-5", "มะม่วง เบอร์ 1", "ลัง"),
    ];
    const expected = run(query("มะม่วง เบอร์ 1"), catalog);
    expect(expected.status).toBe("review");
    for (const order of [[...catalog].reverse(), [catalog[2], catalog[0], catalog[4], catalog[1], catalog[3]]]) {
      expect(run(query("มะม่วง เบอร์ 1"), order)).toEqual(expected);
    }
  });

  test("unrelated names produce no_match", () => {
    expect(run(query("ทุเรียน"), [entry("syn-1", "แตงโม จินตหรา"), entry("syn-2", "สับปะรด ภูแล")])).toEqual(ABSTAIN);
    expect(run(query("ทุเรียน"), [])).toEqual(ABSTAIN);
  });

  test("bounded Levenshtein matches a reference implementation within its bound", () => {
    const alphabet = ["ก", "ข", "ม", "ะ", "่", "้", "ำ", " ", "1", "A"];
    let seed = 12345;
    const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
    const sample = () => Array.from({ length: next() % 9 }, () => alphabet[next() % alphabet.length]);
    for (let round = 0; round < 400; round++) {
      const [a, b] = [sample(), sample()];
      const exact = referenceLevenshtein(a, b);
      for (const bound of [0, 1, 2, 3, 8]) {
        expect(boundedLevenshtein(a, b, bound)).toBe(Math.min(exact, bound + 1));
      }
    }
    expect(() => boundedLevenshtein([], [], -1)).toThrow(RangeError);
    expect(() => boundedLevenshtein([], [], 1.5)).toThrow(RangeError);
  });
});

describe("safe abstention on invalid or oversized input", () => {
  const good = [entry("syn-1", "มะม่วง")];

  test("invalid queries abstain", () => {
    const throwing = { unit: "กก." };
    Object.defineProperty(throwing, "name", { enumerable: true, get() { throw new Error("synthetic getter"); } });
    const invalid: unknown[] = [
      null, undefined, [], "มะม่วง", 1, {}, throwing,
      { name: 1, unit: "กก." }, { name: "มะม่วง" }, { name: "มะม่วง", unit: 1 },
      query("   "), query(`${ZWSP}${NBSP}`), query("มะม่วง", "  "),
      { name: "มะม่วง", unit: "กก.", category: "" }, { name: "มะม่วง", unit: "กก.", category: 5 }, { name: "มะม่วง", unit: "กก.", category: null },
      // NUL, RLO bidi override, ZWJ, lone high surrogate, soft hyphen
      query(`มะ${cp(0)}ม่วง`), query(`มะม่วง${cp(0x202e)}`), query(`มะ${cp(0x200d)}ม่วง`),
      query(`มะม่วง${cp(0xd800)}`), query(`มะม่วง${cp(0xad)}`),
      query("ก".repeat(MAX_MATCHING_NAME_CODE_POINTS + 1)), query(" ".repeat(400) + "มะม่วง"),
      query("มะม่วง", "ก".repeat(41)),
    ];
    for (const value of invalid) expect(run(value, good)).toEqual(ABSTAIN);
    expect(run(query("ก".repeat(MAX_MATCHING_NAME_CODE_POINTS)), [entry("syn-1", "ก".repeat(MAX_MATCHING_NAME_CODE_POINTS))]).status).toBe("exact");
  });

  test("any malformed, duplicate or oversized catalog abstains entirely (even in other units)", () => {
    const tooManyAliases = Array.from({ length: MAX_MATCHING_ALIASES_PER_ENTRY + 1 }, (_, i) => `มะม่วง ${i}`);
    const invalid: unknown[] = [
      null, undefined, "catalog", {}, [null], Array(1), [...good, undefined],
      [...good, entry("syn-1", "มะละกอ")],
      [...good, entry("", "มะละกอ")], [...good, entry(" syn-2", "มะละกอ")], [...good, entry(`syn-${cp(0)}`, "มะละกอ")],
      [...good, entry("syn-2", "  ")], [...good, { id: "syn-2", name: "มะละกอ", unit: 1, category: "ผลไม้" }],
      [...good, { id: "syn-2", name: "มะละกอ", unit: "ลัง" }],
      [...good, { ...entry("syn-2", "มะละกอ", "ลัง"), aliases: "มะละกอ" }],
      [...good, { ...entry("syn-2", "มะละกอ", "ลัง"), aliases: [1] }],
      [...good, { ...entry("syn-2", "มะละกอ", "ลัง"), aliases: [""] }],
      [...good, { ...entry("syn-2", "มะละกอ", "ลัง"), aliases: tooManyAliases }],
      [...good, entry("syn-2", "ก".repeat(MAX_MATCHING_NAME_CODE_POINTS + 1), "ลัง")],
      Array.from({ length: MAX_MATCHING_CATALOG_ENTRIES + 1 }, (_, i) => entry(`syn-${i}`, `ผัก ${i}`)),
    ];
    for (const value of invalid) expect(run(query("มะม่วง"), value)).toEqual(ABSTAIN);
    const boundary = Array.from({ length: MAX_MATCHING_CATALOG_ENTRIES }, (_, i) => entry(`bnd-${i}`, `ผัก ${i}`, "ลัง"));
    expect(run(query("มะม่วง"), [...boundary.slice(1), good[0]]).status).toBe("exact");
  });
});

describe("immutability", () => {
  test("does not mutate deeply frozen inputs and returns frozen results", () => {
    const catalog = deepFreeze([
      entry("syn-1", "  มะม่วง  น้ำดอกไม้ ", "กก.", "ผลไม้", ["มะม่วงน้ำดอกไม้"]),
      entry("syn-2", "มะม่วง เขียวเสวย"),
    ]);
    const asked = deepFreeze(query("มะม่วง น้ำดอกไม้", "กก.", "ผลไม้"));
    const before = JSON.stringify([asked, catalog]);
    for (const result of [run(asked, catalog), run(query("มะม่วง เขียว"), catalog), run(null, catalog)]) {
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.candidates)).toBe(true);
      for (const candidate of result.candidates) expect(Object.isFrozen(candidate)).toBe(true);
    }
    expect(JSON.stringify([asked, catalog])).toBe(before);
    // Candidates echo the catalog's own strings verbatim; matching used normalized copies.
    expect(run(asked, catalog).candidates[0]).toMatchObject({ id: "syn-1", name: "  มะม่วง  น้ำดอกไม้ ", kind: "exact" });
  });
});

describe("result contract (integer 0..100 scale shared with advice)", () => {
  test("scale constants", () => {
    expect([EXACT_MATCH_SCORE, MAX_FUZZY_SCORE, MIN_FUZZY_SCORE]).toEqual([100, 99, 50]);
  });

  test("every status satisfies the contract invariants", () => {
    const catalog = [
      entry("syn-1", "มะม่วง เกรด A", "กก.", "ผลไม้", ["มะม่วงเอ"]), entry("syn-2", "มะม่วง เกรด B"),
      entry("syn-3", "มะม่วง เกรด A", "ลัง"), entry("syn-4", "ส้มโอ ทองดี"), entry("syn-5", "ส้มโอ ทองดี"),
      entry("syn-6", "มะม่วงเกรด A"), entry("syn-7", "ผักชุด 01", "ชุด", "ผัก"),
    ];
    const queries: unknown[] = [
      query("มะม่วง เกรด A", "ลัง"), query("มะม่วงเอ"), query("มะม่วง เกรด A"), query("มะม่วง เกรด C"),
      query("ส้มโอ ทองดี"), query("ส้มโอ ทองด"), query("ผักชุด 02", "ชุด"), query("ทุเรียน"), query("มะม่วง", "หวี"),
      null, query(""),
    ];
    const statuses = new Set<string>();
    for (const asked of queries) {
      const result = run(asked, catalog);
      expectContract(result);
      statuses.add(result.status);
    }
    expect([...statuses].sort()).toEqual(["exact", "no_match", "review"]);
    // Spacing look-alike (syn-6) blocks auto-select for syn-1's canonical name.
    expect(run(query("มะม่วง เกรด A"), catalog).status).toBe("review");
    expect(run(query("มะม่วง เกรด A", "ลัง"), catalog).status).toBe("exact");
  });
});

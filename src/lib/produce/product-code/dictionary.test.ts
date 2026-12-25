/**
 * The dictionary has three copies — the approved CSV, the generated runtime
 * module, and the migration seed — and they are only safe while all three say
 * exactly the same thing. These tests are what makes that true, so a hand-edit
 * to any one of them fails here instead of in Production.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PRODUCT_CODE_COUNT,
  PRODUCT_CODE_ENABLED_COUNT,
  PRODUCT_CODE_ENTRIES,
} from "./dictionary";
import {
  isProductCodeToken,
  resolveItemLineProductCode,
  resolveProductCode,
} from "./resolver";

const HERE = import.meta.dir;
const BASE_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260813115826_produce_product_code_dictionary.sql",
);
const CLEANUP_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260818105651_produce_product_dictionary_cleanup.sql",
);
const KAEO_KHAMIN_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260824185542_produce_product_dictionary_add_kaeo_khamin_mango.sql",
);
const CHINESE_JUJUBE_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260901093000_produce_product_dictionary_add_chinese_jujube.sql",
);
const UNCLASSIFIED_FRUIT_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260908090000_produce_product_dictionary_add_unclassified_fruit.sql",
);
const SEP18_FRUIT_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260918150000_produce_product_dictionary_add_sep18_fruit.sql",
);
const OCT1_FRUIT_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20261001041100_produce_product_dictionary_sync_sep24_fruit_and_add_luk_plun.sql",
);
const OCT1_VEGETABLE_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20261001041200_produce_product_dictionary_sync_sep24_vegetables_and_add_oct1.sql",
);
const OCT1_DURIAN_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20261001041300_produce_product_dictionary_sync_sep24_durian.sql",
);
const OCT1_MUSHROOM_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20261001041400_produce_product_dictionary_add_hed_hom.sql",
);
const OCT5_VEGETABLE_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20261005100000_produce_product_dictionary_add_oct5_vegetables.sql",
);
const OCT5_MUSHROOM_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20261005100100_produce_product_dictionary_add_hed_khem_thong.sql",
);
const OCT16_FRUIT_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20261016113744_produce_product_dictionary_add_production_fruit_vocabulary.sql",
);
const GOLDEN_MELON_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261208120000_produce_product_dictionary_add_golden_melon.sql");
const PURPLE_CABBAGE_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261211130910_produce_product_dictionary_add_purple_cabbage.sql");
const HAK_MUK_BANANA_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261211132355_produce_product_dictionary_add_hak_muk_banana.sql");
const LEMON_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261216065221_produce_product_dictionary_add_lemon.sql");
const SIX_REVIEWED_ITEMS_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261222025502_produce_product_dictionary_add_six_reviewed_items.sql");
const YOUNG_PEPPER_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261223130110_produce_product_dictionary_add_young_pepper.sql");
const DEC24_FRUITS_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261225034702_produce_product_dictionary_add_three_dec24_fruits.sql");
const REVIEWED_INGREDIENTS_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261211132356_produce_product_dictionary_add_reviewed_vegetable_ingredients.sql");
const REVIEWED_VEGETABLES_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261212233904_produce_product_dictionary_add_reviewed_vegetables.sql");
const HONSHIMEJI_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261212233909_produce_product_dictionary_add_honshimeji.sql");
const DEC13_DRIED_GOODS_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261213174642_produce_product_dictionary_add_dec13_dried_goods.sql");
const DEC13_MUSHROOM_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261213174637_produce_product_dictionary_add_dec13_mushroom.sql");
const DEC13_VEGETABLES_MIGRATION = join(HERE, "..", "..", "..", "..", "supabase", "migrations", "20261213174632_produce_product_dictionary_add_dec13_vegetables.sql");
const MARKET_VEGETABLE_SKUS_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260909030000_produce_product_dictionary_add_market_vegetable_skus.sql",
);
const MARKET_FISH_SKU_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260909030100_produce_product_dictionary_add_market_fish_sku.sql",
);
const FAH_LAN_MIGRATION = join(
  HERE, "..", "..", "..", "..",
  "supabase", "migrations", "20260827055728_produce_product_dictionary_add_fah_lan_mango.sql",
);

interface Row {
  code: string;
  categoryCode: string;
  category: string;
  canonicalName: string;
  enabled: boolean;
}

/** The approved CSV, read the same way the generator reads it. */
function csvRows(): Row[] {
  const text = readFileSync(join(HERE, "dictionary.csv"), "utf8").replace(/^﻿/, "");
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  expect(lines.shift()).toBe("code,category_code,category,canonical_name,active_dictionary");

  return lines.map((line) => {
    const [code, categoryCode, category, canonicalName, active] = line.split(",").map((p) => p.trim());
    return { code, categoryCode, category, canonicalName, enabled: active === "True" };
  });
}

/** Rows inserted by a migration's own `INSERT ... VALUES` block, in file order. */
function insertedRowsOf(migrationPath: string): Row[] {
  const sql = readFileSync(migrationPath, "utf8");
  return [...sql.matchAll(/^ {2}\('(.+?)', '(.+?)', '(.+?)', '(.+?)', (true|false)\)/gmu)].map(
    (m) => ({
      code: m[1],
      categoryCode: m[2],
      category: m[3],
      canonicalName: m[4],
      enabled: m[5] === "true",
    }),
  );
}

/**
 * The seed rows the base Production migration (20260813090000) actually
 * inserts, verbatim.
 */
function baseMigrationRows(): Row[] {
  return insertedRowsOf(BASE_MIGRATION);
}

/**
 * A migration applied ON TOP of the base seed: either new rows inserted at a
 * named position, or a canonical_name correction to an existing code (the
 * ONLY identity mutation allowed, and only because 20260818100000 proves it is
 * a spelling correction of the same product, not a repoint).
 *
 * Adding a future migration is: append one more entry here naming the file,
 * where its new rows land (the code they follow), and any renames it makes.
 */
interface AppliedMigration {
  file: string;
  /** New rows this migration inserts, spliced in immediately after this code. */
  insertAfterCode: string;
  insertedCategory?: string;
  /** code -> corrected canonicalName, applied to rows from earlier migrations. */
  renames?: Record<string, string>;
}

const APPLIED_MIGRATIONS: AppliedMigration[] = [
  {
    file: CLEANUP_MIGRATION,
    insertAfterCode: "ม62",
    renames: { "ม54": "ไซมัส" }, // ไซมัส
  },
  {
    file: KAEO_KHAMIN_MIGRATION,
    insertAfterCode: "ม71",
  },
  {
    file: FAH_LAN_MIGRATION,
    insertAfterCode: "ม72",
  },
  {
    file: CHINESE_JUJUBE_MIGRATION,
    insertAfterCode: "ม73",
  },
  {
    file: UNCLASSIFIED_FRUIT_MIGRATION,
    insertAfterCode: "ม74",
  },
  { file: MARKET_VEGETABLE_SKUS_MIGRATION, insertAfterCode: "ผ118" },
  { file: MARKET_FISH_SKU_MIGRATION, insertAfterCode: "ป36" },
  {
    file: SEP18_FRUIT_MIGRATION,
    insertAfterCode: "ม80",
  },
  {
    file: OCT1_FRUIT_MIGRATION,
    insertAfterCode: "ม91",
  },
  {
    file: OCT1_VEGETABLE_MIGRATION,
    insertAfterCode: "ผ129",
  },
  {
    file: OCT1_DURIAN_MIGRATION,
    insertAfterCode: "ท26",
  },
  {
    file: OCT1_MUSHROOM_MIGRATION,
    insertAfterCode: "ห04",
  },
  {
    file: OCT5_VEGETABLE_MIGRATION,
    insertAfterCode: "ผ142",
  },
  {
    file: OCT5_MUSHROOM_MIGRATION,
    insertAfterCode: "ห05",
  },
  { file: OCT16_FRUIT_MIGRATION, insertAfterCode: "ม98" },
  { file: GOLDEN_MELON_MIGRATION, insertAfterCode: "ม102" },
  { file: PURPLE_CABBAGE_MIGRATION, insertAfterCode: "ผ148" },
  { file: HAK_MUK_BANANA_MIGRATION, insertAfterCode: "ม103" },
  { file: REVIEWED_INGREDIENTS_MIGRATION, insertAfterCode: "ผ149" },
  { file: REVIEWED_VEGETABLES_MIGRATION, insertAfterCode: "ผ161" },
  { file: HONSHIMEJI_MIGRATION, insertAfterCode: "ห06" },
  { file: DEC13_DRIED_GOODS_MIGRATION, insertAfterCode: "ป37" },
  { file: DEC13_MUSHROOM_MIGRATION, insertAfterCode: "ห07" },
  { file: DEC13_VEGETABLES_MIGRATION, insertAfterCode: "ผ164" },
  { file: LEMON_MIGRATION, insertAfterCode: "ม105" },
  { file: SIX_REVIEWED_ITEMS_MIGRATION, insertAfterCode: "ม106", insertedCategory: "ม" },
  { file: SIX_REVIEWED_ITEMS_MIGRATION, insertAfterCode: "ผ166", insertedCategory: "ผ" },
  { file: YOUNG_PEPPER_MIGRATION, insertAfterCode: "ผ170" },
  { file: DEC24_FRUITS_MIGRATION, insertAfterCode: "ม108" },
];

/**
 * The dictionary state a Production database would actually have after every
 * migration applies, in order: start from the base seed, then for each later
 * migration apply its renames to the rows already accumulated and splice in
 * its own new rows at the named anchor. This is deliberately independent of
 * dictionary.csv / dictionary.ts — it reconstructs the DB's truth purely from
 * the migration files, so a hand-edit to the CSV or the generated module that
 * drifts from what the migrations actually do fails here.
 */
function migrationRows(): Row[] {
  let rows = baseMigrationRows();

  for (const migration of APPLIED_MIGRATIONS) {
    if (migration.renames) {
      const renames = migration.renames;
      rows = rows.map((row) => (renames[row.code] ? { ...row, canonicalName: renames[row.code] } : row));
    }

    const inserted = insertedRowsOf(migration.file).filter((row) =>
      !migration.insertedCategory || row.categoryCode === migration.insertedCategory,
    );
    const anchor = rows.findIndex((row) => row.code === migration.insertAfterCode);
    if (anchor === -1) {
      throw new Error(`${migration.file}: insertAfterCode ${migration.insertAfterCode} not found`);
    }
    rows = [...rows.slice(0, anchor + 1), ...inserted, ...rows.slice(anchor + 1)];
  }

  return rows;
}

const moduleRows = (): Row[] =>
  PRODUCT_CODE_ENTRIES.map((e) => ({
    code: e.code,
    categoryCode: e.categoryCode,
    category: e.category,
    canonicalName: e.canonicalName,
    enabled: e.enabled,
  }));

describe("the approved dictionary is the source of truth", () => {
  it("carries exactly the 361 approved codes", () => {
    expect(PRODUCT_CODE_COUNT).toBe(361);
    expect(PRODUCT_CODE_ENABLED_COUNT).toBe(361);
    expect(PRODUCT_CODE_ENTRIES).toHaveLength(361);
    expect(csvRows()).toHaveLength(361);
  });

  it("matches the CSV row for row, in the approved order and numbering", () => {
    // Order matters: re-sorting the CSV would renumber the approved codes.
    expect(moduleRows()).toEqual(csvRows());
  });

  it("composes to the identical rows once every migration is applied in order", () => {
    // migrationRows() replays the base seed (20260813090000) plus every
    // migration layered on top of it (20260818100000's ม54 correction and its
    // nine new rows) — the actual sequence a Production database runs. That
    // composed result has to equal the approved CSV, or the migrations and the
    // CSV have drifted apart.
    expect(migrationRows()).toEqual(csvRows());
  });

  it("keeps the approved namespace ranges", () => {
    const counts = new Map<string, number>();
    for (const entry of PRODUCT_CODE_ENTRIES) {
      counts.set(entry.categoryCode, (counts.get(entry.categoryCode) ?? 0) + 1);
    }
    expect(Object.fromEntries(counts)).toEqual({
      ม: 110, ผ: 171, ป: 38, ท: 27, ห: 8, พ: 7,
    });
  });

  it("never issues one code twice", () => {
    const codes = PRODUCT_CODE_ENTRIES.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe("real mappings from the approved CSV resolve", () => {
  // One representative per namespace, plus the boundary codes of each range.
  const cases: Array<[string, string]> = [
    ["ม01", "กล้วยไข่"],
    ["ม02", "กล้วยน้ำว้า"],
    ["ม54", "ไซมัส"],
    ["ม62", "แอปเปิ้ล"],
    ["ม68", "องุ่นคิมสัน"],
    ["ม72", "มะม่วงแก้วขมิ้น"],
    ["ม73", "มะม่วงฟ้าลั่น"],
    ["ผ01", "ฝักกระเจี๊ยบ"],
    ["ผ07", "กระเทียมหัว"],
    ["ผ99", "ใบตั้งโอ๋"],
    ["ผ100", "ใบบัวบก"],
    ["ผ118", "ข้าวคั่ว"],
    ["ผ119", "ผักกาดลุ้ย"],
    ["ผ126", "ผักแพว"],
    ["ผ129", "มะเขือม่วง"],
    ["ป01", "กะปิ"],
    ["ป36", "หอยเชลล์"],
    ["ป37", "ปลาทู"],
    ["ป38", "แคบหมู"],
    ["ท01", "ทุเรียน"],
    ["ท26", "ภูเขาไฟลูกค้าเคลม"],
    ["ห01", "เห็ดนางฟ้า"],
    ["ม98", "ลูกพลุน"],
    ["ม99", "ส้มจีน"],
    ["ม100", "ส้มสายน้ำผึ้ง"],
    ["ม101", "กล้วยเล็บมือนาง"],
    ["ม102", "มะขามป้อม"],
    ["ม103", "แตงสีทอง"],
    ["ผ142", "หน่อไม้ต้มแท่ง"],
    ["ผ148", "ใบกะเพราแดง"],
    ["ผ149", "กะหล่ำปลีม่วง"],
    ["ม105", "กล้วยหักมุก"],
    ["ม106", "เลมอน"],
    ["ผ151", "เต้าหู้แผ่น"],
    ["ผ152", "เต้าหู้หลอด"],
    ["ผ153", "เต้าหู้พวง"],
    ["ผ161", "ดอกผักปลัง"],
    ["ผ162", "ข้าวโพด"],
    ["ผ163", "มะระลูก"],
    ["ผ164", "ดอกสลิด"],
    ["ผ165", "ผัดกาดดำ"],
    ["ผ166", "แตงญี่ปุ่น"],
    ["ท27", "ทุเรียนแพค"],
    ["ห04", "เห็ดออรินจิ"],
    ["ห05", "เห็ดหอม"],
    ["ห06", "เห็ดเข็มทอง"],
    ["ห07", "เห็ดฮิเมจิ"],
    ["ห08", "เห็ดแพค"],
    ["พ01", "ผลไม้กล่อง"],
    ["พ07", "มะระถุง"],
  ];

  for (const [code, canonicalName] of cases) {
    it(`${code} → ${canonicalName}`, () => {
      expect(resolveProductCode(code)).toBe(canonicalName);
    });
  }

  it("resolves codes past two digits — ผ runs to ผ171", () => {
    expect(resolveProductCode("ผ100")).not.toBeNull();
    expect(resolveProductCode("ผ171")).not.toBeNull();
  });
});

describe("unregistered codes do not resolve", () => {
  // Use the first code immediately past each currently issued namespace where
  // practical, plus distant examples, so future extensions fail loudly here.
  for (const code of ["ม104", "ม112", "ม999", "ผ172", "ผ999", "ป39", "ป99", "ท28", "ท99", "ห09", "ห99", "พ08", "พ99"]) {
    it(`${code} is unknown`, () => {
      expect(resolveProductCode(code)).toBeNull();
      expect(resolveItemLineProductCode(`${code} 50 บาท`)).toEqual({ kind: "unknown", code });
    });
  }
});

describe("code recognition is narrow", () => {
  it("recognizes only a namespace character followed by digits", () => {
    expect(isProductCodeToken("ม01")).toBe(true);
    expect(isProductCodeToken("ผ118")).toBe(true);
    expect(isProductCodeToken("กล้วยน้ำว้า")).toBe(false);
    expect(isProductCodeToken("มะม่วง")).toBe(false);
    expect(isProductCodeToken("ปลาหวานแดง")).toBe(false);
    expect(isProductCodeToken("ผักกาดขาว")).toBe(false);
    expect(isProductCodeToken("01")).toBe(false);
    expect(isProductCodeToken("ก01")).toBe(false);
  });

  it("leaves an ordinary product line completely alone", () => {
    for (const line of [
      "กล้วยน้ำว้า 35 บาท",
      "1.ปลาหวานแดง100บาท",
      "เสาวรส 50 บาท",
      "มะม่วงน้ำดอกไม้ 40 บาท",
      "85ผักกาดขาว3หัว20บาท",
    ]) {
      expect(resolveItemLineProductCode(line)).toEqual({ kind: "none", content: line });
    }
  });

  it("never touches a seller/market header, a date, or a closer", () => {
    for (const line of [
      "กี้-วัดทุ่งลานนา เบิก 13/8/2569",
      "มิ้น-ทรัพย์พันธ์2 ชั่งคืน 11/8/2569",
      "ผ่องศรี-ปากคลอง เบิกเพิ่ม 13/8/2569",
      "13/8/2569",
      "จบรายการเบิก",
      "รายการชั่งเบิก",
      // The adversarial one: a seller whose name really is a namespace
      // character plus digits. The dash is not whitespace, so the boundary
      // never matches and the header parses as a header.
      "ม1-ตลาด เบิก 13/8/2569",
      "ผ2-คลองเตย ชั่งคืน 13/8/2569",
    ]) {
      expect(resolveItemLineProductCode(line)).toEqual({ kind: "none", content: line });
    }
  });

  it("leaves the compact scale form untouched — a code needs a separator", () => {
    // "ม0150บาท" has no boundary between code and price and is genuinely
    // ambiguous, so it keeps reading exactly as it did before codes existed.
    expect(resolveItemLineProductCode("ม0150บาท")).toEqual({
      kind: "none",
      content: "ม0150บาท",
    });
  });

  it("rewrites only the product token, behind an optional item number", () => {
    expect(resolveItemLineProductCode("ม02 35 บาท")).toMatchObject({
      kind: "resolved",
      content: "กล้วยน้ำว้า 35 บาท",
      code: "ม02",
    });
    expect(resolveItemLineProductCode("1.ม02 35 บาท")).toMatchObject({
      kind: "resolved",
      content: "1.กล้วยน้ำว้า 35 บาท",
    });
    expect(resolveItemLineProductCode("85ผ51 3หัว20บาท")).toMatchObject({
      kind: "resolved",
      content: "85ผักกาดขาว 3หัว20บาท",
    });
  });
});

describe("20260818100000 dictionary cleanup — ม54 correction and ม63–ม68", () => {
  it("ม54 resolves to the corrected spelling ไซมัส", () => {
    expect(resolveProductCode("ม54")).toBe("ไซมัส");
  });

  const NEW_CODES: Array<[string, string]> = [
    ["ม63", "มะม่วงจิ้ว"],
    ["ม64", "ลูกพีชเล็ก"],
    ["ม65", "ลูกพีชใหญ่"],
    ["ม66", "ลูกไหนเขียว"],
    ["ม67", "ลูกไหนดำ"],
    ["ม68", "องุ่นคิมสัน"],
  ];

  for (const [code, canonicalName] of NEW_CODES) {
    it(`${code} → ${canonicalName}`, () => {
      expect(resolveProductCode(code)).toBe(canonicalName);
    });
  }

  describe("independence — the new rows are not a merge of an existing code", () => {
    it("the pre-existing ม42/ม43/ม44 codes still resolve to their own products", () => {
      expect(resolveProductCode("ม42")).toBe("ลูกพีช");
      expect(resolveProductCode("ม43")).toBe("ลูกไหน");
      expect(resolveProductCode("ม44")).toBe("ลูกไหนแดง");
    });

    it("small/large/color variants resolve to codes distinct from their base product's code", () => {
      expect(resolveProductCode("ม64")).not.toBe(resolveProductCode("ม42")); // ลูกพีชเล็ก !== ลูกพีช
      expect(resolveProductCode("ม65")).not.toBe(resolveProductCode("ม42")); // ลูกพีชใหญ่ !== ลูกพีช
      expect(resolveProductCode("ม66")).not.toBe(resolveProductCode("ม43")); // ลูกไหนเขียว !== ลูกไหน
      expect(resolveProductCode("ม67")).not.toBe(resolveProductCode("ม43")); // ลูกไหนดำ !== ลูกไหน
    });
  });

  it("no product code collision — the new codes each appear exactly once in the full set", () => {
    const codes = PRODUCT_CODE_ENTRIES.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length); // full-set targeted re-check
    for (const code of ["ม63", "ม64", "ม65", "ม66", "ม67", "ม68"]) {
      expect(codes.filter((c) => c === code)).toHaveLength(1);
    }
  });
});

describe("dictionary cleanup extension — ม69–ม71 (ส้มแมนดาริน / องุ่นเคียวโฮ / ลิ้นจี่)", () => {
  const NEW_CODES: Array<[string, string]> = [
    ["ม69", "ส้มแมนดาริน"],
    ["ม70", "องุ่นเคียวโฮ"],
    ["ม71", "ลิ้นจี่"],
  ];

  for (const [code, canonicalName] of NEW_CODES) {
    it(`${code} → ${canonicalName}`, () => {
      expect(resolveProductCode(code)).toBe(canonicalName);
    });
  }

  it("ม31 still resolves to its unchanged canonical name มะม่วงเขียวมรกต", () => {
    // เขียวมรกต folds into this canonical name at the application layer
    // (src/lib/summary/remaining-fruit.ts PRODUCT_ALIASES), not by changing
    // the dictionary row itself — ม31 must be exactly as it was.
    expect(resolveProductCode("ม31")).toBe("มะม่วงเขียวมรกต");
  });

  it("no product code collision — ม69–ม71 each appear exactly once in the full set", () => {
    const codes = PRODUCT_CODE_ENTRIES.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of ["ม69", "ม70", "ม71"]) {
      expect(codes.filter((c) => c === code)).toHaveLength(1);
    }
  });

  it("the composed migration-parity check still holds with the extended INSERT block", () => {
    // Verified, not assumed: insertedRowsOf() re-parses the migration file's
    // own VALUES block with the same regex the base suite relies on, so a
    // formatting slip in the new ม69-ม71 rows would fail here.
    expect(migrationRows()).toEqual(csvRows());
  });
});

describe("dictionary extension 20260824090000 — ม72 (มะม่วงแก้วขมิ้น)", () => {
  it("ม72 → มะม่วงแก้วขมิ้น", () => {
    expect(resolveProductCode("ม72")).toBe("มะม่วงแก้วขมิ้น");
  });

  describe("independence — a distinct mango, not a merge of an existing one", () => {
    it("the other mango codes it must never be confused with keep their own identities", () => {
      expect(resolveProductCode("ม63")).toBe("มะม่วงจิ้ว");
      expect(resolveProductCode("ม32")).toBe("มะม่วงงาช้าง");
      expect(resolveProductCode("ม35")).toBe("มหาชนก");
      expect(resolveProductCode("ม31")).toBe("มะม่วงเขียวมรกต");
      expect(resolveProductCode("ม33")).toBe("มะม่วงน้ำดอกไม้");
    });

    it("ม72 resolves to a name distinct from every other mango code", () => {
      const kaeoKhamin = resolveProductCode("ม72");
      for (const code of ["ม63", "ม32", "ม35", "ม31", "ม33", "ม34"]) {
        expect(resolveProductCode(code)).not.toBe(kaeoKhamin);
      }
    });
  });

  it("no alias silently folds มะม่วงแก้วขมิ้น into another mango", () => {
    // PRODUCT_ALIASES (src/lib/summary/remaining-fruit.ts) affects business
    // identity, not just report labels, and no repository or operator
    // evidence supports folding มะม่วงแก้วขมิ้น into any other mango — so this
    // migration deliberately adds none. This dictionary layer has no fuzzy
    // matching of its own: resolveProductCode is exact-code lookup only.
    expect(resolveProductCode("ม72")).toBe("มะม่วงแก้วขมิ้น");
    expect(resolveProductCode("ม72")).not.toBe(resolveProductCode("ม63")); // มะม่วงจิ้ว
    expect(resolveProductCode("ม72")).not.toBe(resolveProductCode("ม35")); // มหาชนก
  });

  it("no product code collision — ม72 appears exactly once in the full set", () => {
    const codes = PRODUCT_CODE_ENTRIES.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.filter((c) => c === "ม72")).toHaveLength(1);
  });

  it("no pre-existing code changed by this extension", () => {
    expect(resolveProductCode("ม01")).toBe("กล้วยไข่");
    expect(resolveProductCode("ม54")).toBe("ไซมัส");
    expect(resolveProductCode("ม62")).toBe("แอปเปิ้ล");
    expect(resolveProductCode("ม71")).toBe("ลิ้นจี่");
  });

  it("the composed migration-parity check still holds with the new INSERT block", () => {
    // migrationRows() replays every migration file's own VALUES block in
    // order, including 20260824090000, and must still equal the approved CSV
    // — proving the PostgreSQL-side representation (what a real database
    // would end up with) matches the authoritative source.
    expect(migrationRows()).toEqual(csvRows());
  });
});

describe("dictionary extension 20260827090000 — ม73 (มะม่วงฟ้าลั่น)", () => {
  it("ม73 → มะม่วงฟ้าลั่น", () => {
    expect(resolveProductCode("ม73")).toBe("มะม่วงฟ้าลั่น");
  });

  describe("independence — a distinct mango, not a merge of an existing one", () => {
    it("the other mango codes it must never be confused with keep their own identities", () => {
      expect(resolveProductCode("ม72")).toBe("มะม่วงแก้วขมิ้น");
      expect(resolveProductCode("ม63")).toBe("มะม่วงจิ้ว");
      expect(resolveProductCode("ม32")).toBe("มะม่วงงาช้าง");
      expect(resolveProductCode("ม35")).toBe("มหาชนก");
      expect(resolveProductCode("ม31")).toBe("มะม่วงเขียวมรกต");
      expect(resolveProductCode("ม33")).toBe("มะม่วงน้ำดอกไม้");
    });

    it("ม73 resolves to a name distinct from every other mango code", () => {
      const fahLan = resolveProductCode("ม73");
      for (const code of ["ม72", "ม63", "ม32", "ม35", "ม31", "ม33", "ม34"]) {
        expect(resolveProductCode(code)).not.toBe(fahLan);
      }
    });
  });

  it("no alias silently folds มะม่วงฟ้าลั่น into another mango", () => {
    // PRODUCT_ALIASES (src/lib/summary/remaining-fruit.ts) affects business
    // identity, not just report labels. Short forms ฟ้าลั่น and มะม่วง would
    // collide with other products, and no operator evidence supports folding
    // มะม่วงฟ้าลั่น into any other mango — so this migration adds none.
    expect(resolveProductCode("ม73")).toBe("มะม่วงฟ้าลั่น");
    expect(resolveProductCode("ม73")).not.toBe(resolveProductCode("ม72")); // มะม่วงแก้วขมิ้น
    expect(resolveProductCode("ม73")).not.toBe(resolveProductCode("ม63")); // มะม่วงจิ้ว
    expect(resolveProductCode("ม73")).not.toBe(resolveProductCode("ม35")); // มหาชนก
  });

  it("no product code collision — ม73 appears exactly once in the full set", () => {
    const codes = PRODUCT_CODE_ENTRIES.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.filter((c) => c === "ม73")).toHaveLength(1);
    expect(codes.filter((c) => c === "ม72")).toHaveLength(1);
  });

  it("no pre-existing code changed by this extension", () => {
    expect(resolveProductCode("ม01")).toBe("กล้วยไข่");
    expect(resolveProductCode("ม54")).toBe("ไซมัส");
    expect(resolveProductCode("ม62")).toBe("แอปเปิ้ล");
    expect(resolveProductCode("ม71")).toBe("ลิ้นจี่");
    expect(resolveProductCode("ม72")).toBe("มะม่วงแก้วขมิ้น");
  });

  it("the composed migration-parity check still holds with the new INSERT block", () => {
    expect(migrationRows()).toEqual(csvRows());
  });
});

describe("dictionary extension 20260901093000 — ม74 (พุทราจีน)", () => {
  it("ม74 → พุทราจีน", () => {
    expect(resolveProductCode("ม74")).toBe("พุทราจีน");
  });

  describe("independence — a distinct jujube, not a merge of an existing one", () => {
    it("the four existing jujube codes keep their own identities", () => {
      expect(resolveProductCode("ม25")).toBe("พุทรา");
      expect(resolveProductCode("ม26")).toBe("พุทราไทย");
      expect(resolveProductCode("ม27")).toBe("พุทรานม");
      expect(resolveProductCode("ม28")).toBe("พุทรานมสด");
    });

    it("ม74 resolves to a name distinct from every other jujube code", () => {
      const chineseJujube = resolveProductCode("ม74");
      for (const code of ["ม25", "ม26", "ม27", "ม28"]) {
        expect(resolveProductCode(code)).not.toBe(chineseJujube);
      }
    });
  });

  it("no alias silently folds พุทราจีน into another jujube", () => {
    // PRODUCT_ALIASES (src/lib/summary/remaining-fruit.ts) folds business
    // identity, not just report labels, so an alias there would merge this
    // product's stock and money with a different one. The short form พุทรา
    // would collide with ม25 outright.
    expect(resolveProductCode("ม74")).not.toBe(resolveProductCode("ม25")); // พุทรา
    expect(resolveProductCode("ม74")).not.toBe(resolveProductCode("ม26")); // พุทราไทย
    expect(resolveProductCode("ม74")).not.toBe(resolveProductCode("ม27")); // พุทรานม
    expect(resolveProductCode("ม74")).not.toBe(resolveProductCode("ม28")); // พุทรานมสด
  });

  it("no product code collision — ม74 appears exactly once in the full set", () => {
    const codes = PRODUCT_CODE_ENTRIES.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.filter((c) => c === "ม74")).toHaveLength(1);
    expect(codes.filter((c) => c === "ม73")).toHaveLength(1);
  });

  it("ม74 was issued as the next code past ม73, not a reuse", () => {
    const mCodes = PRODUCT_CODE_ENTRIES
      .filter((e) => e.categoryCode === "ม")
      .map((e) => Number(e.code.slice(1)))
      .sort((a, b) => a - b);
    // ม104 was used in a withdrawn draft and is deliberately kept unused.
    // The issued codes still form a continuous sequence on either side.
    expect(mCodes).toContain(74);
    const expected = Array.from({ length: Math.max(...mCodes) }, (_, i) => i + 1)
      .filter(code => code !== 104);
    expect(mCodes).toEqual(expected);
  });

  it("no pre-existing code changed by this extension", () => {
    expect(resolveProductCode("ม01")).toBe("กล้วยไข่");
    expect(resolveProductCode("ม54")).toBe("ไซมัส");
    expect(resolveProductCode("ม62")).toBe("แอปเปิ้ล");
    expect(resolveProductCode("ม71")).toBe("ลิ้นจี่");
    expect(resolveProductCode("ม72")).toBe("มะม่วงแก้วขมิ้น");
    expect(resolveProductCode("ม73")).toBe("มะม่วงฟ้าลั่น");
  });

  it("the composed migration-parity check still holds with the new INSERT block", () => {
    expect(migrationRows()).toEqual(csvRows());
  });
});

describe("dictionary extension 20260908090000 — ม75–ม80 (six distinct ผลไม้)", () => {
  const NEW_CODES: Array<[string, string]> = [
    ["ม75", "มันแกว"],
    ["ม76", "องุ่นไร้ออส"],
    ["ม77", "แอปเปิ้ลแคระ"],
    ["ม78", "เมล่อนกล่อง"],
    ["ม79", "องุ่นลิ้นจี่"],
    ["ม80", "องุ่นจักรพรรดิ์"],
  ];

  for (const [code, canonicalName] of NEW_CODES) {
    it(`${code} → ${canonicalName}`, () => {
      expect(resolveProductCode(code)).toBe(canonicalName);
    });
  }

  describe("independence — six distinct products, not a merge of a lookalike", () => {
    it("the near-neighbour codes they must never fold into keep their own identities", () => {
      expect(resolveProductCode("ม62")).toBe("แอปเปิ้ล"); // vs ม77 แอปเปิ้ลแคระ
      expect(resolveProductCode("ม58")).toBe("องุ่นไร้เม็ด"); // vs ม76 องุ่นไร้ออส
      expect(resolveProductCode("ม71")).toBe("ลิ้นจี่"); // vs ม79 องุ่นลิ้นจี่
    });

    it("each new code resolves to a name distinct from its near neighbour", () => {
      expect(resolveProductCode("ม77")).not.toBe(resolveProductCode("ม62"));
      expect(resolveProductCode("ม76")).not.toBe(resolveProductCode("ม58"));
      expect(resolveProductCode("ม79")).not.toBe(resolveProductCode("ม71"));
    });

    it("the six resolve to six distinct canonical names", () => {
      const names = NEW_CODES.map(([code]) => resolveProductCode(code));
      expect(new Set(names).size).toBe(6);
      expect(names.every((name) => name !== null)).toBe(true);
    });
  });

  it("no product code collision — ม75–ม80 each appear exactly once in the full set", () => {
    const codes = PRODUCT_CODE_ENTRIES.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const [code] of NEW_CODES) {
      expect(codes.filter((c) => c === code)).toHaveLength(1);
    }
  });

  it("ม75–ม80 were issued contiguously with no reuse", () => {
    const mCodes = PRODUCT_CODE_ENTRIES
      .filter((e) => e.categoryCode === "ม")
      .map((e) => Number(e.code.slice(1)))
      .filter((code) => code <= 80)
      .sort((a, b) => a - b);
    expect(mCodes).toEqual(Array.from({ length: 80 }, (_, i) => i + 1));
  });

  it("no pre-existing code changed by this extension", () => {
    expect(resolveProductCode("ม01")).toBe("กล้วยไข่");
    expect(resolveProductCode("ม54")).toBe("ไซมัส");
    expect(resolveProductCode("ม68")).toBe("องุ่นคิมสัน");
    expect(resolveProductCode("ม74")).toBe("พุทราจีน");
  });

  it("the composed migration-parity check still holds with the new INSERT block", () => {
    expect(migrationRows()).toEqual(csvRows());
  });
});


describe("dictionary extension 20260918150000 — ม81-ม91 confirmed fruit identities", () => {
  const NEW_CODES: Array<[string, string]> = [
    ["ม81", "องุ่นไร้แดง"], ["ม82", "แอปเปิ้ลเขียว"], ["ม83", "สาลี่หิมะ"],
    ["ม84", "ไซมัสเก่า"], ["ม85", "แก้วมังกรเก่า"], ["ม86", "เขียวมรกตเก่า"],
    ["ม87", "มังคุดเก่า"], ["ม88", "มะม่วงฟ้าลั่นเก่า"], ["ม89", "เงาะเก่า"],
    ["ม90", "ลองกองเก่า"], ["ม91", "ทับทิมเก่า"],
  ];

  for (const [code, name] of NEW_CODES) {
    it(`${code} resolves to ${name}`, () => {
      expect(resolveProductCode(code)).toBe(name);
    });
  }

  it("keeps discounted old stock separate from normal product identities", () => {
    for (const [oldCode, normalCode] of [["ม84","ม54"],["ม85","ม05"],["ม86","ม31"],["ม87","ม38"],["ม88","ม73"],["ม89","ม10"],["ม90","ม39"],["ม91","ม15"]] as const) {
      expect(resolveProductCode(oldCode)).not.toBe(resolveProductCode(normalCode));
    }
  });

  it("keeps the ม namespace contiguous through ม91", () => {
    const codes = PRODUCT_CODE_ENTRIES
      .filter((e) => e.categoryCode === "ม")
      .map((e) => Number(e.code.slice(1)))
      .filter((code) => code <= 91)
      .sort((a,b) => a-b);
    expect(codes).toEqual(Array.from({ length: 91 }, (_, i) => i + 1));
  });
});

/**
 * Real PostgreSQL 17 proof for the Produce Product Code Dictionary migration.
 *
 * Three things need proving before this runs against Production:
 *
 *  1. the seed lands exactly as approved — 253 rows, the right namespace
 *     counts, the right canonical names, all enabled;
 *  2. a code is permanent — it cannot be deleted, renumbered, or repointed at
 *     another product, because either would silently rewrite the identity of
 *     every transaction already keyed by it;
 *  3. applying it twice changes nothing, and applying it at all leaves the
 *     produce history byte-for-byte where it was.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { PRODUCT_CODE_ENTRIES } from "./product-code/dictionary";

const ROOT = join(import.meta.dir, "..", "..", "..");
const WIN_PSQL = "C:\\Program Files\\PostgreSQL\\17\\bin\\psql.exe";
const PSQL = existsSync(WIN_PSQL) ? WIN_PSQL : "psql";
const PGHOST = process.env.PGHOST ?? "localhost";
const PGUSER = process.env.PGUSER ?? "postgres";
const PGPASSWORD = process.env.PGPASSWORD ?? "postgres";
const PGPORT = process.env.PGPORT ?? "5432";
const DATABASE = `pcd_${randomBytes(4).toString("hex")}`;
const DB_NAME_PATTERN = /^pcd_[a-f0-9]+$/;
const ALLOWED_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

const MIGRATION = join(
  ROOT, "supabase", "migrations", "20260813115826_produce_product_code_dictionary.sql",
);
// 20260818100000 corrects ม54's canonical_name (ไชมัส → ไซมัส) and seeds
// ม63-ม71. It is applied right after the base seed, same as it would run in
// Production, so every assertion below reflects the composed 262-row state.
const CLEANUP_MIGRATION = join(
  ROOT, "supabase", "migrations", "20260818105651_produce_product_dictionary_cleanup.sql",
);
// 20260824090000 adds one further code, ม72 (มะม่วงแก้วขมิ้น), on top of the
// cleanup migration. 20260827090000 then adds ม73 (มะม่วงฟ้าลั่น). Applied last,
// same order Production runs migrations in, so every assertion below reflects
// the composed 265-row state.
const KAEO_KHAMIN_MIGRATION = join(
  ROOT, "supabase", "migrations", "20260824185542_produce_product_dictionary_add_kaeo_khamin_mango.sql",
);
const FAH_LAN_MIGRATION = join(
  ROOT, "supabase", "migrations", "20260827055728_produce_product_dictionary_add_fah_lan_mango.sql",
);
const CHINESE_JUJUBE_MIGRATION = join(
  ROOT, "supabase", "migrations", "20260901093000_produce_product_dictionary_add_chinese_jujube.sql",
);
// 20260908090000 adds the six unclassified-fruit codes ม75–ม80. Applied last,
// same order Production runs migrations in, so every assertion below reflects
// the composed 271-row state.
const UNCLASSIFIED_FRUIT_MIGRATION = join(
  ROOT, "supabase", "migrations", "20260908090000_produce_product_dictionary_add_unclassified_fruit.sql",
);
const SEP18_FRUIT_MIGRATION = join(
  ROOT, "supabase", "migrations", "20260918150000_produce_product_dictionary_add_sep18_fruit.sql",
);
const OCT1_FRUIT_MIGRATION = join(
  ROOT, "supabase", "migrations", "20261001041100_produce_product_dictionary_sync_sep24_fruit_and_add_luk_plun.sql",
);
const OCT1_VEGETABLE_MIGRATION = join(
  ROOT, "supabase", "migrations", "20261001041200_produce_product_dictionary_sync_sep24_vegetables_and_add_oct1.sql",
);
const OCT1_DURIAN_MIGRATION = join(
  ROOT, "supabase", "migrations", "20261001041300_produce_product_dictionary_sync_sep24_durian.sql",
);
const OCT1_MUSHROOM_MIGRATION = join(
  ROOT, "supabase", "migrations", "20261001041400_produce_product_dictionary_add_hed_hom.sql",
);
const OCT5_VEGETABLE_MIGRATION = join(
  ROOT, "supabase", "migrations", "20261005100000_produce_product_dictionary_add_oct5_vegetables.sql",
);
const OCT5_MUSHROOM_MIGRATION = join(
  ROOT, "supabase", "migrations", "20261005100100_produce_product_dictionary_add_hed_khem_thong.sql",
);
const OCT16_FRUIT_MIGRATION = join(
  ROOT, "supabase", "migrations", "20261016113744_produce_product_dictionary_add_production_fruit_vocabulary.sql",
);
const GOLDEN_MELON_MIGRATION = join(ROOT, "supabase", "migrations", "20261208120000_produce_product_dictionary_add_golden_melon.sql");
const PURPLE_CABBAGE_MIGRATION = join(ROOT, "supabase", "migrations", "20261211130910_produce_product_dictionary_add_purple_cabbage.sql");
const HAK_MUK_BANANA_MIGRATION = join(ROOT, "supabase", "migrations", "20261211132355_produce_product_dictionary_add_hak_muk_banana.sql");
const LEMON_MIGRATION = join(ROOT, "supabase", "migrations", "20261216065221_produce_product_dictionary_add_lemon.sql");
const SIX_REVIEWED_ITEMS_MIGRATION = join(ROOT, "supabase", "migrations", "20261222025502_produce_product_dictionary_add_six_reviewed_items.sql");
const YOUNG_PEPPER_MIGRATION = join(ROOT, "supabase", "migrations", "20261223130110_produce_product_dictionary_add_young_pepper.sql");
const DEC24_FRUITS_MIGRATION = join(ROOT, "supabase", "migrations", "20261225034702_produce_product_dictionary_add_three_dec24_fruits.sql");
const REVIEWED_INGREDIENTS_MIGRATION = join(ROOT, "supabase", "migrations", "20261211132356_produce_product_dictionary_add_reviewed_vegetable_ingredients.sql");
const REVIEWED_VEGETABLES_MIGRATION = join(ROOT, "supabase", "migrations", "20261212233904_produce_product_dictionary_add_reviewed_vegetables.sql");
const HONSHIMEJI_MIGRATION = join(ROOT, "supabase", "migrations", "20261212233909_produce_product_dictionary_add_honshimeji.sql");
const DEC13_DRIED_GOODS_MIGRATION = join(ROOT, "supabase", "migrations", "20261213174642_produce_product_dictionary_add_dec13_dried_goods.sql");
const DEC13_MUSHROOM_MIGRATION = join(ROOT, "supabase", "migrations", "20261213174637_produce_product_dictionary_add_dec13_mushroom.sql");
const DEC13_VEGETABLES_MIGRATION = join(ROOT, "supabase", "migrations", "20261213174632_produce_product_dictionary_add_dec13_vegetables.sql");
const MARKET_VEGETABLE_SKUS_MIGRATION = join(
  ROOT, "supabase", "migrations", "20260909030000_produce_product_dictionary_add_market_vegetable_skus.sql",
);
const MARKET_FISH_SKU_MIGRATION = join(
  ROOT, "supabase", "migrations", "20260909030100_produce_product_dictionary_add_market_fish_sku.sql",
);
const BOOTSTRAP = join(
  ROOT, "supabase", "tests", "produce_product_code_dictionary_bootstrap.sql",
);

function assertSafe(): void {
  if (process.env.ALLOW_DISPOSABLE_POSTGRES_TESTS !== "1") {
    throw new Error("migration-product-code-dictionary.pg.test.ts requires ALLOW_DISPOSABLE_POSTGRES_TESTS=1");
  }
  if (!ALLOWED_HOSTS.has(PGHOST)) throw new Error(`refusing PGHOST=${PGHOST}`);
  if (!DB_NAME_PATTERN.test(DATABASE)) throw new Error(`refusing database=${DATABASE}`);
}

type PsqlResult = { code: number; stdout: string; stderr: string };

async function psql(args: string[], database = DATABASE, stdin?: string): Promise<PsqlResult> {
  const proc = Bun.spawn([PSQL, "-X", ...args], {
    cwd: ROOT,
    stdin: stdin === undefined ? undefined : new TextEncoder().encode(stdin),
    // Thai canonical names are the whole point of this table; without an
    // explicit UTF-8 client encoding a Windows psql returns question marks.
    env: { ...process.env, PGHOST, PGUSER, PGPASSWORD, PGPORT, PGDATABASE: database, PGCLIENTENCODING: "UTF8" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function run(sql: string, database = DATABASE): Promise<PsqlResult> {
  return psql(["-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"], database, sql);
}

async function scalar(sql: string, database = DATABASE): Promise<string> {
  const result = await run(sql, database);
  if (result.code !== 0) throw new Error(`${result.stderr || result.stdout}\nSQL: ${sql}`);
  return result.stdout.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
}

async function expectFailure(sql: string): Promise<string> {
  const result = await run(sql);
  expect(result.code, `expected failure but succeeded:\n${sql}`).not.toBe(0);
  return `${result.stderr}${result.stdout}`;
}

async function apply(file: string, database = DATABASE): Promise<void> {
  const result = await psql(["-v", "ON_ERROR_STOP=1", "-f", file], database);
  expect(result.code, `${file}\n${result.stderr}\n${result.stdout}`).toBe(0);
}

async function probe(): Promise<boolean> {
  if (process.env.ALLOW_DISPOSABLE_POSTGRES_TESTS !== "1" || !ALLOWED_HOSTS.has(PGHOST)) return false;
  try {
    const result = await psql(["-tAc", "SHOW server_version_num"], "postgres");
    return result.code === 0 && Number(result.stdout.trim()) >= 170000;
  } catch {
    return false;
  }
}

const pgAvailable = await probe();
let databaseCreated = false;
if (!pgAvailable && process.env.REQUIRE_PRODUCT_CODE_POSTGRES === "1") {
  throw new Error("REQUIRE_PRODUCT_CODE_POSTGRES=1 but the PostgreSQL 17 harness is unavailable");
}

/** Captured before the migration, compared after — history must not move. */
let historyFingerprint = "";

describe.skipIf(!pgAvailable)("Produce Product Code Dictionary on PostgreSQL 17", () => {
  beforeAll(async () => {
    assertSafe();
    const created = await psql(["-d", "postgres", "-c", `CREATE DATABASE ${DATABASE}`], "postgres");
    expect(created.code, created.stderr).toBe(0);
    databaseCreated = true;

    await apply(BOOTSTRAP);
    historyFingerprint = await scalar(`
      SELECT count(*)::text || ':' || md5(string_agg(
        product_name || '|' || quantity || '|' || price_per_unit || '|' || transaction_date,
        E'\n' ORDER BY product_name))
      FROM public.produce_transactions`);

    await apply(MIGRATION);
    await apply(CLEANUP_MIGRATION);
    await apply(KAEO_KHAMIN_MIGRATION);
    await apply(FAH_LAN_MIGRATION);
    await apply(CHINESE_JUJUBE_MIGRATION);
    await apply(UNCLASSIFIED_FRUIT_MIGRATION);
    await apply(MARKET_VEGETABLE_SKUS_MIGRATION);
    await apply(MARKET_FISH_SKU_MIGRATION);
    await apply(SEP18_FRUIT_MIGRATION);
    await apply(OCT1_FRUIT_MIGRATION);
    await apply(OCT1_VEGETABLE_MIGRATION);
    await apply(OCT1_DURIAN_MIGRATION);
    await apply(OCT1_MUSHROOM_MIGRATION);
    await apply(OCT5_VEGETABLE_MIGRATION);
    await apply(OCT5_MUSHROOM_MIGRATION);
    await apply(OCT16_FRUIT_MIGRATION);
    await apply(GOLDEN_MELON_MIGRATION);
    await apply(PURPLE_CABBAGE_MIGRATION);
    await apply(HAK_MUK_BANANA_MIGRATION);
    await apply(REVIEWED_INGREDIENTS_MIGRATION);
    await apply(REVIEWED_VEGETABLES_MIGRATION);
    await apply(HONSHIMEJI_MIGRATION);
    await apply(DEC13_DRIED_GOODS_MIGRATION);
    await apply(DEC13_MUSHROOM_MIGRATION);
    await apply(DEC13_VEGETABLES_MIGRATION);
    await apply(LEMON_MIGRATION);
    await apply(SIX_REVIEWED_ITEMS_MIGRATION);
    await apply(YOUNG_PEPPER_MIGRATION);
    await apply(DEC24_FRUITS_MIGRATION);
  });

  afterAll(async () => {
    if (!databaseCreated) return;
    await psql(["-d", "postgres", "-c", `DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`], "postgres");
  });

  // ── The seed is the approved dictionary ───────────────────────────────────

  test("seeds exactly the 361 approved codes including the reviewed additions, all enabled", async () => {
    expect(await scalar("SELECT count(*)::text FROM public.produce_product_codes")).toBe("361");
    expect(await scalar(
      "SELECT count(*)::text FROM public.produce_product_codes WHERE code_enabled",
    )).toBe("361");
  });

  test("keeps the approved namespace ranges", async () => {
    const rows = await scalar(`
      SELECT string_agg(category_code || '=' || n, ',' ORDER BY category_code)
      FROM (
        SELECT category_code, count(*) AS n
        FROM public.produce_product_codes GROUP BY category_code
      ) t`);
    expect(rows).toBe("ท=27,ป=38,ผ=171,พ=7,ม=110,ห=8");
  });

  test("stores the canonical name of every code exactly as approved", async () => {
    // The whole dictionary, not a sample: a single mistyped canonical name is a
    // product identity that will never match what an operator types.
    // Compared as a map, not a sorted string: Thai orders differently under the
    // database collation than it does in JavaScript, and this test is about the
    // mapping being right, not about anybody's sort order.
    const actual = JSON.parse(await scalar(
      "SELECT jsonb_object_agg(product_code, canonical_name)::text FROM public.produce_product_codes",
    )) as Record<string, string>;

    const expected = Object.fromEntries(
      PRODUCT_CODE_ENTRIES.map((e) => [e.code, e.canonicalName]),
    );

    expect(actual).toEqual(expected);
  });

  test("resolves representative codes across every namespace", async () => {
    for (const [code, name] of [
      ["ม02", "กล้วยน้ำว้า"], ["ม72", "มะม่วงแก้วขมิ้น"], ["ม73", "มะม่วงฟ้าลั่น"],
      ["ม81", "องุ่นไร้แดง"], ["ม84", "ไซมัสเก่า"], ["ม91", "ทับทิมเก่า"],
      ["ม99", "ส้มจีน"], ["ม100", "ส้มสายน้ำผึ้ง"],
      ["ม101", "กล้วยเล็บมือนาง"], ["ม102", "มะขามป้อม"], ["ม103", "แตงสีทอง"], ["ม106", "เลมอน"],
      ["ผ09", "กะหล่ำปลี"], ["ผ149", "กะหล่ำปลีม่วง"], ["ผ129", "มะเขือม่วง"], ["ป37", "ปลาทู"],
      ["ผ165", "ผัดกาดดำ"], ["ผ166", "แตงญี่ปุ่น"], ["ห08", "เห็ดแพค"], ["ป38", "แคบหมู"],
      ["ผ162", "ข้าวโพด"], ["ผ163", "มะระลูก"], ["ผ164", "ดอกสลิด"], ["ห07", "เห็ดฮิเมจิ"],
      ["ท26", "ภูเขาไฟลูกค้าเคลม"], ["ห04", "เห็ดออรินจิ"], ["พ07", "มะระถุง"],
    ]) {
      expect(await scalar(
        `SELECT canonical_name FROM public.produce_product_codes WHERE product_code = '${code}'`,
      )).toBe(name);
    }
  });

  // ── A code is permanent ───────────────────────────────────────────────────

  test("refuses to delete a released code", async () => {
    const error = await expectFailure(
      "DELETE FROM public.produce_product_codes WHERE product_code = 'ม02'",
    );
    expect(error).toContain("must not be deleted");
    expect(await scalar("SELECT count(*)::text FROM public.produce_product_codes")).toBe("361");
  });

  test("refuses to repoint a code at a different product", async () => {
    const error = await expectFailure(
      "UPDATE public.produce_product_codes SET canonical_name = 'ทุเรียน' WHERE product_code = 'ม02'",
    );
    expect(error).toContain("identity is immutable");
    expect(await scalar(
      "SELECT canonical_name FROM public.produce_product_codes WHERE product_code = 'ม02'",
    )).toBe("กล้วยน้ำว้า");
  });

  test("refuses to renumber a code", async () => {
    // ม104 is free; the guard rejects renumbering before checking the target.
    const error = await expectFailure(
      "UPDATE public.produce_product_codes SET product_code = 'ม104' WHERE product_code = 'ม02'",
    );
    expect(error).toContain("identity is immutable");
  });

  test("allows retiring a code without touching its product", async () => {
    await scalar(
      "UPDATE public.produce_product_codes SET code_enabled = false WHERE product_code = 'พ07' RETURNING '1'",
    );
    expect(await scalar(
      "SELECT code_enabled::text || ':' || canonical_name FROM public.produce_product_codes WHERE product_code = 'พ07'",
    )).toBe("false:มะระถุง");

    // Put it back so the later re-apply assertion sees the seeded state.
    await scalar(
      "UPDATE public.produce_product_codes SET code_enabled = true WHERE product_code = 'พ07' RETURNING '1'",
    );
  });

  test("refuses a malformed or mis-prefixed code", async () => {
    expect(await expectFailure(`
      INSERT INTO public.produce_product_codes (product_code, category_code, category_name, canonical_name)
      VALUES ('ก01', 'ก', 'ผลไม้', 'ทดสอบ')`)).toContain("violates check constraint");

    // Use the first unissued code so only the malformed prefix can fail.
    expect(await expectFailure(`
      INSERT INTO public.produce_product_codes (product_code, category_code, category_name, canonical_name)
      VALUES ('ม104', 'ผ', 'ผลไม้', 'ทดสอบ')`)).toContain("produce_product_codes_category_prefix");
  });

  test("refuses a duplicate code", async () => {
    expect(await expectFailure(`
      INSERT INTO public.produce_product_codes (product_code, category_code, category_name, canonical_name)
      VALUES ('ม02', 'ม', 'ผลไม้', 'อย่างอื่น')`)).toContain("duplicate key");
  });

  // ── Deploy safety ─────────────────────────────────────────────────────────

  test("is repeat-safe — applying the base migration again is a no-op", async () => {
    // Deliberately an ISOLATED database, not the shared DATABASE this describe
    // block otherwise uses. The base migration's own baked-in postflight check
    // asserts the table holds EXACTLY 253 rows — true only before any later
    // migration has added to it. In real deployment 20260813090000 is never
    // re-executed after 20260818100000 already ran (each migration file
    // applies exactly once, tracked by the migration runner), so re-running it
    // atop the shared DATABASE here — which by this point also has the
    // cleanup migration's 262 rows — would fail that assertion for a scenario
    // that cannot happen in Production. This isolated database proves the
    // narrower, real property: the base migration alone is idempotent.
    //
    // The cleanup migration's own repeat-safety (it RAISEs a clear "already
    // applied" notice rather than silently re-running) is proven in
    // migration-product-dictionary-cleanup.pg.test.ts, not here.
    const isolated = `pcd_repeat_${randomBytes(4).toString("hex")}`;
    const created = await psql(["-d", "postgres", "-c", `CREATE DATABASE ${isolated}`], "postgres");
    expect(created.code, created.stderr).toBe(0);
    try {
      await apply(MIGRATION, isolated);
      await apply(MIGRATION, isolated);
      expect(await scalar(
        `SELECT count(*)::text FROM public.produce_product_codes`, isolated,
      )).toBe("253");
      expect(await scalar(
        `SELECT canonical_name FROM public.produce_product_codes WHERE product_code = 'ม02'`, isolated,
      )).toBe("กล้วยน้ำว้า");
    } finally {
      await psql(["-d", "postgres", "-c", `DROP DATABASE IF EXISTS ${isolated} WITH (FORCE)`], "postgres");
    }
  });

  test("leaves the produce history exactly as it found it", async () => {
    const after = await scalar(`
      SELECT count(*)::text || ':' || md5(string_agg(
        product_name || '|' || quantity || '|' || price_per_unit || '|' || transaction_date,
        E'\n' ORDER BY product_name))
      FROM public.produce_transactions`);

    expect(after).toBe(historyFingerprint);
  });

  test("recent catalog migrations are idempotent on the real dictionary schema", async () => {
    const snapshot = "SELECT jsonb_agg(to_jsonb(p) ORDER BY product_code)::text FROM public.produce_product_codes p";
    const before = await scalar(snapshot);
    await apply(GOLDEN_MELON_MIGRATION);
    await apply(PURPLE_CABBAGE_MIGRATION);
    await apply(HAK_MUK_BANANA_MIGRATION);
    await apply(REVIEWED_INGREDIENTS_MIGRATION);
    await apply(REVIEWED_VEGETABLES_MIGRATION);
    await apply(HONSHIMEJI_MIGRATION);
    await apply(DEC13_DRIED_GOODS_MIGRATION);
    await apply(DEC13_MUSHROOM_MIGRATION);
    await apply(DEC13_VEGETABLES_MIGRATION);
    await apply(LEMON_MIGRATION);
    await apply(SIX_REVIEWED_ITEMS_MIGRATION);
    await apply(YOUNG_PEPPER_MIGRATION);
    await apply(DEC24_FRUITS_MIGRATION);
    expect(await scalar(snapshot)).toBe(before);
  });

  test("is readable by service_role and nobody else", async () => {
    expect(await scalar(`
      SELECT privilege_type FROM information_schema.role_table_grants
      WHERE table_name = 'produce_product_codes' AND grantee = 'service_role'`)).toBe("SELECT");

    expect(await scalar(`
      SELECT count(*)::text FROM information_schema.role_table_grants
      WHERE table_name = 'produce_product_codes' AND grantee IN ('anon', 'authenticated', 'PUBLIC')`))
      .toBe("0");

    expect(await scalar(`
      SELECT relrowsecurity::text FROM pg_class
      WHERE oid = 'public.produce_product_codes'::regclass`)).toBe("true");
  });
});

const CATALOG_EXTENSION_CODES = new Set([
  "ม99", "ม100", "ม101", "ม102", "ม103", "ม105", "ม106",
  "ม107", "ม108", "ผ167", "ผ168", "ผ169", "ผ170", "ผ171",
  "ม109", "ม110", "ม111",
  ...Array.from({ length: 18 }, (_, i) => `ผ${149 + i}`), "ห07", "ห08", "ป38",
]);
const CATALOG_SNAPSHOT = "SELECT jsonb_agg(to_jsonb(p) ORDER BY product_code)::text FROM public.produce_product_codes p";

// A disposable five-column catalog lets fixtures model drift that the real
// immutable-identity trigger correctly prevents normal writers from creating.
async function withCatalogBaseline(setup: string, check: (database: string) => Promise<void>): Promise<void> {
  assertSafe();
  const database = `pcd_${randomBytes(4).toString("hex")}`;
  if (!DB_NAME_PATTERN.test(database)) throw new Error(`refusing database=${database}`);
  const created = await psql(["-d", "postgres", "-c", `CREATE DATABASE ${database}`], "postgres");
  expect(created.code, created.stderr).toBe(0);
  try {
    const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
    const seed = PRODUCT_CODE_ENTRIES.filter((entry) => !CATALOG_EXTENSION_CODES.has(entry.code))
      .map((entry) => `(${[entry.code, entry.categoryCode, entry.category, entry.canonicalName].map(quote).join(",")},${entry.enabled})`)
      .join(",\n");
    const result = await run(`
      CREATE TABLE public.produce_product_codes (
        product_code text PRIMARY KEY, category_code text NOT NULL,
        category_name text NOT NULL, canonical_name text NOT NULL, code_enabled boolean NOT NULL
      );
      INSERT INTO public.produce_product_codes VALUES ${seed};
      ${setup}`, database);
    expect(result.code, result.stderr).toBe(0);
    await check(database);
  } finally {
    const dropped = await psql(["-d", "postgres", "-c", `DROP DATABASE ${database} WITH (FORCE)`], "postgres");
    expect(dropped.code, dropped.stderr).toBe(0);
  }
}

describe.skipIf(!pgAvailable)("Oct 16 fruit migration guards on disposable PostgreSQL 17", () => {
  test("accepts a partial exact application and inserts only the missing codes", async () => {
    await withCatalogBaseline("INSERT INTO public.produce_product_codes VALUES ('ม100','ม','ผลไม้','ส้มสายน้ำผึ้ง',true);", async (database) => {
      await apply(OCT16_FRUIT_MIGRATION, database);
      expect(await scalar("SELECT count(*) FROM public.produce_product_codes", database)).toBe("327");
      const before = await scalar(CATALOG_SNAPSHOT, database);
      await apply(OCT16_FRUIT_MIGRATION, database);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });

  test.each([
    ["conflicting canonical name", "INSERT INTO public.produce_product_codes VALUES ('ม102','ม','ผลไม้','สินค้าอื่น',true);", "different identity"],
    ["conflicting category code", "INSERT INTO public.produce_product_codes VALUES ('ม100','พ','ผลไม้','ส้มสายน้ำผึ้ง',true);", "different identity"],
    ["conflicting category name", "INSERT INTO public.produce_product_codes VALUES ('ม101','ม','รายการพิเศษ','กล้วยเล็บมือนาง',true);", "different identity"],
    ["disabled reserved code", "INSERT INTO public.produce_product_codes VALUES ('ม99','ม','ผลไม้','ส้มจีน',false);", "enabled state"],
    ["duplicate identity under another code", "INSERT INTO public.produce_product_codes VALUES ('พ08','พ','รายการพิเศษ','ส้มจีน',true);", "another code"],
    ["missing predecessor", "DELETE FROM public.produce_product_codes WHERE product_code = 'ม98';", "predecessor mismatch"],
    ["missing earlier code", "DELETE FROM public.produce_product_codes WHERE product_code = 'ม01';", "catalog drift"],
    ["unexpected extra fruit code", "INSERT INTO public.produce_product_codes VALUES ('ม103','ม','ผลไม้','สินค้าอื่น',true);", "catalog drift"],
    ["postflight mismatch", `
      CREATE FUNCTION skip_last_fruit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.product_code = 'ม102' THEN RETURN NULL; END IF; RETURN NEW; END $$;
      CREATE TRIGGER skip_last_fruit BEFORE INSERT ON public.produce_product_codes
        FOR EACH ROW EXECUTE FUNCTION skip_last_fruit();`, "mapping mismatch"],
  ])("aborts atomically for %s", async (_label, setup, error) => {
    await withCatalogBaseline(setup, async (database) => {
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(OCT16_FRUIT_MIGRATION, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

describe.skipIf(!pgAvailable)("golden melon catalog guards on disposable PostgreSQL 17", () => {
  test.each([
    ["code collision", "('ม103','ม','ผลไม้','สินค้าอื่น',true)", "code collision"],
    ["name collision", "('ม104','ม','ผลไม้','แตงสีทอง',true)", "another code"],
  ])("aborts without modifying the catalog on %s", async (_case, inserted, error) => {
    await withCatalogBaseline("", async (database) => {
      await apply(OCT16_FRUIT_MIGRATION, database);
      expect((await run(`INSERT INTO public.produce_product_codes VALUES ${inserted}`, database)).code).toBe(0);
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(GOLDEN_MELON_MIGRATION, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

describe.skipIf(!pgAvailable)("purple cabbage catalog guards on disposable PostgreSQL 17", () => {
  test.each([
    ["code collision", "('ผ149','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','ผักอื่น',true)", "code collision"],
    ["name collision", "('ผ150','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','กะหล่ำปลีม่วง',true)", "another code"],
  ])("aborts without modifying the catalog on %s", async (_case, inserted, error) => {
    await withCatalogBaseline("", async (database) => {
      expect((await run(`INSERT INTO public.produce_product_codes VALUES ${inserted}`, database)).code).toBe(0);
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(PURPLE_CABBAGE_MIGRATION, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

describe.skipIf(!pgAvailable)("follow-up catalog registration guards on disposable PostgreSQL 17", () => {
  test.each([
    ["banana code collision", HAK_MUK_BANANA_MIGRATION, "('ม105','ม','ผลไม้','ผลไม้ตัวอย่าง',true)", "code collision"],
    ["banana name collision", HAK_MUK_BANANA_MIGRATION, "('ม106','ม','ผลไม้','กล้วยหักมุก',true)", "another code"],
    ["ingredient code collision", REVIEWED_INGREDIENTS_MIGRATION, "('ผ161','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','ผักตัวอย่าง',true)", "code collision"],
    ["ingredient name collision", REVIEWED_INGREDIENTS_MIGRATION, "('ผ162','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','เต้าหู้แผ่น',true)", "another code"],
  ])("leaves every catalog row unchanged on %s", async (_case, migration, inserted, error) => {
    await withCatalogBaseline("", async (database) => {
      await apply(OCT16_FRUIT_MIGRATION, database);
      await apply(GOLDEN_MELON_MIGRATION, database);
      await apply(PURPLE_CABBAGE_MIGRATION, database);
      expect((await run(`INSERT INTO public.produce_product_codes VALUES ${inserted}`, database)).code).toBe(0);
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(migration, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

describe.skipIf(!pgAvailable)("reviewed vegetable and mushroom registration guards", () => {
  test.each([
    [REVIEWED_VEGETABLES_MIGRATION, "('ผ163','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','ผักตัวอย่าง',false)", "code collision"],
    [REVIEWED_VEGETABLES_MIGRATION, "('ผ999','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร',' มะระลูก ',true)", "another code"],
    [HONSHIMEJI_MIGRATION, "('ห07','ห','เห็ด','เห็ดตัวอย่าง',false)", "code collision"],
    [HONSHIMEJI_MIGRATION, "('ห99','ห','เห็ด',' เห็ดฮิเมจิ ',true)", "another code"],
    [DEC13_VEGETABLES_MIGRATION, "('ผ166','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','สินค้าตัวอย่าง',false)", "code collision"],
    [DEC13_VEGETABLES_MIGRATION, "('ผ999','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร',' แตงญี่ปุ่น ',true)", "another code"],
    [DEC13_MUSHROOM_MIGRATION, "('ห08','ห','เห็ด','สินค้าตัวอย่าง',false)", "code collision"],
    [DEC13_MUSHROOM_MIGRATION, "('ห99','ห','เห็ด',' เห็ดแพค ',true)", "another code"],
    [DEC13_DRIED_GOODS_MIGRATION, "('ป38','ป','ปลา / อาหารแห้ง / ของแห้ง','สินค้าตัวอย่าง',false)", "code collision"],
    [DEC13_DRIED_GOODS_MIGRATION, "('ป99','ป','ปลา / อาหารแห้ง / ของแห้ง',' แคบหมู ',true)", "another code"],
  ])("aborts atomically on %s with conflicting row %s", async (migration, inserted, error) => {
    await withCatalogBaseline("", async (database) => {
      await apply(OCT16_FRUIT_MIGRATION, database);
      await apply(GOLDEN_MELON_MIGRATION, database);
      await apply(PURPLE_CABBAGE_MIGRATION, database);
      await apply(REVIEWED_INGREDIENTS_MIGRATION, database);
      if (migration === DEC13_VEGETABLES_MIGRATION) await apply(REVIEWED_VEGETABLES_MIGRATION, database);
      if (migration === DEC13_MUSHROOM_MIGRATION) await apply(HONSHIMEJI_MIGRATION, database);
      expect((await run(`INSERT INTO public.produce_product_codes VALUES ${inserted}`, database)).code).toBe(0);
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(migration, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

describe.skipIf(!pgAvailable)("lemon catalog registration guards", () => {
  test.each([
    ["a disabled code collision", "INSERT INTO public.produce_product_codes VALUES ('ม106','ม','ผลไม้','ผลไม้ตัวอย่าง',false)", "code collision"],
    ["a canonical name under another code", "INSERT INTO public.produce_product_codes VALUES ('ม107','ม','ผลไม้',' เลมอน ',true)", "another code"],
    ["a missing predecessor", "DELETE FROM public.produce_product_codes WHERE product_code = 'ม105'", "predecessor mismatch"],
  ])("rolls back on %s", async (_case, drift, error) => {
    await withCatalogBaseline("", async (database) => {
      await apply(OCT16_FRUIT_MIGRATION, database);
      await apply(GOLDEN_MELON_MIGRATION, database);
      await apply(HAK_MUK_BANANA_MIGRATION, database);
      expect((await run(drift, database)).code).toBe(0);
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(LEMON_MIGRATION, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

describe.skipIf(!pgAvailable)("six reviewed catalog additions", () => {
  test.each([
    ["occupied code", "('ผ167','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','ผักตัวอย่าง',false)", "code collision"],
    ["occupied name", "('ม999','ม','ผลไม้',' แอปเปิ้ลนางฟ้า ',true)", "another code"],
  ])("leaves the entire dictionary unchanged on %s", async (_case, collision, error) => {
    await withCatalogBaseline(`
      INSERT INTO public.produce_product_codes VALUES
        ('ม106','ม','ผลไม้','เลมอน',true),
        ('ผ166','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','แตงญี่ปุ่น',true),
        ${collision};
    `, async (database) => {
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(SIX_REVIEWED_ITEMS_MIGRATION, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

describe.skipIf(!pgAvailable)("young pepper catalog registration", () => {
  test.each([
    ["occupied code", "('ผ171','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','ผักตัวอย่าง',false)", "code collision"],
    ["occupied name", "('ผ999','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร',' พริกไทยอ่อน ',true)", "another code"],
  ])("preserves existing rows on %s", async (_case, collision, error) => {
    await withCatalogBaseline(`
      INSERT INTO public.produce_product_codes VALUES
        ('ผ170','ผ','ผัก / สมุนไพร / เครื่องประกอบอาหาร','ผักกาดแก้ว',true),
        ${collision};
    `, async (database) => {
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(YOUNG_PEPPER_MIGRATION, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

describe.skipIf(!pgAvailable)("reviewed Dec 24 fruit registration", () => {
  test.each([
    ["occupied code", "('ม110','ม','ผลไม้','ผลไม้ตัวอย่าง',false)", "code collision"],
    ["occupied name", "('ม999','ม','ผลไม้',' ละมุด ',true)", "another code"],
  ])("preserves all rows on %s", async (_case, collision, error) => {
    await withCatalogBaseline(`
      INSERT INTO public.produce_product_codes VALUES
        ('ม108','ม','ผลไม้','มะม่วงเบา',true),
        ${collision};
    `, async (database) => {
      const before = await scalar(CATALOG_SNAPSHOT, database);
      const result = await run(readFileSync(DEC24_FRUITS_MIGRATION, "utf8"), database);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(await scalar(CATALOG_SNAPSHOT, database)).toBe(before);
    });
  });
});

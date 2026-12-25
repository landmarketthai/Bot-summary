/**
 * PostgreSQL 17 proof for 20261225130000_produce_name_corrections.sql,
 * 20261225140000_produce_name_corrections_round_scope.sql and
 * 20261225150000_produce_name_corrections_follow.sql: the append-only
 * correction table and the corrected name in the produce views.
 * Plain SQL only, so it also runs where plpgsql cannot be loaded.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..", "..");
const MIGRATIONS = join(ROOT, "supabase", "migrations");
const MIGRATION = join(MIGRATIONS, "20261225130000_produce_name_corrections.sql");
const ROUND_SCOPE = join(MIGRATIONS, "20261225140000_produce_name_corrections_round_scope.sql");
const FOLLOW = join(MIGRATIONS, "20261225150000_produce_name_corrections_follow.sql");
const PREVIOUS_VIEWS = join(MIGRATIONS, "20260809045345_p2e_accountability_round_identity_expand.sql");
const WIN_PSQL = "C:\\Program Files\\PostgreSQL\\17\\bin\\psql.exe";
const PSQL = existsSync(WIN_PSQL) ? WIN_PSQL : "psql";
const PGHOST = process.env.PGHOST ?? "localhost";
const DATABASE = `mig_${randomBytes(4).toString("hex")}`;
const ALLOWED_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const enabled = process.env.ALLOW_DISPOSABLE_POSTGRES_TESTS === "1" && ALLOWED_HOSTS.has(PGHOST);

const ITEM_A = "00000000-0000-4000-8000-00000000000a";
const ITEM_B = "00000000-0000-4000-8000-00000000000b";
/** Saved by a test, after the answers it checks. */
const LATER = "00000000-0000-4000-8000-00000000000c";
const ELSEWHERE = "00000000-0000-4000-8000-00000000000d";
const ROUND = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ROUND = "00000000-0000-4000-8000-0000000000a2";
const SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER_SESSION = "00000000-0000-4000-8000-000000000002";

async function psql(args: string[], database = DATABASE, stdin?: string) {
  const proc = Bun.spawn([PSQL, "-X", "-v", "ON_ERROR_STOP=1", ...args], {
    cwd: ROOT,
    stdin: stdin === undefined ? undefined : new TextEncoder().encode(stdin),
    env: {
      ...process.env,
      PGHOST,
      PGUSER: process.env.PGUSER ?? "postgres",
      PGPASSWORD: process.env.PGPASSWORD ?? "postgres",
      PGPORT: process.env.PGPORT ?? "5432",
      PGDATABASE: database,
      PGCLIENTENCODING: "UTF8",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout: stdout.replaceAll("\r", "").trim(), stderr };
}

const run = (sql: string) => psql(["-qtA", "-f", "-"], DATABASE, sql);

async function query(sql: string): Promise<string> {
  const result = await run(sql);
  if (result.code !== 0) throw new Error(`${result.stderr}\nSQL: ${sql}`);
  return result.stdout;
}

/** The views as they stood before this migration, taken from the real file. */
function previousViewSql(): string {
  const source = readFileSync(PREVIOUS_VIEWS, "utf8");
  const start = source.indexOf("CREATE OR REPLACE VIEW public.produce_transactions_all AS");
  const end = source.indexOf("COMMENT ON COLUMN public.pending_sessions.accountability_round_id");
  return source.slice(start, end);
}

const BOOTSTRAP = `
SELECT 'CREATE ROLE anon NOLOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')\\gexec
SELECT 'CREATE ROLE authenticated NOLOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')\\gexec
SELECT 'CREATE ROLE service_role NOLOGIN BYPASSRLS' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role')\\gexec
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE public.accountability_rounds (id uuid PRIMARY KEY);
CREATE TABLE public.raw_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), raw_text text);
CREATE TABLE public.produce_sessions (
  id uuid PRIMARY KEY, raw_message_id uuid REFERENCES public.raw_messages(id), session_date date,
  transaction_time text, session_title text, staff_name text, sender_name text,
  created_at timestamptz NOT NULL DEFAULT now(), session_kind text, declared_transaction_type text,
  voided_at timestamptz, voided_by text, void_reason text, replacement_session_id uuid,
  accountability_round_id uuid
);
CREATE TABLE public.produce_items (
  id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES public.produce_sessions(id) ON DELETE CASCADE,
  item_number integer, product_name text NOT NULL, price_per_unit numeric, quantity numeric, unit text,
  section text, transaction_type text, item_hash text, created_at timestamptz NOT NULL DEFAULT now(),
  basis_quantity numeric, basis_unit text, basis_price numeric
);
${previousViewSql()}
GRANT SELECT ON public.produce_transactions_all, public.produce_transactions TO service_role;
INSERT INTO public.accountability_rounds (id) VALUES ('${ROUND}'), ('${OTHER_ROUND}');
INSERT INTO public.produce_sessions (id, session_date, session_title, staff_name, accountability_round_id)
  VALUES ('${SESSION}', '2026-12-25', 'ตลาด', 'ดำ', '${ROUND}'),
         ('${OTHER_SESSION}', '2026-12-25', 'ตลาดอื่น', 'ดำ', '${OTHER_ROUND}');
INSERT INTO public.produce_items (id, session_id, item_number, product_name, price_per_unit, quantity, unit, transaction_type)
  VALUES ('${ITEM_A}', '${SESSION}', 1, 'กะหล่ำม่วง', 20, 3, 'หัว', 'เบิก'),
         ('${ITEM_B}', '${SESSION}', 2, 'แก้วแดง', 30, 2, 'โล', 'เบิก'),
         ('${ELSEWHERE}', '${OTHER_SESSION}', 1, 'กะหล่ำม่วง', 20, 3, 'หัว', 'เบิก');
-- Supabase grants new objects to the API roles by default; the migration must undo that.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
`;

const SNAPSHOT = `
SELECT * FROM public.produce_transactions_all ORDER BY id;
SELECT * FROM public.produce_transactions ORDER BY id;
SELECT c.relname, c.relacl, c.reloptions, a.attnum, a.attname, format_type(a.atttypid, a.atttypmod)
FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
WHERE c.relname IN ('produce_transactions_all', 'produce_transactions') AND a.attnum > 0
ORDER BY c.relname, a.attnum;
`;

function insert(options: {
  item?: string; canonical?: string | null; event?: string; at?: string; decidedBy?: string; round?: string;
} = {}): string {
  const {
    item = ITEM_A, canonical = "กะหล่ำปลีม่วง", event = "e1", at = "2026-12-25T10:00:00Z",
    decidedBy = "person", round,
  } = options;
  return `INSERT INTO public.produce_name_corrections
    (produce_item_id, accountability_round_id, typed_name, unit, canonical_name, decided_by,
     answered_by_line_user_id, source_id, line_event_id, answered_at)
    VALUES ('${item}', ${round ? `'${round}'` : "NULL"}, 'กะหล่ำม่วง', 'หัว', ${canonical === null ? "NULL" : `'${canonical}'`},
      '${decidedBy}', 'U1', 'C1', '${event}', '${at}');`;
}

/** A row of the first round saved now, with the same typed name in another unit. */
const saveLater = () => query(`INSERT INTO public.produce_items
  (id, session_id, item_number, product_name, price_per_unit, quantity, unit, transaction_type)
  VALUES ('${LATER}', '${SESSION}', 3, 'กะหล่ำม่วง', 20, 1, 'โล', 'คืน');`);

const nameOf = (id: string, view = "produce_transactions_all") =>
  query(`SELECT product_name FROM public.${view} WHERE id = '${id}';`);
const nameOfA = (view?: string) => nameOf(ITEM_A, view);

let before = "";

if (!enabled && process.env.REQUIRE_NAME_CORRECTIONS_POSTGRES === "1") {
  throw new Error("REQUIRE_NAME_CORRECTIONS_POSTGRES=1 but the PostgreSQL harness is disabled");
}

describe.skipIf(!enabled)("produce name corrections on PostgreSQL 17", () => {
  beforeAll(async () => {
    const created = await psql(["-c", `CREATE DATABASE ${DATABASE}`], "postgres");
    expect(created.code, created.stderr).toBe(0);
    await query(BOOTSTRAP);
    before = await query(SNAPSHOT);
    for (const migration of [MIGRATION, ROUND_SCOPE, FOLLOW]) {
      const applied = await psql(["-f", migration]);
      expect(applied.code, applied.stderr).toBe(0);
    }
  }, 120_000);

  afterAll(async () => {
    await psql(["-c", `DROP DATABASE IF EXISTS ${DATABASE}`], "postgres");
  }, 60_000);

  beforeEach(async () => {
    await query(`TRUNCATE public.produce_name_corrections; DELETE FROM public.produce_items WHERE id = '${LATER}';`);
  });

  test("an empty table leaves rows, columns and grants of both views unchanged", async () => {
    expect(await query(SNAPSHOT)).toBe(before);
  });

  test("a correction shows in both views and leaves produce_items alone", async () => {
    await query(insert());
    expect(await nameOfA()).toBe("กะหล่ำปลีม่วง");
    expect(await nameOfA("produce_transactions")).toBe("กะหล่ำปลีม่วง");
    expect(await query(`SELECT product_name FROM public.produce_items WHERE id = '${ITEM_A}';`)).toBe("กะหล่ำม่วง");
    expect(await query("SELECT count(*) FROM public.produce_transactions;")).toBe("3");
  });

  test("a later keep undoes a rename", async () => {
    await query(insert() + insert({ canonical: null, event: "e2", at: "2026-12-25T11:00:00Z" }));
    expect(await nameOfA()).toBe("กะหล่ำม่วง");
  });

  test("the latest answer wins by time, then by id", async () => {
    await query(insert({ canonical: "กะหล่ำปลี", at: "2026-12-25T12:00:00Z" }) + insert({ event: "e2" }));
    expect(await nameOfA()).toBe("กะหล่ำปลี");
    await query(insert({ canonical: "กะหล่ำดอก", event: "e3", at: "2026-12-25T12:00:00Z" }));
    expect(await nameOfA()).toBe("กะหล่ำดอก");
  });

  test("a round answer covers the round's rows, also ones saved after it, and no other round", async () => {
    await query(insert({ round: ROUND }));
    await saveLater();
    expect(await nameOfA()).toBe("กะหล่ำปลีม่วง");
    expect(await nameOf(LATER, "produce_transactions")).toBe("กะหล่ำปลีม่วง");
    expect(await nameOf(ITEM_B)).toBe("แก้วแดง");
    expect(await nameOf(ELSEWHERE)).toBe("กะหล่ำม่วง");
  });

  test("an answer pointing to another misspelling follows that one's answer, and its undo", async () => {
    // A is typed กะหล่ำม่วง; B's round answer says it is the same goods.
    const pointing = `INSERT INTO public.produce_name_corrections
      (produce_item_id, accountability_round_id, typed_name, unit, canonical_name, decided_by,
       answered_by_line_user_id, source_id, line_event_id, answered_at)
      VALUES ('${ITEM_B}', '${ROUND}', 'แก้วแดง', 'โล', 'กะหล่ำม่วง', 'person', 'U1', 'C1', 'p1', '2026-12-25T09:00:00Z');`;
    await query(pointing);
    expect(await nameOf(ITEM_B)).toBe("กะหล่ำม่วง");
    await query(insert({ round: ROUND }));
    expect(await nameOf(ITEM_B)).toBe("กะหล่ำปลีม่วง");
    await query(insert({ round: ROUND, canonical: null, event: "e2", at: "2026-12-25T11:00:00Z" }));
    expect(await nameOf(ITEM_B)).toBe("กะหล่ำม่วง");
  });

  test("an answer without a round covers its own item only", async () => {
    await query(insert());
    await saveLater();
    expect(await nameOf(LATER)).toBe("กะหล่ำม่วง");
    expect(await nameOf(ELSEWHERE)).toBe("กะหล่ำม่วง");
  });

  test("a person beats a newer learned row, whichever way each is scoped", async () => {
    const learned = { decidedBy: "learned", at: "2026-12-25T12:00:00Z", canonical: "กะหล่ำปลี", event: "e2" };
    await query(insert({ round: ROUND, canonical: null }) + insert({ ...learned, round: ROUND })
      + insert({ ...learned, event: "e3" }));
    expect(await nameOfA()).toBe("กะหล่ำม่วง");
  });

  test("a later keep undoes a round rename for every row", async () => {
    await query(insert({ round: ROUND })
      + insert({ round: ROUND, canonical: null, event: "e2", at: "2026-12-25T11:00:00Z" }));
    await saveLater();
    expect(await nameOfA()).toBe("กะหล่ำม่วง");
    expect(await nameOf(LATER)).toBe("กะหล่ำม่วง");
  });

  test("an unknown round is rejected", async () => {
    expect((await run(insert({ round: "00000000-0000-4000-8000-0000000000ff" }))).code).not.toBe(0);
  });

  test("one event covers several items but is not recorded twice", async () => {
    await query(insert() + insert({ item: ITEM_B }));
    const again = await run(insert());
    expect(again.code).not.toBe(0);
    expect(again.stderr).toContain("duplicate key");
  });

  test.each([
    ["a person row without an event", insert({ event: " " })],
    ["a learned row without a name", insert({ decidedBy: "learned", canonical: null })],
    ["a blank canonical name", insert({ canonical: "  " })],
    ["an unknown decider", insert({ decidedBy: "model" })],
    ["an unknown item", insert({ item: "00000000-0000-4000-8000-0000000000ff" })],
  ])("rejects %s", async (_label, sql) => {
    expect((await run(sql)).code).not.toBe(0);
  });

  test("a corrected item cannot be deleted from under its audit row", async () => {
    await query(insert());
    expect((await run(`DELETE FROM public.produce_items WHERE id = '${ITEM_A}';`)).code).not.toBe(0);
  });

  test("service_role can insert and read, and cannot update, delete or truncate", async () => {
    await query(`SET ROLE service_role; ${insert()}`);
    expect(await query("SET ROLE service_role; SELECT count(*) FROM public.produce_name_corrections;")).toBe("1");
    expect(await query(`SET ROLE service_role; SELECT product_name FROM public.produce_transactions WHERE id = '${ITEM_A}';`))
      .toBe("กะหล่ำปลีม่วง");
    for (const sql of [
      "UPDATE public.produce_name_corrections SET canonical_name = NULL;",
      "DELETE FROM public.produce_name_corrections;",
      "TRUNCATE public.produce_name_corrections;",
      "SELECT setval('public.produce_name_corrections_id_seq', 1);",
    ]) {
      const denied = await run(`SET ROLE service_role; ${sql}`);
      expect(denied.stderr, sql).toContain("permission denied");
    }
  });

  test.each(["anon", "authenticated"])("%s cannot read or write", async (role) => {
    for (const sql of ["SELECT * FROM public.produce_name_corrections;", insert()]) {
      expect((await run(`SET ROLE ${role}; ${sql}`)).stderr).toContain("permission denied");
    }
  });

  test("row level security is on with no policies", async () => {
    expect(await query(`SELECT relrowsecurity, (SELECT count(*) FROM pg_policies WHERE tablename = 'produce_name_corrections')
      FROM pg_class WHERE oid = 'public.produce_name_corrections'::regclass;`)).toBe("t|0");
  });

  test("both migrations can be applied again, in order", async () => {
    for (const migration of [ROUND_SCOPE, MIGRATION, ROUND_SCOPE]) {
      const applied = await psql(["-f", migration]);
      expect(applied.code, applied.stderr).toBe(0);
    }
    await query(insert({ round: ROUND }));
    await saveLater();
    expect(await nameOf(LATER)).toBe("กะหล่ำปลีม่วง");
  });
});

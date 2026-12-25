/**
 * Idle fast path of the two frequent crons. Drives the REAL GET handlers with a
 * real supabase-js client against a fake PostgREST that evaluates the probe
 * filters over in-memory rows, so a wrong filter shows up as a missed sweep.
 *
 * next/server's after() throws outside a request scope and other test files
 * replace the Supabase client factory, so both are substituted here. Bun keeps
 * module mocks for the whole process: afterAll puts the previous modules back.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import * as nextServerModule from "next/server";
import { createClient } from "@supabase/supabase-js";
import * as supabaseServerModule from "@/lib/supabase/server";

// Copies: the namespaces themselves are live and would show the mocks.
const nextServer = { ...nextServerModule };
const supabaseServer = { ...supabaseServerModule };

type Row = Record<string, unknown>;

let afterTasks: Array<() => Promise<unknown>> = [];
mock.module("next/server", () => ({
  ...nextServer,
  after: (task: () => Promise<unknown>) => { afterTasks.push(task); },
}));
mock.module("@/lib/supabase/server", () => ({
  ...supabaseServer,
  createServiceClient: (options: { fetch?: typeof fetch } = {}) =>
    createClient("http://127.0.0.1:54321", "test", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: options.fetch ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch) },
    }),
}));

afterAll(() => {
  mock.module("next/server", () => nextServer);
  mock.module("@/lib/supabase/server", () => supabaseServer);
});

const { NextRequest } = nextServer;
const { GET: produceGet } = await import("./finalize-pending-produce-sessions/route");
const { GET: slipGet } = await import("./finalize-slip-batches/route");

// ── Fake PostgREST ───────────────────────────────────────────────────────────

/** Splits on commas that are not inside parentheses. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") depth -= 1;
    else if (text[i] === "," && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  return [...parts, text.slice(start)];
}

function matchesOp(value: unknown, op: string, arg: string): boolean {
  if (op === "is") return value == null; // only is.null is used
  if (value == null) return false; // SQL NULL never compares true
  if (op === "eq") return String(value) === arg;
  if (op === "lte") return Date.parse(String(value)) <= Date.parse(arg);
  if (op === "gte") return Date.parse(String(value)) >= Date.parse(arg);
  if (op === "in") return arg.slice(1, -1).split(",").includes(String(value));
  throw new Error(`fake PostgREST: unsupported operator ${op}`);
}

function matchesLogic(row: Row, term: string): boolean {
  const logic = /^(and|or)\((.*)\)$/.exec(term);
  if (logic) {
    const inner = splitTop(logic[2]).map((part) => matchesLogic(row, part));
    return logic[1] === "and" ? inner.every(Boolean) : inner.some(Boolean);
  }
  const [column, op, ...rest] = term.split(".");
  return matchesOp(row[column], op, rest.join("."));
}

function matchesQuery(row: Row, params: URLSearchParams): boolean {
  for (const [key, value] of params) {
    if (["select", "order", "limit", "offset"].includes(key)) continue;
    if (key === "or") { if (!matchesLogic(row, `or${value}`)) return false; continue; }
    const negated = value.startsWith("not.");
    const [op, ...rest] = (negated ? value.slice(4) : value).split(".");
    if (matchesOp(row[key], op, rest.join(".")) === negated) return false;
  }
  return true;
}

const EMPTY_RECONCILE = {
  quarantined: 0, surfaced: [], pending_count: 0, processing_count: 0,
  oldest_pending_age_seconds: null, stale_count: 0, oldest_stale_age_seconds: null,
};

let tables: Record<string, Row[]>;
let rpcs: Record<string, () => unknown>;
let calls: string[];
/** Paths answered with HTTP 500. */
let broken: Set<string>;
const realFetch = globalThis.fetch;
const savedEnv: Record<string, string | undefined> = {};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.host === "api.line.me") { calls.push("LINE push"); return json({}); }
  const path = url.pathname.replace("/rest/v1/", "");
  const method = init?.method ?? "GET";
  calls.push(path.startsWith("rpc/") ? path.slice(4) : `${method} ${path}`);
  if (broken.has(path)) return json({ code: "XX000", message: "broken" }, 500);
  if (path.startsWith("rpc/")) return json(rpcs[path.slice(4)]?.() ?? []);
  if (method !== "GET") return json([]);
  return json((tables[path] ?? []).filter((row) => matchesQuery(row, url.searchParams)));
}) as typeof fetch;

// 10:03 UTC: not one of the forced full-sweep minutes.
const NOW = Date.parse("2026-12-25T10:03:00.000Z");
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const request = (path: string) => new NextRequest(`http://localhost/api/cron/${path}`, {
  headers: { authorization: "Bearer idle-test-secret" },
});

/** One produce tick including its after() work; returns the calls it made. */
async function produceTick() {
  calls = [];
  afterTasks = [];
  const res = await produceGet(request("finalize-pending-produce-sessions"));
  const body = await res.json();
  for (const task of afterTasks) await task();
  return { status: res.status, body, calls: [...calls] };
}

async function slipTick() {
  calls = [];
  const res = await slipGet(request("finalize-slip-batches"));
  return { status: res.status, body: await res.json(), calls: [...calls] };
}

const openSession = (overrides: Row = {}): Row => ({
  session_key: "group:user", session_generation: "g1", line_user_id: "U1", source_id: "C1",
  terminalized: false, runtime_environment: "production", next_attempt_at: null,
  close_requested_at: null, close_event_timestamp_ms: null, close_refused_at: null,
  finalization_status: "pending", updated_at: ago(1), ...overrides,
});

const PRODUCE_IDLE = [
  "claim_due_produce_notifications",
  "claim_expired_pending_produce_events",
  "GET pending_sessions",
  "reconcile_line_webhook_queue",
].sort();
const PENDING_SWEEPS = [
  "recover_stranded_plain_text_closes",
  "sweep_pending_session_inactivity_warnings",
  "sweep_pending_session_inactivity_expiry",
];

beforeEach(() => {
  setSystemTime(new Date(NOW));
  for (const key of ["CRON_SECRET", "VERCEL_ENV", "LINE_CHANNEL_ACCESS_TOKEN"]) savedEnv[key] = process.env[key];
  process.env.CRON_SECRET = "idle-test-secret";
  process.env.VERCEL_ENV = "production";
  process.env.LINE_CHANNEL_ACCESS_TOKEN = "test-line-token";
  tables = {};
  rpcs = { reconcile_line_webhook_queue: () => EMPTY_RECONCILE, slip_image_ledger_health: () => ({}) };
  broken = new Set();
  globalThis.fetch = fakeFetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("finalize-pending-produce-sessions idle fast path", () => {
  test("idle tick: four calls, all other sweeps skipped, reported as not run", async () => {
    const tick = await produceTick();
    expect(tick.status).toBe(200);
    expect([...tick.calls].sort()).toEqual(PRODUCE_IDLE);
    expect(tick.body).toMatchObject({ ok: true, idle: true, closeRecovery: null, inactivityExpiry: null });
    expect(tick.body.webhookQueue.pendingCount).toBe(0);
  });

  test("normal close: a due session runs every sweep, in the original order", async () => {
    tables.pending_sessions = [openSession({
      close_requested_at: ago(1), close_event_timestamp_ms: 1, next_attempt_at: ago(0),
    })];
    const tick = await produceTick();
    expect(tick.body).toMatchObject({ idle: false, due: 1 });
    const order = [
      "claim_expired_pending_produce_events", "claim_due_produce_notifications", ...PENDING_SWEEPS,
    ].map((name) => tick.calls.indexOf(name));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("retry: a session backing off stays idle until next_attempt_at, then runs", async () => {
    tables.pending_sessions = [openSession({
      close_requested_at: ago(60), close_event_timestamp_ms: 1, updated_at: ago(60),
      next_attempt_at: new Date(NOW + 60_000).toISOString(),
    })];
    expect((await produceTick()).body.idle).toBe(true);
    setSystemTime(new Date(NOW + 60_000));
    expect((await produceTick()).body).toMatchObject({ idle: false, due: 1 });
  });

  test("late event: a deferred event that makes a session due is finalized in the same tick", async () => {
    const session = openSession({ close_requested_at: ago(1), close_event_timestamp_ms: 1 });
    tables.pending_sessions = [session];
    rpcs.claim_expired_pending_produce_events = () => { session.next_attempt_at = ago(0); return []; };
    expect((await produceTick()).body).toMatchObject({ idle: false, due: 1 });
  });

  test("25/30-minute lifecycle: idle while active, swept from before 25 minutes until terminal", async () => {
    const session = openSession({ updated_at: new Date(NOW).toISOString() });
    tables.pending_sessions = [session];
    const swept: number[] = [];
    for (let minute = 1; minute <= 32; minute += 1) {
      setSystemTime(new Date(NOW + minute * 60_000));
      const tick = await produceTick();
      const ran = PENDING_SWEEPS.every((name) => tick.calls.includes(name));
      expect(ran).toBe(!tick.body.idle);
      if (ran) swept.push(minute);
      if (minute === 30) session.terminalized = true; // what the expiry RPC does
    }
    // 10:10, 10:20 and 10:30 (minutes 7, 17, 27) are the forced full sweeps.
    expect(swept).toEqual([7, 17, 24, 25, 26, 27, 28, 29, 30]);
  });

  test("stranded close: a refused close idle for 30 minutes still reaches its recovery", async () => {
    tables.pending_sessions = [openSession({
      close_refused_at: ago(30), close_refused_session_generation: "g1", updated_at: ago(30),
    })];
    expect((await produceTick()).calls).toContain("recover_stranded_plain_text_closes");
  });

  test("notification retry and ordered-queue quarantine run on idle ticks too", async () => {
    rpcs.reconcile_line_webhook_queue = () => ({ ...EMPTY_RECONCILE, quarantined: 2 });
    const tick = await produceTick();
    expect(tick.body.idle).toBe(true);
    expect(tick.body.webhookQueue.quarantined).toBe(2);
    expect(tick.calls).toContain("claim_due_produce_notifications");
  });

  test("ordered recovery: skipped only when reconcile counted zero pending events", async () => {
    const queue = "GET line_webhook_event_queue";
    expect((await produceTick()).calls).not.toContain(queue);

    tables.line_webhook_event_queue = [{ source_id: "C1", status: "pending", received_at: ago(2) }];
    rpcs.reconcile_line_webhook_queue = () => ({ ...EMPTY_RECONCILE, pending_count: 1 });
    rpcs.claim_line_webhook_event = () => null;
    const pending = await produceTick();
    expect(pending.body.idle).toBe(true);
    expect(pending.calls).toContain(queue);
    expect(pending.calls).toContain("claim_line_webhook_event");

    broken.add("rpc/reconcile_line_webhook_queue");
    expect((await produceTick()).calls).toContain(queue);
  });

  test("fails open: a probe error runs every pending-session sweep", async () => {
    broken.add("pending_sessions");
    const tick = await produceTick();
    // The probe failed, so the original due query ran and reported its own error.
    expect(tick.status).toBe(500);
    expect(tick.calls.filter((call) => call === "GET pending_sessions").length).toBeGreaterThan(1);
  });

  test("every tenth minute sweeps in full even when the probe would say idle", async () => {
    setSystemTime(new Date("2026-12-25T10:10:00.000Z"));
    const tick = await produceTick();
    expect(tick.body.idle).toBe(false);
    for (const name of PENDING_SWEEPS) expect(tick.calls).toContain(name);
    expect(tick.calls).toHaveLength(8);
  });

  test("environment ownership: Production ignores Preview rows but wakes for legacy NULL rows", async () => {
    tables.pending_sessions = [openSession({ runtime_environment: "preview", updated_at: ago(40) })];
    expect((await produceTick()).body.idle).toBe(true);
    tables.pending_sessions = [openSession({ runtime_environment: null, updated_at: ago(40) })];
    expect((await produceTick()).body.idle).toBe(false);
    process.env.VERCEL_ENV = "preview";
    expect((await produceTick()).body.idle).toBe(true);
  });

  test("concurrent ticks: the probe only reads, so both ticks reach the locked sweeps", async () => {
    tables.pending_sessions = [openSession({ updated_at: ago(31) })];
    calls = [];
    const [a, b] = await Promise.all([
      produceGet(request("finalize-pending-produce-sessions")),
      produceGet(request("finalize-pending-produce-sessions")),
    ]);
    expect([(await a.json()).idle, (await b.json()).idle]).toEqual([false, false]);
    expect(calls.filter((call) => call === "sweep_pending_session_inactivity_expiry")).toHaveLength(2);
    expect(calls.some((call) => /^(POST|PATCH|DELETE) /.test(call))).toBe(false);
  });

  test("the probe is a superset of all four sweep predicates", async () => {
    // Transcribed from the current SQL (20260817080439, 20260915170000) and the
    // due query; environment and lock re-checks are covered separately.
    const old = (row: Row, minutes: number) => Date.parse(String(row.updated_at)) <= NOW - minutes * 60_000;
    const open = (row: Row) => !row.terminalized && row.close_requested_at == null && row.close_event_timestamp_ms == null;
    const wanted = (row: Row) =>
      (!row.terminalized && row.next_attempt_at != null && Date.parse(String(row.next_attempt_at)) <= NOW)
      || (open(row) && row.close_refused_at != null && old(row, 30))
      || (open(row) && row.next_attempt_at == null && row.finalization_status === "pending" && old(row, 25));
    let checked = 0;
    for (const terminalized of [false, true])
      for (const next_attempt_at of [null, ago(0), ago(90), new Date(NOW + 1000).toISOString()])
        for (const close of [null, ago(5)])
          for (const close_event_timestamp_ms of [null, 1])
            for (const close_refused_at of [null, ago(35)])
              for (const finalization_status of ["pending", "processing"])
                for (const age of [0, 24.9, 25, 29.9, 30, 600]) {
                  const row = openSession({
                    terminalized, next_attempt_at, close_requested_at: close, close_event_timestamp_ms,
                    close_refused_at, finalization_status, updated_at: ago(age),
                  });
                  if (!wanted(row)) continue;
                  tables.pending_sessions = [row];
                  checked += 1;
                  expect((await produceTick()).body.idle).toBe(false);
                }
    expect(checked).toBeGreaterThan(100);
  });
});

describe("finalize-slip-batches idle fast path", () => {
  const SLIP_IDLE = ["GET slip_batches", "GET line_webhook_event_queue", "list_due_slip_image_events"];

  test("idle tick: three reads, no write, no push", async () => {
    const tick = await slipTick();
    expect(tick.status).toBe(200);
    expect(tick.calls).toEqual(SLIP_IDLE);
    expect(tick.body).toMatchObject({ ok: true, idle: true, finalizedCount: 0 });
  });

  const batch = (overrides: Row): Row => ({
    id: "11111111-1111-4111-8111-111111111111", source_id: "C1", summary_sent_at: null,
    closing_at: null, created_at: ago(5), updated_at: ago(0), last_image_at: ago(1), ...overrides,
  });

  const work: Array<[string, () => void]> = [
    ["collecting batch (abandon timer, OCR re-drive)", () => { tables.slip_batches = [batch({ status: "collecting" })]; }],
    ["closing batch", () => { tables.slip_batches = [batch({ status: "closing", closing_at: ago(1) })]; }],
    ["processing batch with an unsent summary", () => { tables.slip_batches = [batch({ status: "processing", closing_at: ago(60) })]; }],
    ["processing batch without closing_at", () => { tables.slip_batches = [batch({ status: "processing", created_at: ago(60) })]; }],
    ["pending ordered event", () => { tables.line_webhook_event_queue = [{ id: "q", source_id: "C1", status: "pending", received_at: ago(59) }]; }],
    ["interrupted ordered event (expired lease)", () => { tables.line_webhook_event_queue = [{ id: "q", source_id: "C1", status: "processing", received_at: ago(10) }]; }],
    ["image due for retry", () => { rpcs.list_due_slip_image_events = () => ["m1"]; }],
    ["probe error", () => { broken.add("slip_batches"); }],
    ["ledger RPC missing or failing", () => { broken.add("rpc/list_due_slip_image_events"); }],
    ["every tenth minute", () => { setSystemTime(new Date("2026-12-25T10:10:00.000Z")); }],
  ];
  for (const [name, arrange] of work) {
    test(`runs in full: ${name}`, async () => {
      rpcs.claim_line_webhook_event = () => null;
      arrange();
      const tick = await slipTick();
      expect(tick.status).toBe(200);
      expect(tick.body.idle).toBeUndefined();
      expect(tick.calls).toContain("list_slip_ocr_redrive");
      expect(tick.calls).toContain("slip_image_ledger_health");
    });
  }

  test("batches no sweep would touch do not keep the cron awake", async () => {
    tables.slip_batches = [
      batch({ status: "completed", summary_sent_at: ago(1) }),
      batch({ status: "review_needed" }),
      batch({ status: "processing", summary_sent_at: ago(1) }),
      batch({ status: "processing", closing_at: ago(25 * 60), created_at: ago(26 * 60) }), // past the retry-key window
    ];
    expect((await slipTick()).body.idle).toBe(true);
  });

  test("a hung database cannot hold the probe: it gives up and runs in full", async () => {
    const { hasSlipWork } = await import("@/lib/slips/batch-finalizer");
    const hung = createClient("http://127.0.0.1:54321", "test", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (() => new Promise<Response>(() => {})) as unknown as typeof fetch },
    });
    expect(await hasSlipWork(hung as never, 20)).toBe(true);
  });
});

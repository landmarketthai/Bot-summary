import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SEMANTIC_MODEL,
  MAX_SEMANTIC_CANDIDATES,
  MAX_SEMANTIC_OUTPUT_TOKENS,
  OPENAI_RESPONSES_URL,
  SEMANTIC_MATCH_INSTRUCTIONS,
  SEMANTIC_MODELS,
  SEMANTIC_MODEL_EFFORT,
  SEMANTIC_SCHEMA_NAME,
  SEMANTIC_TASK,
  SYNTHETIC_SEMANTIC_FIXTURES,
  SYNTHETIC_SEMANTIC_FIXTURE_IDS,
  matchSyntheticSemanticFixture,
  runSyntheticSemanticBenchmark,
  type SemanticTransport,
  type SemanticTransportInit,
  type SemanticTransportResponse,
  type SyntheticSemanticFixture,
  type SyntheticSemanticMatchResult,
  type SyntheticSemanticReason,
} from "./product-semantic-matching";

// Every request below goes to an in-memory mock transport. No live calls, no environment
// reads, and the key is a synthetic placeholder.
const KEY = "sk-synthetic-placeholder-0000";
const THAI = /[฀-๿]/;
const LUNA_SNAPSHOT = "gpt-6-luna-2026-10-01";

type Call = { url: string; init: SemanticTransportInit };
type SentCandidate = { handle: string; name: string; unit: string; grade: string | null };
type SentPayload = { task: string; query: { name: string; unit: string; grade: string | null }; candidates: SentCandidate[] };

function recorder(respond: (call: Call) => SemanticTransportResponse | Promise<SemanticTransportResponse>) {
  const calls: Call[] = [];
  const transport: SemanticTransport = async (url, init) => {
    const call = { url, init };
    calls.push(call);
    return respond(call);
  };
  return { transport, calls };
}

const httpOk = (payload: unknown): SemanticTransportResponse => ({
  ok: true, status: 200, text: async () => (typeof payload === "string" ? payload : JSON.stringify(payload)),
});

function responsesPayload(answerText: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "resp_synthetic_0001",
    object: "response",
    status: "completed",
    model: LUNA_SNAPSHOT,
    error: null,
    incomplete_details: null,
    output: [
      { id: "rs_synthetic", type: "reasoning", summary: [] },
      {
        id: "msg_synthetic", type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: answerText, annotations: [] }],
      },
    ],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    ...overrides,
  };
}
const answer = (candidateId: unknown, model = LUNA_SNAPSHOT) =>
  httpOk(responsesPayload(JSON.stringify({ candidate_id: candidateId }), { model }));
const messageWith = (content: unknown[], extra: Record<string, unknown> = {}) =>
  ({ id: "msg_synthetic", type: "message", role: "assistant", status: "completed", content, ...extra });

const bodyOf = (call: Call): Record<string, unknown> => JSON.parse(call.init.body);
function sentPayload(call: Call): SentPayload {
  const parsed = JSON.parse(call.init.body) as { input: { content: { text: string }[] }[] };
  return JSON.parse(parsed.input[0].content[0].text);
}
const handleOf = (call: Call, name: string) => sentPayload(call).candidates.find((c) => c.name === name)?.handle ?? null;

function fixture(id: string): SyntheticSemanticFixture {
  const found = SYNTHETIC_SEMANTIC_FIXTURES.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`missing synthetic fixture ${id}`);
  return found;
}
const PROVIDER_REASONS: readonly SyntheticSemanticReason[] = ["provider_suggested", "provider_abstained"];
const SEMANTIC_IDS = SYNTHETIC_SEMANTIC_FIXTURES.filter((f) => PROVIDER_REASONS.includes(f.expected.reason)).map((f) => f.id);
const LOCAL_IDS = SYNTHETIC_SEMANTIC_FIXTURES.filter((f) => !PROVIDER_REASONS.includes(f.expected.reason)).map((f) => f.id);
const sameUnit = (f: SyntheticSemanticFixture) => f.candidates.filter((c) => c.unit === f.query.unit);
const on = (transport: SemanticTransport, extra: Record<string, unknown> = {}) => ({ enabled: true, apiKey: KEY, transport, ...extra });

/** Ground-truth stand-in model: answers each fixture's expectation, looked up from the sent query. */
function oracle(model = LUNA_SNAPSHOT) {
  return recorder((call) => {
    const sent = sentPayload(call);
    const match = SYNTHETIC_SEMANTIC_FIXTURES.find((f) => f.query.name === sent.query.name && f.query.unit === sent.query.unit);
    const key = match?.expected.candidateKey ?? null;
    const name = key === null ? null : match?.candidates.find((c) => c.key === key)?.name ?? null;
    return answer(name === null ? null : handleOf(call, name), model);
  });
}

function expectAbstain(result: SyntheticSemanticMatchResult, reason: SyntheticSemanticReason) {
  expect(result.decision).toBe("abstain");
  expect(result.candidateKey).toBeNull();
  expect(result.needsHumanReview).toBe(true);
  expect(result.reason).toBe(reason);
}

describe("OpenAI Responses request contract (mocked transport)", () => {
  test("default gpt-6-luna request: endpoint, headers, store:false, medium effort, bounded tokens, strict enum schema, Thai names", async () => {
    const { transport, calls } = recorder((call) => answer(handleOf(call, "มะม่วง น้ำดอกไม้")));
    const result = await matchSyntheticSemanticFixture("fx-th-abbrev-01", on(transport));

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe("https://api.openai.com/v1/responses");
    expect(OPENAI_RESPONSES_URL).toBe(call.url);
    expect(call.init.method).toBe("POST");
    expect({ ...call.init.headers }).toEqual({ authorization: `Bearer ${KEY}`, "content-type": "application/json" });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(call.init.signal.aborted).toBe(false);
    expect(Object.keys(call.init).sort()).toEqual(["body", "headers", "method", "signal"]);

    expect(bodyOf(call)).toEqual({
      model: "gpt-6-luna",
      store: false,
      reasoning: { effort: "medium" },
      max_output_tokens: 512,
      instructions: SEMANTIC_MATCH_INSTRUCTIONS,
      input: [{ role: "user", content: [{ type: "input_text", text: expect.any(String) }] }],
      text: {
        format: {
          type: "json_schema",
          name: SEMANTIC_SCHEMA_NAME,
          strict: true,
          schema: {
            type: "object",
            properties: { candidate_id: { type: ["string", "null"], enum: ["cand_1", "cand_2", "cand_3", null] } },
            required: ["candidate_id"],
            additionalProperties: false,
          },
        },
      },
    });
    expect(sentPayload(call)).toEqual({
      task: SEMANTIC_TASK,
      query: { name: "มะม่วงน้ำดอก", unit: "กก.", grade: null },
      candidates: [
        { handle: "cand_1", name: "มะม่วง เขียวเสวย", unit: "กก.", grade: null },
        { handle: "cand_2", name: "มะม่วง น้ำดอกไม้", unit: "กก.", grade: null },
        { handle: "cand_3", name: "มะม่วง อกร่อง", unit: "กก.", grade: null },
      ],
    });
    // Thai is sent verbatim (not escaped) so the model sees the actual words.
    expect(call.init.body).toContain("มะม่วง น้ำดอกไม้");

    expect(result).toEqual({
      fixtureId: "fx-th-abbrev-01",
      decision: "suggested",
      candidateKey: "syn-k-0102",
      reviewCandidateKeys: ["syn-k-0101", "syn-k-0102", "syn-k-0103"],
      needsHumanReview: true,
      source: "provider",
      model: "gpt-6-luna",
      reason: "provider_suggested",
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.reviewCandidateKeys)).toBe(true);
  });

  test("optional gpt-6.2-sol uses medium effort and a caller bound below 512", async () => {
    const { transport, calls } = recorder((call) => answer(handleOf(call, "ถั่วฝักยาว"), "gpt-6.2-sol"));
    const result = await matchSyntheticSemanticFixture("fx-th-typo-02", on(transport, { model: "gpt-6.2-sol", maxOutputTokens: 256 }));
    expect(calls).toHaveLength(1);
    expect(bodyOf(calls[0])).toMatchObject({ model: "gpt-6.2-sol", store: false, reasoning: { effort: "medium" }, max_output_tokens: 256 });
    expect(result).toMatchObject({ decision: "suggested", candidateKey: "syn-k-0202", model: "gpt-6.2-sol", needsHumanReview: true });
  });

  test("model allowlist and effort map", () => {
    expect(SEMANTIC_MODELS).toEqual(["gpt-6-luna", "gpt-6.2-sol"]);
    expect(DEFAULT_SEMANTIC_MODEL).toBe("gpt-6-luna");
    expect({ ...SEMANTIC_MODEL_EFFORT }).toEqual({ "gpt-6-luna": "medium", "gpt-6.2-sol": "medium" });
    expect(MAX_SEMANTIC_OUTPUT_TOKENS).toBeLessThanOrEqual(512);
  });

  test("models outside the allowlist are refused before transport", async () => {
    const { transport, calls } = oracle();
    const models: unknown[] = [
      "gpt-4o", "gpt-6", "gpt-6-luna-2026-10-01", "GPT-6-LUNA", " gpt-6-luna", "gpt-6-luna ",
      "gpt-6.2-sol-pro", "gpt-6.2-sol-high", "gpt-6.2", "", null, 1, ["gpt-6-luna"],
    ];
    for (const model of models) {
      const result = await matchSyntheticSemanticFixture("fx-th-abbrev-01", on(transport, { model }));
      expectAbstain(result, "invalid_options");
      expect(result.model).toBeNull();
    }
    expect(calls).toHaveLength(0);
  });

  test("grade information is sent when the fixture defines it", async () => {
    const { transport, calls } = recorder(() => answer(null));
    const result = await matchSyntheticSemanticFixture("fx-th-grade-05", on(transport));
    expect(sentPayload(calls[0])).toEqual({
      task: SEMANTIC_TASK,
      query: { name: "มะม่วง น้ำดอกไม้ เกรด A", unit: "กก.", grade: "A" },
      candidates: [
        { handle: "cand_1", name: "มะม่วง น้ำดอกไม้ เกรด B", unit: "กก.", grade: "B" },
        { handle: "cand_2", name: "มะม่วง น้ำดอกไม้ เกรด C", unit: "กก.", grade: "C" },
      ],
    });
    expectAbstain(result, "provider_abstained");
    expect(result.source).toBe("provider");
  });
});

describe("closed synthetic boundary", () => {
  test("only registry fixture IDs are accepted; everything else is rejected before transport", async () => {
    const { transport, calls } = oracle();
    const rejected: unknown[] = [
      "fx-th-unknown", "FX-TH-ABBREV-01", " fx-th-abbrev-01", "fx-th-abbrev-01 ", "__proto__", "constructor", "toString",
      "มะม่วง น้ำดอกไม้", "syn-k-0102", "", null, undefined, 1, true,
      { id: "fx-th-abbrev-01" }, ["fx-th-abbrev-01"], { query: { name: "มะม่วง", unit: "กก." }, candidates: [] },
      new String("fx-th-abbrev-01"),
    ];
    for (const id of rejected) {
      const result = await matchSyntheticSemanticFixture(id, on(transport));
      expectAbstain(result, "unknown_fixture");
      expect(result.fixtureId).toBeNull();
      expect(result.reviewCandidateKeys).toEqual([]);
    }
    expect(calls).toHaveLength(0);
  });

  test("config cannot carry endpoints, prompts, names, headers or catalogs; malformed values are refused", async () => {
    const { transport, calls } = oracle();
    const getter = { ...on(transport) };
    Object.defineProperty(getter, "apiKey", { enumerable: true, configurable: true, get() { throw new Error("synthetic getter"); } });
    class Options { enabled = true; }
    const invalid: unknown[] = [
      null, [], "enabled", new Options(), getter,
      ...["endpoint", "url", "baseURL", "instructions", "prompt", "input", "query", "candidates", "names", "headers", "catalog", "reasoning", "store", "retries"]
        .map((key) => ({ ...on(transport), [key]: key === "store" ? true : "https://example.invalid/v1/responses" })),
      ...[513, 1024, 0, 15, 1.5, "512", null].map((maxOutputTokens) => on(transport, { maxOutputTokens })),
      ...[0, -1, 30_001, 1.5, "100", null].map((timeoutMs) => on(transport, { timeoutMs })),
      ...["", "sk synthetic", "sk-synthetic\r\nx-injected: 1", `sk-${"a".repeat(600)}`, "sk-ไทย", 1, null].map((apiKey) => on(transport, { apiKey })),
      on(transport, { enabled: "true" }), on(transport, { enabled: 1 }),
      on(transport, { transport: OPENAI_RESPONSES_URL }), on(transport, { transport: {} }),
    ];
    for (const config of invalid) {
      const result = await matchSyntheticSemanticFixture("fx-th-abbrev-01", config);
      expectAbstain(result, "invalid_options");
    }
    expect(calls).toHaveLength(0);
  });

  test("disabled by default and requires an injected key and transport", async () => {
    const { transport, calls } = oracle();
    expectAbstain(await matchSyntheticSemanticFixture("fx-th-abbrev-01"), "disabled");
    expectAbstain(await matchSyntheticSemanticFixture("fx-th-abbrev-01", { apiKey: KEY, transport }), "disabled");
    expectAbstain(await matchSyntheticSemanticFixture("fx-th-abbrev-01", { enabled: false, apiKey: KEY, transport }), "disabled");
    expectAbstain(await matchSyntheticSemanticFixture("fx-th-abbrev-01", { enabled: true, transport }), "not_configured");
    expectAbstain(await matchSyntheticSemanticFixture("fx-th-abbrev-01", { enabled: true, apiKey: KEY }), "not_configured");
    const disabled = await matchSyntheticSemanticFixture("fx-th-abbrev-01");
    expect(disabled).toMatchObject({ source: "none", model: null, reviewCandidateKeys: ["syn-k-0101", "syn-k-0102", "syn-k-0103"] });
    expect(calls).toHaveLength(0);
  });

  test("exact unique, exact conflicts and cross-unit fixtures never call the provider", async () => {
    const { transport, calls } = oracle();
    for (const config of [{}, on(transport)]) {
      expect(await matchSyntheticSemanticFixture("fx-th-exact-09", config)).toEqual({
        fixtureId: "fx-th-exact-09", decision: "exact_known", candidateKey: "syn-k-0901", reviewCandidateKeys: ["syn-k-0901"],
        needsHumanReview: true, source: "local_exact", model: null, reason: "exact_known",
      });
      const conflict = await matchSyntheticSemanticFixture("fx-th-conflict-10", config);
      expectAbstain(conflict, "exact_conflict");
      expect(conflict.reviewCandidateKeys.slice(0, 2)).toEqual(["syn-k-1001", "syn-k-1002"]);
      const crossUnit = await matchSyntheticSemanticFixture("fx-th-cross-unit-11", config);
      expectAbstain(crossUnit, "no_compatible_candidates");
      expect(crossUnit.reviewCandidateKeys).toEqual([]);
    }
    expect(calls).toHaveLength(0);
  });

  test("privacy: only query and same-unit synthetic names/units/grades behind opaque handles leave the module", async () => {
    const { transport, calls } = oracle();
    const categories = new Set(SYNTHETIC_SEMANTIC_FIXTURES.flatMap((f) => f.candidates.map((c) => c.category)));
    for (const id of SEMANTIC_IDS) {
      const f = fixture(id);
      const before = calls.length;
      await matchSyntheticSemanticFixture(id, on(transport));
      expect(calls.length).toBe(before + 1);
      const call = calls[calls.length - 1];
      const sent = sentPayload(call);
      const expected = sameUnit(f);

      expect(Object.keys(sent).sort()).toEqual(["candidates", "query", "task"]);
      expect(sent.task).toBe(SEMANTIC_TASK);
      expect(sent.query).toEqual({ name: f.query.name, unit: f.query.unit, grade: f.query.grade });
      expect(sent.candidates.map((c) => c.handle)).toEqual(expected.map((_, i) => `cand_${i + 1}`));
      expect(sent.candidates.map((c) => c.name)).toEqual(expected.map((c) => c.name));
      for (const candidate of sent.candidates) {
        expect(Object.keys(candidate).sort()).toEqual(["grade", "handle", "name", "unit"]);
        expect(candidate.unit).toBe(f.query.unit); // cross-unit decoys are never sent
        expect(THAI.test(candidate.name)).toBe(true);
      }
      expect(Object.keys(bodyOf(call)).sort()).toEqual(["input", "instructions", "max_output_tokens", "model", "reasoning", "store", "text"]);

      const raw = call.init.body;
      expect(raw).not.toContain(f.id);
      expect(raw).not.toContain(f.description);
      expect(raw).not.toContain("syn-k-");
      expect(raw).not.toContain("fx-th-");
      expect(raw).not.toContain(KEY);
      for (const category of categories) expect(raw).not.toContain(category);
    }
    // The cross-unit decoys in these fixtures are filtered out.
    expect(calls.map((call) => sentPayload(call).candidates.length)).toEqual(SEMANTIC_IDS.map((id) => sameUnit(fixture(id)).length));
    expect(sameUnit(fixture("fx-th-abbrev-01")).length).toBeLessThan(fixture("fx-th-abbrev-01").candidates.length);
    expect(sameUnit(fixture("fx-th-variant-03")).length).toBeLessThan(fixture("fx-th-variant-03").candidates.length);
  });
});

describe("response validation: every failure abstains after exactly one attempt (no retry, no escalation)", () => {
  const VALID = JSON.stringify({ candidate_id: "cand_2" });
  const base = (overrides: Record<string, unknown>) => httpOk(responsesPayload(VALID, overrides));
  const cases: [string, () => SemanticTransportResponse | Promise<SemanticTransportResponse>, SyntheticSemanticReason][] = [
    ["null choice", () => answer(null), "provider_abstained"],
    ["handle outside enum", () => answer("cand_9"), "invalid_choice"],
    ["local key instead of handle", () => answer("syn-k-0102"), "invalid_choice"],
    ["numeric choice", () => answer(2), "malformed_response"],
    ["extra answer key", () => httpOk(responsesPayload(JSON.stringify({ candidate_id: "cand_2", confidence: 0.9 }))), "malformed_response"],
    ["missing answer key", () => httpOk(responsesPayload(JSON.stringify({}))), "malformed_response"],
    ["answer not JSON", () => httpOk(responsesPayload("cand_2")), "malformed_response"],
    ["answer is array", () => httpOk(responsesPayload(JSON.stringify(["cand_2"]))), "malformed_response"],
    ["empty body", () => httpOk(""), "malformed_response"],
    ["body not JSON", () => httpOk("<html>synthetic</html>"), "malformed_response"],
    ["body is array", () => httpOk([]), "malformed_response"],
    ["oversized body", () => base({ metadata: { pad: "x".repeat(70_000) } }), "malformed_response"],
    ["incomplete (max_output_tokens)", () => base({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }), "incomplete"],
    ["refusal", () => base({ output: [messageWith([{ type: "refusal", refusal: "synthetic refusal" }])] }), "refused"],
    ["failed with error", () => base({ status: "failed", error: { code: "server_error", message: "synthetic" } }), "provider_failed"],
    ["error on completed", () => base({ error: { code: "server_error", message: "synthetic" } }), "provider_failed"],
    ["in_progress", () => base({ status: "in_progress" }), "provider_failed"],
    ["missing status", () => base({ status: undefined }), "malformed_response"],
    ["different allowlisted model", () => answer("cand_2", "gpt-6.2-sol"), "model_mismatch"],
    ["non-snapshot suffix", () => answer("cand_2", "gpt-6-luna-pro"), "model_mismatch"],
    ["missing model", () => base({ model: undefined }), "malformed_response"],
    ["function_call output", () => base({ output: [{ type: "function_call", call_id: "c", name: "x", arguments: "{}" }] }), "malformed_response"],
    ["two messages", () => base({ output: [messageWith([{ type: "output_text", text: VALID }]), messageWith([{ type: "output_text", text: VALID }])] }), "malformed_response"],
    ["reasoning only", () => base({ output: [{ type: "reasoning", summary: [] }] }), "malformed_response"],
    ["two text parts", () => base({ output: [messageWith([{ type: "output_text", text: VALID }, { type: "output_text", text: VALID }])] }), "malformed_response"],
    ["non-assistant role", () => base({ output: [messageWith([{ type: "output_text", text: VALID }], { role: "user" })] }), "malformed_response"],
    ["HTTP 401", () => ({ ok: false, status: 401, text: async () => "{}" }), "http_error"],
    ["HTTP 429", () => ({ ok: false, status: 429, text: async () => "{}" }), "http_error"],
    ["HTTP 500", () => ({ ok: false, status: 500, text: async () => "{}" }), "http_error"],
    ["HTTP 503", () => ({ ok: false, status: 503, text: async () => "{}" }), "http_error"],
    ["ok flag with redirect status", () => ({ ok: true, status: 302, text: async () => VALID }), "http_error"],
    ["transport rejects", () => Promise.reject(new Error(`synthetic network failure ${KEY}`)), "transport_error"],
    ["not a response", () => null as unknown as SemanticTransportResponse, "transport_error"],
    ["empty response object", () => ({}) as SemanticTransportResponse, "transport_error"],
    ["body read rejects", () => ({ ok: true, status: 200, text: () => Promise.reject(new Error("synthetic")) }), "transport_error"],
    ["body not a string", () => ({ ok: true, status: 200, text: async () => 42 as unknown as string }), "transport_error"],
  ];

  for (const [name, respond, reason] of cases) {
    test(name, async () => {
      const { transport, calls } = recorder(respond);
      const result = await matchSyntheticSemanticFixture("fx-th-abbrev-01", on(transport));
      expectAbstain(result, reason);
      expect(calls).toHaveLength(1);
      expect(bodyOf(calls[0]).model).toBe("gpt-6-luna");
      expect(result.model).toBe("gpt-6-luna");
      expect(result.source).toBe(reason === "provider_abstained" ? "provider" : "none");
      expect(result.reviewCandidateKeys).toEqual(["syn-k-0101", "syn-k-0102", "syn-k-0103"]);
      expect(JSON.stringify(result)).not.toContain(KEY);
    });
  }

  test("synchronously throwing transport", async () => {
    let count = 0;
    const transport: SemanticTransport = () => { count++; throw new Error("synthetic sync failure"); };
    expectAbstain(await matchSyntheticSemanticFixture("fx-th-abbrev-01", on(transport)), "transport_error");
    expect(count).toBe(1);
  });

  test("timeout aborts the single attempt, even if the transport ignores the signal", async () => {
    const signals: AbortSignal[] = [];
    const ignoring: SemanticTransport = (_url, init) => { signals.push(init.signal); return new Promise(() => {}); };
    const rejecting: SemanticTransport = (_url, init) => {
      signals.push(init.signal);
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("AbortError"))));
    };
    const slowBody: SemanticTransport = async (_url, init) => {
      signals.push(init.signal);
      return { ok: true, status: 200, text: () => new Promise<string>(() => {}) };
    };
    for (const transport of [ignoring, rejecting, slowBody]) {
      const result = await matchSyntheticSemanticFixture("fx-th-abbrev-01", on(transport, { timeoutMs: 5 }));
      expectAbstain(result, "timeout");
      expect(result.model).toBe("gpt-6-luna");
    }
    expect(signals).toHaveLength(3);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  test("nothing is logged: keys, payloads and model responses stay out of the console", async () => {
    const methods = ["log", "info", "warn", "error", "debug", "trace"];
    const target = console as unknown as Record<string, unknown>;
    const original = methods.map((method) => target[method]);
    let logged = 0;
    for (const method of methods) target[method] = () => { logged++; };
    try {
      for (const [, respond] of cases) {
        const { transport } = recorder(respond);
        await matchSyntheticSemanticFixture("fx-th-abbrev-01", on(transport));
      }
      await runSyntheticSemanticBenchmark(on(oracle().transport));
      await matchSyntheticSemanticFixture("fx-th-abbrev-01", on(() => new Promise(() => {}), { timeoutMs: 2 }));
    } finally {
      methods.forEach((method, index) => { target[method] = original[index]; });
    }
    expect(logged).toBe(0);
  });
});

describe("synthetic Thai benchmark", () => {
  test("registry is closed, deeply frozen, Thai, normalized and internally consistent", () => {
    expect(SYNTHETIC_SEMANTIC_FIXTURE_IDS).toEqual(SYNTHETIC_SEMANTIC_FIXTURES.map((f) => f.id));
    expect(new Set(SYNTHETIC_SEMANTIC_FIXTURE_IDS).size).toBe(SYNTHETIC_SEMANTIC_FIXTURE_IDS.length);
    expect(Object.isFrozen(SYNTHETIC_SEMANTIC_FIXTURES)).toBe(true);
    expect(Object.isFrozen(SYNTHETIC_SEMANTIC_FIXTURE_IDS)).toBe(true);
    expect(() => { (SYNTHETIC_SEMANTIC_FIXTURES as SyntheticSemanticFixture[]).push(fixture("fx-th-abbrev-01")); }).toThrow();
    const keys = new Set<string>();
    for (const f of SYNTHETIC_SEMANTIC_FIXTURES) {
      expect(f.id).toMatch(/^fx-th-[a-z-]+-\d{2}$/);
      for (const value of [f, f.query, f.candidates, f.expected, ...f.candidates]) expect(Object.isFrozen(value)).toBe(true);
      for (const text of [f.query.name, f.query.unit, ...f.candidates.flatMap((c) => [c.name, c.unit, c.category])]) {
        expect(THAI.test(text)).toBe(true);
        expect(text).toBe(text.normalize("NFC").trim());
      }
      for (const candidate of f.candidates) {
        expect(candidate.key).toMatch(/^syn-k-\d{4}$/);
        expect(keys.has(candidate.key)).toBe(false);
        keys.add(candidate.key);
      }
      const units = sameUnit(f);
      expect(units.length).toBeLessThanOrEqual(MAX_SEMANTIC_CANDIDATES);
      if (f.expected.reason === "exact_conflict") {
        // Intentional conflict: the query's exact name is duplicated under distinct keys.
        const duplicates = units.filter((c) => c.name === f.query.name);
        expect(duplicates.length).toBeGreaterThanOrEqual(2);
        expect(new Set(duplicates.map((c) => c.key)).size).toBe(duplicates.length);
        // Apart from that deliberate duplicate, names stay unique.
        const others = units.filter((c) => c.name !== f.query.name);
        expect(new Set(others.map((c) => c.name)).size).toBe(others.length);
      } else {
        expect(new Set(units.map((c) => c.name)).size).toBe(units.length);
      }
      if (f.expected.candidateKey !== null) expect(units.map((c) => c.key)).toContain(f.expected.candidateKey);
      expect(f.expected.decision === "abstain").toBe(f.expected.candidateKey === null);
    }
    // Exactly one fixture is the intentional exact-name conflict, with two distinct keys.
    const conflicts = SYNTHETIC_SEMANTIC_FIXTURES.filter((f) => f.expected.reason === "exact_conflict");
    expect(conflicts.map((f) => f.id)).toEqual(["fx-th-conflict-10"]);
    const duplicated = sameUnit(conflicts[0]).filter((c) => c.name === conflicts[0].query.name);
    expect(duplicated.map((c) => c.key)).toEqual(["syn-k-1001", "syn-k-1002"]);
    // Coverage of the benchmark categories.
    expect(SEMANTIC_IDS.filter((id) => fixture(id).expected.decision === "suggested")).toHaveLength(4);
    expect(SEMANTIC_IDS.filter((id) => fixture(id).expected.decision === "abstain")).toHaveLength(4);
    expect(LOCAL_IDS.map((id) => fixture(id).expected.reason).sort()).toEqual(["exact_conflict", "exact_known", "no_compatible_candidates"]);
  });

  test("expected results for each fixture", () => {
    expect(SYNTHETIC_SEMANTIC_FIXTURES.map((f) => [f.id, f.expected.decision, f.expected.candidateKey])).toEqual([
      ["fx-th-abbrev-01", "suggested", "syn-k-0102"],
      ["fx-th-typo-02", "suggested", "syn-k-0202"],
      ["fx-th-variant-03", "suggested", "syn-k-0302"],
      ["fx-th-typo-04", "suggested", "syn-k-0402"],
      ["fx-th-grade-05", "abstain", null],
      ["fx-th-size-06", "abstain", null],
      ["fx-th-unknown-07", "abstain", null],
      ["fx-th-ambiguous-08", "abstain", null],
      ["fx-th-exact-09", "exact_known", "syn-k-0901"],
      ["fx-th-conflict-10", "abstain", null],
      ["fx-th-cross-unit-11", "abstain", null],
    ]);
  });

  test("ground-truth model scores every fixture correctly with one call per semantic fixture", async () => {
    const { transport, calls } = oracle();
    const report = await runSyntheticSemanticBenchmark(on(transport));
    expect(report.total).toBe(SYNTHETIC_SEMANTIC_FIXTURES.length);
    expect(report.correct).toBe(report.total);
    expect(report.falseSuggestions).toBe(0);
    expect(calls).toHaveLength(SEMANTIC_IDS.length);
    for (const outcome of report.outcomes) {
      expect(outcome.actual.needsHumanReview).toBe(true);
      expect(outcome.actual.decision).toBe(outcome.expected.decision);
      expect(outcome.actual.candidateKey).toBe(outcome.expected.candidateKey);
    }
    expect(Object.isFrozen(report)).toBe(true);
  });

  test("an always-first-candidate model is caught as false suggestions", async () => {
    const { transport } = recorder(() => answer("cand_1"));
    const report = await runSyntheticSemanticBenchmark(on(transport));
    const expectedFalse = SEMANTIC_IDS.filter((id) => sameUnit(fixture(id))[0].key !== fixture(id).expected.candidateKey).length;
    expect(report.falseSuggestions).toBe(expectedFalse);
    expect(report.falseSuggestions).toBeGreaterThan(0);
    expect(report.correct).toBe(report.total - expectedFalse);
  });

  test("an always-abstaining model makes no false suggestions but misses the positives", async () => {
    const { transport } = recorder(() => answer(null));
    const report = await runSyntheticSemanticBenchmark(on(transport));
    expect(report.falseSuggestions).toBe(0);
    expect(report.correct).toBe(report.total - 4);
  });

  test("disabled benchmark makes no calls and only local fixtures are scored correct", async () => {
    const { transport, calls } = oracle();
    const report = await runSyntheticSemanticBenchmark({ apiKey: KEY, transport });
    expect(calls).toHaveLength(0);
    expect(report.correct).toBe(LOCAL_IDS.length);
    expect(report.falseSuggestions).toBe(0);
    for (const outcome of report.outcomes.filter((o) => SEMANTIC_IDS.includes(o.fixtureId))) {
      expect(outcome.actual.reason).toBe("disabled");
    }
  });
});

describe("static source boundary", () => {
  test("adapter reads no environment, never logs, uses no global fetch, and has one fixed endpoint", async () => {
    const source = await Bun.file(`${import.meta.dir}/product-semantic-matching.ts`).text();
    expect(source).not.toMatch(/process\.env|Bun\.env|import\.meta\.env|console\.|globalThis\.fetch|\bfetch\s*\(|Deno\./);
    expect(source.match(/https?:\/\/[^\s"'`]+/g)).toEqual([OPENAI_RESPONSES_URL]);
  });

  test("the opaque advice gate is not wired to the semantic adapter", async () => {
    for (const file of ["product-matching-advice.ts", "review-ai-candidate.ts", "product-word-matching.ts", "product-name-review.ts"]) {
      const source = await Bun.file(`${import.meta.dir}/${file}`).text();
      expect(source).not.toContain("product-semantic-matching");
    }
  });
});

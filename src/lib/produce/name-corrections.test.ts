import { describe, expect, test } from "bun:test";
import type { ProduceValidationReconciliation } from "./entry-validation";
import {
  isProduceNameCardEnabled,
  learnedNameKey,
  loadLearnedNames,
  loadSameNameItems,
  PRODUCE_NAME_CARD_ENV,
  recordNameCorrections,
  resolveNameIssues,
  type LearnedName,
  type NameCorrectionRow,
} from "./name-corrections";

/* eslint-disable @typescript-eslint/no-explicit-any */

const TYPED = "กะหล่ำม่วง";
const RIGHT = "กะหล่ำปลีม่วง";

let seq = 0;
function row(patch: Partial<NameCorrectionRow> & { produce_item_id: string }) {
  seq += 1;
  return {
    id: seq,
    typed_name: TYPED,
    unit: "หัว",
    canonical_name: RIGHT as string | null,
    decided_by: "person" as const,
    answered_at: "2026-12-25T10:00:00+00:00",
    ...patch,
  };
}

function reader(rows: ReturnType<typeof row>[], error: { code: string; message: string } | null = null) {
  const calls: string[][] = [];
  const client = {
    from: () => ({
      select: () => ({
        in: (_column: string, names: string[]) => {
          calls.push(names);
          const matched = rows.filter((r) => names.includes(r.typed_name));
          return {
            order: () => ({
              range: async (from: number, to: number) =>
                error ? { data: null, error } : { data: matched.slice(from, to + 1), error: null },
            }),
          };
        },
      }),
    }),
  };
  return { client: client as any, calls };
}

async function learn(rows: ReturnType<typeof row>[], typedName = TYPED, unit: string | null = "หัว") {
  const learned = await loadLearnedNames(reader(rows).client, [{ typedName, unit }]);
  return learned.get(learnedNameKey(typedName, unit));
}

describe("feature flag", () => {
  test("only the exact string true enables it", () => {
    const before = process.env[PRODUCE_NAME_CARD_ENV];
    for (const [value, expected] of [["true", true], ["TRUE", false], ["1", false], ["", false]] as const) {
      process.env[PRODUCE_NAME_CARD_ENV] = value;
      expect(isProduceNameCardEnabled()).toBe(expected);
    }
    if (before === undefined) delete process.env[PRODUCE_NAME_CARD_ENV];
    else process.env[PRODUCE_NAME_CARD_ENV] = before;
  });
});

describe("recordNameCorrections", () => {
  const input: NameCorrectionRow = {
    produce_item_id: "a", typed_name: TYPED, unit: "หัว", canonical_name: null,
    decided_by: "person", answered_by_line_user_id: "U1", source_id: "C1",
    line_event_id: "e1", answered_at: "2026-12-25T10:00:00Z",
  };
  const writer = (error: { code: string; message: string } | null) => {
    const inserts: unknown[] = [];
    const client = { from: () => ({ insert: async (rows: unknown) => { inserts.push(rows); return { error }; } }) };
    return { client: client as any, inserts };
  };

  test("inserts all rows in one call", async () => {
    const { client, inserts } = writer(null);
    expect(await recordNameCorrections(client, [input, { ...input, produce_item_id: "b" }])).toBe("recorded");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toHaveLength(2);
  });

  test("reports a redelivery and throws anything else", async () => {
    expect(await recordNameCorrections(writer({ code: "23505", message: "dup" }).client, [input])).toBe("duplicate");
    await expect(recordNameCorrections(writer({ code: "42501", message: "denied" }).client, [input]))
      .rejects.toThrow("denied");
  });
});

describe("loadLearnedNames", () => {
  test("learns an agreed rename across items", async () => {
    expect(await learn([row({ produce_item_id: "a" }), row({ produce_item_id: "b" })]))
      .toEqual({ kind: "rename", canonicalName: RIGHT });
  });

  test("learns an agreed keep", async () => {
    expect(await learn([row({ produce_item_id: "a", canonical_name: null })])).toEqual({ kind: "keep" });
  });

  test("any disagreement is not learned", async () => {
    expect(await learn([row({ produce_item_id: "a" }), row({ produce_item_id: "b", canonical_name: null })]))
      .toBeUndefined();
    expect(await learn([row({ produce_item_id: "a" }), row({ produce_item_id: "b", canonical_name: "กะหล่ำปลี" })]))
      .toBeUndefined();
  });

  test("the latest answer of an item wins, by time then id", async () => {
    expect(await learn([
      row({ produce_item_id: "a", canonical_name: null, answered_at: "2026-12-25T11:00:00+00:00" }),
      row({ produce_item_id: "a" }),
    ])).toEqual({ kind: "keep" });
    expect(await learn([row({ produce_item_id: "a" }), row({ produce_item_id: "a", canonical_name: null })]))
      .toEqual({ kind: "keep" });
  });

  test("learned rows are not evidence", async () => {
    expect(await learn([row({ produce_item_id: "a", decided_by: "learned" })])).toBeUndefined();
    expect(await learn([
      row({ produce_item_id: "a" }),
      row({ produce_item_id: "b", decided_by: "learned", canonical_name: "กะหล่ำปลี" }),
    ])).toEqual({ kind: "rename", canonicalName: RIGHT });
  });

  test("never renames an approved name or renames to an unapproved one", async () => {
    expect(await learn([row({ produce_item_id: "a", typed_name: "กะหล่ำปลี" })], "กะหล่ำปลี")).toBeUndefined();
    expect(await learn([row({ produce_item_id: "a", canonical_name: "กะหล่ำดาวอังคาร" })])).toBeUndefined();
  });

  test("units are compared after alias normalization and kept apart", async () => {
    const rows = [row({ produce_item_id: "a", unit: "กก.", typed_name: TYPED })];
    expect(await learn(rows, TYPED, "โล")).toEqual({ kind: "rename", canonicalName: RIGHT });
    expect(await learn(rows, TYPED, "หัว")).toBeUndefined();
  });

  test("pages past one response and chunks the names", async () => {
    const many = Array.from({ length: 1500 }, (_, i) => row({ produce_item_id: `p${i}` }));
    many.push(row({ produce_item_id: "last", canonical_name: null }));
    expect(await learn(many)).toBeUndefined();
    const { client, calls } = reader([]);
    await loadLearnedNames(client, Array.from({ length: 250 }, (_, i) => ({ typedName: `n${i}`, unit: null })));
    expect(calls.map((c) => c.length)).toEqual([100, 100, 50]);
  });

  test("a missing table is empty; other errors throw", async () => {
    for (const code of ["42P01", "PGRST205"]) {
      const { client } = reader([], { code, message: "missing" });
      expect((await loadLearnedNames(client, [{ typedName: TYPED, unit: "หัว" }])).size).toBe(0);
    }
    const { client } = reader([], { code: "57014", message: "timeout" });
    await expect(loadLearnedNames(client, [{ typedName: TYPED, unit: "หัว" }])).rejects.toThrow("timeout");
  });
});

describe("resolveNameIssues", () => {
  const item = { id: "a", itemNumber: 2, productName: TYPED, unit: "หัว" };
  const vocabulary: ProduceValidationReconciliation = {
    kind: "unknown_product_vocabulary", itemNumber: 2, productName: TYPED,
    suggestions: [RIGHT, RIGHT, "กะหล่ำปลี", "กะหล่ำดอก", "กะหล่ำปลีนอก"]
      .map((canonicalName) => ({ productCode: "x", canonicalName })),
  };
  const notWithdrawn: ProduceValidationReconciliation = {
    kind: "product_not_withdrawn", itemNumber: 2, productName: TYPED, unit: "หัว", suggestions: [RIGHT],
  };
  const resolve = (
    issue: ProduceValidationReconciliation,
    answer?: LearnedName,
    roundProductNames: string[] = [],
  ) => resolveNameIssues({
    issues: [issue],
    learned: new Map(answer ? [[learnedNameKey(TYPED, "หัว"), answer]] : []),
    items: [item],
    roundProductNames,
  });
  const empty = { automatic: [], ask: [], noChoice: [] };
  const rename: LearnedName = { kind: "rename", canonicalName: RIGHT };

  test("asks with at most three distinct choices", () => {
    expect(resolve(vocabulary)).toEqual({
      ...empty,
      ask: [{ item, kind: "unknown_product_vocabulary", choices: [RIGHT, "กะหล่ำปลี", "กะหล่ำดอก"] }],
    });
  });

  test("applies a learned rename to a vocabulary issue", () => {
    expect(resolve(vocabulary, rename)).toEqual({ ...empty, automatic: [{ item, canonicalName: RIGHT }] });
  });

  test("applies a learned rename to a return only when the round withdrew it", () => {
    expect(resolve(notWithdrawn, rename, [RIGHT]).automatic).toEqual([{ item, canonicalName: RIGHT }]);
    expect(resolve(notWithdrawn, rename).ask).toEqual([{ item, kind: "product_not_withdrawn", choices: [RIGHT] }]);
  });

  test("a learned keep silences vocabulary only", () => {
    expect(resolve(vocabulary, { kind: "keep" })).toEqual(empty);
    expect(resolve(notWithdrawn, { kind: "keep" }).ask).toHaveLength(1);
  });

  test("offers a return the withdrawn name whose middle word was dropped, and only a withdrawn one", () => {
    const issues = [{ ...notWithdrawn, suggestions: [] }];
    const ask = (roundProductNames: string[]) =>
      resolveNameIssues({ issues, learned: new Map(), items: [item], roundProductNames }).ask;
    expect(ask([RIGHT])).toEqual([{ item, kind: "product_not_withdrawn", choices: [RIGHT] }]);
    expect(ask(["ฝรั่ง"])).toEqual([]);
  });

  test("separates issues with nothing to offer and ignores other kinds and unknown items", () => {
    expect(resolve({ ...notWithdrawn, suggestions: [] }))
      .toEqual({ ...empty, noChoice: [{ item, kind: "product_not_withdrawn", choices: [] }] });
    expect(resolve({ ...notWithdrawn, itemNumber: 9 })).toEqual(empty);
    expect(resolve({
      kind: "unit_not_withdrawn", itemNumber: 2, productName: TYPED, unit: "หัว", withdrawnUnits: ["โล"],
    })).toEqual(empty);
  });
});

describe("loadSameNameItems", () => {
  const tables: Record<string, Record<string, unknown>[]> = {
    produce_sessions: [
      { id: "out", accountability_round_id: "r1", voided_at: null },
      { id: "back", accountability_round_id: "r1", voided_at: null },
      { id: "voided", accountability_round_id: "r1", voided_at: "2026-12-25T01:00:00Z" },
      { id: "elsewhere", accountability_round_id: "r2", voided_at: null },
      { id: "alone", accountability_round_id: null, voided_at: null },
    ],
    produce_items: [
      { id: "1", session_id: "out", product_name: TYPED, unit: "หัว" },
      { id: "2", session_id: "out", product_name: "ฝรั่ง", unit: "โล" },
      { id: "3", session_id: "back", product_name: TYPED, unit: "โล" },
      { id: "4", session_id: "voided", product_name: TYPED, unit: "หัว" },
      { id: "5", session_id: "elsewhere", product_name: TYPED, unit: "หัว" },
      { id: "6", session_id: "alone", product_name: TYPED, unit: "หัว" },
    ],
  };
  function database(failing?: string) {
    return {
      from(table: string) {
        let rows = tables[table]!;
        const query: any = {
          select: () => query,
          eq: (column: string, value: unknown) => { rows = rows.filter((r) => r[column] === value); return query; },
          is: (column: string, value: unknown) => { rows = rows.filter((r) => r[column] === value); return query; },
          in: (column: string, values: unknown[]) => { rows = rows.filter((r) => values.includes(r[column])); return query; },
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve(table === failing
              ? { data: null, error: { message: "down" } }
              : { data: rows, error: null }).then(resolve),
        };
        return query;
      },
    } as any;
  }
  const ids = async (sessionId: string, accountabilityRoundId: string | null) =>
    (await loadSameNameItems(database(), { sessionId, accountabilityRoundId, typedName: TYPED })).map((r) => r.id);

  test("covers every live document of the round, whatever the unit", async () => {
    expect(await ids("out", "r1")).toEqual(["1", "3"]);
  });

  test("covers only its own document without a round", async () => {
    expect(await ids("alone", null)).toEqual(["6"]);
  });

  test.each(["produce_sessions", "produce_items"])("a failed %s read throws", async (table) => {
    await expect(loadSameNameItems(database(table), {
      sessionId: "out", accountabilityRoundId: "r1", typedName: TYPED,
    })).rejects.toThrow("down");
  });
});

/** In-memory stand-in for the PostgREST calls the product-name card answer makes. Tests only. */

export type FakeRow = Record<string, unknown>;

export const PRODUCE_NAME_TABLES = [
  "produce_items",
  "produce_sessions",
  "produce_transactions",
  "produce_transactions_all",
  "produce_name_corrections",
] as const;

export const ITEM = {
  withdrawal: "00000000-0000-4000-8000-000000000001",
  return: "00000000-0000-4000-8000-000000000002",
  otherRound: "00000000-0000-4000-8000-000000000003",
  voided: "00000000-0000-4000-8000-000000000004",
};

export const TYPED = "กะหล่ำม่วง";
export const RIGHT = "กะหล่ำปลีม่วง";
export const DATE = "2026-12-25";

export class ProduceNameFakeDb {
  tables: Record<string, FakeRow[]> = Object.fromEntries(
    [...PRODUCE_NAME_TABLES, "raw_messages"].map((t) => [t, []]),
  );
  selectErrors: Record<string, { code?: string; message: string }> = {};
  insertError: { code: string; message: string } | null = null;
  reads: string[] = [];

  get recorded() {
    return this.tables.produce_name_corrections;
  }

  /** The view: saved rows under their corrected names, latest answer first. */
  private corrected(): FakeRow[] {
    return this.tables.produce_items.map((item) => {
      const session = this.tables.produce_sessions.find((row) => row.id === item.session_id)!;
      const answer = this.recorded.filter((row) => row.produce_item_id === item.id
        || (row.accountability_round_id !== null && row.accountability_round_id === session.accountability_round_id
          && row.typed_name === item.product_name)).at(-1);
      return {
        ...item,
        product_name: answer?.canonical_name ?? item.product_name,
        base_transaction_type: item.transaction_type,
        transaction_date: session.session_date,
        staff_name: "ดำ",
      };
    });
  }

  from(table: string) {
    if (!(table in this.tables)) throw new Error(`unexpected table ${table}`);
    const filters: Array<(row: FakeRow) => boolean> = [];
    const run = () => {
      this.reads.push(table);
      const error = this.selectErrors[table] ?? null;
      if (error) return { data: null, error };
      const rows = table === "produce_transactions_all" ? this.corrected() : this.tables[table];
      return { data: rows.filter((row) => filters.every((f) => f(row))), error: null };
    };
    const query = {
      select: () => query,
      limit: () => query,
      order: () => query,
      range: () => query,
      is: (column: string, value: unknown) => query.eq(column, value),
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return query;
      },
      in: (column: string, values: unknown[]) => {
        filters.push((row) => values.includes(row[column]));
        return query;
      },
      maybeSingle: async () => {
        const result = run();
        return { data: result.data?.[0] ?? null, error: result.error };
      },
      then: <T>(resolve: (value: ReturnType<typeof run>) => T) => Promise.resolve(run()).then(resolve),
      insert: async (values: FakeRow[]) => {
        if (this.insertError) return { error: this.insertError };
        const key = (row: FakeRow) => `${row.produce_item_id}|${row.line_event_id}`;
        const existing = new Set(this.tables[table].map(key));
        if (values.some((row) => existing.has(key(row)))) {
          return { error: { code: "23505", message: "duplicate key" } };
        }
        this.tables[table].push(...values);
        return { error: null };
      },
    };
    return query;
  }

  asClient() {
    return this as never;
  }

  /** One saved document with one row. Returns nothing the tests need to keep. */
  addDocument(options: {
    itemId: string;
    name?: string;
    type?: string;
    roundId?: string | null;
    sessionId?: string;
    sourceId?: string;
    owner?: string;
    voided?: boolean;
    price?: number | null;
    quantity?: number | null;
  }) {
    const sessionId = options.sessionId ?? `session-${options.itemId}`;
    const roundId = options.roundId === undefined ? "round-1" : options.roundId;
    const name = options.name ?? TYPED;
    const type = options.type ?? "เบิก";
    if (!this.tables.produce_sessions.some((row) => row.id === sessionId)) {
      this.tables.raw_messages.push({ id: `raw-${sessionId}`, source_id: options.sourceId ?? "G-1" });
      this.tables.produce_sessions.push({
        id: sessionId,
        raw_message_id: `raw-${sessionId}`,
        line_user_id: options.owner ?? "U-owner",
        session_date: DATE,
        voided_at: options.voided ? `${DATE}T05:00:00Z` : null,
        accountability_round_id: roundId,
      });
    }
    const row = {
      product_name: name,
      unit: "หัว",
      item_number: this.tables.produce_items.filter((item) => item.session_id === sessionId).length + 1,
      quantity: options.quantity === undefined ? 5 : options.quantity,
      price_per_unit: options.price === undefined ? 20 : options.price,
      transaction_type: type,
    };
    this.tables.produce_items.push({
      id: options.itemId, session_id: sessionId, ...row,
    });
    if (!options.voided) {
      this.tables.produce_transactions.push({
        session_id: sessionId, accountability_round_id: roundId, ...row,
      });
    }
  }
}

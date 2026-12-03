import { expect, test } from "bun:test";
import { fruitRemittance, loadFruitRemittance } from "./fruit-remittance";
import {
  DATE,
  scopeFixture,
} from "../../../docs/handoffs/split-morning-brief-20261021/fixtures";

type Docs = Parameters<typeof fruitRemittance>[0];
type Bills = Parameters<typeof fruitRemittance>[1];
const doc = (round: string, kind: string, amount: number): Docs[number] =>
  ({
    accountability_round_id: round,
    product_name: "องุ่น",
    quantity: 1,
    unit: "ถุง",
    price_per_unit: amount,
    basis_price: null,
    basis_quantity: null,
    transaction_type: kind,
    market_name: "ราชพฤกษ์",
  }) as Docs[number];
const bill = (round: string, market: string, gross: number): Bills[number] => ({
  round,
  market,
  gross,
  source: "settlement",
});

test("round coverage preserves signed variance, explicit zeros, bill-only and document-only markets", () => {
  const labels = new Map([
    ["a", "ราชพฤกษ์"],
    ["b", "วัดตะกล่ำ"],
    ["c", "วัดทุ่งลานนา"],
    ["d", "หน้าเซเวน"],
  ]);
  const result = fruitRemittance(
    [
      doc("a", "เบิก", 100),
      doc("a", "คืน", 10),
      doc("b", "เบิก", 80),
      doc("b", "คืน", 80),
      doc("d", "เบิก", 200),
    ],
    [
      bill("a", "ราชพฤกษ์", 8500),
      bill("b", "วัดตะกล่ำ", 0),
      bill("c", "วัดทุ่งลานนา", 4000),
    ],
    labels,
  );
  expect(result).toMatchObject({
    due: 9000,
    bill: 12500,
    variance: -500,
    goods: 9000,
  });
  expect(result.rows.find((r) => r.market === "วัดทุ่งลานนา")).toMatchObject({
    due: null,
    bill: 4000,
    variance: null,
  });
  expect(result.rows.find((r) => r.market === "วัดตะกล่ำ")).toMatchObject({
    due: 0,
    bill: 0,
    variance: 0,
  });
  expect(result.rows.find((r) => r.market === "หน้าเซเวน")).toMatchObject({
    due: null,
    bill: null,
  });
});

test("confirmed date and round take precedence over draft, duplicate source and other-date amounts", async () => {
  const { db, client } = scopeFixture();
  const base = {
    market_label_normalized: "ราชพฤกษ์",
    accountability_round_id: "a",
    business_date: DATE,
  };
  db.seed("digital_white_sheet_cash_entries", [
    { ...base, white_sheet_sales: 200, finalized_at: "saved" },
    { ...base, white_sheet_sales: 900, finalized_at: null },
    {
      ...base,
      accountability_round_id: "b",
      white_sheet_sales: 27,
      finalized_at: "saved",
    },
    {
      ...base,
      accountability_round_id: "b",
      white_sheet_sales: 30,
      finalized_at: null,
    },
  ]);
  const settlement = {
    market_name: "ราชพฤกษ์",
    accountability_round_id: "a",
    settlement_date: DATE,
    money_cash: 50,
    money_transfer: 20,
    expenses: 15,
    labor: 10,
  };
  db.seed("settlement_entries", [
    settlement,
    { ...settlement, settlement_date: "2025-01-01" },
  ]);
  const r = await loadFruitRemittance(
    client,
    DATE,
    [doc("a", "เบิก", 100), doc("a", "คืน", 10)],
    new Map([
      ["a", "ราชพฤกษ์"],
      ["b", "ราชพฤกษ์"],
    ]),
    0,
    new Set(),
  );
  expect(r).toMatchObject({ bill: 12200, due: 9000, variance: 500 });
  expect(r.rows[0]?.partialPair).toBe(true);
});

test("synthetic supplemental arithmetic never groups different markets at runtime", () => {
  const examples = [
    ["ราชพฤกษ์", 980, 720.5, 0, 275],
    ["เฉลิมฯ72", 840, 610, 0, 220],
    ["ทรัพย์พัน", 610, 433.2, 0, 185],
    ["หน้าเซเวน", 559, 130, 0, 450],
    ["พาซิโอ้ผลไม้1", 1100, 820, 0, 260],
    ["พาซิโอ้ผลไม้2", 850, 585, 0, 271],
    ["วัดตะกล่ำ", 1250, 790, 40.5, 220],
    ["วัดทุ่งลานนา", 0, 0, 0, 245],
  ] as const;
  const docs: Docs = [],
    bills: Bills = [],
    labels = new Map<string, string>();
  for (const [name, issued, returned, damage, gross] of examples) {
    labels.set(name, name);
    bills.push(bill(name, name, gross * 100));
    if (issued) docs.push(doc(name, "เบิก", issued), doc(name, "คืน", returned));
    if (damage) docs.push(doc(name, "คืนเสีย", damage));
  }
  const r = fruitRemittance(docs, bills, labels);
  expect(r).toMatchObject({ goods: 408870, bill: 212600, due: 205980 });
  const secondTemple = r.rows.find((x) => x.market === "วัดทุ่งลานนา")!;
  expect(secondTemple.variance).toBeNull();
  // Explicit conditional comparison for this example only. Runtime keeps both market names.
  expect(r.variance! + secondTemple.bill!).toBe(6620);
  expect(22000 + 24500 - 41950).toBe(4550);
});

test("legacy settlement pairs only with a unique complete same-market round", () => {
  const market="ราชพฤกษ์", labels=new Map([["a",market],["b",market]]);
  const docs=[doc("a","เบิก",200),doc("a","คืน",40)];
  const legacy={...bill("a",market,17000),round:null};
  const compare=(d=docs,e:Bills=[legacy],unassigned=0)=>fruitRemittance(d,e,labels,true,unassigned).variance;
  expect(compare()).toBe(1000);
  expect(compare(docs,[{...legacy,gross:0}])).toBe(-16000);
  expect(compare(docs,[legacy,legacy])).toBeNull();
  expect(compare(docs,[legacy,bill("a",market,17000)])).toBeNull();
  expect(compare([...docs,doc("b","เบิก",10)])).toBeNull();
  expect(compare([...docs,{...docs[0]!,accountability_round_id:null}])).toBeNull();
  expect(compare([docs[0]!])).toBeNull();
  expect(compare(docs,[legacy],1)).toBeNull();
  expect(compare(docs,[{...legacy,source:"sheet"}])).toBeNull();
  expect(compare(docs,[{...legacy,market:"วัดตะกล่ำ"}])).toBeNull();
  expect(compare([{...docs[0]!,market_name:"พาซิโอ้"},docs[1]!])).toBeNull();
});
test("only classified fruit returns enter the fruit card and quantity table",()=>{
  const docs=[doc("a","เบิก",1000),doc("a","คืน",100),
    {...doc("a","คืน",80),product_name:"ส้มโอแพค",unit:"แพค"},
    {...doc("a","คืน",50),product_name:"ผักบุ้ง"}];
  const r=fruitRemittance(docs,[],new Map([["a","ราชพฤกษ์"]]));
  expect(r.goods).toBe(10000);
  expect(r.returns.map(x=>x.name)).toEqual(["องุ่น"]);
  expect(r.recorded.returnSatang).toBe(23000);
  expect(r.due).toBe(77000);
});

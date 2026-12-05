import { expect, test } from "bun:test";
import { DATE, scopeFixture } from "../../../docs/handoffs/split-morning-brief-20261021/fixtures";
import { loadMorningBriefReport } from "./morning-brief-service";
import { produceSectionOf } from "./produce-section";
import { fruitCoverageLines } from "./morning-brief";
import { buildMorningBriefMessages } from "./morning-brief-message";
import { fruitCoverage } from "./fruit-coverage";
import { morningBriefMarket } from "./morning-brief-identity";

test.each(["ส้มโอเซี่ยน","ส้มโอเชี่ยน","ส้มโอเซียน","ส้มจุก","แคนตาลุป","สับปะรดถุง","แอปเปิ่ลเขียว","แอปเปิัล","แอปเปิัลเขียว","มะม่วงเบา","ฝรัง","แตนตาลุป","ส้มจุกไต้หวัน","ฝรั่งเก่า","องุ่นคืมสัน"])("reviewed exact classification %s",name=>expect(produceSectionOf(name, name === "สับปะรดถุง" ? "ถุง" : undefined)).toBe("fruit"));
test("unknown stays visible, source names preserved, other scope excluded",async()=>{
  const {client,db}=scopeFixture();
  const rows=db.rows("produce_transactions");
  rows.find(r=>r.id==="durian-เบิก")!.product_name="สินค้าใหม่ไม่รู้จัก";
  rows.find(r=>r.id==="durian-คืน")!.product_name="สินค้าใหม่ไม่รู้จัก";
  const before=JSON.stringify(rows);
  const report=await loadMorningBriefReport(client,DATE,"fruit");
  expect(report.fruitCoverage?.all).toMatchObject({count:4,withdrawalSatang:90000,returnSatang:22000,unknown:0});
  expect(report.fruitCoverage?.outside.count).toBe(4);
  expect(report.fruitCoverage?.details.map(r=>r.name)).toContain("สินค้าใหม่ไม่รู้จัก");
  expect(report.fruitCoverage?.fruit.count).toBe(0);
  expect(fruitCoverageLines(report).join(" ")).toContain("ไม่รวมในยอดเฉพาะผลไม้ 4 รายการ");
  expect(buildMorningBriefMessages(report).join(" ")).toContain("เบิกรวม 900.00 บาท");
  expect(JSON.stringify(rows)).toBe(before);
  expect((await loadMorningBriefReport(client,DATE,"vegetable")).fruitCoverage).toBeUndefined();
});
test("raw unknown amounts and differences are not silently treated as complete",()=>{
  const {rows}=scopeFixture();
  const w={...rows.find(r=>r.id==="durian-เบิก")!,quantity:null};
  const c=fruitCoverage([w] as never,{fruit:{withdrawalValueSatang:100,goodReturnValueSatang:0} as never});
  expect(c.all.unknown).toBe(1);
  expect(c.withdrawalDeltaSatang).toBe(-100);
});

test("unassigned market stays separate and retains its raw return and withdrawal", async()=>{
  const report=await loadMorningBriefReport(scopeFixture({alias:"พาซิโอ้"}).client,DATE,"fruit");
  const c=report.fruitCoverage!;
  expect(c.all.count+c.unassigned.count).toBe(6);
  expect(c.unassigned).toMatchObject({count:2,withdrawalSatang:20000,returnSatang:6000});
  expect(c.unassignedMarkets).toHaveLength(1);
  expect(c.unassignedMarkets[0]).toMatchObject({market:"พาซิโอ้",count:2});
  expect(fruitCoverageLines(report).join(" ")).toContain("คืน 60.00 บาท");
});
test("exact reporting-only market alias includes raw source rows without changing stored round",async()=>{
  const fixture=scopeFixture({alias:"ทรัพย์พันธ์"});
  const before=JSON.stringify(fixture.db.rows("accountability_rounds"));
  expect(morningBriefMarket("ทรัพย์พันธ์")).toBe("ทรัพย์พัน");
  expect(morningBriefMarket("ทรัพย์พันธุ์")).toBe("");
  const report=await loadMorningBriefReport(fixture.client,DATE,"fruit");
  expect(report.sourceTransactions).toHaveLength(6);
  expect(report.fruitCoverage?.unassigned.count).toBe(0);
  expect(report.sales.markets?.some(m=>m.marketLabel==="ทรัพย์พัน")).toBe(true);
  expect(JSON.stringify(fixture.db.rows("accountability_rounds"))).toBe(before);
  expect((await loadMorningBriefReport(fixture.client,DATE,"vegetable")).sourceTransactions).toHaveLength(0);
});

test("coverage recognizes good and damaged return buckets separately, including legacy spelling",()=>{
  const {rows}=scopeFixture();
  const row=rows.find(r=>r.id==="durian-คืน")!;
  const damaged=[{...row,transaction_type:"เสีย"},{...row,transaction_type:"คืนเสียเพิ่ม"}];
  const c=fruitCoverage([row,...damaged] as never,undefined);
  expect(c.fruit).toMatchObject({count:3,unknown:0,returnSatang:2000,damageSatang:4000});
});

test("stock coverage detects missing quantities and duplicate display keys without changing source rows",async()=>{
  const f=scopeFixture();
  const report=await loadMorningBriefReport(f.client,DATE,"fruit");
  const raw=f.rows.filter(r=>r.accountability_round_id==="durian"||r.accountability_round_id==="fruit");
  const plan=structuredClone(report.purchasePlanning);
  const group=Object.values(plan).find(g=>g.items?.some(i=>i.productName==="หมอนทอง"))!;
  const item=group.items!.find(i=>i.productName==="หมอนทอง")!;
  const before=JSON.stringify(raw);
  expect(fruitCoverage(raw as never,report.produceFinancial,[],plan).stockDifferences).toEqual([]);
  item.marketStockQuantity=0;
  const missing=fruitCoverage(raw as never,report.produceFinancial,[],plan);
  expect(missing.stockDifferences).toContainEqual({name:"หมอนทอง",unit:"กก.",rawQuantity:1,reportQuantity:0});
  group.items!.push({...item,marketStockQuantity:1});
  expect(fruitCoverage(raw as never,report.produceFinancial,[],plan).duplicateStockKeys).toBe(1);
  expect(JSON.stringify(raw)).toBe(before);
});
test("document exposure preserves 17 omitted rows in a synthetic scenario", () => {
  const template = scopeFixture().rows[0]!;
  const line = (name: string, kind: string, amount: number, id: number) => ({
    ...template, id: String(id), market_name: "ตลาดตัวอย่าง", transaction_date: "2026-08-22",
    product_name: name, unit: "ลูก", transaction_type: kind, quantity: 1, price_per_unit: amount,
  });
  // Fabricated amounts exercise all-category exposure without using business data.
  const excluded = [
    line("องุ่นไรออส", "เบิก", 120.3, 1),
    ...Array.from({length: 8}, (_, i) => line("สินค้ารอจัดหมวด", "เบิก", 1, 2+i)),
    line("องุ่น", "คืน", 68.5, 10),
    ...Array.from({length: 7}, (_, i) => line("สินค้ารอจัดหมวด", "คืน", 1, 11+i)),
  ];
  const omitted = fruitCoverage(excluded as never, undefined);
  expect(omitted.all).toMatchObject({count:17, withdrawalSatang:12830, returnSatang:7550});
  const coverage = fruitCoverage([...excluded, line("หมอนทอง", "เบิก", 458.25, 18),
    line("หมอนทอง", "คืน", 240.40, 19)] as never, undefined);
  expect(coverage.all).toMatchObject({withdrawalSatang:58655, returnSatang:31590, damageSatang:0});
  expect(coverage.markets[0]).toMatchObject(coverage.all);
  expect(coverage.sources[0]).toMatchObject({name:"องุ่นไรออส",category:"fruit"});
  expect(coverage.unclassified.count).toBeGreaterThanOrEqual(15);
});

test("bagged pineapple keeps its own identity and evidence rules in the fruit report", async () => {
  async function report(issuedName: string, quantity = 3) {
    const { db, client } = scopeFixture();
    const docs = db.rows("produce_transactions");
    Object.assign(docs.find(row => row.id === "fruit-เบิก")!,
      { product_name: issuedName, unit: "ถุง", quantity: 9, price_per_unit: 17 });
    Object.assign(docs.find(row => row.id === "fruit-คืน")!,
      { product_name: "สับปะรดถุง", unit: "ถุง", quantity, price_per_unit: 17 });
    return loadMorningBriefReport(client, DATE, "fruit");
  }

  const bag = await report("สับปะรดถุง");
  expect(bag.verifiedFruitReturns).toContainEqual({ name: "สับปะรดถุง", unit: "ถุง", quantity: 3 });
  for (const name of ["สับปะรด", "ส้บปะรด"]) {
    const separate = await report(name);
    expect(separate.documentTotals).toEqual(bag.documentTotals);
    expect(separate.fruitCoverage?.sources).toContainEqual(expect.objectContaining({ name, unit: "ถุง" }));
    expect(separate.verifiedFruitReturns?.some(row => row.name === "สับปะรดถุง")).toBe(false);
  }
  const excess = await report("สับปะรดถุง", 10);
  expect(excess.salesDetails).toContainEqual(expect.objectContaining({
    productName: "สับปะรดถุง", expectedSalesSatang: null,
    reasons: expect.arrayContaining(["returns_exceed_withdrawal"]),
  }));
  expect(excess.verifiedFruitReturns?.some(row => row.name === "สับปะรดถุง")).toBe(false);
  expect(excess.documentTotals?.returnSatang).toBe(bag.documentTotals!.returnSatang + 7 * 1700);
  expect(produceSectionOf("สับปะรดถุง", "ลูก")).toBe("other");
  expect(produceSectionOf("สับปะรดถุง", "ถุง")).toBe("fruit");
});

test("missing good returns and an explicitly zero good return stay distinguishable", async () => {
  async function summarize(withZeroReturn: boolean) {
    const {db, client} = scopeFixture();
    const rows = db.rows("produce_transactions");
    const index = rows.findIndex(row => row.id === "durian-คืน");
    if (withZeroReturn) rows[index]!.quantity = 0;
    else rows.splice(index, 1);
    return loadMorningBriefReport(client, DATE, "fruit");
  }
  const missing = await summarize(false);
  const zero = await summarize(true);
  expect(missing.fruitCoverage!.hasFruitReturn).toBe(false);
  expect(missing.verifiedFruitReturns).toEqual([]);
  expect(zero.fruitCoverage!.hasFruitReturn).toBe(true);
  expect(zero.verifiedFruitReturns).toContainEqual({name:"หมอนทอง",unit:"โล",quantity:0});
});

test("fruit verifies each documented price lot once and leaves issue-only prices open", async () => {
  async function replay(highReturn: number | null, lowReturn: number) {
    const {db,client} = scopeFixture();
    const rows = db.rows("produce_transactions");
    for (const kind of ["เบิก","คืน"]) {
      const original = rows.find(r => r.id === "durian-" + kind)!;
      original.quantity = kind === "เบิก" ? 20 : lowReturn;
      original.price_per_unit = 16;
      if (kind === "คืน" && highReturn === null) continue;
      rows.push({...original,id:original.id + "-second",quantity:kind === "เบิก" ? 20 : highReturn,price_per_unit:20});
      db.rows("produce_sessions").find(s => s.id === original.session_id)!.total_items = 2;
    }
    return (await loadMorningBriefReport(client,DATE,"fruit")).fruitFinancial!.salesValueSatang;
  }
  expect(await replay(12,10)).toBe(32000);
  expect(await replay(null,10)).toBe(0);
  expect(await replay(0,10)).toBe(56000);
  // Total returns still fit the aggregate, but a return exceeds its own price lot.
  expect(await replay(21,10)).toBe(0);
});

test("historical Rios spelling reaches the fruit report under the existing product identity", async () => {
  const { db, client } = scopeFixture();
  const docs = db.rows("produce_transactions");
  Object.assign(docs.find(row => row.id === "fruit-เบิก")!,
    { product_name: "องุ่นไรออส", unit: "โล", quantity: 5, price_per_unit: 33 });
  Object.assign(docs.find(row => row.id === "fruit-คืน")!,
    { product_name: "องุ่นไร้ออส", unit: "โล", quantity: 2, price_per_unit: 33 });
  const report = await loadMorningBriefReport(client, DATE, "fruit");
  expect(report.fruitCoverage?.sources).toContainEqual(expect.objectContaining({
    name: "องุ่นไรออส", category: "fruit", quantity: 5, price: 33,
  }));
  expect(report.verifiedFruitReturns).toContainEqual({ name: "องุ่นไร้ออส", unit: "โล", quantity: 2 });
  expect(report.salesDetails).toContainEqual(expect.objectContaining({
    productName: "องุ่นไร้ออส", expectedSalesSatang: 9900,
  }));

  for (const product_name of ["องุ่นไร้แดง", "องุ่น"]) {
    Object.assign(docs.find(row => row.id === "fruit-คืน")!, { product_name });
    const distinct = await loadMorningBriefReport(client, DATE, "fruit");
    expect(distinct.documentTotals).toEqual(report.documentTotals);
    expect(distinct.verifiedFruitReturns?.some(row => row.name.startsWith("องุ่น"))).toBe(false);
  }
});

test("the fruit report never substitutes another orange for Juk orange", async () => {
  const { db, client } = scopeFixture();
  const docs = db.rows("produce_transactions");
  const issue = docs.find(row => row.id === "fruit-เบิก")!;
  const returned = docs.find(row => row.id === "fruit-คืน")!;
  Object.assign(issue, { product_name: "ส้มจุก", unit: "โล", quantity: 7, price_per_unit: 23 });
  Object.assign(returned, { product_name: "ส้มจุก", unit: "โล", quantity: 3, price_per_unit: 23 });
  const exact = await loadMorningBriefReport(client, DATE, "fruit");
  expect(exact.verifiedFruitReturns).toContainEqual({ name: "ส้มจุก", unit: "โล", quantity: 3 });
  expect(exact.fruitCoverage?.sources).toContainEqual(expect.objectContaining({
    name: "ส้มจุก", unit: "โล", category: "fruit", quantity: 3, price: 23,
  }));

  issue.product_name = "ส้มจีน";
  const distinct = await loadMorningBriefReport(client, DATE, "fruit");
  expect(distinct.documentTotals).toEqual(exact.documentTotals);
  expect(distinct.verifiedFruitReturns?.some(row => row.name === "ส้มจุก")).toBe(false);
});

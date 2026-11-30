import { expect, test } from "bun:test";
import { DATE, scopeFixture } from "../../../docs/handoffs/split-morning-brief-20261021/fixtures";
import { loadMorningBriefReport } from "./morning-brief-service";
import { produceSectionOf } from "./produce-section";
import { fruitCoverageLines } from "./morning-brief";
import { buildMorningBriefMessages } from "./morning-brief-message";
import { fruitCoverage } from "./fruit-coverage";

test.each(["ส้มโอเซี่ยน","ส้มโอเชี่ยน","ส้มโอเซียน","ส้มจุก","แคนตาลุป","สับปะรดถุง","แอปเปิ่ลเขียว","แอปเปิัล","แอปเปิัลเขียว","มะม่วงเบา","ฝรัง","แตนตาลุป","ส้มจุกไต้หวัน"])("reviewed exact classification %s",name=>expect(produceSectionOf(name)).toBe("fruit"));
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
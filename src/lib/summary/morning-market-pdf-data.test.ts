import { describe, expect, test } from "bun:test";
import { morningMarketPdfData } from "./morning-market-pdf-data";

const line = (market: string, round: string, product: string, unit: string, kind: string, qty: string, price: string) => ({
  market_name: market, accountability_round_id: round, product_name: product, unit,
  transaction_type: kind, quantity: qty, price_per_unit: price,
});
describe("morning market PDF", () => {
  test("fruit markets include vegetables and keep bagged pineapple separate", () => {
    const market = "วัดตะกล่ำ";
    const inputs = [
      line(market,"r","มะเขือราชินี","โล","เบิก","10","80"),
      line(market,"r","มะเขือราชินี","โล","คืน","8.3","80"),
      line(market,"r","สับปะรด","ลูก","เบิก","10","20"),
      line(market,"r","สับปะรด","ลูก","คืน","3","20"),
      line(market,"r","สับปะรดถุง","ถุง","เบิก","10","50"),
      line(market,"r","สับปะรดถุง","ถุง","คืน","2","50"),
      line(market,"r","ผลไม้กล่อง","กล่อง","เบิก","6","20"),
      line(market,"r","ผลไม้กล่อง","กล่อง","คืน","2","20"),
      line(market,"r","ผลไม้กล่อง","กล่อง","คืนเสีย","1","20"),
    ];
    const d = morningMarketPdfData(inputs,new Map(),"fruit");
    expect(d.totals.goodReturn.satang).toBe(86400);
    expect(d.returns.find(r=>r.name==="มะเขือราชินี")?.satang).toBe(66400);
    expect(d.special[1]!.total.withdrawal.milli).toBe(10000);
    expect(d.special[0]!.total.damagedReturn.satang).toBe(2000);
    expect(d.totals.netSatang).toBe(73600);
  });
  test("keeps already recorded spellings and counts only finalized fruit boxes in the box table", () => {
    const market = "ตลาดสมมติ";
    const report = morningMarketPdfData([
      line(market, "r", "ผลไมักล่อง", "กล่อง", "คืน", "2", "17"),
      line(market, "r", "ผลไม้กล่อง", "กล่อง", "คืน", "3", "19"),
      line(market, "r", "เมล่อนกล่อง", "กล่อง", "คืน", "4", "23"),
    ], new Map([["r", market]]), "fruit");
    expect(report.totals.goodReturn.satang).toBe(18300);
    expect(report.special[0]).toMatchObject({ product: "boxes", total: { goodReturn: { milli: 3000, satang: 5700 } } });
    expect(report.returns).toContainEqual(expect.objectContaining({ name: "ผลไมักล่อง", satang: 3400 }));
  });

  test("vegetable scope filters fruit extras but preserves recorded damage", () => {
    const m="พาซิโอ้ผัก";
    const d=morningMarketPdfData([
      line(m,"r","ผักกาดขาว","โล","เบิก","5","30"),
      line(m,"r","ผักกาดขาว","โล","คืน","2","30"),
      line(m,"r","ผักกาดขาว","โล","คืนเสีย","1","30"),
      line(m,"r","สับปะรดถุง","ถุง","คืน","1","50"),
      line(m,"r","ผลไม้กล่อง","กล่อง","คืน","2","20"),
    ],new Map(),"vegetable");
    expect(d.returns.map(r=>r.name)).toEqual(["ผักกาดขาว"]);
    expect(d.totals.damagedReturn.satang).toBe(3000);
    expect(d.totals.netSatang).toBe(6000);
  });
  test("separate rounds never turn missing returns into sales", () => {
    const m="วัดตะกล่ำ";
    const d=morningMarketPdfData([
      line(m,"r1","ฝรั่ง","โล","เบิก","6","40"),
      line(m,"r2","ฝรั่ง","โล","คืน","4","40"),
    ],new Map(),"fruit");
    expect(d.totals.netSatang).toBeNull();
    expect(d.totals.netPartial).toBe(true);
    expect(d.totals.goodReturn.satang).toBe(16000);
  });
});

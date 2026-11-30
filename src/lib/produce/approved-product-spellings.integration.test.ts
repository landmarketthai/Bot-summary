import { expect, test } from "bun:test";
import { APPROVED_PRODUCT_SPELLINGS, approvedSpellingForUnit } from "./approved-product-spellings";
import { canonicalProduceProductIdentity, approvedProductCode } from "./product-vocabulary";
import { canonicalIdentity } from "@/lib/summary/purchase-planning";
import { calculateSalesReport, type SalesSourceRow } from "@/lib/sales/calculate";
import { productNameWarningText } from "./product-name-warning";

test.each([...APPROVED_PRODUCT_SPELLINGS])("approved spelling flows through intake, planning and sales: $alias",({alias,canonicalName,unit})=>{
  expect(approvedSpellingForUnit(alias,unit)).toBe(canonicalName);
  expect(canonicalProduceProductIdentity(alias,unit)).toBe(canonicalName);
  expect(canonicalIdentity(alias,unit)?.productName).toBe(canonicalName);
  const row:SalesSourceRow={sourceId:"Csynthetic",marketName:"ตลาดสมมติ",sessionId:"synthetic-withdraw",sessionKind:"main",productName:alias,unit,quantity:5,transactionType:"เบิก"};
  const returned:SalesSourceRow={...row,sessionId:"synthetic-return",productName:canonicalName,quantity:2,transactionType:"คืน"};
  const original=JSON.stringify([row,returned]);
  const sales=calculateSalesReport({businessDate:"2026-10-01",rows:[row,returned]});
  const items=sales.markets.flatMap(m=>m.rows);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({productName:canonicalName,withdrawnQuantity:5,goodReturnQuantity:2,soldQuantity:3});
  expect(JSON.stringify([row,returned])).toBe(original);
  expect(approvedSpellingForUnit(alias,"หวี")).toBeNull();
  expect(canonicalProduceProductIdentity(alias,"หวี")).toBe(alias);
});
test("uncoded approved names are not allocated a fake code or mapped to generic fruit",()=>{
  expect(approvedProductCode("ส้มโอเชี่ยน")).toBeNull();
  expect(approvedProductCode("แคนตาลูป")).toBeNull();
  expect(canonicalProduceProductIdentity("ฝรั่งแดง","โล")).toBe("ฝรั่งแดง");
  expect(canonicalProduceProductIdentity("สับปะรดถุง","ถุง")).toBe("สับปะรดถุง");
  expect(canonicalProduceProductIdentity("ส้มโอเชี่บน","โล")).toBe("ส้มโอเชี่บน");
});
test("unknown and unmatched names remain visible and do not claim matching",()=>{
  const warning=productNameWarningText([{kind:"unknown_product_vocabulary",itemNumber:1,productName:"ผลไม้สมมติ",suggestions:[]},{kind:"product_not_withdrawn",itemNumber:2,productName:"ผักสมมติ",unit:"กำ",suggestions:["ผักสมมติหนึ่ง"]}]);
  expect(warning).toContain("ไม่พบชื่อที่ตรงกัน");
  expect(warning).toContain("ชื่อใกล้เคียง ผักสมมติหนึ่ง");
  expect(warning).toContain("บันทึกตามที่กรอกแล้ว");
  expect(productNameWarningText([])).toBe("");
});
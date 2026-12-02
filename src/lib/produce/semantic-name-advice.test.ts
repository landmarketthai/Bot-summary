import { test, expect } from "bun:test";
import { excludeSensitiveNameIssues, filteredProductNameCandidates, getSemanticNameAdvice, selectNameAdviceRequest } from "./semantic-name-advice";
import { productNameWarningText } from "./product-name-warning";
import type { ProduceValidationReconciliation } from "./entry-validation";
const issue:ProduceValidationReconciliation={kind:"unknown_product_vocabulary",itemNumber:4,productName:"แอปเปิัล",suggestions:[{canonicalName:"แอปเปิ้ลเขียว",productCode:"private-code"},{canonicalName:"ชื่อคนสมมติ",productCode:"private-code-2"}]};
const response=(candidate_id:unknown,overrides:Record<string,unknown>={})=>new Response(JSON.stringify({status:"completed",model:"gpt-6-luna",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify({candidate_id})}]}],...overrides}));
test("only filtered product name and static dictionary candidates leave process",async()=>{
  let calls=0;
  const r=await getSemanticNameAdvice([issue],{enabled:true,apiKey:"synthetic",transport:async(url,init)=>{
    calls++;expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init?.redirect).toBe("error");
    const b=JSON.parse(String(init?.body));
    expect(b.store).toBe(false);expect(b.model).toBe("gpt-6-luna");
    expect(JSON.parse(b.input)).toEqual({query:"แอปเปิัล",candidates:[{handle:"c1",name:"แอปเปิ้ล"}]});
    for(const forbidden of ["private-code","ชื่อคนสมมติ","แอปเปิ้ลเขียว","itemNumber","quantity","market","price"]) expect(b.input).not.toContain(forbidden);
    return response("c1");
  }});
  expect(calls).toBe(1);expect(r).toEqual({itemNumber:4,name:"แอปเปิ้ล"});
  expect(productNameWarningText([issue],r)).toContain("AI แนะนำข้อ 4: แอปเปิ้ล (ยังไม่ยืนยัน)");
});
test("new product-like spelling not on the old allowlist is eligible",()=>{
  for(const [name,target] of [["ส้มโอเชี่ยนน","ส้มโอเชี่ยน"],["องุ่นคิมสันน","องุ่นคิมสัน"],["แคนตาลูปป","แคนตาลูป"]]){
    expect(filteredProductNameCandidates(name!)).toContain(target!);
  }
});
test("no PII-like text, digits, mixed scripts, controls, packages or exact aliases sent",async()=>{
  let calls=0;const config={enabled:true,apiKey:"synthetic",transport:async()=>{calls++;return response("c1")}};
  for(const name of ["ชื่อคนสมมติ","คุณแอปเปิัล","พี่แอปเปิัล","แอปเปิัล 20","แอปเปิัล๒๐","แอปเปิัล@x","แอปเปิัล\n","แอปเปิัล\u200b","แอปเปิัลA","ส้มโอเซี่ยน","ฝรัง","สับปะรดถุง","ฝรั่งแดง","ชื่อสินค้าใหม่สมมติ"]){
    expect(selectNameAdviceRequest([{...issue,productName:name}])).toBeNull();
    expect(await getSemanticNameAdvice([{...issue,productName:name}],config)).toBeNull();
  }
  expect(calls).toBe(0);
  expect(await getSemanticNameAdvice([issue],{...config,enabled:false})).toBeNull();
  expect(calls).toBe(0);
});
test("candidate selection independent of transaction master; no packaging or variety stripping",()=>{
  const other:ProduceValidationReconciliation={kind:"product_not_withdrawn",itemNumber:5,productName:"แอปเปิัล",unit:"ลูก",suggestions:["ข้อมูลลับ","ฝรั่ง"]};
  expect(selectNameAdviceRequest([other])?.choices).toEqual(["แอปเปิ้ล"]);
  expect(filteredProductNameCandidates("สับปะรดถุง")).not.toContain("สับปะรด");
  expect(filteredProductNameCandidates("องุ่นคิมสันน")).not.toContain("องุ่น");
  expect(filteredProductNameCandidates("แอปเปิ้ลเขียวน")).not.toContain("แอปเปิ้ล");
});
test("rejects bad response, wrong handle, refusal, incomplete, provider failure, timeout",async()=>{
  for(const res of [response("c99"),response(null),response("c1",{status:"incomplete"}),response("c1",{model:"other"}),response("c1",{output:[{type:"message",role:"assistant",content:[{type:"refusal"}]}]}),new Response("bad",{status:429}),new Response("bad")]){
    expect(await getSemanticNameAdvice([issue],{enabled:true,apiKey:"synthetic",transport:async()=>res})).toBeNull();
  }
  expect(await getSemanticNameAdvice([issue],{enabled:true,apiKey:"synthetic",timeoutMs:5,transport:()=>new Promise(()=>{})})).toBeNull();
});
test("only one request even with several eligible rows, no mutation",async()=>{
  const rows=[issue,{...issue,itemNumber:9}];const before=JSON.stringify(rows);let calls=0;
  await getSemanticNameAdvice(rows,{enabled:true,apiKey:"synthetic",transport:async()=>{calls++;return response("c1")}});
  expect(calls).toBe(1);expect(JSON.stringify(rows)).toBe(before);
});

test("exclude current seller and market identity tokens locally before calling provider",()=>{
  expect(excludeSensitiveNameIssues([issue],["แอปเปิัล"])).toEqual([]);
  expect(excludeSensitiveNameIssues([issue],["คุณสมมติ-แอปเปิ้ล"])).toEqual([]);
  expect(excludeSensitiveNameIssues([issue],["สมมติ","ตลาดจำลอง"])).toEqual([issue]);
});

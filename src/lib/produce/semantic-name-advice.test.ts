import { test, expect } from "bun:test";
import { getSemanticNameAdvice, selectNameAdviceRequest } from "./semantic-name-advice";
import { productNameWarningText } from "./product-name-warning";
import type { ProduceValidationReconciliation } from "./entry-validation";
const issue:ProduceValidationReconciliation={kind:"unknown_product_vocabulary",itemNumber:4,productName:"แอปเปิัล",suggestions:[{canonicalName:"แอปเปิ้ล",productCode:"private-code"},{canonicalName:"แอปเปิ้ลเขียว",productCode:"private-code-2"},{canonicalName:"ชื่อคนสมมติ",productCode:"private-code-3"}]};
const response=(candidate_id:unknown,overrides:Record<string,unknown>={})=>new Response(JSON.stringify({status:"completed",model:"gpt-6-luna",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify({candidate_id})}]}],...overrides}));
test("name-only request bounded to previously reviewed vocabulary and local dictionary candidates",async()=>{
  let calls=0;
  const r=await getSemanticNameAdvice([issue],{enabled:true,apiKey:"synthetic",transport:(async(url,init)=>{
    calls++;expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init?.redirect).toBe("error");
    const b=JSON.parse(String(init?.body));
    expect(b.store).toBe(false);
    expect(b.model).toBe("gpt-6-luna");
    expect(JSON.parse(b.input)).toEqual({query:"แอปเปิัล",candidates:[{handle:"c1",name:"แอปเปิ้ล"},{handle:"c2",name:"แอปเปิ้ลเขียว"}]});
    expect(String(init?.body)).not.toContain("private-code");
    return response("c1");
  })});
  expect(calls).toBe(1);expect(r).toEqual({itemNumber:4,name:"แอปเปิ้ล"});
  expect(productNameWarningText([issue],r)).toContain("AI แนะนำข้อ 4: แอปเปิ้ล (ยังไม่ยืนยัน)");
});
test("disabled, arbitrary new text, empty candidates, approved alias never leave process",async()=>{
  const transport=(async()=>{throw Error("must not call")});
  const config={enabled:true,apiKey:"synthetic",transport};
  expect(await getSemanticNameAdvice([issue],{...config,enabled:false})).toBeNull();
  for(const name of ["สมมติ ชื่อคน เบอร์โทร 0812345678","ส้มโอเซี่ยน","ฝรัง"]){
    expect(selectNameAdviceRequest([{...issue,productName:name}])).toBeNull();
    expect(await getSemanticNameAdvice([{...issue,productName:name}],config)).toBeNull();
  }
  expect(selectNameAdviceRequest([{...issue,suggestions:[]}])).toBeNull();
});
test("rejects bad response, wrong handle, refusal, incomplete, provider failure, timeout",async()=>{
  for(const res of [response("c99"),response(null),response("c1",{status:"incomplete"}),response("c1",{model:"other"}),response("c1",{output:[{type:"message",role:"assistant",content:[{type:"refusal"}]}]}),new Response("bad",{status:429}),new Response("bad")]){
    expect(await getSemanticNameAdvice([issue],{enabled:true,apiKey:"synthetic",transport:(async()=>res)})).toBeNull();
  }
  expect(await getSemanticNameAdvice([issue],{enabled:true,apiKey:"synthetic",timeoutMs:5,transport:(()=>new Promise(()=>{}))})).toBeNull();
});
test("only one request even with several eligible rows, no mutation",async()=>{
  const rows=[issue,{...issue,itemNumber:9}];const before=JSON.stringify(rows);let calls=0;
  await getSemanticNameAdvice(rows,{enabled:true,apiKey:"synthetic",transport:(async()=>{calls++;return response("c2")})});
  expect(calls).toBe(1);expect(JSON.stringify(rows)).toBe(before);
});

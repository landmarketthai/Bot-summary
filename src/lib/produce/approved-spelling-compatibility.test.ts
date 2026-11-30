import { expect, test } from "bun:test";
import { parseWeighSession } from "@/lib/parsers/weigh-session/parser";
import { weighSessionBusinessFingerprint } from "./business-fingerprint";
import { approvedSpellingCompatibility } from "./approved-spelling-compatibility";
const parsed=(name:string,unit="โล")=>parseWeighSession(["สมมติ-ราชพฤกษ์ เบิก 29/11/2569",`1.${name}40บาท`,`2${unit}`].join("\n"),"2026-11-29");
test("canonical resend reserves hashes of all previously approved spellings at the same unit",()=>{
  const doc=parsed("ส้มโอเชี่ยน");
  const before=JSON.stringify(doc);
  const c=approvedSpellingCompatibility(doc);
  expect(c.overflow).toBe(false);
  for(const name of ["ส้มโอเซียบ","ส้มโอเซียน","ส้มโอเซี่ยน","ส้มโอเชี่ยน"]){
    expect(c.hashes).toContain(weighSessionBusinessFingerprint(parsed(name)));
  }
  expect(c.hashes).not.toContain(weighSessionBusinessFingerprint(parsed("ส้มโอ")));
  expect(JSON.stringify(doc)).toBe(before);
  expect(approvedSpellingCompatibility(parsed("ส้มโอเชี่ยน","ลูก"))).toEqual({hashes:[],overflow:false});
});
test("additional documents retain intentional append behavior; variant explosions fail closed",()=>{
  const doc=parsed("ส้มโอเชี่ยน");
  expect(approvedSpellingCompatibility({...doc,session_kind:"additional"})).toEqual({hashes:[],overflow:false});
  expect(approvedSpellingCompatibility({...doc,items:Array.from({length:5},(_,i)=>({...doc.items[0],item_number:i+1}))})).toEqual({hashes:[],overflow:true});
});

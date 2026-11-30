import type { ProduceValidationReconciliation } from "./entry-validation";
import type { SemanticNameAdvice } from "./semantic-name-advice";
/** Advice only. Persisted amounts and names are unchanged by this message. */
export function productNameWarningText(issues: readonly ProduceValidationReconciliation[], advice: SemanticNameAdvice | null = null): string {
  const names = issues.filter(x=>x.kind==="unknown_product_vocabulary"||x.kind==="product_not_withdrawn");
  if (!names.length) return "";
  const clean=(value:string)=>[...value.replace(/[\r\n\t]+/g," ").trim()].slice(0,80).join("");
  const lines=names.slice(0,5).map(x=>{
    const choices=x.kind==="unknown_product_vocabulary"?x.suggestions.map(s=>s.canonicalName):x.suggestions;
    return `• ข้อ ${x.itemNumber}: ${clean(x.productName)} — ${choices.length?"ชื่อใกล้เคียง "+choices.slice(0,2).map(clean).join(" / "):"ไม่พบชื่อที่ตรงกัน"}`;
  });
  if(advice && names.slice(0,5).some(x=>x.itemNumber===advice.itemNumber)) lines.push(`AI แนะนำข้อ ${advice.itemNumber}: ${clean(advice.name)} (ยังไม่ยืนยัน)`);
  if(names.length>5)lines.push(`…อีก ${names.length-5} รายการ`);
  return ["⚠️ ตรวจสอบชื่อสินค้า (บันทึกตามที่กรอกแล้ว)",...lines,"โปรดตรวจชื่อและแจ้งผู้ดูแลหากต้องแก้ไข ไม่ได้จับคู่ชื่อคลุมเครืออัตโนมัติ"].join("\n");
}

/** Explicit user-approved spellings. No product code is invented. Unit evidence
 * restricts automatic intake/reporting correction; units themselves are not changed.
 * Keep separate from legacy fingerprint normalization. */
import { normalizeUnitAlias } from "@/lib/parsers/weigh-session/units";
export const APPROVED_PRODUCT_SPELLINGS = Object.freeze([
  {alias:"ส้มโอเซียบ", canonicalName:"ส้มโอเชี่ยน", unit:"โล"},
  {alias:"ส้มโอเซียน", canonicalName:"ส้มโอเชี่ยน", unit:"โล"},
  {alias:"ฝรัง", canonicalName:"ฝรั่ง", unit:"โล"},
  {alias:"แอปเปิัลเขียว", canonicalName:"แอปเปิ้ลเขียว", unit:"ลูก"},
  {alias:"แคนตาลุป", canonicalName:"แคนตาลูป", unit:"ลูก"},
  {alias:"ส้มโอเซี่ยน", canonicalName:"ส้มโอเชี่ยน", unit:"โล"},
  {alias:"องุ่นคืมสัน", canonicalName:"องุ่นคิมสัน", unit:"โล"},
  {alias:"เซียนทัอ", canonicalName:"เซียนท้อ", unit:"โล"},
].map(row=>Object.freeze(row)));
const mechanical=(name:string)=>name.normalize("NFC").replace(/\s+/g," ").trim();
export function approvedSpellingForUnit(name:string,unit:string|null|undefined):string|null {
  const normalized=normalizeUnitAlias(unit??"");
  const row=APPROVED_PRODUCT_SPELLINGS.find(x=>x.alias===mechanical(name)&&x.unit===normalized);
  return row?.canonicalName??null;
}
export function isReviewedFieldSpelling(name:string,unit:string|null|undefined):boolean {
  const normalized=normalizeUnitAlias(unit??"");
  return APPROVED_PRODUCT_SPELLINGS.some(x=>x.unit===normalized&&x.canonicalName===mechanical(name));
}

/** Exact names for individual Hom bananas. A bunch keeps its own unit. */
export function reviewedHomBananaSpellingForUnit(name: string, unit: string | null | undefined): string | null {
  const spelling = mechanical(name);
  return (spelling === "กล้วยหอมลูก" || spelling === "กล่วยหอมลูก") && normalizeUnitAlias(unit ?? "") === "ลูก"
    ? "กล้วยหอม" : null;
}

// Matching and classification only. Preserve the recorded spelling and the
// existing persistence/fingerprint contract.
export function reviewedMatchingSpellingForUnit(name: string, unit: string | null | undefined): string | null {
  return mechanical(name) === "องุ่นไรออส" && normalizeUnitAlias(unit ?? "") === "โล"
    ? "องุ่นไร้ออส" : reviewedHomBananaSpellingForUnit(name, unit);
}

export function matchingSpellingForUnit(name: string, unit: string | null | undefined): string | null {
  return reviewedMatchingSpellingForUnit(name, unit) ?? approvedSpellingForUnit(name, unit);
}

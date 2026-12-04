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
  if (normalized === "ถุง" && mechanical(name) === "สับปะรดถุง") return true;
  return [...APPROVED_PRODUCT_SPELLINGS, ...REVIEWED_MATCHING_SPELLINGS]
    .some(x => x.unit === normalized && x.canonicalName === mechanical(name));
}

// Exact matching-only names. The parser and persistence continue to retain
// these new source labels; the identity is used by validation and read models.
// Keep the existing finalization spelling/fingerprint registry independent.
export const REVIEWED_MATCHING_SPELLINGS = Object.freeze([
  { alias: "น้อนหน่า", canonicalName: "น้อยหน่า", unit: "โล" },
  { alias: "ผลไมักล่อง", canonicalName: "ผลไม้กล่อง", unit: "กล่อง" },
  { alias: "เเอปเปิ้ลเขียว", canonicalName: "แอปเปิ้ลเขียว", unit: "ลูก" },
  { alias: "กล่วยน้ำหว่า", canonicalName: "กล้วยน้ำว้า", unit: "หวี" },
  { alias: "ส้บปะรด", canonicalName: "สับปะรด", unit: "ลูก" },
].map(row => Object.freeze(row)));

export function reviewedMatchingSpellingForUnit(name: string, unit: string | null | undefined): string | null {
  const normalized = normalizeUnitAlias(unit ?? "");
  return REVIEWED_MATCHING_SPELLINGS.find(row => row.alias === mechanical(name) && row.unit === normalized)?.canonicalName ?? null;
}

export function matchingSpellingForUnit(name: string, unit: string | null | undefined): string | null {
  return reviewedMatchingSpellingForUnit(name, unit) ?? approvedSpellingForUnit(name, unit);
}

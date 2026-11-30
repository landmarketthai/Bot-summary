import type { WeighSession } from "@/lib/parsers/weigh-session/types";
import { normalizeUnitAlias } from "@/lib/parsers/weigh-session/units";
import { APPROVED_PRODUCT_SPELLINGS } from "@/lib/produce/approved-product-spellings";
import { weighSessionBusinessFingerprint, weighSessionCompatibilityFingerprints } from "@/lib/produce/business-fingerprint";
const MAX_VARIANTS=256;
/** Reproduce pre-alias hashes for canonical resends of the same main document.
 * No fuzzy matching, price changes, cross-unit variants, or historical writes.
 * Bound combinatorics and fail closed on overflow rather than silently omit hashes. */
export function approvedSpellingCompatibility(parsed:WeighSession):{hashes:string[];overflow:boolean}{
  if(parsed.session_kind!=="main")return {hashes:[],overflow:false};
  let variants:WeighSession["items"][]=[[]];
  let changed=false;
  for(const item of parsed.items){
    const name=item.product_name.normalize("NFC").replace(/\s+/g," ").trim();
    const unit=normalizeUnitAlias(item.unit??"");
    const mapping=APPROVED_PRODUCT_SPELLINGS.find(x=>x.unit===unit&&(x.alias===name||x.canonicalName===name));
    const names=mapping?[...new Set([item.product_name,mapping.canonicalName,...APPROVED_PRODUCT_SPELLINGS.filter(x=>x.unit===unit&&x.canonicalName===mapping.canonicalName).map(x=>x.alias)])]:[item.product_name];
    if(names.length>1)changed=true;
    if(variants.length*names.length>MAX_VARIANTS)return {hashes:[],overflow:true};
    variants=variants.flatMap(items=>names.map(product_name=>[...items,{...item,product_name}]));
  }
  if(!changed)return {hashes:[],overflow:false};
  const hashes=new Set<string>();
  for(const items of variants){
    const variant={...parsed,items};
    hashes.add(weighSessionBusinessFingerprint(variant));
    for(const hash of weighSessionCompatibilityFingerprints(variant))hashes.add(hash);
  }
  return {hashes:[...hashes].sort(),overflow:false};
}

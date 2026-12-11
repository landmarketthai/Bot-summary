import { exactLineTotalScaled, scaledToSatang, toScaledDecimal } from "@/lib/produce/exact-line-total";
import { canonicalProduceProductIdentity } from "@/lib/produce/product-vocabulary";
import { normalizeUnitAlias } from "@/lib/parsers/weigh-session/units";
import { documentProductSection } from "./fruit-coverage";
import { morningBriefMarket } from "./morning-brief-identity";
import { baseTransactionType } from "./transactions";
import type { MorningBriefScope } from "./morning-brief";

type Row = {
  market_name: string | null; accountability_round_id: string | null;
  product_name: string | null; unit: string | null; transaction_type: string;
  quantity: string | number | null; price_per_unit: string | number | null;
  basis_quantity?: string | number | null; basis_price?: string | number | null;
};
type Slot = { count: number; qty: bigint; money: bigint; unknown: number; invalidQty: number };
const zero = BigInt(0);
const kinds = ["เบิก", "คืน", "คืนเสีย"] as const;
type Kind = typeof kinds[number];
type Group = Record<Kind, Slot>;
const slot = (): Slot => ({ count: 0, qty: zero, money: zero, unknown: 0, invalidQty: 0 });
const group = (): Group => ({ เบิก: slot(), คืน: slot(), คืนเสีย: slot() });
function get<K,V>(m: Map<K,V>, k: K, create: () => V): V {
  const old = m.get(k); if (old !== undefined) return old;
  const next = create(); m.set(k,next); return next;
}
function push(s: Slot, q: bigint | null, amount: bigint | null) {
  s.count++;
  if (q == null || q < zero) s.invalidQty++; else s.qty += q;
  if (amount == null || amount < zero) s.unknown++; else s.money += amount;
}
const show = (s: Slot) => ({ count: s.count, milli: s.invalidQty ? null : Number(s.qty),
  satang: s.unknown ? null : Number(scaledToSatang(s.money)), unknown: s.unknown });
function view(g: Group) {
  const [withdrawal, goodReturn, damagedReturn] = kinds.map(k => show(g[k]));
  const comparable = withdrawal.count > 0 && goodReturn.count > 0 && kinds.every(k => !g[k].unknown);
  return { withdrawal, goodReturn, damagedReturn, netSatang: comparable ?
    Number(scaledToSatang(g.เบิก.money-g.คืน.money-g.คืนเสีย.money)) : null };
}
type Special = "boxes" | "bags";
export type MorningMarketPdfData = ReturnType<typeof morningMarketPdfData>;

export function morningMarketPdfData(rows: readonly Row[], labels: ReadonlyMap<string,string>, scope: MorningBriefScope) {
  const markets = new Map<string,Group>();
  const rounds = new Map<string, Map<string,Group>>();
  const returns = new Map<string,{name: string; unit: string; value: Slot}>();
  const special = { boxes: new Map<string, Group>(), bags: new Map<string, Group>() };
  const specialTotals = { boxes: group(), bags: group() };
  const total = group();
  let skipped = 0;
  for (const r of rows) {
    const name = r.product_name?.trim() || "ไม่ระบุชื่อ";
    const unit = normalizeUnitAlias(r.unit ?? "");
    // Intake aliases apply when a line is saved, so reruns keep the scope of recorded rows.
    const canonical = canonicalProduceProductIdentity(name, unit);
    const product: Special | null =
      canonical === "ผลไม้กล่อง" && unit === "กล่อง" ? "boxes" :
      unit === "ถุง" && ["สับปะรด","สับปะรดถุง","สัปปะรด","สัปปะรดถุง"].includes(canonical) ? "bags" : null;
    if (scope === "vegetable" && (product || documentProductSection(name, unit) === "fruit"
      || ["ผลไม้กล่อง","สับปะรด","สับปะรดถุง","สัปปะรด","สัปปะรดถุง"].includes(canonical))) continue;
    const market = labels.get(r.accountability_round_id ?? "") || morningBriefMarket(r.market_name);
    const k = baseTransactionType(r.transaction_type);
    if (!market || !k || !kinds.includes(k as Kind)) { skipped++; continue; }
    const kind = k as Kind;
    const q = toScaledDecimal(r.quantity,3);
    const amount = exactLineTotalScaled({ quantity:r.quantity, pricePerUnit:r.price_per_unit, basisQuantity:r.basis_quantity, basisPrice:r.basis_price });
    push(total[kind],q,amount);
    push(get(markets,market,group)[kind],q,amount);
    push(get(get(rounds,market,()=>new Map<string,Group>()),r.accountability_round_id ?? "",group)[kind],q,amount);
    if (kind === "คืน") {
      const key = JSON.stringify([name,unit]);
      push(get(returns,key,()=>({name,unit:unit || "ไม่ระบุหน่วย",value:slot()})).value,q,amount);
    }
    if (product && scope === "fruit") {
      push(get(special[product],market,group)[kind],q,amount);
      push(specialTotals[product][kind],q,amount);
    }
  }
  const order = (a: string,b: string) => a.localeCompare(b,"th");
  const net = (r: Map<string,Group>) => {
    const out = [...r.entries()].map(([id,g]) => ({ id, g, valid: Boolean(id) && view(g).netSatang != null }));
    return { amount:out.filter(x=>x.valid).reduce((sum,{g})=>sum+g.เบิก.money-g.คืน.money-g.คืนเสีย.money,zero),
      count:out.filter(x=>x.valid).length, partial:out.some(x=>!x.valid) };
  };
  const evaluated = [...markets].sort(([a],[b])=>order(a,b)).map(([market, g])=>({market,g, n:net(rounds.get(market)!)}));
  const netKnown = evaluated.some(x=>x.n.count);
  return {
    scope, skipped,
    totals: { ...view(total), netSatang:netKnown ? Number(scaledToSatang(evaluated.reduce((sum,x)=>sum+x.n.amount,zero))) : null,
      netPartial:evaluated.some(x=>x.n.partial) },
    markets: evaluated.map(({market,g,n})=>({market,...view(g),netSatang:n.count ? Number(scaledToSatang(n.amount)) : null, netPartial:n.partial})),
    returns: [...returns.values()].sort((a,b)=>order(a.name,b.name)||order(a.unit,b.unit))
      .map(({name,unit,value})=>({name,unit,...show(value)})),
    special: (["boxes","bags"] as const).map(product=>({product,total:view(specialTotals[product]),
      markets:evaluated.map(({market})=>({market,...view(special[product].get(market) ?? group())}))})),
  };
}

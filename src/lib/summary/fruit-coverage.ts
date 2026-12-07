import { filteredProductNameCandidates } from "@/lib/produce/semantic-name-advice";
import { matchingSpellingForUnit } from "@/lib/produce/approved-product-spellings";
import { normalizeProductName } from "./remaining-fruit";
import { exactLineTotalScaled, scaledToSatang } from "@/lib/produce/exact-line-total";
import { baseTransactionType } from "./transactions";
import { morningBriefProductIdentity, type MorningBriefReport } from "./morning-brief";
import { codeTableCategory, produceSectionOf } from "./produce-section";
import type { fetchSalesProduceRows } from "@/lib/sales/load";

type SourceRow = Awaited<ReturnType<typeof fetchSalesProduceRows>>[number];
type Money = { withdrawal: bigint; returned: bigint; damaged: bigint; count: number; unknown: number };
const empty = (): Money => ({ withdrawal: BigInt(0), returned: BigInt(0), damaged: BigInt(0), count: 0, unknown: 0 });
function add(total: Money, row: SourceRow) {
  total.count++;
  const kind = baseTransactionType(row.transaction_type ?? "");
  const amount = exactLineTotalScaled({quantity: row.quantity, pricePerUnit: row.price_per_unit,
    basisQuantity: row.basis_quantity, basisPrice: row.basis_price});
  if (amount == null || !["เบิก", "คืน", "คืนเสีย"].includes(kind ?? "")) { total.unknown++; return; }
  if (kind === "เบิก") total.withdrawal += amount;
  else if (kind === "คืน") total.returned += amount;
  else total.damaged += amount;
}
function display(t: Money) {
  return { count: t.count, unknown: t.unknown, withdrawalSatang: Number(scaledToSatang(t.withdrawal)),
    returnSatang: Number(scaledToSatang(t.returned)), damageSatang: Number(scaledToSatang(t.damaged)) };
}
export function documentProductSection(name: string, unit: string) {
  return produceSectionOf(matchingSpellingForUnit(name, unit) ?? normalizeProductName(name), unit);
}

/** Raw document money in assigned scope, independent of sales confirmation. */
export function documentTotals(rows: readonly SourceRow[]) {
  const total=empty();
  for(const row of rows)add(total,row);
  return {...display(total),netSatang:total.unknown||!total.count?null:Number(scaledToSatang(total.withdrawal-total.returned-total.damaged))};
}
/** Read-only audit of original rows. Classification does not approve a product match. */
export function fruitCoverage(rows: readonly SourceRow[], financial: MorningBriefReport["produceFinancial"], unassignedRows: readonly SourceRow[] = [], planning?: MorningBriefReport["purchasePlanning"], roundMarkets?: ReadonlyMap<string, string>) {
  const all = empty(), fruit = empty(), outside = empty(), unassigned = empty();
  const details = new Map<string, Money>();
  const unclassified = empty();
  const sources = [];
  const reviewSuggestions = new Map<string, string[]>();
  let hasFruitReturn = false;
  const markets = new Map<string, SourceRow[]>();
  const marketFruit = new Map<string, Money>();
  const fruitReturns = new Set<string>();
  const rawStock = new Map<string, number>();
  const stockKey = (name: string, unit: string) => JSON.stringify([name, unit === "โล" ? "กก." : unit]);
  let invalidStockRows = 0;
  for (const row of rows) {
    add(all, row);
    const market = roundMarkets?.get(row.accountability_round_id ?? "") || row.market_name || "(ไม่ระบุตลาด)";
    const documents = markets.get(market) ?? [];
    documents.push(row);
    markets.set(market, documents);
    const name = row.product_name?.trim() || "(ไม่ระบุชื่อ)";
    const unit = row.unit?.trim() || "(ไม่ระบุหน่วย)";
    const section = documentProductSection(name, unit);
    const unknownCategory = section === "other" && !codeTableCategory(name);
    if (unknownCategory) {
      add(unclassified, row);
      if (!reviewSuggestions.has(name)) reviewSuggestions.set(name, filteredProductNameCandidates(name));
    }
    sources.push({ id: row.id, sessionId: row.session_id, roundId: row.accountability_round_id,
      market, recordedMarket: row.market_name, name, unit, category: unknownCategory ? "unknown" : section,
      kind: row.transaction_type, quantity: row.quantity, price: row.price_per_unit,
      basisQuantity: row.basis_quantity, basisUnit: row.basis_unit, basisPrice: row.basis_price });
    if (section === "fruit") {
      add(fruit, row);
      const group = marketFruit.get(market) ?? empty();
      add(group, row);
      marketFruit.set(market, group);
      if (baseTransactionType(row.transaction_type) === "คืน") {
        hasFruitReturn = true;
        fruitReturns.add(market);
        if (row.quantity == null || !Number.isFinite(Number(row.quantity)) || Number(row.quantity) < 0 || !row.unit?.trim() || !row.product_name?.trim()) invalidStockRows++;
        else {
          const key = stockKey(morningBriefProductIdentity(name, unit).productName, unit);
          rawStock.set(key, (rawStock.get(key) ?? 0) + Math.round(Number(row.quantity) * 1000));
        }
      }
      continue;
    }
    add(outside, row);
    const key = JSON.stringify([row.market_name ?? "(ไม่ระบุตลาด)", name, unit, section]);
    const item = details.get(key) ?? empty();
    add(item,row); details.set(key,item);
  }
  const unresolvedMarkets = new Map<string, Money>();
  for (const row of unassignedRows) {
    add(unassigned, row);
    const name = row.market_name?.trim() || "(ไม่ระบุตลาด)";
    const group = unresolvedMarkets.get(name) ?? empty();
    add(group, row); unresolvedMarkets.set(name, group);
  }
  const plannedStock = new Map<string, number | null>();
  let duplicateStockKeys = 0;
  if (planning) for (const group of Object.values(planning)) for (const item of group.items ?? []) {
    const identity = morningBriefProductIdentity(item.productName, item.unit);
    if (produceSectionOf(identity.productName, item.unit) !== "fruit") continue;
    const key = stockKey(identity.productName, item.unit);
    if (plannedStock.has(key)) duplicateStockKeys++;
    plannedStock.set(key, item.marketStockQuantity == null ? null : Math.round(item.marketStockQuantity * 1000));
  }
  const stockDifferences = planning ? [...new Set([...rawStock.keys(), ...plannedStock.keys()])].flatMap(key => {
    const raw = rawStock.get(key) ?? 0, planned = plannedStock.get(key) ?? null;
    if (raw === (planned ?? 0) && (raw === 0 || planned !== null)) return [];
    const [name, unit] = JSON.parse(key) as [string,string];
    return [{name, unit, rawQuantity:raw/1000, reportQuantity:planned === null ? null : planned/1000}];
  }) : [];
  const a=display(all), f=display(fruit), o=display(outside);
  const reportW=financial?.fruit?.withdrawalValueSatang ?? 0, reportR=financial?.fruit?.goodReturnValueSatang ?? 0;
  return { sources, unclassified: display(unclassified), hasFruitReturn,
    reviewSuggestions: [...reviewSuggestions].filter(([, candidates]) => candidates.length)
      .map(([recordedName, candidates]) => ({ recordedName, candidates })),
    markets: [...markets].map(([market, documents]) => ({
      market, ...documentTotals(documents),
      fruit: marketFruit.has(market) ? display(marketFruit.get(market)!) : null,
      hasFruitReturn: fruitReturns.has(market),
      hasReturn: documents.some(row => baseTransactionType(row.transaction_type) === "คืน"),
    })), stockDifferences, duplicateStockKeys, invalidStockRows, all:a, fruit:f, outside:o, unassigned:display(unassigned), unassignedMarkets:[...unresolvedMarkets].map(([market,total])=>({market,...display(total)})), withdrawalDeltaSatang:f.withdrawalSatang-reportW, returnDeltaSatang:f.returnSatang-reportR,
    details:[...details].map(([key,value])=>{const [market,name,unit,section]=JSON.parse(key) as [string,string,string,"vegetable"|"other"];return {market,name,unit,section,...display(value)};})
      .sort((a,b)=>a.name.localeCompare(b.name,"th")||a.unit.localeCompare(b.unit,"th")) };
}

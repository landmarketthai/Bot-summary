import { exactLineTotalScaled, scaledToSatang } from "@/lib/produce/exact-line-total";
import { baseTransactionType } from "./transactions";
import { morningBriefProductIdentity, type MorningBriefReport } from "./morning-brief";
import { produceSectionOf } from "./produce-section";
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
/** Read-only audit of original rows. Classification does not approve a product match. */
export function fruitCoverage(rows: readonly SourceRow[], financial: MorningBriefReport["produceFinancial"], unassignedRows: readonly SourceRow[] = []) {
  const all = empty(), fruit = empty(), outside = empty(), unassigned = empty();
  const details = new Map<string, Money>();
  for (const row of rows) {
    add(all, row);
    const name = row.product_name?.trim() || "(ไม่ระบุชื่อ)";
    const unit = row.unit?.trim() || "(ไม่ระบุหน่วย)";
    const section = produceSectionOf(morningBriefProductIdentity(name, unit).productName);
    if (section === "fruit") { add(fruit, row); continue; }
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
  const a=display(all), f=display(fruit), o=display(outside);
  const reportW=financial?.fruit?.withdrawalValueSatang ?? 0, reportR=financial?.fruit?.goodReturnValueSatang ?? 0;
  return { all:a, fruit:f, outside:o, unassigned:display(unassigned), unassignedMarkets:[...unresolvedMarkets].map(([market,total])=>({market,...display(total)})), withdrawalDeltaSatang:f.withdrawalSatang-reportW, returnDeltaSatang:f.returnSatang-reportR,
    details:[...details].map(([key,value])=>{const [market,name,unit,section]=JSON.parse(key) as [string,string,string,"vegetable"|"other"];return {market,name,unit,section,...display(value)};})
      .sort((a,b)=>a.name.localeCompare(b.name,"th")||a.unit.localeCompare(b.unit,"th")) };
}

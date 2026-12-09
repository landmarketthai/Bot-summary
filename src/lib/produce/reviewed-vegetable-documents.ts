import { normalizeUnitAlias } from "@/lib/parsers/weigh-session/units";
import { baseTransactionType } from "@/lib/summary/transactions";
import { exactLineTotalScaled, scaledToSatang, toScaledDecimal } from "./exact-line-total";

type Row = {
  id: string | null;
  market_name: string | null;
  accountability_round_id: string | null;
  transaction_type: string | null;
  product_name: string | null;
  unit: string | null;
  quantity: number | string | null;
  price_per_unit: number | string | null;
  basis_quantity: number | string | null;
  basis_price: number | string | null;
};

const reviewedPacks = [
  ["ชุดแกงเปราะ", "แกงเปอะ"],
  ["ชุดเครื่องต้มจึด", "เครื่องต้มจึด"],
] as const;
const text = (value: string | null) => value?.normalize("NFC").trim() ?? "";
const unitOf = (row: Row) => normalizeUnitAlias(row.unit ?? "");

export function reviewedPackReturns(rows: readonly Row[], roundMarket: (round: string) => string | null | undefined) {
  const matches = new Map<string, { product_name: string; unit: "ชุด" }>();
  for (const [withdrawalName, returnName] of reviewedPacks) {
    const markets = new Map<string, Set<string>>();
    const withdrawals = new Set<string>();
    const returns: Row[] = [];
    for (const row of rows) {
      const round = row.accountability_round_id;
      if (!round || !roundMarket(round)) continue;
      const market = text(row.market_name);
      const name = text(row.product_name);
      const unit = unitOf(row);
      if (!((name === withdrawalName && unit === "ชุด") || (name === returnName && unit === "แพค"))) continue;
      const labels = markets.get(round) ?? new Set<string>();
      labels.add(market);
      markets.set(round, labels);
      const kind = baseTransactionType(row.transaction_type ?? "");
      if (name === withdrawalName && kind === "เบิก") withdrawals.add(round);
      if (name === returnName && (kind === "คืน" || kind === "คืนเสีย")) returns.push(row);
    }
    for (const row of returns) {
      const round = row.accountability_round_id;
      if (row.id && round && text(row.market_name) && withdrawals.has(round) && markets.get(round)?.size === 1) {
        matches.set(row.id, { product_name: withdrawalName, unit: "ชุด" });
      }
    }
  }
  return matches;
}

const flower = "ดอกผักปลัง";
const vegetableMarket = "พาซิโอ้ผัก";

export type ReviewedReturnAdjustment = {
  productName: typeof flower;
  unit: "โล";
  recordedQuantity: number;
  appliedQuantity: number;
  excludedQuantity: number;
  excludedSatang: number;
};

/** Private, single-round authorization. The persisted quantities, price and form must still agree. */
export function reviewedFlowerReturn(
  rows: readonly Row[],
  businessDate: string,
  roundMarket: (round: string) => string | null | undefined,
  authorization = process.env.REVIEWED_VEGETABLE_RETURN_ADJUSTMENT,
): { rowId: string; adjustment: ReviewedReturnAdjustment } | undefined {
  if (!authorization) return;
  let config: { businessDate?: string; roundId?: string; withdrawalQuantity?: string; returnQuantity?: string; unitPrice?: string } | null;
  try { config = JSON.parse(authorization); } catch { return; }
  if (!config || config.businessDate !== businessDate || typeof config.roundId !== "string"
    || !config.roundId || roundMarket(config.roundId) !== vegetableMarket
    || typeof config.withdrawalQuantity !== "string" || typeof config.returnQuantity !== "string"
    || typeof config.unitPrice !== "string") return;
  const documents = rows.filter(row => row.accountability_round_id === config.roundId && text(row.product_name) === flower);
  if (documents.length !== 2 || documents.some(row => text(row.market_name) !== vegetableMarket || unitOf(row) !== "โล"
    || row.basis_quantity != null || row.basis_price != null)) return;
  const withdrawal = documents.find(row => baseTransactionType(row.transaction_type ?? "") === "เบิก");
  const returned = documents.find(row => baseTransactionType(row.transaction_type ?? "") === "คืน");
  if (!withdrawal || !returned?.id) return;

  const issued = toScaledDecimal(withdrawal.quantity, 3);
  const recorded = toScaledDecimal(returned.quantity, 3);
  const price = toScaledDecimal(returned.price_per_unit, 2);
  if (issued == null || recorded == null || price == null || issued <= BigInt(0) || recorded <= issued
    || issued !== toScaledDecimal(config.withdrawalQuantity, 3)
    || recorded !== toScaledDecimal(config.returnQuantity, 3)
    || price !== toScaledDecimal(config.unitPrice, 2)
    || price !== toScaledDecimal(withdrawal.price_per_unit, 2) || price < BigInt(0)) return;

  const appliedQuantity = Number(issued) / 1000;
  const excludedQuantity = Number(recorded - issued) / 1000;
  const excludedValue = exactLineTotalScaled({ quantity: excludedQuantity, pricePerUnit: returned.price_per_unit, basisQuantity: null, basisPrice: null });
  if (excludedValue == null) return;
  return {
    rowId: returned.id,
    adjustment: {
      productName: flower, unit: "โล", recordedQuantity: Number(recorded) / 1000, appliedQuantity, excludedQuantity,
      excludedSatang: Number(scaledToSatang(excludedValue)),
    },
  };
}

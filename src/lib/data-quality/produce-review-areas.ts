import type { ProduceAlert } from "./produce-alerts";

type Reason = ProduceAlert["reasons"][number];

export const PRODUCE_REVIEW_AREAS = ["classification", "documents", "name"] as const;
type ReviewArea = typeof PRODUCE_REVIEW_AREAS[number];

export const PRODUCE_REVIEW_AREA_LABELS: Record<ReviewArea, string> = {
  classification: "ตกหมวด",
  documents: "ยอดต้องตรวจ",
  name: "ตรวจชื่อ",
};

const areaByReason: Record<Reason, ReviewArea> = {
  category: "classification",
  spelling: "name",
  unmatched_return: "documents",
  unmatched_withdrawal: "documents",
  return_above_issue: "documents",
  return_price_mismatch: "documents",
  pineapple_form_review: "documents",
};

export function groupProduceReviewReasons(reasons: readonly Reason[]) {
  const groups: Record<ReviewArea, Reason[]> = { classification: [], documents: [], name: [] };
  for (const reason of reasons) groups[areaByReason[reason]].push(reason);
  return groups;
}

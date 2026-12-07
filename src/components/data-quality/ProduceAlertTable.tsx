import type { ProduceAlert } from "@/lib/data-quality/produce-alerts";
import { RETURN_PRICE_EVIDENCE_LABELS } from "@/lib/data-quality/produce-alerts";
import {
  groupProduceReviewReasons,
  PRODUCE_REVIEW_AREAS,
  PRODUCE_REVIEW_AREA_LABELS,
} from "@/lib/data-quality/produce-review-areas";

const labels = {
  category: "ยังไม่ทราบหมวด",
  spelling: "ตรวจการสะกดหรือหน่วยของชื่อเทียบ",
  unmatched_return: "ชื่อหรือหน่วยคืนไม่ตรงกับใบเบิกในรอบ",
  unmatched_withdrawal: "มีใบเบิก แต่ยังไม่พบคืนดีที่ตรงกัน",
  return_above_issue: "จำนวนคืนรวมสูงกว่าที่เบิก",
  pineapple_form_review: "ตรวจชื่อสับปะรดที่บันทึกหน่วยถุง เพราะยังไม่พบชื่อเดียวกันในเอกสารอีกฝั่ง",
  return_price_mismatch: "ราคาต่อหน่วยฝั่งคืนไม่พบในใบเบิกของรอบ",
};
const moneyLabels = {
  fruit_documents: "อยู่ในยอดเอกสารตลาดผลไม้",
  vegetable_documents: "อยู่ในยอดเอกสารตลาดผัก",
  outside_scope: "อยู่นอกยอดตามตลาด · ยังระบุตลาดไม่ได้",
  missing_value: "ยังไม่มียอดเอกสารที่ใช้ได้",
};

export function ProduceAlertTable({ alerts, date }: { alerts: ProduceAlert[]; date: string }) {
  if (!alerts.length) return <p>ไม่พบรายการที่ต้องตรวจสอบในวันธุรกิจ {date}</p>;
  const rows = alerts.map(alert => ({ alert, reasons: groupProduceReviewReasons(alert.reasons) }));
  const classificationCount = rows.filter(({ reasons }) => reasons.classification.length > 0).length;
  const documentCount = rows.filter(({ reasons }) => reasons.documents.length > 0).length;
  const bothCount = rows.filter(({ reasons }) => reasons.classification.length > 0 && reasons.documents.length > 0).length;
  return (
    <section aria-label="รายการสินค้าที่ต้องตรวจสอบ" className="space-y-3">
      <p className="text-sm text-slate-700">วันธุรกิจ {date}</p>
      <dl className="grid gap-2 text-sm sm:grid-cols-3">
        <div className="rounded-md border border-slate-200 bg-white p-3">
          <dt>กลุ่มที่ต้องตรวจทั้งหมด</dt>
          <dd className="font-semibold">{rows.length} กลุ่ม</dd>
        </div>
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
          <dt>ตกหมวด</dt>
          <dd className="font-semibold">{classificationCount} กลุ่ม</dd>
        </div>
        <div className="rounded-md border border-blue-200 bg-blue-50 p-3">
          <dt>ยอดต้องตรวจ</dt>
          <dd className="font-semibold">{documentCount} กลุ่ม</dd>
        </div>
      </dl>
      {bothCount > 0 && (
        <p className="text-sm text-slate-700">มี {bothCount} กลุ่มที่อยู่ทั้งสองประเภท นับกลุ่มละหนึ่งครั้งในยอดรวม</p>
      )}
      <p className="text-sm text-slate-700">
        สถานะยอดเอกสารคำนวณจากข้อมูลและกติกาปัจจุบัน ยอดขายยืนยันและไฟล์ที่ส่งไปแล้วอาจใช้ข้อมูลคนละชุด
      </p>
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-100">
            <tr>
              <th scope="col" className="p-3">ชื่อที่บันทึก</th>
              <th scope="col" className="p-3">ตลาด / รอบ</th>
              <th scope="col" className="p-3">เหตุที่ต้องตรวจ</th>
              <th scope="col" className="p-3">รายการและยอดเอกสาร</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {rows.map(({ alert, reasons }) => (
              <tr key={alert.key} className="align-top">
                <th scope="row" className="p-3 font-medium">
                  {alert.originalName || "ไม่ระบุชื่อ"} · {alert.lines.length} รายการ
                </th>
                <td className="p-3">
                  {alert.market || alert.recordedMarket || "ไม่ระบุตลาด"}
                  {alert.recordedMarket && alert.market && alert.recordedMarket !== alert.market &&
                    <div>ชื่อในเอกสาร {alert.recordedMarket}</div>}
                  <div className="break-all text-slate-600">{alert.round || "ไม่ผูกรอบ"}</div>
                </td>
                <td className="space-y-2 p-3">
                  {PRODUCE_REVIEW_AREAS.map(area => reasons[area].length > 0 && (
                    <div key={area}>
                      <p className="font-semibold">{PRODUCE_REVIEW_AREA_LABELS[area]}</p>
                      <ul>
                        {reasons[area].map(reason => <li key={reason}>{labels[reason]}</li>)}
                      </ul>
                    </div>
                  ))}
                  {alert.suggestions.length > 0 && <div>ชื่อใกล้เคียง {alert.suggestions.join(", ")}</div>}
                </td>
                <td className="p-3">
                  <details open={alert.lines.length === 1 || alert.lines.some(line => line.priceEvidence)}>
                    <summary className="cursor-pointer">หลักฐาน {alert.lines.length} รายการ</summary>
                    <ul className="space-y-1 pt-1">
                      {alert.lines.map(line => (
                        <li key={line.id}>
                          {line.kind || "ไม่ทราบประเภท"} {line.quantity ?? "—"} {alert.unit || "ไม่ระบุหน่วย"}
                          {" · "}{line.valueSatang == null ? "—" : (line.valueSatang / 100).toFixed(2) + " บาท"}
                          <br /><span className="text-slate-600">{moneyLabels[line.moneyScope]}</span>
                          {line.returnAdjustment && (
                            <p>ใช้กระทบยอด {line.returnAdjustment.appliedQuantity} {line.returnAdjustment.unit}
                              {" · "}แยกส่วนเกิน {line.returnAdjustment.excludedQuantity} {line.returnAdjustment.unit}
                              {" · "}{(line.returnAdjustment.excludedSatang / 100).toFixed(2)} บาท</p>
                          )}
                          {line.priceEvidence && (
                            <div className="mt-1 text-slate-700">
                              <p>{RETURN_PRICE_EVIDENCE_LABELS[line.priceEvidence.status]}</p>
                              <p>ราคาเบิก {line.priceEvidence.withdrawalUnitPrices.length
                                ? `${line.priceEvidence.withdrawalUnitPrices.join(", ")} บาท/${line.priceEvidence.unit}`
                                : "—"}</p>
                              <p>ราคาคืน {line.priceEvidence.returnUnitPrice ?? "—"}
                                {line.priceEvidence.returnUnitPrice != null && (line.priceEvidence.unit
                                  ? ` บาท/${line.priceEvidence.unit}` : " บาท · ไม่ระบุหน่วย")}</p>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

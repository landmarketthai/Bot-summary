import type { ProduceAlert } from "@/lib/data-quality/produce-alerts";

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
  return (
    <section aria-label="รายการสินค้าที่ต้องตรวจสอบ" className="space-y-3">
      <p className="text-sm text-slate-700">
        วันธุรกิจ {date} · เปิดอยู่ {alerts.length} กลุ่ม
        <br />สถานะยอดเอกสารคำนวณจากข้อมูลและกติกาปัจจุบัน ยอดขายยืนยันและไฟล์ที่ส่งไปแล้วอาจใช้ข้อมูลคนละชุด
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
            {alerts.map(alert => (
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
                <td className="p-3">
                  {alert.reasons.map(reason => <div key={reason}>{labels[reason]}</div>)}
                  {alert.suggestions.length > 0 && <div>ชื่อใกล้เคียง {alert.suggestions.join(", ")}</div>}
                </td>
                <td className="p-3">
                  <details open={alert.lines.length === 1}>
                    <summary className="cursor-pointer">หลักฐาน {alert.lines.length} รายการ</summary>
                    <ul className="space-y-1 pt-1">
                      {alert.lines.map(line => (
                        <li key={line.id}>
                          {line.kind || "ไม่ทราบประเภท"} {line.quantity ?? "—"} {alert.unit || "ไม่ระบุหน่วย"}
                          {" · "}{line.valueSatang == null ? "—" : (line.valueSatang / 100).toFixed(2) + " บาท"}
                          <br /><span className="text-slate-600">{moneyLabels[line.moneyScope]}</span>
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

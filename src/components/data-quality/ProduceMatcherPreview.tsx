"use client";

import { useActionState } from "react";
import type { MatcherPreviewResult, matcherPreviewCases } from "@/lib/data-quality/produce-matcher-preview";

type Action = (state: MatcherPreviewResult | null, form: FormData) => Promise<MatcherPreviewResult>;
const labels = { known: "ระบบรู้จักแล้ว (ไม่ได้เรียก AI)", review: "รอตรวจ ไม่เดาชื่อ",
  suggestion: "ชื่อที่ AI เสนอ (ยังไม่บันทึก)", unavailable: "ทดลองไม่ได้หรือยังไม่ได้ตั้งค่าคีย์ Preview" };

export function ProduceMatcherPreview({ cases, action }: { cases: typeof matcherPreviewCases; action: Action }) {
  const [result, run, pending] = useActionState(action, null);
  return (
    <section aria-label="ทดลองตัวเสนอชื่อสินค้า" className="space-y-3 rounded-md border border-indigo-200 bg-indigo-50 p-4 text-sm">
      <h2 className="font-semibold">ทดลองตัวเสนอชื่อสินค้า</h2>
      <p>ใช้ตัวอย่างที่เตรียมไว้เท่านั้น ไม่แก้ชื่อที่บันทึก ไม่เปลี่ยนยอดหรือ PDF</p>
      <form action={run} className="flex flex-wrap items-center gap-2">
        <label htmlFor="matcher-preview-case">กรณีทดสอบ</label>
        <select id="matcher-preview-case" name="case" disabled={pending} className="rounded border bg-white p-2">
          {cases.map(c => (
            <option key={c.id} value={c.id}>{c.raw} ({c.unit}){c.id === "expanded" ? " · มีชื่อในตัวเลือก"
              : c.id === "missing" ? " · ไม่มีชื่อในตัวเลือก" : ""}</option>
          ))}
        </select>
        <button type="submit" disabled={pending} className="rounded bg-indigo-800 px-3 py-2 text-white disabled:opacity-60">
          {pending ? "กำลังตรวจ" : "ลองเสนอชื่อ"}
        </button>
      </form>
      <p role="status">{result && <>{labels[result.status]}{result.name && <>: <strong>{result.name}</strong></>}</>}</p>
    </section>
  );
}

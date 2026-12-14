import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminActor } from "@/lib/auth/admin";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { previousBangkokCalendarDateNow } from "@/lib/business-date";
import { isStrictBusinessDate } from "@/lib/sales/cron";
import { produceAlertMarkdown } from "@/lib/data-quality/produce-alert-markdown";
import { ProduceAlertExportButton } from "@/components/data-quality/ProduceAlertExportButton";
import { loadProduceAlerts } from "@/lib/data-quality/produce-alerts";
import { DashboardTopBar } from "@/components/dashboard/DashboardTopBar";
import { ProduceAlertTable } from "@/components/data-quality/ProduceAlertTable";

import { matcherPreviewCases, matcherPreviewEnabled } from "@/lib/data-quality/produce-matcher-preview";
import { ProduceMatcherPreview } from "@/components/data-quality/ProduceMatcherPreview";
import { runMatcherPreview } from "./matcher-preview-action";

export const dynamic = "force-dynamic";

export default async function ProduceAlertsPage({ searchParams }: {
  searchParams: Promise<{ date?: string }>;
}) {
  try {
    await requireAdminActor(await createClient());
  } catch {
    notFound();
  }
  const requested = (await searchParams).date;
  const date = typeof requested === "string" && isStrictBusinessDate(requested) ? requested : previousBangkokCalendarDateNow();
  const alerts = await loadProduceAlerts(createServiceClient(), date).catch(() => null);
  return (
    <>
      <DashboardTopBar title="รายการสินค้าที่ต้องตรวจสอบ" />
      <div className="space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link className="text-sm text-blue-700 underline" href="/admin/data-quality">กลับศูนย์คุณภาพข้อมูล</Link>
          <form method="get" className="flex flex-wrap items-center gap-2">
            <label htmlFor="produce-alert-date" className="text-sm">วันธุรกิจ</label>
            <input id="produce-alert-date" name="date" type="date" defaultValue={date} required
              className="rounded-md border border-slate-300 bg-white p-2 text-sm" />
            <button type="submit" className="rounded-md bg-slate-800 px-3 py-2 text-sm text-white">
              ดูรายการ
            </button>
          </form>
          {alerts !== null && <ProduceAlertExportButton {...produceAlertMarkdown(alerts, date)} />}
        </div>
        {matcherPreviewEnabled(process.env) && <ProduceMatcherPreview cases={matcherPreviewCases} action={runMatcherPreview} />}
        {alerts === null
          ? <p role="alert">โหลดรายการเพื่อตรวจสอบไม่ได้ กรุณาลองใหม่</p>
          : <ProduceAlertTable alerts={alerts} date={date} />}
      </div>
    </>
  );
}

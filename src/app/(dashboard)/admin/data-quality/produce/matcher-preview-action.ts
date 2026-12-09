"use server";

import { requireAdminActor } from "@/lib/auth/admin";
import { evaluateMatcherPreview, matcherPreviewEnabled, type MatcherPreviewResult } from "@/lib/data-quality/produce-matcher-preview";
import { createClient } from "@/lib/supabase/server";

export async function runMatcherPreview(_state: MatcherPreviewResult | null, form: FormData): Promise<MatcherPreviewResult> {
  if (!matcherPreviewEnabled(process.env)) return { status: "unavailable" };
  try {
    await requireAdminActor(await createClient());
  } catch {
    return { status: "unavailable" };
  }
  return evaluateMatcherPreview(form.get("case"), {
    key: process.env.BOT_SUMMARY_MATCHER_PREVIEW_OPENAI_API_KEY,
    transport: fetch,
  });
}

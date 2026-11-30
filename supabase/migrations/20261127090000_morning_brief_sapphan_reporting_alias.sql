-- Reporting only: shop-confirmed spelling, never change catalog aliases,
-- historical accountability rounds, transactions or duplicate fingerprints.
BEGIN;

CREATE OR REPLACE FUNCTION public.morning_brief_market(p_label text,p_seller text DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN normalize(btrim(p_label), NFC) = 'หนูเล็ก-พาซีโอ้' THEN
    CASE WHEN p_seller IS NULL OR normalize(btrim(p_seller),NFC)='หนูเล็ก' THEN 'พาซิโอ้ผัก' END
    WHEN normalize(btrim(p_seller), NFC)='หนูเล็ก' AND normalize(btrim(p_label), NFC) IN ('พาซีโอ้','พาซิโอ้','พาสิโอ้') THEN 'พาซิโอ้ผัก'
    ELSE (SELECT m.label FROM public.line_guided_menu_markets m
      WHERE m.active AND m.market_code = public.accountability_round_market_code(
        CASE WHEN normalize(btrim(p_label), NFC) = 'ทรัพย์พันธ์' THEN 'ทรัพย์พัน' ELSE p_label END)
        AND m.label <> 'พาซิโอ้') END
$$;

COMMIT;

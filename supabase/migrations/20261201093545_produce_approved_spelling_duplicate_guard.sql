-- Exact reviewed-spelling duplicate guard. No historical data updates or
-- hash expansion. Runs in the existing finalization transaction before the
-- existing containment and fingerprint reservations. Old and new LINE callers
-- use the same guard. Intentional additional batches remain exempt.
BEGIN;

CREATE OR REPLACE FUNCTION public.produce_spelling_unit_v1(p_unit text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $fn$
  SELECT CASE btrim(coalesce(p_unit,''))
    WHEN 'กก.' THEN 'โล' WHEN 'กก' THEN 'โล' WHEN 'กิโล' THEN 'โล' WHEN 'กิโลกรัม' THEN 'โล'
    WHEN 'แพ็ค' THEN 'แพค' WHEN 'แพ็ก' THEN 'แพค' WHEN 'เเพ็ค' THEN 'แพค' WHEN 'เเพค' THEN 'แพค'
    WHEN 'แพต' THEN 'แพค' WHEN 'แพ็ด' THEN 'แพค' WHEN 'แพ็ต' THEN 'แพค' WHEN 'แผค' THEN 'แพค'
    WHEN 'pack' THEN 'แพค' WHEN 'Pack' THEN 'แพค' WHEN 'PACK' THEN 'แพค' WHEN 'ปุก' THEN 'กระปุก'
    ELSE btrim(coalesce(p_unit,'')) END
$fn$;

CREATE OR REPLACE FUNCTION public.produce_spelling_family_v1(p_name text,p_unit text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $fn$
  SELECT CASE
    WHEN public.produce_spelling_unit_v1(p_unit)='โล' THEN CASE public.accountability_round_normalize(p_name)
      WHEN 'ส้มโอเซียบ' THEN 'ส้มโอเชี่ยน' WHEN 'ส้มโอเซียน' THEN 'ส้มโอเชี่ยน'
      WHEN 'ส้มโอเซี่ยน' THEN 'ส้มโอเชี่ยน' WHEN 'ส้มโอเชี่ยน' THEN 'ส้มโอเชี่ยน'
      WHEN 'ฝรัง' THEN 'ฝรั่ง' WHEN 'ฝรั่ง' THEN 'ฝรั่ง'
      WHEN 'องุ่นคืมสัน' THEN 'องุ่นคิมสัน' WHEN 'องุ่นคิมสัน' THEN 'องุ่นคิมสัน'
      WHEN 'เซียนทัอ' THEN 'เซียนท้อ' WHEN 'เซียนท้อ' THEN 'เซียนท้อ' END
    WHEN public.produce_spelling_unit_v1(p_unit)='ลูก' THEN CASE public.accountability_round_normalize(p_name)
      WHEN 'แอปเปิัลเขียว' THEN 'แอปเปิ้ลเขียว' WHEN 'แอปเปิ้ลเขียว' THEN 'แอปเปิ้ลเขียว'
      WHEN 'แคนตาลุป' THEN 'แคนตาลูป' WHEN 'แคนตาลูป' THEN 'แคนตาลูป' END
  END
$fn$;

-- Freeze the pre-existing V2 normalization vocabulary at this generation.
-- The eight unit-specific approved aliases take precedence.
CREATE OR REPLACE FUNCTION public.produce_spelling_identity_v1(p_name text,p_unit text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public AS $fn$
DECLARE
  n text := public.accountability_round_normalize(p_name);
  legacy constant jsonb := $legacy${"เพิ่มถั่วพู":"ถั่วพู","ถั่วพํ":"ถั่วพู","เพิ่มกะหล่ำปี":"กะหล่ำปี","ใบมังลีก":"ใบมังลัก","ใบตั่งโอ้":"ใบตั่งโอ้","หมอน":"หมอนทอง","โชคอนัน":"โชคอนันต์","โชคิอนันต์":"โชคอนันต์","สัปรด":"สับปะรด","สัปปรถ":"สับปะรด","สัปแรถ":"สับปะรด","สีปปะรด":"สับปะรด","หมอนทอน":"หมอนทอง","ทุเนียนกวน":"ทุเรียนกวน","องุ่นคินสัน":"องุ่นคิมสัน","ส้มเชียวหวาน":"ส้มเขียวหวาน","อโวคาโด้":"อะโวคาโด","อะโวอาโด้":"อะโวคาโด","อโวคาโด":"อะโวคาโด","อะโวคาโด้":"อะโวคาโด","อินทผารัม":"อินทผาลัม","อินทผลัม":"อินทผาลัม","ไชมัส":"ไซมัส","สาลี":"สาลี่","เขียวมรกต":"มะม่วงเขียวมรกต","ไชมัสเก่า":"ไซมัสเก่า","ไซทัสเก่า":"ไซมัสเก่า","กล้วยน้ำหว้า":"กล้วยน้ำว้า","กันจอง":"ก้านจอง","บอคโครี่":"บรอกโคลี","บ็อคเคอรี่":"บรอกโคลี","บ๊อคเคอรี่":"บรอกโคลี","ข้าวโพดออ่น":"ข้าวโพดอ่อน","มะเขือเทสเล็ก":"มะเขือเทศเล็ก","หัวไชยเท้า":"หัวไชเท้า","ถั่วพลู":"ถั่วพู","น้อยหน้า":"น้อยหน่า","แอปเปื้ล":"แอปเปิ้ล","สลัดคอตใบนิ่ม":"สลัดคอตนิ่ม","ลูกมะกรูด":"มะกรูด","สัปปะรด":"สับปะรด","ส้ปรด":"สับปะรด","อาโวคาโด":"อะโวคาโด","อาโวคาโด้":"อะโวคาโด","อินมผารัม":"อินทผาลัม","อินทผาลัท":"อินทผาลัม","อนทผารัม":"อินทผาลัม","หอมหัวใหย่":"หอมหัวใหญ่","หอมหัวไหย่":"หอมหัวใหญ่","หอมใหย่":"หอมหัวใหญ่","หอมไหย่":"หอมหัวใหญ่","หอมใหญ่":"หอมหัวใหญ่","กระเทียมกลีบใหย่":"กระเทียมกลีบใหญ่","กระเทียมกลีบไหย่":"กระเทียมกลีบใหญ่","กระเทียมกลีบเลก":"กระเทียมกลีบเล็ก","กวางตุ้งยึ่ปุ่น":"กวางตุ้งญี่ปุ่น","มะเขือเทสเล๋ก":"มะเขือเทศเล็ก","มะเขือเทสใหญ่":"มะเขือเทศใหญ่","มะเขือเทสไหย่":"มะเขือเทศใหญ่","ผักบุ่งจีน":"ผักบุ้งจีน","ผักกาดลู้ย":"ผักกาดลุ้ย","กระเพราขาว":"ใบกะเพราขาว","ใบกระเพราแดง":"ใบกะเพราแดง","ผักสลัดคอตใบแข็ง":"สลัดคอตใบแข็ง","ลูกมะอึ":"ลูกมะอึก","มะอึก":"ลูกมะอึก"}$legacy$::jsonb;
BEGIN
  RETURN coalesce(public.produce_spelling_family_v1(n,p_unit),
    legacy->>n,
    CASE WHEN left(n,5)='เพิ่ม' THEN legacy->>btrim(substr(n,6)) END,
    n);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.produce_spelling_lines_v1(p_items jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $fn$
  SELECT coalesce(jsonb_agg(line ORDER BY line),'[]'::jsonb) FROM (
    SELECT jsonb_build_array(
      public.produce_spelling_identity_v1(item->>'product_name',item->>'unit'),
      public.produce_spelling_unit_v1(item->>'unit'),
      nullif(item->>'quantity','')::numeric,
      nullif(item->>'price_per_unit','')::numeric,
      nullif(item->>'basis_quantity','')::numeric,
      public.produce_spelling_unit_v1(item->>'basis_unit'),
      nullif(item->>'basis_price','')::numeric,
      CASE btrim(coalesce(item->>'transaction_type',''))
        WHEN 'เบิกเพิ่ม' THEN 'เบิก' WHEN 'ชั่งคืนเพิ่ม' THEN 'คืน'
        WHEN 'คืนเสียเพิ่ม' THEN 'คืนเสีย' WHEN 'เสีย' THEN 'คืนเสีย'
        ELSE btrim(coalesce(item->>'transaction_type','')) END
    ) AS line
    FROM jsonb_array_elements(p_items) AS item
  ) q
$fn$;

REVOKE ALL ON FUNCTION public.produce_spelling_unit_v1(text),
  public.produce_spelling_family_v1(text,text),public.produce_spelling_identity_v1(text,text),
  public.produce_spelling_lines_v1(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.produce_spelling_unit_v1(text),
  public.produce_spelling_family_v1(text,text),public.produce_spelling_identity_v1(text,text),
  public.produce_spelling_lines_v1(jsonb) TO service_role;

-- Reissue only the existing authoritative 9-argument implementation; the
-- 10-argument schedule wrapper continues to enforce its existing fence.
-- A guard before containment preserves the existing validation, idempotency,
-- replacement and notification semantics. All finalization callers acquire
-- the same lock for a reviewed spelling family, including intentional additions.
DO $migration$
DECLARE
  f regprocedure := to_regprocedure('public.try_finalize_pending_generation(text,uuid,text,integer,text,text,jsonb,jsonb,text[])');
  def text;
  anchor text := $anchor$  IF jsonb_typeof(p_session->'canonical_withdrawal_item_lines') = 'array' THEN$anchor$;
  guard text := $guard$
  -- approved_spelling_duplicate_guard_v1
  IF NULLIF(btrim(p_session->>'session_date'),'') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) AS item
       WHERE public.produce_spelling_family_v1(item->>'product_name',item->>'unit') IS NOT NULL
     ) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(
      jsonb_build_array('produce_spelling_duplicate_v1',
        (p_session->>'session_date')::date,
        public.accountability_round_normalize(p_session->>'staff_name'),
        coalesce(public.accountability_round_market_code(p_session->>'session_title'),
                 public.accountability_round_normalize(p_session->>'session_title')))::text,0));

    IF v_session_kind = 'main' THEN
      -- Compare persisted multisets, not permutations of spelling hashes.
      -- Include voided historical evidence, consistent with retained content
      -- reservations. No historical rows are changed.
      SELECT s.id INTO v_existing_session_id
      FROM public.produce_sessions s
      WHERE s.session_date=(p_session->>'session_date')::date
        AND public.accountability_round_normalize(s.staff_name)
            =public.accountability_round_normalize(p_session->>'staff_name')
        AND public.accountability_round_same_market(s.session_title,p_session->>'session_title')
        AND (SELECT public.produce_spelling_lines_v1(
              coalesce(jsonb_agg(jsonb_build_object(
                'product_name',i.product_name,'unit',i.unit,'quantity',i.quantity,
                'price_per_unit',i.price_per_unit,'basis_quantity',i.basis_quantity,
                'basis_unit',i.basis_unit,'basis_price',i.basis_price,
                'transaction_type',i.transaction_type)),'[]'::jsonb))
             FROM public.produce_items i WHERE i.session_id=s.id)
            =public.produce_spelling_lines_v1(p_items)
      ORDER BY s.finalized_at NULLS LAST,s.id
      LIMIT 1;
      IF FOUND THEN
        UPDATE public.pending_sessions
        SET terminalized=true,next_attempt_at=NULL,finalized_at=clock_timestamp(),
            finalization_status='duplicate'
        WHERE session_key=p_session_key AND session_generation=p_expected_generation;
        RETURN jsonb_build_object('status','duplicate','reason','approved_spelling_duplicate',
                                  'session_id',v_existing_session_id);
      END IF;
    END IF;
  END IF;

$guard$;
BEGIN
  IF f IS NULL THEN RAISE EXCEPTION 'approved spelling guard: authoritative finalizer missing'; END IF;
  def := replace(pg_get_functiondef(f),chr(13),'');
  IF strpos(def,'approved_spelling_duplicate_guard_v1')>0 THEN RETURN; END IF;
  IF strpos(def,'-- Human labels are metadata; the declared count is a row-count guarantee.')=0 THEN
    RAISE EXCEPTION 'approved spelling guard: required count migration missing';
  END IF;
  IF (length(def)-length(replace(def,anchor,'')))/length(anchor)<>1 THEN
    RAISE EXCEPTION 'approved spelling guard: unexpected finalizer definition';
  END IF;
  EXECUTE replace(def,anchor,guard||anchor);
END;
$migration$;
COMMIT;

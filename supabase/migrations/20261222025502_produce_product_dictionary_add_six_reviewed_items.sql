-- Register reviewed canonical names without changing existing codes.
BEGIN;

CREATE TEMP TABLE reviewed_produce_codes (
  product_code text PRIMARY KEY,
  category_code text NOT NULL,
  category_name text NOT NULL,
  canonical_name text NOT NULL UNIQUE,
  code_enabled boolean NOT NULL
) ON COMMIT DROP;

INSERT INTO reviewed_produce_codes VALUES
  ('ม107', 'ม', 'ผลไม้', 'แอปเปิ้ลนางฟ้า', true),
  ('ม108', 'ม', 'ผลไม้', 'มะม่วงเบา', true),
  ('ผ167', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'ผักโขมป๊อบอาย', true),
  ('ผ168', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'ถั่วฝักยาวดำ', true),
  ('ผ169', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'ผักแพครวม', true),
  ('ผ170', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'ผักกาดแก้ว', true);

LOCK TABLE public.produce_product_codes IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF (
    SELECT count(*) FROM public.produce_product_codes
    WHERE (product_code, category_code, category_name, canonical_name, code_enabled) IN (
      ('ม106', 'ม', 'ผลไม้', 'เลมอน', true),
      ('ผ166', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'แตงญี่ปุ่น', true)
    )
  ) <> 2 THEN
    RAISE EXCEPTION 'Reviewed produce predecessor mismatch';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.produce_product_codes AS catalog JOIN reviewed_produce_codes AS approved USING (product_code)
    WHERE (catalog.category_code, catalog.category_name, catalog.canonical_name, catalog.code_enabled)
      IS DISTINCT FROM (approved.category_code, approved.category_name, approved.canonical_name, approved.code_enabled)
  ) THEN
    RAISE EXCEPTION 'Reviewed produce code collision';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.produce_product_codes AS catalog JOIN reviewed_produce_codes AS approved
      ON normalize(btrim(catalog.canonical_name), NFC) = approved.canonical_name
    WHERE catalog.product_code <> approved.product_code
  ) THEN
    RAISE EXCEPTION 'Reviewed produce name already registered under another code';
  END IF;
END $$;

INSERT INTO public.produce_product_codes (product_code, category_code, category_name, canonical_name, code_enabled)
SELECT product_code, category_code, category_name, canonical_name, code_enabled FROM reviewed_produce_codes
ON CONFLICT (product_code) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (
    SELECT * FROM reviewed_produce_codes
    EXCEPT
    SELECT product_code, category_code, category_name, canonical_name, code_enabled FROM public.produce_product_codes
  ) THEN
    RAISE EXCEPTION 'Reviewed produce mapping mismatch after insert';
  END IF;
END $$;

COMMIT;

-- Add reviewed vegetable and cooking-ingredient names without repointing any catalog code.
BEGIN;

CREATE TEMP TABLE reviewed_produce_codes (
  product_code text PRIMARY KEY,
  category_code text NOT NULL,
  category_name text NOT NULL,
  canonical_name text NOT NULL UNIQUE,
  code_enabled boolean NOT NULL
) ON COMMIT DROP;

INSERT INTO reviewed_produce_codes VALUES
  ('ผ150', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'ผักกาดขาวกำ', true),
  ('ผ151', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'เต้าหู้แผ่น', true),
  ('ผ152', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'เต้าหู้หลอด', true),
  ('ผ153', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'เต้าหู้พวง', true),
  ('ผ154', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'พริกแห้งทอด', true),
  ('ผ155', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'แตงโมอ่อน', true),
  ('ผ156', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'มะเขือเล็กรวม', true),
  ('ผ157', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'ข่า', true),
  ('ผ158', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'พริกขี้หนู', true),
  ('ผ159', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'หน่อไม้ต้มเหลือง', true),
  ('ผ160', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'พริกชีฟ้า', true),
  ('ผ161', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'ดอกผักปลัง', true);

LOCK TABLE public.produce_product_codes IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.produce_product_codes
    WHERE (product_code, category_code, category_name, canonical_name, code_enabled) = ('ผ149', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'กะหล่ำปลีม่วง', true)
  ) THEN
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

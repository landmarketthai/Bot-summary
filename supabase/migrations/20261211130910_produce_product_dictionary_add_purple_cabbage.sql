-- Register one new vegetable code without modifying any existing catalog or produce row.
BEGIN;

LOCK TABLE public.produce_product_codes IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.produce_product_codes
    WHERE product_code = 'ผ148' AND category_code = 'ผ'
      AND category_name = 'ผัก / สมุนไพร / เครื่องประกอบอาหาร' AND canonical_name = 'ใบกะเพราแดง' AND code_enabled
  ) THEN
    RAISE EXCEPTION 'Purple cabbage predecessor mismatch';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.produce_product_codes WHERE product_code = 'ผ149'
    AND (category_code, category_name, canonical_name, code_enabled)
      IS DISTINCT FROM ('ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'กะหล่ำปลีม่วง', true)
  ) THEN
    RAISE EXCEPTION 'Purple cabbage code collision';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.produce_product_codes
    WHERE normalize(btrim(canonical_name), NFC) = 'กะหล่ำปลีม่วง' AND product_code <> 'ผ149'
  ) THEN
    RAISE EXCEPTION 'Purple cabbage name already registered under another code';
  END IF;
END $$;

INSERT INTO public.produce_product_codes (product_code, category_code, category_name, canonical_name, code_enabled)
VALUES
  ('ผ149', 'ผ', 'ผัก / สมุนไพร / เครื่องประกอบอาหาร', 'กะหล่ำปลีม่วง', true)
ON CONFLICT (product_code) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.produce_product_codes
    WHERE product_code = 'ผ149' AND category_code = 'ผ'
      AND category_name = 'ผัก / สมุนไพร / เครื่องประกอบอาหาร' AND canonical_name = 'กะหล่ำปลีม่วง' AND code_enabled
  ) THEN
    RAISE EXCEPTION 'Purple cabbage catalog mapping mismatch after insert';
  END IF;
END $$;

COMMIT;

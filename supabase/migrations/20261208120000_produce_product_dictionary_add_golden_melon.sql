-- Register one new fruit code without modifying any existing catalog or produce row.
BEGIN;

LOCK TABLE public.produce_product_codes IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.produce_product_codes
    WHERE product_code = 'ม102' AND category_code = 'ม'
      AND category_name = 'ผลไม้' AND canonical_name = 'มะขามป้อม' AND code_enabled
  ) THEN
    RAISE EXCEPTION 'Golden melon predecessor mismatch';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.produce_product_codes WHERE product_code = 'ม103'
    AND (category_code, category_name, canonical_name, code_enabled)
      IS DISTINCT FROM ('ม', 'ผลไม้', 'แตงสีทอง', true)
  ) THEN
    RAISE EXCEPTION 'Golden melon code collision';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.produce_product_codes
    WHERE normalize(btrim(canonical_name), NFC) = 'แตงสีทอง' AND product_code <> 'ม103'
  ) THEN
    RAISE EXCEPTION 'Golden melon name already registered under another code';
  END IF;
END $$;

INSERT INTO public.produce_product_codes (product_code, category_code, category_name, canonical_name, code_enabled)
VALUES
  ('ม103', 'ม', 'ผลไม้', 'แตงสีทอง', true)
ON CONFLICT (product_code) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.produce_product_codes
    WHERE product_code = 'ม103' AND category_code = 'ม'
      AND category_name = 'ผลไม้' AND canonical_name = 'แตงสีทอง' AND code_enabled
  ) THEN
    RAISE EXCEPTION 'Golden melon catalog mapping mismatch after insert';
  END IF;
END $$;

COMMIT;

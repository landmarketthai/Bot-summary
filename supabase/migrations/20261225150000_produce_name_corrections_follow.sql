-- Produce name corrections: follow one answer that points to another misspelling.
--
-- Purpose: a return's card offers what the round withdrew, which can itself be
-- a misspelling. When that name is corrected later, the return must move with
-- it, or its goods no longer match the withdrawal and count as sold. The view
-- now follows the chosen name one step further inside the same round. Undoing
-- the second answer undoes it for both.
--
-- Order: after 20261225140000_produce_name_corrections_round_scope.sql.
--
-- Schema-first safe: with the table empty both views return exactly what they
-- returned before. The view keeps its columns, order and types, so
-- produce_transactions and the existing grants are untouched.
--
-- Rollback: application-only; the migration only replaces the view.
--
-- Production apply required.

BEGIN;

CREATE OR REPLACE VIEW public.produce_transactions_all AS
SELECT
  pi.id, pi.item_number,
  COALESCE(followed.canonical_name, correction.canonical_name, pi.product_name) AS product_name,
  pi.price_per_unit, pi.quantity,
  CASE
    WHEN pi.basis_quantity IS NOT NULL AND pi.basis_price IS NOT NULL
         AND pi.basis_quantity <> 0 AND pi.quantity IS NOT NULL
    THEN ROUND(pi.quantity * pi.basis_price / pi.basis_quantity, 2)
    WHEN pi.quantity IS NOT NULL AND pi.price_per_unit IS NOT NULL
    THEN pi.quantity * pi.price_per_unit
    ELSE NULL
  END AS total_amount,
  pi.unit, pi.section, pi.transaction_type, pi.item_hash,
  pi.created_at AS item_created_at,
  ps.id AS session_id, ps.session_date AS transaction_date,
  ps.transaction_time, COALESCE(ps.session_title, '') AS market_name,
  ps.staff_name, ps.sender_name, ps.created_at AS session_created_at,
  ps.raw_message_id, rm.raw_text AS source_message,
  pi.basis_quantity, pi.basis_unit, pi.basis_price,
  CASE WHEN pi.basis_quantity IS NOT NULL THEN 'basis' ELSE 'unit' END AS pricing_mode,
  CASE pi.transaction_type
    WHEN 'เบิกเพิ่ม' THEN 'เบิก'
    WHEN 'ชั่งคืนเพิ่ม' THEN 'คืน'
    WHEN 'คืนเสียเพิ่ม' THEN 'คืนเสีย'
    ELSE pi.transaction_type
  END AS base_transaction_type,
  ps.session_kind, ps.declared_transaction_type,
  ps.voided_at, ps.voided_by, ps.void_reason, ps.replacement_session_id,
  ps.accountability_round_id
FROM public.produce_items pi
JOIN public.produce_sessions ps ON ps.id = pi.session_id
LEFT JOIN public.raw_messages rm ON rm.id = ps.raw_message_id
LEFT JOIN LATERAL (
  -- The winning row is taken even when its name is NULL: "keep" must undo.
  SELECT c.canonical_name
  FROM public.produce_name_corrections c
  WHERE c.produce_item_id = pi.id
     OR (c.accountability_round_id = ps.accountability_round_id AND c.typed_name = pi.product_name)
  ORDER BY (c.decided_by = 'person') DESC, c.answered_at DESC, c.id DESC
  LIMIT 1
) correction ON true
LEFT JOIN LATERAL (
  SELECT c.canonical_name
  FROM public.produce_name_corrections c
  WHERE c.accountability_round_id = ps.accountability_round_id
    AND c.typed_name = correction.canonical_name
  ORDER BY (c.decided_by = 'person') DESC, c.answered_at DESC, c.id DESC
  LIMIT 1
) followed ON true;

COMMIT;

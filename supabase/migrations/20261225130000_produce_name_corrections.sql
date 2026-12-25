-- Produce name corrections.
--
-- Purpose: a seller's misspelt product name is stored as typed, and stays that
-- way: fingerprints and duplicate protection depend on it. The answer to the
-- LINE name card is appended here, and produce_transactions_all shows the
-- corrected name, so every report that reads the produce views gets it.
--
-- The latest answer for an item wins (answered_at, then id). A NULL
-- canonical_name means "keep the typed name", which also undoes an earlier
-- correction. Rows are never updated or deleted.
--
-- Schema-first safe: the old app never writes the table, and with the table
-- empty both views return exactly what they returned before. The view keeps the
-- columns, order and types of 20260809045345, so produce_transactions and the
-- existing grants are untouched. Neither view is security_invoker: readers need
-- no privilege on the new table.
--
-- Rollback: application-only; the migration is additive.
--
-- Production apply required.

BEGIN;

CREATE TABLE IF NOT EXISTS public.produce_name_corrections (
  id                       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  produce_item_id          uuid NOT NULL REFERENCES public.produce_items(id) ON DELETE RESTRICT,
  typed_name               text NOT NULL CHECK (btrim(typed_name) <> ''),
  unit                     text,
  canonical_name           text CHECK (btrim(canonical_name) <> ''),
  decided_by               text NOT NULL CHECK (decided_by IN ('person', 'learned')),
  answered_by_line_user_id text,
  source_id                text,
  line_event_id            text,
  answered_at              timestamptz NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT produce_name_corrections_person_evidence CHECK (
    decided_by <> 'person' OR (
      btrim(COALESCE(answered_by_line_user_id, '')) <> ''
      AND btrim(COALESCE(source_id, '')) <> ''
      AND btrim(COALESCE(line_event_id, '')) <> ''
    )
  ),
  CONSTRAINT produce_name_corrections_learned_rename CHECK (
    decided_by <> 'learned' OR canonical_name IS NOT NULL
  ),
  -- One press may cover several items; a redelivered press is rejected.
  CONSTRAINT produce_name_corrections_item_event_key UNIQUE (produce_item_id, line_event_id)
);

CREATE INDEX IF NOT EXISTS produce_name_corrections_latest_idx
  ON public.produce_name_corrections (produce_item_id, answered_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS produce_name_corrections_typed_name_idx
  ON public.produce_name_corrections (typed_name);

ALTER TABLE public.produce_name_corrections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.produce_name_corrections
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.produce_name_corrections_id_seq
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.produce_name_corrections TO service_role;

CREATE OR REPLACE VIEW public.produce_transactions_all AS
SELECT
  pi.id, pi.item_number,
  COALESCE(correction.canonical_name, pi.product_name) AS product_name,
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
  -- The latest row is taken even when its name is NULL: "keep" must undo.
  SELECT c.canonical_name
  FROM public.produce_name_corrections c
  WHERE c.produce_item_id = pi.id
  ORDER BY c.answered_at DESC, c.id DESC
  LIMIT 1
) correction ON true;

COMMIT;

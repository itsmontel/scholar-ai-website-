-- ============================================================
-- FUNNEL EVENTS
-- ============================================================
--
-- Run once in Supabase → SQL Editor. IDEMPOTENT.
--
-- The site's own record of the conversion funnel, written by
-- POST /api/events (backend/src/routes/events.js). PostHog was wired
-- but never had a key in production, so until now there was no way to
-- see where people drop. Rows are small and append-only.
--
-- anon_id is a random id the browser keeps in localStorage so the
-- steps before sign-up (landing view, essay pasted) join up with the
-- account that follows.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.funnel_events (
  id          BIGSERIAL PRIMARY KEY,
  event       VARCHAR(64) NOT NULL,
  user_id     UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  anon_id     VARCHAR(64) NULL,
  path        VARCHAR(255) NULL,
  props       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Only the backend (service-role key, which bypasses RLS) reads or writes
-- this table; the website posts to /api/events. RLS on with no policies
-- keeps the anon and authenticated keys out entirely.
ALTER TABLE public.funnel_events ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_funnel_events_event_created ON public.funnel_events (event, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_funnel_events_user ON public.funnel_events (user_id);
CREATE INDEX IF NOT EXISTS idx_funnel_events_anon ON public.funnel_events (anon_id);

-- Free-trial funnel (since 2026-12-07), people per step in the last 30 days.
-- No schema change was needed: new steps are new event names.
--
--   SELECT event, COUNT(DISTINCT COALESCE(user_id::text, anon_id)) AS people
--   FROM funnel_events
--   WHERE created_at > NOW() - INTERVAL '30 days'
--     AND event IN ('landing_view','signed_up','grade_completed','pack_created','lock_viewed',
--                   'upgrade_clicked','paywall_view','checkout_started','trial_started',
--                   'trial_canceled','payment_succeeded')
--   GROUP BY event;
--
-- Which unlock buttons get clicked:
--
--   SELECT props->>'source' AS button, COUNT(*) FROM funnel_events
--   WHERE event = 'upgrade_clicked' AND created_at > NOW() - INTERVAL '30 days'
--   GROUP BY 1 ORDER BY 2 DESC;
--
-- Trials that turned into a first real payment:
--
--   SELECT COUNT(DISTINCT t.user_id) AS trials,
--          COUNT(DISTINCT p.user_id) AS paid_after_trial
--   FROM funnel_events t
--   LEFT JOIN funnel_events p ON p.user_id = t.user_id AND p.event = 'payment_succeeded' AND p.created_at > t.created_at
--   WHERE t.event = 'trial_started';
--
-- Funnel for the last 30 days, one row per step:
--
--   SELECT event, COUNT(DISTINCT COALESCE(user_id::text, anon_id)) AS people
--   FROM funnel_events
--   WHERE created_at > NOW() - INTERVAL '30 days'
--   GROUP BY event
--   ORDER BY CASE event
--     WHEN 'landing_view' THEN 1 WHEN 'essay_pasted' THEN 2 WHEN 'gate_view' THEN 3
--     WHEN 'signed_up' THEN 4 WHEN 'grade_started' THEN 5 WHEN 'grade_completed' THEN 6
--     WHEN 'paywall_view' THEN 7 WHEN 'checkout_started' THEN 8 WHEN 'subscription_converted' THEN 9
--     ELSE 99 END;
--
-- Free grades per hour today (abuse check):
--
--   SELECT date_trunc('hour', created_at) AS hour, COUNT(*)
--   FROM funnel_events
--   WHERE event = 'grade_completed' AND created_at > NOW() - INTERVAL '1 day'
--   GROUP BY 1 ORDER BY 1;

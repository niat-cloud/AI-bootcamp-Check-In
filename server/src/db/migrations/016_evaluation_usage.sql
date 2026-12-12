-- What each AI evaluation used and cost, so admins can see real token counts and the server can stop
-- scoring at a spending limit (PROJECT_EVAL_BUDGET_USD). Rows from before this migration stay NULL.
ALTER TABLE project_evaluations
  ADD COLUMN IF NOT EXISTS input_tokens        INTEGER,
  ADD COLUMN IF NOT EXISTS output_tokens       INTEGER,
  ADD COLUMN IF NOT EXISTS cache_read_tokens   INTEGER,
  ADD COLUMN IF NOT EXISTS cache_write_tokens  INTEGER,
  ADD COLUMN IF NOT EXISTS cost_usd            NUMERIC(10, 6);

-- One row per payment attempt/charge. Stores provider references and verified amounts only:
-- never card data. Rows survive account deletion unlinked (user_id NULL) for accounting.
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  provider text NOT NULL CHECK (provider IN ('stripe','paystack')),
  reference text NOT NULL,
  plan_code text,                          -- internal: premium_monthly | premium_annual
  provider_plan_id text,                   -- e.g. Paystack PLN_xxx
  billing_interval text,                   -- month | year
  expected_amount_minor int,               -- from the provider's plan at checkout time
  expected_currency text,
  amount_minor int,                        -- verified amount actually paid
  currency text,
  status text NOT NULL DEFAULT 'initialized'
    CHECK (status IN ('initialized','pending','success','failed','abandoned','rejected')),
  failure_reason text,
  provider_transaction_id text,
  paid_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, reference)
);
CREATE INDEX payments_user ON payments(user_id, created_at DESC);

ALTER TABLE subscriptions
  ADD COLUMN billing_interval text,
  ADD COLUMN provider_plan_id text,
  ADD COLUMN last_payment_reference text;

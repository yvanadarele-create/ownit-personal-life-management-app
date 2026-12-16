-- OWNIT initial schema
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  display_name text NOT NULL,
  timezone text NOT NULL DEFAULT 'UTC',
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  main_goals text,                         -- free text from onboarding
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  onboarding_completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower ON users (lower(email));

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,             -- sha256 of the cookie token; raw token never stored
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  color text NOT NULL DEFAULT '#5B2A86',
  icon text NOT NULL DEFAULT 'circle',
  position int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX categories_user_name ON categories(user_id, lower(name));

CREATE TABLE goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text,
  target_date date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','achieved','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX goals_user ON goals(user_id);

CREATE TABLE habits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  name text NOT NULL,
  description text,
  -- daily: every day; days: specific weekdays (1=Mon..7=Sun); weekly: N times per week, any days
  schedule_type text NOT NULL CHECK (schedule_type IN ('daily','days','weekly')),
  days_of_week smallint[] NOT NULL DEFAULT '{}',
  weekly_target smallint CHECK (weekly_target BETWEEN 1 AND 7),
  preferred_time time,
  reminder_enabled boolean NOT NULL DEFAULT false,
  reminder_time time,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  start_date date NOT NULL,
  position int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT habits_schedule_valid CHECK (
    (schedule_type = 'daily') OR
    (schedule_type = 'days' AND cardinality(days_of_week) BETWEEN 1 AND 7) OR
    (schedule_type = 'weekly' AND weekly_target IS NOT NULL)
  )
);
CREATE INDEX habits_user ON habits(user_id, status);

-- History of pause/resume, so past schedule stats stay honest
CREATE TABLE habit_pauses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  habit_id uuid NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  start_date date NOT NULL,
  end_date date                            -- null = still paused
);
CREATE INDEX habit_pauses_habit ON habit_pauses(habit_id);

CREATE TABLE goal_habits (
  goal_id uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  habit_id uuid NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  PRIMARY KEY (goal_id, habit_id)
);

CREATE TABLE habit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  habit_id uuid NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  log_date date NOT NULL,                  -- the user's local calendar date
  status text NOT NULL CHECK (status IN ('done','skipped')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (habit_id, log_date)
);
CREATE INDEX habit_logs_user_date ON habit_logs(user_id, log_date);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_date date NOT NULL,
  mood smallint CHECK (mood BETWEEN 1 AND 5),
  content_enc text NOT NULL,               -- AES-256-GCM encrypted JSON
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX journal_user_date ON journal_entries(user_id, entry_date DESC);

CREATE TABLE weekly_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  content_enc text NOT NULL,               -- encrypted reflection + focus
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, week_start)
);

CREATE TABLE challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  habit_id uuid NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  title text NOT NULL,
  target_count smallint NOT NULL CHECK (target_count BETWEEN 1 AND 365),
  window_days smallint NOT NULL CHECK (window_days BETWEEN 1 AND 365),
  start_date date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','abandoned')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_achievements (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code text NOT NULL,
  habit_id uuid REFERENCES habits(id) ON DELETE CASCADE,
  achieved_at timestamptz NOT NULL DEFAULT now(),
  seen boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX user_achievements_uniq ON user_achievements(user_id, code, COALESCE(habit_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reminder_deliveries (
  habit_id uuid NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  local_date date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (habit_id, local_date)
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('stripe','paystack')),
  provider_customer_id text,
  provider_subscription_id text,
  plan_code text NOT NULL,
  status text NOT NULL CHECK (status IN ('trialing','active','past_due','canceled','incomplete','expired')),
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  had_trial boolean NOT NULL DEFAULT false,
  converted_from_trial_at timestamptz,
  canceled_at timestamptz,
  provider_meta jsonb NOT NULL DEFAULT '{}'::jsonb,  -- e.g. Paystack email_token (needed to cancel)
  amount_minor int,                        -- price in minor units for revenue reporting
  currency text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX subscriptions_provider_sub ON subscriptions(provider, provider_subscription_id) WHERE provider_subscription_id IS NOT NULL;

-- Webhook idempotency + revenue ledger (no card data ever stored)
CREATE TABLE billing_events (
  provider text NOT NULL,
  event_id text NOT NULL,
  type text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  amount_minor int,
  currency text,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

-- Content-free product analytics: event name only
CREATE TABLE activity_events (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  event text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_events_time ON activity_events(created_at);
CREATE INDEX activity_events_user_time ON activity_events(user_id, created_at);

CREATE TABLE error_events (
  id bigserial PRIMARY KEY,
  route text,
  status int,
  message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- AutoMoney Initial Schema (PostgreSQL 16 / Supabase)
-- Matches docs/DATABASE_SCHEMA.md.txt

-- 1. Enum Types
CREATE TYPE account_type_enum AS ENUM ('checking', 'credit_card', 'ewallet', 'cash');
CREATE TYPE transaction_type_enum AS ENUM ('expense', 'income', 'transfer');
CREATE TYPE transaction_status_enum AS ENUM ('pending', 'settled');
CREATE TYPE ingestion_source_enum AS ENUM ('screenshot', 'manual', 'notification');
CREATE TYPE parse_status_enum AS ENUM ('pending', 'parsed', 'duplicate_skipped', 'invalid_image', 'failed');
CREATE TYPE rule_match_type_enum AS ENUM ('exact', 'contains', 'regex');

-- 2. Tables
CREATE TABLE profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name VARCHAR(100),
  base_currency CHAR(3) NOT NULL DEFAULT 'MYR',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  account_type account_type_enum NOT NULL,
  last_four CHAR(4),
  institution_name VARCHAR(100),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL,
  type transaction_type_enum NOT NULL DEFAULT 'expense',
  icon VARCHAR(50),
  color_hex CHAR(7),
  monthly_budget_cents BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE raw_ingestion_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  source_type ingestion_source_enum NOT NULL DEFAULT 'screenshot',
  image_hash CHAR(64),
  image_storage_path TEXT,
  raw_ai_response JSONB,
  parse_status parse_status_enum NOT NULL DEFAULT 'pending',
  error_message TEXT,
  processing_ms INT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  ingestion_log_id UUID REFERENCES raw_ingestion_logs(id) ON DELETE SET NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  currency CHAR(3) NOT NULL DEFAULT 'MYR',
  type transaction_type_enum NOT NULL DEFAULT 'expense',
  status transaction_status_enum NOT NULL DEFAULT 'settled',
  merchant_clean VARCHAR(150) NOT NULL,
  merchant_raw VARCHAR(255),
  reference_no VARCHAR(100),
  transacted_at TIMESTAMPTZ NOT NULL,
  confidence_score DECIMAL(3,2),
  needs_review BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE merchant_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  match_type rule_match_type_enum NOT NULL DEFAULT 'contains',
  match_pattern VARCHAR(255) NOT NULL,
  clean_merchant_name VARCHAR(150),
  assign_category_id UUID NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  assign_type transaction_type_enum,
  priority INT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Critical Indexes & Constraints
CREATE UNIQUE INDEX idx_ingestion_user_image_hash
  ON raw_ingestion_logs (user_id, image_hash)
  WHERE image_hash IS NOT NULL;

CREATE UNIQUE INDEX idx_transactions_user_ref_no
  ON transactions (user_id, account_id, reference_no)
  WHERE reference_no IS NOT NULL;

CREATE INDEX idx_transactions_user_date
  ON transactions (user_id, transacted_at DESC);

CREATE INDEX idx_transactions_user_category
  ON transactions (user_id, category_id, transacted_at DESC);

CREATE INDEX idx_transactions_needs_review
  ON transactions (user_id)
  WHERE needs_review = TRUE;

CREATE INDEX idx_transactions_dedup_window
  ON transactions (account_id, amount_cents, transacted_at);

CREATE INDEX idx_merchant_rules_lookup
  ON merchant_rules (user_id, priority ASC);

-- 4. Automated updated_at Triggers
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_transactions_updated_at
  BEFORE UPDATE ON transactions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 5. Row-Level Security (RLS)
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE raw_ingestion_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own profile"
  ON profiles FOR ALL
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

CREATE POLICY "Users manage own accounts"
  ON accounts FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users read global and own categories"
  ON categories FOR SELECT
  USING (user_id IS NULL OR auth.uid() = user_id);

CREATE POLICY "Users manage own categories"
  ON categories FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own ingestion logs"
  ON raw_ingestion_logs FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own transactions"
  ON transactions FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users read global and own merchant rules"
  ON merchant_rules FOR SELECT
  USING (user_id IS NULL OR auth.uid() = user_id);

CREATE POLICY "Users manage own merchant rules"
  ON merchant_rules FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 6. Auto-create profile & default accounts on signup
CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name, base_currency)
  VALUES (NEW.id, NEW.raw_user_meta_data->>'display_name', 'MYR');

  INSERT INTO public.accounts (user_id, name, account_type, is_default)
  VALUES
    (NEW.id, 'Main Bank', 'checking', TRUE),
    (NEW.id, 'eWallet', 'ewallet', FALSE),
    (NEW.id, 'Cash', 'cash', FALSE);

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION handle_new_user();

-- 7. Private Storage Bucket & Policies for Receipts
INSERT INTO storage.buckets (id, name, public)
VALUES ('receipts', 'receipts', FALSE)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Users upload own receipts"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'receipts'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

CREATE POLICY "Users read own receipts"
  ON storage.objects FOR SELECT
  USING (
    bucket_id = 'receipts'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

CREATE POLICY "Users delete own receipts"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'receipts'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

-- 8. Seed Global Default Categories
INSERT INTO categories (user_id, name, type, icon, color_hex) VALUES
  (NULL, 'Food & Dining', 'expense', 'utensils', '#F97316'),
  (NULL, 'Groceries', 'expense', 'shopping-cart', '#10B981'),
  (NULL, 'Transport', 'expense', 'car', '#3B82F6'),
  (NULL, 'Shopping', 'expense', 'shopping-bag', '#EC4899'),
  (NULL, 'Bills & Utilities', 'expense', 'zap', '#EAB308'),
  (NULL, 'Entertainment', 'expense', 'film', '#8B5CF6'),
  (NULL, 'Health', 'expense', 'heart-pulse', '#EF4444'),
  (NULL, 'Salary & Allowance', 'income', 'wallet', '#22C55E'),
  (NULL, 'Transfer / Reload', 'transfer', 'repeat', '#64748B'),
  (NULL, 'Other', 'expense', 'circle-ellipsis', '#94A3B8');

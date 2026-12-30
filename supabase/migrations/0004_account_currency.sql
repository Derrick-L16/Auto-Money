-- Add currency column to accounts so users can maintain separate currency accounts (e.g. MYR, USD, SGD)

ALTER TABLE public.accounts
ADD COLUMN IF NOT EXISTS currency CHAR(3) NOT NULL DEFAULT 'MYR';

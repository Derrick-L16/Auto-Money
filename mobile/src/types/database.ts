export type AccountType = 'checking' | 'credit_card' | 'ewallet' | 'cash';
export type TransactionType = 'expense' | 'income' | 'transfer';
export type TransactionStatus = 'pending' | 'settled';

export interface Profile {
  id: string;
  display_name: string | null;
  base_currency: string;
  created_at: string;
  updated_at: string;
}

export interface Account {
  id: string;
  user_id: string;
  name: string;
  account_type: AccountType;
  currency?: string;
  last_four: string | null;
  institution_name: string | null;
  is_default: boolean;
  is_active: boolean;
  created_at: string;
}

export interface Category {
  id: string;
  user_id: string | null;
  name: string;
  type: TransactionType;
  icon: string | null;
  color_hex: string | null;
  monthly_budget_cents: number | null;
  created_at: string;
}

export interface Transaction {
  id: string;
  user_id: string;
  account_id: string;
  category_id: string | null;
  ingestion_log_id: string | null;
  amount_cents: number;
  currency: string;
  type: TransactionType;
  status: TransactionStatus;
  merchant_clean: string;
  merchant_raw: string | null;
  reference_no: string | null;
  transacted_at: string;
  confidence_score: number | null;
  needs_review: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export type IngestScreenshotResult =
  | { status: 'created'; transaction: Transaction; needs_review: boolean }
  | { status: 'duplicate'; existing_transaction_id: string | null }
  | { status: 'invalid_image'; reason: string };

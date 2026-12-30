-- Backfill profiles and default accounts for any users created before 0001_initial_schema.sql

INSERT INTO public.profiles (id, base_currency)
SELECT id, 'MYR' FROM auth.users
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.accounts (user_id, name, account_type, is_default)
SELECT u.id, 'Main Bank', 'checking', TRUE
FROM auth.users u
WHERE NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.user_id = u.id);

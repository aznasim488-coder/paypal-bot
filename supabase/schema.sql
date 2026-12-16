-- ============================================================================
-- Telegram Mail & OTP Bot - Supabase Database Schema
-- Run this entire script in your Supabase Project -> SQL Editor -> New Query
-- ============================================================================

-- 1. Bot Settings Table (stores configurable OTP reward amount, min cashout, etc.)
CREATE TABLE IF NOT EXISTS public.bot_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.bot_settings (key, value)
VALUES
    ('otp_reward_taka', '900'),
    ('min_cashout_taka', '900')
ON CONFLICT (key) DO NOTHING;

-- 2. Users Table
CREATE TABLE IF NOT EXISTS public.users (
    telegram_id BIGINT PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    balance NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
    total_earned NUMERIC(12, 2) NOT NULL DEFAULT 0,
    total_withdrawn NUMERIC(12, 2) NOT NULL DEFAULT 0,
    bkash_number TEXT,
    nagad_number TEXT,
    state TEXT,
    state_sub_id BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Email & OTP Submissions Table
CREATE TABLE IF NOT EXISTS public.submissions (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES public.users(telegram_id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    otp_code TEXT,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (
        status IN (
            'waiting',
            'otp_requested',
            'otp_submitted',
            'approved',
            'failed_later',
            'already_have'
        )
    ),
    reward_amount NUMERIC(12, 2),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_submissions_status_id ON public.submissions (status, id);
CREATE INDEX IF NOT EXISTS idx_submissions_user_id ON public.submissions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_email_lower ON public.submissions (LOWER(email));

-- 4. Cashout / Withdrawals Table
CREATE TABLE IF NOT EXISTS public.withdrawals (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES public.users(telegram_id) ON DELETE CASCADE,
    method TEXT NOT NULL CHECK (method IN ('bkash', 'nagad')),
    account_number TEXT NOT NULL,
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    transaction_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS transaction_id TEXT;

CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON public.withdrawals (status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_withdrawals_user_id ON public.withdrawals (user_id, created_at DESC);

-- Enable RLS so public client keys cannot read/modify bot tables
-- (The bot backend uses SUPABASE_SERVICE_ROLE_KEY which bypasses RLS safely)
ALTER TABLE public.bot_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawals ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- Atomic Stored Procedures (prevents double-pay & race conditions)
-- ============================================================================

-- Atomic Approval of OTP Submission & Balance Credit
CREATE OR REPLACE FUNCTION public.approve_submission_payment(p_submission_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_sub public.submissions%ROWTYPE;
    v_reward NUMERIC(12, 2);
    v_new_balance NUMERIC(12, 2);
BEGIN
    SELECT * INTO v_sub
    FROM public.submissions
    WHERE id = p_submission_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Submission not found');
    END IF;

    IF v_sub.status = 'approved' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Already approved');
    END IF;

    SELECT COALESCE(NULLIF(value, '')::NUMERIC(12, 2), 900)
    INTO v_reward
    FROM public.bot_settings
    WHERE key = 'otp_reward_taka';

    IF v_reward IS NULL THEN
        v_reward := 900;
    END IF;

    UPDATE public.submissions
    SET status = 'approved',
        reward_amount = v_reward,
        updated_at = NOW()
    WHERE id = p_submission_id;

    UPDATE public.users
    SET balance = balance + v_reward,
        total_earned = total_earned + v_reward,
        updated_at = NOW()
    WHERE telegram_id = v_sub.user_id
    RETURNING balance INTO v_new_balance;

    RETURN jsonb_build_object(
        'ok', true,
        'user_id', v_sub.user_id,
        'email', v_sub.email,
        'reward', v_reward,
        'new_balance', v_new_balance
    );
END;
$$;

-- Atomic Cashout Creation (deducts user balance safely)
CREATE OR REPLACE FUNCTION public.create_cashout_request(
    p_user_id BIGINT,
    p_method TEXT,
    p_account_number TEXT,
    p_amount NUMERIC(12, 2)
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_user public.users%ROWTYPE;
    v_min_cashout NUMERIC(12, 2);
    v_wd_id BIGINT;
    v_new_balance NUMERIC(12, 2);
BEGIN
    SELECT * INTO v_user
    FROM public.users
    WHERE telegram_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'User not found');
    END IF;

    SELECT COALESCE(NULLIF(value, '')::NUMERIC(12, 2), 900)
    INTO v_min_cashout
    FROM public.bot_settings
    WHERE key = 'min_cashout_taka';

    IF p_amount <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Invalid amount');
    END IF;

    IF p_amount < v_min_cashout THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Minimum cashout is ' || v_min_cashout || ' BDT');
    END IF;

    IF v_user.balance < p_amount THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Insufficient balance');
    END IF;

    UPDATE public.users
    SET balance = balance - p_amount,
        state = NULL,
        state_sub_id = NULL,
        updated_at = NOW()
    WHERE telegram_id = p_user_id
    RETURNING balance INTO v_new_balance;

    INSERT INTO public.withdrawals (user_id, method, account_number, amount, status)
    VALUES (p_user_id, p_method, p_account_number, p_amount, 'pending')
    RETURNING id INTO v_wd_id;

    RETURN jsonb_build_object(
        'ok', true,
        'withdrawal_id', v_wd_id,
        'new_balance', v_new_balance
    );
END;
$$;

-- Atomic Cashout Paid Confirmation (requires Transaction ID)
DROP FUNCTION IF EXISTS public.approve_cashout_request(BIGINT);

CREATE OR REPLACE FUNCTION public.approve_cashout_request(
    p_withdrawal_id BIGINT,
    p_transaction_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_wd public.withdrawals%ROWTYPE;
    v_trx TEXT;
BEGIN
    v_trx := NULLIF(TRIM(p_transaction_id), '');
    IF v_trx IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Transaction ID is required');
    END IF;

    SELECT * INTO v_wd
    FROM public.withdrawals
    WHERE id = p_withdrawal_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Cashout request not found');
    END IF;

    IF v_wd.status <> 'pending' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Already processed (' || v_wd.status || ')');
    END IF;

    UPDATE public.withdrawals
    SET status = 'paid',
        transaction_id = v_trx,
        processed_at = NOW()
    WHERE id = p_withdrawal_id;

    UPDATE public.users
    SET total_withdrawn = total_withdrawn + v_wd.amount,
        updated_at = NOW()
    WHERE telegram_id = v_wd.user_id;

    RETURN jsonb_build_object(
        'ok', true,
        'user_id', v_wd.user_id,
        'method', v_wd.method,
        'account_number', v_wd.account_number,
        'amount', v_wd.amount,
        'transaction_id', v_trx
    );
END;
$$;

-- Atomic Cashout Rejection & Balance Refund
CREATE OR REPLACE FUNCTION public.reject_cashout_request(p_withdrawal_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_wd public.withdrawals%ROWTYPE;
    v_new_balance NUMERIC(12, 2);
BEGIN
    SELECT * INTO v_wd
    FROM public.withdrawals
    WHERE id = p_withdrawal_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Cashout request not found');
    END IF;

    IF v_wd.status <> 'pending' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Already processed (' || v_wd.status || ')');
    END IF;

    UPDATE public.withdrawals
    SET status = 'rejected',
        processed_at = NOW()
    WHERE id = p_withdrawal_id;

    UPDATE public.users
    SET balance = balance + v_wd.amount,
        updated_at = NOW()
    WHERE telegram_id = v_wd.user_id
    RETURNING balance INTO v_new_balance;

    RETURN jsonb_build_object(
        'ok', true,
        'user_id', v_wd.user_id,
        'method', v_wd.method,
        'account_number', v_wd.account_number,
        'amount', v_wd.amount,
        'new_balance', v_new_balance
    );
END;
$$;

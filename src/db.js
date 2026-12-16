const { createClient } = require('@supabase/supabase-js');
const { SUPABASE_URL, SUPABASE_KEY } = require('./config');

const supabase = createClient(SUPABASE_URL || 'https://placeholder.supabase.co', SUPABASE_KEY || 'placeholder', {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

async function verifyDatabaseConnection() {
  const { error } = await supabase.from('bot_settings').select('key, value').limit(1);
  if (error) {
    throw new Error(
      `Supabase database check failed: ${error.message}. ` +
        'Make sure you ran supabase/schema.sql in Supabase SQL Editor and used SUPABASE_SERVICE_ROLE_KEY.'
    );
  }
}

async function upsertUser(tgUser) {
  const telegramId = Number(tgUser.id);
  const username = tgUser.username || null;
  const firstName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || 'User';

  const { data: existing, error: fetchErr } = await supabase
    .from('users')
    .select('*')
    .eq('telegram_id', telegramId)
    .maybeSingle();

  if (fetchErr) throw fetchErr;

  if (!existing) {
    const { data, error } = await supabase
      .from('users')
      .insert({
        telegram_id: telegramId,
        username,
        first_name: firstName,
      })
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  if (existing.username !== username || existing.first_name !== firstName) {
    const { data, error } = await supabase
      .from('users')
      .update({
        username,
        first_name: firstName,
        updated_at: new Date().toISOString(),
      })
      .eq('telegram_id', telegramId)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  return existing;
}

async function getUser(telegramId) {
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('telegram_id', Number(telegramId))
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function setUserState(telegramId, state, stateSubId = null) {
  const { data, error } = await supabase
    .from('users')
    .update({
      state,
      state_sub_id: stateSubId,
      updated_at: new Date().toISOString(),
    })
    .eq('telegram_id', Number(telegramId))
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

async function savePaymentNumber(telegramId, method, accountNumber) {
  const field = method === 'bkash' ? 'bkash_number' : 'nagad_number';
  const { data, error } = await supabase
    .from('users')
    .update({
      [field]: accountNumber,
      state: null,
      state_sub_id: null,
      updated_at: new Date().toISOString(),
    })
    .eq('telegram_id', Number(telegramId))
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

async function getSettings() {
  const { data, error } = await supabase.from('bot_settings').select('key, value');
  if (error) throw error;

  const map = {
    otp_reward_taka: 900,
    min_cashout_taka: 900,
  };

  for (const row of data || []) {
    const num = Number(row.value);
    if (!Number.isNaN(num) && num >= 0) {
      map[row.key] = num;
    }
  }
  return map;
}

async function setSetting(key, value) {
  const { error } = await supabase.from('bot_settings').upsert({
    key,
    value: String(value),
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}

async function findBlockingSubmissionByEmail(email) {
  const normalized = email.trim().toLowerCase();
  const { data, error } = await supabase
    .from('submissions')
    .select('*')
    .ilike('email', normalized)
    .in('status', ['waiting', 'otp_requested', 'otp_submitted', 'approved', 'already_have'])
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data;
}

async function getWaitingNumber(submissionId) {
  const { count, error } = await supabase
    .from('submissions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'waiting')
    .lte('id', Number(submissionId));

  if (error) throw error;
  return count || 1;
}

async function getTotalWaitingCount() {
  const { count, error } = await supabase
    .from('submissions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'waiting');
  if (error) throw error;
  return count || 0;
}

async function getLastProcessedMailNumber() {
  const { data, error } = await supabase
    .from('submissions')
    .select('id')
    .neq('status', 'waiting')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data ? data.id : null;
}

async function createSubmission(userId, email) {
  const normalizedEmail = email.trim().toLowerCase();

  const { data: submission, error } = await supabase
    .from('submissions')
    .insert({
      user_id: Number(userId),
      email: normalizedEmail,
      status: 'waiting',
    })
    .select('*')
    .single();

  if (error) throw error;

  await setUserState(userId, null, null);
  const waitingNumber = await getWaitingNumber(submission.id);
  return { submission, waitingNumber };
}

async function getSubmissionWithUser(submissionId) {
  const { data, error } = await supabase
    .from('submissions')
    .select('*, users:user_id (telegram_id, username, first_name, balance)')
    .eq('id', Number(submissionId))
    .maybeSingle();

  if (error) throw error;
  return data;
}

async function updateSubmissionStatus(submissionId, status, extra = {}) {
  const { data, error } = await supabase
    .from('submissions')
    .update({
      status,
      ...extra,
      updated_at: new Date().toISOString(),
    })
    .eq('id', Number(submissionId))
    .select('*, users:user_id (telegram_id, username, first_name, balance)')
    .single();

  if (error) throw error;
  return data;
}

async function getUserSubmissions(userId, limit = 8) {
  const { data, error } = await supabase
    .from('submissions')
    .select('*')
    .eq('user_id', Number(userId))
    .order('id', { ascending: false })
    .limit(limit);

  if (error) throw error;

  const list = data || [];
  for (const item of list) {
    if (item.status === 'waiting') {
      item.waitingNumber = await getWaitingNumber(item.id);
    }
  }
  return list;
}

async function approveSubmissionPayment(submissionId) {
  const { data, error } = await supabase.rpc('approve_submission_payment', {
    p_submission_id: Number(submissionId),
  });
  if (error) throw error;
  return data;
}

async function createCashoutRequest(userId, method, accountNumber, amount) {
  const { data, error } = await supabase.rpc('create_cashout_request', {
    p_user_id: Number(userId),
    p_method: method,
    p_account_number: accountNumber,
    p_amount: Number(amount),
  });
  if (error) throw error;
  return data;
}

async function approveCashoutRequest(withdrawalId, transactionId) {
  const { data, error } = await supabase.rpc('approve_cashout_request', {
    p_withdrawal_id: Number(withdrawalId),
    p_transaction_id: String(transactionId || '').trim(),
  });
  if (error) throw error;
  return data;
}

async function rejectCashoutRequest(withdrawalId) {
  const { data, error } = await supabase.rpc('reject_cashout_request', {
    p_withdrawal_id: Number(withdrawalId),
  });
  if (error) throw error;
  return data;
}

async function getWithdrawalWithUser(withdrawalId) {
  const { data, error } = await supabase
    .from('withdrawals')
    .select('*, users:user_id (telegram_id, username, first_name, balance)')
    .eq('id', Number(withdrawalId))
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function getUserWithdrawals(userId, limit = 5) {
  const { data, error } = await supabase
    .from('withdrawals')
    .select('*')
    .eq('user_id', Number(userId))
    .order('id', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

async function getSubmissionsByStatus(status, limit = 10) {
  const { data, error } = await supabase
    .from('submissions')
    .select('*, users:user_id (telegram_id, username, first_name)')
    .eq('status', status)
    .order('id', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

async function getPendingWithdrawals(limit = 10) {
  const { data, error } = await supabase
    .from('withdrawals')
    .select('*, users:user_id (telegram_id, username, first_name)')
    .eq('status', 'pending')
    .order('id', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

async function getUsersWithBalance(limit = 100) {
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .gt('balance', 0)
    .order('balance', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

async function getBotStats() {
  const [
    usersRes,
    waitingRes,
    failedRes,
    approvedRes,
    pendingWdRes,
    balanceUsersRes,
    settings,
  ] = await Promise.all([
    supabase.from('users').select('telegram_id', { count: 'exact', head: true }),
    supabase
      .from('submissions')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'waiting'),
    supabase
      .from('submissions')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'failed_later'),
    supabase
      .from('submissions')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'approved'),
    supabase
      .from('withdrawals')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending'),
    supabase.from('users').select('balance').gt('balance', 0),
    getSettings(),
  ]);

  const balanceRows = balanceUsersRes.data || [];
  const totalUnpaidBalance = balanceRows.reduce(
    (sum, r) => sum + Number(r.balance || 0),
    0
  );

  return {
    totalUsers: usersRes.count || 0,
    waitingEmails: waitingRes.count || 0,
    failedLaterEmails: failedRes.count || 0,
    approvedEmails: approvedRes.count || 0,
    pendingCashouts: pendingWdRes.count || 0,
    usersWithBalance: balanceRows.length,
    totalUnpaidBalance,
    otpRewardTaka: settings.otp_reward_taka,
    minCashoutTaka: settings.min_cashout_taka,
  };
}

module.exports = {
  supabase,
  verifyDatabaseConnection,
  upsertUser,
  getUser,
  setUserState,
  savePaymentNumber,
  getSettings,
  setSetting,
  findBlockingSubmissionByEmail,
  getWaitingNumber,
  getTotalWaitingCount,
  getLastProcessedMailNumber,
  createSubmission,
  getSubmissionWithUser,
  updateSubmissionStatus,
  getUserSubmissions,
  approveSubmissionPayment,
  createCashoutRequest,
  approveCashoutRequest,
  rejectCashoutRequest,
  getWithdrawalWithUser,
  getUserWithdrawals,
  getSubmissionsByStatus,
  getPendingWithdrawals,
  getUsersWithBalance,
  getBotStats,
};

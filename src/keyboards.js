const { Markup } = require('telegraf');

function userMainMenuKeyboard(isAdminUser = false) {
  const rows = [
    [
      Markup.button.callback('📧 Submit Mail Address', 'menu:submit_email'),
      Markup.button.callback('💵 Current Option', 'menu:current_option'),
    ],
    [
      Markup.button.callback('⏳ Waiting Status', 'menu:my_queue'),
      Markup.button.callback('💰 Cashout', 'menu:cashout'),
    ],
    [Markup.button.callback('🏦 Save bKash / Nagad Number', 'menu:payment_methods')],
  ];

  if (isAdminUser) {
    rows.push([Markup.button.callback('🛠 Admin Panel', 'admin:panel')]);
  }

  return Markup.inlineKeyboard(rows);
}

function cancelToHomeKeyboard(backAction = 'menu:home', backLabel = '❌ Cancel') {
  return Markup.inlineKeyboard([[Markup.button.callback(backLabel, backAction)]]);
}

function submissionWaitingKeyboard(submissionId) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🔄 Refresh Waiting Number', `queue:refresh:${submissionId}`)],
    [Markup.button.callback('📧 Submit Another Mail', 'menu:submit_email')],
    [Markup.button.callback('🏠 Main Menu', 'menu:home')],
  ]);
}

/**
 * Exact 3 buttons requested for Admin when user submits mail:
 * 1. OTP Send
 * 2. Add Failed Check Later
 * 3. Already Have
 */
function adminEmailActionsKeyboard(submissionId) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('📨 OTP Send', `adm:otp_send:${submissionId}`)],
    [
      Markup.button.callback('⏳ Add Failed Check Later', `adm:failed_later:${submissionId}`),
      Markup.button.callback('⚠️ Already Have', `adm:already_have:${submissionId}`),
    ],
  ]);
}

function userOtpPromptKeyboard(submissionId) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🔢 Enter OTP Code', `user:enter_otp:${submissionId}`)],
    [Markup.button.callback('🏠 Main Menu', 'menu:home')],
  ]);
}

/**
 * Exact 2 buttons requested for Admin when user sends OTP:
 * 1. Approve Payment
 * 2. Need OTP Again
 */
function adminOtpActionsKeyboard(submissionId) {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('✅ Approve Payment', `adm:approve_pay:${submissionId}`),
      Markup.button.callback('🔄 Need OTP Again', `adm:need_otp:${submissionId}`),
    ],
  ]);
}

function paymentMethodsKeyboard(user) {
  const bkashLabel = user?.bkash_number ? '✏️ Change bKash Number' : '➕ Save bKash Number';
  const nagadLabel = user?.nagad_number ? '✏️ Change Nagad Number' : '➕ Save Nagad Number';

  return Markup.inlineKeyboard([
    [Markup.button.callback(`📱 ${bkashLabel}`, 'pay:set_bkash')],
    [Markup.button.callback(`📱 ${nagadLabel}`, 'pay:set_nagad')],
    [Markup.button.callback('💰 Go to Cashout', 'menu:cashout')],
    [Markup.button.callback('🏠 Main Menu', 'menu:home')],
  ]);
}

function cashoutMenuKeyboard() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('💸 Cashout bKash', 'wd:choose:bkash'),
      Markup.button.callback('💸 Cashout Nagad', 'wd:choose:nagad'),
    ],
    [
      Markup.button.callback('🏦 Save bKash/Nagad', 'menu:payment_methods'),
      Markup.button.callback('📜 Cashout History', 'wd:history'),
    ],
    [Markup.button.callback('🏠 Main Menu', 'menu:home')],
  ]);
}

function cashoutAmountKeyboard(method, balance) {
  const rows = [];
  if (Number(balance) > 0) {
    rows.push([
      Markup.button.callback(
        `💯 Cashout Full Balance (${Number(balance)} Tk)`,
        `wd:full:${method}`
      ),
    ]);
  }
  rows.push([Markup.button.callback('🔙 Back to Cashout', 'menu:cashout')]);
  return Markup.inlineKeyboard(rows);
}

function adminCashoutActionsKeyboard(withdrawalId) {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('✅ Approve Payment', `adm:wd_paid:${withdrawalId}`),
      Markup.button.callback('❌ Reject & Refund', `adm:wd_reject:${withdrawalId}`),
    ],
  ]);
}

function adminPanelKeyboard(stats) {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback(
        `💵 Change OTP Amount (${stats.otpRewardTaka} Tk)`,
        'admin:set_rate'
      ),
    ],
    [
      Markup.button.callback(
        `💳 Change Min Cashout (${stats.minCashoutTaka} Tk)`,
        'admin:set_min_wd'
      ),
    ],
    [
      Markup.button.callback(
        `📋 Waiting Queue (${stats.waitingEmails})`,
        'admin:list_waiting'
      ),
      Markup.button.callback(
        `🕒 Check Later (${stats.failedLaterEmails})`,
        'admin:list_failed'
      ),
    ],
    [
      Markup.button.callback(
        `💰 Users With Balance (${stats.usersWithBalance || 0})`,
        'admin:users_balance'
      ),
    ],
    [
      Markup.button.callback(
        `💸 Pending Cashouts (${stats.pendingCashouts})`,
        'admin:list_cashouts'
      ),
      Markup.button.callback('🔄 Refresh', 'admin:panel'),
    ],
    [Markup.button.callback('🏠 Main Menu', 'menu:home')],
  ]);
}

module.exports = {
  userMainMenuKeyboard,
  cancelToHomeKeyboard,
  submissionWaitingKeyboard,
  adminEmailActionsKeyboard,
  userOtpPromptKeyboard,
  adminOtpActionsKeyboard,
  paymentMethodsKeyboard,
  cashoutMenuKeyboard,
  cashoutAmountKeyboard,
  adminCashoutActionsKeyboard,
  adminPanelKeyboard,
};

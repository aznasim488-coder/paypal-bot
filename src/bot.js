const { Telegraf, Markup } = require('telegraf');
const { BOT_TOKEN, ADMIN_IDS, isAdmin } = require('./config');
const db = require('./db');
const kb = require('./keyboards');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTaka(amount) {
  const num = Number(amount || 0);
  return Number.isInteger(num) ? `${num}` : num.toFixed(2);
}

function formatUserDisplay(userRow) {
  if (!userRow) return 'Unknown User';
  const idPart = `ID: <code>${escapeHtml(userRow.telegram_id)}</code>`;
  if (userRow.username) {
    return `@${escapeHtml(userRow.username)} (${idPart})`;
  }
  const name = escapeHtml(userRow.first_name || 'User');
  return `<a href="tg://user?id=${userRow.telegram_id}">${name}</a> (No @username | ${idPart})`;
}

function isValidEmail(text) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(text || '').trim());
}

function normalizeBdPhone(raw) {
  const cleaned = String(raw || '').replace(/[\s\-()]/g, '');
  const withoutPrefix = cleaned.startsWith('+88')
    ? cleaned.slice(3)
    : cleaned.startsWith('8801')
    ? cleaned.slice(2)
    : cleaned;

  if (/^01[3-9]\d{8}$/.test(withoutPrefix)) {
    return withoutPrefix;
  }
  return null;
}

function statusBadge(status) {
  switch (status) {
    case 'waiting':
      return '⏳ Waiting in Queue';
    case 'otp_requested':
      return '📩 OTP Sent — Waiting for Your OTP';
    case 'otp_submitted':
      return '🔐 OTP Submitted — Under Verification';
    case 'approved':
      return '✅ Approved & Paid';
    case 'failed_later':
      return '🕒 Failed / Check Later';
    case 'already_have':
      return '⚠️ Already Have';
    default:
      return status;
  }
}

async function notifyAdmins(telegram, htmlText, extra = {}) {
  for (const adminId of ADMIN_IDS) {
    try {
      await telegram.sendMessage(adminId, htmlText, {
        parse_mode: 'HTML',
        ...extra,
      });
    } catch (err) {
      console.error(`Failed to notify admin ${adminId}:`, err.message);
    }
  }
}

async function safeEditOrReply(ctx, htmlText, keyboard) {
  const options = {
    parse_mode: 'HTML',
    ...(keyboard || {}),
  };

  if (ctx.callbackQuery?.message) {
    try {
      return await ctx.editMessageText(htmlText, options);
    } catch (err) {
      if (err.description && err.description.includes('message is not modified')) {
        return null;
      }
    }
  }
  return ctx.reply(htmlText, options);
}

function formatLastProcessed(lastId) {
  return lastId ? `#${lastId}` : 'None yet';
}

async function renderHomeMenu(ctx, user) {
  const [settings, waitingTotal, lastProcessedId] = await Promise.all([
    db.getSettings(),
    db.getTotalWaitingCount(),
    db.getLastProcessedMailNumber(),
  ]);
  const adminFlag = isAdmin(user.telegram_id);

  const text =
    `👋 <b>Welcome, ${escapeHtml(user.first_name || 'User')}!</b>\n\n` +
    `💵 <b>Per Approved OTP Reward:</b> <b>${formatTaka(settings.otp_reward_taka)} Taka</b>\n` +
    `💰 <b>Your Balance:</b> <b>${formatTaka(user.balance)} Taka</b>\n` +
    `✅ <b>Last Processed Mail Number:</b> <b>${formatLastProcessed(lastProcessedId)}</b>\n` +
    `⏳ <b>Active Waiting Queue:</b> <b>${waitingTotal}</b>\n\n` +
    `Select an option from the inline buttons below:`;

  return safeEditOrReply(ctx, text, kb.userMainMenuKeyboard(adminFlag));
}

function buildAdminEmailCard(sub, userRow, waitingNumber) {
  return (
    `📥 <b>New Mail Submission (#${sub.id})</b>\n\n` +
    `👤 <b>User:</b> ${formatUserDisplay(userRow)}\n` +
    (waitingNumber ? `⏳ <b>Waiting Number:</b> <b>#${waitingNumber}</b>\n` : '') +
    `📌 <b>Status:</b> ${statusBadge(sub.status)}\n\n` +
    `📧 <b>Mail Address (Tap to Copy):</b>\n` +
    `<code>${escapeHtml(sub.email)}</code>`
  );
}

function buildAdminOtpCard(sub, userRow) {
  return (
    `🔐 <b>OTP Submitted (#${sub.id})</b>\n\n` +
    `👤 <b>User:</b> ${formatUserDisplay(userRow)}\n` +
    `📧 <b>Mail Address (Tap to Copy):</b>\n` +
    `<code>${escapeHtml(sub.email)}</code>\n\n` +
    `🔢 <b>OTP Code (Tap to Copy):</b>\n` +
    `<code>${escapeHtml(sub.otp_code)}</code>`
  );
}

function buildAdminStatsText(stats) {
  return (
    `🛠 <b>Admin Control Panel</b>\n\n` +
    `👥 <b>Total Users:</b> ${stats.totalUsers}\n` +
    `💰 <b>Users With Balance:</b> <b>${stats.usersWithBalance}</b> (Total: <b>${formatTaka(
      stats.totalUnpaidBalance
    )} Taka</b>)\n` +
    `💵 <b>OTP Approval Amount:</b> <b>${formatTaka(stats.otpRewardTaka)} Taka</b>\n` +
    `💳 <b>Minimum Cashout:</b> <b>${formatTaka(stats.minCashoutTaka)} Taka</b>\n` +
    `⏳ <b>Waiting Queue:</b> ${stats.waitingEmails}\n` +
    `🕒 <b>Failed / Check Later:</b> ${stats.failedLaterEmails}\n` +
    `✅ <b>Approved Mails:</b> ${stats.approvedEmails}\n` +
    `💸 <b>Pending Cashouts:</b> ${stats.pendingCashouts}`
  );
}

function buildWithdrawReminderMessage(balance) {
  return (
    `🔔 <b>Cashout Reminder from Admin!</b>\n\n` +
    `💰 <b>Your Available Balance:</b> <b>${formatTaka(balance)} Taka</b>\n\n` +
    `You have balance in your account! Please withdraw your cash now via <b>bKash</b> or <b>Nagad</b> using the button below:`
  );
}

function buildWithdrawReminderKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('💰 Withdraw Cash Now', 'menu:cashout')],
    [Markup.button.callback('🏦 Save bKash / Nagad Number', 'menu:payment_methods')],
    [Markup.button.callback('🏠 Main Menu', 'menu:home')],
  ]);
}
function buildAdminCashoutCard(wd, userRow) {
  const methodLabel = wd.method === 'bkash' ? 'bKash' : 'Nagad';
  return (
    `💸 <b>Cashout Request (#${wd.id})</b>\n\n` +
    `👤 <b>User:</b> ${formatUserDisplay(userRow)}\n` +
    `🏦 <b>Method:</b> <b>${methodLabel}</b>\n` +
    `📱 <b>${methodLabel} Number (Tap to Copy):</b>\n` +
    `<code>${escapeHtml(wd.account_number)}</code>\n` +
    `💵 <b>Amount:</b> <b>${formatTaka(wd.amount)} Taka</b>`
  );
}

async function handleEmailSubmission(ctx, user, rawEmail) {
  const email = rawEmail.trim().toLowerCase();

  if (!isValidEmail(email)) {
    return ctx.reply(
      `❌ <b>Invalid Mail Address!</b>\n\nPlease send a valid email address (example: <code>name@gmail.com</code>):`,
      {
        parse_mode: 'HTML',
        ...kb.cancelToHomeKeyboard('menu:home', '❌ Cancel'),
      }
    );
  }

  const existing = await db.findBlockingSubmissionByEmail(email);
  if (existing) {
    if (existing.user_id === user.telegram_id && existing.status === 'waiting') {
      const [waitingNumber, lastProcessedId] = await Promise.all([
        db.getWaitingNumber(existing.id),
        db.getLastProcessedMailNumber(),
      ]);
      await db.setUserState(user.telegram_id, null, null);
      return ctx.reply(
        `ℹ️ <b>This mail is already in the waiting queue!</b>\n\n` +
          `📧 <b>Mail:</b> <code>${escapeHtml(existing.email)}</code>\n` +
          `🔢 <b>Your Mail Number:</b> <b>#${existing.id}</b>\n` +
          `✅ <b>Last Processed Mail Number:</b> <b>${formatLastProcessed(lastProcessedId)}</b>\n` +
          `⏳ <b>Your Waiting Number:</b> <b>#${waitingNumber}</b>`,
        {
          parse_mode: 'HTML',
          ...kb.submissionWaitingKeyboard(existing.id),
        }
      );
    }

    return ctx.reply(
      `⚠️ <b>Mail Already Submitted!</b>\n\n` +
        `📧 <code>${escapeHtml(email)}</code> is already in the system (${statusBadge(
          existing.status
        )}).\nPlease send a different mail address:`,
      {
        parse_mode: 'HTML',
        ...kb.cancelToHomeKeyboard('menu:home', '🏠 Main Menu'),
      }
    );
  }

  const [{ submission, waitingNumber }, settings, lastProcessedId] = await Promise.all([
    db.createSubmission(user.telegram_id, email),
    db.getSettings(),
    db.getLastProcessedMailNumber(),
  ]);

  await ctx.reply(
    `✅ <b>Mail Submitted Successfully!</b>\n\n` +
      `📧 <b>Mail:</b> <code>${escapeHtml(submission.email)}</code>\n` +
      `🔢 <b>Your Mail Number:</b> <b>#${submission.id}</b>\n` +
      `✅ <b>Last Processed Mail Number:</b> <b>${formatLastProcessed(lastProcessedId)}</b>\n` +
      `⏳ <b>Your Waiting Number:</b> <b>#${waitingNumber}</b>\n` +
      `💵 <b>Reward on Approval:</b> <b>${formatTaka(settings.otp_reward_taka)} Taka</b>\n\n` +
      `Admin will send an OTP to create the account. Keep your mail inbox open — you will receive a message here when the OTP is sent!`,
    {
      parse_mode: 'HTML',
      ...kb.submissionWaitingKeyboard(submission.id),
    }
  );

  const adminText = buildAdminEmailCard(submission, user, waitingNumber);
  await notifyAdmins(ctx.telegram, adminText, kb.adminEmailActionsKeyboard(submission.id));
}

async function processCashoutSubmission(ctx, user, method, amount) {
  const accountNumber = method === 'bkash' ? user.bkash_number : user.nagad_number;
  const methodLabel = method === 'bkash' ? 'bKash' : 'Nagad';

  if (!accountNumber) {
    return safeEditOrReply(
      ctx,
      `⚠️ You have not saved your <b>${methodLabel}</b> number yet!\nPlease save it first:`,
      kb.paymentMethodsKeyboard(user)
    );
  }

  const res = await db.createCashoutRequest(
    user.telegram_id,
    method,
    accountNumber,
    amount
  );

  if (!res?.ok) {
    return safeEditOrReply(
      ctx,
      `❌ <b>Cashout Failed:</b> ${escapeHtml(res?.error || 'Unable to create request')}`,
      kb.cashoutMenuKeyboard()
    );
  }

  const wd = {
    id: res.withdrawal_id,
    user_id: user.telegram_id,
    method,
    account_number: accountNumber,
    amount,
  };

  await safeEditOrReply(
    ctx,
    `✅ <b>Cashout Request Submitted! (#${wd.id})</b>\n\n` +
      `🏦 <b>Method:</b> <b>${methodLabel}</b>\n` +
      `📱 <b>Number:</b> <code>${escapeHtml(accountNumber)}</code>\n` +
      `💵 <b>Amount:</b> <b>${formatTaka(amount)} Taka</b>\n` +
      `💰 <b>Remaining Balance:</b> <b>${formatTaka(res.new_balance)} Taka</b>\n\n` +
      `⏳ Admin will send your payment shortly!`,
    Markup.inlineKeyboard([[Markup.button.callback('🏠 Main Menu', 'menu:home')]])
  );

  await notifyAdmins(
    ctx.telegram,
    buildAdminCashoutCard(wd, user),
    kb.adminCashoutActionsKeyboard(wd.id)
  );
}

function createBot() {
  const bot = new Telegraf(BOT_TOKEN);

  // Global error handler so unexpected network/API errors never crash the process
  bot.catch((err, ctx) => {
    console.error(`Bot error for update ${ctx.updateType}:`, err);
  });

  // /start command
  bot.start(async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const user = await db.upsertUser(ctx.from);
    if (user.state) {
      await db.setUserState(user.telegram_id, null, null);
    }
    await renderHomeMenu(ctx, user);
  });

  // /admin command shortcut
  bot.command('admin', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    await db.upsertUser(ctx.from);
    await db.setUserState(ctx.from.id, null, null);
    const stats = await db.getBotStats();
    await ctx.reply(buildAdminStatsText(stats), {
      parse_mode: 'HTML',
      ...kb.adminPanelKeyboard(stats),
    });
  });

  // ==========================================================================
  // USER INLINE BUTTON ACTIONS
  // ==========================================================================

  bot.action('menu:home', async (ctx) => {
    await ctx.answerCbQuery();
    const user = await db.upsertUser(ctx.from);
    if (user.state) {
      await db.setUserState(user.telegram_id, null, null);
    }
    await renderHomeMenu(ctx, user);
  });

  bot.action('menu:current_option', async (ctx) => {
    const [settings, waitingTotal, lastProcessedId] = await Promise.all([
      db.getSettings(),
      db.getTotalWaitingCount(),
      db.getLastProcessedMailNumber(),
    ]);
    await ctx.answerCbQuery(
      `Current 1 Mail Price: ${formatTaka(settings.otp_reward_taka)} Taka`
    );

    await safeEditOrReply(
      ctx,
      `💵 <b>Current Option</b>\n\n` +
        `📧 <b>Current 1 Mail Price:</b> <b>${formatTaka(settings.otp_reward_taka)} Taka</b>\n` +
        `💳 <b>Minimum Cashout:</b> <b>${formatTaka(settings.min_cashout_taka)} Taka</b>\n` +
        `✅ <b>Last Processed Mail Number:</b> <b>${formatLastProcessed(lastProcessedId)}</b>\n` +
        `⏳ <b>Active Waiting Queue:</b> <b>${waitingTotal}</b>\n\n` +
        `Submit your mail address below and receive <b>${formatTaka(
          settings.otp_reward_taka
        )} Taka</b> once Admin approves the OTP!`,
      Markup.inlineKeyboard([
        [Markup.button.callback('📧 Submit Mail Address', 'menu:submit_email')],
        [
          Markup.button.callback('🔄 Refresh Price', 'menu:current_option'),
          Markup.button.callback('🏠 Main Menu', 'menu:home'),
        ],
      ])
    );
  });

  bot.action('menu:submit_email', async (ctx) => {
    await ctx.answerCbQuery();
    const user = await db.upsertUser(ctx.from);
    const settings = await db.getSettings();
    await db.setUserState(user.telegram_id, 'awaiting_email', null);

    await safeEditOrReply(
      ctx,
      `📧 <b>Submit Mail Address</b>\n\n` +
        `💵 Reward per approved OTP: <b>${formatTaka(settings.otp_reward_taka)} Taka</b>\n\n` +
        `Please type and send your mail address now:`,
      kb.cancelToHomeKeyboard('menu:home', '❌ Cancel')
    );
  });

  bot.action('menu:my_queue', async (ctx) => {
    await ctx.answerCbQuery();
    const user = await db.upsertUser(ctx.from);
    const [subs, lastProcessedId] = await Promise.all([
      db.getUserSubmissions(user.telegram_id, 8),
      db.getLastProcessedMailNumber(),
    ]);

    if (subs.length === 0) {
      return safeEditOrReply(
        ctx,
        `📭 <b>No Submitted Mails Yet</b>\n\n` +
          `✅ <b>Last Processed Mail Number:</b> <b>${formatLastProcessed(lastProcessedId)}</b>\n\n` +
          `Tap below to submit your first mail address:`,
        Markup.inlineKeyboard([
          [Markup.button.callback('📧 Submit Mail Address', 'menu:submit_email')],
          [Markup.button.callback('🏠 Main Menu', 'menu:home')],
        ])
      );
    }

    const lines = subs.map((s) => {
      const waitInfo =
        s.status === 'waiting' ? ` — <b>Waiting #${s.waitingNumber}</b>` : '';
      return `• <b>#${s.id}</b> — <code>${escapeHtml(s.email)}</code>\n  └ ${statusBadge(
        s.status
      )}${waitInfo}`;
    });

    const buttons = [];
    for (const s of subs) {
      if (s.status === 'otp_requested') {
        buttons.push([
          Markup.button.callback(
            `🔢 Send OTP for ${s.email}`,
            `user:enter_otp:${s.id}`
          ),
        ]);
      }
    }
    buttons.push([
      Markup.button.callback('🔄 Refresh Status', 'menu:my_queue'),
      Markup.button.callback('📧 Submit Mail', 'menu:submit_email'),
    ]);
    buttons.push([Markup.button.callback('🏠 Main Menu', 'menu:home')]);

    await safeEditOrReply(
      ctx,
      `⏳ <b>Your Recent Submissions & Waiting Status</b>\n` +
        `✅ <b>Last Processed Mail Number:</b> <b>${formatLastProcessed(lastProcessedId)}</b>\n\n` +
        `${lines.join('\n\n')}`,
      Markup.inlineKeyboard(buttons)
    );
  });

  bot.action(/^queue:refresh:(\d+)$/, async (ctx) => {
    const subId = Number(ctx.match[1]);
    const sub = await db.getSubmissionWithUser(subId);

    if (!sub || sub.user_id !== ctx.from.id) {
      return ctx.answerCbQuery('Submission not found.', { show_alert: true });
    }

    if (sub.status === 'waiting') {
      const [waitingNumber, settings, lastProcessedId] = await Promise.all([
        db.getWaitingNumber(sub.id),
        db.getSettings(),
        db.getLastProcessedMailNumber(),
      ]);
      await ctx.answerCbQuery(
        `⏳ Waiting #${waitingNumber} | Last Processed: ${formatLastProcessed(lastProcessedId)}`
      );
      return safeEditOrReply(
        ctx,
        `✅ <b>Mail Submitted Successfully!</b>\n\n` +
          `📧 <b>Mail:</b> <code>${escapeHtml(sub.email)}</code>\n` +
          `🔢 <b>Your Mail Number:</b> <b>#${sub.id}</b>\n` +
          `✅ <b>Last Processed Mail Number:</b> <b>${formatLastProcessed(lastProcessedId)}</b>\n` +
          `⏳ <b>Your Waiting Number:</b> <b>#${waitingNumber}</b>\n` +
          `💵 <b>Reward on Approval:</b> <b>${formatTaka(settings.otp_reward_taka)} Taka</b>\n\n` +
          `Admin will send an OTP to create the account. Keep your mail inbox open!`,
        kb.submissionWaitingKeyboard(sub.id)
      );
    }

    await ctx.answerCbQuery(`Status: ${statusBadge(sub.status)}`);
    const extraButtons =
      sub.status === 'otp_requested'
        ? kb.userOtpPromptKeyboard(sub.id)
        : Markup.inlineKeyboard([
            [Markup.button.callback('📧 Submit Another Mail', 'menu:submit_email')],
            [Markup.button.callback('🏠 Main Menu', 'menu:home')],
          ]);

    return safeEditOrReply(
      ctx,
      `📌 <b>Submission Status Updated</b>\n\n` +
        `📧 <b>Mail:</b> <code>${escapeHtml(sub.email)}</code>\n` +
        `📊 <b>Status:</b> ${statusBadge(sub.status)}`,
      extraButtons
    );
  });

  bot.action(/^user:enter_otp:(\d+)$/, async (ctx) => {
    const subId = Number(ctx.match[1]);
    const sub = await db.getSubmissionWithUser(subId);

    if (!sub || sub.user_id !== ctx.from.id) {
      return ctx.answerCbQuery('Submission not found.', { show_alert: true });
    }

    if (sub.status !== 'otp_requested') {
      return ctx.answerCbQuery(`Current status: ${statusBadge(sub.status)}`, {
        show_alert: true,
      });
    }

    await ctx.answerCbQuery();
    await db.setUserState(ctx.from.id, 'awaiting_otp', sub.id);

    await safeEditOrReply(
      ctx,
      `🔢 <b>Send OTP Code</b>\n\n` +
        `📧 <b>Mail:</b> <code>${escapeHtml(sub.email)}</code>\n\n` +
        `Please type and send the OTP code you received in this mail:`,
      kb.cancelToHomeKeyboard('menu:home', '❌ Cancel')
    );
  });

  // ==========================================================================
  // PAYMENT METHODS (bKash & Nagad) & CASHOUT
  // ==========================================================================

  bot.action('menu:payment_methods', async (ctx) => {
    await ctx.answerCbQuery();
    const user = await db.upsertUser(ctx.from);
    await db.setUserState(user.telegram_id, null, null);

    const bkash = user.bkash_number
      ? `<code>${escapeHtml(user.bkash_number)}</code>`
      : '<i>Not saved</i>';
    const nagad = user.nagad_number
      ? `<code>${escapeHtml(user.nagad_number)}</code>`
      : '<i>Not saved</i>';

    await safeEditOrReply(
      ctx,
      `🏦 <b>Saved Payment Numbers</b>\n\n` +
        `📱 <b>bKash:</b> ${bkash}\n` +
        `📱 <b>Nagad:</b> ${nagad}\n\n` +
        `Select an option below to save or update your number:`,
      kb.paymentMethodsKeyboard(user)
    );
  });

  bot.action('pay:set_bkash', async (ctx) => {
    await ctx.answerCbQuery();
    await db.upsertUser(ctx.from);
    await db.setUserState(ctx.from.id, 'awaiting_bkash', null);

    await safeEditOrReply(
      ctx,
      `📱 <b>Save bKash Number</b>\n\nPlease type and send your 11-digit personal bKash number (e.g. <code>017XXXXXXXX</code>):`,
      kb.cancelToHomeKeyboard('menu:payment_methods', '🔙 Back')
    );
  });

  bot.action('pay:set_nagad', async (ctx) => {
    await ctx.answerCbQuery();
    await db.upsertUser(ctx.from);
    await db.setUserState(ctx.from.id, 'awaiting_nagad', null);

    await safeEditOrReply(
      ctx,
      `📱 <b>Save Nagad Number</b>\n\nPlease type and send your 11-digit personal Nagad number (e.g. <code>018XXXXXXXX</code>):`,
      kb.cancelToHomeKeyboard('menu:payment_methods', '🔙 Back')
    );
  });

  bot.action('menu:cashout', async (ctx) => {
    await ctx.answerCbQuery();
    const [user, settings] = await Promise.all([
      db.upsertUser(ctx.from),
      db.getSettings(),
    ]);
    await db.setUserState(user.telegram_id, null, null);

    const bkash = user.bkash_number
      ? `<code>${escapeHtml(user.bkash_number)}</code>`
      : '<i>Not saved</i>';
    const nagad = user.nagad_number
      ? `<code>${escapeHtml(user.nagad_number)}</code>`
      : '<i>Not saved</i>';

    await safeEditOrReply(
      ctx,
      `💰 <b>Wallet & Cashout</b>\n\n` +
        `💵 <b>Available Balance:</b> <b>${formatTaka(user.balance)} Taka</b>\n` +
        `📈 <b>Total Earned:</b> ${formatTaka(user.total_earned)} Taka\n` +
        `🏧 <b>Total Withdrawn:</b> ${formatTaka(user.total_withdrawn)} Taka\n` +
        `💳 <b>Minimum Cashout:</b> <b>${formatTaka(settings.min_cashout_taka)} Taka</b>\n\n` +
        `📱 <b>bKash:</b> ${bkash}\n` +
        `📱 <b>Nagad:</b> ${nagad}\n\n` +
        `Choose your cashout method below:`,
      kb.cashoutMenuKeyboard()
    );
  });

  bot.action(/^wd:choose:(bkash|nagad)$/, async (ctx) => {
    const method = ctx.match[1];
    const methodLabel = method === 'bkash' ? 'bKash' : 'Nagad';
    const [user, settings] = await Promise.all([
      db.upsertUser(ctx.from),
      db.getSettings(),
    ]);

    const savedNumber = method === 'bkash' ? user.bkash_number : user.nagad_number;
    if (!savedNumber) {
      await ctx.answerCbQuery(`Please save your ${methodLabel} number first!`, {
        show_alert: true,
      });
      return safeEditOrReply(
        ctx,
        `⚠️ <b>No ${methodLabel} Number Saved!</b>\n\nPlease save your ${methodLabel} number before requesting cashout:`,
        Markup.inlineKeyboard([
          [
            Markup.button.callback(
              `📱 Save ${methodLabel} Number`,
              method === 'bkash' ? 'pay:set_bkash' : 'pay:set_nagad'
            ),
          ],
          [Markup.button.callback('🔙 Back to Cashout', 'menu:cashout')],
        ])
      );
    }

    if (Number(user.balance) < Number(settings.min_cashout_taka)) {
      return ctx.answerCbQuery(
        `Insufficient balance! Minimum cashout is ${formatTaka(
          settings.min_cashout_taka
        )} Taka (Your balance: ${formatTaka(user.balance)} Taka).`,
        { show_alert: true }
      );
    }

    await ctx.answerCbQuery();
    await db.setUserState(user.telegram_id, `awaiting_cashout_amount:${method}`, null);

    await safeEditOrReply(
      ctx,
      `💸 <b>Cashout via ${methodLabel}</b>\n\n` +
        `📱 <b>Receiving Number:</b> <code>${escapeHtml(savedNumber)}</code>\n` +
        `💰 <b>Available Balance:</b> <b>${formatTaka(user.balance)} Taka</b>\n` +
        `💳 <b>Minimum Cashout:</b> <b>${formatTaka(settings.min_cashout_taka)} Taka</b>\n\n` +
        `Tap <b>Cashout Full Balance</b> below, or type the amount you want to withdraw:`,
      kb.cashoutAmountKeyboard(method, user.balance)
    );
  });

  bot.action(/^wd:full:(bkash|nagad)$/, async (ctx) => {
    const method = ctx.match[1];
    await ctx.answerCbQuery();
    const user = await db.upsertUser(ctx.from);
    await processCashoutSubmission(ctx, user, method, Number(user.balance));
  });

  bot.action('wd:history', async (ctx) => {
    await ctx.answerCbQuery();
    const list = await db.getUserWithdrawals(ctx.from.id, 6);

    if (list.length === 0) {
      return safeEditOrReply(
        ctx,
        `📜 <b>Cashout History</b>\n\nYou have not made any cashout requests yet.`,
        Markup.inlineKeyboard([
          [Markup.button.callback('🔙 Back to Cashout', 'menu:cashout')],
          [Markup.button.callback('🏠 Main Menu', 'menu:home')],
        ])
      );
    }

    const lines = list.map((w) => {
      const m = w.method === 'bkash' ? 'bKash' : 'Nagad';
      const icon =
        w.status === 'paid' ? '✅ Paid' : w.status === 'rejected' ? '❌ Rejected' : '⏳ Pending';
      const trxPart =
        w.status === 'paid' && w.transaction_id
          ? `\n  └ 🧾 TrxID: <code>${escapeHtml(w.transaction_id)}</code>`
          : '';
      return `• <b>#${w.id}</b> — <b>${formatTaka(w.amount)} Tk</b> via ${m} (<code>${escapeHtml(
        w.account_number
      )}</code>) — ${icon}${trxPart}`;
    });

    await safeEditOrReply(
      ctx,
      `📜 <b>Recent Cashout Requests</b>\n\n${lines.join('\n')}`,
      Markup.inlineKeyboard([
        [Markup.button.callback('🔙 Back to Cashout', 'menu:cashout')],
        [Markup.button.callback('🏠 Main Menu', 'menu:home')],
      ])
    );
  });

  // ==========================================================================
  // ADMIN EMAIL & OTP INLINE ACTIONS
  // ==========================================================================

  // 1. Admin clicks "OTP Send"
  bot.action(/^adm:otp_send:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const subId = Number(ctx.match[1]);
    const existing = await db.getSubmissionWithUser(subId);
    if (!existing) {
      return ctx.answerCbQuery('Submission not found', { show_alert: true });
    }
    if (existing.status === 'approved') {
      return ctx.answerCbQuery('Already approved & paid!', { show_alert: true });
    }

    const updated = await db.updateSubmissionStatus(subId, 'otp_requested');
    await db.setUserState(updated.user_id, 'awaiting_otp', updated.id);

    await ctx.answerCbQuery('📩 User has been asked to send OTP!');

    await safeEditOrReply(
      ctx,
      buildAdminEmailCard(updated, updated.users, null) +
        `\n\n📨 <b>OTP Prompt Sent to User!</b> Waiting for user to reply with OTP...`,
      Markup.inlineKeyboard([
        [Markup.button.callback('📨 Send OTP Prompt Again', `adm:otp_send:${updated.id}`)],
        [
          Markup.button.callback('⏳ Add Failed Check Later', `adm:failed_later:${updated.id}`),
          Markup.button.callback('⚠️ Already Have', `adm:already_have:${updated.id}`),
        ],
      ])
    );

    try {
      await ctx.telegram.sendMessage(
        updated.user_id,
        `📩 <b>OTP Sent to Your Mail!</b>\n\n` +
          `Admin sent an OTP to create an account for:\n` +
          `<code>${escapeHtml(updated.email)}</code>\n\n` +
          `🔢 <b>Please type and send the OTP code now:</b>`,
        {
          parse_mode: 'HTML',
          ...kb.userOtpPromptKeyboard(updated.id),
        }
      );
    } catch (err) {
      console.error(`Failed to message user ${updated.user_id}:`, err.message);
    }
  });

  // 2. Admin clicks "Add Failed Check Later"
  bot.action(/^adm:failed_later:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const subId = Number(ctx.match[1]);
    const existing = await db.getSubmissionWithUser(subId);
    if (!existing) {
      return ctx.answerCbQuery('Submission not found', { show_alert: true });
    }
    if (existing.status === 'approved') {
      return ctx.answerCbQuery('Already approved & paid!', { show_alert: true });
    }

    const updated = await db.updateSubmissionStatus(subId, 'failed_later');
    const targetUser = await db.getUser(updated.user_id);
    if (targetUser?.state === 'awaiting_otp' && Number(targetUser.state_sub_id) === subId) {
      await db.setUserState(updated.user_id, null, null);
    }

    await ctx.answerCbQuery('Marked as Failed / Check Later');

    await safeEditOrReply(
      ctx,
      buildAdminEmailCard(updated, updated.users, null) +
        `\n\n🕒 <b>Marked: Failed / Check Later</b>`,
      Markup.inlineKeyboard([
        [Markup.button.callback('📨 OTP Send Now', `adm:otp_send:${updated.id}`)],
        [Markup.button.callback('⚠️ Already Have', `adm:already_have:${updated.id}`)],
      ])
    );

    try {
      await ctx.telegram.sendMessage(
        updated.user_id,
        `🕒 <b>Mail Saved for Check Later</b>\n\n` +
          `📧 <b>Mail:</b> <code>${escapeHtml(updated.email)}</code>\n` +
          `Status: <b>Add Failed / Check Later</b>\n\n` +
          `Admin will check this mail again later. Meanwhile, you can submit another mail address!`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([
            [Markup.button.callback('📧 Submit Another Mail', 'menu:submit_email')],
            [Markup.button.callback('🏠 Main Menu', 'menu:home')],
          ]),
        }
      );
    } catch (err) {
      console.error(`Failed to message user ${updated.user_id}:`, err.message);
    }
  });

  // 3. Admin clicks "Already Have"
  bot.action(/^adm:already_have:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const subId = Number(ctx.match[1]);
    const existing = await db.getSubmissionWithUser(subId);
    if (!existing) {
      return ctx.answerCbQuery('Submission not found', { show_alert: true });
    }
    if (existing.status === 'approved') {
      return ctx.answerCbQuery('Already approved & paid!', { show_alert: true });
    }

    const updated = await db.updateSubmissionStatus(subId, 'already_have');
    const targetUser = await db.getUser(updated.user_id);
    if (targetUser?.state === 'awaiting_otp' && Number(targetUser.state_sub_id) === subId) {
      await db.setUserState(updated.user_id, null, null);
    }

    await ctx.answerCbQuery('Marked as Already Have');

    await safeEditOrReply(
      ctx,
      buildAdminEmailCard(updated, updated.users, null) +
        `\n\n⚠️ <b>Marked: Already Have</b>`
    );

    try {
      await ctx.telegram.sendMessage(
        updated.user_id,
        `⚠️ <b>Mail Already Registered</b>\n\n` +
          `📧 <b>Mail:</b> <code>${escapeHtml(updated.email)}</code>\n` +
          `Admin already has an account with this mail address. Please submit a new mail address:`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([
            [Markup.button.callback('📧 Submit Another Mail', 'menu:submit_email')],
            [Markup.button.callback('🏠 Main Menu', 'menu:home')],
          ]),
        }
      );
    } catch (err) {
      console.error(`Failed to message user ${updated.user_id}:`, err.message);
    }
  });

  // 4. Admin clicks "Approve Payment" on OTP message
  bot.action(/^adm:approve_pay:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const subId = Number(ctx.match[1]);
    const subBefore = await db.getSubmissionWithUser(subId);
    if (!subBefore) {
      return ctx.answerCbQuery('Submission not found', { show_alert: true });
    }

    const res = await db.approveSubmissionPayment(subId);
    if (!res?.ok) {
      return ctx.answerCbQuery(res?.error || 'Could not approve payment', {
        show_alert: true,
      });
    }

    await ctx.answerCbQuery(`✅ Approved! +${formatTaka(res.reward)} Taka credited.`);

    await safeEditOrReply(
      ctx,
      buildAdminOtpCard(subBefore, subBefore.users) +
        `\n\n✅ <b>Payment Approved!</b> (+${formatTaka(res.reward)} Taka added to user balance)`
    );

    try {
      await ctx.telegram.sendMessage(
        res.user_id,
        `🎉 <b>OTP Approved & Payment Received!</b>\n\n` +
          `📧 <b>Mail:</b> <code>${escapeHtml(res.email)}</code>\n` +
          `💵 <b>Reward Added:</b> <b>+${formatTaka(res.reward)} Taka</b>\n` +
          `💰 <b>New Balance:</b> <b>${formatTaka(res.new_balance)} Taka</b>\n\n` +
          `Tap <b>Cashout</b> below to withdraw via bKash or Nagad!`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([
            [Markup.button.callback('💰 Cashout Now', 'menu:cashout')],
            [Markup.button.callback('📧 Submit Another Mail', 'menu:submit_email')],
            [Markup.button.callback('🏠 Main Menu', 'menu:home')],
          ]),
        }
      );
    } catch (err) {
      console.error(`Failed to message user ${res.user_id}:`, err.message);
    }
  });

  // 5. Admin clicks "Need OTP Again" on OTP message
  bot.action(/^adm:need_otp:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const subId = Number(ctx.match[1]);
    const existing = await db.getSubmissionWithUser(subId);
    if (!existing) {
      return ctx.answerCbQuery('Submission not found', { show_alert: true });
    }
    if (existing.status === 'approved') {
      return ctx.answerCbQuery('Already approved & paid!', { show_alert: true });
    }

    const updated = await db.updateSubmissionStatus(subId, 'otp_requested');
    await db.setUserState(updated.user_id, 'awaiting_otp', updated.id);

    await ctx.answerCbQuery('🔄 Asked user for a new OTP!');

    await safeEditOrReply(
      ctx,
      buildAdminOtpCard(existing, existing.users) +
        `\n\n🔄 <b>Requested New OTP from User...</b>`
    );

    try {
      await ctx.telegram.sendMessage(
        updated.user_id,
        `🔄 <b>Need OTP Again!</b>\n\n` +
          `Admin needs a new OTP code for:\n` +
          `<code>${escapeHtml(updated.email)}</code>\n\n` +
          `🔢 <b>Please check your mail inbox and send the new OTP code now:</b>`,
        {
          parse_mode: 'HTML',
          ...kb.userOtpPromptKeyboard(updated.id),
        }
      );
    } catch (err) {
      console.error(`Failed to message user ${updated.user_id}:`, err.message);
    }
  });

  // ==========================================================================
  // ADMIN CASHOUT APPROVAL / REJECTION
  // ==========================================================================

  bot.action(/^adm:wd_paid:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const wdId = Number(ctx.match[1]);
    const wdBefore = await db.getWithdrawalWithUser(wdId);
    if (!wdBefore) {
      return ctx.answerCbQuery('Cashout request not found', { show_alert: true });
    }
    if (wdBefore.status !== 'pending') {
      return ctx.answerCbQuery(`Already processed (${wdBefore.status})`, {
        show_alert: true,
      });
    }

    await ctx.answerCbQuery('Please send the Transaction ID');
    await db.upsertUser(ctx.from);
    await db.setUserState(ctx.from.id, 'admin_awaiting_trx_id', wdId);

    await safeEditOrReply(
      ctx,
      buildAdminCashoutCard(wdBefore, wdBefore.users) +
        `\n\n🧾 <b>Type and send the Transaction ID (TrxID) to approve this payment:</b>`,
      Markup.inlineKeyboard([
        [Markup.button.callback('❌ Cancel', `adm:cancel_trx:${wdId}`)],
      ])
    );
  });

  bot.action(/^adm:cancel_trx:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const wdId = Number(ctx.match[1]);
    await ctx.answerCbQuery('Cancelled');
    await db.upsertUser(ctx.from);
    await db.setUserState(ctx.from.id, null, null);

    const wd = await db.getWithdrawalWithUser(wdId);
    if (!wd) {
      return safeEditOrReply(
        ctx,
        `❌ Cashout request not found.`,
        kb.cancelToHomeKeyboard('admin:panel', '🔙 Admin Panel')
      );
    }

    if (wd.status !== 'pending') {
      return safeEditOrReply(
        ctx,
        buildAdminCashoutCard(wd, wd.users) + `\n\n📌 <b>Status: ${escapeHtml(wd.status)}</b>`
      );
    }

    await safeEditOrReply(
      ctx,
      buildAdminCashoutCard(wd, wd.users),
      kb.adminCashoutActionsKeyboard(wd.id)
    );
  });

  bot.action(/^adm:wd_reject:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const wdId = Number(ctx.match[1]);
    const wdBefore = await db.getWithdrawalWithUser(wdId);
    const res = await db.rejectCashoutRequest(wdId);

    if (!res?.ok) {
      return ctx.answerCbQuery(res?.error || 'Already processed', { show_alert: true });
    }

    await ctx.answerCbQuery('❌ Rejected & Balance Refunded');

    if (wdBefore) {
      await safeEditOrReply(
        ctx,
        buildAdminCashoutCard(wdBefore, wdBefore.users) +
          `\n\n❌ <b>Status: Rejected (Refunded to user balance)</b>`
      );
    }

    const methodLabel = res.method === 'bkash' ? 'bKash' : 'Nagad';
    try {
      await ctx.telegram.sendMessage(
        res.user_id,
        `❌ <b>Cashout Rejected & Refunded (#${wdId})</b>\n\n` +
          `🏦 <b>Method:</b> ${methodLabel} (<code>${escapeHtml(res.account_number)}</code>)\n` +
          `💵 <b>Refunded Amount:</b> <b>+${formatTaka(res.amount)} Taka</b>\n` +
          `💰 <b>Current Balance:</b> <b>${formatTaka(res.new_balance)} Taka</b>\n\n` +
          `Please double-check your payment number and try again.`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([
            [Markup.button.callback('🏦 Check Payment Number', 'menu:payment_methods')],
            [Markup.button.callback('🏠 Main Menu', 'menu:home')],
          ]),
        }
      );
    } catch (err) {
      console.error(`Failed to message user ${res.user_id}:`, err.message);
    }
  });

  // ==========================================================================
  // ADMIN PANEL INLINE ACTIONS
  // ==========================================================================

  bot.action('admin:panel', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();
    await db.upsertUser(ctx.from);
    await db.setUserState(ctx.from.id, null, null);
    const stats = await db.getBotStats();

    await safeEditOrReply(ctx, buildAdminStatsText(stats), kb.adminPanelKeyboard(stats));
  });

  bot.action('admin:users_balance', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();

    const users = await db.getUsersWithBalance(50);
    if (users.length === 0) {
      return safeEditOrReply(
        ctx,
        `💰 <b>Users With Balance</b>\n\nNo user currently has an unpaid balance in the bot.`,
        kb.cancelToHomeKeyboard('admin:panel', '🔙 Back to Admin Panel')
      );
    }

    const totalBalance = users.reduce((sum, u) => sum + Number(u.balance || 0), 0);
    const displayUsers = users.slice(0, 20);

    const lines = displayUsers.map((u, idx) => {
      const methods = [
        u.bkash_number ? `bKash: <code>${escapeHtml(u.bkash_number)}</code>` : null,
        u.nagad_number ? `Nagad: <code>${escapeHtml(u.nagad_number)}</code>` : null,
      ]
        .filter(Boolean)
        .join(' | ');
      const methodText = methods ? `\n   └ 📱 ${methods}` : '\n   └ ⚠️ <i>No bKash/Nagad saved</i>';
      return `${idx + 1}. ${formatUserDisplay(u)} — <b>${formatTaka(
        u.balance
      )} Taka</b>${methodText}`;
    });

    const buttons = [
      [
        Markup.button.callback(
          `🔔 Notify ALL to Withdraw (${users.length})`,
          'admin:notify_wd_all'
        ),
      ],
    ];

    for (const u of users.slice(0, 15)) {
      const labelName = u.username ? `@${u.username}` : u.first_name || `ID ${u.telegram_id}`;
      buttons.push([
        Markup.button.callback(
          `🔔 Notify ${labelName} — ${formatTaka(u.balance)} Tk`,
          `admin:notify_wd:${u.telegram_id}`
        ),
      ]);
    }

    buttons.push([
      Markup.button.callback('🔄 Refresh', 'admin:users_balance'),
      Markup.button.callback('🔙 Admin Panel', 'admin:panel'),
    ]);

    await safeEditOrReply(
      ctx,
      `💰 <b>Users With Balance (${users.length} Users | Total: ${formatTaka(
        totalBalance
      )} Taka)</b>\n\n` +
        `${lines.join('\n\n')}` +
        (users.length > 20 ? `\n\n<i>...and ${users.length - 20} more user(s)</i>` : '') +
        `\n\nTap a button below to send a <b>Withdraw Cash</b> notification:`,
      Markup.inlineKeyboard(buttons)
    );
  });

  bot.action(/^admin:notify_wd:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const targetId = Number(ctx.match[1]);
    const targetUser = await db.getUser(targetId);

    if (!targetUser || Number(targetUser.balance) <= 0) {
      return ctx.answerCbQuery('This user no longer has a positive balance.', {
        show_alert: true,
      });
    }

    try {
      await ctx.telegram.sendMessage(
        targetUser.telegram_id,
        buildWithdrawReminderMessage(targetUser.balance),
        {
          parse_mode: 'HTML',
          ...buildWithdrawReminderKeyboard(),
        }
      );
      const label = targetUser.username
        ? `@${targetUser.username}`
        : targetUser.first_name || targetUser.telegram_id;
      return ctx.answerCbQuery(`✅ Withdraw notification sent to ${label}!`, {
        show_alert: true,
      });
    } catch (err) {
      console.error(`Failed to notify user ${targetId}:`, err.message);
      return ctx.answerCbQuery(
        `❌ Failed to deliver message (user may have blocked the bot).`,
        { show_alert: true }
      );
    }
  });

  bot.action('admin:notify_wd_all', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }

    const users = await db.getUsersWithBalance(500);
    if (users.length === 0) {
      return ctx.answerCbQuery('No users with balance found.', { show_alert: true });
    }

    await ctx.answerCbQuery(`Sending notifications to ${users.length} user(s)...`);

    let sent = 0;
    let failed = 0;
    for (const u of users) {
      try {
        await ctx.telegram.sendMessage(
          u.telegram_id,
          buildWithdrawReminderMessage(u.balance),
          {
            parse_mode: 'HTML',
            ...buildWithdrawReminderKeyboard(),
          }
        );
        sent++;
      } catch (err) {
        failed++;
        console.error(`Failed to notify user ${u.telegram_id}:`, err.message);
      }
    }

    await ctx.reply(
      `🔔 <b>Withdraw Notification Broadcast Complete!</b>\n\n` +
        `✅ <b>Delivered:</b> ${sent}\n` +
        (failed > 0 ? `❌ <b>Failed / Blocked:</b> ${failed}\n` : ''),
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [Markup.button.callback('💰 Back to Users With Balance', 'admin:users_balance')],
          [Markup.button.callback('🛠 Admin Panel', 'admin:panel')],
        ]),
      }
    );
  });

  bot.action('admin:set_rate', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();
    await db.upsertUser(ctx.from);
    const settings = await db.getSettings();
    await db.setUserState(ctx.from.id, 'admin_awaiting_reward', null);

    await safeEditOrReply(
      ctx,
      `💵 <b>Change OTP Reward Amount</b>\n\n` +
        `Current Amount: <b>${formatTaka(settings.otp_reward_taka)} Taka</b>\n\n` +
        `Type and send the new reward amount in Taka (e.g. <code>900</code> or <code>1000</code>):`,
      kb.cancelToHomeKeyboard('admin:panel', '🔙 Back to Admin Panel')
    );
  });

  bot.action('admin:set_min_wd', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();
    await db.upsertUser(ctx.from);
    const settings = await db.getSettings();
    await db.setUserState(ctx.from.id, 'admin_awaiting_min_wd', null);

    await safeEditOrReply(
      ctx,
      `💳 <b>Change Minimum Cashout Amount</b>\n\n` +
        `Current Minimum: <b>${formatTaka(settings.min_cashout_taka)} Taka</b>\n\n` +
        `Type and send the new minimum cashout amount in Taka (e.g. <code>900</code> or <code>500</code>):`,
      kb.cancelToHomeKeyboard('admin:panel', '🔙 Back to Admin Panel')
    );
  });

  bot.action('admin:list_waiting', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();
    const list = await db.getSubmissionsByStatus('waiting', 10);

    if (list.length === 0) {
      return safeEditOrReply(
        ctx,
        `📋 <b>Waiting Mail Queue</b>\n\nNo mails are currently waiting in queue.`,
        kb.cancelToHomeKeyboard('admin:panel', '🔙 Back to Admin Panel')
      );
    }

    const buttons = list.map((s, idx) => [
      Markup.button.callback(
        `#${idx + 1} • ${s.email} (ID #${s.id})`,
        `admin:open_sub:${s.id}`
      ),
    ]);
    buttons.push([Markup.button.callback('🔙 Back to Admin Panel', 'admin:panel')]);

    await safeEditOrReply(
      ctx,
      `📋 <b>Oldest Mails in Waiting Queue (Tap to Process)</b>`,
      Markup.inlineKeyboard(buttons)
    );
  });

  bot.action('admin:list_failed', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();
    const list = await db.getSubmissionsByStatus('failed_later', 10);

    if (list.length === 0) {
      return safeEditOrReply(
        ctx,
        `🕒 <b>Failed / Check Later List</b>\n\nNo mails in Check Later list.`,
        kb.cancelToHomeKeyboard('admin:panel', '🔙 Back to Admin Panel')
      );
    }

    const buttons = list.map((s) => [
      Markup.button.callback(`${s.email} (ID #${s.id})`, `admin:open_sub:${s.id}`),
    ]);
    buttons.push([Markup.button.callback('🔙 Back to Admin Panel', 'admin:panel')]);

    await safeEditOrReply(
      ctx,
      `🕒 <b>Failed / Check Later Mails (Tap to Re-Check)</b>`,
      Markup.inlineKeyboard(buttons)
    );
  });

  bot.action(/^admin:open_sub:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();
    const subId = Number(ctx.match[1]);
    const sub = await db.getSubmissionWithUser(subId);
    if (!sub) {
      return safeEditOrReply(
        ctx,
        `❌ Submission not found.`,
        kb.cancelToHomeKeyboard('admin:panel', '🔙 Back to Admin Panel')
      );
    }

    const waitingNum =
      sub.status === 'waiting' ? await db.getWaitingNumber(sub.id) : null;

    const rows = [
      [Markup.button.callback('📨 OTP Send', `adm:otp_send:${sub.id}`)],
      [
        Markup.button.callback('⏳ Add Failed Check Later', `adm:failed_later:${sub.id}`),
        Markup.button.callback('⚠️ Already Have', `adm:already_have:${sub.id}`),
      ],
      [Markup.button.callback('🔙 Back to Admin Panel', 'admin:panel')],
    ];

    await safeEditOrReply(
      ctx,
      buildAdminEmailCard(sub, sub.users, waitingNum),
      Markup.inlineKeyboard(rows)
    );
  });

  bot.action('admin:list_cashouts', async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();
    const list = await db.getPendingWithdrawals(10);

    if (list.length === 0) {
      return safeEditOrReply(
        ctx,
        `💸 <b>Pending Cashouts</b>\n\nNo pending cashout requests.`,
        kb.cancelToHomeKeyboard('admin:panel', '🔙 Back to Admin Panel')
      );
    }

    const buttons = list.map((w) => [
      Markup.button.callback(
        `#${w.id} • ${formatTaka(w.amount)} Tk • ${w.method.toUpperCase()} (${w.account_number})`,
        `admin:open_wd:${w.id}`
      ),
    ]);
    buttons.push([Markup.button.callback('🔙 Back to Admin Panel', 'admin:panel')]);

    await safeEditOrReply(
      ctx,
      `💸 <b>Pending Cashout Requests (Tap to Process)</b>`,
      Markup.inlineKeyboard(buttons)
    );
  });

  bot.action(/^admin:open_wd:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Unauthorized', { show_alert: true });
    }
    await ctx.answerCbQuery();
    const wdId = Number(ctx.match[1]);
    const wd = await db.getWithdrawalWithUser(wdId);
    if (!wd) {
      return safeEditOrReply(
        ctx,
        `❌ Cashout request not found.`,
        kb.cancelToHomeKeyboard('admin:panel', '🔙 Back to Admin Panel')
      );
    }

    await safeEditOrReply(
      ctx,
      buildAdminCashoutCard(wd, wd.users),
      Markup.inlineKeyboard([
        [
          Markup.button.callback('✅ Approve Payment', `adm:wd_paid:${wd.id}`),
          Markup.button.callback('❌ Reject & Refund', `adm:wd_reject:${wd.id}`),
        ],
        [Markup.button.callback('🔙 Back to Pending Cashouts', 'admin:list_cashouts')],
      ])
    );
  });

  // ==========================================================================
  // TEXT INPUT ROUTER (Handles Email, OTP, bKash/Nagad Number, Cashout, Admin Rate)
  // ==========================================================================

  bot.on('text', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const text = (ctx.message.text || '').trim();
    if (!text || text.startsWith('/')) return;

    const user = await db.upsertUser(ctx.from);
    const state = user.state;

    // 1. Admin submitting Transaction ID to approve Cashout payment
    if (state === 'admin_awaiting_trx_id' && user.state_sub_id && isAdmin(user.telegram_id)) {
      const wdId = Number(user.state_sub_id);
      const trxId = text.trim();

      if (trxId.length < 2 || trxId.length > 100) {
        return ctx.reply(
          `❌ Please enter a valid Transaction ID (TrxID):`,
          Markup.inlineKeyboard([
            [Markup.button.callback('❌ Cancel', `adm:cancel_trx:${wdId}`)],
          ])
        );
      }

      const wdBefore = await db.getWithdrawalWithUser(wdId);
      const res = await db.approveCashoutRequest(wdId, trxId);
      await db.setUserState(user.telegram_id, null, null);

      if (!res?.ok) {
        return ctx.reply(
          `❌ <b>Could not approve cashout:</b> ${escapeHtml(res?.error || 'Already processed')}`,
          {
            parse_mode: 'HTML',
            ...kb.cancelToHomeKeyboard('admin:panel', '🛠 Admin Panel'),
          }
        );
      }

      const methodLabel = res.method === 'bkash' ? 'bKash' : 'Nagad';

      await ctx.reply(
        (wdBefore
          ? buildAdminCashoutCard(wdBefore, wdBefore.users) + '\n\n'
          : `💸 <b>Cashout #${wdId}</b>\n\n`) +
          `✅ <b>Payment Approved!</b>\n` +
          `🧾 <b>Transaction ID:</b> <code>${escapeHtml(res.transaction_id)}</code>`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([
            [Markup.button.callback('🛠 Admin Panel', 'admin:panel')],
          ]),
        }
      );

      try {
        await ctx.telegram.sendMessage(
          res.user_id,
          `✅ <b>Cashout Payment Approved! (#${wdId})</b>\n\n` +
            `🏦 <b>Method:</b> <b>${methodLabel}</b>\n` +
            `📱 <b>Number:</b> <code>${escapeHtml(res.account_number)}</code>\n` +
            `💵 <b>Amount Sent:</b> <b>${formatTaka(res.amount)} Taka</b>\n` +
            `🧾 <b>Transaction ID (Tap to Copy):</b>\n` +
            `<code>${escapeHtml(res.transaction_id)}</code>`,
          {
            parse_mode: 'HTML',
            ...Markup.inlineKeyboard([
              [Markup.button.callback('📜 Cashout History', 'wd:history')],
              [Markup.button.callback('🏠 Main Menu', 'menu:home')],
            ]),
          }
        );
      } catch (err) {
        console.error(`Failed to message user ${res.user_id}:`, err.message);
      }
      return;
    }

    // 2. Admin changing OTP reward amount
    if (state === 'admin_awaiting_reward' && isAdmin(user.telegram_id)) {
      const val = Number(text);
      if (Number.isNaN(val) || val <= 0) {
        return ctx.reply('❌ Please send a valid positive amount in Taka (example: 900):', {
          ...kb.cancelToHomeKeyboard('admin:panel', '❌ Cancel'),
        });
      }
      await db.setSetting('otp_reward_taka', val);
      await db.setUserState(user.telegram_id, null, null);
      const stats = await db.getBotStats();
      return ctx.reply(
        `✅ <b>OTP Approval Reward Updated to ${formatTaka(val)} Taka!</b>`,
        {
          parse_mode: 'HTML',
          ...kb.adminPanelKeyboard(stats),
        }
      );
    }

    // 2. Admin changing minimum cashout amount
    if (state === 'admin_awaiting_min_wd' && isAdmin(user.telegram_id)) {
      const val = Number(text);
      if (Number.isNaN(val) || val <= 0) {
        return ctx.reply('❌ Please send a valid positive amount in Taka (example: 900):', {
          ...kb.cancelToHomeKeyboard('admin:panel', '❌ Cancel'),
        });
      }
      await db.setSetting('min_cashout_taka', val);
      await db.setUserState(user.telegram_id, null, null);
      const stats = await db.getBotStats();
      return ctx.reply(
        `✅ <b>Minimum Cashout Updated to ${formatTaka(val)} Taka!</b>`,
        {
          parse_mode: 'HTML',
          ...kb.adminPanelKeyboard(stats),
        }
      );
    }

    // 3. User submitting Email Address
    if (state === 'awaiting_email') {
      return handleEmailSubmission(ctx, user, text);
    }

    // 4. User submitting OTP Code
    if (state === 'awaiting_otp' && user.state_sub_id) {
      const otpCode = text.replace(/\s+/g, ' ').trim();
      if (otpCode.length < 3 || otpCode.length > 32 || isValidEmail(otpCode)) {
        return ctx.reply(
          `❌ That does not look like an OTP code. Please send only the OTP code you received in your mail:`,
          kb.cancelToHomeKeyboard('menu:home', '❌ Cancel')
        );
      }

      const sub = await db.getSubmissionWithUser(user.state_sub_id);
      if (!sub || sub.user_id !== user.telegram_id || sub.status !== 'otp_requested') {
        await db.setUserState(user.telegram_id, null, null);
        return ctx.reply(
          `⚠️ This OTP request is no longer active.`,
          kb.userMainMenuKeyboard(isAdmin(user.telegram_id))
        );
      }

      const updated = await db.updateSubmissionStatus(sub.id, 'otp_submitted', {
        otp_code: otpCode,
      });
      await db.setUserState(user.telegram_id, null, null);

      await ctx.reply(
        `✅ <b>OTP Sent to Admin!</b>\n\n` +
          `📧 <b>Mail:</b> <code>${escapeHtml(updated.email)}</code>\n` +
          `🔢 <b>OTP:</b> <code>${escapeHtml(otpCode)}</code>\n\n` +
          `⏳ Please wait while Admin verifies your OTP and approves your payment.`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([[Markup.button.callback('🏠 Main Menu', 'menu:home')]]),
        }
      );

      await notifyAdmins(
        ctx.telegram,
        buildAdminOtpCard(updated, user),
        kb.adminOtpActionsKeyboard(updated.id)
      );
      return;
    }

    // 5. User saving bKash or Nagad number
    if (state === 'awaiting_bkash' || state === 'awaiting_nagad') {
      const method = state === 'awaiting_bkash' ? 'bkash' : 'nagad';
      const methodLabel = method === 'bkash' ? 'bKash' : 'Nagad';
      const normalized = normalizeBdPhone(text);

      if (!normalized) {
        return ctx.reply(
          `❌ <b>Invalid ${methodLabel} Number!</b>\n\nPlease enter a valid 11-digit Bangladesh number starting with <code>01</code> (example: <code>01712345678</code>):`,
          {
            parse_mode: 'HTML',
            ...kb.cancelToHomeKeyboard('menu:payment_methods', '🔙 Back'),
          }
        );
      }

      const updatedUser = await db.savePaymentNumber(user.telegram_id, method, normalized);
      return ctx.reply(
        `✅ <b>${methodLabel} Number Saved!</b>\n\n📱 <b>${methodLabel}:</b> <code>${escapeHtml(
          normalized
        )}</code>`,
        {
          parse_mode: 'HTML',
          ...kb.paymentMethodsKeyboard(updatedUser),
        }
      );
    }

    // 6. User typing custom Cashout amount
    if (state && state.startsWith('awaiting_cashout_amount:')) {
      const method = state.split(':')[1];
      const amount = Number(text);
      const settings = await db.getSettings();

      if (Number.isNaN(amount) || amount <= 0) {
        return ctx.reply(
          `❌ Please enter a valid cashout amount in numbers (example: <code>${formatTaka(
            settings.min_cashout_taka
          )}</code>):`,
          {
            parse_mode: 'HTML',
            ...kb.cashoutAmountKeyboard(method, user.balance),
          }
        );
      }

      return processCashoutSubmission(ctx, user, method, amount);
    }

    // 7. Convenience: If user has no active state, check if they have an active OTP request
    // OR if they directly pasted an email address!
    if (isValidEmail(text)) {
      return handleEmailSubmission(ctx, user, text);
    }

    const recentSubs = await db.getUserSubmissions(user.telegram_id, 5);
    const pendingOtpSub = recentSubs.find((s) => s.status === 'otp_requested');
    if (pendingOtpSub && /^[A-Za-z0-9-]{3,16}$/.test(text)) {
      const updated = await db.updateSubmissionStatus(pendingOtpSub.id, 'otp_submitted', {
        otp_code: text,
      });
      await ctx.reply(
        `✅ <b>OTP Sent to Admin!</b>\n\n` +
          `📧 <b>Mail:</b> <code>${escapeHtml(updated.email)}</code>\n` +
          `🔢 <b>OTP:</b> <code>${escapeHtml(text)}</code>\n\n` +
          `⏳ Please wait while Admin verifies your OTP and approves your payment.`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([[Markup.button.callback('🏠 Main Menu', 'menu:home')]]),
        }
      );

      await notifyAdmins(
        ctx.telegram,
        buildAdminOtpCard(updated, user),
        kb.adminOtpActionsKeyboard(updated.id)
      );
      return;
    }

    // Default fallback: show main inline menu
    return renderHomeMenu(ctx, user);
  });

  return bot;
}

module.exports = { createBot };

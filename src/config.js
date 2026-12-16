require('dotenv').config();

function parseAdminIds(raw) {
  if (!raw) return [];
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0);
}

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
const SUPABASE_KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_KEY ||
  ''
).trim();
const ADMIN_IDS = parseAdminIds(process.env.ADMIN_IDS || process.env.ADMIN_ID || '');
const PORT = Number(process.env.PORT || 3000);
const WEBHOOK_DOMAIN = (process.env.WEBHOOK_DOMAIN || '').trim();

function validateConfig() {
  const missing = [];
  if (!BOT_TOKEN) missing.push('BOT_TOKEN');
  if (!SUPABASE_URL) missing.push('SUPABASE_URL');
  if (!SUPABASE_KEY) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (ADMIN_IDS.length === 0) missing.push('ADMIN_IDS');

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}.\n` +
        'Check your .env file locally or Railway Variables tab in production.'
    );
  }
}

function isAdmin(telegramId) {
  return ADMIN_IDS.includes(Number(telegramId));
}

module.exports = {
  BOT_TOKEN,
  SUPABASE_URL,
  SUPABASE_KEY,
  ADMIN_IDS,
  PORT,
  WEBHOOK_DOMAIN,
  validateConfig,
  isAdmin,
};

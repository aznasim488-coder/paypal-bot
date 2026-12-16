const http = require('http');
const { validateConfig, PORT, WEBHOOK_DOMAIN } = require('./config');
const { verifyDatabaseConnection } = require('./db');
const { createBot } = require('./bot');

async function main() {
  validateConfig();
  await verifyDatabaseConnection();

  const bot = createBot();
  const webhookPath = '/telegram-webhook';
  let webhookCallback = null;

  if (WEBHOOK_DOMAIN) {
    const cleanDomain = WEBHOOK_DOMAIN.replace(/\/+$/, '');
    const fullWebhookUrl = `${cleanDomain}${webhookPath}`;
    await bot.telegram.setWebhook(fullWebhookUrl);
    webhookCallback = bot.webhookCallback(webhookPath);
    console.log(`Webhook registered at ${fullWebhookUrl}`);
  } else {
    // Clear any stale webhook and run long polling
    await bot.telegram.deleteWebhook({ drop_pending_updates: false });
    bot.launch().then(() => {
      console.log('Telegram Bot started in Long Polling mode.');
    });
  }

  // Lightweight HTTP server for Railway healthchecks (and optional webhook)
  const server = http.createServer((req, res) => {
    if (webhookCallback && req.url === webhookPath && req.method === 'POST') {
      return webhookCallback(req, res);
    }

    if (req.url === '/' || req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: 'running' }));
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Healthcheck server listening on port ${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`Received ${signal}, shutting down cleanly...`);
    if (!WEBHOOK_DOMAIN) {
      try {
        bot.stop(signal);
      } catch (_) {
        // ignore if not running
      }
    }
    server.close(() => process.exit(0));
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err.message || err);
  process.exit(1);
});

# Telegram Mail & OTP Bot (Supabase + Railway)

A complete Telegram bot built with **Node.js**, **Telegraf**, and **Supabase** using **100% inline buttons**.

## Features

- **User Side (All Inline Buttons)**
  - Submit mail address via inline button (or paste directly) and immediately see live **Waiting Queue Number (`#1`, `#2`, ...)** with a **Refresh Waiting Number** button.
  - Receive instant prompt when Admin sends an OTP for account creation, and submit the OTP back to Admin.
  - Earn **900 Taka** per approved OTP (amount dynamically configurable by Admin).
  - Save & update **bKash** and **Nagad** personal numbers.
  - Request **Cashout** via bKash or Nagad (full balance button or custom amount) and view cashout history.

- **Admin Side (All Inline Buttons)**
  - Receives every submitted mail with `@username`, waiting number, **tap-to-copy** mail (`<code>mail</code>`), and 3 inline buttons:
    1. `📨 OTP Send`
    2. `⏳ Add Failed Check Later`
    3. `⚠️ Already Have`
  - When user sends OTP, Admin receives `@username`, **tap-to-copy** mail, **tap-to-copy** OTP, and 2 inline buttons:
    1. `✅ Approve Payment` (atomically credits reward to user's balance)
    2. `🔄 Need OTP Again` (asks user for a fresh OTP)
  - Full **Admin Panel** (`/admin` or `🛠 Admin Panel` inline button):
    - Change OTP Approval Reward Amount (default `900` Taka)
    - Change Minimum Cashout Amount (default `900` Taka)
    - Browse & process Waiting Queue, Check Later list, and Pending bKash/Nagad Cashouts (`Approve Paid` / `Reject & Refund`).

---

## 1. Supabase Setup

1. Create a new project on [Supabase](https://supabase.com).
2. Open **SQL Editor** -> **New Query**.
3. Copy and paste the entire contents of [`supabase/schema.sql`](./supabase/schema.sql) and click **Run**.
4. Go to **Project Settings** -> **API** and copy:
   - **Project URL** (`SUPABASE_URL`)
   - **`service_role` secret key** (`SUPABASE_SERVICE_ROLE_KEY`)

---

## 2. Telegram Bot Setup

1. Message [@BotFather](https://t.me/BotFather) -> `/newbot` -> copy your **`BOT_TOKEN`**.
2. Message [@userinfobot](https://t.me/userinfobot) -> copy your numeric Telegram ID for **`ADMIN_IDS`** (supports multiple admins separated by commas, e.g. `123456789,987654321`).

---

## 3. Push to GitHub & Deploy on Railway

1. Initialize Git and push to a new GitHub repository:
   ```bash
   git init
   git add .
   git commit -m "Initial Telegram Mail & OTP Bot"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
   git push -u origin main
   ```
2. Go to [Railway](https://railway.com) -> **New Project** -> **Deploy from GitHub repo** -> select your repository.
3. Open the service **Variables** tab in Railway and add:
   - `BOT_TOKEN`
   - `ADMIN_IDS`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
4. Railway will automatically build and start the bot using [`railway.json`](./railway.json) and monitor `/health`.

---

## 4. Run Locally (Optional)

```bash
cp .env.example .env
# Fill in your values in .env
npm install
npm start
```

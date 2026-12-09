# pichcafe12
# PICH CAFE: customer accounts

Customers can now create an account with their phone number and a password. Their name, phone and address are saved on the server, so checkout is filled in on any phone.

You have three files:

- `index.html` is the website.
- `telegram-worker.js` is the worker. It sends orders to Telegram and keeps the accounts.
- This file has the steps.

You already have a worker, your bot settings (`BOT_TOKEN`, `CHAT_ID`, `ALLOWED_ORIGIN`) and the page address in `ORDER_ENDPOINT`. You only need to add storage and replace two files.

## 1. Make the storage (Cloudflare KV, free)

1. In the Cloudflare dashboard, find **KV** (it is under Storage and databases, and the menu name may differ a little).
2. Click **Create a namespace** and name it `pich-cafe-users`.

## 2. Connect the storage to your worker

1. Open your worker, then **Settings**, then **Bindings**, then **Add**.
2. Choose **KV namespace**.
3. Variable name: `USERS` (exactly this, capital letters).
4. KV namespace: choose `pich-cafe-users`. Save.

## 3. Replace the worker code

1. Open your worker and click **Edit code**.
2. Press Ctrl+A, delete everything, and paste all of the new `telegram-worker.js`.
3. Click **Deploy**.

Your `BOT_TOKEN`, `CHAT_ID` and `ALLOWED_ORIGIN` settings stay as they are.

## 4. Upload the new website file

Upload the new `index.html` to your hosting, the same way as before.

## 5. Test

1. Open your website and tap **Sign in**, then **New here? Create an account**.
2. Enter a name, phone number and password (at least 6 characters). The header shows "Hi" and your name.
3. Open the site on another phone, sign in with the same number and password, and check that your name and address are filled in at checkout.
4. In Cloudflare, open your KV namespace. You will see entries starting with `user:` and `sess:`.

## Good to know

- **Passwords are protected.** The worker stores a scrambled copy of each password, so nobody, including you, can read it.
- **Forgot password:** there is no reset. Open the KV namespace, delete that customer's `user:` entry, and they can create the account again.
- **Delete a customer:** delete their `user:` entry in KV.
- **Wrong passwords:** after 5 wrong tries, that phone number is locked for 15 minutes.
- **Customer data:** you now hold customers' names, phones and addresses. Keep your Cloudflare login safe and delete data you no longer need.
- **Orders still work** if you skip the KV steps. Accounts then show "Accounts are not set up yet."
- **Phone numbers:** `012 345 678` and `+855 12 345 678` are the same account.
- I could not run this on your Cloudflare account. I tested the worker with a mock store and the page with a mock server. Please test as in step 5.

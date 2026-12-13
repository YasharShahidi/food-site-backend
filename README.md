# Flame & Craft order service

This service adds a private restaurant order dashboard to the standalone `Food-Site.html` and serves it from the backend origin. Customer orders and contact details are saved in SQLite on the server. The customer account page is at `/account`; the admin page is at `/admin`, where order data and order-status changes are available only to a signed-in manager.

## Requirements

- Node.js 20 or newer
- A server that can keep the SQLite data directory on persistent storage
- HTTPS in production

## First-time setup

1. Keep `Food-Site.html` inside `food-site-backend` (this is preferred). For backward compatibility, the service will also accept it beside the backend directory.
2. In this directory, install dependencies with `npm install`.
3. Copy `.env.example` to `.env`. Use a long, random `SESSION_SECRET`; set `ADMIN_USERNAME` to a private username.
4. Generate a bcrypt hash for the manager password with `npm run create-admin-hash`. The password must be at least 12 characters. Put the printed `ADMIN_PASSWORD_HASH` into `.env`; do not store or commit the plain password.
5. Generate an encryption key with `npm run create-encryption-key` and put `DATA_ENCRYPTION_KEY` into `.env`. Keep this key outside the database and back it up securely; losing it makes stored customer details unreadable.
6. Set `NODE_ENV=production`, `HOST=127.0.0.1` when using a reverse proxy, and configure HTTPS termination at that proxy. If the proxy is trusted and terminates TLS, set `TRUST_PROXY=1`.
7. Start the service with `npm start`. Open the site and `/admin` through the same HTTPS origin.

## Local development

Run `npm start` from this directory and open the `http://127.0.0.1:3000` URL printed by the server (or the configured host and port). Use `/account` to register or sign in and manage profile details, saved delivery addresses, order history, loyalty points, and a referral code. Registration signs the customer in; later visits restore the account from its secure cookie, while signed-out customers can sign in with their email and password. Use `/admin` for the manager dashboard. Do not double-click `Food-Site.html` or open it with a `file://` URL: browsers do not send its `/api/orders` request to this backend, so checkout cannot work that way. If the port is already in use, stop the other local service or set a different `PORT` before starting this backend, then use the URL printed in the terminal.

The process refuses to start without a valid admin username, bcrypt password hash, and session secret. Set `DATA_DIR` to a persistent, access-restricted directory for `orders.sqlite` (orders and sessions). Back up that directory securely and limit filesystem access to the service account. Never serve the `.data` directory as public static files.

## Ordering and delivery

Checkout collects a customer's name, phone number, and delivery address. The server validates products, customizations, quantities, promotions, and prices instead of trusting client-submitted totals. Orders begin as **در انتظار تأیید**. The manager can move each order to preparation, send it to the courier, or cancel it; delivery is completed by the simulated trip.

When the manager selects **ارسال به پیک**, a shared delivery simulation starts. The admin dashboard and signed-in customer's account refresh the same server-backed route every second, and the order is marked delivered automatically when the simulated rider reaches its destination. The map uses a fixed restaurant point and one of several fictional delivery points; its rider position is simulated and is not GPS, a real address lookup, or a courier integration. The default trip lasts 60 seconds; `DELIVERY_SIMULATION_DURATION_MS` can be set from 1,000 to 300,000 milliseconds for local demonstrations. This service does not process card payments, send SMS messages, or contact a courier.

## Security notes

- `/api/admin/*` endpoints require an authenticated session. Status changes also require a session-bound CSRF token.
- Admin sessions are stored in SQLite, use `HttpOnly` and `SameSite=Strict` cookies, and use `Secure` cookies in production.
- Customer sessions use random, server-validated tokens stored only as SHA-256 hashes, with `HttpOnly`, `SameSite=Lax`, and production `Secure` cookies. Customer passwords are stored as bcrypt hashes.
- Login and order submission are rate-limited. Passwords are verified using bcrypt; no password is embedded in the web page.
- Keep the app behind HTTPS. Do not expose the SQLite files or `.env`, and do not use the development server as a public internet-facing deployment.
- Customer names, phone numbers, and delivery addresses are encrypted at rest with AES-256-GCM. Order records still include personal data. Set a retention and deletion policy appropriate to local privacy laws; this starter keeps records until an authorized operator removes them from the database.
- The current order prices intentionally match the sample menu in `Food-Site.html`; update the server's product catalog when the public menu prices change.

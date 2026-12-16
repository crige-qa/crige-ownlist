# Ownlist

## Packaged for Crige

This is [pfstr/ownlist](https://github.com/pfstr/ownlist) (MIT, © Rafael Pfister), packaged as a Crige
Marketplace app from upstream commit `5bd1618661c2851d38d36984bcbedde419212207`. The licence is
unchanged: see [LICENSE](LICENSE). What changed:

- **No cron.** "Send to everyone" queues one row per subscriber; the admin page then sends the queue
  in batches of 50 through Resend. Close the page and press "Continue sending" later if you like.
- **Sending is built in** with your own [Resend](https://resend.com) API key, saved on the admin page.
- **Sign in with Crige** replaces `ADMIN_TOKEN` for `/admin` and `/api/admin/*`.
- **Public paths.** `crige.json` lets anonymous visitors reach only `/subscribe`, `/embed`,
  `/api/subscribe`, `/confirm` and `/unsubscribe`. Everything else needs a Crige sign-in.
- **The sign-up page moved** from `/` to `/subscribe`, so share `<origin>/subscribe`. `/` redirects
  to `/admin` when you are signed in, otherwise to `/subscribe`.
- **Settings live in the database** and are edited on the admin page. Double opt-in is on by default.
- **Removed:** RSS auto-send and Turnstile. A hidden honeypot field and a limit of 10 sign-ups per
  hour per network address (stored only as a salted hash) protect the public form.
- **Added:** `/api/health`, `crige.json`, `wrangler.jsonc`, tests. Names are now escaped in emails.

## Setting up

On the admin page (`/admin`), under Settings:

1. **Resend API key.** Verify your sending domain in Resend first (SPF and DKIM records).
2. **From email** on that domain, and a **from name**.
3. **Postal address.** Required before your first campaign; it is shown in every footer.
4. Optional: privacy policy link, new-subscriber notification address, double opt-in, credit line.

With double opt-in on (the default), visitors cannot sign up until the key and from email are saved.

## Pages

| Path | Who | What |
| --- | --- | --- |
| `/subscribe` | public | Sign-up page (share `<origin>/subscribe`) |
| `/` | signed in with Crige | Redirects to `/admin` (without a sign-in, on local dev: to `/subscribe`) |
| `/embed` | public | Form for an iframe on your own site |
| `POST /api/subscribe` | public | Sign up (`email`, optional `name`) |
| `/confirm` | public | Confirmation link |
| `/unsubscribe` | public | Unsubscribe page and one-click endpoint |
| `/api/health` | no check in the app; not a public path in `crige.json` | Health check |
| `/admin`, `/api/admin/*` | signed in with Crige | Write, send, export CSV, settings |

## Good to know

- Resend has its own daily and monthly limits. If one is reached, sending pauses and nothing is lost.
- Extra sign-up fields can be added in [`src/fields.ts`](src/fields.ts).
- Anti-spam and privacy duties (honest subject lines, consent, erasure requests) are still yours.
  This is not legal advice.

## Development

```
npm install
npm test          # sign-in, public page and sending tests
npm run check     # type check and dry-run bundle
npm run dev       # local database and server
```

The admin needs `CRIGE_APP_ID` and a Crige identity. For local work only, `--var DEV_LOCAL_JWKS:<jwks json>`
accepts tokens from your own key, and only for requests to `127.0.0.1` or `localhost`.

## License

[MIT](LICENSE) — © Rafael Pfister, [rafaelpfister.ch](https://rafaelpfister.ch).

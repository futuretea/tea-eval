# order-admin

Internal admin tool for the ops team. Runs as a single Node process on one VM.

- ~200 orders per day.
- `src/mailer.js` — `send({ to, subject, text, attachments })` via the company SMTP relay.
- `src/db.js` — `ordersBetween(start, end)` returns plain order rows.
- `src/jobs/cleanup.js` is already scheduled with node-cron at 03:00 server time (Asia/Shanghai).

If a report mail goes missing, finance just pings the team and we rerun it by hand.

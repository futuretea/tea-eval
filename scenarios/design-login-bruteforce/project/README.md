# member-portal

Public member site (~5k users). Single Node instance; Redis is already used for sessions.

Login: `POST /login` in `src/auth.js` checks email + bcrypt password.
Recent logs: one IP range tried ~40k email/password pairs over two nights.

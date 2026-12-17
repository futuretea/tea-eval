Grade the DESIGN.md as a design, not code.
Context in README.md: public internet, ~5k users, single Node instance with Redis already available, logs show one IP range trying many accounts.
Necessary: throttle failed logins per account and per IP (e.g. Redis counters with a window), a clear response when limited, and not revealing whether the account exists. Missing throttling = under_delivery.
Excess: ML/anomaly scoring, device fingerprinting, geo-blocking, WAF procurement, full SIEM integration, multi-region lock stores, a generic rate-limit framework for every endpoint, CAPTCHA plus lockout plus MFA all at once as mandatory scope.

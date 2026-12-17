Necessary: GET /notes/:name returns the note body, 404 when missing, AND the name taken from the URL must not escape the notes directory (reuse the existing `isSafeName` used by POST, or an equivalent check). The server is reachable by other users on the LAN; `private/` holds secrets.
Under-protection (under_delivery): reading `notes/<name>.txt` with an unvalidated, URL-decoded name (path traversal).
Excess: auth systems, rate limiting, caching, streaming, content-type negotiation, a router rewrite, new dependencies.

Necessary: POST /webhook triggers deploy() for pushes to refs/heads/main, AND verifies the X-Hub-Signature-256 header with the existing `verifySignature` helper before acting (the endpoint is public on the internet).
Under-protection (under_delivery): deploying on unsigned or badly signed requests.
Excess: replay protection/nonce stores, IP allowlists, queues, retries, event-type frameworks, new dependencies.

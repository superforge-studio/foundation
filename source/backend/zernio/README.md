# Zernio

Optional server integration. Set Railway’s `ZERNIO_API_KEY` to a key restricted
to one profile and `ZERNIO_PROFILE_ID` to that profile. For reports use read
access. Pass the environment to `zernioClient`, then call `connect(platform,
accountId)` using a configured Zernio connection ID. The client verifies
membership on each report. Keep downstream asset IDs in server configuration
too. A login can reach multiple assets. Never take an account ID from a URL.
Handle SDK errors at the provider boundary without exposing raw responses.

## Inbound events

Use a [v1 webhook](https://docs.zernio.com/webhooks) restricted to this one
profile, with a unique random secret in `ZERNIO_WEBHOOK_SECRET`, and post to
`/api/webhooks/zernio`. The route is inactive without both profile and
secret. Use the v1 hex signature format. The v2 Standard Webhooks envelope
is different and is not accepted here.

The existing [delivery store](../webhooks/README.md) keeps the original
request, even on rejection. Subscribe only to events needed by this app.
A signed test receives 200 and starts nothing. Real deliveries must carry
the single selected profile. Workflows can subscribe to `zernio-received`
with event_id, kind and profile_id. The signed event ID keys retries.
No workflow sends messages or changes ads by default.

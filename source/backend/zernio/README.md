# Zernio

Optional server integration, on [Zernio's API v2](https://docs.zernio.com/v2)
only. Set Railway’s `ZERNIO_API_KEY` to a key restricted to one profile and
`ZERNIO_PROFILE_ID` to that profile. For reports use read access. Until both
are set, `zernioClient` answers null and nothing calls Zernio.

Pass the environment to `zernioClient`, then call `connect(platform,
accountId)` using a configured Zernio connection ID. It checks that the
connection belongs to the profile and is connected, enabled and not waiting
for a reconnection, then answers `sdk`, the SDK's v2 client (`zernio.v2` in
Zernio's docs, so `sdk.metrics.queryMetaAds(…)`), and `account`, whose the
connection is on the platform: its `username`, `displayName` and
`profileUrl`, any of which can be null. A profile can hold more than one
business's accounts, so a report checks these against its own configuration
before it shows anything. `account.requestedScopeAreas` is the permission
areas asked for as it was connected, null for all of them.

`connect` throws `ConnectionUnavailable` when nothing this profile can use
has the ID, which reconnecting in Zernio or the right ID fixes. The SDK's
methods answer the response body itself and throw `ZernioV2Error`, with
`status`, `code` and `retryable`. `client.ts` exports both, so a report can
say which it was without a word of Zernio's own answer. Handle them at the
provider boundary without exposing raw responses.

A login can reach multiple assets, and nothing here picks one by default:
keep downstream asset IDs in server configuration too, send them on each
call, and check them in its answer. Never take an account ID from a URL. An
ads login with several ad accounts is one connection per ad account in v2,
each with its own ID, so configure the one for the ad account you read.

A list answers `data` and `pagination`. `collectPages` follows its
`nextCursor` while `hasMore`, and throws rather than answer part of a list.

## Inbound events

Zernio posts to `/api/webhooks/zernio`. The route is inactive without both
`ZERNIO_PROFILE_ID` and `ZERNIO_WEBHOOK_SECRET`. To turn it on, the owner or
an admin of the Zernio workspace:

1. Creates a **v2** webhook
   ([`POST /v2/webhooks`](https://docs.zernio.com/v2/webhooks/create-webhook))
   for that address, with `profileIds` set to this one profile and only the
   events this app needs, and leaves `secret` out so Zernio makes one.
2. Sets `ZERNIO_WEBHOOK_SECRET` to that secret, which starts `whsec_`. Any
   other text is refused with 503, `unconfigured`.
3. Sends it a test. A signed test, or a sample event marked `test`, receives
   200 and starts nothing.

A v1 webhook can't be changed into a v2 one, and its deliveries are refused.

Each delivery is checked as [Standard Webhooks](https://www.standardwebhooks.com)
says (`webhooks/standard.ts`): its signature, over its ID, its time and its
body, and a time within five minutes. The existing
[delivery store](../webhooks/README.md) keeps the original request, even on
rejection, by the event ID.

Workflows can subscribe to `zernio-received`, with `event_id`, `kind` (such
as `message.received`), `profile_id` and `account_id`. The signed event ID
keys retries. No workflow sends messages or changes ads by default.

### Whose event it is

A v2 event has no list of the profiles it belongs to, as v1's had. Some
name a profile on their object (accounts, posts, ads), many only an account
(messages, reviews, leads), and some neither. So:

- One that names **another profile** is refused.
- One that names **this profile** has it in `profile_id`. A post's is the
  post's own: it doesn't vouch for every account the post went to.
- One that names **no profile** has a null `profile_id`. The webhook's own
  `profileIds` is then all that kept other businesses' events out, so a
  workflow calls `ownsAccount(account_id)` in a step of its own before it
  acts on it, and does nothing when that's false or `account_id` is null
  too, unless it can tell some other way.

An event over about 10 KB comes with `dataTruncated: true` and only the IDs
of its object: read the rest from Zernio.

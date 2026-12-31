# SALLAM Webhook Test Receiver

An isolated Cloudflare Worker used only to verify SALLAM Bot API webhook delivery. It does not modify the production SALLAM API Worker, database, bot settings, or update queue until an operator explicitly calls `setWebhook`.

## Security and delivery behavior

- Accepts only `POST /` and a small `GET /health` health check.
- Requires `SALLAM_WEBHOOK_SECRET` as a Cloudflare Worker secret; no secret belongs in Git.
- Verifies `X-Sallam-Signature` against the exact raw request bytes before parsing JSON.
- Implements SALLAM's documented signature scheme: SHA-256 of the original secret, lowercase hex digest encoded as UTF-8 for the HMAC-SHA256 key, then HMAC-SHA256 of the raw body.
- Checks `X-Sallam-Bot-Id` and numeric `X-Sallam-Update-Id`.
- Logs only bot ID, update ID, and update type. It never logs message text or the request body.
- Returns HTTP 204 only after signature and payload validation. A 2xx response acknowledges the update and removes it from the SALLAM queue.
- Delivery is at-least-once. Duplicate log entries with the same bot ID and update ID can occur after retries; this test receiver is intended for controlled verification, not production business processing.

## Deploy manually to your Cloudflare account

Run these commands from the repository root. This creates a separate Worker named `sallam-webhook-test-receiver`; it does not deploy or change the existing `sallam-api` Worker.

```powershell
npx wrangler deploy --config tools/sallam-webhook-test/wrangler.jsonc
```

Cloudflare prints a public URL similar to:

```text
https://sallam-webhook-test-receiver.<your-workers-subdomain>.workers.dev
```

Check that URL:

```powershell
Invoke-RestMethod -Uri "https://sallam-webhook-test-receiver.<your-workers-subdomain>.workers.dev/health" -Method Get
```

## Create and configure the shared secret

Keep the same PowerShell window open for the following steps. Generate a random 32-byte secret locally; do not send it in chat or commit it.

```powershell
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 32
$rng.GetBytes($bytes)
$rng.Dispose()
$secret = [BitConverter]::ToString($bytes).Replace("-", "").ToLowerInvariant()
Set-Clipboard -Value $secret
```

Set the Cloudflare Worker secret. Wrangler prompts for its value; paste the clipboard value when prompted:

```powershell
npx wrangler secret put SALLAM_WEBHOOK_SECRET --config tools/sallam-webhook-test/wrangler.jsonc
```

Then configure the SALLAM bot using the same local `$secret` value and the deployed Worker URL. Replace the URL with the exact URL printed by Wrangler:

```powershell
$webhookUrl = "https://sallam-webhook-test-receiver.<your-workers-subdomain>.workers.dev/"
$body = @{
    url = $webhookUrl
    secret_token = $secret
    drop_pending_updates = $false
} | ConvertTo-Json -Depth 10 -Compress

$utf8 = [System.Text.Encoding]::UTF8.GetBytes($body)

Invoke-RestMethod `
    -Uri "$base/setWebhook" `
    -Headers $headers `
    -Method Post `
    -ContentType "application/json; charset=utf-8" `
    -Body $utf8 |
    ConvertTo-Json -Depth 15
```

**Important:** SALLAM's `setWebhook` will immediately start delivering any pending updates to this receiver. With `drop_pending_updates = $false`, events are not discarded; they are delivered and then acknowledged by the receiver. Check the pending queue before enabling it and only proceed if delivery of those pending events to this test receiver is intended.

## Verify delivery

1. Call `getWebhookInfo` and confirm the URL is set.
2. Send a new test message to the bot from the test account.
3. Open Cloudflare Dashboard → Workers & Pages → `sallam-webhook-test-receiver` → Logs / Observability.
4. Confirm a `sallam_webhook_received` log with the expected bot ID, update ID, and update type.
5. Call `getWebhookInfo` again. A successful 2xx delivery should leave no delivery error; pending count should decrease as events are acknowledged.

To return to Polling without discarding queued updates:

```powershell
$body = @{ drop_pending_updates = $false } | ConvertTo-Json -Compress
$utf8 = [System.Text.Encoding]::UTF8.GetBytes($body)
Invoke-RestMethod -Uri "$base/deleteWebhook" -Headers $headers -Method Post -ContentType "application/json; charset=utf-8" -Body $utf8 | ConvertTo-Json -Depth 10
```

Then verify `getWebhookInfo` reports an empty URL before using `getUpdates`.

## Cleanup

After testing, remove the webhook with `deleteWebhook` as above. The test Worker and its secret can then be deleted from Cloudflare if no longer needed. Do not delete or rotate the production bot API token as part of this test.

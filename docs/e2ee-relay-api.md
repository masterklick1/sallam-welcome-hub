# SALLAM E2EE relay API — protocol v1

This is the authenticated server-side transport contract for the isolated E2EE client work. It stores public device key material and opaque ciphertext only. It does **not** replace the existing plaintext /api/v1/messages or WebSocket send_message path.

All routes below require the current SALLAM bearer access token. The server derives the user, session, and device IDs from that authenticated session; clients cannot choose a sender device.

## 1. Register this device's public keys

POST /api/v1/e2ee/devices/keys

```json
{
  "protocolVersion": 1,
  "registrationId": 1234,
  "protocolDeviceId": 2,
  "publicBundle": {
    "deviceId": 2,
    "registrationId": 1234,
    "identity": {},
    "ecSignedPreKey": {},
    "kemLastResortPreKey": {}
  },
  "oneTimePreKeys": [
    { "keyId": 1, "publicKey": "base64-public-key-bytes" }
  ]
}
```

The numeric protocol device ID must be stable for this installation and unique within the SALLAM account; the server checks that it matches the ID inside the public bundle. Only public material is accepted. Fields containing private keys, secrets, seeds, or refresh tokens are rejected. Up to 100 one-time prekeys can be uploaded per request, with at most 2,000 unused keys retained per device. Duplicate device/key IDs are ignored, so clients should use monotonically increasing key IDs.

## 2. Get active conversation device bundles

POST /api/v1/e2ee/conversations/{conversationId}/bundles

Returns key bundles only for active devices whose users are current members of the conversation, excluding the requesting device. Direct conversations are denied if either user has blocked the other.

Each available one-time prekey is claimed with a conditional database update. A successful claim is never returned to another requester. If a device has no remaining one-time prekey, oneTimePreKey is null.

## 3. Submit encrypted envelopes

POST /api/v1/e2ee/conversations/{conversationId}/envelopes

```json
{
  "clientEnvelopeId": "stable-client-generated-id",
  "protocolVersion": 1,
  "envelopes": [
    {
      "recipientDeviceId": "00000000-0000-4000-8000-0000000000b2",
      "ciphertext": "base64-encoded-ciphertext"
    }
  ]
}
```

The sender supplies one ciphertext for each active recipient device, including the sender's other linked devices where appropriate. The server verifies every target device belongs to an active member of the conversation. Unknown fields such as text are rejected; the relay never accepts plaintext alongside the ciphertext.

Envelopes are idempotent per sender device, conversation, client envelope ID, and recipient device. They are retained for at most 30 days.

## 4. Offline delivery and acknowledgement

- GET /api/v1/e2ee/envelopes/pending — returns up to 100 unacknowledged envelopes for the authenticated device.
- POST /api/v1/e2ee/envelopes/ack with {"envelopeIds":["..."]} — acknowledges only IDs addressed to the authenticated device.

Live delivery is sent through the existing Durable Object gateway and filtered by the target device ID. Polling remains the recovery path when a device was offline or its socket was not connected.

## Device revocation

Revoking a device marks its key bundle unavailable, deletes its one-time prekeys, removes queued envelopes involving that device, and closes its realtime sockets through the existing device-revocation flow.

## Current boundary

The relay API is a backend foundation. The app's ordinary chat send/history path is still plaintext and is not routed through these endpoints. Client-side encryption, SDK relay adapter mapping, secure chat history, attachments, and a staged per-conversation rollout remain separate work. Do not advertise SALLAM as end-to-end encrypted until those pieces and real-device tests pass.

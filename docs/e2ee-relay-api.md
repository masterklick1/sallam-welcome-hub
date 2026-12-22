# SALLAM E2EE relay API — protocol v1

This is the authenticated server-side transport contract for the isolated E2EE client work. It stores public device key material and opaque ciphertext only. It does **not** replace the existing plaintext /api/v1/messages or WebSocket send_message path.

All routes below require the current SALLAM bearer access token. The server derives the user, session, and device IDs from that authenticated session; clients cannot choose a sender device.

## 1. Obtain the server-assigned protocol device slot

POST /api/v1/e2ee/devices/slot

The server allocates and persists the numeric Signal-protocol device slot for the authenticated SALLAM device. It is stable for that device and unique within the account. Slots are allocated from 1 through 5, matching the SDK's primary-plus-four-linked-device limit. Clients must never choose or guess this ID; the SDK needs it before creating the local protocol client.

## 2. Register this device's public keys

POST /api/v1/e2ee/devices/keys

```json
{
  "protocolVersion": 1,
  "registrationId": 1234,
  "publicBundle": {
    "deviceId": 2,
    "registrationId": 1234,
    "identity": {},
    "ecSignedPreKey": {},
    "kemLastResortPreKey": {}
  },
  "oneTimePreKeys": [
    { "type": "EC", "keyId": 1, "publicKey": "base64-32-byte-public-key" },
    { "type": "KEM", "keyId": 1, "publicKey": "base64-kem-public-key", "signature": "base64-signature" }
  ]
}
```

The server checks that the SDK's deviceId inside the public bundle matches the slot assigned to the authenticated device. Only public material is accepted. Fields containing private keys, secrets, seeds, or refresh tokens are rejected. Up to 100 EC and 100 KEM one-time prekeys can be uploaded per request and retained per device. EC keys are 32 bytes; KEM keys and their signatures are validated separately. Duplicate device/key IDs are ignored, so clients should use monotonically increasing key IDs.

## 3. Get active conversation device bundles

POST /api/v1/e2ee/conversations/{conversationId}/bundles with an empty JSON object returns active device bundles without consuming one-time prekeys. The response includes the server-assigned protocolDeviceId needed to construct each SDK ProtocolAddress.

To claim keys only for devices that do not already have a local session, send {"claimPrekeys":true,"deviceIds":["device-uuid", "..."]}. The server rechecks membership and active sessions. An EC and a KEM one-time prekey are each claimed with conditional database updates. A successful claim is never returned to another requester. The response exposes ecOneTimePreKey and kemOneTimePreKey separately; either may be null when that key inventory is exhausted, allowing the protocol's signed/last-resort fallback.

## 4. Submit encrypted envelopes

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

## 5. Offline delivery and acknowledgement

- GET /api/v1/e2ee/envelopes/pending — returns up to 100 unacknowledged envelopes for the authenticated device.
- POST /api/v1/e2ee/envelopes/ack with {"envelopeIds":["..."]} — acknowledges only IDs addressed to the authenticated device.

Live delivery is sent through the existing Durable Object gateway and filtered by the target device ID. Each envelope includes the sender's server-assigned protocol device slot, so the receiver can reconstruct the protocol address even if the sender device is later revoked. Polling remains the recovery path when a device was offline or its socket was not connected.

## Device revocation

Revoking a device marks its key bundle unavailable, deletes its one-time prekeys, removes queued envelopes involving that device, and closes its realtime sockets through the existing device-revocation flow.

## Current boundary

The relay API is a backend foundation. The app's ordinary chat send/history path is still plaintext and is not routed through these endpoints. Client-side encryption, SDK relay adapter mapping, secure chat history, attachments, and a staged per-conversation rollout remain separate work. Do not advertise SALLAM as end-to-end encrypted until those pieces and real-device tests pass.

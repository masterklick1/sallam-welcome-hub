# SALLAM import
- [x] Preserve all supplied source files, screens, styles and assets.
- [x] Mount existing client in Lovable without old service connections.
- [x] Verify type-check, production build and preview; do not publish.

# SALLAM GO: look, search and languages
- [x] Name SALLAM GO everywhere instead of «Ласточка».
- [x] One search field at the top of the chat list + round "new chat" button.
- [x] Glass style on the main screens.
- [x] Language switch on sign-in: Russian, English, Uzbek, Kazakh, Tajik.
- [x] Translate Settings, group settings and bots screens into all five languages.
- [x] Server errors and "last seen" shown in the chosen language.

# SALLAM GO: approved plan (2026-12-20), one stage at a time, owner confirms each
- [x] Stage 1. Finish translation.
- [x] Database changes apply automatically on deploy (run 48 green: tables added, 3 users / 92 messages / 9 chats unchanged).
- [x] Stage 2. Live chat: typing/online, voice, swipe reply, menu, reactions, delete for me.
- [ ] Stage 3. Privacy and protection.
  - [x] Server (tested, 117 tests + rehearsal on a real Postgres copy): who sees online (everyone/contacts/nobody), who can write first, block list, end all other sessions, change password, new-device email in 5 languages, disappearing messages (24 h / 7 d) with timed erasing, migration 20261221000100 (adds columns only).
  - [x] Client groundwork: texts in 5 languages and API calls in `sallam/src/lib/sallam-api.ts`.
  - [ ] Confirm the deploy run for this commit is green (migration + Worker).
  - [ ] Settings → Privacy screen: replace the three local-only switches with the real choices and the block list.
  - [ ] Settings → Security: real "change password" (changeSallamPassword), remove the fake 2FA switch; "Save profile" through updateMySallamProfile.
  - [ ] Settings → Devices: "End all other sessions" button.
  - [ ] Chat: menu with block/unblock and disappearing timer; "last seen recently" when hidden; hide expired messages on the device; handle `conversation_updated`.
  - [ ] Passcode lock (4 digits, lock on hide / 1 / 5 minutes) — device only.
  - [ ] "Who can add me to groups" waits for group chats on the server.
- [ ] Stage 4. What makes SALLAM GO different: secret end-to-end chats, hidden chats, one-tap translation, no-forward chats (agree each item first).
- [ ] Stage 5. Comfort: browser notifications, install as app, folders/archive/mute, search inside a chat.

# Project monitoring — 2026-12-24
- [x] Preserve shared forwarded files when disappearing messages expire; regression tests.
- [x] Open cached chats only through SALLAM after inbox resolution; browser and regression checks.
- [x] Verify checks (164 server tests, 15 client tests, browser with mocked API, type checks); no publication or Worker deployment.

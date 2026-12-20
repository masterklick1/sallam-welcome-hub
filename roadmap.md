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
- [ ] Database changes apply automatically on deploy: script rehearsed on a copy with data (tables added, data unchanged). First real run waits on the owner fixing the GitHub secret SALLAM_DATABASE_URL (run 46 failed: value is not a postgres:// address); then confirm the run is green.
- [ ] Stage 2. Live chat.
  - [x] Instant typing and online over the socket.
  - [x] Voice messages (hold or tap to record, waveform, 1x/1.5x/2x).
  - [x] Swipe right to reply; message menu in real chats (reply, edit own text, delete own for everyone).
  - [x] Reactions seen by both sides (built and checked with a stand-in server; live once the deploy passes).
  - [x] Delete "for me" (same).
  - [ ] Check reactions and "delete for me" on the live server after the first green deploy.
- [ ] Stage 3. Privacy and protection: who sees online, who can write first, block list, end all other sessions, PIN lock, disappearing messages, new-device email.
- [ ] Stage 4. What makes SALLAM GO different: secret end-to-end chats, hidden chats, one-tap translation, no-forward chats (agree each item first).
- [ ] Stage 5. Comfort: browser notifications, install as app, folders/archive/mute, search inside a chat.
- [ ] Known gap: "Save profile" and "Change password" in Settings still call the disabled old service; connect them to the SALLAM API (stage 3).

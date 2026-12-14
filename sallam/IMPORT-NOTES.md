# SALLAM import into Lovable

The archive's client is preserved in this directory, including all screens, components, stores, types, original entry points, configuration and images. The active host is the existing Lovable TanStack runtime; it mounts the original App through a browser-only lazy boundary. No screens were replaced with template screens.

Only two original source lines changed: the callback refs in EmailVerification and SmsVerification now return void, as required by React 19. Original structure and behavior are otherwise retained. Original lockfile and ignore rules are not copied over platform-managed files; dependencies are installed with Bun in the host.

The original Tailwind v3 stylesheet is compiled separately to public/sallam.css, without redesign or conversion to v4. Legacy Tinode, bot gateway and registration availability requests are disabled by scripts/sallam-adapter.ts at compilation. Login shows an explicit service-not-connected message rather than sending credentials. No accounts or messages have been migrated. No new backend was created, Lovable Cloud was not enabled, and nothing was published.

The UI still contains the source's Lastochka branding and historical informational copy intentionally: preserving the screens does not verify the hosting, licensing or privacy claims in that copy. New SALLAM API, authentication, messaging, uploads and bot services remain a future separate task, with Cloudflare and Prisma Postgres as the requested architecture.

Verification commands from the project root:
- bun run type-check (host and imported client)
- bun run test --maxWorkers=2
- bun run build

The preview was checked in Chromium at desktop and mobile sizes: original login, original registration, and blocked login with no old-host requests or browser runtime errors.

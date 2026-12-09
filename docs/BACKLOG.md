# GlassDesk Engineering Backlog (Stage 1: Backlog)

## P0 — Launch Blockers (Completed)
- [x] Firebase Google Authentication (`signInWithPopup`) with verified-email write enforcement
- [x] Hardened Firestore security rules across all 6 collections (`/users`, `/devices`, `/sessions`, `/sessions/*/candidates`, `/transfers`, `/errorLogs`)
- [x] WebRTC live screen streaming + bidirectional control DataChannel + 48KB chunked P2P file push/pull
- [x] Glassmorphic RTL responsive UI for Android mobile & Windows desktop
- [x] Sliding-window Rate Limiter & Idempotency Guards on auth, session join, hosting, and file transfers
- [x] Sanitized user-facing errors + Observability error logging (`/errorLogs`)
- [x] Cryptographic SHA-256 JSON Backup Export, Integrity Verification, Dry-Run, and Restore
- [x] Capacitor Android APK config + Kotlin `MediaProjection`/`AccessibilityService` native plugin
- [x] Electron Windows EXE config + `desktopCapturer` & path-confined file saver

## P1 — Post-Launch High Priority
- [ ] Configure dedicated TURN relay server (coturn / Metered TURN) for strict corporate/4G symmetric NAT traversal
- [ ] Add optional end-to-end PIN encryption layer on top of WebRTC DataChannels for cross-account support sessions
- [ ] Wire `@nut-tree-fork/nut-js` keyboard injection inside `electron/main.cjs` for full international Arabic/English typing on Windows
- [ ] Add Capacitor Google Auth native plugin (`@codetrix-studio/capacitor-google-auth`) for native Android Sign-In sheet inside APK
- [ ] Add automated Firebase Emulator rules integration tests in CI alongside unit tests

## P2 — Growth & Operations
- [ ] Multi-monitor screen picker inside Electron Windows host
- [ ] Unattended permanent access password with bcrypt/scrypt verification for headless Windows servers
- [ ] Audio streaming option (system audio loopback) over WebRTC
- [ ] Subscription billing integration (if commercialized later: Stripe Checkout + idempotency keys + server-verified webhook signatures)

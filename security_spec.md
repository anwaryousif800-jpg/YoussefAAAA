# GlassDesk Security Specification (Phase 0: Payload-First Security TDD)

## 1. Data Invariants
1. **PII Isolation (`/users/{userId}`)**: A user profile contains PII (`email`) and may only be read, created, or updated by `request.auth.uid == userId` with a verified email token (`request.auth.token.email_verified == true`). Blanket listing is strictly forbidden.
2. **Device Ownership (`/devices/{deviceId}`)**: A device record must belong to `request.auth.uid` (`ownerUid`). Only the owner may read, list, create, update, or delete their devices. `ownerUid`, `deviceId`, and `createdAt` are immutable after creation.
3. **Session Integrity (`/sessions/{sessionId}`)**:
   - Only verified authenticated users may create a session, and `hostUid` must equal `request.auth.uid`, with `status == 'waiting'`, `viewerUid == ''`, and a valid parent `hostDeviceId` owned by the host.
   - `list` queries are strictly scoped to `resource.data.hostUid == request.auth.uid || resource.data.viewerUid == request.auth.uid`.
   - Updates are partitioned into strict action branches:
     - **Join Action** (viewer joins a `waiting` session by exact `sessionId`): sets `viewerUid == request.auth.uid`, `viewerDeviceId`, `viewerDeviceName`, `answerSdp`, `status: 'connecting'`, `updatedAt`.
     - **Host Answer/Offer Action** (host updates `offerSdp`, `allowControl`, `allowFiles`, `status`, `updatedAt`).
     - **Viewer Signal Action** (viewer updates `answerSdp`, `status`, `updatedAt`).
     - **End Session Action** (host or viewer transitions `status` to `'ended'`).
   - **Terminal State Locking**: Once `status == 'ended'`, no further updates are permitted.
4. **Master Gate on Subcollection (`/sessions/{sessionId}/candidates/{candidateId}`)**: Every ICE candidate operation fetches the parent session via `get()` and verifies the caller is either `hostUid` or `viewerUid`, and the session is not ended.
5. **File Transfer Logs (`/transfers/{transferId}`)**: Strictly owned by `ownerUid == request.auth.uid`, referencing an existing `sessionId` where the user is host or viewer. Immutable after creation (only delete allowed by owner).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **PII Cross-Read**: User B attempts `get` on `/users/userA`. Must return `PERMISSION_DENIED`.
2. **Shadow Field Injection on User**: User A creates `/users/userA` with `{ ..., isAdmin: true }`. Blocked by `hasOnly()`.
3. **Device Identity Spoofing**: User B creates `/devices/dev1` with `ownerUid: "userA"`. Blocked by `data.ownerUid == request.auth.uid`.
4. **Device ID Poisoning**: User A creates `/devices/invalid$id!with*badchars` or >128-char ID. Blocked by `isValidId()`.
5. **Device Immutable Field Tampering**: User A updates `/devices/dev1` trying to alter `createdAt` or `ownerUid`. Blocked by `affectedKeys().hasOnly(...)` and immutability check.
6. **Client Timestamp Forgery**: User A creates `/devices/dev1` with `createdAt: "2020-01-01"`. Blocked by `incoming().createdAt == request.time`.
7. **Orphaned Session Creation**: User A creates `/sessions/sess1` pointing to non-existent `hostDeviceId: "ghost_dev"`. Blocked by `exists()` + `get()` parent device check.
8. **Session Terminal State Mutation**: Host or Viewer attempts to reopen `/sessions/sess1` after `status == 'ended'`. Blocked by `existing().status != 'ended'`.
9. **Session Value Poisoning**: Viewer updates `status` to `"hacked"` or `answerSdp` to a boolean. Blocked by `isValidRemoteSession(incoming())`.
10. **Unauthorized Candidate Injection**: User C (not host or viewer) creates `/sessions/sess1/candidates/c1`. Blocked by Master Gate `get()` on parent session.
11. **Blanket List Scraping**: User B queries `/devices` or `/sessions` or `/transfers` without matching ownership filter. Blocked by `allow list` checking `existing().ownerUid == request.auth.uid` / participant match.
12. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to write to `/devices/dev1`. Blocked by `isVerifiedUser()`.

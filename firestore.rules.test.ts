/**
 * Phase 0 Security TDD Specification Test Suite for GlassDesk Firestore Rules.
 * Verifies that all 12 "Dirty Dozen" adversarial payloads are rejected with PERMISSION_DENIED.
 * Run against Firebase Emulator Suite with @firebase/rules-unit-testing when testing locally.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  collectionPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  actor: { uid: string; emailVerified: boolean };
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
  enforcedByRule: string;
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'PII Cross-Read on /users/{userId}',
    collectionPath: '/users/userA',
    operation: 'get',
    actor: { uid: 'userB', emailVerified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isOwner(userId)',
  },
  {
    id: 2,
    name: 'Shadow Field Injection on UserProfile',
    collectionPath: '/users/userA',
    operation: 'create',
    actor: { uid: 'userA', emailVerified: true },
    payload: {
      uid: 'userA',
      displayName: 'Attacker',
      email: 'a@example.com',
      photoURL: '',
      isAdmin: true,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidUserProfile keys().hasOnly(...)',
  },
  {
    id: 3,
    name: 'Device Identity Spoofing',
    collectionPath: '/devices/dev_spoof',
    operation: 'create',
    actor: { uid: 'userB', emailVerified: true },
    payload: {
      deviceId: 'dev_spoof',
      ownerUid: 'userA',
      name: 'Fake Phone',
      platform: 'android',
      pairingCode: '123-456-789',
      status: 'online',
      screenResolution: '1080x2400',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'data.ownerUid == request.auth.uid',
  },
  {
    id: 4,
    name: 'Device Path Variable ID Poisoning',
    collectionPath: '/devices/bad$id!payload',
    operation: 'create',
    actor: { uid: 'userA', emailVerified: true },
    payload: { deviceId: 'bad$id!payload' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidId(deviceId)',
  },
  {
    id: 5,
    name: 'Device Immutable Field Tampering',
    collectionPath: '/devices/dev1',
    operation: 'update',
    actor: { uid: 'userA', emailVerified: true },
    payload: { ownerUid: 'userB' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'affectedKeys().hasOnly(...) && incoming().ownerUid == existing().ownerUid',
  },
  {
    id: 6,
    name: 'Client Timestamp Forgery',
    collectionPath: '/devices/dev2',
    operation: 'create',
    actor: { uid: 'userA', emailVerified: true },
    payload: {
      deviceId: 'dev2',
      ownerUid: 'userA',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'incoming().createdAt == request.time',
  },
  {
    id: 7,
    name: 'Orphaned Session Creation (Non-existent hostDeviceId)',
    collectionPath: '/sessions/sess_orphan',
    operation: 'create',
    actor: { uid: 'userA', emailVerified: true },
    payload: {
      sessionId: 'sess_orphan',
      hostUid: 'userA',
      hostDeviceId: 'nonexistent_device',
      status: 'waiting',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'exists(/devices/$(incoming().hostDeviceId)) && ownerUid == request.auth.uid',
  },
  {
    id: 8,
    name: 'Terminal State Mutation on Ended Session',
    collectionPath: '/sessions/sess_ended',
    operation: 'update',
    actor: { uid: 'userA', emailVerified: true },
    payload: { status: 'connected' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: "existing().status != 'ended'",
  },
  {
    id: 9,
    name: 'Value Poisoning on Session Update',
    collectionPath: '/sessions/sess_live',
    operation: 'update',
    actor: { uid: 'userB', emailVerified: true },
    payload: { status: 'hacked', answerSdp: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidRemoteSession(incoming())',
  },
  {
    id: 10,
    name: 'Unauthorized ICE Candidate Injection (Non-Participant)',
    collectionPath: '/sessions/sess_live/candidates/cand_evil',
    operation: 'create',
    actor: { uid: 'userC', emailVerified: true },
    payload: {
      senderUid: 'userC',
      role: 'viewer',
      candidate: 'candidate:1 1 UDP 1234 1.2.3.4 9999 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'Master Gate get(/sessions/$(sessionId)) participant verification',
  },
  {
    id: 11,
    name: 'Blanket List Scraping on /devices',
    collectionPath: '/devices',
    operation: 'list',
    actor: { uid: 'userB', emailVerified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'existing().ownerUid == request.auth.uid',
  },
  {
    id: 12,
    name: 'Unverified Email Write Attempt',
    collectionPath: '/devices/dev_unverified',
    operation: 'create',
    actor: { uid: 'userA', emailVerified: false },
    payload: { deviceId: 'dev_unverified', ownerUid: 'userA' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isVerifiedUser() -> request.auth.token.email_verified == true',
  },
];

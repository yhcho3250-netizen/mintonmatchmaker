/**
 * Firestore Security Rules Verification Specification (Dirty Dozen Test Suite)
 * Documents the 12 adversarial payloads that MUST be rejected with PERMISSION_DENIED
 * by firestore.rules.
 */

export interface DirtyDozenCase {
  id: string;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email?: string; email_verified?: boolean } | null;
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 'P1',
    name: 'Self-Admin Privilege Escalation on user creation',
    operation: 'create',
    path: '/users/attacker1',
    auth: { uid: 'attacker1', email: 'attacker@example.com', email_verified: true },
    payload: {
      uid: 'attacker1',
      displayName: 'Hacker',
      role: 'admin',
      envScope: 'production',
      hasCloudData: false,
      meetupName: 'Club',
      masterMemberCount: 0,
      playerCount: 0,
      courtCount: 0,
      workoutDateCount: 0,
      completedMatchCount: 0,
      lastSyncedAt: 0,
      profileUpdatedAt: 0,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P2',
    name: 'Shadow Field Injection (ghost key isSuperAdmin)',
    operation: 'create',
    path: '/users/attacker1',
    auth: { uid: 'attacker1', email: 'attacker@example.com', email_verified: true },
    payload: {
      uid: 'attacker1',
      displayName: 'User',
      role: 'user',
      envScope: 'production',
      isSuperAdmin: true,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P3',
    name: 'Identity Spoofing via ownerId mismatch on masterMembers',
    operation: 'create',
    path: '/users/attacker1/masterMembers/member_1',
    auth: { uid: 'attacker1', email: 'attacker@example.com', email_verified: true },
    payload: {
      ownerId: 'victim_uid',
      envScope: 'production',
      memberId: 'member_1',
      name: 'Kim',
      gender: 'M',
      tier: 'A',
      registeredAt: 1700000000000,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P4',
    name: 'Cross-User PII Read on private/profile',
    operation: 'get',
    path: '/users/victim_uid/private/profile',
    auth: { uid: 'attacker1', email: 'attacker@example.com', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P5',
    name: 'Admin Email Spoofing with email_verified=false',
    operation: 'list',
    path: '/users',
    auth: { uid: 'spoof1', email: 'yh.cho3250@gmail.com', email_verified: false },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P6',
    name: 'Immortal Field Tampering (mutating createdAt on workspace update)',
    operation: 'update',
    path: '/users/user1/workspaces/production',
    auth: { uid: 'user1', email: 'user1@example.com', email_verified: true },
    payload: {
      createdAt: '2020-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P7',
    name: 'Temporal Integrity Forgery (client-forged updatedAt != request.time)',
    operation: 'update',
    path: '/users/user1/masterMembers/member_1',
    auth: { uid: 'user1', email: 'user1@example.com', email_verified: true },
    payload: {
      name: 'Edited',
      updatedAt: '2099-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P8',
    name: 'ID Poisoning with invalid characters and oversized ID',
    operation: 'create',
    path: '/users/user1/masterMembers/invalid$id!with*bad#chars',
    auth: { uid: 'user1', email: 'user1@example.com', email_verified: true },
    payload: {
      ownerId: 'user1',
      envScope: 'production',
      memberId: 'invalid$id!with*bad#chars',
      name: 'Kim',
      gender: 'M',
      tier: 'A',
      registeredAt: 1700000000000,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P9',
    name: 'Value Poisoning exceeding displayName maxLength (80 chars)',
    operation: 'update',
    path: '/users/user1',
    auth: { uid: 'user1', email: 'user1@example.com', email_verified: true },
    payload: {
      displayName: 'A'.repeat(250),
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P10',
    name: 'LiveBoard Collection Enumeration (list /liveBoards)',
    operation: 'list',
    path: '/liveBoards',
    auth: null,
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P11',
    name: 'Orphaned Subcollection Write without parent /users/{uid} (Master Gate)',
    operation: 'create',
    path: '/users/ghost_uid/masterMembers/member_1',
    auth: { uid: 'ghost_uid', email: 'ghost@example.com', email_verified: true },
    payload: {
      ownerId: 'ghost_uid',
      envScope: 'production',
      memberId: 'member_1',
      name: 'Ghost',
      gender: 'F',
      tier: 'B',
      registeredAt: 1700000000000,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P12',
    name: 'Cross-Environment Scope Tampering (preview -> production)',
    operation: 'update',
    path: '/users/user1/masterMembers/member_1',
    auth: { uid: 'user1', email: 'user1@example.com', email_verified: true },
    payload: {
      envScope: 'production',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P13',
    name: 'SVG/Script Data URL Injection in private/profile profileImage',
    operation: 'update',
    path: '/users/user1/private/profile',
    auth: { uid: 'user1', email: 'user1@example.com', email_verified: true },
    payload: {
      email: 'user1@example.com',
      profileImage: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P14',
    name: 'LiveBoard Share-Code Squatting / Unregistered Short Code Creation',
    operation: 'create',
    path: '/liveBoards/short1',
    auth: { uid: 'user1', email: 'user1@example.com', email_verified: true },
    payload: {
      ownerId: 'user1',
      envScope: 'production',
      shareCode: 'short1',
      hostDisplayName: 'Host',
      meetupName: 'Club',
      viewingWorkoutDate: '2026-01-01',
      courts: [],
      activeMatches: [],
      queuedMatches: [],
      players: [],
      archivedPlayers: {},
      roundHistory: [],
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P15',
    name: 'Cross-User Subcollection List Probe (/users/victim_uid/masterMembers)',
    operation: 'list',
    path: '/users/victim_uid/masterMembers',
    auth: { uid: 'attacker1', email: 'attacker@example.com', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P16',
    name: 'Workspace Sync Version Rollback (version < existing().version)',
    operation: 'update',
    path: '/users/user1/workspaces/production',
    auth: { uid: 'user1', email: 'user1@example.com', email_verified: true },
    payload: {
      version: 0,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'P17',
    name: 'Direct Client Read on Server-Only Native Verification Codes Collection',
    operation: 'get',
    path: '/nativeVerificationCodes/code_123',
    auth: { uid: 'attacker1', email: 'attacker@example.com', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
  },
];

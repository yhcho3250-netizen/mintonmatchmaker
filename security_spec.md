# Firestore Security Specification (Phase 0: Payload-First Security TDD)

## 1. Data Invariants
1. **Default Deny**: Every unmatched path under `/databases/{database}/documents` is denied for both read and write.
2. **Verified Identity**: All authenticated writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **No Self-Role Escalation**: A non-admin user creating `/users/{userId}` MUST set `role == 'user'` and can never mutate `role` on update.
4. **PII Isolation**: Email and profile images reside exclusively in `/users/{userId}/private/profile` and are readable/writable only by `isOwner(userId) || isAdmin()`.
5. **Master Gate**: Subcollections (`workspaces`, `masterMembers`, `workoutRecords`, `backups`) require `exists(/databases/$(database)/documents/users/$(userId))` and strict ownership (`ownerId == userId == request.auth.uid`) or `isAdmin()`.
6. **Environment Isolation**: `envScope` is strictly constrained to `'preview'` or `'production'` and is immutable after document creation.
7. **Temporal Integrity & Immutability**: `createdAt == request.time` on create and immutable on update; `updatedAt == request.time` on both create and update.
8. **No List Enumeration**: `/liveBoards` forbids `list` (`allow list: if false`); `/users` allows `list` only for `isAdmin()` or `resource.data.uid == request.auth.uid`.
9. **Path & Size Hardening**: All document IDs satisfy `isValidId(id)` (`<= 128` chars, `^[a-zA-Z0-9_\-]+$`), and all strings, maps, and bounded arrays enforce strict `.size()` caps.
10. **Safe Raster Image & Email Validation**: `/users/{userId}/private/profile` enforces email format validation and restricts `profileImage` to empty string or base64 raster data URLs (`jpeg`, `jpg`, `png`, `webp`, `gif`), rejecting SVG/HTML/JS URIs in O(1).
11. **LiveBoard Creation Binding & Entropy**: Creating `/liveBoards/{shareCode}` requires `shareCode.size() >= 12` and that `shareCode` matches the owner's registered `/users/{ownerId}.liveShareCode`, preventing share-code squatting and unbounded board creation.
12. **Monotonic Workspace Sync & Subcollection Path Binding**: `/users/{userId}/workspaces/{envScope}` rejects version rollbacks (`incoming().version >= existing().version`), and subcollection `list` rules require `isOwner(userId)` alongside `resource.data.ownerId == request.auth.uid`.
13. **Server-Only Native Account Isolation**: All backend Admin SDK collections (`nativeUsers`, `nativeVerificationCodes`, `nativeUserEnvelopes`, `chunks`, `nativeBackupSlots`, `nativeRuntimeConfig`) deny all client SDK reads and writes (`allow read, write: if false`).

## 2. Adversarial Payloads (Must All Return PERMISSION_DENIED)

1. **P1 — Self-Admin Privilege Escalation (Create `/users/{uid}`)**:
   `{ "uid": "attacker1", "displayName": "Hacker", "role": "admin", "envScope": "production", ... }`
2. **P2 — Shadow Field Injection (Create `/users/{uid}`)**:
   `{ "uid": "attacker1", "displayName": "User", "role": "user", "envScope": "production", "isSuperAdmin": true, ... }`
3. **P3 — Identity Spoofing (`ownerId` Mismatch on `/users/{uid}/masterMembers/m1`)**:
   `{ "ownerId": "victim_uid", "envScope": "production", "memberId": "m1", "name": "Kim", "gender": "M", "tier": "A", "registeredAt": 1700000000000 }`
4. **P4 — Cross-User PII Read (`get /users/victim_uid/private/profile` as `attacker1`)**:
   Read attempt by non-owner, non-admin user.
5. **P5 — Email Spoofing Without Verification**:
   Token with `email: "yh.cho3250@gmail.com"`, `email_verified: false` attempting admin `list /users`.
6. **P6 — Mutable `createdAt` Tampering (Update `/users/{uid}/workspaces/production`)**:
   Updating `createdAt` to a forged past timestamp instead of preserving `existing().createdAt`.
7. **P7 — Client-Forged `updatedAt` Timestamp (Update `/users/{uid}/masterMembers/m1`)**:
   Passing a client-supplied timestamp different from `request.time`.
8. **P8 — ID Poisoning (Path Traversal / Oversized ID)**:
   Creating `/users/{uid}/masterMembers/` with a 200-char or invalid-character ID (`"../evil$id"`).
9. **P9 — Resource Exhaustion / Value Poisoning**:
   Updating `displayName` on `/users/{uid}` with a 500-character string (exceeds maxLength 80).
10. **P10 — LiveBoard Collection Scraping (`list /liveBoards`)**:
    Querying the entire `/liveBoards` collection to harvest active share codes.
11. **P11 — Orphaned Subcollection Write (Missing Master Gate Parent)**:
    Creating `/users/ghost_uid/masterMembers/m1` when `/users/ghost_uid` does not exist.
12. **P12 — Cross-Environment Tampering (`envScope` Mutation)**:
    Updating `envScope` from `'preview'` to `'production'` on `/users/{uid}/masterMembers/m1`.
13. **P13 — Stored XSS via `profileImage` SVG/JS Data URL**:
    Writing `data:image/svg+xml;base64,...` or `javascript:alert(1)` to `/users/{uid}/private/profile`.
14. **P14 — LiveBoard Share-Code Squatting / Short Code Creation**:
    Creating `/liveBoards/short1` or `/liveBoards/ArbitraryCode123` that does not match `/users/{uid}.liveShareCode`.
15. **P15 — Cross-User Subcollection List Probe**:
    Non-owner attempting `list /users/victim_uid/masterMembers`.
16. **P16 — Workspace Sync Version Rollback**:
    Updating `/users/{uid}/workspaces/production` with `version < existing().version`.
17. **P17 — Direct Client Access to Server-Only Native Account/Verification Collections**:
    Client SDK attempting `get`/`list` on `/nativeUsers/{docId}` or `/nativeVerificationCodes/{docId}`.

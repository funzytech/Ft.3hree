# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Default-Deny Safety Net**: Any unmatched document path is denied for both read and write.
2. **Supporter Entry Schema Integrity (`/donation_supporters/{supporterId}`)**:
   - Only documents with `publicConsent == true && verificationStatus == 'verified'` may be read or listed by non-admins; verified admins can read/list all entries (`pending_verification`, `verified`, `rejected`, `suspended`, and archived).
   - Public `create` strictly requires exact allowed keys (`donorName`, `donorAvatar`, `amount`, `upiId`, `verificationStatus`, `publicConsent`, `createdAt`), bounded string/number sizes (`donorName` 1..60 chars, `donorAvatar` 20..60000 chars matching `^data:image/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$`, `amount` 0..10000000, `upiId` 3..64 chars), `verificationStatus == 'pending_verification'`, `publicConsent == true`, and server timestamp `createdAt == request.time`.
   - Public clients CANNOT forge `verificationStatus: 'verified'`, inject shadow fields, overwrite existing supporter entries, or delete entries.
   - Only a verified admin (`funzytechx@gmail.com` with `email_verified == true` or `/admins/{uid}`) may update (`donorName`, `donorAvatar`, `amount`, `verificationStatus` among `pending_verification|verified|rejected|suspended`, `publicConsent`, preserving immutable `upiId` and `createdAt`) or delete supporter entries.
3. **Public Folder Directory Index (`/public_folders/{folderId}`) & Private Storage (`storage.rules`)**:
   - `/public_folders/{folderId}` ONLY stores `id`, `slug`, `name`, `fileCount`, `usedBytes`, `createdAt`, `updatedAt`. It NEVER stores `passwordHash`, `creatorName`, private file metadata, or download URLs.
   - Public `create` enforces exact schema keys, `fileCount == 0`, `usedBytes == 0`, server timestamps `createdAt == request.time && updatedAt == request.time`, and valid slug pattern `^[a-zA-Z0-9-]+$`.
   - Public clients CANNOT overwrite, rename, or delete existing `/public_folders/{folderId}` entries; mutations/deletes require verified admin authorization (`isAdmin()`).
   - `storage.rules` defaults to full deny (`allow read, write: if false;`) so no direct public Cloud Storage reads/writes are permitted.
4. **Durable Folder Lock Records (`/folder_vaults/{folderId}`)**:
   - `/folder_vaults/{folderId}` stores ONLY `id`, `slug`, `name`, valid salted bcrypt `passwordHash` (`^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$`), `quotaBytes`, `isSuspended`, `createdAt`, `updatedAt`, `passwordLockedAt`. Plaintext passwords are NEVER stored.
   - Public `list` is strictly denied (`isAdminEmail()` only) so hashes cannot be scraped in bulk; single-document `get` requires valid `folderId` and `isSuspended == false` (or `isAdmin()`).
   - Public `create` is write-once (`isSuspended == false`, server timestamps `== request.time`); non-admins CANNOT update/reset `passwordHash` or delete folders (`isAdmin()` only).
4. **PII Isolation (`/users/{userId}`)**:
   - Strictly isolated to `isOwner(userId)` or `isAdmin()`. No blanket signed-in reads.
5. **Legacy Collections (`/referrals`, `/coupons`, `/referral_events`, `/visitors`, `/referral_redemptions`)**:
   - Locked down strictly to verified admin (`isAdmin()`) to eliminate legacy `allow read, write: if true` exposure while preserving collection coverage.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Self-Verification Spoof**: Create `/donation_supporters/s1` with `verificationStatus: "verified"`.
2. **Shadow / Ghost Field Injection**: Create `/donation_supporters/s2` adding `isAdmin: true` or `featured: true`, or create `/public_folders/f1` adding `passwordHash` or `creatorName`.
3. **Missing Consent Creation**: Create `/donation_supporters/s3` with `publicConsent: false`.
4. **Client Timestamp Tampering**: Create `/donation_supporters/s4` or `/public_folders/f2` with a backdated client timestamp (`createdAt != request.time`).
5. **Oversized Avatar DoW Attack**: Create `/donation_supporters/s5` with `donorAvatar` > 60,000 bytes.
6. **Non-Image XSS Payload in Avatar**: Create `/donation_supporters/s6` with `donorAvatar: "javascript:alert(1)"` or `"data:text/html;base64,..."`.
7. **Negative / Infinite Amount**: Create `/donation_supporters/s7` with `amount: -500` or `amount: 999999999`.
8. **ID Poisoning**: Create `/donation_supporters/bad$id!with*invalid..chars` or `/public_folders/bad$slug` (fails `isValidId`).
9. **Unauthorized Update by Anonymous / Non-Admin**: Update `/donation_supporters/s1` or `/public_folders/f1` setting `donorName`, `verificationStatus: "verified"`, or overwriting `slug`.
10. **Unauthorized Delete by Non-Admin**: Delete `/donation_supporters/s1` or `/public_folders/f1` as unauthenticated user.
11. **Unverified Admin Email Spoof**: Request admin update with `email: "funzytechx@gmail.com"` and `email_verified: false`.
12. **Cross-User PII Read**: Signed-in user A attempting `get` on `/users/userB`.

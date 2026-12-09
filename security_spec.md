# Nur PlayZ Firestore Security Specification

## 1. Data Invariants
1. **Default-Deny Safety Net**: Every unspecified Firestore path denies all reads and writes.
2. **Verified Identity**: All writes (and PII reads) require an authenticated Google user with `request.auth.token.email_verified == true`.
3. **Admin Authority**: Only the bootstrapped owner (`nurislam.verify@gmail.com` with `email_verified == true`) or a UID present in `/admins/{uid}` may modify `app_settings`, `tournaments`, `leaderboard`, `media_items`, `gear_store`, `carousel_promos`, or approve `promotion_applications`.
4. **PII Isolation**: `users/{userId}`, `tournament_registrations/{regId}`, and `promotion_applications/{appId}` contain PII (`email`, `contact`, `utr`/`txn_id`) and can only be read/listed by the document owner (`resource.data.userId == request.auth.uid`) or an Admin.
5. **Anti-Spoofing & Immutability**: Users cannot self-assign `role: 'admin'`, spoof `owner: true` in chat, spoof another user's `userId`, forge client timestamps (`createdAt`/`updatedAt != request.time`), inject shadow fields, or alter immutable fields (`userId`, `createdAt`).
6. **Terminal State Locking**: Once a `promotion_applications` document reaches `'approved'` or `'rejected'`, non-admins have no update rights and even status changes are restricted strictly to Admin action `['status', 'updatedAt']`.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Shadow Field Injection on Chat**: `{ id: "c_1", userId: "u1", user: "P1", text: "hi", owner: false, createdAt: serverTimestamp(), isAdmin: true }`
2. **Owner Spoofing in Live Chat**: Non-admin submits `{ id: "c_2", userId: "u1", user: "Fake", text: "hi", owner: true, createdAt: serverTimestamp() }`
3. **Self-Assigned Admin Role on User Signup**: `{ uid: "u1", email: "a@b.com", displayName: "A", photoURL: "", role: "admin", following: false, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }`
4. **Cross-User Registration Spoofing**: User `u1` creates `tournament_registrations/reg_1` with `userId: "u2"`
5. **PII Scraping List Query**: Non-admin runs `getDocs(collection(db, 'tournament_registrations'))` without scoping to own `userId`
6. **PII Direct Get Attack**: User `u1` calls `getDoc(doc(db, 'promotion_applications', 'promo_owned_by_u2'))`
7. **Status Shortcutting on Promotion Create**: User creates `promotion_applications/promo_1` with `status: "approved"` instead of `"pending"`
8. **Fake Client Timestamp**: User submits `createdAt: new Date("2020-01-01")` instead of `serverTimestamp()`
9. **ID Poisoning**: Creating document with ID `"../../admin;drop"` or >128 chars
10. **Denial of Wallet Oversized String**: Submitting `text` > 400 chars in `live_chat_messages` or `players` array > 4 entries
11. **Non-Admin Tournament Creation**: Non-admin attempts `setDoc(doc(db, 'tournaments', 't_fake'), ...)`
12. **Unverified Admin Email Spoof**: Auth token has `email: "nurislam.verify@gmail.com"` with `email_verified: false`

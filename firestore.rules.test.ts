// Firestore Security Rules Test Specification (Dirty Dozen Verification)
// Designed for @firebase/rules-unit-testing against firestore.rules.

export const DIRTY_DOZEN_CASES = [
  {
    name: '1. Shadow field injection on live_chat_messages is denied',
    collection: 'live_chat_messages',
    operation: 'create',
    payload: { id: 'c_1', userId: 'u1', user: 'Player', text: 'Hello', owner: false, isVerified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '2. Non-admin spoofing owner=true in live_chat_messages is denied',
    collection: 'live_chat_messages',
    operation: 'create',
    payload: { id: 'c_2', userId: 'u1', user: 'FakeOwner', text: 'Hello', owner: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '3. Self-assigned admin role in users/{uid} is denied',
    collection: 'users',
    operation: 'create',
    payload: { uid: 'u1', email: 'u1@example.com', displayName: 'U1', photoURL: '', role: 'admin', following: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '4. Cross-user userId spoofing on tournament_registrations is denied',
    collection: 'tournament_registrations',
    operation: 'create',
    payload: { id: 'reg_1', userId: 'u2', tourney_id: 't_1', tourney_title: 'Cup', mode: 'Solo', team_name: 'A', players: [{ name: 'A', uid: '123' }], contact: '9999999999', utr: '123456789012' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '5. Unscoped list on tournament_registrations (PII) by non-admin is denied',
    collection: 'tournament_registrations',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '6. Cross-user get on promotion_applications (PII) is denied',
    collection: 'promotion_applications',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '7. Creating promotion_applications with status=approved is denied',
    collection: 'promotion_applications',
    operation: 'create',
    payload: { id: 'promo_1', userId: 'u1', brand_name: 'X', category: 'YouTube', target_url: 'https://youtube.com', tagline: 'Hi', image_url: '', txn_id: '123456789012', contact: '9999999999', status: 'approved' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '8. Client-forged timestamp (not request.time) is denied',
    collection: 'live_chat_messages',
    operation: 'create',
    payload: { id: 'c_3', userId: 'u1', user: 'P', text: 'Hi', owner: false, createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '9. Invalid document ID poisoning is denied',
    collection: 'live_chat_messages',
    docId: 'bad..id/inject',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '10. Oversized live_chat_messages text (>400 chars) is denied',
    collection: 'live_chat_messages',
    operation: 'create',
    payload: { id: 'c_4', userId: 'u1', user: 'P', text: 'x'.repeat(401), owner: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '11. Non-admin write to tournaments is denied',
    collection: 'tournaments',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '12. Unverified email claiming admin email is denied',
    collection: 'app_settings',
    operation: 'update',
    auth: { email: 'nurislam.verify@gmail.com', email_verified: false },
    expected: 'PERMISSION_DENIED',
  },
];

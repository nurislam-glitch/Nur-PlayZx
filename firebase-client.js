import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as fbSignOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  serverTimestamp,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

export const ADMIN_EMAIL = 'nurislam.verify@gmail.com';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let app = null;
let auth = null;
let db = null;
let googleProvider = null;
let authReady = false;
let currentUser = null;
let initPromise = null;
const authListeners = new Set();

function handleFirestoreError(error, operationType, path) {
  const user = auth ? auth.currentUser : null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId ?? null,
      providerInfo:
        user?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function isAdminUser(user = currentUser) {
  return !!(
    user &&
    user.emailVerified === true &&
    typeof user.email === 'string' &&
    user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()
  );
}

function clampStr(val, maxLen, fallback = '') {
  const s = typeof val === 'string' ? val.trim() : fallback;
  return s.slice(0, maxLen);
}

function cleanDocId(id, prefix = 'doc') {
  const raw = typeof id === 'string' ? id.replace(/[^a-zA-Z0-9_-]/g, '') : '';
  if (raw.length >= 1 && raw.length <= 128) return raw;
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function serializeDocData(data) {
  if (!data || typeof data !== 'object') return data;
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v.toDate === 'function') {
      out[k] = v.toDate().toISOString();
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) => (item && typeof item === 'object' ? serializeDocData(item) : item));
    } else if (v && typeof v === 'object') {
      out[k] = serializeDocData(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function testConnection() {
  if (!db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

async function ensureUserProfile(user) {
  if (!db || !user || !user.uid || !user.email || !user.emailVerified) return null;
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const safeName = clampStr(user.displayName || user.email.split('@')[0], 80, 'Player');
    const safePhoto = clampStr(user.photoURL || '', 500, '');

    if (!snap.exists()) {
      const payload = {
        uid: user.uid,
        email: clampStr(user.email, 160),
        displayName: safeName,
        photoURL: safePhoto,
        role: 'player',
        following: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(ref, payload);
      return { ...payload, following: false };
    } else {
      const existingData = snap.data();
      if (existingData.displayName !== safeName || (existingData.photoURL || '') !== safePhoto) {
        await updateDoc(ref, {
          displayName: safeName,
          photoURL: safePhoto,
          updatedAt: serverTimestamp(),
        });
      }
      return serializeDocData(existingData);
    }
  } catch (error) {
    console.warn('User profile sync skipped:', error?.message || error);
    return null;
  }
}

async function initFirebase() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const res = await fetch('/firebase-applet-config.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to load firebase-applet-config.json');
    const cfg = await res.json();

    app = getApps().length ? getApp() : initializeApp(cfg);
    // CRITICAL: Explicitly pass firestoreDatabaseId
    db = getFirestore(app, cfg.firestoreDatabaseId);
    auth = getAuth(app);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });

    testConnection();

    onAuthStateChanged(auth, async (user) => {
      currentUser = user || null;
      authReady = true;
      let profile = null;
      if (currentUser && currentUser.emailVerified) {
        profile = await ensureUserProfile(currentUser);
      }
      authListeners.forEach((cb) => {
        try {
          cb(currentUser, profile);
        } catch (err) {
          console.error('Auth listener error:', err);
        }
      });
    });

    return { app, auth, db };
  })();
  return initPromise;
}

async function signInWithGoogle() {
  await initFirebase();
  const cred = await signInWithPopup(auth, googleProvider);
  currentUser = cred.user;
  if (currentUser && currentUser.emailVerified) {
    await ensureUserProfile(currentUser);
  }
  return cred.user;
}

async function signOut() {
  await initFirebase();
  await fbSignOut(auth);
  currentUser = null;
}

function onAuthChange(cb) {
  authListeners.add(cb);
  if (authReady) {
    cb(currentUser, null);
  }
  return () => authListeners.delete(cb);
}

async function syncPublicData() {
  await initFirebase();
  const out = {
    settings: null,
    tournaments: [],
    leaderboard: [],
    media_items: [],
    gear_store: [],
    carousel_promos: [],
    live_chat: [],
  };

  try {
    const snap = await getDoc(doc(db, 'app_settings', 'global'));
    if (snap.exists()) {
      out.settings = serializeDocData(snap.data());
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'app_settings/global');
  }

  const publicCollections = [
    { key: 'tournaments', col: 'tournaments', q: query(collection(db, 'tournaments'), orderBy('createdAt', 'desc'), limit(30)) },
    { key: 'leaderboard', col: 'leaderboard', q: query(collection(db, 'leaderboard'), orderBy('rank', 'asc'), limit(30)) },
    { key: 'media_items', col: 'media_items', q: query(collection(db, 'media_items'), orderBy('createdAt', 'desc'), limit(30)) },
    { key: 'gear_store', col: 'gear_store', q: query(collection(db, 'gear_store'), orderBy('createdAt', 'desc'), limit(30)) },
    { key: 'carousel_promos', col: 'carousel_promos', q: query(collection(db, 'carousel_promos'), orderBy('sort_order', 'asc'), limit(30)) },
    { key: 'live_chat', col: 'live_chat_messages', q: query(collection(db, 'live_chat_messages'), orderBy('createdAt', 'desc'), limit(60)) },
  ];

  const results = await Promise.allSettled(
    publicCollections.map(async (entry) => {
      try {
        const snap = await getDocs(entry.q);
        const docs = snap.docs.map((d) => ({ id: d.id, ...serializeDocData(d.data()) }));
        if (entry.key === 'live_chat') docs.reverse();
        return { key: entry.key, docs };
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, entry.col);
      }
    })
  );

  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) {
      out[r.value.key] = r.value.docs;
    }
  }

  return out;
}

async function syncPrivateData() {
  await initFirebase();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return { registrations: [], promoApps: [], profile: null };
  }

  const admin = isAdminUser(user);
  const regQ = admin
    ? query(collection(db, 'tournament_registrations'), orderBy('createdAt', 'desc'), limit(100))
    : query(collection(db, 'tournament_registrations'), where('userId', '==', user.uid), limit(50));

  const promoQ = admin
    ? query(collection(db, 'promotion_applications'), orderBy('createdAt', 'desc'), limit(100))
    : query(collection(db, 'promotion_applications'), where('userId', '==', user.uid), limit(50));

  const out = { registrations: [], promoApps: [], profile: null };

  try {
    const [regSnap, promoSnap, userSnap] = await Promise.all([
      getDocs(regQ),
      getDocs(promoQ),
      getDoc(doc(db, 'users', user.uid)),
    ]);
    out.registrations = regSnap.docs.map((d) => ({ id: d.id, ...serializeDocData(d.data()) }));
    out.promoApps = promoSnap.docs.map((d) => ({ id: d.id, ...serializeDocData(d.data()) }));
    if (userSnap.exists()) {
      out.profile = serializeDocData(userSnap.data());
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'tournament_registrations|promotion_applications');
  }

  return out;
}

function subscribeLiveChat(onUpdate) {
  if (!db) return () => {};
  const q = query(collection(db, 'live_chat_messages'), orderBy('createdAt', 'desc'), limit(60));
  return onSnapshot(
    q,
    (snap) => {
      const msgs = snap.docs
        .map((d) => ({ id: d.id, ...serializeDocData(d.data()) }))
        .reverse();
      onUpdate(msgs);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'live_chat_messages');
    }
  );
}

async function saveAppSettings(input) {
  await initFirebase();
  const path = 'app_settings/global';
  const safeTabs = Array.isArray(input.tabs) ? input.tabs.slice(0, 20) : [];
  const payload = {
    id: 'global',
    brand_name: clampStr(input.brand_name, 80, 'Nur PlayZ') || 'Nur PlayZ',
    header_subtitle: clampStr(input.header_subtitle, 100, 'Official Gaming Arena'),
    logo_url: clampStr(input.logo_url, 200000, ''),
    banner_url: clampStr(input.banner_url, 200000, ''),
    hero_badge: clampStr(input.hero_badge, 100, 'Official Esports & Creator Hub'),
    hero_title: clampStr(input.hero_title, 140, 'Welcome to Nur PlayZ Official Hub'),
    hero_desc: clampStr(input.hero_desc, 500, ''),
    upi_id: clampStr(input.upi_id, 100, 'nurplayz@upi') || 'nurplayz@upi',
    promo_fee: Math.max(0, Math.min(100000, Number(input.promo_fee) || 99)),
    announcement: clampStr(input.announcement, 300, ''),
    live_title: clampStr(input.live_title, 160, 'Nur PlayZ Official Live Stream'),
    live_url: clampStr(input.live_url, 500, 'https://www.youtube.com/@NurPlayZx/live'),
    tabs: safeTabs,
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'app_settings', 'global'), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function saveTournament(t) {
  await initFirebase();
  const id = cleanDocId(t.id, 't');
  const path = `tournaments/${id}`;
  const ref = doc(db, 'tournaments', id);
  const mode = ['Solo', 'Duo', 'Squad'].includes(t.mode) ? t.mode : 'Squad';
  const fields = {
    title: clampStr(t.title, 140, 'Tournament'),
    mode,
    fee: Math.max(0, Math.min(100000, Number(t.fee) || 0)),
    slots: Math.max(1, Math.min(200, Number(t.slots) || 12)),
    prize: clampStr(t.prize, 60, '₹500'),
    map_info: clampStr(t.map_info, 160, ''),
    updatedAt: serverTimestamp(),
  };
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, fields);
    } else {
      await setDoc(ref, { id, ...fields, createdAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function deleteTournament(id) {
  await initFirebase();
  const safeId = cleanDocId(id, 't');
  try {
    await deleteDoc(doc(db, 'tournaments', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `tournaments/${safeId}`);
  }
}

async function saveLeaderboardEntry(entry, isEdit = false) {
  await initFirebase();
  const id = cleanDocId(entry.id, 'lb');
  const path = `leaderboard/${id}`;
  const ref = doc(db, 'leaderboard', id);
  const fields = {
    rank: Math.max(1, Math.min(100, Number(entry.rank) || 1)),
    tournament: clampStr(entry.tournament, 140, 'Tournament'),
    player_name: clampStr(entry.player_name, 80, 'Player'),
    uid: clampStr(entry.uid, 40, '000000'),
    photo: clampStr(entry.photo, 200000, ''),
    updatedAt: serverTimestamp(),
  };
  try {
    if (isEdit) {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, fields);
        return;
      }
    }
    await setDoc(ref, { id, ...fields, createdAt: serverTimestamp() });
  } catch (error) {
    handleFirestoreError(error, isEdit ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function deleteLeaderboardEntry(id) {
  await initFirebase();
  const safeId = cleanDocId(id, 'lb');
  try {
    await deleteDoc(doc(db, 'leaderboard', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `leaderboard/${safeId}`);
  }
}

async function saveMediaItem(item, isEdit = false) {
  await initFirebase();
  const id = cleanDocId(item.id, 'm');
  const path = `media_items/${id}`;
  const ref = doc(db, 'media_items', id);
  const fields = {
    type: item.type === 'short' ? 'short' : 'video',
    title: clampStr(item.title, 200, 'Video'),
    url: clampStr(item.url, 500, 'https://www.youtube.com/@NurPlayZx'),
    thumb: clampStr(item.thumb, 200000, ''),
    updatedAt: serverTimestamp(),
  };
  try {
    if (isEdit) {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, fields);
        return;
      }
    }
    await setDoc(ref, { id, ...fields, createdAt: serverTimestamp() });
  } catch (error) {
    handleFirestoreError(error, isEdit ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function deleteMediaItem(id) {
  await initFirebase();
  const safeId = cleanDocId(id, 'm');
  try {
    await deleteDoc(doc(db, 'media_items', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `media_items/${safeId}`);
  }
}

async function saveGearItem(item, isEdit = false) {
  await initFirebase();
  const id = cleanDocId(item.id, 'g');
  const path = `gear_store/${id}`;
  const ref = doc(db, 'gear_store', id);
  const fields = {
    name: clampStr(item.name, 120, 'Gear Item'),
    tag: clampStr(item.tag, 80, 'Deal'),
    url: clampStr(item.url, 500, 'https://www.youtube.com/@NurPlayZx'),
    img: clampStr(item.img, 200000, ''),
    icon: clampStr(item.icon, 16, '🎮'),
    updatedAt: serverTimestamp(),
  };
  try {
    if (isEdit) {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, fields);
        return;
      }
    }
    await setDoc(ref, { id, ...fields, createdAt: serverTimestamp() });
  } catch (error) {
    handleFirestoreError(error, isEdit ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function deleteGearItem(id) {
  await initFirebase();
  const safeId = cleanDocId(id, 'g');
  try {
    await deleteDoc(doc(db, 'gear_store', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `gear_store/${safeId}`);
  }
}

async function saveCarouselPromos(cards) {
  await initFirebase();
  const list = Array.isArray(cards) ? cards.slice(0, 30) : [];
  try {
    for (let idx = 0; idx < list.length; idx++) {
      const c = list[idx];
      const id = cleanDocId(c.id, 'cp');
      const ref = doc(db, 'carousel_promos', id);
      const snap = await getDoc(ref);
      const fields = {
        brand_name: clampStr(c.brand_name, 100, 'Partner'),
        category: clampStr(c.category, 60, 'Partner'),
        tagline: clampStr(c.tagline, 160, 'Featured Partner'),
        target_url: clampStr(c.target_url, 500, 'https://www.youtube.com/@NurPlayZx'),
        image_url: clampStr(c.image_url, 200000, ''),
        sort_order: idx,
        updatedAt: serverTimestamp(),
      };
      if (snap.exists()) {
        await updateDoc(ref, fields);
      } else {
        await setDoc(ref, { id, ...fields, createdAt: serverTimestamp() });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'carousel_promos');
  }
}

async function deleteCarouselPromo(id) {
  await initFirebase();
  const safeId = cleanDocId(id, 'cp');
  try {
    await deleteDoc(doc(db, 'carousel_promos', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `carousel_promos/${safeId}`);
  }
}

async function sendChatMessage(rawText) {
  await initFirebase();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('AUTH_REQUIRED');
  }
  const id = cleanDocId(`c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'c');
  const admin = isAdminUser(user);
  const displayName = admin
    ? 'Nur PlayZ (Owner)'
    : clampStr(user.displayName || user.email.split('@')[0], 60, 'Player');
  const payload = {
    id,
    userId: user.uid,
    user: displayName,
    text: clampStr(rawText, 400),
    owner: admin,
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'live_chat_messages', id), payload);
    return { ...payload, createdAt: new Date().toISOString() };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `live_chat_messages/${id}`);
  }
}

async function clearLiveChat() {
  await initFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'live_chat_messages'), limit(100)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'live_chat_messages');
  }
}

async function submitTournamentRegistration(reg) {
  await initFirebase();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('AUTH_REQUIRED');
  }
  const id = cleanDocId(reg.id, 'reg');
  const players = Array.isArray(reg.players)
    ? reg.players.slice(0, 4).map((p) => ({
        name: clampStr(p?.name, 60, 'Player'),
        uid: clampStr(p?.uid, 40, '0'),
      }))
    : [];
  const payload = {
    id,
    userId: user.uid,
    tourney_id: cleanDocId(reg.tourney_id, 't'),
    tourney_title: clampStr(reg.tourney_title, 140, 'Tournament'),
    mode: ['Solo', 'Duo', 'Squad'].includes(reg.mode) ? reg.mode : 'Squad',
    team_name: clampStr(reg.team_name, 80, 'Team'),
    players,
    contact: clampStr(reg.contact, 80),
    utr: clampStr(reg.utr, 12),
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'tournament_registrations', id), payload);
    return { ...payload, createdAt: new Date().toISOString() };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `tournament_registrations/${id}`);
  }
}

async function deleteTournamentRegistration(id) {
  await initFirebase();
  const safeId = cleanDocId(id, 'reg');
  try {
    await deleteDoc(doc(db, 'tournament_registrations', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `tournament_registrations/${safeId}`);
  }
}

async function clearAllTournamentRegistrations() {
  await initFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'tournament_registrations'), limit(100)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'tournament_registrations');
  }
}

async function submitPromotionApplication(appData) {
  await initFirebase();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('AUTH_REQUIRED');
  }
  const id = cleanDocId(appData.id, 'promo');
  const payload = {
    id,
    userId: user.uid,
    brand_name: clampStr(appData.brand_name, 100),
    category: clampStr(appData.category, 60, 'YouTube Channel'),
    target_url: clampStr(appData.target_url, 500),
    tagline: clampStr(appData.tagline, 160),
    image_url: clampStr(appData.image_url, 200000, ''),
    txn_id: clampStr(appData.txn_id, 12),
    contact: clampStr(appData.contact, 80),
    status: 'pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'promotion_applications', id), payload);
    return { ...payload, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `promotion_applications/${id}`);
  }
}

async function approvePromotionApplication(id) {
  await initFirebase();
  const safeId = cleanDocId(id, 'promo');
  try {
    await updateDoc(doc(db, 'promotion_applications', safeId), {
      status: 'approved',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `promotion_applications/${safeId}`);
  }
}

async function deletePromotionApplication(id) {
  await initFirebase();
  const safeId = cleanDocId(id, 'promo');
  try {
    await deleteDoc(doc(db, 'promotion_applications', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `promotion_applications/${safeId}`);
  }
}

async function updateFollowStatus(following) {
  await initFirebase();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  try {
    await updateDoc(doc(db, 'users', user.uid), {
      following: !!following,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${user.uid}`);
  }
}

window.npFirebase = {
  ADMIN_EMAIL,
  OperationType,
  init: initFirebase,
  isReady: () => authReady,
  getCurrentUser: () => currentUser,
  isAdminUser,
  signInWithGoogle,
  signOut,
  onAuthChange,
  syncPublicData,
  syncPrivateData,
  subscribeLiveChat,
  saveAppSettings,
  saveTournament,
  deleteTournament,
  saveLeaderboardEntry,
  deleteLeaderboardEntry,
  saveMediaItem,
  deleteMediaItem,
  saveGearItem,
  deleteGearItem,
  saveCarouselPromos,
  deleteCarouselPromo,
  sendChatMessage,
  clearLiveChat,
  submitTournamentRegistration,
  deleteTournamentRegistration,
  clearAllTournamentRegistrations,
  submitPromotionApplication,
  approvePromotionApplication,
  deletePromotionApplication,
  updateFollowStatus,
};

initFirebase()
  .then(() => {
    window.dispatchEvent(new CustomEvent('np-firebase-ready'));
  })
  .catch((err) => {
    console.error('Firebase initialization failed:', err);
  });

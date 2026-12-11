import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInAnonymously, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

// CRITICAL: Always pass firebaseConfig.firestoreDatabaseId for named Firestore databases
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const storage = getStorage(app);

// Synchronized verbatim with firebase-blueprint.json
export const DONATION_SUPPORTERS_COLLECTION = 'donation_supporters';
export const PUBLIC_FOLDERS_COLLECTION = 'public_folders';
export const FOLDER_VAULTS_COLLECTION = 'folder_vaults';
export const ADMIN_FIREBASE_EMAIL = 'funzytechx@gmail.com';
export const DONOR_NAME_MAX_LENGTH = 60;
export const DONOR_AVATAR_MAX_LENGTH = 60000;
export const DONOR_AVATAR_PATTERN = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;
export const MAX_DONATION_AMOUNT = 10000000;
export type SupporterVerificationStatus = 'pending_verification' | 'verified' | 'rejected' | 'suspended';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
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

export function isFirebaseAdminSignedIn(): boolean {
  const u = auth.currentUser;
  return Boolean(
    u &&
      !u.isAnonymous &&
      u.emailVerified === true &&
      (u.email || '').toLowerCase() === ADMIN_FIREBASE_EMAIL
  );
}

export async function signInFirebaseAdmin(): Promise<{ email: string }> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    login_hint: ADMIN_FIREBASE_EMAIL,
    prompt: 'select_account',
  });
  const cred = await signInWithPopup(auth, provider);
  const email = (cred.user.email || '').toLowerCase();
  if (!cred.user.emailVerified || email !== ADMIN_FIREBASE_EMAIL) {
    await signOut(auth).catch(() => {});
    throw new Error(`Please sign in with the verified admin Google account (${ADMIN_FIREBASE_EMAIL}).`);
  }
  return { email };
}

export async function ensureFirebaseAnonymousSession(): Promise<void> {
  if (auth.currentUser) return;
  try {
    await signInAnonymously(auth);
  } catch {
    // Non-fatal if Anonymous Auth is not yet enabled in Firebase Console
  }
}

export interface PublicFolderFirestoreRecord {
  id: string;
  slug: string;
  name: string;
  fileCount: number;
  usedBytes: number;
  createdAt: string;
}

export interface FolderVaultFirestoreRecord {
  id: string;
  slug: string;
  name: string;
  passwordHash: string;
  quotaBytes: number;
  isSuspended: boolean;
  createdAt: string;
}

export async function syncPublicFolderToFirestore(
  input: {
    id: string;
    slug: string;
    name: string;
  },
  throwOnError = false
): Promise<void> {
  const path = `${PUBLIC_FOLDERS_COLLECTION}/${input.id}`;
  try {
    await ensureFirebaseAnonymousSession();
    await setDoc(doc(db, PUBLIC_FOLDERS_COLLECTION, input.id), {
      id: input.id,
      slug: input.slug,
      name: input.name,
      fileCount: 0,
      usedBytes: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (throwOnError) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
    try {
      handleFirestoreError(error, OperationType.CREATE, path);
    } catch {
      // Non-blocking secondary index sync
    }
  }
}

export async function syncFolderVaultToFirestore(
  input: {
    id: string;
    slug: string;
    name: string;
    passwordHash: string;
    quotaBytes: number;
  },
  throwOnError = false
): Promise<void> {
  const path = `${FOLDER_VAULTS_COLLECTION}/${input.id}`;
  try {
    await ensureFirebaseAnonymousSession();
    await setDoc(doc(db, FOLDER_VAULTS_COLLECTION, input.id), {
      id: input.id,
      slug: input.slug,
      name: input.name,
      passwordHash: input.passwordHash,
      quotaBytes: input.quotaBytes,
      isSuspended: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      passwordLockedAt: serverTimestamp(),
    });
  } catch (error) {
    if (throwOnError) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
    try {
      handleFirestoreError(error, OperationType.CREATE, path);
    } catch {
      // Non-blocking secondary vault sync
    }
  }
}

export async function adminSyncPublicFolderUpdateToFirestore(input: {
  id: string;
  slug: string;
  name: string;
  passwordHash?: string;
  isSuspended?: boolean;
}): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  try {
    await updateDoc(doc(db, PUBLIC_FOLDERS_COLLECTION, input.id), {
      slug: input.slug,
      name: input.name,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Ignore if doc doesn't exist in Firestore
  }
  try {
    const patch: Record<string, unknown> = {
      slug: input.slug,
      name: input.name,
      updatedAt: serverTimestamp(),
    };
    if (typeof input.passwordHash === 'string' && input.passwordHash.startsWith('$2')) {
      patch.passwordHash = input.passwordHash;
      patch.passwordLockedAt = serverTimestamp();
    }
    if (typeof input.isSuspended === 'boolean') {
      patch.isSuspended = input.isSuspended;
    }
    await updateDoc(doc(db, FOLDER_VAULTS_COLLECTION, input.id), patch);
  } catch {
    // Ignore if doc doesn't exist in folder_vaults
  }
}

export async function adminSyncFolderSuspendToFirestore(
  folderId: string,
  isSuspended: boolean
): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  try {
    await updateDoc(doc(db, FOLDER_VAULTS_COLLECTION, folderId), {
      isSuspended,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Ignore if doc doesn't exist in folder_vaults
  }
}

export async function adminDeletePublicFolderFromFirestore(folderId: string): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  try {
    await deleteDoc(doc(db, PUBLIC_FOLDERS_COLLECTION, folderId));
  } catch {
    // Ignore if doc doesn't exist in Firestore
  }
  try {
    await deleteDoc(doc(db, FOLDER_VAULTS_COLLECTION, folderId));
  } catch {
    // Ignore if doc doesn't exist in folder_vaults
  }
}

export async function fetchPublicFoldersFromFirestore(): Promise<PublicFolderFirestoreRecord[]> {
  try {
    const q = query(
      collection(db, PUBLIC_FOLDERS_COLLECTION),
      where('fileCount', '>=', 0),
      limit(250)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((docSnap) => {
        const data = docSnap.data();
        const createdAtRaw = data.createdAt;
        const createdAtIso =
          createdAtRaw instanceof Timestamp
            ? createdAtRaw.toDate().toISOString()
            : typeof createdAtRaw === 'string'
            ? createdAtRaw
            : new Date().toISOString();
        return {
          id: typeof data.id === 'string' ? data.id : docSnap.id,
          slug: typeof data.slug === 'string' ? data.slug : docSnap.id,
          name: typeof data.name === 'string' ? data.name : '',
          fileCount: typeof data.fileCount === 'number' ? data.fileCount : 0,
          usedBytes: typeof data.usedBytes === 'number' ? data.usedBytes : 0,
          createdAt: createdAtIso,
        };
      })
      .filter((item) => item.name.length >= 2 && item.slug.length >= 2)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, PUBLIC_FOLDERS_COLLECTION);
  }
}

export async function fetchPublicFolderBySlugOrIdFromFirestore(
  slugOrId: string
): Promise<PublicFolderFirestoreRecord | null> {
  const target = slugOrId.trim().toLowerCase();
  if (!target) return null;
  try {
    if (/^fld_[a-zA-Z0-9]{8,24}$/.test(slugOrId.trim())) {
      const snap = await getDoc(doc(db, PUBLIC_FOLDERS_COLLECTION, slugOrId.trim()));
      if (snap.exists()) {
        const data = snap.data();
        const createdAtRaw = data.createdAt;
        return {
          id: typeof data.id === 'string' ? data.id : snap.id,
          slug: typeof data.slug === 'string' ? data.slug : snap.id,
          name: typeof data.name === 'string' ? data.name : '',
          fileCount: typeof data.fileCount === 'number' ? data.fileCount : 0,
          usedBytes: typeof data.usedBytes === 'number' ? data.usedBytes : 0,
          createdAt:
            createdAtRaw instanceof Timestamp
              ? createdAtRaw.toDate().toISOString()
              : typeof createdAtRaw === 'string'
              ? createdAtRaw
              : new Date().toISOString(),
        };
      }
    }
    const all = await fetchPublicFoldersFromFirestore();
    return (
      all.find(
        (item) => item.id.toLowerCase() === target || item.slug.toLowerCase() === target
      ) || null
    );
  } catch {
    return null;
  }
}

export async function fetchFolderVaultFromFirestore(
  slugOrId: string
): Promise<FolderVaultFirestoreRecord | null> {
  const trimmed = slugOrId.trim();
  if (!trimmed) return null;
  let folderId = /^fld_[a-zA-Z0-9]{8,24}$/.test(trimmed) ? trimmed : '';
  if (!folderId) {
    const publicMatch = await fetchPublicFolderBySlugOrIdFromFirestore(trimmed);
    if (!publicMatch) return null;
    folderId = publicMatch.id;
  }
  const path = `${FOLDER_VAULTS_COLLECTION}/${folderId}`;
  try {
    const snap = await getDoc(doc(db, FOLDER_VAULTS_COLLECTION, folderId));
    if (!snap.exists()) return null;
    const data = snap.data();
    const createdAtRaw = data.createdAt;
    const createdAtIso =
      createdAtRaw instanceof Timestamp
        ? createdAtRaw.toDate().toISOString()
        : typeof createdAtRaw === 'string'
        ? createdAtRaw
        : new Date().toISOString();
    return {
      id: typeof data.id === 'string' ? data.id : snap.id,
      slug: typeof data.slug === 'string' ? data.slug : snap.id,
      name: typeof data.name === 'string' ? data.name : '',
      passwordHash: typeof data.passwordHash === 'string' ? data.passwordHash : '',
      quotaBytes: typeof data.quotaBytes === 'number' ? data.quotaBytes : 100 * 1024 * 1024 * 1024,
      isSuspended: Boolean(data.isSuspended),
      createdAt: createdAtIso,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

// Validate Firestore connectivity on app boot
async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();

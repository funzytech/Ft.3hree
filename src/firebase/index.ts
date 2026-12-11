import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInAnonymously, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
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

export async function syncPublicFolderToFirestore(input: {
  id: string;
  slug: string;
  name: string;
}): Promise<void> {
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
    try {
      handleFirestoreError(error, OperationType.CREATE, path);
    } catch {
      // Non-blocking secondary index sync
    }
  }
}

export async function adminSyncPublicFolderUpdateToFirestore(input: {
  id: string;
  slug: string;
  name: string;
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
}

export async function adminDeletePublicFolderFromFirestore(folderId: string): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  try {
    await deleteDoc(doc(db, PUBLIC_FOLDERS_COLLECTION, folderId));
  } catch {
    // Ignore if doc doesn't exist in Firestore
  }
}

export async function fetchPublicFoldersFromFirestore(): Promise<PublicFolderFirestoreRecord[]> {
  try {
    const q = query(
      collection(db, PUBLIC_FOLDERS_COLLECTION),
      orderBy('createdAt', 'desc'),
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
      .filter((item) => item.name.length >= 2 && item.slug.length >= 2);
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

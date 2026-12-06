import { initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  getAuth,
  GoogleAuthProvider,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        experimentalAutoDetectLongPolling: true,
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({
  prompt: 'select_account',
});
export const BOOTSTRAP_ADMIN_EMAIL = 'yh.cho3250@gmail.com';

// Prevent false auth/web-storage-unsupported and auth/internal-error popup rejections
// on Android WebView & mobile browsers where third-party iframe storage is partitioned,
// while window.opener postMessage ('sendAuthEvent') works directly.
try {
  const resolverProto = (browserPopupRedirectResolver as unknown as {
    prototype?: {
      _isIframeWebStorageSupported?: (
        authInstance: unknown,
        cb: (supported: boolean) => void
      ) => void;
    };
  })?.prototype;
  if (resolverProto && typeof resolverProto._isIframeWebStorageSupported === 'function') {
    resolverProto._isIframeWebStorageSupported = (_authInstance, cb) => {
      cb(true);
    };
  }
} catch {
  // ignore if immutable in future SDK versions
}

export async function prewarmFirebaseAuthPopupResolver(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const internalAuth = auth as unknown as {
      _popupRedirectResolver?: {
        _initialize?: (a: unknown) => Promise<unknown>;
      };
    };
    if (typeof internalAuth._popupRedirectResolver?._initialize === 'function') {
      await internalAuth._popupRedirectResolver._initialize(auth);
    }
  } catch {
    // ignore prewarm errors
  }
}

void prewarmFirebaseAuthPopupResolver();

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

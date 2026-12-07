import fs from 'fs';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseAppletConfig {
  try {
    const configUrl = new URL('../../firebase-applet-config.json', import.meta.url);
    const raw = fs.readFileSync(configUrl, 'utf8');
    const parsed = JSON.parse(raw) as FirebaseAppletConfig;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('[firebase-admin] Failed to read firebase-applet-config.json, falling back to env:', err);
    return {};
  }
}

const firebaseConfig = loadFirebaseConfig();
const resolvedProjectId =
  (typeof firebaseConfig.projectId === 'string' && firebaseConfig.projectId.trim()) ||
  (process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || '').trim() ||
  undefined;

const adminApp = getApps().length
  ? getApp()
  : initializeApp(resolvedProjectId ? { projectId: resolvedProjectId } : undefined);

const configuredDatabaseId =
  typeof firebaseConfig.firestoreDatabaseId === 'string'
    ? firebaseConfig.firestoreDatabaseId.trim()
    : '';

export const adminAuth = getAuth(adminApp);
export const adminDb: Firestore =
  configuredDatabaseId && configuredDatabaseId !== '(default)'
    ? getFirestore(adminApp, configuredDatabaseId)
    : getFirestore(adminApp);

import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: firebaseConfig.projectId,
    });

const configuredDatabaseId =
  typeof firebaseConfig.firestoreDatabaseId === 'string'
    ? firebaseConfig.firestoreDatabaseId.trim()
    : '';

export const adminAuth = getAuth(adminApp);
export const adminDb: Firestore =
  configuredDatabaseId && configuredDatabaseId !== '(default)'
    ? getFirestore(adminApp, configuredDatabaseId)
    : getFirestore(adminApp);

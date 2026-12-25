import { getApps, initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export function isFirebaseConfigured() {
  return Object.values(config).every(Boolean);
}

export function createGoogleSignIn() {
  if (!isFirebaseConfigured()) {
    throw new Error('Complete the Firebase web app configuration to enable Google sign-in.');
  }
  const app = getApps().find((firebaseApp) => firebaseApp.name === 'driveshare')
    || initializeApp(config, 'driveshare');
  const auth = getAuth(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return { auth, provider };
}


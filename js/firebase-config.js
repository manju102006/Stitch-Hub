import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  connectAuthEmulator,
  getAuth,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  connectFirestoreEmulator,
  getFirestore,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { connectFunctionsEmulator, getFunctions } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";

// Replace these values only with the Firebase Web App configuration from Project Settings.
// Do not place service-account keys or Firebase Admin private keys in this file.
export const firebaseConfig = {
  apiKey: "AIzaSyBb5YK7FmZNjPB_v3ujt4Y2eU5FaFcV6ro",
  authDomain: "stitch-hub-7890a.firebaseapp.com",
  projectId: "stitch-hub-7890a",
  storageBucket: "stitch-hub-7890a.firebasestorage.app",
  messagingSenderId: "820482666241",
  appId: "1:820482666241:web:bf7c0fd96d1cebba033500",
};

export const isFirebaseConfigured = Object.values(firebaseConfig).every(
  (value) => value && !value.includes("YOUR_")
);

let app = null;
let auth = null;
let db = null;
let storage = null;
const useFirebaseEmulators =
  ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
  window.localStorage.getItem("stitchhub.useFirebaseEmulators") === "true";

if (isFirebaseConfigured) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  storage = getStorage(app);

  if (useFirebaseEmulators) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
    connectFunctionsEmulator(getFunctions(app), "127.0.0.1", 5001);
  }
}

export { app, auth, db, storage };

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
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

if (isFirebaseConfigured) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  storage = getStorage(app);
}

export { app, auth, db, storage };

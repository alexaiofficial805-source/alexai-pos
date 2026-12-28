import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyDJdxGDpHsHsW5UdS_BHBkwUTbxxx95bds",
  authDomain: "alexai-minimart.firebaseapp.com",
  projectId: "alexai-minimart",
  storageBucket: "alexai-minimart.firebasestorage.app",
  messagingSenderId: "774059510352",
  appId: "1:774059510352:web:fac373b354931e8a80df55",
  measurementId: "G-4FQR3D899H"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db   = getFirestore(app);
export default app;

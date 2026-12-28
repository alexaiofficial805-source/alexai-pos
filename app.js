// ============================================================
// ALEXAI MiniMart POS — Application Logic (Firebase v11 modular)
// Multi-tenant aware (tenants/{tenantId}/...) + Subscription Tracker
// ============================================================

import { auth, db, firebaseConfig } from './firebase-config.js';

import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  createUserWithEmailAndPassword,
  getAuth
} from 'https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js';

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  runTransaction,
  Timestamp
} from 'https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js';

import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js';

// ============================================================
// GLOBAL STATE
// ============================================================
const state = {
  authUser: null,            // Firebase Auth user
  profile: null,             // users/{uid} document data + uid
  tenantId: 'tenant_1',      // active tenant scope
  products: [],              // live products array
  productsUnsub: null,       // products listener unsubscribe
  settingsUnsub: null,       // settings listener unsubscribe
  subscriptionUnsub: null,   // subscription listener unsubscribe
  subscription: null,        // tenants/{tenantId}/subscription/meta
  creditCustomers: [],       // live credit_customers array
  creditCustomersUnsub: null,// credit_customers listener unsubscribe
  creditEntriesUnsub: null,  // credit_entries listener unsubscribe
  selectedCreditCustomerId: null,
  cart: [],                  // current order items
  discountType: 'percent',   // 'percent' | 'amount'
  taxEnabled: false,         // UI toggle
  settings: {
    storeName: 'ALEXAI MiniMart',
    address: '',
    phone: '',
    currency: 'Ks',
    receiptFooter: 'Thank you for shopping with us!',
    taxEnabled: false,
    taxRate: 0
  },
  currentReceiptSale: null,  // sale object currently shown in receipt modal
  saleToDelete: null,
  productToDelete: null,
  paymentMethod: 'Cash',
  selectedCategory: 'All',
  salesCache: [],            // last fetched sales for CSV export
  secondaryAuth: null,       // used for creating users without losing session
  scannerBuffer: '',
  scannerTimer: null,
  scannerLastKey: 0,
  clockTimer: null
};

// ============================================================
// TENANT / ROLE HELPERS
// ============================================================
function resolveTenantId(profile) {
  const allowed = profile?.allowedTenantIds;
  if (allowed && typeof allowed === 'object' && !Array.isArray(allowed)) {
    if (allowed.tenant_1) return 'tenant_1';
    const firstKey = Object.keys(allowed).find((k) => Boolean(allowed[k]));
    if (firstKey) return firstKey;
  }
  if (Array.isArray(allowed) && allowed.length > 0) {
    return allowed.includes('tenant_1') ? 'tenant_1' : allowed[0];
  }
  return 'tenant_1';
}

function isPlatformAdminRole(role) {
  return role === 'platform_admin';
}

function isAdminRole(role) {
  return role === 'admin' || role === 'platform_admin';
}

function tenantCol(name) {
  return collection(db, 'tenants', state.tenantId, name);
}

function tenantDoc(name, id) {
  return doc(db, 'tenants', state.tenantId, name, id);
}

// ============================================================
// UTILITIES
// ============================================================
const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const NAV_ROLES = {
  dashboard: ['admin', 'platform_admin'],
  pos:       ['admin', 'platform_admin', 'cashier'],
  credit:    ['admin', 'platform_admin', 'cashier'],
  inventory: ['admin', 'platform_admin'],
  sales:     ['admin', 'platform_admin', 'cashier'],
  users:     ['admin', 'platform_admin'],
  settings:  ['admin', 'platform_admin']
};

const VIEW_TITLES = {
  dashboard: 'Dashboard',
  pos:       'Point of Sale',
  credit:    'Credit Book',
  inventory: 'Inventory',
  sales:     'Sales & Reports',
  users:     'Users',
  settings:  'Settings'
};

function hideLoadingOverlay() {
  const overlay = $('loading-overlay');
  if (overlay) overlay.style.display = 'none';
}

function fmtNum(n) {
  return (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
}
function fmtMoney(n, currency = null) {
  const curr = currency || state.settings.currency || 'Ks';
  return `${curr} ${fmtNum(n)}`;
}
function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtDate(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function toLocalIsoDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function startOfDay(d = new Date()) {
  const x = new Date(d); x.setHours(0, 0, 0, 0); return x;
}
function endOfDay(d = new Date()) {
  const x = new Date(d); x.setHours(23, 59, 59, 999); return x;
}
function generateReceiptNo() {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `ALX-${yy}${mm}${dd}-${rand}`;
}
function debounce(fn, ms = 200) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// ---------- Toast ----------
function toast(message, type = 'info', duration = 2500) {
  const container = $('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast-${type}`;
  const icon = type === 'success'
    ? '<svg class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>'
    : type === 'error'
      ? '<svg class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>'
      : '<svg class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z"/></svg>';
  el.innerHTML = `${icon}<span class="flex-1">${escapeHtml(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.classList.add('toast-exit');
    setTimeout(() => el.remove(), 250);
  }, duration);
}

// ---------- Audio Beep (Web Audio API) ----------
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    } catch { /* ignore */ }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
}
function playBeep(success = true) {
  ensureAudio();
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.type = success ? 'sine' : 'square';
  osc.frequency.value = success ? 880 : 220;
  gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.12);
  osc.start();
  osc.stop(audioCtx.currentTime + 0.12);
}
document.addEventListener('click', ensureAudio, { once: true });
document.addEventListener('keydown', ensureAudio, { once: true });

// ---------- Modal helpers ----------
function openModal(id) {
  const el = $(id);
  if (!el) return;
  el.style.display = 'flex';
}
function closeModal(id) {
  const el = $(id);
  if (!el) return;
  el.style.display = 'none';
}
function anyModalOpen() {
  return ['payment-modal', 'receipt-modal', 'shortcuts-modal', 'product-modal', 'user-modal', 'subscription-modal', 'confirm-modal']
    .some(id => $(id)?.style.display === 'flex');
}

// ---------- Confirm dialog ----------
let confirmResolver = null;
function showConfirm(title, message) {
  $('confirm-title').textContent = title;
  $('confirm-message').textContent = message;
  openModal('confirm-modal');
  return new Promise((resolve) => { confirmResolver = resolve; });
}
function resolveConfirm(ok) {
  closeModal('confirm-modal');
  if (confirmResolver) {
    const r = confirmResolver;
    confirmResolver = null;
    r(ok);
  }
}

// ============================================================
// SUBSCRIPTION TRACKER + HARD LOCK (2 DAYS AFTER EXPIRY)
// ============================================================
const HARD_LOCK_GRACE_DAYS = 2;

function ensureSubscriptionLockScreen() {
  if ($('subscription-lock-screen')) return;
  const div = document.createElement('div');
  div.id = 'subscription-lock-screen';
  div.className = 'fixed inset-0 z-[105] hidden items-center justify-center bg-slate-950/95 p-4 backdrop-blur';
  div.innerHTML = `
    <div class="w-full max-w-md rounded-2xl border border-rose-500/30 bg-slate-900 p-7 text-center shadow-2xl">
      <div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-400 font-extrabold text-2xl">!</div>
      <h2 class="text-xl font-extrabold text-white">Subscription Locked</h2>
      <p id="lock-screen-message" class="mt-2 text-sm leading-relaxed text-slate-300">
        Your store subscription expired more than 2 days ago. System access is locked until renewed.
      </p>
      <div class="mt-5 rounded-xl border border-white/10 bg-white/5 p-3 text-xs text-slate-300 space-y-1">
        <div>Tenant: <span id="lock-tenant-id" class="font-mono font-bold text-white">—</span></div>
        <div>Expired Date: <span id="lock-expires-date" class="font-mono font-bold text-rose-300">—</span></div>
        <div>Overdue: <span id="lock-overdue-days" class="font-mono font-bold text-rose-300">—</span></div>
      </div>
      <button id="lock-logout-btn" type="button"
              class="mt-6 w-full rounded-xl bg-rose-600 px-4 py-3 text-sm font-bold text-white hover:bg-rose-700">
        Sign Out
      </button>
    </div>
  `;
  document.body.appendChild(div);
  $('lock-logout-btn')?.addEventListener('click', async () => {
    try { await signOut(auth); } catch (e) { toast(e.message, 'error'); }
  });
}

function computeSubscriptionInfo(sub) {
  const isPlatformAdmin = isPlatformAdminRole(state.profile?.role);

  if (!sub || !sub.expiresAt) {
    return {
      effectiveStatus: 'none',
      daysRemaining: null,
      overdueDays: 0,
      expiresDate: null,
      graceDays: HARD_LOCK_GRACE_DAYS,
      allowCheckout: true,
      hardLocked: false
    };
  }

  const expiresDate = sub.expiresAt.toDate ? sub.expiresAt.toDate() : new Date(sub.expiresAt);
  const graceDays = HARD_LOCK_GRACE_DAYS;
  const msPerDay = 1000 * 60 * 60 * 24;
  const diffDays = Math.ceil((expiresDate.getTime() - Date.now()) / msPerDay);
  const overdueDays = diffDays < 0 ? Math.abs(diffDays) : 0;

  let effectiveStatus = 'active';
  let hardLocked = false;

  if (diffDays < 0) {
    if (overdueDays <= graceDays) {
      effectiveStatus = 'grace';
    } else {
      effectiveStatus = 'expired';
      hardLocked = !isPlatformAdmin;
    }
  } else if (sub.status === 'expired') {
    effectiveStatus = 'expired';
    hardLocked = !isPlatformAdmin;
  } else if (sub.status === 'grace' && diffDays === 0) {
    effectiveStatus = 'grace';
  }

  const allowCheckout = (effectiveStatus === 'active' || effectiveStatus === 'grace') || isPlatformAdmin;

  return {
    effectiveStatus,
    daysRemaining: diffDays,
    overdueDays,
    expiresDate,
    graceDays,
    allowCheckout,
    hardLocked
  };
}

function startSubscriptionListener() {
  if (state.subscriptionUnsub) state.subscriptionUnsub();
  const ref = tenantDoc('subscription', 'meta');
  state.subscriptionUnsub = onSnapshot(ref, (snap) => {
    state.subscription = snap.exists() ? { id: snap.id, ...snap.data() } : null;
    renderSubscriptionUI();
  }, (err) => {
    console.warn('Subscription listener warning:', err.code || err.message);
    state.subscription = null;
    renderSubscriptionUI();
  });
}

function renderSubscriptionUI() {
  ensureSubscriptionLockScreen();
  const info = computeSubscriptionInfo(state.subscription);
  const isPlatformAdmin = isPlatformAdminRole(state.profile?.role);
  const isAdmin = isAdminRole(state.profile?.role);

  const lockEl = $('subscription-lock-screen');
  const shellEl = $('app-shell');
  if (lockEl && shellEl && state.authUser) {
    if (info.hardLocked) {
      shellEl.style.display = 'none';
      lockEl.style.display = 'flex';
      if ($('lock-tenant-id')) $('lock-tenant-id').textContent = state.tenantId;
      if ($('lock-expires-date')) $('lock-expires-date').textContent = fmtDate(info.expiresDate);
      if ($('lock-overdue-days')) $('lock-overdue-days').textContent = `${info.overdueDays} day(s)`;
      if ($('lock-screen-message')) {
        $('lock-screen-message').textContent =
          `Subscription expired ${info.overdueDays} day(s) ago (grace limit: ${info.graceDays} days). Please contact platform admin to renew.`;
      }
      return;
    } else {
      lockEl.style.display = 'none';
      shellEl.style.display = '';
    }
  }

  const banner = $('subscription-banner');
  const bannerText = $('subscription-banner-text');
  const bannerBtn = $('subscription-banner-action');

  if (banner && bannerText) {
    banner.className = 'hidden border-b px-4 py-2 text-xs font-semibold flex items-center justify-between gap-3';
    if (info.effectiveStatus === 'expired') {
      banner.classList.remove('hidden');
      banner.classList.add('bg-rose-50', 'border-rose-200', 'text-rose-800');
      bannerText.textContent = `Subscription expired (${fmtDate(info.expiresDate)}). POS checkout is paused until renewed.`;
    } else if (info.effectiveStatus === 'grace') {
      banner.classList.remove('hidden');
      banner.classList.add('bg-amber-50', 'border-amber-200', 'text-amber-800');
      bannerText.textContent = `Grace period (${info.overdueDays}/${info.graceDays} day(s) overdue). Hard lock starts after ${info.graceDays} days.`;
    } else if (info.effectiveStatus === 'active' && info.daysRemaining !== null && info.daysRemaining <= 7) {
      banner.classList.remove('hidden');
      banner.classList.add('bg-amber-50', 'border-amber-200', 'text-amber-800');
      bannerText.textContent = `Subscription expires in ${info.daysRemaining} day${info.daysRemaining === 1 ? '' : 's'} (${fmtDate(info.expiresDate)}).`;
    }

    if (bannerBtn) {
      bannerBtn.classList.toggle('hidden', !isAdmin);
      bannerBtn.onclick = () => {
        navigateTo('settings');
        if (isPlatformAdmin) openSubscriptionModal();
      };
    }
  }

  if ($('sub-tenant-id')) $('sub-tenant-id').textContent = state.tenantId;
  if ($('sub-plan')) $('sub-plan').textContent = (state.subscription?.plan || '—').toUpperCase();
  if ($('sub-expires')) $('sub-expires').textContent = info.expiresDate ? fmtDate(info.expiresDate) : '—';
  if ($('sub-days-remaining')) {
    if (info.daysRemaining === null) $('sub-days-remaining').textContent = '—';
    else if (info.daysRemaining >= 0) $('sub-days-remaining').textContent = `${info.daysRemaining} day(s)`;
    else $('sub-days-remaining').textContent = `${Math.abs(info.daysRemaining)} day(s) overdue`;
  }
  if ($('sub-amount')) {
    const amt = state.subscription?.amount;
    const curr = state.subscription?.currency || state.settings.currency || 'Ks';
    $('sub-amount').textContent = amt !== undefined ? fmtMoney(amt, curr) : '—';
  }
  if ($('sub-notes')) $('sub-notes').textContent = state.subscription?.notes || '';

  const badge = $('sub-status-badge');
  if (badge) {
    badge.className = 'rounded-full px-3 py-1 text-xs font-bold';
    if (info.effectiveStatus === 'active') {
      badge.classList.add('bg-emerald-50', 'text-emerald-700');
      badge.textContent = 'ACTIVE';
    } else if (info.effectiveStatus === 'grace') {
      badge.classList.add('bg-amber-100', 'text-amber-800');
      badge.textContent = 'GRACE PERIOD';
    } else if (info.effectiveStatus === 'expired') {
      badge.classList.add('bg-rose-100', 'text-rose-700');
      badge.textContent = 'EXPIRED';
    } else {
      badge.classList.add('bg-slate-100', 'text-slate-600');
      badge.textContent = 'NO PLAN';
    }
  }

  const editBtn = $('open-subscription-modal-btn');
  if (editBtn) editBtn.classList.toggle('hidden', !isPlatformAdmin);

  const checkoutBtn = $('checkout-btn');
  if (checkoutBtn) {
    checkoutBtn.disabled = state.cart.length === 0 || !info.allowCheckout;
    checkoutBtn.title = info.allowCheckout ? '' : 'Subscription expired';
  }
}

function openSubscriptionModal() {
  if (!isPlatformAdminRole(state.profile?.role)) {
    toast('Only platform admins can update subscriptions.', 'error');
    return;
  }
  const sub = state.subscription || {};
  const expiresDate = sub.expiresAt?.toDate
    ? sub.expiresAt.toDate()
    : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  $('sub-plan-input').value = sub.plan || 'monthly';
  $('sub-status-input').value = sub.status || 'active';
  $('sub-grace-input').value = HARD_LOCK_GRACE_DAYS;
  $('sub-expires-input').value = toLocalIsoDate(expiresDate);
  $('sub-amount-input').value = sub.amount ?? 0;
  $('sub-notes-input').value = sub.notes || '';
  $('subscription-error')?.classList.add('hidden');
  openModal('subscription-modal');
}

$('open-subscription-modal-btn')?.addEventListener('click', openSubscriptionModal);
['subscription-cancel-btn', 'subscription-close-x'].forEach(id => {
  $(id)?.addEventListener('click', () => closeModal('subscription-modal'));
});
$$('#subscription-modal [data-close-subscription]').forEach(el => {
  el.addEventListener('click', () => closeModal('subscription-modal'));
});

$('subscription-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isPlatformAdminRole(state.profile?.role)) {
    toast('Permission denied.', 'error');
    return;
  }

  const expiresStr = $('sub-expires-input').value;
  if (!expiresStr) {
    $('subscription-error').textContent = 'Expiration date is required.';
    $('subscription-error').classList.remove('hidden');
    return;
  }

  const [y, m, d] = expiresStr.split('-').map(Number);
  const expiresAt = Timestamp.fromDate(new Date(y, m - 1, d, 23, 59, 59, 999));

  const payload = {
    plan: $('sub-plan-input').value,
    status: $('sub-status-input').value,
    graceDays: HARD_LOCK_GRACE_DAYS,
    expiresAt,
    amount: Math.max(0, parseFloat($('sub-amount-input').value) || 0),
    currency: state.settings.currency || 'Ks',
    notes: $('sub-notes-input').value.trim(),
    updatedAt: serverTimestamp()
  };

  $('subscription-save-btn').disabled = true;
  try {
    await setDoc(tenantDoc('subscription', 'meta'), payload, { merge: true });
    closeModal('subscription-modal');
    toast('Subscription updated.', 'success');
  } catch (err) {
    console.error(err);
    $('subscription-error').textContent = err.message || 'Failed to save subscription.';
    $('subscription-error').classList.remove('hidden');
  } finally {
    $('subscription-save-btn').disabled = false;
  }
});

// ============================================================
// AUTHENTICATION
// ============================================================
const authErrorMessages = {
  'auth/invalid-email': 'That email address looks invalid.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/user-not-found': 'No account found for that email.',
  'auth/wrong-password': 'Incorrect password. Please try again.',
  'auth/invalid-credential': 'Invalid email or password.',
  'auth/too-many-requests': 'Too many attempts. Please wait a moment.',
  'auth/network-request-failed': 'Network error. Check your connection.',
  'auth/email-already-in-use': 'That email is already registered.',
  'auth/weak-password': 'Password must be at least 6 characters.'
};

function authError(code) {
  return authErrorMessages[code] || 'Sign-in failed. Please try again.';
}

function showLoginError(msg) {
  const box = $('login-error');
  if (!box) return;
  box.textContent = msg;
  box.classList.remove('hidden');
}
function hideLoginError() {
  $('login-error')?.classList.add('hidden');
}

$('login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideLoginError();

  const email = $('login-email').value.trim();
  const password = $('login-password').value;
  if (!email || !password) {
    showLoginError('Please enter your email and password.');
    return;
  }

  const btn = $('login-btn');
  const text = $('login-btn-text');
  const spinner = $('login-spinner');
  btn.disabled = true;
  text.textContent = 'Signing in…';
  spinner.classList.remove('hidden');

  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    showLoginError(authError(err.code));
    btn.disabled = false;
    text.textContent = 'Sign In';
    spinner.classList.add('hidden');
  }
});

$('toggle-password-btn')?.addEventListener('click', () => {
  const input = $('login-password');
  const btn = $('toggle-password-btn');
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = 'Hide';
  } else {
    input.type = 'password';
    btn.textContent = 'Show';
  }
});

$('logout-btn')?.addEventListener('click', async () => {
  const ok = await showConfirm('Sign out?', 'You will need to sign in again to continue.');
  if (!ok) return;
  try {
    await signOut(auth);
  } catch (err) {
    toast('Sign-out failed: ' + err.message, 'error');
  }
});

onAuthStateChanged(auth, async (user) => {
  try {
    if (!user) {
      if (state.productsUnsub) { state.productsUnsub(); state.productsUnsub = null; }
      if (state.settingsUnsub) { state.settingsUnsub(); state.settingsUnsub = null; }
      if (state.subscriptionUnsub) { state.subscriptionUnsub(); state.subscriptionUnsub = null; }
      if (state.creditCustomersUnsub) { state.creditCustomersUnsub(); state.creditCustomersUnsub = null; }
      if (state.creditEntriesUnsub) { state.creditEntriesUnsub(); state.creditEntriesUnsub = null; }
      state.authUser = null;
      state.profile = null;
      state.tenantId = 'tenant_1';
      state.subscription = null;
      state.creditCustomers = [];
      state.selectedCreditCustomerId = null;
      state.cart = [];
      state.products = [];
      $('subscription-banner')?.classList.add('hidden');
      if ($('subscription-lock-screen')) $('subscription-lock-screen').style.display = 'none';
      if ($('app-shell')) $('app-shell').style.display = 'none';
      if ($('login-screen')) $('login-screen').style.display = 'flex';
      if ($('login-btn')) $('login-btn').disabled = false;
      if ($('login-btn-text')) $('login-btn-text').textContent = 'Sign In';
      $('login-spinner')?.classList.add('hidden');
      if ($('login-password')) $('login-password').value = '';
      return;
    }

    const snap = await getDoc(doc(db, 'users', user.uid));
    if (!snap.exists()) {
      await signOut(auth);
      showLoginError('Your account profile is missing. Contact an administrator.');
      return;
    }
    const data = snap.data();

    if (data.active === false) {
      await signOut(auth);
      showLoginError('Your account has been deactivated. Contact an administrator.');
      return;
    }
    if (data.role !== 'admin' && data.role !== 'cashier' && data.role !== 'platform_admin') {
      await signOut(auth);
      showLoginError('Your account role is not configured correctly.');
      return;
    }

    state.authUser = user;
    state.profile = { uid: user.uid, ...data };
    state.tenantId = resolveTenantId(data);

    // Check subscription before revealing app shell (unless platform_admin)
    const subSnap = await getDoc(tenantDoc('subscription', 'meta'));
    state.subscription = subSnap.exists() ? { id: subSnap.id, ...subSnap.data() } : null;
    const initialSubInfo = computeSubscriptionInfo(state.subscription);

    if ($('login-screen')) $('login-screen').style.display = 'none';
    applyRoleUI();
    updateUserBadge();

    startSettingsListener();
    startSubscriptionListener();
    startProductsListener();
    startCreditCustomersListener();

    if (initialSubInfo.hardLocked) {
      renderSubscriptionUI();
    } else {
      if ($('app-shell')) $('app-shell').style.display = '';
      navigateTo(isAdminRole(data.role) ? 'dashboard' : 'pos');
    }

    updateTopbarClock();
    if (!state.clockTimer) {
      state.clockTimer = setInterval(updateTopbarClock, 30000);
    }
  } catch (err) {
    console.error('Auth boot error:', err);
    if ($('app-shell')) $('app-shell').style.display = 'none';
    if ($('login-screen')) $('login-screen').style.display = 'flex';
    showLoginError('Failed to load profile: ' + (err.message || 'Unknown error'));
  } finally {
    hideLoadingOverlay();
  }
});

function updateUserBadge() {
  if (!state.profile) return;
  if ($('user-name')) $('user-name').textContent = state.profile.name || state.authUser?.email || '—';
  if ($('user-role')) $('user-role').textContent = state.profile.role || '—';
  if ($('user-avatar')) $('user-avatar').textContent = (state.profile.name || state.authUser?.email || '?').trim().charAt(0).toUpperCase();
}

function updateTopbarClock() {
  const el = $('topbar-clock');
  if (!el) return;
  const now = new Date();
  const opts = { weekday: 'short', hour: '2-digit', minute: '2-digit' };
  el.textContent = now.toLocaleString('en-US', opts);
}

// ============================================================
// ROLE-BASED UI
// ============================================================
function applyRoleUI() {
  if (!state.profile) return;
  const role = state.profile.role;
  const isAdmin = isAdminRole(role);

  $$('.nav-link').forEach(btn => {
    const nav = btn.dataset.nav;
    const allowed = NAV_ROLES[nav] || [];
    btn.style.display = allowed.includes(role) ? '' : 'none';
  });

  $('seed-products-btn')?.classList.toggle('hidden', !isAdmin);
  $('export-csv-btn')?.classList.toggle('hidden', !isAdmin);
  renderSubscriptionUI();
}

// ============================================================
// NAVIGATION
// ============================================================
function navigateTo(view) {
  if (!state.profile) return;
  const subInfo = computeSubscriptionInfo(state.subscription);
  if (subInfo.hardLocked) {
    renderSubscriptionUI();
    return;
  }

  const allowed = NAV_ROLES[view] || [];
  if (!allowed.includes(state.profile.role)) {
    toast('You do not have access to that section.', 'error');
    return;
  }

  $$('.view').forEach(v => v.style.display = 'none');
  const target = $(`view-${view}`);
  if (target) target.style.display = '';

  $$('.nav-link').forEach(btn => {
    btn.classList.toggle('nav-link-active', btn.dataset.nav === view);
  });

  if ($('topbar-title')) $('topbar-title').textContent = VIEW_TITLES[view] || 'ALEXAI MiniMart POS';

  $('sidebar')?.classList.add('-translate-x-full');
  if ($('sidebar-backdrop')) $('sidebar-backdrop').style.display = 'none';

  if (view === 'dashboard')   loadDashboard();
  if (view === 'pos')         { renderCategoryPills(); renderProductGrid(); renderCart(); setTimeout(() => $('pos-search')?.focus(), 60); }
  if (view === 'credit')      { initCreditBook(); }
  if (view === 'inventory')   renderInventory();
  if (view === 'sales')       { initSalesFilters(); loadSales(); }
  if (view === 'users')       loadUsers();
  if (view === 'settings')    { populateSettingsForm(); renderSubscriptionUI(); }
}

$$('.nav-link').forEach(btn => {
  btn.addEventListener('click', () => navigateTo(btn.dataset.nav));
});

$('menu-toggle-btn')?.addEventListener('click', () => {
  const sidebar = $('sidebar');
  const backdrop = $('sidebar-backdrop');
  const isOpen = !sidebar.classList.contains('-translate-x-full');
  if (isOpen) {
    sidebar.classList.add('-translate-x-full');
    backdrop.style.display = 'none';
  } else {
    sidebar.classList.remove('-translate-x-full');
    backdrop.style.display = '';
  }
});
$('sidebar-backdrop')?.addEventListener('click', () => {
  $('sidebar').classList.add('-translate-x-full');
  $('sidebar-backdrop').style.display = 'none';
});

// ============================================================
// SETTINGS LISTENER (Tenant-scoped)
// ============================================================
function startSettingsListener() {
  if (state.settingsUnsub) state.settingsUnsub();
  const ref = tenantDoc('settings', 'store');
  state.settingsUnsub = onSnapshot(ref, (snap) => {
    if (snap.exists()) {
      state.settings = { ...state.settings, ...snap.data() };
    }
    if ($('topbar-store-name')) $('topbar-store-name').textContent = state.settings.storeName || 'ALEXAI MiniMart';
    if ($('tax-rate-display')) $('tax-rate-display').textContent = `${state.settings.taxRate || 0}%`;
    if ($('tax-toggle')) {
      state.taxEnabled = !!state.settings.taxEnabled;
      $('tax-toggle').checked = state.taxEnabled;
    }
    if (state.cart.length > 0) renderCart();
    renderSubscriptionUI();
  }, (err) => {
    console.warn('Settings listener warning:', err.code || err.message);
  });
}

// ============================================================
// PRODUCTS LISTENER (Tenant-scoped Real-time)
// ============================================================
function startProductsListener() {
  if (state.productsUnsub) state.productsUnsub();
  const q = query(tenantCol('products'), orderBy('name'));
  state.productsUnsub = onSnapshot(q, (snapshot) => {
    state.products = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    const posVisible = $('view-pos')?.style.display !== 'none';
    const invVisible = $('view-inventory')?.style.display !== 'none';
    if (posVisible) { renderCategoryPills(); renderProductGrid(); }
    if (invVisible) renderInventory();
    if (isAdminRole(state.profile?.role)) {
      $('seed-products-btn')?.classList.toggle('hidden', state.products.length > 0);
    }
    if (state.cart.length > 0) validateCartAgainstStock();
  }, (err) => {
    console.warn('Products listener warning:', err.code || err.message);
  });
}

// ============================================================
// POS: CATEGORIES & PRODUCT GRID
// ============================================================
const CATEGORIES = ['All', 'Drinks', 'Snacks', 'Groceries', 'Household'];

function renderCategoryPills() {
  const container = $('category-pills');
  if (!container) return;
  container.innerHTML = '';
  CATEGORIES.forEach(cat => {
    const btn = document.createElement('button');
    btn.className = 'category-pill' + (state.selectedCategory === cat ? ' category-pill-active' : '');
    btn.textContent = cat;
    btn.addEventListener('click', () => {
      state.selectedCategory = cat;
      renderCategoryPills();
      renderProductGrid();
    });
    container.appendChild(btn);
  });
}

function renderProductGrid() {
  const grid = $('product-grid');
  const empty = $('product-grid-empty');
  if (!grid || !empty) return;
  const search = ($('pos-search')?.value || '').trim().toLowerCase();

  const filtered = state.products.filter(p => {
    if (state.selectedCategory !== 'All' && p.category !== state.selectedCategory) return false;
    if (!search) return true;
    return (p.name || '').toLowerCase().includes(search)
        || (p.barcode || '').toLowerCase().includes(search);
  });

  grid.innerHTML = '';

  if (filtered.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  filtered.forEach(p => {
    const inStock = (p.stock || 0) > 0;
    const lowStock = inStock && (p.stock || 0) <= (p.lowStockThreshold || 10);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'product-card' + (lowStock ? ' product-card-low-stock' : '');
    card.disabled = !inStock;
    card.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <span class="truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">
          ${escapeHtml(p.category || '—')}
        </span>
        <span class="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${inStock ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'}">
          ${inStock ? `${fmtNum(p.stock)} ${escapeHtml(p.unit || '')}` : 'OUT'}
        </span>
      </div>
      <p class="line-clamp-2 text-sm font-bold leading-tight text-slate-800">${escapeHtml(p.name || 'Unnamed')}</p>
      <p class="mt-auto text-base font-extrabold tabular-nums text-brand-600">${fmtMoney(p.sellingPrice)}</p>
    `;
    card.addEventListener('click', () => addToCart(p));
    grid.appendChild(card);
  });
}

$('pos-search')?.addEventListener('input', () => {
  $('pos-search-clear')?.classList.toggle('hidden', !$('pos-search').value);
  renderProductGrid();
});
$('pos-search-clear')?.addEventListener('click', () => {
  $('pos-search').value = '';
  $('pos-search-clear').classList.add('hidden');
  renderProductGrid();
  $('pos-search').focus();
});

$('pos-search')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const val = $('pos-search').value.trim();
    if (!val) return;
    const product = state.products.find(p => (p.barcode || '') === val);
    if (product) {
      addToCart(product, true);
      $('pos-search').value = '';
      $('pos-search-clear').classList.add('hidden');
      renderProductGrid();
      $('pos-search').focus();
    } else {
      renderProductGrid();
    }
  }
  if (e.key === 'Escape') {
    $('pos-search').value = '';
    $('pos-search-clear').classList.add('hidden');
    renderProductGrid();
  }
});

// ============================================================
// POS: CART
// ============================================================
function addToCart(product, silent = false) {
  const stock = product.stock || 0;
  if (stock <= 0) {
    if (!silent) { toast(`"${product.name}" is out of stock.`, 'error'); playBeep(false); }
    return;
  }

  const existing = state.cart.find(i => i.productId === product.id);
  if (existing) {
    if (existing.qty + 1 > stock) {
      toast(`Only ${stock} ${product.unit || 'pcs'} of "${product.name}" in stock.`, 'error');
      playBeep(false);
      return;
    }
    existing.qty += 1;
  } else {
    state.cart.push({
      productId: product.id,
      barcode: product.barcode,
      name: product.name,
      unitPrice: Number(product.sellingPrice) || 0,
      costPrice: Number(product.costPrice) || 0,
      qty: 1,
      unit: product.unit || 'pcs',
      stock: stock
    });
  }
  renderCart();
  if (!silent) playBeep(true);
  toast(`Added "${product.name}"`, 'success', 1200);
}

function updateCartQty(productId, delta) {
  const item = state.cart.find(i => i.productId === productId);
  if (!item) return;
  const product = state.products.find(p => p.id === productId);
  const stock = product?.stock ?? item.stock;

  const newQty = item.qty + delta;
  if (newQty <= 0) {
    state.cart = state.cart.filter(i => i.productId !== productId);
  } else if (newQty > stock) {
    toast(`Only ${stock} ${item.unit} in stock.`, 'error');
    return;
  } else {
    item.qty = newQty;
    item.stock = stock;
    item.unitPrice = Number(product?.sellingPrice) || item.unitPrice;
  }
  renderCart();
}

function removeFromCart(productId) {
  state.cart = state.cart.filter(i => i.productId !== productId);
  renderCart();
}

function validateCartAgainstStock() {
  let changed = false;
  state.cart = state.cart.filter(item => {
    const product = state.products.find(p => p.id === item.productId);
    if (!product) {
      toast(`"${item.name}" is no longer available.`, 'error');
      changed = true;
      return false;
    }
    if ((product.stock || 0) <= 0) {
      toast(`"${item.name}" is out of stock.`, 'error');
      changed = true;
      return false;
    }
    if (item.qty > product.stock) {
      item.qty = product.stock;
      changed = true;
    }
    item.stock = product.stock;
    item.unitPrice = Number(product.sellingPrice) || item.unitPrice;
    return true;
  });
  if (changed) renderCart();
}

function calcTotals() {
  const subtotal = state.cart.reduce((s, i) => s + i.unitPrice * i.qty, 0);
  const discVal = parseFloat($('discount-input')?.value) || 0;
  let discount = state.discountType === 'percent' ? subtotal * (discVal / 100) : discVal;
  discount = Math.max(0, Math.min(discount, subtotal));

  const taxable = subtotal - discount;
  const rate = state.settings.taxEnabled && state.taxEnabled ? Number(state.settings.taxRate) || 0 : 0;
  const tax = taxable * (rate / 100);
  const total = taxable + tax;

  return { subtotal, discount, tax, total, taxRate: rate };
}

function renderCart() {
  const container = $('cart-items');
  const empty = $('cart-empty');
  const countBadge = $('cart-count');
  if (!container || !empty || !countBadge) return;

  countBadge.textContent = state.cart.reduce((s, i) => s + i.qty, 0);

  if (state.cart.length === 0) {
    container.innerHTML = '';
    empty.classList.remove('hidden');
  } else {
    empty.classList.add('hidden');
    container.innerHTML = state.cart.map(item => `
      <div class="cart-item" data-pid="${item.productId}">
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-bold text-slate-800">${escapeHtml(item.name)}</p>
          <p class="text-xs text-slate-500">${fmtMoney(item.unitPrice)} × ${item.qty} ${escapeHtml(item.unit)}</p>
        </div>
        <div class="flex items-center gap-1">
          <button data-action="dec" class="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 transition hover:bg-slate-100">
            <svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" d="M5 12h14"/></svg>
          </button>
          <span class="w-8 text-center text-sm font-bold tabular-nums text-slate-800">${item.qty}</span>
          <button data-action="inc" class="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 transition hover:bg-slate-100">
            <svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" d="M12 5v14m-7-7h14"/></svg>
          </button>
          <button data-action="remove" class="ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-rose-500 transition hover:bg-rose-50">
            <svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
          </button>
        </div>
        <div class="w-20 shrink-0 text-right text-sm font-extrabold tabular-nums text-slate-800">
          ${fmtMoney(item.unitPrice * item.qty)}
        </div>
      </div>
    `).join('');

    container.querySelectorAll('.cart-item').forEach(row => {
      const pid = row.dataset.pid;
      row.querySelector('[data-action="inc"]').addEventListener('click', () => updateCartQty(pid, 1));
      row.querySelector('[data-action="dec"]').addEventListener('click', () => updateCartQty(pid, -1));
      row.querySelector('[data-action="remove"]').addEventListener('click', () => removeFromCart(pid));
    });
  }

  const { subtotal, discount, tax, total, taxRate } = calcTotals();
  if ($('cart-subtotal')) $('cart-subtotal').textContent = fmtNum(subtotal);
  if ($('cart-discount-display')) $('cart-discount-display').textContent = fmtNum(discount);
  if ($('cart-tax-display')) $('cart-tax-display').textContent = fmtNum(tax);
  if ($('cart-total')) $('cart-total').textContent = fmtMoney(total);
  if ($('tax-rate-display')) $('tax-rate-display').textContent = `${taxRate}%`;
  if ($('cart-tax-row')) $('cart-tax-row').style.display = taxRate > 0 ? '' : 'none';

  const subInfo = computeSubscriptionInfo(state.subscription);
  if ($('checkout-btn')) {
    $('checkout-btn').disabled = state.cart.length === 0 || !subInfo.allowCheckout;
  }
}

$('discount-type')?.addEventListener('change', (e) => { state.discountType = e.target.value; renderCart(); });
$('discount-input')?.addEventListener('input', renderCart);
$('tax-toggle')?.addEventListener('change', (e) => { state.taxEnabled = e.target.checked; renderCart(); });
$('clear-cart-btn')?.addEventListener('click', clearCartWithConfirm);

async function clearCartWithConfirm() {
  if (state.cart.length === 0) return;
  const ok = await showConfirm('Clear cart?', 'All items in the current order will be removed.');
  if (!ok) return;
  state.cart = [];
  if ($('discount-input')) $('discount-input').value = '0';
  renderCart();
}

// ============================================================
// USB BARCODE SCANNER & SHORTCUTS
// ============================================================
function isTypingInInput(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function processBarcode(code) {
  const product = state.products.find(p => (p.barcode || '') === code);
  if (!product) { toast(`No product for barcode: ${code}`, 'error'); playBeep(false); return; }
  if ((product.stock || 0) <= 0) { toast(`"${product.name}" is out of stock.`, 'error'); playBeep(false); return; }
  addToCart(product, true);
  playBeep(true);
  toast(`Scanned: ${product.name}`, 'success', 1200);
}

function handleGlobalKeydown(e) {
  if (computeSubscriptionInfo(state.subscription).hardLocked) return;
  if ($('view-pos')?.style.display === 'none') return;
  if (anyModalOpen()) { handleModalShortcuts(e); return; }
  if (handlePOSShortcuts(e) || isTypingInInput(e.target)) return;

  const now = Date.now();
  if (e.key === 'Enter' && state.scannerBuffer.length >= 4) {
    e.preventDefault();
    clearTimeout(state.scannerTimer);
    const code = state.scannerBuffer;
    state.scannerBuffer = '';
    processBarcode(code);
    return;
  }
  if (e.key.length === 1) {
    if (now - state.scannerLastKey > 200) state.scannerBuffer = '';
    state.scannerBuffer += e.key;
    state.scannerLastKey = now;
    clearTimeout(state.scannerTimer);
    state.scannerTimer = setTimeout(() => {
      if (state.scannerBuffer.length >= 4) processBarcode(state.scannerBuffer);
      state.scannerBuffer = '';
    }, 60);
  }
}

function handlePOSShortcuts(e) {
  switch (e.key) {
    case 'F2': e.preventDefault(); $('pos-search')?.focus(); $('pos-search')?.select(); return true;
    case 'F4': e.preventDefault(); $('discount-input')?.focus(); $('discount-input')?.select(); return true;
    case 'F8': e.preventDefault(); clearCartWithConfirm(); return true;
    case 'F9': e.preventDefault(); openPaymentModal(); return true;
    case 'Enter':
      if (e.ctrlKey && state.cart.length > 0) { e.preventDefault(); openPaymentModal(); return true; }
      return false;
    case 'Escape':
      if ($('pos-search')?.value) { $('pos-search').value = ''; $('pos-search-clear')?.classList.add('hidden'); renderProductGrid(); }
      else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      return true;
  }
  return false;
}

function handleModalShortcuts(e) {
  const modalMap = [
    ['payment-modal', () => closeModal('payment-modal')],
    ['receipt-modal', () => closeModal('receipt-modal')],
    ['shortcuts-modal', () => closeModal('shortcuts-modal')],
    ['product-modal', () => closeModal('product-modal')],
    ['user-modal', () => closeModal('user-modal')],
    ['subscription-modal', () => closeModal('subscription-modal')],
    ['confirm-modal', () => resolveConfirm(false)]
  ];
  for (const [id, closeFn] of modalMap) {
    if ($(id)?.style.display === 'flex') {
      if (e.key === 'Escape') { e.preventDefault(); closeFn(); return; }
      if (id === 'payment-modal' && e.key === 'Enter' && (!isTypingInInput(e.target) || e.target.id === 'amount-received')) {
        e.preventDefault(); confirmPayment(); return;
      }
      if (id === 'receipt-modal' && e.ctrlKey && e.key.toLowerCase() === 'p') {
        e.preventDefault(); printReceipt(); return;
      }
    }
  }
}
document.addEventListener('keydown', handleGlobalKeydown);

// ============================================================
// PAYMENT & RECEIPT (WITH CREDIT BOOK INTEGRATION)
// ============================================================
$('checkout-btn')?.addEventListener('click', openPaymentModal);

async function populateCreditPaymentSelect() {
  const select = $('payment-credit-customer');
  if (!select) return;

  if (state.creditCustomers.length === 0) {
    try {
      const snap = await getDocs(query(tenantCol('credit_customers'), orderBy('name')));
      state.creditCustomers = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (err) {
      console.warn('Credit customers fetch warning:', err.message);
    }
  }

  const currentVal = select.value || state.selectedCreditCustomerId || '';
  select.innerHTML = `<option value="">Select customer…</option>` + state.creditCustomers.map(c => {
    const bal = Number(c.balance) || 0;
    return `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name || 'Unnamed')} (${fmtMoney(bal)})</option>`;
  }).join('');

  if (currentVal && state.creditCustomers.some(c => c.id === currentVal)) {
    select.value = currentVal;
  }
}

function openPaymentModal() {
  const subInfo = computeSubscriptionInfo(state.subscription);
  if (!subInfo.allowCheckout) { toast('Subscription expired. Contact platform admin to renew.', 'error'); return; }
  if (state.cart.length === 0) { toast('Cart is empty.', 'info'); return; }
  const { total } = calcTotals();
  if (total <= 0) { toast('Total must be greater than zero.', 'error'); return; }

  state.paymentMethod = 'Cash';
  $('payment-total').textContent = fmtMoney(total);
  $('payment-error').classList.add('hidden');
  $('amount-received').value = '';
  $('payment-change').textContent = fmtNum(0);
  $('payment-credit-fields')?.classList.add('hidden');
  if ($('payment-credit-note')) $('payment-credit-note').value = '';
  populateCreditPaymentSelect();
  $$('#payment-methods .pay-method').forEach(btn => btn.classList.toggle('pay-method-selected', btn.dataset.method === 'Cash'));
  $('payment-cash-fields').style.display = '';
  $('payment-confirm-text').textContent = 'Confirm Payment';
  $('payment-confirm-btn').disabled = false;
  openModal('payment-modal');
  setTimeout(() => $('amount-received')?.focus(), 80);
}

$$('#payment-methods .pay-method').forEach(btn => {
  btn.addEventListener('click', () => {
    state.paymentMethod = btn.dataset.method;
    $$('#payment-methods .pay-method').forEach(b => b.classList.toggle('pay-method-selected', b === btn));
    const isCash = state.paymentMethod === 'Cash';
    const isCredit = state.paymentMethod === 'Credit';
    $('payment-cash-fields').style.display = isCash ? '' : 'none';
    $('payment-credit-fields')?.classList.toggle('hidden', !isCredit);
    if (isCash) {
      $('amount-received').focus();
      updateChangeDue();
    } else if (isCredit) {
      populateCreditPaymentSelect();
      $('amount-received').value = 0;
      $('payment-change').textContent = fmtNum(0);
      $('payment-credit-customer')?.focus();
    } else {
      $('amount-received').value = calcTotals().total;
      $('payment-change').textContent = fmtNum(0);
    }
  });
});

$('amount-received')?.addEventListener('input', updateChangeDue);
function updateChangeDue() {
  const { total } = calcTotals();
  const received = parseFloat($('amount-received').value) || 0;
  $('payment-change').textContent = fmtNum(Math.max(0, received - total));
}

$$('.quick-cash').forEach(btn => {
  btn.addEventListener('click', () => {
    const val = btn.dataset.quickCash;
    const { total } = calcTotals();
    const input = $('amount-received');
    input.value = val === 'exact' ? total : (parseFloat(input.value) || 0) + (parseFloat(val) || 0);
    updateChangeDue();
    input.focus();
  });
});

['payment-cancel-btn', 'payment-cancel-x'].forEach(id => $(id)?.addEventListener('click', () => closeModal('payment-modal')));
$$('#payment-modal [data-close-payment]').forEach(el => el.addEventListener('click', () => closeModal('payment-modal')));

function showPaymentError(msg) {
  const box = $('payment-error');
  box.textContent = msg;
  box.classList.remove('hidden');
}

$('payment-confirm-btn')?.addEventListener('click', confirmPayment);
async function confirmPayment() {
  const subInfo = computeSubscriptionInfo(state.subscription);
  if (!subInfo.allowCheckout) { showPaymentError('Subscription expired. Contact platform admin to renew.'); return; }

  const { subtotal, discount, tax, total } = calcTotals();
  const method = state.paymentMethod;
  let amountReceived = total;
  let creditCustomerId = '';
  let creditNote = '';

  if (method === 'Cash') {
    amountReceived = parseFloat($('amount-received').value) || 0;
    if (amountReceived < total) {
      showPaymentError(`Amount received (${fmtMoney(amountReceived)}) is less than total (${fmtMoney(total)}).`);
      return;
    }
  } else if (method === 'Credit') {
    creditCustomerId = $('payment-credit-customer')?.value || '';
    creditNote = ($('payment-credit-note')?.value || '').trim();
    if (!creditCustomerId) {
      showPaymentError('Please select a credit customer.');
      return;
    }
    amountReceived = 0;
  }
  const changeDue = method === 'Cash' ? Math.max(0, amountReceived - total) : 0;

  const btn = $('payment-confirm-btn');
  btn.disabled = true;
  $('payment-spinner').classList.remove('hidden');
  $('payment-confirm-text').textContent = 'Processing…';
  $('payment-error').classList.add('hidden');

  const salePayload = {
    tenantId: state.tenantId,
    receiptNo: generateReceiptNo(),
    items: state.cart.map(i => ({
      productId: i.productId, barcode: i.barcode, name: i.name, qty: i.qty,
      unitPrice: i.unitPrice, costPrice: i.costPrice, subtotal: i.unitPrice * i.qty
    })),
    subtotal, discount, tax, total, paymentMethod: method, amountReceived, changeDue,
    creditCustomerId: method === 'Credit' ? creditCustomerId : '',
    cashierUid: state.profile.uid,
    cashierName: state.profile.name || state.authUser?.email || 'Unknown'
  };

  try {
    const saleId = await completeSaleTransaction(salePayload, { creditCustomerId, creditNote });
    const snap = await getDoc(tenantDoc('sales', saleId));
    state.currentReceiptSale = { id: saleId, ...snap.data() };
    state.cart = [];
    $('discount-input').value = '0';
    state.taxEnabled = !!state.settings.taxEnabled;
    $('tax-toggle').checked = state.taxEnabled;
    renderCart();
    closeModal('payment-modal');
    renderReceipt(state.currentReceiptSale);
    openModal('receipt-modal');
    toast(method === 'Credit' ? 'Credit sale recorded!' : 'Sale completed!', 'success');
    playBeep(true);
  } catch (err) {
    console.error(err);
    showPaymentError(err.message || 'Sale failed. Please try again.');
    playBeep(false);
  } finally {
    btn.disabled = false;
    $('payment-spinner').classList.add('hidden');
    $('payment-confirm-text').textContent = 'Confirm Payment';
  }
}

async function completeSaleTransaction(saleData, creditMeta = null) {
  const saleRef = doc(tenantCol('sales'));
  const isCreditSale = saleData.paymentMethod === 'Credit' && creditMeta?.creditCustomerId;
  const custRef = isCreditSale ? tenantDoc('credit_customers', creditMeta.creditCustomerId) : null;
  const entryRef = isCreditSale ? doc(tenantCol('credit_entries')) : null;

  await runTransaction(db, async (tx) => {
    const productRefs = saleData.items.map(i => tenantDoc('products', i.productId));
    const reads = [...productRefs.map(ref => tx.get(ref))];
    if (custRef) reads.push(tx.get(custRef));

    const snaps = await Promise.all(reads);
    const productSnaps = snaps.slice(0, productRefs.length);
    const custSnap = custRef ? snaps[productRefs.length] : null;

    productSnaps.forEach((snap, idx) => {
      const item = saleData.items[idx];
      if (!snap.exists()) throw new Error(`Product not found: ${item.name}`);
      const stock = snap.data().stock || 0;
      if (stock < item.qty) throw new Error(`Insufficient stock for "${item.name}" (have ${stock}, need ${item.qty}).`);
    });

    let custData = null;
    let balanceAfter = 0;
    if (isCreditSale) {
      if (!custSnap || !custSnap.exists()) throw new

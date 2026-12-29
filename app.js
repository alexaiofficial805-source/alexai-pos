// ============================================================
// Jan7 MiniMart POS — Application Logic (Firebase v11 modular)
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
const POS_INITIAL_LIMIT = 9;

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
  posExpanded: false,        // See More / See Less state for product grid
  settings: {
    storeName: 'Jan7 MiniMart',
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
  if ($('floating-checkout-btn')) {
    $('floating-checkout-btn').disabled = state.cart.length === 0 || !info.allowCheckout;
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
      state.posExpanded = false;
      $('subscription-banner')?.classList.add('hidden');
      $('floating-checkout-bar')?.classList.add('hidden');
      $('floating-checkout-bar')?.classList.remove('flex');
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

  if ($('topbar-title')) $('topbar-title').textContent = VIEW_TITLES[view] || 'Jan7 MiniMart POS';

  if (view !== 'pos') {
    $('floating-checkout-bar')?.classList.add('hidden');
    $('floating-checkout-bar')?.classList.remove('flex');
  }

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
    if ($('topbar-store-name')) $('topbar-store-name').textContent = state.settings.storeName || 'Jan7 MiniMart';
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
// POS: CATEGORIES & PRODUCT GRID (9 ITEMS + SEE MORE / SEE LESS)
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
      state.posExpanded = false;
      renderCategoryPills();
      renderProductGrid();
    });
    container.appendChild(btn);
  });
}

function renderProductGrid() {
  const grid = $('product-grid');
  const empty = $('product-grid-empty');
  const seeMoreWrap = $('pos-see-more-wrap');
  const seeMoreBtn = $('pos-see-more-btn');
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
    seeMoreWrap?.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');

  const isSearching = search.length > 0;
  const shouldLimit = !isSearching && !state.posExpanded && filtered.length > POS_INITIAL_LIMIT;
  const visible = shouldLimit ? filtered.slice(0, POS_INITIAL_LIMIT) : filtered;

  visible.forEach(p => {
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

  if (seeMoreWrap && seeMoreBtn) {
    if (!isSearching && filtered.length > POS_INITIAL_LIMIT) {
      seeMoreWrap.classList.remove('hidden');
      const hiddenCount = filtered.length - POS_INITIAL_LIMIT;
      seeMoreBtn.textContent = state.posExpanded
        ? 'See Less'
        : `See More (${hiddenCount} more)`;
    } else {
      seeMoreWrap.classList.add('hidden');
    }
  }
}

$('pos-see-more-btn')?.addEventListener('click', () => {
  state.posExpanded = !state.posExpanded;
  renderProductGrid();
});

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

function setCartQty(productId, rawQty) {
  const item = state.cart.find(i => i.productId === productId);
  if (!item) return;
  const product = state.products.find(p => p.id === productId);
  const stock = product?.stock ?? item.stock;

  const parsed = parseInt(rawQty, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    renderCart();
    return;
  }
  if (parsed > stock) {
    toast(`Only ${stock} ${item.unit} in stock.`, 'error');
    item.qty = stock;
  } else {
    item.qty = parsed;
  }
  item.stock = stock;
  item.unitPrice = Number(product?.sellingPrice) || item.unitPrice;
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

  const itemQtySum = state.cart.reduce((s, i) => s + i.qty, 0);
  countBadge.textContent = itemQtySum;
  if ($('mobile-cart-badge')) $('mobile-cart-badge').textContent = itemQtySum;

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
          <button type="button" data-action="dec" class="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 transition hover:bg-slate-100">
            <svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" d="M5 12h14"/></svg>
          </button>
          <input type="number" min="1" max="${item.stock || 999999}" step="1" data-action="qty-input"
                 value="${item.qty}" aria-label="Quantity for ${escapeHtml(item.name)}"
                 class="w-14 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-center text-sm font-bold tabular-nums text-slate-800 outline-none focus:border-brand-500" />
          <button type="button" data-action="inc" class="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 transition hover:bg-slate-100">
            <svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" d="M12 5v14m-7-7h14"/></svg>
          </button>
          <button type="button" data-action="remove" class="ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-rose-500 transition hover:bg-rose-50">
            <svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
          </button>
        </div>
        <div class="w-24 shrink-0 text-right text-sm font-extrabold tabular-nums text-slate-800">
          ${fmtMoney(item.unitPrice * item.qty)}
        </div>
      </div>
    `).join('');

    container.querySelectorAll('.cart-item').forEach(row => {
      const pid = row.dataset.pid;
      row.querySelector('[data-action="inc"]').addEventListener('click', () => updateCartQty(pid, 1));
      row.querySelector('[data-action="dec"]').addEventListener('click', () => updateCartQty(pid, -1));
      row.querySelector('[data-action="remove"]').addEventListener('click', () => removeFromCart(pid));
      const qtyInput = row.querySelector('[data-action="qty-input"]');
      qtyInput?.addEventListener('change', (e) => setCartQty(pid, e.target.value));
      qtyInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          setCartQty(pid, e.target.value);
          $('pos-search')?.focus();
        }
      });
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

  const floatingBar = $('floating-checkout-bar');
  const posVisible = $('view-pos')?.style.display !== 'none';
  if (floatingBar) {
    const show = posVisible && state.cart.length > 0;
    floatingBar.classList.toggle('hidden', !show);
    floatingBar.classList.toggle('flex', show);
    if ($('floating-cart-meta')) $('floating-cart-meta').textContent = `${itemQtySum} item${itemQtySum === 1 ? '' : 's'}`;
    if ($('floating-cart-total')) $('floating-cart-total').textContent = fmtMoney(total);
    if ($('floating-checkout-btn')) $('floating-checkout-btn').disabled = !subInfo.allowCheckout;
  }
}

$('floating-checkout-btn')?.addEventListener('click', openPaymentModal);
$('floating-jump-cart-btn')?.addEventListener('click', () => {
  $('pos-cart-column')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('jump-cart-btn')?.addEventListener('click', () => {
  $('pos-cart-column')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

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
      if (id === 'payment-modal' && e.key === 'Enter' && (!isTypingInInput(e.target) || e.target.id === 'amount-received' || e.target.id === 'payment-credit-pay-now')) {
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
// PAYMENT & RECEIPT (WITH CREDIT BOOK + PAY NOW INTEGRATION)
// ============================================================
$('checkout-btn')?.addEventListener('click', openPaymentModal);

function updateCreditPaymentSummary() {
  const summaryEl = $('payment-credit-summary');
  const select = $('payment-credit-customer');
  if (!summaryEl || !select) return;

  const isCredit = state.paymentMethod === 'Credit';
  const customerId = select.value;
  if (!isCredit || !customerId) {
    summaryEl.classList.add('hidden');
    return;
  }

  const cust = state.creditCustomers.find(c => c.id === customerId);
  const prevCredit = Number(cust?.balance) || 0;
  const { total: todayTotal } = calcTotals();
  const combinedDue = prevCredit + todayTotal;

  const payInput = $('payment-credit-pay-now');
  let payNow = parseFloat(payInput?.value) || 0;
  if (payNow < 0) payNow = 0;
  if (payNow > combinedDue) payNow = combinedDue;

  const remainingDue = Math.max(0, combinedDue - payNow);

  if ($('credit-prev-balance')) $('credit-prev-balance').textContent = fmtMoney(prevCredit);
  if ($('credit-today-total')) $('credit-today-total').textContent = fmtMoney(todayTotal);
  if ($('credit-combined-total')) $('credit-combined-total').textContent = fmtMoney(combinedDue);
  if ($('credit-remaining-due')) $('credit-remaining-due').textContent = fmtMoney(remainingDue);

  summaryEl.classList.remove('hidden');
}

$('payment-credit-customer')?.addEventListener('change', () => {
  if ($('payment-credit-pay-now')) $('payment-credit-pay-now').value = '';
  updateCreditPaymentSummary();
});
$('payment-credit-pay-now')?.addEventListener('input', updateCreditPaymentSummary);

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
  updateCreditPaymentSummary();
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
  $('payment-credit-summary')?.classList.add('hidden');
  if ($('payment-credit-pay-now')) $('payment-credit-pay-now').value = '';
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
      $('payment-credit-summary')?.classList.add('hidden');
      $('amount-received').focus();
      updateChangeDue();
    } else if (isCredit) {
      populateCreditPaymentSelect();
      $('amount-received').value = 0;
      $('payment-change').textContent = fmtNum(0);
      $('payment-credit-customer')?.focus();
    } else {
      $('payment-credit-summary')?.classList.add('hidden');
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
  let creditPayNow = 0;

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
    const cust = state.creditCustomers.find(c => c.id === creditCustomerId);
    const prevCredit = Number(cust?.balance) || 0;
    const maxPay = prevCredit + total;
    creditPayNow = Math.max(0, Math.min(maxPay, parseFloat($('payment-credit-pay-now')?.value) || 0));
    amountReceived = creditPayNow;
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
    creditPaidNow: method === 'Credit' ? creditPayNow : 0,
    cashierUid: state.profile.uid,
    cashierName: state.profile.name || state.authUser?.email || 'Unknown'
  };

  try {
    const saleId = await completeSaleTransaction(salePayload, { creditCustomerId, creditNote, creditPayNow });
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
  const payNowAmt = isCreditSale ? Math.max(0, Number(creditMeta?.creditPayNow) || 0) : 0;
  const settleEntryRef = isCreditSale && payNowAmt > 0 ? doc(tenantCol('credit_entries')) : null;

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
    let previousCreditBalance = 0;
    let combinedBeforePay = 0;
    let balanceAfter = 0;
    let appliedPayNow = 0;
    if (isCreditSale) {
      if (!custSnap || !custSnap.exists()) throw new Error('Selected credit customer not found.');
      custData = custSnap.data();
      previousCreditBalance = Number(custData.balance) || 0;
      combinedBeforePay = previousCreditBalance + (Number(saleData.total) || 0);
      appliedPayNow = Math.min(combinedBeforePay, payNowAmt);
      balanceAfter = Math.max(0, combinedBeforePay - appliedPayNow);
    }

    productSnaps.forEach((snap, idx) => {
      tx.update(productRefs[idx], { stock: snap.data().stock - saleData.items[idx].qty, updatedAt: serverTimestamp() });
    });

    tx.set(saleRef, {
      ...saleData,
      creditCustomerName: isCreditSale ? (custData.name || '') : '',
      previousCreditBalance: isCreditSale ? previousCreditBalance : 0,
      combinedCreditTotal: isCreditSale ? combinedBeforePay : 0,
      creditPaidNow: isCreditSale ? appliedPayNow : 0,
      creditRemainingAfter: isCreditSale ? balanceAfter : 0,
      createdAt: serverTimestamp()
    });

    if (isCreditSale) {
      tx.update(custRef, {
        balance: balanceAfter,
        updatedAt: serverTimestamp()
      });

      tx.set(entryRef, {
        customerId: creditMeta.creditCustomerId,
        customerName: custData.name || '',
        delta: Number(saleData.total) || 0,
        balanceAfter: combinedBeforePay,
        note: creditMeta.creditNote || `Receipt ${saleData.receiptNo}`,
        receiptNo: saleData.receiptNo,
        createdByUid: state.profile?.uid || '',
        createdByName: state.profile?.name || state.authUser?.email || 'Unknown',
        createdAt: serverTimestamp()
      });

      if (settleEntryRef && appliedPayNow > 0) {
        tx.set(settleEntryRef, {
          customerId: creditMeta.creditCustomerId,
          customerName: custData.name || '',
          delta: -appliedPayNow,
          balanceAfter,
          note: `Paid at checkout (${saleData.receiptNo})`,
          receiptNo: saleData.receiptNo,
          createdByUid: state.profile?.uid || '',
          createdByName: state.profile?.name || state.authUser?.email || 'Unknown',
          createdAt: serverTimestamp()
        });
      }
    }
  });
  return saleRef.id;
}

function renderReceipt(sale) {
  const container = $('receipt-content');
  if (!sale) { container.innerHTML = '<p class="r-center">No receipt data.</p>'; return; }
  const s = state.settings;
  const itemsHtml = sale.items.map(it => `
    <tr>
      <td style="width:60%"><div class="r-bold">${escapeHtml(it.name)}</div><div style="font-size:10px;color:#333">${it.qty} ${escapeHtml(it.unit || 'pcs')} × ${fmtNum(it.unitPrice)}</div></td>
      <td class="r-right r-bold" style="vertical-align:middle">${fmtNum(it.subtotal)}</td>
    </tr>
  `).join('');

  const isCredit = sale.paymentMethod === 'Credit';
  const prevCredit = Number(sale.previousCreditBalance) || 0;
  const todaySale = Number(sale.total) || 0;
  const combinedDue = sale.combinedCreditTotal !== undefined
    ? Number(sale.combinedCreditTotal) || 0
    : prevCredit + todaySale;
  const paidNow = Number(sale.creditPaidNow) || 0;
  const remainingDue = sale.creditRemainingAfter !== undefined
    ? Number(sale.creditRemainingAfter) || 0
    : Math.max(0, combinedDue - paidNow);

  const creditBlockHtml = isCredit ? `
    <hr/>
    <div style="font-size:11px">
      <div style="display:flex;justify-content:space-between"><span>Previous Credit</span><span>${fmtNum(prevCredit)}</span></div>
      <div style="display:flex;justify-content:space-between"><span>Today's Purchase</span><span>${fmtNum(todaySale)}</span></div>
      <div style="display:flex;justify-content:space-between;font-weight:700;margin-top:2px;border-top:1px dashed #000;padding-top:2px"><span>Total Combined Due</span><span>${fmtNum(combinedDue)}</span></div>
      ${paidNow > 0 ? `<div style="display:flex;justify-content:space-between;color:#047857;font-weight:700"><span>Paid Now</span><span>-${fmtNum(paidNow)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-weight:800;font-size:13px;margin-top:3px;border-top:1px dashed #000;padding-top:3px"><span>REMAINING DUE</span><span>${s.currency || 'Ks'} ${fmtNum(remainingDue)}</span></div>
    </div>
  ` : '';

  container.innerHTML = `
    <div class="r-center"><h2>${escapeHtml(s.storeName || 'Jan7 MiniMart')}</h2>${s.address ? `<p style="font-size:10px">${escapeHtml(s.address)}</p>` : ''}${s.phone ? `<p style="font-size:10px">Tel: ${escapeHtml(s.phone)}</p>` : ''}</div>
    <hr/><div style="font-size:11px"><div><span class="r-bold">Receipt:</span> ${escapeHtml(sale.receiptNo || '—')}</div><div><span class="r-bold">Date:</span> ${fmtDateTime(sale.createdAt)}</div><div><span class="r-bold">Cashier:</span> ${escapeHtml(sale.cashierName || '—')}</div>${sale.creditCustomerName ? `<div><span class="r-bold">Credit To:</span> ${escapeHtml(sale.creditCustomerName)}</div>` : ''}</div>
    <hr/><table><thead><tr><th style="text-align:left">Item</th><th class="r-right">Amount</th></tr></thead><tbody>${itemsHtml}</tbody></table>
    <hr/><div style="font-size:11px">
      <div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>${fmtNum(sale.subtotal)}</span></div>
      ${sale.discount > 0 ? `<div style="display:flex;justify-content:space-between"><span>Discount</span><span>-${fmtNum(sale.discount)}</span></div>` : ''}
      ${sale.tax > 0 ? `<div style="display:flex;justify-content:space-between"><span>Tax</span><span>${fmtNum(sale.tax)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-weight:800;font-size:14px;margin-top:4px;border-top:1px dashed #000;padding-top:4px"><span>TOTAL</span><span>${s.currency || 'Ks'} ${fmtNum(sale.total)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-top:4px"><span>Payment</span><span>${escapeHtml(sale.paymentMethod || '—')}</span></div>
      ${!isCredit ? `
        <div style="display:flex;justify-content:space-between"><span>Received</span><span>${fmtNum(sale.amountReceived)}</span></div>
        <div style="display:flex;justify-content:space-between"><span>Change</span><span>${fmtNum(sale.changeDue)}</span></div>
      ` : ''}
    </div>${creditBlockHtml}<hr/><p class="r-center" style="font-size:10px">${escapeHtml(s.receiptFooter || 'Thank you for shopping with us!')}</p>
  `;
}

$('close-receipt-x')?.addEventListener('click', () => closeModal('receipt-modal'));
$$('#receipt-modal [data-close-receipt]').forEach(el => el.addEventListener('click', () => closeModal('receipt-modal')));
$('new-sale-btn')?.addEventListener('click', () => { closeModal('receipt-modal'); navigateTo('pos'); });
$('print-receipt-btn')?.addEventListener('click', printReceipt);

function printReceipt() {
  const content = $('receipt-content');
  if (!content) return;
  const win = window.open('', '_blank', 'width=420,height=640');
  if (!win) { toast('Please allow popups to print the receipt.', 'error'); return; }
  win.document.write(`<!DOCTYPE html><html><head><title>Receipt</title><style>@page{size:80mm auto;margin:0}*{box-sizing:border-box}body{font-family:'Courier New',ui-monospace,monospace;font-size:12px;line-height:1.45;margin:0;padding:4mm;width:80mm;color:#000}h2{font-size:15px;font-weight:800;margin:0 0 2px}p{margin:1px 0}hr{border:none;border-top:1px dashed #000;margin:6px 0}table{width:100%;border-collapse:collapse}th,td{padding:2px 0;font-size:11px;vertical-align:top}.r-center{text-align:center}.r-right{text-align:right}.r-bold{font-weight:700}</style></head><body>${content.innerHTML}</body></html>`);
  win.document.close();
  win.onload = () => { win.focus(); win.print(); setTimeout(() => win.close(), 400); };
}

// ============================================================
// SHORTCUTS, INVENTORY, SALES, USERS, SETTINGS, DASHBOARD, SEED
// ============================================================
$('shortcuts-btn')?.addEventListener('click', () => openModal('shortcuts-modal'));
$('close-shortcuts-x')?.addEventListener('click', () => closeModal('shortcuts-modal'));
$$('#shortcuts-modal [data-close-shortcuts]').forEach(el => el.addEventListener('click', () => closeModal('shortcuts-modal')));

$('add-product-btn')?.addEventListener('click', () => openProductForm());
$('inventory-search')?.addEventListener('input', renderInventory);

function renderInventory() {
  const tbody = $('inventory-tbody');
  const empty = $('inventory-empty');
  if (!tbody || !empty) return;
  const filter = ($('inventory-search')?.value || '').trim().toLowerCase();
  const list = state.products.filter(p => !filter || (p.name || '').toLowerCase().includes(filter) || (p.barcode || '').toLowerCase().includes(filter) || (p.category || '').toLowerCase().includes(filter));
  if ($('inventory-count')) $('inventory-count').textContent = `${state.products.length} product${state.products.length === 1 ? '' : 's'}`;
  if (list.length === 0) { tbody.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  tbody.innerHTML = list.map(p => {
    const low = (p.stock || 0) <= (p.lowStockThreshold || 10);
    return `<tr class="${low ? 'bg-amber-50' : ''}"><td class="px-4 py-3 font-mono text-xs text-slate-600">${escapeHtml(p.barcode || '—')}</td><td class="px-4 py-3"><p class="font-bold text-slate-800">${escapeHtml(p.name || '—')}</p>${low ? '<span class="mt-0.5 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-700">Low Stock</span>' : ''}</td><td class="px-4 py-3 text-slate-600">${escapeHtml(p.category || '—')}</td><td class="px-4 py-3 text-right tabular-nums text-slate-600">${fmtNum(p.costPrice)}</td><td class="px-4 py-3 text-right font-bold tabular-nums text-slate-800">${fmtNum(p.sellingPrice)}</td><td class="px-4 py-3 text-center"><span class="rounded-md px-2 py-1 text-xs font-bold tabular-nums ${low ? 'bg-amber-100 text-amber-800' : 'bg-emerald-50 text-emerald-700'}">${fmtNum(p.stock)}</span></td><td class="px-4 py-3 text-slate-600">${escapeHtml(p.unit || '—')}</td><td class="px-4 py-3"><div class="flex justify-end gap-1.5"><button data-action="edit" data-id="${p.id}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">Edit</button><button data-action="delete" data-id="${p.id}" class="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-bold text-rose-600 hover:bg-rose-50">Delete</button></div></td></tr>`;
  }).join('');
  tbody.querySelectorAll('[data-action="edit"]').forEach(btn => btn.addEventListener('click', () => { const p = state.products.find(x => x.id === btn.dataset.id); if (p) openProductForm(p); }));
  tbody.querySelectorAll('[data-action="delete"]').forEach(btn => btn.addEventListener('click', () => deleteProduct(btn.dataset.id)));
}

function openProductForm(product = null) {
  $('product-modal-title').textContent = product ? 'Edit Product' : 'Add Product';
  $('product-id').value = product?.id || '';
  $('product-barcode').value = product?.barcode || '';
  $('product-name').value = product?.name || '';
  $('product-category').value = product?.category || 'Drinks';
  $('product-cost').value = product?.costPrice ?? '';
  $('product-price').value = product?.sellingPrice ?? '';
  $('product-stock').value = product?.stock ?? '';
  $('product-threshold').value = product?.lowStockThreshold ?? 10;
  $('product-unit').value = product?.unit || 'pcs';
  $('product-error').classList.add('hidden');
  openModal('product-modal');
  setTimeout(() => $('product-barcode')?.focus(), 80);
}

['product-cancel-btn', 'product-close-x'].forEach(id => $(id)?.addEventListener('click', () => closeModal('product-modal')));
$$('#product-modal [data-close-product]').forEach(el => el.addEventListener('click', () => closeModal('product-modal')));

$('product-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('product-id').value;
  const data = {
    barcode: $('product-barcode').value.trim(), name: $('product-name').value.trim(), category: $('product-category').value,
    costPrice: parseFloat($('product-cost').value) || 0, sellingPrice: parseFloat($('product-price').value) || 0,
    stock: parseInt($('product-stock').value, 10) || 0, lowStockThreshold: parseInt($('product-threshold').value, 10) || 10,
    unit: $('product-unit').value.trim() || 'pcs', updatedAt: serverTimestamp()
  };
  if (!data.barcode || !data.name) { $('product-error').textContent = 'Barcode and name are required.'; $('product-error').classList.remove('hidden'); return; }
  if (state.products.some(p => p.barcode === data.barcode && p.id !== id)) {
    $('product-error').textContent = `Barcode "${data.barcode}" is already in use.`; $('product-error').classList.remove('hidden'); return; }
  $('product-save-btn').disabled = true;
  try {
    if (id) { await updateDoc(tenantDoc('products', id), data); toast('Product updated.', 'success'); }
    else { data.createdAt = serverTimestamp(); await addDoc(tenantCol('products'), data); toast('Product added.', 'success'); }
    closeModal('product-modal');
  } catch (err) { $('product-error').textContent = err.message || 'Save failed.'; $('product-error').classList.remove('hidden'); }
  finally { $('product-save-btn').disabled = false; }
});

async function deleteProduct(id) {
  const p = state.products.find(x => x.id === id);
  if (!p || !(await showConfirm('Delete product?', `"${p.name}" will be removed.`))) return;
  try { await deleteDoc(tenantDoc('products', id)); toast('Product deleted.', 'success'); }
  catch (err) { toast('Delete failed: ' + err.message, 'error'); }
}

$('sales-refresh-btn')?.addEventListener('click', loadSales);
$('export-csv-btn')?.addEventListener('click', exportSalesCsv);

function initSalesFilters() {
  const localIso = toLocalIsoDate(new Date());
  if ($('sales-date-from')) $('sales-date-from').value = localIso;
  if ($('sales-date-to')) $('sales-date-to').value = localIso;
}

async function loadSales() {
  const fromDate = startOfDay(new Date(`${$('sales-date-from')?.value || toLocalIsoDate()}T00:00:00`));
  const toDate = endOfDay(new Date(`${$('sales-date-to')?.value || toLocalIsoDate()}T23:59:59`));
  if ($('sales-scope-note')) {
    $('sales-scope-note').textContent = state.profile.role === 'cashier'
      ? 'Showing your sales from today (cashiers see own records only).'
      : `Showing sales from ${fmtDate(fromDate)} to ${fmtDate(toDate)}.`;
  }
  try {
    const q = query(tenantCol('sales'), where('createdAt', '>=', Timestamp.fromDate(fromDate)), where('createdAt', '<=', Timestamp.fromDate(toDate)), orderBy('createdAt', 'desc'), limit(500));
    const snap = await getDocs(q);
    let sales = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (state.profile.role === 'cashier') sales = sales.filter(s => s.cashierUid === state.profile.uid);
    const payFilter = $('sales-payment-filter')?.value;
    if (payFilter && payFilter !== 'all') sales = sales.filter(s => s.paymentMethod === payFilter);
    const term = ($('sales-search')?.value || '').trim().toLowerCase();
    if (term) sales = sales.filter(s => (s.receiptNo || '').toLowerCase().includes(term) || (s.cashierName || '').toLowerCase().includes(term));
    state.salesCache = sales;
    renderSalesTable(sales);
  } catch (err) {
    console.error(err);
    toast(err.code === 'failed-precondition' ? 'Firestore index required for sales.' : 'Failed to load sales: ' + err.message, 'error');
    state.salesCache = [];
    renderSalesTable([]);
  }
}

['sales-date-from', 'sales-date-to', 'sales-payment-filter'].forEach(id => $(id)?.addEventListener('change', loadSales));
$('sales-search')?.addEventListener('input', debounce(loadSales, 300));

function renderSalesTable(sales) {
  const tbody = $('sales-tbody');
  const empty = $('sales-empty');
  if (!tbody || !empty) return;
  const totalRevenue = sales.reduce((s, x) => s + (Number(x.total) || 0), 0);
  const totalProfit = sales.reduce((s, x) => s + (x.items || []).reduce((sum, it) => sum + ((Number(it.unitPrice) || 0) - (Number(it.costPrice) || 0)) * (Number(it.qty) || 0), 0), 0);
  if ($('sales-total-count')) $('sales-total-count').textContent = fmtNum(sales.length);
  if ($('sales-total-revenue')) $('sales-total-revenue').textContent = fmtMoney(totalRevenue);
  if ($('sales-total-profit')) $('sales-total-profit').textContent = fmtMoney(totalProfit);
  if (sales.length === 0) { tbody.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  tbody.innerHTML = sales.map(s => `<tr class="hover:bg-slate-50"><td class="px-4 py-3 font-mono text-xs font-bold text-slate-700">${escapeHtml(s.receiptNo || '—')}</td><td class="px-4 py-3 text-slate-600">${fmtDateTime(s.createdAt)}</td><td class="px-4 py-3 text-slate-600">${escapeHtml(s.cashierName || '—')}</td><td class="px-4 py-3 text-center tabular-nums text-slate-600">${(s.items || []).reduce((sum, it) => sum + (Number(it.qty) || 0), 0)}</td><td class="px-4 py-3"><span class="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">${escapeHtml(s.paymentMethod || '—')}</span></td><td class="px-4 py-3 text-right font-extrabold tabular-nums text-slate-800">${fmtMoney(s.total)}</td><td class="px-4 py-3"><div class="flex justify-end gap-1.5"><button data-action="view" data-id="${s.id}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">Receipt</button></div></td></tr>`).join('');
  tbody.querySelectorAll('[data-action="view"]').forEach(btn => btn.addEventListener('click', () => reprintSale(btn.dataset.id)));
}

async function reprintSale(saleId) {
  try {
    const snap = await getDoc(tenantDoc('sales', saleId));
    if (!snap.exists()) { toast('Sale not found.', 'error'); return; }
    state.currentReceiptSale = { id: snap.id, ...snap.data() };
    renderReceipt(state.currentReceiptSale);
    openModal('receipt-modal');
  } catch (err) { toast('Could not load sale: ' + err.message, 'error'); }
}

function exportSalesCsv() {
  if (!isAdminRole(state.profile.role)) return;
  if (state.salesCache.length === 0) { toast('No sales to export.', 'info'); return; }
  const header = ['Receipt No', 'Date', 'Cashier', 'Payment', 'Subtotal', 'Discount', 'Tax', 'Total', 'Items', 'Profit'];
  const csvRows = [header.join(',')];
  state.salesCache.forEach(s => {
    const itemCount = (s.items || []).reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
    const profit = (s.items || []).reduce((sum, it) => sum + ((Number(it.unitPrice) || 0) - (Number(it.costPrice) || 0)) * (Number(it.qty) || 0), 0);
    csvRows.push([s.receiptNo || '', fmtDateTime(s.createdAt), s.cashierName || '', s.paymentMethod || '', Number(s.subtotal) || 0, Number(s.discount) || 0, Number(s.tax) || 0, Number(s.total) || 0, itemCount, profit].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
  });
  const blob = new Blob(['\ufeff' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = `alexai-sales-${state.tenantId}-${toLocalIsoDate()}.csv`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
  toast('CSV exported.', 'success');
}

let usersUnsub = null;
function loadUsers() {
  if (usersUnsub) usersUnsub();
  usersUnsub = onSnapshot(query(collection(db, 'users'), orderBy('createdAt', 'desc')), (snap) => {
    const users = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
    const tbody = $('users-tbody'); const empty = $('users-empty');
    if (!tbody || !empty) return;
    if (users.length === 0) { tbody.innerHTML = ''; empty.classList.remove('hidden'); return; }
    empty.classList.add('hidden');
    tbody.innerHTML = users.map(u => `<tr class="hover:bg-slate-50"><td class="px-4 py-3 font-bold text-slate-800">${escapeHtml(u.name || '—')}</td><td class="px-4 py-3 text-slate-600">${escapeHtml(u.email || '—')}</td><td class="px-4 py-3"><span class="rounded-full px-2 py-0.5 text-[11px] font-bold ${isAdminRole(u.role) ? 'bg-brand-100 text-brand-700' : 'bg-slate-100 text-slate-600'}">${escapeHtml(u.role || '—')}</span></td><td class="px-4 py-3"><span class="rounded-full px-2 py-0.5 text-[11px] font-bold ${u.active !== false ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'}">${u.active !== false ? 'Active' : 'Disabled'}</span></td><td class="px-4 py-3"><div class="flex justify-end gap-1.5"><button data-action="toggle" data-uid="${u.uid}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">${u.active !== false ? 'Disable' : 'Enable'}</button><button data-action="edit" data-uid="${u.uid}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">Edit</button></div></td></tr>`).join('');
    tbody.querySelectorAll('[data-action="toggle"]').forEach(btn => btn.addEventListener('click', () => toggleUserActive(btn.dataset.uid)));
    tbody.querySelectorAll('[data-action="edit"]').forEach(btn => btn.addEventListener('click', () => { const u = users.find(x => x.uid === btn.dataset.uid); if (u) openUserForm(u); }));
  }, (err) => toast('Could not load users: ' + err.message, 'error'));
}

async function toggleUserActive(uid) {
  if (uid === state.profile.uid) { toast('You cannot disable your own account.', 'error'); return; }
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return;
    await updateDoc(doc(db, 'users', uid), { active: !(snap.data().active !== false) });
    toast('User updated.', 'success');
  } catch (err) { toast('Failed: ' + err.message, 'error'); }
}

$('add-user-btn')?.addEventListener('click', () => openUserForm());
function openUserForm(user = null) {
  const isEdit = !!user;
  $('user-modal-title').textContent = isEdit ? 'Edit User' : 'Add User';
  $('user-uid').value = user?.uid || '';
  $('user-name-input').value = user?.name || '';
  $('user-email-input').value = user?.email || '';
  $('user-email-input').disabled = isEdit;
  $('user-password-input').value = '';
  $('user-password-row').style.display = isEdit ? 'none' : '';
  $('user-role-select').value = user?.role || 'cashier';
  $('user-active-checkbox').checked = user ? (user.active !== false) : true;
  $('user-error').classList.add('hidden');
  openModal('user-modal');
  setTimeout(() => $('user-name-input')?.focus(), 80);
}

['user-cancel-btn', 'user-close-x'].forEach(id => $(id)?.addEventListener('click', () => closeModal('user-modal')));
$$('#user-modal [data-close-user]').forEach(el => el.addEventListener('click', () => closeModal('user-modal')));

function getSecondaryAuth() {
  if (state.secondaryAuth) return state.secondaryAuth;
  state.secondaryAuth = getAuth(initializeApp(firebaseConfig, 'ALEXAI-Secondary'));
  return state.secondaryAuth;
}

$('user-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const uid = $('user-uid').value;
  const name = $('user-name-input').value.trim();
  const email = $('user-email-input').value.trim();
  const role = $('user-role-select').value;
  const active = $('user-active-checkbox').checked;
  const password = $('user-password-input').value;
  if (!name || !email) { $('user-error').textContent = 'Name and email are required.'; $('user-error').classList.remove('hidden'); return; }
  if (!uid && password.length < 6) { $('user-error').textContent = 'Password must be at least 6 characters.'; $('user-error').classList.remove('hidden'); return; }
  $('user-save-btn').disabled = true;
  try {
    if (uid) { await updateDoc(doc(db, 'users', uid), { name, role, active }); toast('User updated.', 'success'); }
    else {
      const sec = getSecondaryAuth();
      const cred = await createUserWithEmailAndPassword(sec, email, password);
      await signOut(sec);
      await setDoc(doc(db, 'users', cred.user.uid), { name, email, role, active, allowedTenantIds: { [state.tenantId]: true }, createdAt: serverTimestamp() });
      toast('User created.', 'success');
    }
    closeModal('user-modal');
  } catch (err) { $('user-error').textContent = err.message || 'Save failed.'; $('user-error').classList.remove('hidden'); }
  finally { $('user-save-btn').disabled = false; }
});

function populateSettingsForm() {
  const s = state.settings;
  $('store-name').value = s.storeName || '';
  $('store-address').value = s.address || '';
  $('store-phone').value = s.phone || '';
  $('store-currency').value = s.currency || 'Ks';
  $('store-footer').value = s.receiptFooter || '';
  $('tax-enabled').checked = !!s.taxEnabled;
  $('tax-rate').value = s.taxRate ?? 0;
  $('settings-saved-note')?.classList.add('hidden');
}

$('settings-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  $('settings-save-btn').disabled = true;
  try {
    await setDoc(tenantDoc('settings', 'store'), {
      storeName: $('store-name').value.trim() || 'Jan7 MiniMart',
      address: $('store-address').value.trim(),
      phone: $('store-phone').value.trim(),
      currency: $('store-currency').value.trim() || 'Ks',
      receiptFooter: $('store-footer').value.trim(),
      taxEnabled: $('tax-enabled').checked,
      taxRate: parseFloat($('tax-rate').value) || 0,
      updatedAt: serverTimestamp()
    }, { merge: true });
    $('settings-saved-note')?.classList.remove('hidden');
    toast('Settings saved.', 'success');
    setTimeout(() => $('settings-saved-note')?.classList.add('hidden'), 2500);
  } catch (err) { toast('Save failed: ' + err.message, 'error'); }
  finally { $('settings-save-btn').disabled = false; }
});

$('dashboard-refresh-btn')?.addEventListener('click', loadDashboard);

async function loadDashboard() {
  if (!isAdminRole(state.profile.role)) return;
  if ($('dashboard-date')) $('dashboard-date').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const lowStock = state.products.filter(p => (p.stock || 0) <= (p.lowStockThreshold || 10));
  if ($('kpi-lowstock')) $('kpi-lowstock').textContent = fmtNum(lowStock.length);
  try {
    const snap = await getDocs(query(tenantCol('sales'), where('createdAt', '>=', Timestamp.fromDate(startOfDay())), where('createdAt', '<=', Timestamp.fromDate(endOfDay())), orderBy('createdAt', 'desc')));
    const sales = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const totalSales = sales.reduce((s, x) => s + (Number(x.total) || 0), 0);
    let profit = 0;
    const productSales = {};
    sales.forEach(s => (s.items || []).forEach(it => {
      profit += ((Number(it.unitPrice) || 0) - (Number(it.costPrice) || 0)) * (Number(it.qty) || 0);
      if (!productSales[it.productId]) productSales[it.productId] = { name: it.name, qty: 0, revenue: 0 };
      productSales[it.productId].qty += Number(it.qty) || 0;
      productSales[it.productId].revenue += Number(it.subtotal) || 0;
    }));
    if ($('kpi-sales')) $('kpi-sales').textContent = fmtMoney(totalSales);
    if ($('kpi-orders')) $('kpi-orders').textContent = fmtNum(sales.length);
    if ($('kpi-profit')) $('kpi-profit').textContent = fmtMoney(profit);
    const top = Object.values(productSales).sort((a, b) => b.qty - a.qty).slice(0, 5);
    if ($('top-products-list')) $('top-products-list').innerHTML = top.length === 0 ? '<div class="p-6 text-center text-sm text-slate-400">No sales yet today.</div>' : top.map((p, i) => `<div class="flex items-center gap-3 px-3 py-2.5"><span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-sm font-extrabold text-brand-700">${i + 1}</span><div class="min-w-0 flex-1"><p class="truncate text-sm font-bold text-slate-800">${escapeHtml(p.name)}</p><p class="text-xs text-slate-500">${fmtNum(p.qty)} sold</p></div><p class="shrink-0 text-sm font-extrabold tabular-nums text-emerald-600">${fmtMoney(p.revenue)}</p></div>`).join('');
    const recent = sales.slice(0, 10);
    if ($('recent-sales-list')) {
      $('recent-sales-list').innerHTML = recent.length === 0 ? '<div class="p-6 text-center text-sm text-slate-400">No transactions yet.</div>' : recent.map(s => `<button data-id="${s.id}" class="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50"><div class="min-w-0 flex-1"><p class="truncate font-mono text-xs font-bold text-slate-700">${escapeHtml(s.receiptNo || '—')}</p><p class="text-xs text-slate-500">${fmtDateTime(s.createdAt)} · ${escapeHtml(s.cashierName || '—')}</p></div><div class="text-right"><p class="text-sm font-extrabold tabular-nums text-slate-800">${fmtMoney(s.total)}</p><p class="text-[10px] font-bold uppercase text-slate-400">${escapeHtml(s.paymentMethod || '')}</p></div></button>`).join('');
      $('recent-sales-list').querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => reprintSale(btn.dataset.id)));
    }
  } catch (err) {
    console.error(err);
    toast(err.code === 'failed-precondition' ? 'Firestore index required for dashboard.' : 'Could not load dashboard: ' + err.message, 'error');
  }
}

const SAMPLE_PRODUCTS = [
  { barcode: '8850001', name: 'Shwe Taung Drinking Water 500ml', category: 'Drinks',    costPrice: 250,   sellingPrice: 400,   stock: 120, lowStockThreshold: 20, unit: 'bottle' },
  { barcode: '8850002', name: 'Coca-Cola 330ml',                 category: 'Drinks',    costPrice: 700,   sellingPrice: 1000,  stock: 60,  lowStockThreshold: 12, unit: 'can' },
  { barcode: '8850003', name: 'Oishi Green Tea 500ml',           category: 'Drinks',    costPrice: 800,   sellingPrice: 1200,  stock: 45,  lowStockThreshold: 10, unit: 'bottle' },
  { barcode: '8850004', name: 'Pepsi 330ml',                     category: 'Drinks',    costPrice: 700,   sellingPrice: 1000,  stock: 50,  lowStockThreshold: 12, unit: 'can' },
  { barcode: '8850005', name: "Lay's Potato Chips 50g",          category: 'Snacks',    costPrice: 900,   sellingPrice: 1500,  stock: 40,  lowStockThreshold: 10, unit: 'pack' },
  { barcode: '8850006', name: 'Oreo Cookies 133g',               category: 'Snacks',    costPrice: 1200,  sellingPrice: 1800,  stock: 35,  lowStockThreshold: 8,  unit: 'pack' },
  { barcode: '8850007', name: 'Pocky Chocolate 47g',             category: 'Snacks',    costPrice: 1000,  sellingPrice: 1600,  stock: 30,  lowStockThreshold: 8,  unit: 'box' },
  { barcode: '8850008', name: 'Myanmar Rice 5kg',                category: 'Groceries', costPrice: 12000, sellingPrice: 15500, stock: 25,  lowStockThreshold: 5,  unit: 'bag' },
  { barcode: '8850009', name: 'Cooking Oil 1L',                  category: 'Groceries', costPrice: 4500,  sellingPrice: 5500,  stock: 40,  lowStockThreshold: 8,  unit: 'bottle' },
  { barcode: '8850010', name: 'Salt 500g',                       category: 'Groceries', costPrice: 500,   sellingPrice: 800,   stock: 80,  lowStockThreshold: 15, unit: 'pack' },
  { barcode: '8850011', name: 'Dish Soap 500ml',                 category: 'Household', costPrice: 2000,  sellingPrice: 2800,  stock: 50,  lowStockThreshold: 10, unit: 'bottle' },
  { barcode: '8850012', name: 'Laundry Powder 1kg',              category: 'Household', costPrice: 3500,  sellingPrice: 4500,  stock: 30,  lowStockThreshold: 6,  unit: 'pack' }
];

$('seed-products-btn')?.addEventListener('click', seedProducts);
async function seedProducts() {
  if (!isAdminRole(state.profile?.role) || state.products.length > 0) return;
  if (!(await showConfirm('Seed sample products?', `Add ${SAMPLE_PRODUCTS.length} sample items?`))) return;
  $('seed-products-btn').disabled = true;
  try {
    for (const p of SAMPLE_PRODUCTS) await addDoc(tenantCol('products'), { ...p, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    toast(`${SAMPLE_PRODUCTS.length} products added.`, 'success');
  } catch (err) { toast('Seeding failed: ' + err.message, 'error'); }
  finally { $('seed-products-btn').disabled = false; }
}

// ============================================================
// CREDIT BOOK (tenants/{tenantId}/credit_customers & credit_entries)
// ============================================================
function initCreditBook() {
  if (!state.creditCustomersUnsub) {
    startCreditCustomersListener();
  } else {
    renderCreditCustomers();
  }
  if (state.selectedCreditCustomerId) {
    renderCreditDetailHeader();
  }
}

function startCreditCustomersListener() {
  if (state.creditCustomersUnsub) state.creditCustomersUnsub();
  const q = query(tenantCol('credit_customers'), orderBy('name'));
  state.creditCustomersUnsub = onSnapshot(q, (snap) => {
    state.creditCustomers = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderCreditCustomers();
    if ($('payment-modal')?.style.display === 'flex' && state.paymentMethod === 'Credit') {
      populateCreditPaymentSelect();
    }
    if (state.selectedCreditCustomerId) {
      const stillExists = state.creditCustomers.find(c => c.id === state.selectedCreditCustomerId);
      if (stillExists) renderCreditDetailHeader();
      else {
        state.selectedCreditCustomerId = null;
        if (state.creditEntriesUnsub) { state.creditEntriesUnsub(); state.creditEntriesUnsub = null; }
        $('credit-detail-panel')?.classList.add('hidden');
        $('credit-detail-empty')?.classList.remove('hidden');
      }
    }
  }, (err) => {
    console.error(err);
    toast('Failed to load credit customers: ' + err.message, 'error');
  });
}

function renderCreditCustomers() {
  const listEl = $('credit-customer-list');
  const emptyEl = $('credit-customer-empty');
  const totalEl = $('credit-total-outstanding');
  if (!listEl || !emptyEl) return;

  const totalOutstanding = state.creditCustomers.reduce((s, c) => s + (Number(c.balance) || 0), 0);
  if (totalEl) totalEl.textContent = `Total Outstanding: ${fmtMoney(totalOutstanding)}`;

  const term = ($('credit-search')?.value || '').trim().toLowerCase();
  const filtered = state.creditCustomers.filter(c => {
    if (!term) return true;
    return (c.name || '').toLowerCase().includes(term) || (c.phone || '').toLowerCase().includes(term);
  });

  if (filtered.length === 0) {
    listEl.innerHTML = '';
    emptyEl.classList.remove('hidden');
    return;
  }
  emptyEl.classList.add('hidden');

  listEl.innerHTML = filtered.map(c => {
    const active = c.id === state.selectedCreditCustomerId;
    const bal = Number(c.balance) || 0;
    return `
      <button type="button" data-cid="${c.id}"
              class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition ${active ? 'bg-brand-50' : 'hover:bg-slate-50'}">
        <div class="min-w-0">
          <p class="truncate text-sm font-bold ${active ? 'text-brand-700' : 'text-slate-800'}">${escapeHtml(c.name || 'Unnamed')}</p>
          <p class="truncate text-xs text-slate-500">${escapeHtml(c.phone || '—')}</p>
        </div>
        <span class="shrink-0 text-sm font-extrabold tabular-nums ${bal > 0 ? 'text-rose-600' : 'text-emerald-600'}">
          ${fmtMoney(bal)}
        </span>
      </button>
    `;
  }).join('');

  listEl.querySelectorAll('button[data-cid]').forEach(btn => {
    btn.addEventListener('click', () => selectCreditCustomer(btn.dataset.cid));
  });
}

function selectCreditCustomer(customerId) {
  state.selectedCreditCustomerId = customerId;
  renderCreditCustomers();
  renderCreditDetailHeader();
  $('credit-detail-empty')?.classList.add('hidden');
  $('credit-detail-panel')?.classList.remove('hidden');
  startCreditEntriesListener(customerId);
}

function renderCreditDetailHeader() {
  const c = state.creditCustomers.find(x => x.id === state.selectedCreditCustomerId);
  if (!c) return;
  const bal = Number(c.balance) || 0;
  if ($('credit-selected-name')) $('credit-selected-name').textContent = c.name || '—';
  if ($('credit-selected-phone')) $('credit-selected-phone').textContent = c.phone || 'No phone';
  const balEl = $('credit-selected-balance');
  if (balEl) {
    balEl.textContent = fmtMoney(bal);
    balEl.className = `text-2xl font-extrabold tabular-nums ${bal > 0 ? 'text-rose-600' : 'text-emerald-600'}`;
  }
}

function startCreditEntriesListener(customerId) {
  if (state.creditEntriesUnsub) state.creditEntriesUnsub();
  // No composite index needed: filter by customerId, then sort by createdAt desc in memory
  const q = query(
    tenantCol('credit_entries'),
    where('customerId', '==', customerId),
    limit(200)
  );
  state.creditEntriesUnsub = onSnapshot(q, (snap) => {
    const entries = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => {
        const ta = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
        const tb = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
        return tb - ta;
      })
      .slice(0, 100);

    const tbody = $('credit-entries-tbody');
    const empty = $('credit-entries-empty');
    if (!tbody || !empty) return;

    if (entries.length === 0) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    tbody.innerHTML = entries.map(e => {
      const delta = Number(e.delta) || 0;
      const isAdd = delta >= 0;
      return `
        <tr class="hover:bg-slate-50">
          <td class="px-4 py-3 text-slate-600">${fmtDateTime(e.createdAt)}</td>
          <td class="px-4 py-3 text-right font-bold tabular-nums ${isAdd ? 'text-rose-600' : 'text-emerald-600'}">
            ${isAdd ? '+' : ''}${fmtNum(delta)}
          </td>
          <td class="px-4 py-3 text-right font-extrabold tabular-nums text-slate-800">${fmtNum(e.balanceAfter)}</td>
          <td class="px-4 py-3 text-slate-600">${escapeHtml(e.note || '—')}</td>
          <td class="px-4 py-3 text-xs text-slate-500">${escapeHtml(e.createdByName || '—')}</td>
        </tr>
      `;
    }).join('');
  }, (err) => {
    console.error(err);
    toast('Failed to load entries: ' + err.message, 'error');
  });
}

async function adjustCustomerCredit(customerId, delta, note = '', receiptNo = '') {
  const numDelta = Number(delta);
  if (!Number.isFinite(numDelta) || numDelta === 0) {
    throw new Error('Amount must be a non-zero number.');
  }
  const custRef = tenantDoc('credit_customers', customerId);
  const entryRef = doc(tenantCol('credit_entries'));

  await runTransaction(db, async (tx) => {
    const custSnap = await tx.get(custRef);
    if (!custSnap.exists()) throw new Error('Customer not found.');
    const data = custSnap.data();
    const currentBal = Number(data.balance) || 0;
    const balanceAfter = currentBal + numDelta;

    tx.update(custRef, {
      balance: balanceAfter,
      updatedAt: serverTimestamp()
    });

    tx.set(entryRef, {
      customerId,
      customerName: data.name || '',
      delta: numDelta,
      balanceAfter,
      note: note.trim(),
      receiptNo: receiptNo || '',
      createdByUid: state.profile?.uid || '',
      createdByName: state.profile?.name || state.authUser?.email || 'Unknown',
      createdAt: serverTimestamp()
    });
  });
}

$('credit-search')?.addEventListener('input', renderCreditCustomers);
$('credit-refresh-btn')?.addEventListener('click', () => {
  startCreditCustomersListener();
  if (state.selectedCreditCustomerId) startCreditEntriesListener(state.selectedCreditCustomerId);
});

$('credit-add-customer-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('credit-new-name').value.trim();
  const phone = $('credit-new-phone').value.trim();
  if (!name) return;

  try {
    const ref = await addDoc(tenantCol('credit_customers'), {
      name,
      phone,
      balance: 0,
      updatedAt: serverTimestamp()
    });
    $('credit-new-name').value = '';
    $('credit-new-phone').value = '';
    toast(`Customer "${name}" added.`, 'success');
    selectCreditCustomer(ref.id);
  } catch (err) {
    toast('Failed to add customer: ' + err.message, 'error');
  }
});

$('credit-entry-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedCreditCustomerId) {
    toast('Please select a customer first.', 'info');
    return;
  }
  const delta = parseFloat($('credit-entry-delta').value);
  const note = $('credit-entry-note').value.trim();
  if (!Number.isFinite(delta) || delta === 0) {
    toast('Enter a valid amount (e.g. 12000 or -5000).', 'error');
    return;
  }

  try {
    await adjustCustomerCredit(state.selectedCreditCustomerId, delta, note);
    $('credit-entry-delta').value = '';
    $('credit-entry-note').value = '';
    toast('Credit entry saved.', 'success');
  } catch (err) {
    toast('Failed to save entry: ' + err.message, 'error');
  }
});

$('confirm-ok-btn')?.addEventListener('click', () => resolveConfirm(true));
$('confirm-cancel-btn')?.addEventListener('click', () => resolveConfirm(false));
$$('#confirm-modal [data-close-confirm]').forEach(el => el.addEventListener('click', () => resolveConfirm(false)));

// Safety fallback: force-hide loading overlay so the UI never stays stuck
setTimeout(() => {
  if ($('loading-overlay')?.style.display !== 'none') {
    hideLoadingOverlay();
    if (!state.authUser) {
      if ($('app-shell')) $('app-shell').style.display = 'none';
      if ($('login-screen')) $('login-screen').style.display = 'flex';
    }
  }
}, 5000);

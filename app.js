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
  authUser: null,
  profile: null,
  tenantId: 'tenant_1',
  products: [],
  productsUnsub: null,
  settingsUnsub: null,
  subscriptionUnsub: null,
  subscription: null,
  creditCustomers: [],
  creditCustomersUnsub: null,
  creditEntriesUnsub: null,
  selectedCreditCustomerId: null,
  cart: [],
  discountType: 'percent',
  taxEnabled: false,
  posExpanded: false,
  inventoryLowStockOnly: false,
  settings: {
    storeName: 'Jan7 MiniMart',
    address: '',
    phone: '',
    currency: 'Ks',
    receiptFooter: 'Thank you for shopping with us!',
    kpayAccount: '',
    waveAccount: '',
    kpayQrUrl: '',
    waveQrUrl: '',
    taxEnabled: false,
    taxRate: 0
  },
  currentReceiptSale: null,
  saleToDelete: null,
  productToDelete: null,
  paymentMethod: 'Cash',
  selectedCategory: 'All',
  salesCache: [],
  secondaryAuth: null,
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

function isPlatformAdminRole(role) { return role === 'platform_admin'; }
function isAdminRole(role) { return role === 'admin' || role === 'platform_admin'; }
function tenantCol(name) { return collection(db, 'tenants', state.tenantId, name); }
function tenantDoc(name, id) { return doc(db, 'tenants', state.tenantId, name, id); }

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

function fmtNum(n) { return (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
function fmtRawNum(n) { return String(Math.round(Number(n) || 0)); }
function fmtMoney(n, currency = null) {
  const curr = currency || state.settings.currency || 'Ks';
  return `${curr} ${fmtNum(n)}`;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtReceiptDateTime(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const month = MONTHS_SHORT[d.getMonth()];
  const day = d.getDate();
  const year = d.getFullYear();
  let hours = d.getHours();
  const mins = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  return `${month},${day},${year} ${hours}:${mins} ${ampm}`;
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
function startOfDay(d = new Date()) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function endOfDay(d = new Date()) { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; }
function generateReceiptNo() {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `ALX-${yy}${mm}${dd}-${rand}`;
}
function debounce(fn, ms = 200) { let t; return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); }; }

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
  setTimeout(() => { el.classList.add('toast-exit'); setTimeout(() => el.remove(), 250); }, duration);
}

// ---------- Audio Beep ----------
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}
function playBeep(success = true) {
  ensureAudio();
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain); gain.connect(audioCtx.destination);
  osc.type = success ? 'sine' : 'square';
  osc.frequency.value = success ? 880 : 220;
  gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.12);
  osc.start(); osc.stop(audioCtx.currentTime + 0.12);
}
document.addEventListener('click', ensureAudio, { once: true });
document.addEventListener('keydown', ensureAudio, { once: true });

// ---------- Modal helpers ----------
function openModal(id) { const el = $(id); if (el) el.style.display = 'flex'; }
function closeModal(id) { const el = $(id); if (el) el.style.display = 'none'; }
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
  if (confirmResolver) { const r = confirmResolver; confirmResolver = null; r(ok); }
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
      <button id="lock-logout-btn" type="button" class="mt-6 w-full rounded-xl bg-rose-600 px-4 py-3 text-sm font-bold text-white hover:bg-rose-700">Sign Out</button>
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
    return { effectiveStatus: 'none', daysRemaining: null, overdueDays: 0, expiresDate: null, graceDays: HARD_LOCK_GRACE_DAYS, allowCheckout: true, hardLocked: false };
  }
  const expiresDate = sub.expiresAt.toDate ? sub.expiresAt.toDate() : new Date(sub.expiresAt);
  const graceDays = HARD_LOCK_GRACE_DAYS;
  const diffDays = Math.ceil((expiresDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  const overdueDays = diffDays < 0 ? Math.abs(diffDays) : 0;
  let effectiveStatus = 'active';
  let hardLocked = false;
  if (diffDays < 0) {
    if (overdueDays <= graceDays) effectiveStatus = 'grace';
    else { effectiveStatus = 'expired'; hardLocked = !isPlatformAdmin; }
  } else if (sub.status === 'expired') {
    effectiveStatus = 'expired'; hardLocked = !isPlatformAdmin;
  } else if (sub.status === 'grace' && diffDays === 0) {
    effectiveStatus = 'grace';
  }
  return {
    effectiveStatus, daysRemaining: diffDays, overdueDays, expiresDate, graceDays,
    allowCheckout: (effectiveStatus === 'active' || effectiveStatus === 'grace') || isPlatformAdmin,
    hardLocked
  };
}

function startSubscriptionListener() {
  if (state.subscriptionUnsub) state.subscriptionUnsub();
  state.subscriptionUnsub = onSnapshot(tenantDoc('subscription', 'meta'), (snap) => {
    state.subscription = snap.exists() ? { id: snap.id, ...snap.data() } : null;
    renderSubscriptionUI();
  }, () => { state.subscription = null; renderSubscriptionUI(); });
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
      shellEl.style.display = 'none'; lockEl.style.display = 'flex';
      if ($('lock-tenant-id')) $('lock-tenant-id').textContent = state.tenantId;
      if ($('lock-expires-date')) $('lock-expires-date').textContent = fmtDate(info.expiresDate);
      if ($('lock-overdue-days')) $('lock-overdue-days').textContent = `${info.overdueDays} day(s)`;
      return;
    } else { lockEl.style.display = 'none'; shellEl.style.display = ''; }
  }

  const banner = $('subscription-banner');
  const bannerText = $('subscription-banner-text');
  const bannerBtn = $('subscription-banner-action');
  if (banner && bannerText) {
    banner.className = 'hidden border-b px-4 py-2 text-xs font-semibold flex items-center justify-between gap-3';
    if (info.effectiveStatus === 'expired') {
      banner.classList.remove('hidden'); banner.classList.add('bg-rose-50', 'border-rose-200', 'text-rose-800');
      bannerText.textContent = `Subscription expired (${fmtDate(info.expiresDate)}). POS checkout is paused until renewed.`;
    } else if (info.effectiveStatus === 'grace') {
      banner.classList.remove('hidden'); banner.classList.add('bg-amber-50', 'border-amber-200', 'text-amber-800');
      bannerText.textContent = `Grace period (${info.overdueDays}/${info.graceDays} day(s) overdue).`;
    } else if (info.effectiveStatus === 'active' && info.daysRemaining !== null && info.daysRemaining <= 7) {
      banner.classList.remove('hidden'); banner.classList.add('bg-amber-50', 'border-amber-200', 'text-amber-800');
      bannerText.textContent = `Subscription expires in ${info.daysRemaining} day(s) (${fmtDate(info.expiresDate)}).`;
    }
    if (bannerBtn) {
      bannerBtn.classList.toggle('hidden', !isAdmin);
      bannerBtn.onclick = () => { navigateTo('settings'); if (isPlatformAdmin) openSubscriptionModal(); };
    }
  }

  if ($('sub-tenant-id')) $('sub-tenant-id').textContent = state.tenantId;
  if ($('sub-plan')) $('sub-plan').textContent = (state.subscription?.plan || '—').toUpperCase();
  if ($('sub-expires')) $('sub-expires').textContent = info.expiresDate ? fmtDate(info.expiresDate) : '—';
  if ($('sub-days-remaining')) {
    if (info.daysRemaining === null) $('sub-days-remaining').textContent = '—';
    else $('sub-days-remaining').textContent = info.daysRemaining >= 0 ? `${info.daysRemaining} day(s)` : `${Math.abs(info.daysRemaining)} day(s) overdue`;
  }
  if ($('sub-amount')) {
    const amt = state.subscription?.amount;
    $('sub-amount').textContent = amt !== undefined ? fmtMoney(amt, state.subscription?.currency || state.settings.currency || 'Ks') : '—';
  }
  if ($('sub-notes')) $('sub-notes').textContent = state.subscription?.notes || '';

  const badge = $('sub-status-badge');
  if (badge) {
    badge.className = 'rounded-full px-3 py-1 text-xs font-bold';
    if (info.effectiveStatus === 'active') { badge.classList.add('bg-emerald-50', 'text-emerald-700'); badge.textContent = 'ACTIVE'; }
    else if (info.effectiveStatus === 'grace') { badge.classList.add('bg-amber-100', 'text-amber-800'); badge.textContent = 'GRACE PERIOD'; }
    else if (info.effectiveStatus === 'expired') { badge.classList.add('bg-rose-100', 'text-rose-700'); badge.textContent = 'EXPIRED'; }
    else { badge.classList.add('bg-slate-100', 'text-slate-600'); badge.textContent = 'NO PLAN'; }
  }

  $('open-subscription-modal-btn')?.classList.toggle('hidden', !isPlatformAdmin);
  if ($('checkout-btn')) $('checkout-btn').disabled = state.cart.length === 0 || !info.allowCheckout;
  if ($('floating-checkout-btn')) $('floating-checkout-btn').disabled = state.cart.length === 0 || !info.allowCheckout;
}

function openSubscriptionModal() {
  if (!isPlatformAdminRole(state.profile?.role)) { toast('Only platform admins can update subscriptions.', 'error'); return; }
  const sub = state.subscription || {};
  const expiresDate = sub.expiresAt?.toDate ? sub.expiresAt.toDate() : new Date(Date.now() + 30 * 86400000);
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
['subscription-cancel-btn', 'subscription-close-x'].forEach(id => $(id)?.addEventListener('click', () => closeModal('subscription-modal')));

$('subscription-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isPlatformAdminRole(state.profile?.role)) return;
  const expiresStr = $('sub-expires-input').value;
  if (!expiresStr) return;
  const [y, m, d] = expiresStr.split('-').map(Number);
  $('subscription-save-btn').disabled = true;
  try {
    await setDoc(tenantDoc('subscription', 'meta'), {
      plan: $('sub-plan-input').value,
      status: $('sub-status-input').value,
      graceDays: HARD_LOCK_GRACE_DAYS,
      expiresAt: Timestamp.fromDate(new Date(y, m - 1, d, 23, 59, 59, 999)),
      amount: Math.max(0, parseFloat($('sub-amount-input').value) || 0),
      currency: state.settings.currency || 'Ks',
      notes: $('sub-notes-input').value.trim(),
      updatedAt: serverTimestamp()
    }, { merge: true });
    closeModal('subscription-modal');
    toast('Subscription updated.', 'success');
  } catch (err) {
    $('subscription-error').textContent = err.message || 'Failed to save.';
    $('subscription-error').classList.remove('hidden');
  } finally { $('subscription-save-btn').disabled = false; }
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
  'auth/network-request-failed': 'Network error. Check your connection.'
};
function authError(code) { return authErrorMessages[code] || 'Sign-in failed.'; }
function showLoginError(msg) { const b = $('login-error'); if (b) { b.textContent = msg; b.classList.remove('hidden'); } }
function hideLoginError() { $('login-error')?.classList.add('hidden'); }

$('login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault(); hideLoginError();
  const email = $('login-email').value.trim();
  const password = $('login-password').value;
  if (!email || !password) { showLoginError('Please enter your email and password.'); return; }
  $('login-btn').disabled = true; $('login-btn-text').textContent = 'Signing in…'; $('login-spinner').classList.remove('hidden');
  try { await signInWithEmailAndPassword(auth, email, password); }
  catch (err) { showLoginError(authError(err.code)); $('login-btn').disabled = false; $('login-btn-text').textContent = 'Sign In'; $('login-spinner').classList.add('hidden'); }
});

$('toggle-password-btn')?.addEventListener('click', () => {
  const input = $('login-password');
  const isPass = input.type === 'password';
  input.type = isPass ? 'text' : 'password';
  $('toggle-password-btn').textContent = isPass ? 'Hide' : 'Show';
});

$('logout-btn')?.addEventListener('click', async () => {
  if (!(await showConfirm('Sign out?', 'You will need to sign in again to continue.'))) return;
  try { await signOut(auth); } catch (err) { toast('Sign-out failed: ' + err.message, 'error'); }
});

onAuthStateChanged(auth, async (user) => {
  try {
    if (!user) {
      [state.productsUnsub, state.settingsUnsub, state.subscriptionUnsub, state.creditCustomersUnsub, state.creditEntriesUnsub].forEach(u => u && u());
      state.productsUnsub = state.settingsUnsub = state.subscriptionUnsub = state.creditCustomersUnsub = state.creditEntriesUnsub = null;
      state.authUser = state.profile = state.subscription = null;
      state.tenantId = 'tenant_1'; state.creditCustomers = []; state.selectedCreditCustomerId = null; state.cart = []; state.products = [];
      state.posExpanded = false; state.inventoryLowStockOnly = false;
      $('subscription-banner')?.classList.add('hidden');
      $('floating-checkout-bar')?.classList.add('hidden');
      if ($('subscription-lock-screen')) $('subscription-lock-screen').style.display = 'none';
      if ($('app-shell')) $('app-shell').style.display = 'none';
      if ($('login-screen')) $('login-screen').style.display = 'flex';
      if ($('login-btn')) $('login-btn').disabled = false;
      if ($('login-btn-text')) $('login-btn-text').textContent = 'Sign In';
      $('login-spinner')?.classList.add('hidden');
      return;
    }

    const snap = await getDoc(doc(db, 'users', user.uid));
    if (!snap.exists()) { await signOut(auth); showLoginError('Account profile missing.'); return; }
    const data = snap.data();
    if (data.active === false) { await signOut(auth); showLoginError('Account deactivated.'); return; }

    state.authUser = user;
    state.profile = { uid: user.uid, ...data };
    state.tenantId = resolveTenantId(data);

    const subSnap = await getDoc(tenantDoc('subscription', 'meta'));
    state.subscription = subSnap.exists() ? { id: subSnap.id, ...subSnap.data() } : null;
    const initialSubInfo = computeSubscriptionInfo(state.subscription);

    if ($('login-screen')) $('login-screen').style.display = 'none';
    applyRoleUI(); updateUserBadge();
    startSettingsListener(); startSubscriptionListener(); startProductsListener(); startCreditCustomersListener();

    if (initialSubInfo.hardLocked) renderSubscriptionUI();
    else { if ($('app-shell')) $('app-shell').style.display = ''; navigateTo(isAdminRole(data.role) ? 'dashboard' : 'pos'); }

    updateTopbarClock();
    if (!state.clockTimer) state.clockTimer = setInterval(updateTopbarClock, 30000);
  } catch (err) {
    console.error(err);
    showLoginError('Failed to load profile: ' + (err.message || 'Unknown error'));
  } finally { hideLoadingOverlay(); }
});

function updateUserBadge() {
  if (!state.profile) return;
  if ($('user-name')) $('user-name').textContent = state.profile.name || state.authUser?.email || '—';
  if ($('user-role')) $('user-role').textContent = state.profile.role || '—';
  if ($('user-avatar')) $('user-avatar').textContent = (state.profile.name || state.authUser?.email || '?').trim().charAt(0).toUpperCase();
}
function updateTopbarClock() {
  const el = $('topbar-clock');
  if (el) el.textContent = new Date().toLocaleString('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

function applyRoleUI() {
  if (!state.profile) return;
  const role = state.profile.role;
  const isAdmin = isAdminRole(role);
  $$('.nav-link').forEach(btn => { btn.style.display = (NAV_ROLES[btn.dataset.nav] || []).includes(role) ? '' : 'none'; });
  $('seed-products-btn')?.classList.toggle('hidden', !isAdmin);
  $('export-csv-btn')?.classList.toggle('hidden', !isAdmin);
  renderSubscriptionUI();
}

function navigateTo(view) {
  if (!state.profile) return;
  if (computeSubscriptionInfo(state.subscription).hardLocked) { renderSubscriptionUI(); return; }
  if (!(NAV_ROLES[view] || []).includes(state.profile.role)) { toast('Access denied.', 'error'); return; }

  $$('.view').forEach(v => v.style.display = 'none');
  const target = $(`view-${view}`);
  if (target) target.style.display = '';
  $$('.nav-link').forEach(btn => btn.classList.toggle('nav-link-active', btn.dataset.nav === view));
  if ($('topbar-title')) $('topbar-title').textContent = VIEW_TITLES[view] || 'Jan7 MiniMart POS';
  if (view !== 'pos') { $('floating-checkout-bar')?.classList.add('hidden'); $('floating-checkout-bar')?.classList.remove('flex'); }

  $('sidebar')?.classList.add('-translate-x-full');
  if ($('sidebar-backdrop')) $('sidebar-backdrop').style.display = 'none';

  if (view === 'dashboard') loadDashboard();
  if (view === 'pos') { renderCategoryPills(); renderProductGrid(); renderCart(); setTimeout(() => $('pos-search')?.focus(), 60); }
  if (view === 'credit') initCreditBook();
  if (view === 'inventory') { syncLowStockFilterBtn(); renderInventory(); }
  if (view === 'sales') { initSalesFilters(); loadSales(); }
  if (view === 'users') loadUsers();
  if (view === 'settings') { populateSettingsForm(); renderSubscriptionUI(); }
}

$$('.nav-link').forEach(btn => btn.addEventListener('click', () => navigateTo(btn.dataset.nav)));
$('menu-toggle-btn')?.addEventListener('click', () => {
  const s = $('sidebar'), b = $('sidebar-backdrop'), open = !s.classList.contains('-translate-x-full');
  s.classList.toggle('-translate-x-full', open); b.style.display = open ? 'none' : '';
});
$('sidebar-backdrop')?.addEventListener('click', () => { $('sidebar').classList.add('-translate-x-full'); $('sidebar-backdrop').style.display = 'none'; });

// ============================================================
// SETTINGS & PRODUCTS LISTENERS
// ============================================================
function startSettingsListener() {
  if (state.settingsUnsub) state.settingsUnsub();
  state.settingsUnsub = onSnapshot(tenantDoc('settings', 'store'), (snap) => {
    if (snap.exists()) state.settings = { ...state.settings, ...snap.data() };
    if ($('topbar-store-name')) $('topbar-store-name').textContent = state.settings.storeName || 'Jan7 MiniMart';
    if ($('tax-rate-display')) $('tax-rate-display').textContent = `${state.settings.taxRate || 0}%`;
    if ($('tax-toggle')) { state.taxEnabled = !!state.settings.taxEnabled; $('tax-toggle').checked = state.taxEnabled; }
    if (state.cart.length > 0) renderCart();
    renderSubscriptionUI();
  });
}

function startProductsListener() {
  if (state.productsUnsub) state.productsUnsub();
  state.productsUnsub = onSnapshot(query(tenantCol('products'), orderBy('name')), (snapshot) => {
    state.products = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    if ($('view-pos')?.style.display !== 'none') { renderCategoryPills(); renderProductGrid(); }
    if ($('view-inventory')?.style.display !== 'none') renderInventory();
    if (isAdminRole(state.profile?.role)) $('seed-products-btn')?.classList.toggle('hidden', state.products.length > 0);
    if (state.cart.length > 0) validateCartAgainstStock();
  });
}

// ============================================================
// POS: CATEGORIES, 9-ITEM GRID + SEE MORE / SEE LESS, CART
// ============================================================
const CATEGORIES = ['All', 'Drinks', 'Snacks', 'Groceries', 'Household'];
function renderCategoryPills() {
  const container = $('category-pills'); if (!container) return;
  container.innerHTML = '';
  CATEGORIES.forEach(cat => {
    const btn = document.createElement('button');
    btn.className = 'category-pill' + (state.selectedCategory === cat ? ' category-pill-active' : '');
    btn.textContent = cat;
    btn.addEventListener('click', () => { state.selectedCategory = cat; state.posExpanded = false; renderCategoryPills(); renderProductGrid(); });
    container.appendChild(btn);
  });
}

function renderProductGrid() {
  const grid = $('product-grid'), empty = $('product-grid-empty'), wrap = $('pos-see-more-wrap'), btn = $('pos-see-more-btn');
  if (!grid || !empty) return;
  const search = ($('pos-search')?.value || '').trim().toLowerCase();
  const filtered = state.products.filter(p => (state.selectedCategory === 'All' || p.category === state.selectedCategory)
    && (!search || (p.name || '').toLowerCase().includes(search) || (p.barcode || '').toLowerCase().includes(search)));
  grid.innerHTML = '';
  if (filtered.length === 0) { empty.classList.remove('hidden'); wrap?.classList.add('hidden'); return; }
  empty.classList.add('hidden');
  const isSearching = search.length > 0;
  const visible = (!isSearching && !state.posExpanded && filtered.length > POS_INITIAL_LIMIT) ? filtered.slice(0, POS_INITIAL_LIMIT) : filtered;
  visible.forEach(p => {
    const inStock = (p.stock || 0) > 0;
    const lowStock = inStock && (p.stock || 0) <= (p.lowStockThreshold || 10);
    const card = document.createElement('button');
    card.type = 'button'; card.className = 'product-card' + (lowStock ? ' product-card-low-stock' : ''); card.disabled = !inStock;
    card.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <span class="truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-500">${escapeHtml(p.category || '—')}</span>
        <span class="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${inStock ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'}">${inStock ? `${fmtNum(p.stock)} ${escapeHtml(p.unit || '')}` : 'OUT'}</span>
      </div>
      <p class="line-clamp-2 text-sm font-bold leading-tight text-slate-800">${escapeHtml(p.name || 'Unnamed')}</p>
      <p class="mt-auto text-base font-extrabold tabular-nums text-brand-600">${fmtMoney(p.sellingPrice)}</p>
    `;
    card.addEventListener('click', () => addToCart(p));
    grid.appendChild(card);
  });
  if (wrap && btn) {
    if (!isSearching && filtered.length > POS_INITIAL_LIMIT) {
      wrap.classList.remove('hidden');
      btn.textContent = state.posExpanded ? 'See Less' : `See More (${filtered.length - POS_INITIAL_LIMIT} more)`;
    } else wrap.classList.add('hidden');
  }
}

$('pos-see-more-btn')?.addEventListener('click', () => { state.posExpanded = !state.posExpanded; renderProductGrid(); });
$('pos-search')?.addEventListener('input', () => { $('pos-search-clear')?.classList.toggle('hidden', !$('pos-search').value); renderProductGrid(); });
$('pos-search-clear')?.addEventListener('click', () => { $('pos-search').value = ''; $('pos-search-clear').classList.add('hidden'); renderProductGrid(); $('pos-search').focus(); });
$('pos-search')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const val = $('pos-search').value.trim(); if (!val) return;
    const product = state.products.find(p => (p.barcode || '') === val);
    if (product) { addToCart(product, true); $('pos-search').value = ''; $('pos-search-clear').classList.add('hidden'); renderProductGrid(); $('pos-search').focus(); }
    else renderProductGrid();
  }
  if (e.key === 'Escape') { $('pos-search').value = ''; $('pos-search-clear').classList.add('hidden'); renderProductGrid(); }
});

function addToCart(product, silent = false) {
  const stock = product.stock || 0;
  if (stock <= 0) { if (!silent) { toast(`"${product.name}" is out of stock.`, 'error'); playBeep(false); } return; }
  const existing = state.cart.find(i => i.productId === product.id);
  if (existing) {
    if (existing.qty + 1 > stock) { toast(`Only ${stock} ${product.unit || 'pcs'} in stock.`, 'error'); playBeep(false); return; }
    existing.qty += 1;
  } else {
    state.cart.push({ productId: product.id, barcode: product.barcode, name: product.name, unitPrice: Number(product.sellingPrice) || 0, costPrice: Number(product.costPrice) || 0, qty: 1, unit: product.unit || 'pcs', stock });
  }
  renderCart(); if (!silent) playBeep(true); toast(`Added "${product.name}"`, 'success', 1200);
}

function updateCartQty(productId, delta) {
  const item = state.cart.find(i => i.productId === productId); if (!item) return;
  const p = state.products.find(x => x.id === productId); const stock = p?.stock ?? item.stock;
  const next = item.qty + delta;
  if (next <= 0) state.cart = state.cart.filter(i => i.productId !== productId);
  else if (next > stock) { toast(`Only ${stock} ${item.unit} in stock.`, 'error'); return; }
  else { item.qty = next; item.stock = stock; item.unitPrice = Number(p?.sellingPrice) || item.unitPrice; }
  renderCart();
}

function setCartQty(productId, rawQty) {
  const item = state.cart.find(i => i.productId === productId); if (!item) return;
  const p = state.products.find(x => x.id === productId); const stock = p?.stock ?? item.stock;
  const parsed = parseInt(rawQty, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) { renderCart(); return; }
  item.qty = Math.min(parsed, stock);
  if (parsed > stock) toast(`Only ${stock} ${item.unit} in stock.`, 'error');
  item.stock = stock; item.unitPrice = Number(p?.sellingPrice) || item.unitPrice;
  renderCart();
}

function removeFromCart(productId) { state.cart = state.cart.filter(i => i.productId !== productId); renderCart(); }

function validateCartAgainstStock() {
  let changed = false;
  state.cart = state.cart.filter(item => {
    const p = state.products.find(x => x.id === item.productId);
    if (!p || (p.stock || 0) <= 0) { changed = true; return false; }
    if (item.qty > p.stock) { item.qty = p.stock; changed = true; }
    item.stock = p.stock; item.unitPrice = Number(p.sellingPrice) || item.unitPrice;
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
  return { subtotal, discount, tax, total: taxable + tax, taxRate: rate };
}

function renderCart() {
  const container = $('cart-items'), empty = $('cart-empty'), countBadge = $('cart-count');
  if (!container || !empty || !countBadge) return;
  const itemQtySum = state.cart.reduce((s, i) => s + i.qty, 0);
  countBadge.textContent = itemQtySum;
  if ($('mobile-cart-badge')) $('mobile-cart-badge').textContent = itemQtySum;

  if (state.cart.length === 0) { container.innerHTML = ''; empty.classList.remove('hidden'); }
  else {
    empty.classList.add('hidden');
    container.innerHTML = state.cart.map(item => `
      <div class="cart-item" data-pid="${item.productId}">
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-bold text-slate-800">${escapeHtml(item.name)}</p>
          <p class="text-xs text-slate-500">${fmtMoney(item.unitPrice)} × ${item.qty} ${escapeHtml(item.unit)}</p>
        </div>
        <div class="flex items-center gap-1">
          <button type="button" data-action="dec" class="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-100">-</button>
          <input type="number" min="1" max="${item.stock || 999999}" step="1" data-action="qty-input" value="${item.qty}" class="w-14 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-center text-sm font-bold tabular-nums" />
          <button type="button" data-action="inc" class="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-100">+</button>
          <button type="button" data-action="remove" class="ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-rose-500 hover:bg-rose-50">✕</button>
        </div>
        <div class="w-24 shrink-0 text-right text-sm font-extrabold tabular-nums text-slate-800">${fmtMoney(item.unitPrice * item.qty)}</div>
      </div>
    `).join('');
    container.querySelectorAll('.cart-item').forEach(row => {
      const pid = row.dataset.pid;
      row.querySelector('[data-action="inc"]').addEventListener('click', () => updateCartQty(pid, 1));
      row.querySelector('[data-action="dec"]').addEventListener('click', () => updateCartQty(pid, -1));
      row.querySelector('[data-action="remove"]').addEventListener('click', () => removeFromCart(pid));
      row.querySelector('[data-action="qty-input"]')?.addEventListener('change', (e) => setCartQty(pid, e.target.value));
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
  if ($('checkout-btn')) $('checkout-btn').disabled = state.cart.length === 0 || !subInfo.allowCheckout;

  const floatingBar = $('floating-checkout-bar');
  const show = $('view-pos')?.style.display !== 'none' && state.cart.length > 0;
  if (floatingBar) {
    floatingBar.classList.toggle('hidden', !show); floatingBar.classList.toggle('flex', show);
    if ($('floating-cart-meta')) $('floating-cart-meta').textContent = `${itemQtySum} item${itemQtySum === 1 ? '' : 's'}`;
    if ($('floating-cart-total')) $('floating-cart-total').textContent = fmtMoney(total);
    if ($('floating-checkout-btn')) $('floating-checkout-btn').disabled = !subInfo.allowCheckout;
  }
}

const jumpToCart = () => $('pos-cart-column')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
$('jump-cart-btn')?.addEventListener('click', jumpToCart);
$('floating-jump-cart-btn')?.addEventListener('click', jumpToCart);
$('floating-checkout-btn')?.addEventListener('click', openPaymentModal);
$('discount-type')?.addEventListener('change', (e) => { state.discountType = e.target.value; renderCart(); });
$('discount-input')?.addEventListener('input', renderCart);
$('tax-toggle')?.addEventListener('change', (e) => { state.taxEnabled = e.target.checked; renderCart(); });
$('clear-cart-btn')?.addEventListener('click', async () => {
  if (state.cart.length === 0 || !(await showConfirm('Clear cart?', 'Remove all items?'))) return;
  state.cart = []; if ($('discount-input')) $('discount-input').value = '0'; renderCart();
});

// ============================================================
// SHORTCUTS & SCANNER
// ============================================================
function isTypingInInput(el) { return el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName); }
function processBarcode(code) {
  const p = state.products.find(x => (x.barcode || '') === code);
  if (!p) { toast(`No product for barcode: ${code}`, 'error'); playBeep(false); return; }
  if ((p.stock || 0) <= 0) { toast(`"${p.name}" is out of stock.`, 'error'); playBeep(false); return; }
  addToCart(p, true); playBeep(true); toast(`Scanned: ${p.name}`, 'success', 1200);
}
document.addEventListener('keydown', (e) => {
  if (computeSubscriptionInfo(state.subscription).hardLocked || $('view-pos')?.style.display === 'none') return;
  if (anyModalOpen()) {
    if (e.key === 'Escape') {
      ['payment-modal', 'receipt-modal', 'shortcuts-modal', 'product-modal', 'user-modal', 'subscription-modal'].forEach(id => closeModal(id));
      resolveConfirm(false);
    }
    return;
  }
  if (e.key === 'F2') { e.preventDefault(); $('pos-search')?.focus(); return; }
  if (e.key === 'F4') { e.preventDefault(); $('discount-input')?.focus(); return; }
  if (e.key === 'F9') { e.preventDefault(); openPaymentModal(); return; }
  if (isTypingInInput(e.target)) return;
  const now = Date.now();
  if (e.key === 'Enter' && state.scannerBuffer.length >= 4) { e.preventDefault(); const c = state.scannerBuffer; state.scannerBuffer = ''; processBarcode(c); return; }
  if (e.key.length === 1) {
    if (now - state.scannerLastKey > 200) state.scannerBuffer = '';
    state.scannerBuffer += e.key; state.scannerLastKey = now;
    clearTimeout(state.scannerTimer);
    state.scannerTimer = setTimeout(() => { if (state.scannerBuffer.length >= 4) processBarcode(state.scannerBuffer); state.scannerBuffer = ''; }, 60);
  }
});

// ============================================================
// PAYMENT (AUTO EXACT CASH + KPAY/WAVEPAY QR + CREDIT)
// ============================================================
$('checkout-btn')?.addEventListener('click', openPaymentModal);

function renderQrPaymentPanel(method) {
  const panel = $('payment-qr-fields');
  if (!panel) return;
  const isQr = method === 'KPay' || method === 'WavePay';
  panel.classList.toggle('hidden', !isQr);
  if (!isQr) return;

  const isKpay = method === 'KPay';
  const account = (isKpay ? state.settings.kpayAccount : state.settings.waveAccount) || '';
  const qrUrl = (isKpay ? state.settings.kpayQrUrl : state.settings.waveQrUrl) || '';
  const { total } = calcTotals();

  $('payment-qr-title').textContent = `${method} QR Payment`;
  $('payment-qr-account').textContent = account ? `Account: ${account}` : 'Account not configured';
  $('payment-qr-amount').textContent = `Amount: ${fmtMoney(total)}`;

  const img = $('payment-qr-image');
  const ph = $('payment-qr-placeholder');
  if (qrUrl) {
    img.src = qrUrl;
    img.classList.remove('hidden');
    ph.classList.add('hidden');
  } else {
    img.classList.add('hidden');
    ph.classList.remove('hidden');
  }
}

function updateCreditPaymentSummary() {
  const summaryEl = $('payment-credit-summary'), select = $('payment-credit-customer');
  if (!summaryEl || !select) return;
  if (state.paymentMethod !== 'Credit' || !select.value) { summaryEl.classList.add('hidden'); return; }
  const cust = state.creditCustomers.find(c => c.id === select.value);
  const prevCredit = Number(cust?.balance) || 0;
  const { total: todayTotal } = calcTotals();
  const combinedDue = prevCredit + todayTotal;
  const payNow = Math.max(0, Math.min(combinedDue, parseFloat($('payment-credit-pay-now')?.value) || 0));
  if ($('credit-prev-balance')) $('credit-prev-balance').textContent = fmtMoney(prevCredit);
  if ($('credit-today-total')) $('credit-today-total').textContent = fmtMoney(todayTotal);
  if ($('credit-combined-total')) $('credit-combined-total').textContent = fmtMoney(combinedDue);
  if ($('credit-remaining-due')) $('credit-remaining-due').textContent = fmtMoney(Math.max(0, combinedDue - payNow));
  summaryEl.classList.remove('hidden');
}

$('payment-credit-customer')?.addEventListener('change', () => { if ($('payment-credit-pay-now')) $('payment-credit-pay-now').value = ''; updateCreditPaymentSummary(); });
$('payment-credit-pay-now')?.addEventListener('input', updateCreditPaymentSummary);

async function populateCreditPaymentSelect() {
  const select = $('payment-credit-customer'); if (!select) return;
  if (state.creditCustomers.length === 0) {
    const snap = await getDocs(query(tenantCol('credit_customers'), orderBy('name')));
    state.creditCustomers = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }
  const cur = select.value || state.selectedCreditCustomerId || '';
  select.innerHTML = `<option value="">Select customer…</option>` + state.creditCustomers.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name || 'Unnamed')} (${fmtMoney(Number(c.balance) || 0)})</option>`).join('');
  if (cur && state.creditCustomers.some(c => c.id === cur)) select.value = cur;
  updateCreditPaymentSummary();
}

function openPaymentModal() {
  const subInfo = computeSubscriptionInfo(state.subscription);
  if (!subInfo.allowCheckout) { toast('Subscription expired.', 'error'); return; }
  if (state.cart.length === 0) { toast('Cart is empty.', 'info'); return; }
  const { total } = calcTotals();
  if (total <= 0) { toast('Total must be greater than zero.', 'error'); return; }

  state.paymentMethod = 'Cash';
  $('payment-total').textContent = fmtMoney(total);
  $('payment-error').classList.add('hidden');
  // Auto-fill exact total so user doesn't have to tap Exact
  $('amount-received').value = total;
  updateChangeDue();
  $('payment-credit-fields')?.classList.add('hidden');
  $('payment-credit-summary')?.classList.add('hidden');
  renderQrPaymentPanel('Cash');
  populateCreditPaymentSelect();
  $$('#payment-methods .pay-method').forEach(btn => btn.classList.toggle('pay-method-selected', btn.dataset.method === 'Cash'));
  $('payment-cash-fields').style.display = '';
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
    renderQrPaymentPanel(state.paymentMethod);
    if (isCash) { $('amount-received').value = calcTotals().total; updateChangeDue(); $('amount-received').focus(); }
    else if (isCredit) { populateCreditPaymentSelect(); $('amount-received').value = 0; $('payment-change').textContent = fmtNum(0); }
    else { $('amount-received').value = calcTotals().total; $('payment-change').textContent = fmtNum(0); }
  });
});

$('amount-received')?.addEventListener('input', updateChangeDue);
function updateChangeDue() {
  const { total } = calcTotals();
  const received = parseFloat($('amount-received').value) || 0;
  $('payment-change').textContent = fmtNum(Math.max(0, received - total));
}
$$('.quick-cash').forEach(btn => btn.addEventListener('click', () => {
  const val = btn.dataset.quickCash, { total } = calcTotals(), input = $('amount-received');
  input.value = val === 'exact' ? total : (parseFloat(input.value) || 0) + (parseFloat(val) || 0);
  updateChangeDue(); input.focus();
}));
['payment-cancel-btn', 'payment-cancel-x'].forEach(id => $(id)?.addEventListener('click', () => closeModal('payment-modal')));

$('payment-confirm-btn')?.addEventListener('click', confirmPayment);
async function confirmPayment() {
  const { subtotal, discount, tax, total } = calcTotals();
  const method = state.paymentMethod;
  let amountReceived = total, creditCustomerId = '', creditNote = '', creditPayNow = 0;

  if (method === 'Cash') {
    amountReceived = parseFloat($('amount-received').value) || 0;
    if (amountReceived < total) { $('payment-error').textContent = 'Amount received is less than total.'; $('payment-error').classList.remove('hidden'); return; }
  } else if (method === 'Credit') {
    creditCustomerId = $('payment-credit-customer')?.value || '';
    creditNote = ($('payment-credit-note')?.value || '').trim();
    if (!creditCustomerId) { $('payment-error').textContent = 'Please select a credit customer.'; $('payment-error').classList.remove('hidden'); return; }
    const cust = state.creditCustomers.find(c => c.id === creditCustomerId);
    creditPayNow = Math.max(0, Math.min((Number(cust?.balance) || 0) + total, parseFloat($('payment-credit-pay-now')?.value) || 0));
    amountReceived = creditPayNow;
  }

  const btn = $('payment-confirm-btn'); btn.disabled = true; $('payment-spinner').classList.remove('hidden'); $('payment-confirm-text').textContent = 'Processing…';
  try {
    const saleId = await completeSaleTransaction({
      tenantId: state.tenantId, receiptNo: generateReceiptNo(),
      items: state.cart.map(i => ({ productId: i.productId, barcode: i.barcode, name: i.name, qty: i.qty, unit: i.unit, unitPrice: i.unitPrice, costPrice: i.costPrice, subtotal: i.unitPrice * i.qty })),
      subtotal, discount, tax, total, paymentMethod: method, amountReceived, changeDue: method === 'Cash' ? Math.max(0, amountReceived - total) : 0,
      creditCustomerId: method === 'Credit' ? creditCustomerId : '', creditPaidNow: method === 'Credit' ? creditPayNow : 0,
      cashierUid: state.profile.uid, cashierName: state.profile.name || state.authUser?.email || 'Unknown'
    }, { creditCustomerId, creditNote, creditPayNow });

    const snap = await getDoc(tenantDoc('sales', saleId));
    state.currentReceiptSale = { id: saleId, ...snap.data() };
    state.cart = []; $('discount-input').value = '0'; renderCart();
    closeModal('payment-modal'); renderReceipt(state.currentReceiptSale); openModal('receipt-modal');
    toast('Sale completed!', 'success'); playBeep(true);
  } catch (err) {
    $('payment-error').textContent = err.message || 'Sale failed.'; $('payment-error').classList.remove('hidden'); playBeep(false);
  } finally { btn.disabled = false; $('payment-spinner').classList.add('hidden'); $('payment-confirm-text').textContent = 'Confirm Payment'; }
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
    const snaps = await Promise.all([...productRefs.map(r => tx.get(r)), ...(custRef ? [tx.get(custRef)] : [])]);
    const productSnaps = snaps.slice(0, productRefs.length);
    const custSnap = custRef ? snaps[productRefs.length] : null;

    productSnaps.forEach((snap, idx) => {
      if (!snap.exists()) throw new Error(`Product not found: ${saleData.items[idx].name}`);
      if ((snap.data().stock || 0) < saleData.items[idx].qty) throw new Error(`Insufficient stock for "${saleData.items[idx].name}".`);
    });

    let custData = null, prevBal = 0, combinedBeforePay = 0, balanceAfter = 0, appliedPayNow = 0;
    if (isCreditSale) {
      if (!custSnap?.exists()) throw new Error('Customer not found.');
      custData = custSnap.data(); prevBal = Number(custData.balance) || 0;
      combinedBeforePay = prevBal + (Number(saleData.total) || 0);
      appliedPayNow = Math.min(combinedBeforePay, payNowAmt);
      balanceAfter = Math.max(0, combinedBeforePay - appliedPayNow);
    }

    productSnaps.forEach((snap, idx) => tx.update(productRefs[idx], { stock: snap.data().stock - saleData.items[idx].qty, updatedAt: serverTimestamp() }));
    tx.set(saleRef, { ...saleData, creditCustomerName: isCreditSale ? (custData.name || '') : '', previousCreditBalance: prevBal, combinedCreditTotal: combinedBeforePay, creditPaidNow: appliedPayNow, creditRemainingAfter: balanceAfter, createdAt: serverTimestamp() });

    if (isCreditSale) {
      tx.update(custRef, { balance: balanceAfter, updatedAt: serverTimestamp() });
      tx.set(entryRef, { customerId: creditMeta.creditCustomerId, customerName: custData.name || '', delta: Number(saleData.total) || 0, balanceAfter: combinedBeforePay, note: creditMeta.creditNote || `Receipt ${saleData.receiptNo}`, receiptNo: saleData.receiptNo, createdByUid: state.profile?.uid || '', createdByName: state.profile?.name || '', createdAt: serverTimestamp() });
      if (settleEntryRef && appliedPayNow > 0) {
        tx.set(settleEntryRef, { customerId: creditMeta.creditCustomerId, customerName: custData.name || '', delta: -appliedPayNow, balanceAfter, note: `Paid at checkout (${saleData.receiptNo})`, receiptNo: saleData.receiptNo, createdByUid: state.profile?.uid || '', createdByName: state.profile?.name || '', createdAt: serverTimestamp() });
      }
    }
  });
  return saleRef.id;
}

// ============================================================
// RECEIPT RENDERING (4, 5, 6, 7, 9, 10)
// ============================================================
function renderReceipt(sale) {
  const container = $('receipt-content');
  if (!sale) { container.innerHTML = '<p class="r-center">No receipt data.</p>'; return; }
  const s = state.settings;

  const itemsHtml = (sale.items || []).map(it => {
    const unit = it.unit || 'pcs';
    const rawPrice = fmtRawNum(it.unitPrice); // #10: no comma on item price
    return `
      <tr>
        <td style="width:46%;padding-right:4px"><div class="r-bold">${escapeHtml(it.name)}</div></td>
        <td style="width:28%;text-align:center;font-size:10px">${it.qty}${escapeHtml(unit)}×${rawPrice}</td>
        <td style="width:26%;text-align:right;font-weight:700">${fmtNum(it.subtotal)}</td>
      </tr>
    `;
  }).join('');

  const isCredit = sale.paymentMethod === 'Credit';
  const prevCredit = Number(sale.previousCreditBalance) || 0;
  const todaySale = Number(sale.total) || 0;
  const combinedDue = sale.combinedCreditTotal !== undefined ? Number(sale.combinedCreditTotal) || 0 : prevCredit + todaySale;
  const paidNow = Number(sale.creditPaidNow) || 0;
  const remainingDue = sale.creditRemainingAfter !== undefined ? Number(sale.creditRemainingAfter) || 0 : Math.max(0, combinedDue - paidNow);

  container.innerHTML = `
    <div style="text-align:center">
      <h2 style="font-size:15px;font-weight:800;margin:0">${escapeHtml(s.storeName || 'Jan7 MiniMart')}</h2>
      ${s.address ? `<div style="font-size:10px">${escapeHtml(s.address)}</div>` : ''}
      ${s.phone ? `<div style="font-size:10px">${escapeHtml(s.phone)}</div>` : ''}
    </div>
    <hr/>
    <div style="font-size:10px;display:flex;justify-content:space-between;gap:6px">
      <span>#${escapeHtml(sale.receiptNo || '—')}</span>
      <span>${fmtReceiptDateTime(sale.createdAt)}</span>
    </div>
    <hr/>
    <table style="width:100%;border-collapse:collapse">
      <thead>
        <tr style="border-bottom:1px dashed #000;font-size:10px">
          <th style="text-align:left">Item</th>
          <th style="text-align:center">Qty×Price</th>
          <th style="text-align:right">Amount</th>
        </tr>
      </thead>
      <tbody>${itemsHtml}</tbody>
    </table>
    <hr/>
    <div style="font-size:11px">
      <div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>${fmtNum(sale.subtotal)}</span></div>
      ${sale.discount > 0 ? `<div style="display:flex;justify-content:space-between"><span>Discount</span><span>-${fmtNum(sale.discount)}</span></div>` : ''}
      ${sale.tax > 0 ? `<div style="display:flex;justify-content:space-between"><span>Tax</span><span>${fmtNum(sale.tax)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-weight:800;font-size:13px;margin-top:4px;border-top:1px dashed #000;padding-top:4px"><span>TOTAL</span><span>${s.currency || 'Ks'} ${fmtNum(sale.total)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-top:3px"><span>Payment</span><span>${escapeHtml(sale.paymentMethod || '—')}</span></div>
      ${!isCredit ? `
        <div style="display:flex;justify-content:space-between"><span>Received</span><span>${fmtNum(sale.amountReceived)}</span></div>
        <div style="display:flex;justify-content:space-between"><span>Change</span><span>${fmtNum(sale.changeDue)}</span></div>
      ` : `
        <div style="display:flex;justify-content:space-between"><span>Previous Credit</span><span>${fmtNum(prevCredit)}</span></div>
        <div style="display:flex;justify-content:space-between"><span>Paid Now</span><span>-${fmtNum(paidNow)}</span></div>
        <div style="display:flex;justify-content:space-between;font-weight:800"><span>Remaining Due</span><span>${s.currency || 'Ks'} ${fmtNum(remainingDue)}</span></div>
      `}
    </div>
    <hr/>
    <div style="text-align:center;font-size:10px;font-weight:600">${escapeHtml(s.receiptFooter || 'Thank you for shopping with us!')}</div>
  `;
}

$('close-receipt-x')?.addEventListener('click', () => closeModal('receipt-modal'));
$('new-sale-btn')?.addEventListener('click', () => { closeModal('receipt-modal'); navigateTo('pos'); });
$('print-receipt-btn')?.addEventListener('click', () => {
  const content = $('receipt-content'); if (!content) return;
  const win = window.open('', '_blank', 'width=420,height=640');
  if (!win) { toast('Please allow popups to print.', 'error'); return; }
  win.document.write(`<!DOCTYPE html><html><head><title>Receipt</title><style>@page{size:80mm auto;margin:0}body{font-family:'Courier New',monospace;font-size:11px;margin:0;padding:4mm;width:80mm;color:#000}hr{border:none;border-top:1px dashed #000;margin:6px 0}th,td{padding:2px 0;vertical-align:top}</style></head><body>${content.innerHTML}</body></html>`);
  win.document.close(); win.onload = () => { win.focus(); win.print(); setTimeout(() => win.close(), 400); };
});

// ============================================================
// DASHBOARD LOW-STOCK CLICK (#1) & INVENTORY BARCODE SORT (#2) & PACK PRICING (#8)
// ============================================================
$('kpi-lowstock-card')?.addEventListener('click', () => {
  state.inventoryLowStockOnly = true;
  navigateTo('inventory');
});

function syncLowStockFilterBtn() {
  const btn = $('inventory-lowstock-filter-btn');
  if (!btn) return;
  btn.className = state.inventoryLowStockOnly
    ? 'rounded-xl border border-amber-400 bg-amber-100 px-3.5 py-2 text-xs font-extrabold text-amber-800'
    : 'rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50';
  btn.textContent = state.inventoryLowStockOnly ? 'Low Stock Only (ON)' : 'Low Stock Only';
}

$('inventory-lowstock-filter-btn')?.addEventListener('click', () => {
  state.inventoryLowStockOnly = !state.inventoryLowStockOnly;
  syncLowStockFilterBtn();
  renderInventory();
});

$('shortcuts-btn')?.addEventListener('click', () => openModal('shortcuts-modal'));
$('close-shortcuts-x')?.addEventListener('click', () => closeModal('shortcuts-modal'));
$('add-product-btn')?.addEventListener('click', () => openProductForm());
$('inventory-search')?.addEventListener('input', renderInventory);

function compareBarcodeDesc(a, b) {
  const ba = String(a.barcode || '').trim();
  const bb = String(b.barcode || '').trim();
  const na = Number(ba), nb = Number(bb);
  if (ba && bb && !Number.isNaN(na) && !Number.isNaN(nb) && /^\d+$/.test(ba) && /^\d+$/.test(bb)) return nb - na;
  return bb.localeCompare(ba, undefined, { numeric: true });
}

function renderInventory() {
  const tbody = $('inventory-tbody'), empty = $('inventory-empty');
  if (!tbody || !empty) return;
  const filter = ($('inventory-search')?.value || '').trim().toLowerCase();
  const list = state.products
    .filter(p => {
      const low = (p.stock || 0) <= (p.lowStockThreshold || 10);
      if (state.inventoryLowStockOnly && !low) return false;
      return !filter || (p.name || '').toLowerCase().includes(filter) || (p.barcode || '').toLowerCase().includes(filter) || (p.category || '').toLowerCase().includes(filter);
    })
    .sort(compareBarcodeDesc);

  if ($('inventory-count')) $('inventory-count').textContent = `${list.length} product${list.length === 1 ? '' : 's'}${state.inventoryLowStockOnly ? ' (Low Stock)' : ''}`;
  if (list.length === 0) { tbody.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');

  tbody.innerHTML = list.map(p => {
    const low = (p.stock || 0) <= (p.lowStockThreshold || 10);
    const packInfo = (Number(p.packSize) > 0 && Number(p.packPrice) > 0)
      ? `<div class="text-[11px] font-semibold text-brand-700">1pk (${escapeHtml(p.packSize)}${escapeHtml(p.unit || 'pcs')}) = ${fmtRawNum(p.packPrice)}</div>`
      : '';
    return `
      <tr class="${low ? 'bg-amber-50' : ''}">
        <td class="px-4 py-3 font-mono text-xs font-bold text-slate-700">${escapeHtml(p.barcode || '—')}</td>
        <td class="px-4 py-3"><p class="font-bold text-slate-800">${escapeHtml(p.name || '—')}</p>${low ? '<span class="mt-0.5 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-700">Low Stock</span>' : ''}</td>
        <td class="px-4 py-3 text-slate-600">${escapeHtml(p.category || '—')}</td>
        <td class="px-4 py-3 text-right tabular-nums text-slate-600">${fmtNum(p.costPrice)}</td>
        <td class="px-4 py-3 text-right font-bold tabular-nums text-slate-800">${fmtNum(p.sellingPrice)}</td>
        <td class="px-4 py-3 text-center"><span class="rounded-md px-2 py-1 text-xs font-bold tabular-nums ${low ? 'bg-amber-100 text-amber-800' : 'bg-emerald-50 text-emerald-700'}">${fmtNum(p.stock)}</span></td>
        <td class="px-4 py-3 text-slate-600"><div>${escapeHtml(p.unit || 'pcs')}</div>${packInfo}</td>
        <td class="px-4 py-3"><div class="flex justify-end gap-1.5"><button data-action="edit" data-id="${p.id}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold">Edit</button><button data-action="delete" data-id="${p.id}" class="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-bold text-rose-600">Delete</button></div></td>
      </tr>
    `;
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
  $('product-pack-size').value = product?.packSize ?? '';
  $('product-pack-price').value = product?.packPrice ?? '';
  $('product-error').classList.add('hidden');
  openModal('product-modal');
  setTimeout(() => $('product-barcode')?.focus(), 80);
}

['product-cancel-btn', 'product-close-x'].forEach(id => $(id)?.addEventListener('click', () => closeModal('product-modal')));

$('product-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('product-id').value;
  const data = {
    barcode: $('product-barcode').value.trim(), name: $('product-name').value.trim(), category: $('product-category').value,
    costPrice: parseFloat($('product-cost').value) || 0, sellingPrice: parseFloat($('product-price').value) || 0,
    stock: parseInt($('product-stock').value, 10) || 0, lowStockThreshold: parseInt($('product-threshold').value, 10) || 10,
    unit: $('product-unit').value.trim() || 'pcs',
    packSize: parseInt($('product-pack-size').value, 10) || 0,
    packPrice: parseFloat($('product-pack-price').value) || 0,
    updatedAt: serverTimestamp()
  };
  if (!data.barcode || !data.name) { $('product-error').textContent = 'Barcode and name are required.'; $('product-error').classList.remove('hidden'); return; }
  if (state.products.some(p => p.barcode === data.barcode && p.id !== id)) { $('product-error').textContent = `Barcode "${data.barcode}" is already in use.`; $('product-error').classList.remove('hidden'); return; }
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
  try { await deleteDoc(tenantDoc('products', id)); toast('Product deleted.', 'success'); } catch (err) { toast(err.message, 'error'); }
}

// ============================================================
// SALES, USERS, SETTINGS (#11), DASHBOARD, SEED, CREDIT BOOK
// ============================================================
$('sales-refresh-btn')?.addEventListener('click', loadSales);
$('export-csv-btn')?.addEventListener('click', exportSalesCsv);
function initSalesFilters() { const iso = toLocalIsoDate(); if ($('sales-date-from')) $('sales-date-from').value = iso; if ($('sales-date-to')) $('sales-date-to').value = iso; }

async function loadSales() {
  const fromDate = startOfDay(new Date(`${$('sales-date-from')?.value || toLocalIsoDate()}T00:00:00`));
  const toDate = endOfDay(new Date(`${$('sales-date-to')?.value || toLocalIsoDate()}T23:59:59`));
  try {
    const snap = await getDocs(query(tenantCol('sales'), where('createdAt', '>=', Timestamp.fromDate(fromDate)), where('createdAt', '<=', Timestamp.fromDate(toDate)), orderBy('createdAt', 'desc'), limit(500)));
    let sales = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (state.profile.role === 'cashier') sales = sales.filter(s => s.cashierUid === state.profile.uid);
    const pay = $('sales-payment-filter')?.value;
    if (pay && pay !== 'all') sales = sales.filter(s => s.paymentMethod === pay);
    const term = ($('sales-search')?.value || '').trim().toLowerCase();
    if (term) sales = sales.filter(s => (s.receiptNo || '').toLowerCase().includes(term) || (s.cashierName || '').toLowerCase().includes(term));
    state.salesCache = sales; renderSalesTable(sales);
  } catch (err) { toast(err.message, 'error'); state.salesCache = []; renderSalesTable([]); }
}
['sales-date-from', 'sales-date-to', 'sales-payment-filter'].forEach(id => $(id)?.addEventListener('change', loadSales));
$('sales-search')?.addEventListener('input', debounce(loadSales, 300));

function renderSalesTable(sales) {
  const tbody = $('sales-tbody'), empty = $('sales-empty'); if (!tbody || !empty) return;
  const rev = sales.reduce((s, x) => s + (Number(x.total) || 0), 0);
  const prof = sales.reduce((s, x) => s + (x.items || []).reduce((sum, it) => sum + ((Number(it.unitPrice) || 0) - (Number(it.costPrice) || 0)) * (Number(it.qty) || 0), 0), 0);
  if ($('sales-total-count')) $('sales-total-count').textContent = fmtNum(sales.length);
  if ($('sales-total-revenue')) $('sales-total-revenue').textContent = fmtMoney(rev);
  if ($('sales-total-profit')) $('sales-total-profit').textContent = fmtMoney(prof);
  if (sales.length === 0) { tbody.innerHTML = ''; empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  tbody.innerHTML = sales.map(s => `<tr><td class="px-4 py-3 font-mono text-xs font-bold">${escapeHtml(s.receiptNo || '—')}</td><td class="px-4 py-3">${fmtDateTime(s.createdAt)}</td><td class="px-4 py-3">${escapeHtml(s.cashierName || '—')}</td><td class="px-4 py-3 text-center">${(s.items || []).reduce((sum, it) => sum + (Number(it.qty) || 0), 0)}</td><td class="px-4 py-3">${escapeHtml(s.paymentMethod || '—')}</td><td class="px-4 py-3 text-right font-extrabold">${fmtMoney(s.total)}</td><td class="px-4 py-3 text-right"><button data-action="view" data-id="${s.id}" class="rounded-lg border px-2.5 py-1.5 text-xs font-bold">Receipt</button></td></tr>`).join('');
  tbody.querySelectorAll('[data-action="view"]').forEach(btn => btn.addEventListener('click', () => reprintSale(btn.dataset.id)));
}

async function reprintSale(saleId) {
  const snap = await getDoc(tenantDoc('sales', saleId));
  if (!snap.exists()) return;
  state.currentReceiptSale = { id: snap.id, ...snap.data() };
  renderReceipt(state.currentReceiptSale); openModal('receipt-modal');
}

function exportSalesCsv() {
  if (!isAdminRole(state.profile.role) || state.salesCache.length === 0) return;
  const rows = [['Receipt No', 'Date', 'Cashier', 'Payment', 'Subtotal', 'Discount', 'Tax', 'Total'].join(',')];
  state.salesCache.forEach(s => rows.push([s.receiptNo, fmtDateTime(s.createdAt), s.cashierName, s.paymentMethod, s.subtotal, s.discount, s.tax, s.total].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')));
  const url = URL.createObjectURL(new Blob(['\ufeff' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a'); a.href = url; a.download = `alexai-sales-${toLocalIsoDate()}.csv`; a.click(); URL.revokeObjectURL(url);
}

let usersUnsub = null;
function loadUsers() {
  if (usersUnsub) usersUnsub();
  usersUnsub = onSnapshot(query(collection(db, 'users'), orderBy('createdAt', 'desc')), (snap) => {
    const users = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
    const tbody = $('users-tbody'), empty = $('users-empty'); if (!tbody || !empty) return;
    if (users.length === 0) { tbody.innerHTML = ''; empty.classList.remove('hidden'); return; }
    empty.classList.add('hidden');
    tbody.innerHTML = users.map(u => `<tr><td class="px-4 py-3 font-bold">${escapeHtml(u.name || '—')}</td><td class="px-4 py-3">${escapeHtml(u.email || '—')}</td><td class="px-4 py-3">${escapeHtml(u.role || '—')}</td><td class="px-4 py-3">${u.active !== false ? 'Active' : 'Disabled'}</td><td class="px-4 py-3 text-right"><button data-action="edit" data-uid="${u.uid}" class="rounded-lg border px-2.5 py-1.5 text-xs font-bold">Edit</button></td></tr>`).join('');
    tbody.querySelectorAll('[data-action="edit"]').forEach(btn => btn.addEventListener('click', () => { const u = users.find(x => x.uid === btn.dataset.uid); if (u) openUserForm(u); }));
  });
}

$('add-user-btn')?.addEventListener('click', () => openUserForm());
function openUserForm(user = null) {
  const isEdit = !!user;
  $('user-modal-title').textContent = isEdit ? 'Edit User' : 'Add User';
  $('user-uid').value = user?.uid || ''; $('user-name-input').value = user?.name || '';
  $('user-email-input').value = user?.email || ''; $('user-email-input').disabled = isEdit;
  $('user-password-input').value = ''; $('user-password-row').style.display = isEdit ? 'none' : '';
  $('user-role-select').value = user?.role || 'cashier'; $('user-active-checkbox').checked = user ? (user.active !== false) : true;
  openModal('user-modal');
}
['user-cancel-btn', 'user-close-x'].forEach(id => $(id)?.addEventListener('click', () => closeModal('user-modal')));
function getSecondaryAuth() { return state.secondaryAuth || (state.secondaryAuth = getAuth(initializeApp(firebaseConfig, 'ALEXAI-Secondary'))); }
$('user-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const uid = $('user-uid').value, name = $('user-name-input').value.trim(), email = $('user-email-input').value.trim(), role = $('user-role-select').value, active = $('user-active-checkbox').checked, password = $('user-password-input').value;
  if (uid) await updateDoc(doc(db, 'users', uid), { name, role, active });
  else {
    const sec = getSecondaryAuth(), cred = await createUserWithEmailAndPassword(sec, email, password); await signOut(sec);
    await setDoc(doc(db, 'users', cred.user.uid), { name, email, role, active, allowedTenantIds: { [state.tenantId]: true }, createdAt: serverTimestamp() });
  }
  closeModal('user-modal'); toast('User saved.', 'success');
});

function populateSettingsForm() {
  const s = state.settings;
  $('store-name').value = s.storeName || ''; $('store-address').value = s.address || '';
  $('store-phone').value = s.phone || ''; $('store-currency').value = s.currency || 'Ks';
  $('store-footer').value = s.receiptFooter || '';
  $('kpay-account').value = s.kpayAccount || ''; $('wave-account').value = s.waveAccount || '';
  $('kpay-qr-url').value = s.kpayQrUrl || ''; $('wave-qr-url').value = s.waveQrUrl || '';
  $('tax-enabled').checked = !!s.taxEnabled; $('tax-rate').value = s.taxRate ?? 0;
  $('settings-saved-note')?.classList.add('hidden');
}

$('settings-form')?.addEventListener('submit', async (e) => {
  e.preventDefault(); $('settings-save-btn').disabled = true;
  try {
    await setDoc(tenantDoc('settings', 'store'), {
      storeName: $('store-name').value.trim() || 'Jan7 MiniMart',
      address: $('store-address').value.trim(), phone: $('store-phone').value.trim(),
      currency: $('store-currency').value.trim() || 'Ks', receiptFooter: $('store-footer').value.trim(),
      kpayAccount: $('kpay-account').value.trim(), waveAccount: $('wave-account').value.trim(),
      kpayQrUrl: $('kpay-qr-url').value.trim(), waveQrUrl: $('wave-qr-url').value.trim(),
      taxEnabled: $('tax-enabled').checked, taxRate: parseFloat($('tax-rate').value) || 0, updatedAt: serverTimestamp()
    }, { merge: true });
    $('settings-saved-note')?.classList.remove('hidden'); toast('Settings saved.', 'success');
  } catch (err) { toast(err.message, 'error'); } finally { $('settings-save-btn').disabled = false; }
});

$('dashboard-refresh-btn')?.addEventListener('click', loadDashboard);
async function loadDashboard() {
  if (!isAdminRole(state.profile.role)) return;
  if ($('dashboard-date')) $('dashboard-date').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const lowStock = state.products.filter(p => (p.stock || 0) <= (p.lowStockThreshold || 10));
  if ($('kpi-lowstock')) $('kpi-lowstock').textContent = fmtNum(lowStock.length);
  const snap = await getDocs(query(tenantCol('sales'), where('createdAt', '>=', Timestamp.fromDate(startOfDay())), where('createdAt', '<=', Timestamp.fromDate(endOfDay())), orderBy('createdAt', 'desc')));
  const sales = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  const totalSales = sales.reduce((s, x) => s + (Number(x.total) || 0), 0);
  let profit = 0; const productSales = {};
  sales.forEach(s => (s.items || []).forEach(it => {
    profit += ((Number(it.unitPrice) || 0) - (Number(it.costPrice) || 0)) * (Number(it.qty) || 0);
    if (!productSales[it.productId]) productSales[it.productId] = { name: it.name, qty: 0, revenue: 0 };
    productSales[it.productId].qty += Number(it.qty) || 0; productSales[it.productId].revenue += Number(it.subtotal) || 0;
  }));
  if ($('kpi-sales')) $('kpi-sales').textContent = fmtMoney(totalSales);
  if ($('kpi-orders')) $('kpi-orders').textContent = fmtNum(sales.length);
  if ($('kpi-profit')) $('kpi-profit').textContent = fmtMoney(profit);
  const top = Object.values(productSales).sort((a, b) => b.qty - a.qty).slice(0, 5);
  if ($('top-products-list')) $('top-products-list').innerHTML = top.length === 0 ? '<div class="p-6 text-center text-sm text-slate-400">No sales yet today.</div>' : top.map((p, i) => `<div class="flex items-center gap-3 px-3 py-2.5"><span class="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-100 text-sm font-extrabold text-brand-700">${i + 1}</span><div class="min-w-0 flex-1"><p class="truncate text-sm font-bold">${escapeHtml(p.name)}</p><p class="text-xs text-slate-500">${fmtNum(p.qty)} sold</p></div><p class="text-sm font-extrabold text-emerald-600">${fmtMoney(p.revenue)}</p></div>`).join('');
  const recent = sales.slice(0, 10);
  if ($('recent-sales-list')) {
    $('recent-sales-list').innerHTML = recent.length === 0 ? '<div class="p-6 text-center text-sm text-slate-400">No transactions yet.</div>' : recent.map(s => `<button data-id="${s.id}" class="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50"><div class="min-w-0 flex-1"><p class="truncate font-mono text-xs font-bold">${escapeHtml(s.receiptNo || '—')}</p><p class="text-xs text-slate-500">${fmtDateTime(s.createdAt)}</p></div><div class="text-right"><p class="text-sm font-extrabold">${fmtMoney(s.total)}</p><p class="text-[10px] font-bold uppercase text-slate-400">${escapeHtml(s.paymentMethod || '')}</p></div></button>`).join('');
    $('recent-sales-list').querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => reprintSale(btn.dataset.id)));
  }
}

const SAMPLE_PRODUCTS = [
  { barcode: '1001', name: 'Drinking Water 500ml', category: 'Drinks', costPrice: 250, sellingPrice: 400, stock: 120, lowStockThreshold: 20, unit: 'pcs', packSize: 20, packPrice: 7000 },
  { barcode: '1002', name: 'Coca-Cola 330ml', category: 'Drinks', costPrice: 700, sellingPrice: 1000, stock: 60, lowStockThreshold: 12, unit: 'pcs', packSize: 24, packPrice: 22000 },
  { barcode: '1003', name: 'Oishi Green Tea', category: 'Drinks', costPrice: 800, sellingPrice: 1200, stock: 45, lowStockThreshold: 10, unit: 'pcs', packSize: 12, packPrice: 13500 }
];
$('seed-products-btn')?.addEventListener('click', async () => {
  if (!isAdminRole(state.profile?.role) || state.products.length > 0) return;
  for (const p of SAMPLE_PRODUCTS) await addDoc(tenantCol('products'), { ...p, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  toast('Sample products seeded.', 'success');
});

// ============================================================
// CREDIT BOOK
// ============================================================
function initCreditBook() { if (!state.creditCustomersUnsub) startCreditCustomersListener(); else renderCreditCustomers(); }
function startCreditCustomersListener() {
  if (state.creditCustomersUnsub) state.creditCustomersUnsub();
  state.creditCustomersUnsub = onSnapshot(query(tenantCol('credit_customers'), orderBy('name')), (snap) => {
    state.creditCustomers = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderCreditCustomers();
    if ($('payment-modal')?.style.display === 'flex' && state.paymentMethod === 'Credit') populateCreditPaymentSelect();
    if (state.selectedCreditCustomerId) renderCreditDetailHeader();
  });
}
function renderCreditCustomers() {
  const listEl = $('credit-customer-list'), emptyEl = $('credit-customer-empty'); if (!listEl || !emptyEl) return;
  const totalOut = state.creditCustomers.reduce((s, c) => s + (Number(c.balance) || 0), 0);
  if ($('credit-total-outstanding')) $('credit-total-outstanding').textContent = `Total Outstanding: ${fmtMoney(totalOut)}`;
  const term = ($('credit-search')?.value || '').trim().toLowerCase();
  const filtered = state.creditCustomers.filter(c => !term || (c.name || '').toLowerCase().includes(term) || (c.phone || '').toLowerCase().includes(term));
  if (filtered.length === 0) { listEl.innerHTML = ''; emptyEl.classList.remove('hidden'); return; }
  emptyEl.classList.add('hidden');
  listEl.innerHTML = filtered.map(c => `<button type="button" data-cid="${c.id}" class="flex w-full items-center justify-between px-4 py-3 text-left ${c.id === state.selectedCreditCustomerId ? 'bg-brand-50' : 'hover:bg-slate-50'}"><div><p class="text-sm font-bold">${escapeHtml(c.name)}</p><p class="text-xs text-slate-500">${escapeHtml(c.phone || '—')}</p></div><span class="text-sm font-extrabold text-rose-600">${fmtMoney(c.balance)}</span></button>`).join('');
  listEl.querySelectorAll('button[data-cid]').forEach(btn => btn.addEventListener('click', () => selectCreditCustomer(btn.dataset.cid)));
}
function selectCreditCustomer(id) {
  state.selectedCreditCustomerId = id; renderCreditCustomers(); renderCreditDetailHeader();
  $('credit-detail-empty')?.classList.add('hidden'); $('credit-detail-panel')?.classList.remove('hidden');
  startCreditEntriesListener(id);
}
function renderCreditDetailHeader() {
  const c = state.creditCustomers.find(x => x.id === state.selectedCreditCustomerId); if (!c) return;
  $('credit-selected-name').textContent = c.name || '—'; $('credit-selected-phone').textContent = c.phone || 'No phone';
  $('credit-selected-balance').textContent = fmtMoney(c.balance);
}
function startCreditEntriesListener(customerId) {
  if (state.creditEntriesUnsub) state.creditEntriesUnsub();
  state.creditEntriesUnsub = onSnapshot(query(tenantCol('credit_entries'), where('customerId', '==', customerId), limit(200)), (snap) => {
    const entries = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.toDate?.()?.getTime() || 0) - (a.createdAt?.toDate?.()?.getTime() || 0)).slice(0, 100);
    const tbody = $('credit-entries-tbody'), empty = $('credit-entries-empty'); if (!tbody || !empty) return;
    if (entries.length === 0) { tbody.innerHTML = ''; empty.classList.remove('hidden'); return; }
    empty.classList.add('hidden');
    tbody.innerHTML = entries.map(e => `<tr><td class="px-4 py-3">${fmtDateTime(e.createdAt)}</td><td class="px-4 py-3 text-right font-bold ${Number(e.delta) >= 0 ? 'text-rose-600' : 'text-emerald-600'}">${Number(e.delta) >= 0 ? '+' : ''}${fmtNum(e.delta)}</td><td class="px-4 py-3 text-right font-extrabold">${fmtNum(e.balanceAfter)}</td><td class="px-4 py-3">${escapeHtml(e.note || '—')}</td><td class="px-4 py-3 text-xs text-slate-500">${escapeHtml(e.createdByName || '—')}</td></tr>`).join('');
  });
}
$('credit-search')?.addEventListener('input', renderCreditCustomers);
$('credit-refresh-btn')?.addEventListener('click', startCreditCustomersListener);
$('credit-add-customer-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('credit-new-name').value.trim(), phone = $('credit-new-phone').value.trim();
  if (!name) return;
  const ref = await addDoc(tenantCol('credit_customers'), { name, phone, balance: 0, updatedAt: serverTimestamp() });
  $('credit-new-name').value = ''; $('credit-new-phone').value = ''; selectCreditCustomer(ref.id);
});
$('credit-entry-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedCreditCustomerId) return;
  const delta = parseFloat($('credit-entry-delta').value), note = $('credit-entry-note').value.trim();
  if (!Number.isFinite(delta) || delta === 0) return;
  const custRef = tenantDoc('credit_customers', state.selectedCreditCustomerId), entryRef = doc(tenantCol('credit_entries'));
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(custRef); if (!snap.exists()) return;
    const balanceAfter = (Number(snap.data().balance) || 0) + delta;
    tx.update(custRef, { balance: balanceAfter, updatedAt: serverTimestamp() });
    tx.set(entryRef, { customerId: state.selectedCreditCustomerId, customerName: snap.data().name || '', delta, balanceAfter, note, receiptNo: '', createdByUid: state.profile?.uid || '', createdByName: state.profile?.name || '', createdAt: serverTimestamp() });
  });
  $('credit-entry-delta').value = ''; $('credit-entry-note').value = ''; toast('Credit entry saved.', 'success');
});

$('confirm-ok-btn')?.addEventListener('click', () => resolveConfirm(true));
$('confirm-cancel-btn')?.addEventListener('click', () => resolveConfirm(false));

setTimeout(() => {
  if ($('loading-overlay')?.style.display !== 'none') {
    hideLoadingOverlay();
    if (!state.authUser) { if ($('app-shell')) $('app-shell').style.display = 'none'; if ($('login-screen')) $('login-screen').style.display = 'flex'; }
  }
}, 5000);
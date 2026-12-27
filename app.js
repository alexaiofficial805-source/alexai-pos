// ============================================================
// ALEXAI MiniMart POS — Application Logic (Firebase v11 modular)
// Multi-tenant aware (tenants/{tenantId}/...)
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
  scannerLastKey: 0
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
  inventory: ['admin', 'platform_admin'],
  sales:     ['admin', 'platform_admin', 'cashier'],
  users:     ['admin', 'platform_admin'],
  settings:  ['admin', 'platform_admin']
};

const VIEW_TITLES = {
  dashboard: 'Dashboard',
  pos:       'Point of Sale',
  inventory: 'Inventory',
  sales:     'Sales & Reports',
  users:     'Users',
  settings:  'Settings'
};

function fmtNum(n) {
  return (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
}
function fmtMoney(n) {
  return `${state.settings.currency \vert{}\vert{} 'Ks'}${fmtNum(n)}`;
}
function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}${pad(d.getHours())}:${pad(d.getMinutes())}`; } function fmtDate(ts) { if (!ts) return '—'; const d = ts.toDate ? ts.toDate() : new Date(ts); const pad = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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
  const el = document.createElement('div');
  el.className = `toast-${type}`; const icon = type === 'success' ? '<svg class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>' : type === 'error' ? '<svg class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>' : '<svg class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z"/></svg>'; el.innerHTML = `${icon}<span class="flex-1">${escapeHtml(message)}</span>`;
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
  return ['payment-modal', 'receipt-modal', 'shortcuts-modal', 'product-modal', 'user-modal', 'confirm-modal']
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
  box.textContent = msg;
  box.classList.remove('hidden');
}
function hideLoginError() {
  $('login-error').classList.add('hidden');
}

$('login-form').addEventListener('submit', async (e) => {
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

$('toggle-password-btn').addEventListener('click', () => {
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

$('logout-btn').addEventListener('click', async () => {
  const ok = await showConfirm('Sign out?', 'You will need to sign in again to continue.');
  if (!ok) return;
  try {
    await signOut(auth);
  } catch (err) {
    toast('Sign-out failed: ' + err.message, 'error');
  }
});

onAuthStateChanged(auth, async (user) => {
  $('loading-overlay').style.display = 'none';

  if (!user) {
    if (state.productsUnsub) { state.productsUnsub(); state.productsUnsub = null; }
    if (state.settingsUnsub) { state.settingsUnsub(); state.settingsUnsub = null; }
    state.authUser = null;
    state.profile = null;
    state.tenantId = 'tenant_1';
    state.cart = [];
    state.products = [];
    $('app-shell').style.display = 'none';
    $('login-screen').style.display = 'flex';
    $('login-btn').disabled = false;
    $('login-btn-text').textContent = 'Sign In';
    $('login-spinner').classList.add('hidden');
    $('login-password').value = '';
    return;
  }

  try {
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

    $('login-screen').style.display = 'none';
    $('app-shell').style.display = '';
    applyRoleUI();
    updateUserBadge();

    startSettingsListener();
    startProductsListener();

    navigateTo(isAdminRole(data.role) ? 'dashboard' : 'pos');

    updateTopbarClock();
    setInterval(updateTopbarClock, 30000);
  } catch (err) {
    console.error(err);
    toast('Failed to load profile: ' + err.message, 'error');
    await signOut(auth);
  }
});

function updateUserBadge() {
  if (!state.profile) return;
  $('user-name').textContent = state.profile.name || state.authUser?.email || '—';
  $('user-role').textContent = state.profile.role || '—';
  $('user-avatar').textContent = (state.profile.name || state.authUser?.email || '?').trim().charAt(0).toUpperCase();
}

function updateTopbarClock() {
  const now = new Date();
  const opts = { weekday: 'short', hour: '2-digit', minute: '2-digit' };
  $('topbar-clock').textContent = now.toLocaleString('en-US', opts);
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

  $('seed-products-btn').classList.toggle('hidden', !isAdmin);
  $('export-csv-btn').classList.toggle('hidden', !isAdmin);
}

// ============================================================
// NAVIGATION
// ============================================================
function navigateTo(view) {
  if (!state.profile) return;
  const allowed = NAV_ROLES[view] || [];
  if (!allowed.includes(state.profile.role)) {
    toast('You do not have access to that section.', 'error');
    return;
  }

  $$('.view').forEach(v => v.style.display = 'none');
  const target = $(`view-${view}`); if (target) target.style.display = '';  $$('.nav-link').forEach(btn => { btn.classList.toggle('nav-link-active', btn.dataset.nav === view); });  $('topbar-title').textContent = VIEW_TITLES[view] \vert{}\vert{} 'ALEXAI MiniMart POS';  $('sidebar').classList.add('-translate-x-full'); $('sidebar-backdrop').style.display = 'none';  if (view === 'dashboard')   loadDashboard(); if (view === 'pos')         { renderCategoryPills(); renderProductGrid(); renderCart(); setTimeout(() => $('pos-search').focus(), 60); } if (view === 'inventory')   renderInventory(); if (view === 'sales')       loadSales(); if (view === 'users')       loadUsers(); if (view === 'settings')    populateSettingsForm(); }  $$('.nav-link').forEach(btn => { btn.addEventListener('click', () => navigateTo(btn.dataset.nav)); });  $('menu-toggle-btn').addEventListener('click', () => { const sidebar = $('sidebar'); const backdrop = $('sidebar-backdrop'); const isOpen = !sidebar.classList.contains('-translate-x-full'); if (isOpen) { sidebar.classList.add('-translate-x-full'); backdrop.style.display = 'none'; } else { sidebar.classList.remove('-translate-x-full'); backdrop.style.display = ''; } }); $('sidebar-backdrop').addEventListener('click', () => { $('sidebar').classList.add('-translate-x-full'); $('sidebar-backdrop').style.display = 'none'; });  // ============================================================ // SETTINGS LISTENER (Tenant-scoped) // ============================================================ function startSettingsListener() { if (state.settingsUnsub) state.settingsUnsub(); const ref = tenantDoc('settings', 'store'); state.settingsUnsub = onSnapshot(ref, (snap) => { if (snap.exists()) { state.settings = { ...state.settings, ...snap.data() }; } $('topbar-store-name').textContent = state.settings.storeName \vert{}\vert{} 'ALEXAI MiniMart'; $('tax-rate-display').textContent = `${state.settings.taxRate || 0}%`;
    if (state.settings.taxEnabled && !state.taxEnabled) {
      state.taxEnabled = true;
      $('tax-toggle').checked = true;
    }
    if (!state.settings.taxEnabled) {
      state.taxEnabled = false;
      $('tax-toggle').checked = false;
    }
    if (state.cart.length > 0) renderCart();
  }, (err) => {
    console.error('Settings listener error:', err);
    toast('Could not load store settings.', 'error');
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
    const posVisible = $('view-pos').style.display !== 'none';
    const invVisible = $('view-inventory').style.display !== 'none';
    if (posVisible) { renderCategoryPills(); renderProductGrid(); }
    if (invVisible) renderInventory();
    if (isAdminRole(state.profile?.role)) {
      $('seed-products-btn').classList.toggle('hidden', state.products.length > 0);
    }
    if (state.cart.length > 0) validateCartAgainstStock();
  }, (err) => {
    console.error('Products listener error:', err);
    toast('Could not load products.', 'error');
  });
}

// ============================================================
// POS: CATEGORIES & PRODUCT GRID
// ============================================================
const CATEGORIES = ['All', 'Drinks', 'Snacks', 'Groceries', 'Household'];

function renderCategoryPills() {
  const container = $('category-pills');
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
  const search = $('pos-search').value.trim().toLowerCase();

  let filtered = state.products.filter(p => {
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

$('pos-search').addEventListener('input', () => {
  $('pos-search-clear').classList.toggle('hidden', !$('pos-search').value);
  renderProductGrid();
});
$('pos-search-clear').addEventListener('click', () => {
  $('pos-search').value = '';
  $('pos-search-clear').classList.add('hidden');
  renderProductGrid();
  $('pos-search').focus();
});

$('pos-search').addEventListener('keydown', (e) => {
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
      toast(`Only ${stock} ${product.unit \vert{}\vert{} 'pcs'} of "${product.name}" in stock.`, 'error');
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
    toast(`Only ${stock}${item.unit} in stock.`, 'error');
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
  const discVal = parseFloat($('discount-input').value) || 0;
  let discount = 0;
  if (state.discountType === 'percent') {
    discount = subtotal * (discVal / 100);
  } else {
    discount = discVal;
  }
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
          <p class="text-xs text-slate-500">${fmtMoney(item.unitPrice)} × ${item.qty}${escapeHtml(item.unit)}</p>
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
  $('cart-subtotal').textContent = fmtNum(subtotal);
  $('cart-discount-display').textContent = fmtNum(discount);
  $('cart-tax-display').textContent = fmtNum(tax);
  $('cart-total').textContent = fmtMoney(total);
  $('tax-rate-display').textContent = `${taxRate}%`;
  $('cart-tax-row').style.display = taxRate > 0 ? '' : 'none';

  $('checkout-btn').disabled = state.cart.length === 0;
}

$('discount-type').addEventListener('change', (e) => {
  state.discountType = e.target.value;
  renderCart();
});
$('discount-input').addEventListener('input', renderCart);

$('tax-toggle').addEventListener('change', (e) => {
  state.taxEnabled = e.target.checked;
  renderCart();
});

$('clear-cart-btn').addEventListener('click', clearCartWithConfirm);
async function clearCartWithConfirm() {
  if (state.cart.length === 0) return;
  const ok = await showConfirm('Clear cart?', 'All items in the current order will be removed.');
  if (!ok) return;
  state.cart = [];
  $('discount-input').value = '0';
  renderCart();
}

// ============================================================
// USB BARCODE SCANNER SUPPORT
// ============================================================
function isTypingInInput(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

function processBarcode(code) {
  const product = state.products.find(p => (p.barcode || '') === code);
  if (!product) {
    toast(`No product for barcode: ${code}`, 'error'); playBeep(false); return; } if ((product.stock \vert{}\vert{} 0) <= 0) { toast(`"${product.name}" is out of stock.`, 'error');
    playBeep(false);
    return;
  }
  addToCart(product, true);
  playBeep(true);
  toast(`Scanned: ${product.name}`, 'success', 1200);
}

function handleGlobalKeydown(e) {
  const posVisible = $('view-pos')?.style.display !== 'none';
  if (!posVisible) return;

  if (anyModalOpen()) {
    handleModalShortcuts(e);
    return;
  }

  if (handlePOSShortcuts(e)) return;
  if (isTypingInInput(e.target)) return;

  const now = Date.now();
  if (e.key === 'Enter') {
    if (state.scannerBuffer.length >= 4) {
      e.preventDefault();
      clearTimeout(state.scannerTimer);
      const code = state.scannerBuffer;
      state.scannerBuffer = '';
      processBarcode(code);
    }
    return;
  }
  if (e.key.length === 1) {
    if (now - state.scannerLastKey > 200) {
      state.scannerBuffer = '';
    }
    state.scannerBuffer += e.key;
    state.scannerLastKey = now;
    clearTimeout(state.scannerTimer);
    state.scannerTimer = setTimeout(() => {
      if (state.scannerBuffer.length >= 4) {
        const code = state.scannerBuffer;
        state.scannerBuffer = '';
        processBarcode(code);
      } else {
        state.scannerBuffer = '';
      }
    }, 60);
  }
}

function handlePOSShortcuts(e) {
  switch (e.key) {
    case 'F2':
      e.preventDefault();
      $('pos-search').focus();
      $('pos-search').select();
      return true;
    case 'F4':
      e.preventDefault();
      $('discount-input').focus();
      $('discount-input').select();
      return true;
    case 'F8':
      e.preventDefault();
      clearCartWithConfirm();
      return true;
    case 'F9':
      e.preventDefault();
      openPaymentModal();
      return true;
    case 'Enter':
      if (e.ctrlKey && state.cart.length > 0) {
        e.preventDefault();
        openPaymentModal();
        return true;
      }
      return false;
    case 'Escape':
      if ($('pos-search').value) {
        $('pos-search').value = '';
        $('pos-search-clear').classList.add('hidden');
        renderProductGrid();
      } else if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
      return true;
  }
  return false;
}

function handleModalShortcuts(e) {
  if ($('payment-modal').style.display === 'flex') {
    if (e.key === 'Escape') { e.preventDefault(); closeModal('payment-modal'); return; }
    if (e.key === 'Enter' && !isTypingInInput(e.target)) { e.preventDefault(); confirmPayment(); return; }
    if (e.key === 'Enter' && e.target.id === 'amount-received') { e.preventDefault(); confirmPayment(); return; }
  }
  if ($('receipt-modal').style.display === 'flex') {
    if (e.key === 'Escape') { e.preventDefault(); closeModal('receipt-modal'); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'p') { e.preventDefault(); printReceipt(); return; }
  }
  if ($('shortcuts-modal').style.display === 'flex') {
    if (e.key === 'Escape') { e.preventDefault(); closeModal('shortcuts-modal'); return; }
  }
  if ($('product-modal').style.display === 'flex') {
    if (e.key === 'Escape') { e.preventDefault(); closeModal('product-modal'); return; }
  }
  if ($('user-modal').style.display === 'flex') {
    if (e.key === 'Escape') { e.preventDefault(); closeModal('user-modal'); return; }
  }
  if ($('confirm-modal').style.display === 'flex') {
    if (e.key === 'Escape') { e.preventDefault(); resolveConfirm(false); return; }
  }
}

document.addEventListener('keydown', handleGlobalKeydown);

// ============================================================
// PAYMENT
// ============================================================
$('checkout-btn').addEventListener('click', openPaymentModal);

function openPaymentModal() {
  if (state.cart.length === 0) { toast('Cart is empty.', 'info'); return; }
  const { total } = calcTotals();
  if (total <= 0) { toast('Total must be greater than zero.', 'error'); return; }

  state.paymentMethod = 'Cash';
  $('payment-total').textContent = fmtMoney(total);
  $('payment-error').classList.add('hidden');
  $('amount-received').value = '';
  $('payment-change').textContent = fmtNum(0);

  $$('#payment-methods .pay-method').forEach(btn => {
    btn.classList.toggle('pay-method-selected', btn.dataset.method === 'Cash');
  });
  $('payment-cash-fields').style.display = '';
  $('payment-confirm-text').textContent = 'Confirm Payment';
  $('payment-confirm-btn').disabled = false;

  openModal('payment-modal');
  setTimeout(() => $('amount-received').focus(), 80);
}

$$('#payment-methods .pay-method').forEach(btn => {
  btn.addEventListener('click', () => {
    state.paymentMethod = btn.dataset.method;
    $$('#payment-methods .pay-method').forEach(b => {
      b.classList.toggle('pay-method-selected', b === btn);
    });
    $('payment-cash-fields').style.display = state.paymentMethod === 'Cash' ? '' : 'none';
    if (state.paymentMethod === 'Cash') {
      $('amount-received').focus();
      updateChangeDue();
    } else {
      const { total } = calcTotals();
      $('amount-received').value = total;
      $('payment-change').textContent = fmtNum(0);
    }
  });
});

$('amount-received').addEventListener('input', updateChangeDue);
function updateChangeDue() {
  const { total } = calcTotals();
  const received = parseFloat($('amount-received').value) || 0;
  const change = Math.max(0, received - total);
  $('payment-change').textContent = fmtNum(change);
}

$$('.quick-cash').forEach(btn => {
  btn.addEventListener('click', () => {
    const val = btn.dataset.quickCash;
    const { total } = calcTotals();
    const input = $('amount-received');
    if (val === 'exact') {
      input.value = total;
    } else {
      const add = parseFloat(val) || 0;
      const current = parseFloat(input.value) || 0;
      input.value = current + add;
    }
    updateChangeDue();
    input.focus();
  });
});

['payment-cancel-btn', 'payment-cancel-x'].forEach(id => {
  $(id).addEventListener('click', () => closeModal('payment-modal'));
});
$$('#payment-modal [data-close-payment]').forEach(el => {
  el.addEventListener('click', () => closeModal('payment-modal'));
});

function showPaymentError(msg) {
  const box = $('payment-error');
  box.textContent = msg;
  box.classList.remove('hidden');
}

$('payment-confirm-btn').addEventListener('click', confirmPayment);
async function confirmPayment() {
  const { subtotal, discount, tax, total } = calcTotals();
  const method = state.paymentMethod;

  let amountReceived = total;
  if (method === 'Cash') {
    amountReceived = parseFloat($('amount-received').value) || 0;
    if (amountReceived < total) {
      showPaymentError(`Amount received (${fmtMoney(amountReceived)}) is less than total (${fmtMoney(total)}).`);
      return;
    }
  }
  const changeDue = Math.max(0, amountReceived - total);

  const btn = $('payment-confirm-btn');
  const spinner = $('payment-spinner');
  const text = $('payment-confirm-text');
  btn.disabled = true;
  spinner.classList.remove('hidden');
  text.textContent = 'Processing…';
  $('payment-error').classList.add('hidden');

  const receiptNo = generateReceiptNo();
  const salePayload = {
    tenantId: state.tenantId,
    receiptNo,
    items: state.cart.map(i => ({
      productId: i.productId,
      barcode: i.barcode,
      name: i.name,
      qty: i.qty,
      unitPrice: i.unitPrice,
      costPrice: i.costPrice,
      subtotal: i.unitPrice * i.qty
    })),
    subtotal,
    discount,
    tax,
    total,
    paymentMethod: method,
    amountReceived,
    changeDue,
    cashierUid: state.profile.uid,
    cashierName: state.profile.name || state.authUser?.email || 'Unknown'
  };

  try {
    const saleId = await completeSaleTransaction(salePayload);

    const snap = await getDoc(tenantDoc('sales', saleId));
    state.currentReceiptSale = { id: saleId, ...snap.data() };

    state.cart = [];
    $('discount-input').value = '0';
    $('tax-toggle').checked = state.settings.taxEnabled;
    state.taxEnabled = state.settings.taxEnabled;
    renderCart();

    closeModal('payment-modal');
    renderReceipt(state.currentReceiptSale);
    openModal('receipt-modal');
    toast('Sale completed!', 'success');
    playBeep(true);
  } catch (err) {
    console.error(err);
    showPaymentError(err.message || 'Sale failed. Please try again.');
    playBeep(false);
  } finally {
    btn.disabled = false;
    spinner.classList.add('hidden');
    text.textContent = 'Confirm Payment';
  }
}

async function completeSaleTransaction(saleData) {
  const saleRef = doc(tenantCol('sales'));
  await runTransaction(db, async (tx) => {
    const productRefs = saleData.items.map(i => tenantDoc('products', i.productId));
    const productSnaps = await Promise.all(productRefs.map(ref => tx.get(ref)));

    productSnaps.forEach((snap, idx) => {
      const item = saleData.items[idx];
      if (!snap.exists()) {
        throw new Error(`Product not found: ${item.name}`);
      }
      const stock = snap.data().stock || 0;
      if (stock < item.qty) {
        throw new Error(`Insufficient stock for "${item.name}" (have ${stock}, need${item.qty}).`);
      }
    });

    productSnaps.forEach((snap, idx) => {
      const item = saleData.items[idx];
      tx.update(productRefs[idx], {
        stock: snap.data().stock - item.qty,
        updatedAt: serverTimestamp()
      });
    });

    tx.set(saleRef, {
      ...saleData,
      createdAt: serverTimestamp()
    });
  });
  return saleRef.id;
}

// ============================================================
// RECEIPT
// ============================================================
function renderReceipt(sale) {
  const container = $('receipt-content');
  if (!sale) { container.innerHTML = '<p class="r-center">No receipt data.</p>'; return; }

  const s = state.settings;
  const itemsHtml = sale.items.map(it => `
    <tr>
      <td style="width:60%">
        <div class="r-bold">${escapeHtml(it.name)}</div>
        <div style="font-size:10px;color:#333">${it.qty} ${escapeHtml(it.unit \vert{}\vert{} 'pcs')} ×${fmtNum(it.unitPrice)}</div>
      </td>
      <td class="r-right r-bold" style="vertical-align:middle">${fmtNum(it.subtotal)}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="r-center">
      <h2>${escapeHtml(s.storeName \vert{}\vert{} 'ALEXAI MiniMart')}</h2>${s.address ? `<p style="font-size:10px">${escapeHtml(s.address)}</p>` : ''}
      ${s.phone ? `<p style="font-size:10px">Tel: ${escapeHtml(s.phone)}</p>` : ''}
    </div>
    <hr/>
    <div style="font-size:11px">
      <div><span class="r-bold">Receipt:</span> ${escapeHtml(sale.receiptNo || '—')}</div>
      <div><span class="r-bold">Date:</span> ${fmtDateTime(sale.createdAt)}</div>
      <div><span class="r-bold">Cashier:</span> ${escapeHtml(sale.cashierName || '—')}</div>
    </div>
    <hr/>
    <table>
      <thead>
        <tr><th style="text-align:left">Item</th><th class="r-right">Amount</th></tr>
      </thead>
      <tbody>${itemsHtml}</tbody>
    </table>
    <hr/>
    <div style="font-size:11px">
      <div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>${fmtNum(sale.subtotal)}</span></div>${sale.discount > 0 ? `<div style="display:flex;justify-content:space-between"><span>Discount</span><span>-${fmtNum(sale.discount)}</span></div>` : ''}
      ${sale.tax > 0 ? `<div style="display:flex;justify-content:space-between"><span>Tax</span><span>${fmtNum(sale.tax)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-weight:800;font-size:14px;margin-top:4px;border-top:1px dashed #000;padding-top:4px">
        <span>TOTAL</span><span>${s.currency \vert{}\vert{} 'Ks'}${fmtNum(sale.total)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;margin-top:4px"><span>Payment</span><span>${escapeHtml(sale.paymentMethod || '—')}</span></div>
      <div style="display:flex;justify-content:space-between"><span>Received</span><span>${fmtNum(sale.amountReceived)}</span></div>
      <div style="display:flex;justify-content:space-between"><span>Change</span><span>${fmtNum(sale.changeDue)}</span></div>
    </div>
    <hr/>
    <p class="r-center" style="font-size:10px">${escapeHtml(s.receiptFooter || 'Thank you for shopping with us!')}</p>
  `;
}

$('close-receipt-x').addEventListener('click', () => closeModal('receipt-modal'));
$$('#receipt-modal [data-close-receipt]').forEach(el => {
  el.addEventListener('click', () => closeModal('receipt-modal'));
});
$('new-sale-btn').addEventListener('click', () => {
  closeModal('receipt-modal');
  navigateTo('pos');
});
$('print-receipt-btn').addEventListener('click', printReceipt);

function printReceipt() {
  const content = $('receipt-content');
  if (!content) return;
  const win = window.open('', '_blank', 'width=420,height=640');
  if (!win) { toast('Please allow popups to print the receipt.', 'error'); return; }
  win.document.write(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Receipt</title>
      <style>
        @page { size: 80mm auto; margin: 0; }
        * { box-sizing: border-box; }
        body { font-family: 'Courier New', ui-monospace, monospace; font-size: 12px; line-height: 1.45; margin: 0; padding: 4mm

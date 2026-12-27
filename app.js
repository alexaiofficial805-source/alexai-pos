// ============================================================
// ALEXAI MiniMart POS — Application Logic (Firebase v11 modular)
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

import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js';

// ============================================================
// GLOBAL STATE
// ============================================================
const state = {
  authUser: null,            // Firebase Auth user
  profile: null,             // users/{uid} document data + uid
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
// UTILITIES
// ============================================================
const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const NAV_ROLES = {
  dashboard: ['admin'],
  pos:       ['admin', 'cashier'],
  inventory: ['admin'],
  sales:     ['admin', 'cashier'],
  users:     ['admin'],
  settings:  ['admin']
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
  return `${state.settings.currency || 'Ks'} ${fmtNum(n)}`;
}
function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtDate(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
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
// Unlock audio on first user gesture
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

// ---------- Login form ----------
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
    // onAuthStateChanged will handle profile loading + UI switch
  } catch (err) {
    showLoginError(authError(err.code));
    btn.disabled = false;
    text.textContent = 'Sign In';
    spinner.classList.add('hidden');
  }
});

// Toggle password visibility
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

// ---------- Logout ----------
$('logout-btn').addEventListener('click', async () => {
  const ok = await showConfirm('Sign out?', 'You will need to sign in again to continue.');
  if (!ok) return;
  try {
    await signOut(auth);
  } catch (err) {
    toast('Sign-out failed: ' + err.message, 'error');
  }
});

// ---------- Auth state observer ----------
onAuthStateChanged(auth, async (user) => {
  $('loading-overlay').style.display = 'none';

  if (!user) {
    // Clean up listeners
    if (state.productsUnsub) { state.productsUnsub(); state.productsUnsub = null; }
    if (state.settingsUnsub) { state.settingsUnsub(); state.settingsUnsub = null; }
    state.authUser = null;
    state.profile = null;
    state.cart = [];
    state.products = [];
    // Show login, hide app
    $('app-shell').style.display = 'none';
    $('login-screen').style.display = 'flex';
    $('login-btn').disabled = false;
    $('login-btn-text').textContent = 'Sign In';
    $('login-spinner').classList.add('hidden');
    $('login-password').value = '';
    return;
  }

  // Load user profile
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
    if (data.role !== 'admin' && data.role !== 'cashier') {
      await signOut(auth);
      showLoginError('Your account role is not configured correctly.');
      return;
    }

    state.authUser = user;
    state.profile = { uid: user.uid, ...data };

    // Update UI
    $('login-screen').style.display = 'none';
    $('app-shell').style.display = '';
    applyRoleUI();
    updateUserBadge();

    // Real-time listeners
    startSettingsListener();
    startProductsListener();

    // Navigate to default view
    navigateTo(data.role === 'admin' ? 'dashboard' : 'pos');

    // Update topbar store name after settings load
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
  $('user-name').textContent = state.profile.name || '—';
  $('user-role').textContent = state.profile.role || '—';
  $('user-avatar').textContent = (state.profile.name || '?').trim().charAt(0).toUpperCase();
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

  $$('.nav-link').forEach(btn => {
    const nav = btn.dataset.nav;
    const allowed = NAV_ROLES[nav] || [];
    btn.style.display = allowed.includes(role) ? '' : 'none';
  });

  // Seed button only for admin (and only when products empty — handled later)
  $('seed-products-btn').classList.toggle('hidden', role !== 'admin');
  // Export CSV only for admin
  $('export-csv-btn').classList.toggle('hidden', role !== 'admin');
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
  const target = $(`view-${view}`);
  if (target) target.style.display = '';

  $$('.nav-link').forEach(btn => {
    btn.classList.toggle('nav-link-active', btn.dataset.nav === view);
  });

  $('topbar-title').textContent = VIEW_TITLES[view] || 'ALEXAI MiniMart POS';

  // Close mobile sidebar
  $('sidebar').classList.add('-translate-x-full');
  $('sidebar-backdrop').style.display = 'none';

  // Per-view hooks
  if (view === 'dashboard')   loadDashboard();
  if (view === 'pos')         { renderCategoryPills(); renderProductGrid(); renderCart(); setTimeout(() => $('pos-search').focus(), 60); }
  if (view === 'inventory')   renderInventory();
  if (view === 'sales')       loadSales();
  if (view === 'users')       loadUsers();
  if (view === 'settings')    populateSettingsForm();
}

// Sidebar nav button clicks
$$('.nav-link').forEach(btn => {
  btn.addEventListener('click', () => navigateTo(btn.dataset.nav));
});

// Mobile sidebar toggle
$('menu-toggle-btn').addEventListener('click', () => {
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
$('sidebar-backdrop').addEventListener('click', () => {
  $('sidebar').classList.add('-translate-x-full');
  $('sidebar-backdrop').style.display = 'none';
});

// ============================================================
// SETTINGS LISTENER
// ============================================================
function startSettingsListener() {
  if (state.settingsUnsub) state.settingsUnsub();
  const ref = doc(db, 'settings', 'store');
  state.settingsUnsub = onSnapshot(ref, (snap) => {
    if (snap.exists()) {
      state.settings = { ...state.settings, ...snap.data() };
    }
    // Apply to UI
    $('topbar-store-name').textContent = state.settings.storeName || 'ALEXAI MiniMart';
    $('tax-rate-display').textContent = `${state.settings.taxRate || 0}%`;
    // If settings tax is enabled and user hasn't toggled, follow it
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
// PRODUCTS LISTENER (Real-time)
// ============================================================
function startProductsListener() {
  if (state.productsUnsub) state.productsUnsub();
  const q = query(collection(db, 'products'), orderBy('name'));
  state.productsUnsub = onSnapshot(q, (snapshot) => {
    state.products = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    // Update view-specific UIs
    const posVisible = $('view-pos').style.display !== 'none';
    const invVisible = $('view-inventory').style.display !== 'none';
    if (posVisible) { renderCategoryPills(); renderProductGrid(); }
    if (invVisible) renderInventory();
    // Show/hide seed button based on emptiness
    if (state.profile?.role === 'admin') {
      $('seed-products-btn').classList.toggle('hidden', state.products.length > 0);
    }
    // Validate cart against new stock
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

// Search input → live filter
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

// Search Enter → manual barcode add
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
      // Just show filtered results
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

    // Bind item controls
    container.querySelectorAll('.cart-item').forEach(row => {
      const pid = row.dataset.pid;
      row.querySelector('[data-action="inc"]').addEventListener('click', () => updateCartQty(pid, 1));
      row.querySelector('[data-action="dec"]').addEventListener('click', () => updateCartQty(pid, -1));
      row.querySelector('[data-action="remove"]').addEventListener('click', () => removeFromCart(pid));
    });
  }

  // Totals
  const { subtotal, discount, tax, total, taxRate } = calcTotals();
  $('cart-subtotal').textContent = fmtNum(subtotal);
  $('cart-discount-display').textContent = fmtNum(discount);
  $('cart-tax-display').textContent = fmtNum(tax);
  $('cart-total').textContent = fmtMoney(total);
  $('tax-rate-display').textContent = `${taxRate}%`;
  $('cart-tax-row').style.display = taxRate > 0 ? '' : 'none';

  $('checkout-btn').disabled = state.cart.length === 0;
}

// Discount type select
$('discount-type').addEventListener('change', (e) => {
  state.discountType = e.target.value;
  renderCart();
});
$('discount-input').addEventListener('input', renderCart);

// Tax toggle
$('tax-toggle').addEventListener('change', (e) => {
  state.taxEnabled = e.target.checked;
  renderCart();
});

// Clear cart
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
    toast(`No product for barcode: ${code}`, 'error');
    playBeep(false);
    return;
  }
  if ((product.stock || 0) <= 0) {
    toast(`"${product.name}" is out of stock.`, 'error');
    playBeep(false);
    return;
  }
  addToCart(product, true);
  playBeep(true);
  toast(`Scanned: ${product.name}`, 'success', 1200);
}

function handleGlobalKeydown(e) {
  // Only active on POS view
  const posVisible = $('view-pos')?.style.display !== 'none';
  if (!posVisible) return;

  // Modal guard
  if (anyModalOpen()) {
    handleModalShortcuts(e);
    return;
  }

  // Shortcuts (work regardless of focus)
  if (handlePOSShortcuts(e)) return;

  // Scanner capture (only when NOT typing in an input)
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
    // Reset buffer if gap is too large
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

// Install global listener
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

  // Update method buttons
  $$('#payment-methods .pay-method').forEach(btn => {
    btn.classList.toggle('pay-method-selected', btn.dataset.method === 'Cash');
  });
  $('payment-cash-fields').style.display = '';
  $('payment-confirm-text').textContent = 'Confirm Payment';
  $('payment-confirm-btn').disabled = false;

  openModal('payment-modal');
  setTimeout(() => $('amount-received').focus(), 80);
}

// Payment method selection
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
      // Non-cash methods: auto-set received = total
      const { total } = calcTotals();
      $('amount-received').value = total;
      $('payment-change').textContent = fmtNum(0);
    }
  });
});

// Amount received input
$('amount-received').addEventListener('input', updateChangeDue);
function updateChangeDue() {
  const { total } = calcTotals();
  const received = parseFloat($('amount-received').value) || 0;
  const change = Math.max(0, received - total);
  $('payment-change').textContent = fmtNum(change);
}

// Quick cash buttons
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

// Payment cancel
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

// Confirm payment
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
    cashierName: state.profile.name || 'Unknown'
  };

  try {
    const saleId = await completeSaleTransaction(salePayload);

    // Fetch the committed sale to get serverTimestamp
    const snap = await getDoc(doc(db, 'sales', saleId));
    state.currentReceiptSale = { id: saleId, ...snap.data() };

    // Clear cart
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
  const saleRef = doc(collection(db, 'sales'));
  await runTransaction(db, async (tx) => {
    const productRefs = saleData.items.map(i => doc(db, 'products', i.productId));
    const productSnaps = await Promise.all(productRefs.map(ref => tx.get(ref)));

    // Validate stock
    productSnaps.forEach((snap, idx) => {
      const item = saleData.items[idx];
      if (!snap.exists()) {
        throw new Error(`Product not found: ${item.name}`);
      }
      const stock = snap.data().stock || 0;
      if (stock < item.qty) {
        throw new Error(`Insufficient stock for "${item.name}" (have ${stock}, need ${item.qty}).`);
      }
    });

    // Deduct stock
    productSnaps.forEach((snap, idx) => {
      const item = saleData.items[idx];
      tx.update(productRefs[idx], {
        stock: snap.data().stock - item.qty,
        updatedAt: serverTimestamp()
      });
    });

    // Create sale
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
        <div style="font-size:10px;color:#333">${it.qty} ${escapeHtml(it.unit || 'pcs')} × ${fmtNum(it.unitPrice)}</div>
      </td>
      <td class="r-right r-bold" style="vertical-align:middle">${fmtNum(it.subtotal)}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="r-center">
      <h2>${escapeHtml(s.storeName || 'ALEXAI MiniMart')}</h2>
      ${s.address ? `<p style="font-size:10px">${escapeHtml(s.address)}</p>` : ''}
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
      <div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>${fmtNum(sale.subtotal)}</span></div>
      ${sale.discount > 0 ? `<div style="display:flex;justify-content:space-between"><span>Discount</span><span>-${fmtNum(sale.discount)}</span></div>` : ''}
      ${sale.tax > 0 ? `<div style="display:flex;justify-content:space-between"><span>Tax</span><span>${fmtNum(sale.tax)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-weight:800;font-size:14px;margin-top:4px;border-top:1px dashed #000;padding-top:4px">
        <span>TOTAL</span><span>${s.currency || 'Ks'} ${fmtNum(sale.total)}</span>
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
        body { font-family: 'Courier New', ui-monospace, monospace; font-size: 12px; line-height: 1.45; margin: 0; padding: 4mm; width: 80mm; color: #000; }
        h2 { font-size: 15px; font-weight: 800; margin: 0 0 2px; letter-spacing: 0.5px; }
        p { margin: 1px 0; }
        hr { border: none; border-top: 1px dashed #000; margin: 6px 0; }
        table { width: 100%; border-collapse: collapse; }
        th, td { padding: 2px 0; font-size: 11px; vertical-align: top; }
        .r-center { text-align: center; }
        .r-right  { text-align: right; }
        .r-bold   { font-weight: 700; }
      </style>
    </head>
    <body>${content.innerHTML}</body>
    </html>
  `);
  win.document.close();
  win.onload = () => {
    win.focus();
    win.print();
    setTimeout(() => win.close(), 400);
  };
}

// ============================================================
// SHORTCUTS MODAL
// ============================================================
$('shortcuts-btn').addEventListener('click', () => openModal('shortcuts-modal'));
$('close-shortcuts-x').addEventListener('click', () => closeModal('shortcuts-modal'));
$$('#shortcuts-modal [data-close-shortcuts]').forEach(el => {
  el.addEventListener('click', () => closeModal('shortcuts-modal'));
});

// ============================================================
// INVENTORY (Admin)
// ============================================================
$('add-product-btn').addEventListener('click', () => openProductForm());
$('inventory-search').addEventListener('input', renderInventory);

function renderInventory() {
  const tbody = $('inventory-tbody');
  const empty = $('inventory-empty');
  const filter = $('inventory-search').value.trim().toLowerCase();

  const list = state.products.filter(p => {
    if (!filter) return true;
    return (p.name || '').toLowerCase().includes(filter)
        || (p.barcode || '').toLowerCase().includes(filter)
        || (p.category || '').toLowerCase().includes(filter);
  });

  $('inventory-count').textContent = `${state.products.length} product${state.products.length === 1 ? '' : 's'}`;

  if (list.length === 0) {
    tbody.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  tbody.innerHTML = list.map(p => {
    const low = (p.stock || 0) <= (p.lowStockThreshold || 10);
    return `
      <tr class="${low ? 'bg-amber-50' : ''}">
        <td class="px-4 py-3 font-mono text-xs text-slate-600">${escapeHtml(p.barcode || '—')}</td>
        <td class="px-4 py-3">
          <p class="font-bold text-slate-800">${escapeHtml(p.name || '—')}</p>
          ${low ? '<span class="mt-0.5 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-700">Low Stock</span>' : ''}
        </td>
        <td class="px-4 py-3 text-slate-600">${escapeHtml(p.category || '—')}</td>
        <td class="px-4 py-3 text-right tabular-nums text-slate-600">${fmtNum(p.costPrice)}</td>
        <td class="px-4 py-3 text-right font-bold tabular-nums text-slate-800">${fmtNum(p.sellingPrice)}</td>
        <td class="px-4 py-3 text-center">
          <span class="rounded-md px-2 py-1 text-xs font-bold tabular-nums ${low ? 'bg-amber-100 text-amber-800' : 'bg-emerald-50 text-emerald-700'}">
            ${fmtNum(p.stock)}
          </span>
        </td>
        <td class="px-4 py-3 text-slate-600">${escapeHtml(p.unit || '—')}</td>
        <td class="px-4 py-3">
          <div class="flex justify-end gap-1.5">
            <button data-action="edit" data-id="${p.id}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50">Edit</button>
            <button data-action="delete" data-id="${p.id}" class="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-bold text-rose-600 transition hover:bg-rose-50">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-action="edit"]').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = state.products.find(x => x.id === btn.dataset.id);
      if (p) openProductForm(p);
    });
  });
  tbody.querySelectorAll('[data-action="delete"]').forEach(btn => {
    btn.addEventListener('click', () => deleteProduct(btn.dataset.id));
  });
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
  setTimeout(() => $('product-barcode').focus(), 80);
}

['product-cancel-btn', 'product-close-x'].forEach(id => {
  $(id).addEventListener('click', () => closeModal('product-modal'));
});
$$('#product-modal [data-close-product]').forEach(el => {
  el.addEventListener('click', () => closeModal('product-modal'));
});

$('product-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('product-id').value;
  const data = {
    barcode: $('product-barcode').value.trim(),
    name: $('product-name').value.trim(),
    category: $('product-category').value,
    costPrice: parseFloat($('product-cost').value) || 0,
    sellingPrice: parseFloat($('product-price').value) || 0,
    stock: parseInt($('product-stock').value, 10) || 0,
    lowStockThreshold: parseInt($('product-threshold').value, 10) || 10,
    unit: $('product-unit').value.trim() || 'pcs',
    updatedAt: serverTimestamp()
  };

  if (!data.barcode || !data.name) {
    showProductError('Barcode and name are required.');
    return;
  }
  if (data.sellingPrice < data.costPrice && data.costPrice > 0) {
    // soft warning, but allow — some stores sell at cost
    const ok = await showConfirm('Selling price is below cost', 'Continue anyway?');
    if (!ok) return;
  }

  // Duplicate barcode check
  const dup = state.products.find(p => p.barcode === data.barcode && p.id !== id);
  if (dup) {
    showProductError(`Barcode "${data.barcode}" already belongs to "${dup.name}".`);
    return;
  }

  $('product-save-btn').disabled = true;
  try {
    if (id) {
      await updateDoc(doc(db, 'products', id), data);
      toast('Product updated.', 'success');
    } else {
      data.createdAt = serverTimestamp();
      await addDoc(collection(db, 'products'), data);
      toast('Product added.', 'success');
    }
    closeModal('product-modal');
  } catch (err) {
    console.error(err);
    showProductError(err.message || 'Save failed.');
  } finally {
    $('product-save-btn').disabled = false;
  }
});

function showProductError(msg) {
  const box = $('product-error');
  box.textContent = msg;
  box.classList.remove('hidden');
}

async function deleteProduct(id) {
  const p = state.products.find(x => x.id === id);
  if (!p) return;
  const ok = await showConfirm('Delete product?', `"${p.name}" will be permanently removed from inventory.`);
  if (!ok) return;
  try {
    await deleteDoc(doc(db, 'products', id));
    toast('Product deleted.', 'success');
  } catch (err) {
    toast('Delete failed: ' + err.message, 'error');
  }
}

// ============================================================
// SALES HISTORY & REPORTS
// ============================================================
$('sales-refresh-btn').addEventListener('click', loadSales);
$('export-csv-btn').addEventListener('click', exportSalesCsv);

// Default filters to today
function initSalesFilters() {
  const today = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  $('sales-date-from').value = iso(today);
  $('sales-date-to').value = iso(today);
}

let salesFilterUnsub = null;

async function loadSales() {
  const fromStr = $('sales-date-from').value;
  const toStr = $('sales-date-to').value;

  const fromDate = fromStr ? startOfDay(new Date(fromStr)) : startOfDay(new Date());
  const toDate = toStr ? endOfDay(new Date(toStr)) : endOfDay(new Date());

  const scopeNote = $('sales-scope-note');
  if (state.profile.role === 'cashier') {
    scopeNote.textContent = "Showing your sales from today (cashiers see own records only).";
    // Force today for cashiers
    const today = new Date().toISOString().slice(0, 10);
    $('sales-date-from').value = today;
    $('sales-date-to').value = today;
  } else {
    scopeNote.textContent = `Showing sales from ${fmtDate(fromDate)} to ${fmtDate(toDate)}.`;
  }

  try {
    const q = query(
      collection(db, 'sales'),
      where('createdAt', '>=', Timestamp.fromDate(fromDate)),
      where('createdAt', '<=', Timestamp.fromDate(toDate)),
      orderBy('createdAt', 'desc'),
      limit(500)
    );
    const snap = await getDocs(q);
    let sales = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Cashier: own only
    if (state.profile.role === 'cashier') {
      sales = sales.filter(s => s.cashierUid === state.profile.uid);
    }

    // Payment filter (client-side)
    const payFilter = $('sales-payment-filter').value;
    if (payFilter !== 'all') {
      sales = sales.filter(s => s.paymentMethod === payFilter);
    }

    // Search filter (client-side)
    const searchTerm = $('sales-search').value.trim().toLowerCase();
    if (searchTerm) {
      sales = sales.filter(s =>
        (s.receiptNo || '').toLowerCase().includes(searchTerm)
        || (s.cashierName || '').toLowerCase().includes(searchTerm)
      );
    }

    state.salesCache = sales;
    renderSalesTable(sales);
  } catch (err) {
    console.error(err);
    if (err.code === 'failed-precondition') {
      toast('Firestore index required. Check browser console for the link to create it.', 'error', 5000);
    } else {
      toast('Failed to load sales: ' + err.message, 'error');
    }
    state.salesCache = [];
    renderSalesTable([]);
  }
}

// Bind filter changes
$('sales-date-from').addEventListener('change', loadSales);
$('sales-date-to').addEventListener('change', loadSales);
$('sales-payment-filter').addEventListener('change', loadSales);
$('sales-search').addEventListener('input', debounce(loadSales, 300));

function renderSalesTable(sales) {
  const tbody = $('sales-tbody');
  const empty = $('sales-empty');

  // Summary
  const totalCount = sales.length;
  const totalRevenue = sales.reduce((s, x) => s + (Number(x.total) || 0), 0);
  const totalProfit = sales.reduce((s, x) => {
    return s + (x.items || []).reduce((sum, it) =>
      sum + ((Number(it.unitPrice) || 0) - (Number(it.costPrice) || 0)) * (Number(it.qty) || 0), 0);
  }, 0);

  $('sales-total-count').textContent = fmtNum(totalCount);
  $('sales-total-revenue').textContent = fmtMoney(totalRevenue);
  $('sales-total-profit').textContent = fmtMoney(totalProfit);

  if (sales.length === 0) {
    tbody.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  tbody.innerHTML = sales.map(s => {
    const itemCount = (s.items || []).reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
    return `
      <tr class="hover:bg-slate-50">
        <td class="px-4 py-3 font-mono text-xs font-bold text-slate-700">${escapeHtml(s.receiptNo || '—')}</td>
        <td class="px-4 py-3 text-slate-600">${fmtDateTime(s.createdAt)}</td>
        <td class="px-4 py-3 text-slate-600">${escapeHtml(s.cashierName || '—')}</td>
        <td class="px-4 py-3 text-center tabular-nums text-slate-600">${itemCount}</td>
        <td class="px-4 py-3">
          <span class="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">${escapeHtml(s.paymentMethod || '—')}</span>
        </td>
        <td class="px-4 py-3 text-right font-extrabold tabular-nums text-slate-800">${fmtMoney(s.total)}</td>
        <td class="px-4 py-3">
          <div class="flex justify-end gap-1.5">
            <button data-action="view" data-id="${s.id}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50">Receipt</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-action="view"]').forEach(btn => {
    btn.addEventListener('click', () => reprintSale(btn.dataset.id));
  });
}

async function reprintSale(saleId) {
  try {
    const snap = await getDoc(doc(db, 'sales', saleId));
    if (!snap.exists()) { toast('Sale not found.', 'error'); return; }
    state.currentReceiptSale = { id: snap.id, ...snap.data() };
    renderReceipt(state.currentReceiptSale);
    openModal('receipt-modal');
  } catch (err) {
    toast('Could not load sale: ' + err.message, 'error');
  }
}

function exportSalesCsv() {
  if (state.profile.role !== 'admin') { toast('Only admins can export.', 'error'); return; }
  const rows = state.salesCache;
  if (rows.length === 0) { toast('No sales to export.', 'info'); return; }

  const header = ['Receipt No', 'Date', 'Cashier', 'Payment', 'Subtotal', 'Discount', 'Tax', 'Total', 'Items', 'Profit'];
  const csvRows = [header.join(',')];

  rows.forEach(s => {
    const itemCount = (s.items || []).reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
    const profit = (s.items || []).reduce((sum, it) =>
      sum + ((Number(it.unitPrice) || 0) - (Number(it.costPrice) || 0)) * (Number(it.qty) || 0), 0);
    const cols = [
      s.receiptNo || '',
      fmtDateTime(s.createdAt),
      s.cashierName || '',
      s.paymentMethod || '',
      Number(s.subtotal) || 0,
      Number(s.discount) || 0,
      Number(s.tax) || 0,
      Number(s.total) || 0,
      itemCount,
      profit
    ].map(v => `"${String(v).replace(/"/g, '""')}"`);
    csvRows.push(cols.join(','));
  });

  const blob = new Blob(['\ufeff' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `alexai-sales-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  toast('CSV exported.', 'success');
}

// ============================================================
// USERS (Admin only)
// ============================================================
let usersUnsub = null;

function loadUsers() {
  if (usersUnsub) usersUnsub();
  const q = query(collection(db, 'users'), orderBy('createdAt', 'desc'));
  usersUnsub = onSnapshot(q, (snap) => {
    const users = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
    renderUsersTable(users);
  }, (err) => {
    console.error(err);
    toast('Could not load users: ' + err.message, 'error');
  });
}

function renderUsersTable(users) {
  const tbody = $('users-tbody');
  const empty = $('users-empty');
  if (users.length === 0) {
    tbody.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  tbody.innerHTML = users.map(u => `
    <tr class="hover:bg-slate-50">
      <td class="px-4 py-3 font-bold text-slate-800">${escapeHtml(u.name || '—')}</td>
      <td class="px-4 py-3 text-slate-600">${escapeHtml(u.email || '—')}</td>
      <td class="px-4 py-3">
        <span class="rounded-full px-2 py-0.5 text-[11px] font-bold ${u.role === 'admin' ? 'bg-brand-100 text-brand-700' : 'bg-slate-100 text-slate-600'}">
          ${escapeHtml(u.role || '—')}
        </span>
      </td>
      <td class="px-4 py-3">
        <span class="rounded-full px-2 py-0.5 text-[11px] font-bold ${u.active !== false ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'}">
          ${u.active !== false ? 'Active' : 'Disabled'}
        </span>
      </td>
      <td class="px-4 py-3">
        <div class="flex justify-end gap-1.5">
          <button data-action="toggle" data-uid="${u.uid}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50">
            ${u.active !== false ? 'Disable' : 'Enable'}
          </button>
          <button data-action="edit" data-uid="${u.uid}" class="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50">Edit</button>
        </div>
      </td>
    </tr>
  `).join('');

  tbody.querySelectorAll('[data-action="toggle"]').forEach(btn => {
    btn.addEventListener('click', () => toggleUserActive(btn.dataset.uid));
  });
  tbody.querySelectorAll('[data-action="edit"]').forEach(btn => {
    btn.addEventListener('click', () => {
      const u = users.find(x => x.uid === btn.dataset.uid);
      if (u) openUserForm(u);
    });
  });
}

async function toggleUserActive(uid) {
  if (uid === state.profile.uid) {
    toast('You cannot disable your own account.', 'error');
    return;
  }
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) { toast('User not found.', 'error'); return; }
    const current = snap.data().active !== false;
    await updateDoc(doc(db, 'users', uid), { active: !current });
    toast(!current ? 'User enabled.' : 'User disabled.', 'success');
  } catch (err) {
    toast('Failed: ' + err.message, 'error');
  }
}

$('add-user-btn').addEventListener('click', () => openUserForm());

function openUserForm(user = null) {
  const isEdit = !!user;
  $('user-modal-title').textContent = isEdit ? 'Edit User' : 'Add User';
  $('user-uid').value = user?.uid || '';
  $('user-name-input').value = user?.name || '';
  $('user-email-input').value = user?.email || '';
  $('user-email-input').disabled = isEdit; // email is tied to auth account
  $('user-password-input').value = '';
  $('user-password-row').style.display = isEdit ? 'none' : '';
  $('user-role-select').value = user?.role || 'cashier';
  $('user-active-checkbox').checked = user ? (user.active !== false) : true;
  $('user-error').classList.add('hidden');
  openModal('user-modal');
  setTimeout(() => $('user-name-input').focus(), 80);
}

['user-cancel-btn', 'user-close-x'].forEach(id => {
  $(id).addEventListener('click', () => closeModal('user-modal'));
});
$$('#user-modal [data-close-user]').forEach(el => {
  el.addEventListener('click', () => closeModal('user-modal'));
});

// Secondary auth for creating users without losing admin session
function getSecondaryAuth() {
  if (state.secondaryAuth) return state.secondaryAuth;
  const secondaryApp = initializeApp(firebaseConfig, 'ALEXAI-Secondary');
  state.secondaryAuth = getAuth(secondaryApp);
  return state.secondaryAuth;
}

async function createAuthUser(email, password) {
  const sec = getSecondaryAuth();
  const cred = await createUserWithEmailAndPassword(sec, email, password);
  const uid = cred.user.uid;
  await signOut(sec);
  return uid;
}

$('user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const uid = $('user-uid').value;
  const name = $('user-name-input').value.trim();
  const email = $('user-email-input').value.trim();
  const role = $('user-role-select').value;
  const active = $('user-active-checkbox').checked;
  const password = $('user-password-input').value;

  if (!name || !email) { showUserError('Name and email are required.'); return; }
  if (!uid && (!password || password.length < 6)) {
    showUserError('Temporary password must be at least 6 characters.');
    return;
  }

  $('user-save-btn').disabled = true;
  try {
    if (uid) {
      // Edit — update profile doc only
      await updateDoc(doc(db, 'users', uid), { name, role, active });
      toast('User updated.', 'success');
    } else {
      // Create new auth account on secondary app
      let newUid;
      try {
        newUid = await createAuthUser(email, password);
      } catch (err) {
        if (err.code === 'auth/email-already-in-use') {
          showUserError('That email is already registered in Firebase Auth.');
          return;
        }
        throw err;
      }
      await setDoc(doc(db, 'users', newUid), {
        name, email, role, active,
        createdAt: serverTimestamp()
      });
      toast('User created.', 'success');
    }
    closeModal('user-modal');
  } catch (err) {
    console.error(err);
    showUserError(err.message || 'Save failed.');
  } finally {
    $('user-save-btn').disabled = false;
  }
});

function showUserError(msg) {
  const box = $('user-error');
  box.textContent = msg;
  box.classList.remove('hidden');
}

// ============================================================
// SETTINGS (Admin)
// ============================================================
function populateSettingsForm() {
  const s = state.settings;
  $('store-name').value = s.storeName || '';
  $('store-address').value = s.address || '';
  $('store-phone').value = s.phone || '';
  $('store-currency').value = s.currency || 'Ks';
  $('store-footer').value = s.receiptFooter || '';
  $('tax-enabled').checked = !!s.taxEnabled;
  $('tax-rate').value = s.taxRate ?? 0;
  $('settings-saved-note').classList.add('hidden');
}

$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = {
    storeName: $('store-name').value.trim() || 'ALEXAI MiniMart',
    address: $('store-address').value.trim(),
    phone: $('store-phone').value.trim(),
    currency: $('store-currency').value.trim() || 'Ks',
    receiptFooter: $('store-footer').value.trim(),
    taxEnabled: $('tax-enabled').checked,
    taxRate: parseFloat($('tax-rate').value) || 0,
    updatedAt: serverTimestamp()
  };

  $('settings-save-btn').disabled = true;
  try {
    await setDoc(doc(db, 'settings', 'store'), data, { merge: true });
    $('settings-saved-note').classList.remove('hidden');
    toast('Settings saved.', 'success');
    setTimeout(() => $('settings-saved-note').classList.add('hidden'), 2500);
  } catch (err) {
    toast('Save failed: ' + err.message, 'error');
  } finally {
    $('settings-save-btn').disabled = false;
  }
});

// ============================================================
// DASHBOARD
// ============================================================
$('dashboard-refresh-btn').addEventListener('click', loadDashboard);

async function loadDashboard() {
  if (state.profile.role !== 'admin') return;

  // Date header
  $('dashboard-date').textContent = new Date().toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
  });

  // Low stock count (from live products)
  const lowStock = state.products.filter(p => (p.stock || 0) <= (p.lowStockThreshold || 10));
  $('kpi-lowstock').textContent = fmtNum(lowStock.length);

  // Fetch today's sales
  try {
    const from = Timestamp.fromDate(startOfDay());
    const to = Timestamp.fromDate(endOfDay());
    const q = query(
      collection(db, 'sales'),
      where('createdAt', '>=', from),
      where('createdAt', '<=', to),
      orderBy('createdAt', 'desc')
    );
    const snap = await getDocs(q);
    const sales = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // KPIs
    const totalSales = sales.reduce((s, x) => s + (Number(x.total) || 0), 0);
    let profit = 0;
    sales.forEach(s => {
      (s.items || []).forEach(it => {
        profit += ((Number(it.unitPrice) || 0) - (Number(it.costPrice) || 0)) * (Number(it.qty) || 0);
      });
    });

    $('kpi-sales').textContent = fmtMoney(totalSales);
    $('kpi-orders').textContent = fmtNum(sales.length);
    $('kpi-profit').textContent = fmtMoney(profit);

    // Top selling products
    const productSales = {};
    sales.forEach(s => {
      (s.items || []).forEach(it => {
        if (!productSales[it.productId]) {
          productSales[it.productId] = { name: it.name, qty: 0, revenue: 0 };
        }
        productSales[it.productId].qty += Number(it.qty) || 0;
        productSales[it.productId].revenue += Number(it.subtotal) || 0;
      });
    });
    const top = Object.values(productSales)
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);

    const topList = $('top-products-list');
    if (top.length === 0) {
      topList.innerHTML = '<div class="p-6 text-center text-sm text-slate-400">No sales yet today.</div>';
    } else {
      topList.innerHTML = top.map((p, idx) => `
        <div class="flex items-center gap-3 px-3 py-2.5">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-sm font-extrabold text-brand-700">${idx + 1}</span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-bold text-slate-800">${escapeHtml(p.name)}</p>
            <p class="text-xs text-slate-500">${fmtNum(p.qty)} sold</p>
          </div>
          <p class="shrink-0 text-sm font-extrabold tabular-nums text-emerald-600">${fmtMoney(p.revenue)}</p>
        </div>
      `).join('');
    }

    // Recent transactions
    const recent = sales.slice(0, 10);
    const recentList = $('recent-sales-list');
    if (recent.length === 0) {
      recentList.innerHTML = '<div class="p-6 text-center text-sm text-slate-400">No transactions yet.</div>';
    } else {
      recentList.innerHTML = recent.map(s => `
        <button data-id="${s.id}" class="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-slate-50">
          <div class="min-w-0 flex-1">
            <p class="truncate font-mono text-xs font-bold text-slate-700">${escapeHtml(s.receiptNo || '—')}</p>
            <p class="text-xs text-slate-500">${fmtDateTime(s.createdAt)} · ${escapeHtml(s.cashierName || '—')}</p>
          </div>
          <div class="text-right">
            <p class="text-sm font-extrabold tabular-nums text-slate-800">${fmtMoney(s.total)}</p>
            <p class="text-[10px] font-bold uppercase tracking-wide text-slate-400">${escapeHtml(s.paymentMethod || '')}</p>
          </div>
        </button>
      `).join('');
      recentList.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => reprintSale(btn.dataset.id));
      });
    }

  } catch (err) {
    console.error(err);
    if (err.code === 'failed-precondition') {
      toast('Firestore index required for dashboard. Check console for the link.', 'error', 5000);
    } else {
      toast('Could not load dashboard: ' + err.message, 'error');
    }
  }
}

// ============================================================
// SEED SAMPLE PRODUCTS (Admin)
// ============================================================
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

$('seed-products-btn').addEventListener('click', seedProducts);

async function seedProducts() {
  if (state.profile?.role !== 'admin') return;
  if (state.products.length > 0) {
    toast('Products already exist. Seeding skipped.', 'info');
    return;
  }
  const ok = await showConfirm('Seed sample products?', `This will add ${SAMPLE_PRODUCTS.length} sample items to your inventory.`);
  if (!ok) return;

  $('seed-products-btn').disabled = true;
  try {
    for (const p of SAMPLE_PRODUCTS) {
      await addDoc(collection(db, 'products'), {
        ...p,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    }
    toast(`${SAMPLE_PRODUCTS.length} products added.`, 'success');
  } catch (err) {
    toast('Seeding failed: ' + err.message, 'error');
  } finally {
    $('seed-products-btn').disabled = false;
  }
}

// ============================================================
// CONFIRM MODAL EVENTS
// ============================================================
$('confirm-ok-btn').addEventListener('click', () => resolveConfirm(true));
$('confirm-cancel-btn').addEventListener('click', () => resolveConfirm(false));
$$('#confirm-modal [data-close-confirm]').forEach(el => {
  el.addEventListener('click', () => resolveConfirm(false));
});

// ============================================================
// INIT
// ============================================================
initSalesFilters();
updateTopbarClock();
setInterval(updateTopbarClock, 30000);

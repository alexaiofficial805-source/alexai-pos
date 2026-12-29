// ============================================================
// Jan7 MiniMart POS — Patch v27 (Features #1-#11 + 4 New Items)
// ============================================================

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const QR_STORAGE_KEY = 'alexai_ewallet_qr_v1';
const UNIT_PRICES_KEY = 'alexai_unit_prices_v1';

const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function fmtNum(n) {
  return (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
}

// Receipt & Sales DateTime format: Dec,29,2026 3:44 PM
function formatReceiptDateTime(ts) {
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

// ------------------------------------------------------------
// #1: Stop auto-focus on amount-received so keyboard doesn't pop up
// ------------------------------------------------------------
function hookNoAutoKeyboardOnCheckout() {
  const payModal = $('payment-modal');
  const amtInput = $('amount-received');
  if (!payModal || !amtInput) return;

  const blurIfAutoFocused = () => {
    setTimeout(() => {
      if (document.activeElement === amtInput) amtInput.blur();
    }, 30);
    setTimeout(() => {
      if (document.activeElement === amtInput) amtInput.blur();
    }, 140);
  };

  const obs = new MutationObserver(() => {
    if (payModal.style.display === 'flex' || !payModal.classList.contains('hidden')) {
      blurIfAutoFocused();
    }
  });
  obs.observe(payModal, { attributes: true, attributeFilter: ['style', 'class'] });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'F9') blurIfAutoFocused();
  }, true);
}

// ------------------------------------------------------------
// #2: Add Product (1pcs / 1pk / 1card prices) + POS Current Order switcher
// ------------------------------------------------------------
function loadUnitPricesMap() {
  try { return JSON.parse(localStorage.getItem(UNIT_PRICES_KEY) || '{}'); }
  catch { return {}; }
}
function saveUnitPricesMap(map) {
  localStorage.setItem(UNIT_PRICES_KEY, JSON.stringify(map));
}

function getProductKey(nameText) {
  return String(nameText || '').trim().toLowerCase();
}

function ensureProductModalTierInputs() {
  const form = $('product-form');
  const saveBtnRow = $('product-save-btn')?.closest('div');
  if (!form || !saveBtnRow || $('patch-tier-prices')) return;

  const box = document.createElement('div');
  box.id = 'patch-tier-prices';
  box.className = 'grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5';
  box.innerHTML = `
    <div>
      <label class="mb-1 block text-[10px] font-bold uppercase text-slate-500">1pcs Price</label>
      <input id="patch-price-pcs" type="number" min="0" placeholder="pcs Ks" class="w-full rounded-lg border bg-white px-2.5 py-1.5 text-xs" />
    </div>
    <div>
      <label class="mb-1 block text-[10px] font-bold uppercase text-slate-500">1pk Price</label>
      <input id="patch-price-pk" type="number" min="0" placeholder="pk Ks" class="w-full rounded-lg border bg-white px-2.5 py-1.5 text-xs" />
    </div>
    <div>
      <label class="mb-1 block text-[10px] font-bold uppercase text-slate-500">1 Card Price</label>
      <input id="patch-price-card" type="number" min="0" placeholder="card Ks" class="w-full rounded-lg border bg-white px-2.5 py-1.5 text-xs" />
    </div>
  `;
  form.insertBefore(box, saveBtnRow);

  const pcsInput = $('product-price');
  const patchPcs = $('patch-price-pcs');
  const patchPk = $('patch-price-pk');
  const patchCard = $('patch-price-card');

  pcsInput?.addEventListener('input', () => {
    if (patchPcs && document.activeElement !== patchPcs) patchPcs.value = pcsInput.value;
  });
  patchPcs?.addEventListener('input', () => {
    if (pcsInput) {
      pcsInput.value = patchPcs.value;
      pcsInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  const modal = $('product-modal');
  if (modal) {
    const obs = new MutationObserver(() => {
      if (modal.style.display === 'flex') {
        setTimeout(() => {
          const nameVal = ($('product-name')?.value || '').trim();
          const map = loadUnitPricesMap();
          const saved = map[getProductKey(nameVal)] || {};
          if (patchPcs) patchPcs.value = pcsInput?.value || saved.pcs || '';
          if (patchPk) patchPk.value = saved.pk || $('product-pack-price')?.value || '';
          if (patchCard) patchCard.value = saved.card || '';
        }, 40);
      }
    });
    obs.observe(modal, { attributes: true, attributeFilter: ['style'] });
  }

  form.addEventListener('submit', () => {
    const nameKey = getProductKey($('product-name')?.value || '');
    if (!nameKey) return;
    const map = loadUnitPricesMap();
    const pcsPrice = Number($('patch-price-pcs')?.value || $('product-price')?.value || 0);
    const pkPrice = Number($('patch-price-pk')?.value || $('product-pack-price')?.value || 0);
    const cardPrice = Number($('patch-price-card')?.value || 0);
    map[nameKey] = { pcs: pcsPrice, pk: pkPrice, card: cardPrice };
    saveUnitPricesMap(map);
    if ($('product-pack-price') && pkPrice > 0) $('product-pack-price').value = String(pkPrice);
  });
}

function recalculateCartSummaryFromDom() {
  const cartItems = $('cart-items');
  if (!cartItems) return;

  let subtotal = 0;
  let totalQty = 0;

  cartItems.querySelectorAll('.cart-item').forEach((row) => {
    const qtyInput = row.querySelector('[data-action="qty-input"]');
    const sel = row.querySelector('.patch-unit-select');
    const amountEl = row.querySelector('.w-24');
    const qty = Math.max(1, parseFloat(qtyInput?.value || '1') || 1);
    const unitPrice = Number(sel?.dataset?.unitPrice || 0);
    const lineTotal = qty * unitPrice;
    subtotal += lineTotal;
    totalQty += qty;
    if (amountEl) amountEl.textContent = `Ks ${fmtNum(lineTotal)}`;
  });

  const discVal = parseFloat($('discount-input')?.value || '0') || 0;
  const discType = $('discount-type')?.value || 'percent';
  const discount = Math.max(0, Math.min(subtotal, discType === 'percent' ? subtotal * (discVal / 100) : discVal));
  const taxable = subtotal - discount;
  const taxEnabled = !!$('tax-toggle')?.checked;
  const taxRate = parseFloat(($('tax-rate-display')?.textContent || '0').replace(/[^\d.]/g, '')) || 0;
  const tax = taxEnabled ? taxable * (taxRate / 100) : 0;
  const total = taxable + tax;

  if ($('cart-subtotal')) $('cart-subtotal').textContent = fmtNum(subtotal);
  if ($('cart-discount-display')) $('cart-discount-display').textContent = fmtNum(discount);
  if ($('cart-tax-display')) $('cart-tax-display').textContent = fmtNum(tax);
  if ($('cart-total')) $('cart-total').textContent = `Ks ${fmtNum(total)}`;
  if ($('payment-total')) $('payment-total').textContent = `Ks ${fmtNum(total)}`;
  if ($('cart-count')) $('cart-count').textContent = String(Math.round(totalQty));
  if ($('floating-cart-total')) $('floating-cart-total').textContent = `Ks ${fmtNum(total)}`;
}

function hookCartUnitSwitcher() {
  const cartItems = $('cart-items');
  if (!cartItems || cartItems.dataset.patchedUnits) return;
  cartItems.dataset.patchedUnits = '1';

  const map = loadUnitPricesMap();

  const enhanceRows = () => {
    if (cartItems.dataset.updatingUnits) return;
    cartItems.dataset.updatingUnits = '1';
    try {
      cartItems.querySelectorAll('.cart-item').forEach((row) => {
        if (row.querySelector('.patch-unit-select')) return;
        const nameEl = row.querySelector('p.text-sm');
        const subEl = row.querySelector('p.text-xs');
        const qtyInput = row.querySelector('[data-action="qty-input"]');
        const nameKey = getProductKey(nameEl?.textContent || '');
        const saved = map[nameKey] || {};

        const baseMatch = (subEl?.textContent || '').match(/([\d,]+)/);
        const pcsPrice = Number(saved.pcs || (baseMatch ? baseMatch[1].replace(/,/g, '') : 0) || 0);
        const pkPrice = Number(saved.pk || 0);
        const cardPrice = Number(saved.card || 0);

        const sel = document.createElement('select');
        sel.className = 'patch-unit-select ml-1 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-xs font-bold text-slate-700';
        sel.innerHTML = `
          <option value="pcs" data-price="${pcsPrice}">1pcs (${fmtNum(pcsPrice)})</option>
          <option value="pk" data-price="${pkPrice || pcsPrice}">1pk (${fmtNum(pkPrice || pcsPrice)})</option>
          <option value="card" data-price="${cardPrice || pcsPrice}">1card (${fmtNum(cardPrice || pcsPrice)})</option>
        `;
        sel.dataset.unitPrice = String(pcsPrice);

        const syncRowPrice = () => {
          const opt = sel.selectedOptions[0];
          const price = Number(opt?.dataset?.price || pcsPrice || 0);
          sel.dataset.unitPrice = String(price);
          if (subEl) {
            const q = Math.max(1, parseFloat(qtyInput?.value || '1') || 1);
            subEl.textContent = `Ks ${fmtNum(price)} × ${q} ${sel.value}`;
          }
          recalculateCartSummaryFromDom();
        };

        sel.addEventListener('change', syncRowPrice);
        qtyInput?.addEventListener('input', syncRowPrice);
        qtyInput?.addEventListener('change', syncRowPrice);

        qtyInput?.insertAdjacentElement('afterend', sel);
        if (subEl) {
          const q = Math.max(1, parseFloat(qtyInput?.value || '1') || 1);
          subEl.textContent = `Ks ${fmtNum(pcsPrice)} × ${q} pcs`;
        }
      });
    } finally {
      delete cartItems.dataset.updatingUnits;
    }
  };

  const obs = new MutationObserver(enhanceRows);
  obs.observe(cartItems, { childList: true, subtree: true });
  enhanceRows();
}

// ------------------------------------------------------------
// #3: Make "Low Stock" text red in Inventory
// ------------------------------------------------------------
function hookInventoryLowStockRed() {
  const tbody = $('inventory-tbody');
  if (!tbody) return;
  tbody.querySelectorAll('tr').forEach((tr) => {
    tr.querySelectorAll('span').forEach((sp) => {
      if (/low\s*stock/i.test(sp.textContent || '')) {
        sp.className = 'mt-0.5 inline-block rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-600';
      }
    });
  });
}

// ------------------------------------------------------------
// #4: Sales & Reports Date Time -> Receipt format (Dec,29,2026 3:44 PM)
// ------------------------------------------------------------
function hookSalesDateTimeFormat() {
  const tbody = $('sales-tbody');
  if (!tbody) return;
  tbody.querySelectorAll('tr').forEach((tr) => {
    const cell = tr.cells?.[1];
    if (!cell) return;
    const raw = (cell.textContent || '').trim();
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})$/);
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
      cell.textContent = formatReceiptDateTime(d);
    }
  });
}

// ------------------------------------------------------------
// Dashboard Low Stock Click + Inventory Barcode Desc Sort + QR + Receipt Polish
// ------------------------------------------------------------
function compareBarcodeDesc(a, b) {
  const ba = String(a.barcode || '').trim();
  const bb = String(b.barcode || '').trim();
  const na = Number(ba), nb = Number(bb);
  if (ba && bb && !Number.isNaN(na) && !Number.isNaN(nb) && /^\d+$/.test(ba) && /^\d+$/.test(bb)) return nb - na;
  return bb.localeCompare(ba, undefined, { numeric: true });
}

function hookDashboardLowStock() {
  const card = $('kpi-lowstock-card');
  if (!card || card.dataset.patchedLowStock) return;
  card.dataset.patchedLowStock = '1';
  card.style.cursor = 'pointer';
  card.addEventListener('click', () => {
    window.__posLowStockFilter = true;
    document.querySelector('[data-nav="inventory"]')?.click();
    setTimeout(() => applyInventorySortAndFilter(), 120);
  });
}

function ensureInventoryFilterButton() {
  const invSection = $('view-inventory');
  if (!invSection || $('patch-lowstock-btn')) return;
  const headerArea = invSection.querySelector('.flex.flex-wrap');
  if (!headerArea) return;
  const btn = document.createElement('button');
  btn.id = 'patch-lowstock-btn';
  btn.type = 'button';
  btn.textContent = 'Low Stock Only';
  btn.className = 'rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50';
  btn.addEventListener('click', () => {
    window.__posLowStockFilter = !window.__posLowStockFilter;
    applyInventorySortAndFilter();
  });
  headerArea.prepend(btn);
}

function applyInventorySortAndFilter() {
  ensureInventoryFilterButton();
  hookInventoryLowStockRed();
  const tbody = $('inventory-tbody');
  if (!tbody) return;
  const btn = $('patch-lowstock-btn');
  if (btn) {
    btn.className = window.__posLowStockFilter
      ? 'rounded-xl border border-rose-400 bg-rose-100 px-3.5 py-2 text-xs font-extrabold text-rose-700'
      : 'rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50';
    btn.textContent = window.__posLowStockFilter ? 'Low Stock Only (ON)' : 'Low Stock Only';
  }
  const rows = Array.from(tbody.querySelectorAll('tr'));
  if (!rows.length) return;
  const searchTerm = ($('inventory-search')?.value || '').trim().toLowerCase();
  const visible = rows.filter((tr) => {
    const isLow = /low\s*stock/i.test(tr.textContent || '');
    if (window.__posLowStockFilter && !isLow) { tr.style.display = 'none'; return false; }
    if (searchTerm && !(tr.textContent || '').toLowerCase().includes(searchTerm)) { tr.style.display = 'none'; return false; }
    tr.style.display = '';
    return true;
  });
  visible.sort((a, b) => compareBarcodeDesc({ barcode: a.cells?.[0]?.textContent }, { barcode: b.cells?.[0]?.textContent }));
  visible.forEach((tr) => tbody.appendChild(tr));
}

function loadLocalQrConfig() {
  try { return JSON.parse(localStorage.getItem(QR_STORAGE_KEY) || '{}'); }
  catch { return {}; }
}
function saveLocalQrConfig(cfg) {
  localStorage.setItem(QR_STORAGE_KEY, JSON.stringify(cfg));
}

function ensureSettingsQrInputs() {
  const form = $('settings-form');
  if (!form || $('patch-qr-box')) return;
  const cfg = loadLocalQrConfig();
  const box = document.createElement('div');
  box.id = 'patch-qr-box';
  box.className = 'space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4';
  box.innerHTML = `
    <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-600">KPay / WavePay QR &amp; Accounts</h3>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div><label class="mb-1 block text-[11px] font-bold text-slate-600">KPay Account</label><input id="patch-kpay-acc" type="text" value="${escapeHtml(cfg.kpayAccount || '')}" placeholder="09xxxxxxxxx" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" /></div>
      <div><label class="mb-1 block text-[11px] font-bold text-slate-600">WavePay Account</label><input id="patch-wave-acc" type="text" value="${escapeHtml(cfg.waveAccount || '')}" placeholder="09xxxxxxxxx" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" /></div>
      <div><label class="mb-1 block text-[11px] font-bold text-slate-600">KPay QR Image URL</label><input id="patch-kpay-qr" type="url" value="${escapeHtml(cfg.kpayQrUrl || '')}" placeholder="https://..." class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" /></div>
      <div><label class="mb-1 block text-[11px] font-bold text-slate-600">WavePay QR Image URL</label><input id="patch-wave-qr" type="url" value="${escapeHtml(cfg.waveQrUrl || '')}" placeholder="https://..." class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" /></div>
    </div>
  `;
  const saveBtnRow = $('settings-save-btn')?.closest('div');
  if (saveBtnRow) form.insertBefore(box, saveBtnRow);
  form.addEventListener('submit', () => {
    saveLocalQrConfig({
      kpayAccount: ($('patch-kpay-acc')?.value || '').trim(),
      waveAccount: ($('patch-wave-acc')?.value || '').trim(),
      kpayQrUrl: ($('patch-kpay-qr')?.value || '').trim(),
      waveQrUrl: ($('patch-wave-qr')?.value || '').trim()
    });
  });
}

function ensurePaymentQrBox() {
  const modal = $('payment-modal');
  const methodsWrap = $('payment-methods');
  if (!modal || !methodsWrap || $('patch-payment-qr')) return;
  const box = document.createElement('div');
  box.id = 'patch-payment-qr';
  box.className = 'mb-4 hidden rounded-xl border border-sky-200 bg-sky-50 p-4 text-center';
  box.innerHTML = `
    <p id="patch-qr-title" class="text-xs font-extrabold uppercase text-sky-900">QR Payment</p>
    <p id="patch-qr-acc-label" class="mt-1 font-mono text-sm font-bold text-slate-800"></p>
    <p id="patch-qr-amt-label" class="mt-0.5 text-xs font-bold text-sky-700"></p>
    <div class="mt-3 flex justify-center">
      <img id="patch-qr-img" alt="QR Code" class="hidden h-44 w-44 rounded-xl border border-slate-200 bg-white object-contain p-2" />
      <p id="patch-qr-empty" class="hidden text-xs text-slate-500">QR URL not set in Settings.</p>
    </div>
  `;
  methodsWrap.insertAdjacentElement('afterend', box);

  const updateQr = () => {
    const method = document.querySelector('#payment-methods .pay-method-selected')?.dataset?.method || 'Cash';
    if (method !== 'KPay' && method !== 'WavePay') { box.classList.add('hidden'); return; }
    const cfg = loadLocalQrConfig();
    const isKpay = method === 'KPay';
    const acc = (isKpay ? ($('kpay-account')?.value || cfg.kpayAccount) : ($('wave-account')?.value || cfg.waveAccount)) || '';
    const url = (isKpay ? ($('kpay-qr-url')?.value || cfg.kpayQrUrl) : ($('wave-qr-url')?.value || cfg.waveQrUrl)) || '';
    $('patch-qr-title').textContent = `${method} QR Payment`;
    $('patch-qr-acc-label').textContent = acc ? `Account: ${acc}` : 'Account not configured';
    $('patch-qr-amt-label').textContent = `Amount: ${($('payment-total')?.textContent || '').trim()}`;
    const img = $('patch-qr-img'), empty = $('patch-qr-empty');
    if (url) { img.src = url; img.classList.remove('hidden'); empty.classList.add('hidden'); }
    else { img.classList.add('hidden'); empty.classList.remove('hidden'); }
    box.classList.remove('hidden');
  };

  methodsWrap.addEventListener('click', () => setTimeout(updateQr, 30));
  const obs = new MutationObserver(() => { if (modal.style.display === 'flex') setTimeout(updateQr, 50); });
  obs.observe(modal, { attributes: true, attributeFilter: ['style'] });
}

function hookReceiptPolish() {
  const receiptEl = $('receipt-content');
  if (!receiptEl || receiptEl.dataset.patchedReceipt) return;
  receiptEl.dataset.patchedReceipt = '1';
  const obs = new MutationObserver(() => {
    if (receiptEl.dataset.applying) return;
    receiptEl.dataset.applying = '1';
    try {
      if (receiptEl.firstElementChild) receiptEl.firstElementChild.style.textAlign = 'center';
      const divs = Array.from(receiptEl.querySelectorAll('div'));
      const footerDiv = divs.find((d) => /thank you/i.test(d.textContent || ''));
      if (footerDiv) footerDiv.style.textAlign = 'center';
      divs.forEach((d) => {
        const txt = d.textContent || '';
        const m = txt.match(/\b(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})\b/);
        if (m) d.textContent = txt.replace(m[0], formatReceiptDateTime(new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])));
      });
      const table = receiptEl.querySelector('table');
      if (table) {
        const ths = Array.from(table.querySelectorAll('th'));
        if (ths[0]) ths[0].style.textAlign = 'left';
        if (ths[1]) ths[1].style.textAlign = 'center';
        if (ths[2]) ths[2].style.textAlign = 'right';
        table.querySelectorAll('tbody tr').forEach((tr) => {
          const cells = Array.from(tr.cells || []);
          if (cells[0]) cells[0].style.textAlign = 'left';
          if (cells[1]) { cells[1].style.textAlign = 'center'; cells[1].textContent = (cells[1].textContent || '').replace(/(\d+),(\d+)/g, '$1$2'); }
          if (cells[2]) { cells[2].style.textAlign = 'right'; cells[2].style.fontWeight = '700'; }
        });
      }
    } finally {
      delete receiptEl.dataset.applying;
    }
  });
  obs.observe(receiptEl, { childList: true, subtree: true });
}

const bootObs = new MutationObserver(() => {
  hookNoAutoKeyboardOnCheckout();
  ensureProductModalTierInputs();
  hookCartUnitSwitcher();
  hookDashboardLowStock();
  ensureInventoryFilterButton();
  hookInventoryLowStockRed();
  hookSalesDateTimeFormat();
  ensureSettingsQrInputs();
  ensurePaymentQrBox();
  hookReceiptPolish();
  if ($('inventory-tbody')?.children.length) applyInventorySortAndFilter();
});
bootObs.observe(document.body, { childList: true, subtree: true });

window.addEventListener('DOMContentLoaded', () => {
  hookNoAutoKeyboardOnCheckout();
  ensureProductModalTierInputs();
  hookCartUnitSwitcher();
  hookDashboardLowStock();
  ensureInventoryFilterButton();
  hookInventoryLowStockRed();
  hookSalesDateTimeFormat();
  ensureSettingsQrInputs();
  ensurePaymentQrBox();
  hookReceiptPolish();
});

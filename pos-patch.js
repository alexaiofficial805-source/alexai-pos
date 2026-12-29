// ============================================================
// Jan7 MiniMart POS — Patch for Features #1 - #11
// ============================================================

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function fmtRawNum(n) {
  return String(Math.round(Number(n) || 0));
}

function fmtCommaNum(n) {
  return (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// #9: Dec,29,2026 3:21 PM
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

// #1: Dashboard Low Stock click -> Inventory + Low Stock filter
function hookDashboardLowStock() {
  const card = $('kpi-lowstock-card') || $('[data-kpi="low-stock"]') || $('kpi-lowstock')?.closest('div,button');
  if (!card || card.dataset.patchedLowStock) return;
  card.dataset.patchedLowStock = '1';
  card.style.cursor = 'pointer';
  card.addEventListener('click', () => {
    window.__posLowStockFilter = true;
    const invNav = $('[data-nav="inventory"]') || $('nav-inventory');
    invNav?.click();
    setTimeout(() => applyInventoryBarcodeSortAndFilter(), 120);
  });
}

// #2: Inventory Barcode descending sort (1005 -> 1002 -> 1001) + low stock filter toggle
function compareBarcodeDesc(a, b) {
  const ba = String(a.barcode || '').trim();
  const bb = String(b.barcode || '').trim();
  const na = Number(ba);
  const nb = Number(bb);
  if (ba && bb && /^\d+$/.test(ba) && /^\d+$/.test(bb)) return nb - na;
  return bb.localeCompare(ba, undefined, { numeric: true });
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
    applyInventoryBarcodeSortAndFilter();
  });
  headerArea.prepend(btn);
}

function applyInventoryBarcodeSortAndFilter() {
  ensureInventoryFilterButton();
  const tbody = $('inventory-tbody');
  if (!tbody) return;

  const btn = $('patch-lowstock-btn');
  if (btn) {
    btn.className = window.__posLowStockFilter
      ? 'rounded-xl border border-amber-400 bg-amber-100 px-3.5 py-2 text-xs font-extrabold text-amber-800'
      : 'rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50';
    btn.textContent = window.__posLowStockFilter ? 'Low Stock Only (ON)' : 'Low Stock Only';
  }

  const rows = Array.from(tbody.querySelectorAll('tr'));
  if (rows.length === 0) return;

  const searchTerm = ($('inventory-search')?.value || '').trim().toLowerCase();
  const visibleRows = rows.filter((tr) => {
    const isLow = tr.className.includes('amber') || /low\s*stock/i.test(tr.textContent || '');
    if (window.__posLowStockFilter && !isLow) {
      tr.style.display = 'none';
      return false;
    }
    if (searchTerm && !(tr.textContent || '').toLowerCase().includes(searchTerm)) {
      tr.style.display = 'none';
      return false;
    }
    tr.style.display = '';
    return true;
  });

  visibleRows.sort((trA, trB) => {
    const codeA = (trA.cells?.[0]?.textContent || '').trim();
    const codeB = (trB.cells?.[0]?.textContent || '').trim();
    return compareBarcodeDesc({ barcode: codeA }, { barcode: codeB });
  });

  visibleRows.forEach((tr) => tbody.appendChild(tr));
}

// #3: Auto-fill Exact Cash amount when payment modal opens
function hookAutoExactCash() {
  const payModal = $('payment-modal');
  const amtInput = $('amount-received');
  const totalEl = $('payment-total');
  if (!payModal || !amtInput || !totalEl) return;

  const fillExact = () => {
    const method = document.querySelector('#payment-methods .pay-method-selected')?.dataset?.method || 'Cash';
    if (method !== 'Cash') return;
    const raw = (totalEl.textContent || '').replace(/[^\d.]/g, '');
    const total = parseFloat(raw) || 0;
    if (total > 0 && (!amtInput.value || Number(amtInput.value) === 0)) {
      amtInput.value = String(total);
      amtInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };

  const obs = new MutationObserver(() => {
    if (payModal.style.display === 'flex' || !payModal.classList.contains('hidden')) {
      setTimeout(fillExact, 40);
    }
  });
  obs.observe(payModal, { attributes: true, attributeFilter: ['style', 'class'] });
}

// #11: Settings E-Wallet QR & Accounts + Payment QR Preview
const QR_STORAGE_KEY = 'alexai_ewallet_qr_v1';

function loadLocalQrConfig() {
  try {
    return JSON.parse(localStorage.getItem(QR_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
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
      <div>
        <label class="mb-1 block text-[11px] font-bold text-slate-600">KPay Account</label>
        <input id="patch-kpay-acc" type="text" value="${escapeHtml(cfg.kpayAccount || '')}" placeholder="09xxxxxxxxx"
               class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" />
      </div>
      <div>
        <label class="mb-1 block text-[11px] font-bold text-slate-600">WavePay Account</label>
        <input id="patch-wave-acc" type="text" value="${escapeHtml(cfg.waveAccount || '')}" placeholder="09xxxxxxxxx"
               class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" />
      </div>
      <div>
        <label class="mb-1 block text-[11px] font-bold text-slate-600">KPay QR Image URL</label>
        <input id="patch-kpay-qr" type="url" value="${escapeHtml(cfg.kpayQrUrl || '')}" placeholder="https://..."
               class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" />
      </div>
      <div>
        <label class="mb-1 block text-[11px] font-bold text-slate-600">WavePay QR Image URL</label>
        <input id="patch-wave-qr" type="url" value="${escapeHtml(cfg.waveQrUrl || '')}" placeholder="https://..."
               class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" />
      </div>
    </div>
  `;

  const saveBtn = $('settings-save-btn')?.closest('div');
  if (saveBtn) form.insertBefore(box, saveBtn);
  else form.appendChild(box);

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
    const activeBtn = document.querySelector('#payment-methods .pay-method-selected');
    const method = activeBtn?.dataset?.method || 'Cash';
    if (method !== 'KPay' && method !== 'WavePay') {
      box.classList.add('hidden');
      return;
    }
    const cfg = loadLocalQrConfig();
    const isKpay = method === 'KPay';
    const acc = (isKpay ? ($('kpay-account')?.value || cfg.kpayAccount) : ($('wave-account')?.value || cfg.waveAccount)) || '';
    const url = (isKpay ? ($('kpay-qr-url')?.value || cfg.kpayQrUrl) : ($('wave-qr-url')?.value || cfg.waveQrUrl)) || '';
    const totalText = ($('payment-total')?.textContent || '').trim();

    $('patch-qr-title').textContent = `${method} QR Payment`;
    $('patch-qr-acc-label').textContent = acc ? `Account: ${acc}` : 'Account not configured';
    $('patch-qr-amt-label').textContent = `Amount: ${totalText}`;

    const img = $('patch-qr-img');
    const empty = $('patch-qr-empty');
    if (url) {
      img.src = url;
      img.classList.remove('hidden');
      empty.classList.add('hidden');
    } else {
      img.classList.add('hidden');
      empty.classList.remove('hidden');
    }
    box.classList.remove('hidden');
  };

  methodsWrap.addEventListener('click', () => setTimeout(updateQr, 30));
  const obs = new MutationObserver(() => {
    if (modal.style.display === 'flex') setTimeout(updateQr, 50);
  });
  obs.observe(modal, { attributes: true, attributeFilter: ['style'] });
}

// #4, #5, #6, #7, #9, #10: Receipt layout polish
function hookReceiptPolish() {
  const receiptEl = $('receipt-content');
  if (!receiptEl || receiptEl.dataset.patchedReceipt) return;
  receiptEl.dataset.patchedReceipt = '1';

  const obs = new MutationObserver(() => {
    if (receiptEl.dataset.applying) return;
    receiptEl.dataset.applying = '1';

    try {
      // Center header & footer
      const headerBlock = receiptEl.firstElementChild;
      if (headerBlock) headerBlock.style.textAlign = 'center';

      const divs = Array.from(receiptEl.querySelectorAll('div'));
      const footerDiv = divs.find((d) => /thank you/i.test(d.textContent || ''));
      if (footerDiv) footerDiv.style.textAlign = 'center';

      // Format date/time in receipt to Dec,29,2026 h:mm AM/PM
      divs.forEach((d) => {
        const txt = d.textContent || '';
        const m = txt.match(/\b(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})\b/);
        if (m) {
          const parsed = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
          d.textContent = txt.replace(m[0], formatReceiptDateTime(parsed));
        }
      });

      // Right-align Amount column & remove comma on item unit price in qty×price
      const table = receiptEl.querySelector('table');
      if (table) {
        const ths = Array.from(table.querySelectorAll('th'));
        if (ths[0]) ths[0].style.textAlign = 'left';
        if (ths[1]) ths[1].style.textAlign = 'center';
        if (ths[2]) ths[2].style.textAlign = 'right';

        table.querySelectorAll('tbody tr').forEach((tr) => {
          const cells = Array.from(tr.cells || []);
          if (cells[0]) cells[0].style.textAlign = 'left';
          if (cells[1]) {
            cells[1].style.textAlign = 'center';
            cells[1].textContent = (cells[1].textContent || '').replace(/(\d+),(\d+)/g, '$1$2');
          }
          if (cells[2]) {
            cells[2].style.textAlign = 'right';
            cells[2].style.fontWeight = '700';
          }
        });
      }
    } finally {
      delete receiptEl.dataset.applying;
    }
  });

  obs.observe(receiptEl, { childList: true, subtree: true });
}

// Boot observer
const bootObs = new MutationObserver(() => {
  hookDashboardLowStock();
  ensureInventoryFilterButton();
  hookAutoExactCash();
  ensureSettingsQrInputs();
  ensurePaymentQrBox();
  hookReceiptPolish();
  if ($('inventory-tbody')?.children.length) {
    applyInventoryBarcodeSortAndFilter();
  }
});
bootObs.observe(document.body, { childList: true, subtree: true });

window.addEventListener('DOMContentLoaded', () => {
  hookDashboardLowStock();
  ensureInventoryFilterButton();
  hookAutoExactCash();
  ensureSettingsQrInputs();
  ensurePaymentQrBox();
  hookReceiptPolish();
});

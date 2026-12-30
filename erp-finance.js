// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// ============================================================
// Revise v15.1 — erp-finance.js
// 1) الخزينة والبنوك + التحويل الداخلي + مسحوبات/تمويل المالك (مربوط بالخزينة الخاصة) [للمدير فقط]
// 2) الشيكات الواردة والصادرة + التحصيل/الصرف + المرتد + التأجيل [للمدير فقط]
// 3) الموردون والشراء الآجل + المرتجعات + كشف PDF [للمدير والمحاسب المصرح له]
// 4) مقاولو الباطن بعقود وكميات وحجز ضمان وربط اختياري بالفريق + كشف PDF [للمدير والمحاسب]
// 5) ملف الضرائب المصحّح (على الأعمال المستجدة فقط + مدخلات الموردين + خصم المنبع) [للمدير والمحاسب]
// 6) المصاريف الثابتة وصافي ربح الشركة الحقيقي [للمدير فقط]
// ============================================================

const COST_GROUPS = ['خامات', 'عمالة', 'مقاولين باطن', 'معدات', 'مصاريف موقع'];
const UNIT_PRESETS = ['م²', 'م.ط', 'م³', 'مقطوعية', 'عدد', 'كجم', 'طن', 'نقطة', 'طقم', 'نقلة', 'يومية'];

let core = null;
let unsubs = [];
let initialized = false;

let bankAccounts = [];
let treasuryEntries = [];
let checksList = [];
let fixedExpenses = [];
let suppliersList = [];
let supplierInvoices = [];
let subcontractorsList = [];

const ui = {
  activeView: null,
  selectedSupId: '',
  selectedSubId: '',
  checkFilter: 'pending',
  taxMonth: '',
  fixedMonth: ''
};

const fmtNum = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
};
const fmtMoney = (n) => `<span class="erp-amt">${fmtNum(n)} ج</span>`;
const fmtMoneyPlain = (n) => `${fmtNum(n)} ج`;
const fmtPct = (n) => `${(Math.round((Number(n) || 0) * 10) / 10).toLocaleString('en-US')}%`;
const genId = (pref = 'id') => `${pref}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

function isLumpSumUnit(unit) {
  return String(unit || '').trim() === 'مقطوعية';
}
function fmtQtyByUnit(qty, unit) {
  const q = Number(qty || 0);
  return isLumpSumUnit(unit) ? fmtPct(q * 100) : fmtNum(q);
}
function currentYearMonth() {
  return (core ? core.getLocalDateStr() : new Date().toISOString().slice(0, 10)).slice(0, 7);
}
function daysBetween(isoA, isoB) {
  if (!isoA || !isoB) return null;
  const a = new Date(isoA + 'T00:00:00').getTime();
  const b = new Date(isoB + 'T00:00:00').getTime();
  if (!isFinite(a) || !isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}
function projNameById(pid) {
  if (!pid) return 'عام / الشركة';
  return core.getProjects().find((p) => p.id === pid)?.name || 'مشروع';
}

/* ============ دوال مشتركة للتصدير لباقي ملفات التطبيق ============ */
export function getBankAccounts() {
  return bankAccounts.filter((b) => !b.archived);
}

export function getDefaultBankAccount() {
  const list = getBankAccounts();
  return list.find((b) => b.isDefault) || list[0] || null;
}

function getBankNameById(bid) {
  if (!bid) return '';
  return bankAccounts.find((b) => b.id === bid)?.name || '';
}

function buildBankSelectOptions(selectedId = '', emptyLbl = '') {
  const list = getBankAccounts();
  if (!list.length) return `<option value="">${emptyLbl || '— أضف خزينة أو بنك أولاً —'}</option>`;
  const def = getDefaultBankAccount();
  const target = selectedId || def?.id || '';
  return [
    emptyLbl ? `<option value="">${emptyLbl}</option>` : '',
    ...list.map((b) => `<option value="${core.esc(b.id)}" ${b.id === target ? 'selected' : ''}>${b.type === 'bank' ? '🏦' : '💵'} ${core.esc(b.name)}${b.isDefault ? ' (الأساسية)' : ''}</option>`)
  ].join('');
}

export function calcBankBalance(acc) {
  if (!acc) return { balance: 0, totalIn: 0, totalOut: 0 };
  const start = acc.startDate || '2000-01-01';
  let totalIn = 0;
  let totalOut = 0;

  // 1) العمليات المرتبطة بهذا الحساب في جدول transactions (بدءاً من تاريخ الافتتاح فقط)
  core.getAllTxs().forEach((t) => {
    if (!t || t.deleted === true || t.status !== 'approved') return;
    if (t.bankAccountId !== acc.id) return;
    if ((t.txDate || '') < start) return;
    const amt = Number(t.amount || 0);
    if (amt <= 0) return;
    if (t.type === 'in' || t.category === 'custody_return') {
      totalIn = core.round2(totalIn + amt);
    } else if (t.type === 'out' || t.category === 'custody') {
      totalOut = core.round2(totalOut + amt);
    }
  });

  // 2) حركات الخزينة الداخلية (التأمينات، التحويلات، مسحوبات المالك، المصاريف الثابتة، دفعات المعدات)
  treasuryEntries.forEach((te) => {
    if (!te || te.bankAccountId !== acc.id) return;
    if ((te.txDate || '') < start) return;
    const amt = Number(te.amount || 0);
    if (amt <= 0) return;
    if (te.direction === 'in') totalIn = core.round2(totalIn + amt);
    else if (te.direction === 'out') totalOut = core.round2(totalOut + amt);
  });

  const balance = core.round2(Number(acc.openingBalance || 0) + totalIn - totalOut);
  return { balance, totalIn, totalOut };
}

/* --- حساب تكاليف الشراء الآجل للموردين لكل مشروع (بدون تكرار مع السداد) --- */
export function getProjectSupplierCosts(pid) {
  const byGroup = {};
  COST_GROUPS.forEach((g) => { byGroup[g] = 0; });
  let total = 0;
  supplierInvoices.forEach((inv) => {
    if (!inv || inv.projectId !== pid) return;
    const sign = inv.kind === 'return' ? -1 : 1;
    const amt = core.round2(Number(inv.amount || 0) * sign);
    const grp = COST_GROUPS.includes(inv.costGroup) ? inv.costGroup : 'خامات';
    byGroup[grp] = core.round2((byGroup[grp] || 0) + amt);
    total = core.round2(total + amt);
  });
  return { byGroup, total: Math.max(0, total) };
}

/* --- حساب رصيد المورد الواحد --- */
function calcSupplierAccount(supId) {
  const invs = supplierInvoices.filter((x) => x.supplierId === supId)
    .sort((a, b) => (b.txDate || '').localeCompare(a.txDate || ''));
  let invoicesTotal = 0;
  let returnsTotal = 0;
  let vatTotal = 0;
  invs.forEach((x) => {
    const a = Number(x.amount || 0);
    const v = Number(x.vatAmt || 0);
    if (x.kind === 'return') {
      returnsTotal = core.round2(returnsTotal + a);
      vatTotal = core.round2(vatTotal - v);
    } else {
      invoicesTotal = core.round2(invoicesTotal + a);
      vatTotal = core.round2(vatTotal + v);
    }
  });
  const payTxs = core.getAllTxs()
    .filter((t) => t.deleted !== true && t.status === 'approved' && t.supplierId === supId && (t.category === 'supplier_payment' || t.isSupplierSettlement === true))
    .sort((a, b) => (b.txDate || '').localeCompare(a.txDate || ''));
  const paidTotal = core.round2(payTxs.reduce((s, t) => s + Number(t.amount || 0), 0));
  const netPurchases = core.round2(invoicesTotal - returnsTotal);
  const balance = core.round2(netPurchases - paidTotal);
  return { invs, payTxs, invoicesTotal, returnsTotal, netPurchases, paidTotal, balance, vatTotal: Math.max(0, vatTotal) };
}

/* --- حساب كشف مقاول الباطن --- */
function getSubcontractorPayTxs(sub) {
  return core.getAllTxs().filter((t) => {
    if (!t || t.deleted === true || t.status !== 'approved' || t.type !== 'out') return false;
    if (t.subcontractorId === sub.id) return true;
    // لو مربوط بحساب في الفريق: سُحبت له سلفة من v14 على نفس المشروع (ولم تُربط بمقاول آخر)
    if (!t.subcontractorId && sub.linkedUserId && t.workerId === sub.linkedUserId && t.category === 'advance') {
      if (!sub.projectId || t.projectId === sub.projectId) return true;
    }
    return false;
  }).sort((a, b) => (b.txDate || '').localeCompare(a.txDate || ''));
}

function calcSubcontractorAccount(sub) {
  const items = Array.isArray(sub.items) ? sub.items : [];
  let contractTotal = 0;
  let executedGross = 0;
  items.forEach((it) => {
    contractTotal = core.round2(contractTotal + Number(it.contractQty || 0) * Number(it.unitPrice || 0));
    executedGross = core.round2(executedGross + Number(it.executedQty || 0) * Number(it.unitPrice || 0));
  });
  const retPct = Math.max(0, Math.min(25, Number(sub.retentionPct || 0)));
  const retentionHeld = core.round2(executedGross * (retPct / 100));
  const retentionReleased = core.round2(Number(sub.retentionReleasedAmt || 0));
  const retentionRemain = core.round2(Math.max(0, retentionHeld - retentionReleased));

  const deds = Array.isArray(sub.materialDeductions) ? sub.materialDeductions : [];
  const dedsTotal = core.round2(deds.reduce((s, d) => s + Number(d.amount || 0), 0));

  const allPayTxs = getSubcontractorPayTxs(sub);
  const regularPayTxs = allPayTxs.filter((t) => t.isRetentionRelease !== true);
  const paidTotal = core.round2(regularPayTxs.reduce((s, t) => s + Number(t.amount || 0), 0));

  const netPayable = core.round2(executedGross - retentionHeld - dedsTotal);
  const balance = core.round2(netPayable - paidTotal);
  return {
    items, deds, allPayTxs, regularPayTxs,
    contractTotal, executedGross, retPct, retentionHeld, retentionReleased, retentionRemain,
    dedsTotal, netPayable, paidTotal, balance
  };
}

/* --- تنبيهات الشيكات والمصاريف الثابتة (للمدير فقط — تُقرأ من erp-site.js) --- */
export function getUpcomingChecksAlerts() {
  if (!core || !core.isAdmin()) return [];
  const today = core.getLocalDateStr();
  const out = [];
  checksList.filter((c) => c.status === 'pending' && c.dueDate).forEach((c) => {
    const d = daysBetween(c.dueDate, today);
    if (d !== null && d <= 7) {
      const dirTxt = c.direction === 'in' ? 'شيك وارد' : 'شيك صادر';
      const whenTxt = d < 0 ? `متأخر منذ ${Math.abs(d)} يوم` : (d === 0 ? 'مستحق اليوم!' : `يستحق بعد ${d} يوم (${c.dueDate})`);
      out.push({
        lvl: d <= 2 ? 'red' : 'amber',
        action: 'checks',
        txt: `${dirTxt} #${c.checkNo || ''} (${c.partyName || ''}) بقيمة ${fmtMoneyPlain(c.amount)} — ${whenTxt}.`
      });
    }
  });
  return out;
}

export function getUnpaidFixedAlerts() {
  if (!core || !core.isAdmin()) return [];
  const ym = currentYearMonth();
  const dayNow = Number(core.getLocalDateStr().slice(8, 10) || 1);
  const unpaid = fixedExpenses.filter((fx) => fx.active !== false && !fx.paidMonths?.[ym] && Number(fx.dueDay || 1) <= dayNow + 3);
  if (!unpaid.length) return [];
  const sum = core.round2(unpaid.reduce((s, x) => s + Number(x.amount || 0), 0));
  return [{
    lvl: 'amber',
    action: 'fixed_expenses',
    txt: `يوجد ${unpaid.length} مصروف ثابت لهذا الشهر (${ym}) لم يُسدد بعد بإجمالي ${fmtMoneyPlain(sum)}.`
  }];
}

export function getDrawerCounts() {
  if (!core || !core.isAdmin()) return { checks: 0, fixed: 0 };
  const today = core.getLocalDateStr();
  const checks = checksList.filter((c) => {
    if (c.status !== 'pending' || !c.dueDate) return false;
    const d = daysBetween(c.dueDate, today);
    return d !== null && d <= 7;
  }).length;
  const ym = currentYearMonth();
  const fixed = fixedExpenses.filter((fx) => fx.active !== false && !fx.paidMonths?.[ym]).length;
  return { checks, fixed };
}

export function getBackupData() {
  return {
    suppliers: suppliersList,
    supplierInvoices,
    subcontractors: subcontractorsList,
    ...(core && core.isAdmin() ? {
      bankAccounts,
      treasuryEntries,
      checks: checksList,
      fixedExpenses
    } : {})
  };
}

/* ============ النوافذ المنبثقة (Modals) ============ */
function openErpModal(title, bodyHtml) {
  const modal = document.getElementById('erpSheetModal');
  const titleEl = document.getElementById('erpSheetTitle');
  const bodyEl = document.getElementById('erpSheetBody');
  if (!modal || !titleEl || !bodyEl) return;
  titleEl.innerText = title;
  bodyEl.innerHTML = bodyHtml;
  modal.classList.remove('hidden');
  core.pushNavState();
}

function closeErpModal() {
  core.closeModal('erpSheetModal');
}

function renderUnitPickerHtml(inputName, currentUnit = 'م²') {
  const cur = String(currentUnit || 'م²').trim() || 'م²';
  const isCustom = !UNIT_PRESETS.includes(cur);
  const uid = genId('fup');
  return `<div id="${uid}_wrap">
    <div class="erp-unit-chips">
      ${UNIT_PRESETS.map((u) => `<button type="button" class="erp-unit-chip ${cur === u ? 'active' : ''}" data-ef-pickunit="${core.esc(u)}" data-target="${uid}">${core.esc(u)}</button>`).join('')}
      <button type="button" class="erp-unit-chip ${isCustom ? 'active' : ''}" data-ef-pickunit="__custom__" data-target="${uid}">✏️ أخرى</button>
    </div>
    <input type="text" id="${uid}_inp" name="${core.esc(inputName)}" value="${core.esc(cur)}" required placeholder="اسم الوحدة" class="${isCustom ? '' : 'hidden'}" style="margin-top:6px;">
  </div>`;
}

/* ============ موجه عرض الشاشات ============ */
export function renderView(viewName, opts = {}) {
  ui.activeView = viewName;
  document.body.classList.remove('erp-hide-fab');

  if (viewName === 'treasury') return renderTreasuryScreen();
  if (viewName === 'checks') return renderChecksScreen();
  if (viewName === 'fixed_expenses') return renderFixedExpensesScreen();
  if (viewName === 'suppliers') return renderSuppliersScreen();
  if (viewName === 'subcontractors') return renderSubcontractorsScreen();
  if (viewName === 'taxes') return renderTaxesScreen();
  return renderSuppliersScreen();
}

/* ============================================================
   1) شاشة الخزينة والبنوك (للمدير فقط)
   ============================================================ */
function renderTreasuryScreen() {
  if (!core.isAdmin()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 شاشة الخزينة والبنوك سرّية للمدير فقط.</p></div>';
  }
  const activeBanks = getBankAccounts();
  let totalCash = 0, totalBank = 0;

  const cardsHtml = activeBanks.map((acc) => {
    const st = calcBankBalance(acc);
    if (acc.type === 'bank') totalBank = core.round2(totalBank + st.balance);
    else totalCash = core.round2(totalCash + st.balance);
    return `<div class="erp-acc-card ${acc.isDefault ? 'primary-acc' : ''}">
      <div class="between" style="align-items:flex-start;">
        <div>
          <strong style="font-size:13.5px;">${acc.type === 'bank' ? '🏦' : '💵'} ${core.esc(acc.name)}</strong>
          ${acc.isDefault ? '<span class="erp-chip brand">الأساسية</span>' : ''}
          <div style="font-size:11px; color:var(--muted); margin-top:2px;">افتتاحي: ${fmtMoneyPlain(acc.openingBalance)} • من ${core.esc(acc.startDate || '')}</div>
        </div>
        <button type="button" class="sm secondary" style="padding:3px 7px;" data-ef-modal="editBank" data-id="${core.esc(acc.id)}">✏️</button>
      </div>
      <div style="font-size:18px; font-weight:800; margin-top:8px; color:${st.balance >= 0 ? 'var(--green)' : 'var(--red)'};">${fmtMoney(st.balance)}</div>
      <div class="between" style="font-size:11px; color:var(--muted); margin-top:4px;">
        <span>وارد: +${fmtNum(st.totalIn)}</span>
        <span>منصرف: −${fmtNum(st.totalOut)}</span>
      </div>
    </div>`;
  }).join('');

  const grandTotal = core.round2(totalCash + totalBank);

  // إجمالي التأمينات المستردة لدى الغير (للعرض المعلوماتي)
  let guarHeld = 0;
  if (window.ReviseErpContracts) {
    core.getProjects().forEach((p) => {
      const c = window.ReviseErpContracts.getContract(p.id);
      (c.guarantees || []).filter((g) => !g.released).forEach((g) => {
        guarHeld = core.round2(guarHeld + window.ReviseErpContracts.getGuaranteeAmount(p.id, g));
      });
    });
  }

  // آخر حركات الخزينة الداخلية
  const recentEntries = [...treasuryEntries]
    .sort((a, b) => (b.txDate || '').localeCompare(a.txDate || '') || ((b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)))
    .slice(0, 25);

  const kindLabels = {
    transfer_out: '🔄 تحويل صادر',
    transfer_in: '🔄 تحويل وارد',
    owner_draw: '👤 مسحوبات شخصية',
    owner_fund: '👤 تمويل من المالك',
    guarantee_out: '🛡️ دفع تأمين/ضمان',
    guarantee_in: '🛡️ استرداد تأمين',
    fixed_expense: '🏢 مصروف ثابت',
    equipment_pay: '🏗️ دفعة إيجار معدة',
    check_in: '🧾 تحصيل شيك',
    check_out: '🧾 صرف شيك'
  };

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">🏦 السيولة النقدية الفعلية (خزينة + بنوك)</div>
      <div class="hero-amt">${fmtMoney(grandTotal)}</div>
      <div class="hero-grid">
        <div class="hero-sub"><small>💵 إجمالي الخزائن (كاش)</small><strong style="color:#34d399;">${fmtMoney(totalCash)}</strong></div>
        <div class="hero-sub"><small>🏦 إجمالي البنوك والمحافظ</small><strong style="color:#93c5fd;">${fmtMoney(totalBank)}</strong></div>
      </div>
      ${guarHeld > 0 ? `<div style="margin-top:7px; font-size:11.5px; color:#fde047;">🛡️ تأمينات مستردة لدى الغير (خارج الكاش): <strong>${fmtMoney(guarHeld)}</strong></div>` : ''}
    </div>

    <div class="card">
      <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:6px;">
        <h3 style="margin:0; font-size:14.5px;">💼 حسابات الخزينة والبنوك</h3>
        <button type="button" class="sm gold" data-ef-modal="addBank">+ خزينة / بنك</button>
      </div>
      <div class="erp-action-row" style="margin-bottom:10px;">
        <button type="button" class="sm secondary" data-ef-modal="transfer">🔄 تحويل داخلي</button>
        <button type="button" class="sm" style="background:#7c3aed; color:#fff;" data-ef-modal="ownerDraw">👤 مسحوبات / تمويل مالك</button>
      </div>
      ${activeBanks.length
        ? `<div class="erp-acc-grid">${cardsHtml}</div>`
        : '<div class="erp-alert amber"><span class="erp-alert-ic">💡</span><div>ابدأ بإضافة <strong>الخزينة الرئيسية</strong> أو <strong>حسابك البنكي</strong> بالرصيد الفعلي الموجود اليوم + تاريخ اليوم، ولن تتلخبط بعمليات قديمة قبل هذا التاريخ.</div></div>'}
    </div>

    <div class="card">
      <h3 style="margin:0 0 8px; font-size:14.5px;">📜 آخر حركات الخزينة الداخلية (${recentEntries.length})</h3>
      ${recentEntries.length ? recentEntries.map((te) => {
        const isIn = te.direction === 'in';
        return `<div class="tx-item">
          <div style="flex:1;">
            <strong>${kindLabels[te.kind] || 'حركة خزينة'}</strong> <span class="erp-chip">${core.esc(te.bankAccountName || getBankNameById(te.bankAccountId))}</span>
            ${te.privateLedgerId ? '<span class="erp-chip purple">🔐 الخزينة الخاصة</span>' : ''}
            <div style="font-size:12px; margin-top:2px;">${core.esc(te.note || '')}</div>
            <small style="color:var(--muted);">📅 ${core.esc(te.txDate || '')}</small>
          </div>
          <div style="text-align:left;">
            <strong class="${isIn ? 'amt-in' : 'amt-out'}">${isIn ? '+' : '−'}${fmtMoney(te.amount)}</strong>
            <br><button type="button" class="sm secondary" style="margin-top:4px; color:var(--red); padding:2px 7px;" data-ef-delte="${core.esc(te.id)}">حذف</button>
          </div>
        </div>`;
      }).join('') : '<p style="color:var(--muted); text-align:center; font-size:13px;">لا توجد حركات داخلية بعد.</p>'}
    </div>
  </div>`;
}

/* ============================================================
   2) شاشة الشيكات الواردة والصادرة (للمدير فقط)
   ============================================================ */
function renderChecksScreen() {
  if (!core.isAdmin()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 شاشة الشيكات سرّية للمدير فقط.</p></div>';
  }
  const today = core.getLocalDateStr();
  let pendIn = 0, pendOut = 0, bouncedCnt = 0;
  checksList.forEach((c) => {
    if (c.status === 'pending') {
      if (c.direction === 'in') pendIn = core.round2(pendIn + Number(c.amount || 0));
      else pendOut = core.round2(pendOut + Number(c.amount || 0));
    } else if (c.status === 'bounced') bouncedCnt++;
  });

  const filtered = checksList.filter((c) => ui.checkFilter === 'all' || c.status === ui.checkFilter)
    .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));

  const statusMeta = {
    pending: { lbl: '⏳ تحت التحصيل/الصرف', cls: 'amber' },
    cleared: { lbl: '✅ تم التحصيل/الصرف', cls: 'green' },
    bounced: { lbl: '❌ مرتد / مرفوض', cls: 'red' }
  };

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">🧾 حافظة الشيكات الواردة والصادرة</div>
      <div class="hero-grid">
        <div class="hero-sub"><small>شيكات واردة معلّقة (لك)</small><strong style="color:#34d399;">${fmtMoney(pendIn)}</strong></div>
        <div class="hero-sub"><small>شيكات صادرة معلّقة (عليك)</small><strong style="color:#f87171;">${fmtMoney(pendOut)}</strong></div>
      </div>
    </div>

    <div class="card">
      <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">🧾 الشيكات</h3>
        <div class="row" style="gap:5px;">
          <button type="button" class="sm secondary" data-ef-csv="checks">📊 Excel</button>
          <button type="button" class="sm gold" data-ef-modal="addCheck">+ تسجيل شيك جديد</button>
        </div>
      </div>
      <div class="erp-subtabs">
        <button type="button" class="erp-tab ${ui.checkFilter === 'pending' ? 'active' : ''}" data-ef-chkf="pending">⏳ معلّقة</button>
        <button type="button" class="erp-tab ${ui.checkFilter === 'bounced' ? 'active' : ''}" data-ef-chkf="bounced">❌ مرتدة (${bouncedCnt})</button>
        <button type="button" class="erp-tab ${ui.checkFilter === 'cleared' ? 'active' : ''}" data-ef-chkf="cleared">✅ محصّلة</button>
        <button type="button" class="erp-tab ${ui.checkFilter === 'all' ? 'active' : ''}" data-ef-chkf="all">الكل (${checksList.length})</button>
      </div>

      ${filtered.length ? filtered.map((c) => {
        const d = daysBetween(c.dueDate, today);
        const sm = statusMeta[c.status] || statusMeta.pending;
        const isIn = c.direction === 'in';
        const dueChip = c.status === 'pending' && d !== null
          ? (d < 0 ? `<span class="erp-chip red">متأخر ${Math.abs(d)} يوم!</span>`
            : (d <= 7 ? `<span class="erp-chip amber">بعد ${d} يوم</span>` : `<span class="erp-chip">بعد ${d} يوم</span>`))
          : '';
        return `<div class="erp-stmt-item">
          <div class="erp-stmt-item-head">
            <div>
              <div class="erp-stmt-item-title">${isIn ? '⬇️ شيك وارد' : '⬆️ شيك صادر'} #${core.esc(c.checkNo || '—')} — ${core.esc(c.partyName || '')}</div>
              <div style="font-size:11.5px; color:var(--muted); margin-top:2px;">
                ${c.bankName ? `بنك: ${core.esc(c.bankName)} • ` : ''}استحقاق: <strong>${core.esc(c.dueDate || '—')}</strong>
                ${c.projectId ? ` • ${core.esc(projNameById(c.projectId))}` : ''}
              </div>
              ${c.bounceReason ? `<div style="font-size:11.5px; color:var(--red); margin-top:2px;">سبب الارتداد: ${core.esc(c.bounceReason)}</div>` : ''}
            </div>
            <div style="text-align:left;">
              <strong class="${isIn ? 'erp-pos' : 'erp-neg'}" style="font-size:14px;">${fmtMoney(c.amount)}</strong><br>
              <span class="erp-chip ${sm.cls}">${sm.lbl}</span> ${dueChip}
            </div>
          </div>
          <div class="erp-action-row">
            ${c.status !== 'cleared' ? `<button type="button" class="sm green" data-ef-modal="clearCheck" data-id="${core.esc(c.id)}">✅ ${isIn ? 'تم التحصيل' : 'تم الصرف'}</button>` : ''}
            ${c.status === 'pending' ? `<button type="button" class="sm red" data-ef-bouncechk="${core.esc(c.id)}">❌ مرتد</button>` : ''}
            ${c.status === 'pending' ? `<button type="button" class="sm secondary" data-ef-chkwa="${core.esc(c.id)}">💬 تذكير</button>` : ''}
            ${c.status !== 'cleared' ? `<button type="button" class="sm secondary" data-ef-postponechk="${core.esc(c.id)}">📅 تأجيل</button>` : ''}
            <button type="button" class="sm secondary" data-ef-modal="editCheck" data-id="${core.esc(c.id)}">✏️</button>
            <button type="button" class="sm red" data-ef-delchk="${core.esc(c.id)}">حذف</button>
          </div>
        </div>`;
      }).join('') : '<p style="color:var(--muted); text-align:center; font-size:13px;">لا توجد شيكات في هذا التصنيف.</p>'}
    </div>
  </div>`;
}

/* ============================================================
   3) شاشة الموردين والشراء الآجل والمرتجعات (canAccessErp)
   ============================================================ */
function renderSuppliersScreen() {
  if (!core.canAccessErp()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 هذه الشاشة للإدارة والمحاسب المصرح له فقط.</p></div>';
  }
  let totalOwed = 0, totalPurchases = 0, totalPaid = 0;
  const enriched = suppliersList.map((s) => {
    const st = calcSupplierAccount(s.id);
    totalOwed = core.round2(totalOwed + Math.max(0, st.balance));
    totalPurchases = core.round2(totalPurchases + st.netPurchases);
    totalPaid = core.round2(totalPaid + st.paidTotal);
    return { s, st };
  });

  if (ui.selectedSupId && !suppliersList.some((x) => x.id === ui.selectedSupId)) ui.selectedSupId = '';
  const selected = ui.selectedSupId ? enriched.find((x) => x.s.id === ui.selectedSupId) : null;

  let detailHtml = '';
  if (selected) {
    const { s, st } = selected;
    detailHtml = `<div class="card" style="border:2px solid var(--primary);">
      <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        <div>
          <strong style="font-size:15px; color:var(--primary);">🏪 ${core.esc(s.name)}</strong>
          ${s.specialty ? `<span class="erp-chip brand">${core.esc(s.specialty)}</span>` : ''}
          ${s.phone ? `<div style="font-size:11.5px; color:var(--muted);">📞 ${core.esc(s.phone)}</div>` : ''}
        </div>
        <button type="button" class="sm secondary" data-ef-opensup="">✕ إغلاق الكشف</button>
      </div>

      <div class="erp-sumbox" style="margin-top:0;">
        <div class="erp-sumline"><span>إجمالي الفواتير الآجلة</span><strong>${fmtMoney(st.invoicesTotal)}</strong></div>
        ${st.returnsTotal > 0 ? `<div class="erp-sumline"><span>↩️ مرتجعات / خصومات</span><strong class="erp-pos">− ${fmtMoney(st.returnsTotal)}</strong></div>` : ''}
        <div class="erp-sumline"><span>إجمالي المسدد للمورد</span><strong class="erp-pos">− ${fmtMoney(st.paidTotal)}</strong></div>
        <div class="erp-sumline total"><span>المتبقي المستحق للمورد</span><strong class="${st.balance > 0 ? 'erp-neg' : 'erp-pos'}">${fmtMoney(st.balance)}</strong></div>
      </div>

      <div class="erp-action-row">
        <button type="button" class="sm gold" data-ef-modal="addSupInv" data-id="${core.esc(s.id)}">+ فاتورة آجل</button>
        <button type="button" class="sm secondary" data-ef-modal="addSupRet" data-id="${core.esc(s.id)}">↩️ مرتجع / خصم</button>
        ${core.isAdmin() ? `<button type="button" class="sm green" data-ef-modal="paySup" data-id="${core.esc(s.id)}">💸 سداد دفعة</button>` : ''}
        <button type="button" class="sm" style="background:var(--primary); color:#fff;" data-ef-suppdf="${core.esc(s.id)}">📄 كشف PDF</button>
        <button type="button" class="sm green" data-ef-supwa="${core.esc(s.id)}">💬 واتساب</button>
        <button type="button" class="sm secondary" data-ef-modal="editSup" data-id="${core.esc(s.id)}">✏️</button>
        ${core.isAdmin() ? `<button type="button" class="sm red" data-ef-delsup="${core.esc(s.id)}">حذف</button>` : ''}
      </div>

      <hr class="erp-divider">
      <strong style="font-size:13px;">🧾 الفواتير والمرتجعات (${st.invs.length})</strong>
      ${st.invs.length ? st.invs.map((inv) => {
        const isRet = inv.kind === 'return';
        return `<div class="tx-item">
          <div style="flex:1;">
            <strong>${isRet ? '↩️ مرتجع' : '🧾 فاتورة'} ${inv.invNo ? '#' + core.esc(inv.invNo) : ''}</strong>
            <span class="erp-chip brand">${core.esc(inv.projectName || projNameById(inv.projectId))}</span>
            ${inv.vatAmt > 0 ? `<span class="erp-chip purple">ضريبة مدخلات ${fmtMoneyPlain(inv.vatAmt)}</span>` : ''}
            <div style="font-size:12px; margin-top:2px;">${core.esc(inv.note || '')}</div>
            <small style="color:var(--muted);">📅 ${core.esc(inv.txDate || '')}${inv.dueDate ? ' • استحقاق ' + core.esc(inv.dueDate) : ''} • ${core.esc(inv.costGroup || 'خامات')}</small>
          </div>
          <div style="text-align:left;">
            <strong class="${isRet ? 'amt-in' : 'amt-out'}">${isRet ? '−' : '+'}${fmtMoney(inv.amount)}</strong><br>
            <button type="button" class="sm secondary" style="padding:2px 6px; margin-top:4px;" data-ef-modal="editSupInv" data-id="${core.esc(inv.id)}">✏️</button>
            ${core.isAdmin() ? `<button type="button" class="sm red" style="padding:2px 6px; margin-top:4px;" data-ef-delinv="${core.esc(inv.id)}">×</button>` : ''}
          </div>
        </div>`;
      }).join('') : '<p style="font-size:12px; color:var(--muted); text-align:center;">لا توجد فواتير مسجلة لهذا المورد بعد.</p>'}

      ${st.payTxs.length ? `<hr class="erp-divider"><strong style="font-size:13px;">💸 الدفعات المسددة (${st.payTxs.length})</strong>
        ${st.payTxs.map((t) => `<div class="tx-item">
          <div style="flex:1;"><strong>${core.esc(t.txDate || '')}</strong> • ${core.esc(t.bankAccountName || t.paymentMethod || '')}<br><small style="color:var(--muted);">${core.esc(t.note || '')}</small></div>
          <div style="text-align:left;"><strong class="amt-in">${fmtMoney(t.amount)}</strong>${core.isAdmin() ? `<br><button type="button" class="sm red" style="padding:2px 6px; margin-top:3px;" data-ef-delpaytx="${core.esc(t.id)}">حذف</button>` : ''}</div>
        </div>`).join('')}` : ''}
    </div>`;
  }

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">🏪 الموردون وحسابات الشراء الآجل</div>
      <div class="hero-grid-3">
        <div class="hero-sub"><small>متبقي للموردين</small><strong style="color:#f87171;">${fmtMoney(totalOwed)}</strong></div>
        <div class="hero-sub"><small>صافي المشتريات</small><strong style="color:#facc15;">${fmtMoney(totalPurchases)}</strong></div>
        <div class="hero-sub"><small>المسدد فعلياً</small><strong style="color:#34d399;">${fmtMoney(totalPaid)}</strong></div>
      </div>
      <div style="font-size:11px; color:#cbd5e1; margin-top:6px;">فاتورة الآجل تدخل تكلفة المشروع مرة واحدة فوراً، وعند السداد تنقص الخزينة بدون تكرار المصروف.</div>
    </div>

    ${detailHtml}

    <div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">📋 قائمة الموردين (${suppliersList.length})</h3>
        <div class="row" style="gap:5px;">
          <button type="button" class="sm secondary" data-ef-csv="suppliers">📊 Excel</button>
          <button type="button" class="sm gold" data-ef-modal="addSup">+ مورد جديد</button>
        </div>
      </div>
      ${enriched.length ? enriched.map(({ s, st }) => `
        <div class="tx-item" style="cursor:pointer;" data-ef-opensup="${core.esc(s.id)}">
          <div style="flex:1;">
            <strong>🏪 ${core.esc(s.name)}</strong> ${s.specialty ? `<span class="erp-chip">${core.esc(s.specialty)}</span>` : ''}<br>
            <small style="color:var(--muted);">مشتريات: ${fmtMoneyPlain(st.netPurchases)} • مسدد: ${fmtMoneyPlain(st.paidTotal)}</small>
          </div>
          <div style="text-align:left;">
            <strong class="${st.balance > 0 ? 'amt-out' : 'amt-in'}">${fmtMoney(st.balance)}</strong><br>
            <small style="color:var(--primary);">فتح الكشف ◀</small>
          </div>
        </div>`).join('') : '<p style="color:var(--muted); text-align:center; font-size:13px;">اضغط «+ مورد جديد» لإضافة أول مورد وتسجيل فواتيره الآجلة.</p>'}
    </div>
  </div>`;
}

/* ============================================================
   4) شاشة مقاولو الباطن (عقود + كميات + حجز ضمان + ربط بالفريق)
   ============================================================ */
function renderSubcontractorsScreen() {
  if (!core.canAccessErp()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 شاشة مقاولي الباطن للإدارة والمحاسب المصرح له فقط.</p></div>';
  }
  let totBalance = 0, totRet = 0, totExec = 0;
  const enriched = subcontractorsList.map((sub) => {
    const st = calcSubcontractorAccount(sub);
    totBalance = core.round2(totBalance + Math.max(0, st.balance));
    totRet = core.round2(totRet + st.retentionRemain);
    totExec = core.round2(totExec + st.executedGross);
    return { sub, st };
  });

  if (ui.selectedSubId && !subcontractorsList.some((x) => x.id === ui.selectedSubId)) ui.selectedSubId = '';
  const selected = ui.selectedSubId ? enriched.find((x) => x.sub.id === ui.selectedSubId) : null;

  let detailHtml = '';
  if (selected) {
    const { sub, st } = selected;
    const linkedName = sub.linkedUserId ? (core.getUsers().find((u) => u.id === sub.linkedUserId)?.name || 'عضو بالفريق') : '';
    detailHtml = `<div class="card" style="border:2px solid var(--primary);">
      <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        <div>
          <strong style="font-size:15px; color:var(--primary);">👷 ${core.esc(sub.name)}</strong>
          <span class="erp-chip brand">${core.esc(projNameById(sub.projectId))}</span>
          ${sub.trade ? `<span class="erp-chip">${core.esc(sub.trade)}</span>` : ''}
          ${linkedName ? `<div style="font-size:11.5px; color:var(--green); margin-top:2px;">🔗 مربوط بحساب الفريق: <strong>${core.esc(linkedName)}</strong> (قيد واحد مشترك)</div>` : ''}
        </div>
        <button type="button" class="sm secondary" data-ef-opensub="">✕ إغلاق</button>
      </div>

      <div class="erp-sumbox" style="margin-top:0;">
        <div class="erp-sumline"><span>قيمة عقد الباطن</span><strong>${fmtMoney(st.contractTotal)}</strong></div>
        <div class="erp-sumline"><span>الأعمال المنفّذة حتى اليوم</span><strong>${fmtMoney(st.executedGross)}</strong></div>
        ${st.retentionHeld > 0 ? `<div class="erp-sumline"><span>حجز ضمان (${fmtPct(st.retPct)})${st.retentionReleased > 0 ? ` — صُرف ${fmtMoneyPlain(st.retentionReleased)}` : ''}</span><strong class="erp-neg">− ${fmtMoney(st.retentionHeld)} (متبقي ${fmtMoneyPlain(st.retentionRemain)})</strong></div>` : ''}
        ${st.dedsTotal > 0 ? `<div class="erp-sumline"><span>خصم خامات مُسلَّمة / غرامات</span><strong class="erp-neg">− ${fmtMoney(st.dedsTotal)}</strong></div>` : ''}
        <div class="erp-sumline"><span>الدفعات المصروفة له</span><strong class="erp-pos">− ${fmtMoney(st.paidTotal)}</strong></div>
        <div class="erp-sumline total"><span>صافي المستحق لمقاول الباطن الآن</span><strong class="${st.balance > 0 ? 'erp-neg' : 'erp-pos'}">${fmtMoney(st.balance)}</strong></div>
      </div>

      <div class="erp-action-row">
        <button type="button" class="sm gold" data-ef-modal="addSubItem" data-id="${core.esc(sub.id)}">+ بند / كمية</button>
        <button type="button" class="sm secondary" data-ef-modal="addSubDed" data-id="${core.esc(sub.id)}">− خصم خامات</button>
        ${core.isAdmin() ? `<button type="button" class="sm green" data-ef-modal="paySub" data-id="${core.esc(sub.id)}">💸 صرف دفعة</button>` : ''}
        ${(core.isAdmin() && st.retentionRemain > 0) ? `<button type="button" class="sm secondary" style="color:var(--green);" data-ef-modal="releaseSubRet" data-id="${core.esc(sub.id)}">✅ صرف الضمان</button>` : ''}
        <button type="button" class="sm" style="background:var(--primary); color:#fff;" data-ef-subpdf="${core.esc(sub.id)}">📄 كشف PDF</button>
        <button type="button" class="sm green" data-ef-subwa="${core.esc(sub.id)}">💬 واتساب</button>
        <button type="button" class="sm secondary" data-ef-modal="editSub" data-id="${core.esc(sub.id)}">✏️</button>
        ${core.isAdmin() ? `<button type="button" class="sm red" data-ef-delsub="${core.esc(sub.id)}">حذف</button>` : ''}
      </div>

      <hr class="erp-divider">
      <strong style="font-size:13px;">📐 بنود العقد والكميات المنفّذة (${st.items.length})</strong>
      ${st.items.length ? st.items.map((it) => {
        const val = core.round2(Number(it.executedQty || 0) * Number(it.unitPrice || 0));
        return `<div class="erp-stmt-item" style="margin-top:6px;">
          <div class="erp-stmt-item-head">
            <div class="erp-stmt-item-title">${core.esc(it.name)} <span class="erp-chip">${core.esc(it.unit)}</span></div>
            <strong>${fmtMoney(val)}</strong>
          </div>
          <div class="between" style="font-size:11.5px; color:var(--muted);">
            <span>العقد: ${isLumpSumUnit(it.unit) ? '100%' : fmtNum(it.contractQty)} × ${fmtMoneyPlain(it.unitPrice)}</span>
            <span>المنفذ: <strong style="color:var(--primary);">${fmtQtyByUnit(it.executedQty, it.unit)}</strong></span>
          </div>
          <div class="erp-action-row" style="margin-top:5px;">
            <button type="button" class="sm secondary" data-ef-modal="editSubItem" data-id="${core.esc(sub.id)}" data-extra="${core.esc(it.id)}">✏️ تحديث الكمية/البند</button>
            <button type="button" class="sm red" data-ef-delsubitem="${core.esc(it.id)}" data-subid="${core.esc(sub.id)}">×</button>
          </div>
        </div>`;
      }).join('') : '<p style="font-size:12px; color:var(--muted); text-align:center;">اضغط «+ بند / كمية» لإضافة بنود عقد مقاول الباطن.</p>'}

      ${st.deds.length ? `<hr class="erp-divider"><strong style="font-size:13px;">📦 خصومات خامات مُسلَّمة (${st.deds.length})</strong>
        ${st.deds.map((d) => `<div class="tx-item">
          <div style="flex:1;"><strong>${core.esc(d.label)}</strong><br><small style="color:var(--muted);">📅 ${core.esc(d.date || '')}</small></div>
          <div style="text-align:left;"><strong class="amt-out">−${fmtMoney(d.amount)}</strong> <button type="button" class="sm red" style="padding:2px 6px;" data-ef-delsubded="${core.esc(d.id)}" data-subid="${core.esc(sub.id)}">×</button></div>
        </div>`).join('')}` : ''}

      ${st.allPayTxs.length ? `<hr class="erp-divider"><strong style="font-size:13px;">💸 الدفعات المصروفة (${st.allPayTxs.length})</strong>
        ${st.allPayTxs.map((t) => `<div class="tx-item">
          <div style="flex:1;"><strong>${core.esc(t.txDate || '')}</strong> ${t.isRetentionRelease ? '<span class="erp-chip green">صرف ضمان</span>' : ''} • ${core.esc(t.bankAccountName || '')}<br><small style="color:var(--muted);">${core.esc(t.note || '')}</small></div>
          <div style="text-align:left;"><strong class="amt-in">${fmtMoney(t.amount)}</strong>${core.isAdmin() ? `<br><button type="button" class="sm secondary" style="padding:2px 6px; margin-top:3px;" data-ef-modal="editPayTx" data-id="${core.esc(t.id)}">✏️</button> <button type="button" class="sm red" style="padding:2px 6px; margin-top:3px;" data-ef-delpaytx="${core.esc(t.id)}">×</button>` : ''}</div>
        </div>`).join('')}` : ''}
    </div>`;
  }

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">👷 مقاولـو الباطن وعقود المصنعيات</div>
      <div class="hero-grid-3">
        <div class="hero-sub"><small>مستحق لهم الآن</small><strong style="color:#f87171;">${fmtMoney(totBalance)}</strong></div>
        <div class="hero-sub"><small>إجمالي المنفّذ</small><strong style="color:#facc15;">${fmtMoney(totExec)}</strong></div>
        <div class="hero-sub"><small>حجز ضمان متبقي</small><strong style="color:#93c5fd;">${fmtMoney(totRet)}</strong></div>
      </div>
    </div>

    ${detailHtml}

    <div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">📋 عقود مقاولي الباطن (${subcontractorsList.length})</h3>
        <div class="row" style="gap:5px;">
          <button type="button" class="sm secondary" data-ef-csv="subcontractors">📊 Excel</button>
          <button type="button" class="sm gold" data-ef-modal="addSub">+ عقد باطن جديد</button>
        </div>
      </div>
      ${enriched.length ? enriched.map(({ sub, st }) => `
        <div class="tx-item" style="cursor:pointer;" data-ef-opensub="${core.esc(sub.id)}">
          <div style="flex:1;">
            <strong>👷 ${core.esc(sub.name)}</strong> <span class="erp-chip brand">${core.esc(projNameById(sub.projectId))}</span><br>
            <small style="color:var(--muted);">منفّذ: ${fmtMoneyPlain(st.executedGross)} • مصروف: ${fmtMoneyPlain(st.paidTotal)}${st.retentionRemain > 0 ? ' • ضمان: ' + fmtMoneyPlain(st.retentionRemain) : ''}</small>
          </div>
          <div style="text-align:left;">
            <strong class="${st.balance > 0 ? 'amt-out' : 'amt-in'}">${fmtMoney(st.balance)}</strong><br>
            <small style="color:var(--primary);">فتح الكشف ◀</small>
          </div>
        </div>`).join('') : '<p style="color:var(--muted); text-align:center; font-size:13px;">اضغط «+ عقد باطن جديد» لبدء متابعة عقود مقاولي الباطن وحجز الضمان.</p>'}
    </div>
  </div>`;
}

/* ============================================================
   5) شاشة ملف الضرائب المصحّح (على الأعمال المستجدة فقط لكل مستخلص موثّق)
   ============================================================ */
function computeTaxReportData(monthFilter = '') {
  const ec = window.ReviseErpContracts;
  const rows = [];
  let vatSelfPay = 0;
  let vatClientWithheld = 0;
  let whtFromStmts = 0;
  let whtFromOrders = 0;
  let vatInputs = 0;

  if (ec) {
    ec.getAllStatements()
      .filter((s) => ec.isStatementLocked(s) && (!monthFilter || (s.date || '').startsWith(monthFilter)))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .forEach((s) => {
        const d = ec.calcStatementDue(s.projectId, s);
        if (d.vatAmt > 0 || d.whtAmt > 0) {
          if (d.vatAmt > 0) {
            if (d.taxWithheldByClient) vatClientWithheld = core.round2(vatClientWithheld + d.vatAmt);
            else vatSelfPay = core.round2(vatSelfPay + d.vatAmt);
          }
          if (d.whtAmt > 0) whtFromStmts = core.round2(whtFromStmts + d.whtAmt);
          rows.push({
            date: s.date || '',
            project: projNameById(s.projectId),
            label: `مستخلص #${s.no}`,
            deltaBase: d.taxableBase,
            taxPct: d.taxPct,
            vatAmt: d.vatAmt,
            withheldByClient: d.taxWithheldByClient,
            whtAmt: d.whtAmt
          });
        }
      });
  }

  // ضرائب مخصومة مفاجئة من أوامر الدفع (في transactions)
  core.getAllTxs()
    .filter((t) => core.isProjectCashIncome(t) && Number(t.orderDeductionTaxAmt || 0) > 0 && (!monthFilter || (t.txDate || '').startsWith(monthFilter)))
    .forEach((t) => {
      whtFromOrders = core.round2(whtFromOrders + Number(t.orderDeductionTaxAmt || 0));
    });

  // ضريبة مدخلات من فواتير الموردين (بعد خصم المرتجعات)
  supplierInvoices
    .filter((inv) => Number(inv.vatAmt || 0) > 0 && (!monthFilter || (inv.txDate || '').startsWith(monthFilter)))
    .forEach((inv) => {
      const sign = inv.kind === 'return' ? -1 : 1;
      vatInputs = core.round2(vatInputs + Number(inv.vatAmt || 0) * sign);
    });
  vatInputs = Math.max(0, vatInputs);

  const netVatPayable = core.round2(vatSelfPay - vatInputs);
  const totalWhtCredit = core.round2(whtFromStmts + whtFromOrders);
  return { rows, vatSelfPay, vatClientWithheld, vatInputs, netVatPayable, whtFromStmts, whtFromOrders, totalWhtCredit };
}

function renderTaxesScreen() {
  if (!core.canAccessErp()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 ملف الضرائب للإدارة والمحاسب المصرح له فقط.</p></div>';
  }
  const t = computeTaxReportData(ui.taxMonth);

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">🏛️ ملف الضرائب المصحّح (على الشغل المستجد الموثّق فقط)</div>
      <div class="hero-grid">
        <div class="hero-sub"><small>${t.netVatPayable >= 0 ? 'صافي ضريبة واجبة التوريد' : 'رصيد دائن مدخلات لك'}</small><strong style="color:${t.netVatPayable > 0 ? '#f87171' : '#34d399'};">${fmtMoney(Math.abs(t.netVatPayable))}</strong></div>
        <div class="hero-sub"><small>رصيد خصم من المنبع (لك)</small><strong style="color:#facc15;">${fmtMoney(t.totalWhtCredit)}</strong></div>
      </div>
    </div>

    <div class="card">
      <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        <strong style="font-size:14px;">📅 تصفية الفترة</strong>
        <div class="row" style="gap:6px;">
          <input type="month" value="${core.esc(ui.taxMonth)}" data-ef-taxmonth="1" style="width:auto; margin:0; padding:5px 8px;">
          ${ui.taxMonth ? '<button type="button" class="sm secondary" data-ef-cleartaxm="1">الكل</button>' : ''}
          <button type="button" class="sm" style="background:var(--primary); color:#fff;" data-ef-taxpdf="1">📄 تقرير PDF</button>
        </div>
      </div>

      <div class="erp-sumbox" style="margin-top:0;">
        <div class="erp-sumline"><span>ضريبة مخرجات تُحوّل لك لتوريدها</span><strong>${fmtMoney(t.vatSelfPay)}</strong></div>
        <div class="erp-sumline"><span>يُخصم: ضريبة مدخلات (فواتير الموردين)</span><strong class="erp-pos">− ${fmtMoney(t.vatInputs)}</strong></div>
        <div class="erp-sumline total"><span>${t.netVatPayable >= 0 ? 'صافي ضريبة القيمة المضافة / الجدول للتوريد' : 'فائض رصيد ضريبة مدخلات مرحّل لك'}</span><strong class="${t.netVatPayable > 0 ? 'erp-neg' : 'erp-pos'}">${fmtMoney(Math.abs(t.netVatPayable))}</strong></div>
        <hr class="erp-divider">
        <div class="erp-sumline"><span>ضريبة خصمتها الجهات وورّدتها مباشرةً (إرشادي)</span><strong style="color:var(--muted);">${fmtMoney(t.vatClientWithheld)}</strong></div>
        <div class="erp-sumline"><span>ضريبة خصم منبع بالمستخلصات + أوامر الدفع (رصيد ضريبي لك)</span><strong class="erp-pos">${fmtMoney(t.totalWhtCredit)}</strong></div>
      </div>
    </div>

    <div class="card">
      <h3 style="margin:0 0 8px; font-size:14.5px;">📑 تفاصيل المستخلصات الخاضعة للضريبة (${t.rows.length})</h3>
      ${t.rows.length ? `<div class="erp-tblwrap"><table class="erp-tbl">
        <thead><tr><th>المشروع والمستخلص</th><th>التاريخ</th><th class="r">وعاء المستجد</th><th class="r">الضريبة</th><th>التوريد</th><th class="r">خصم منبع</th></tr></thead>
        <tbody>${t.rows.map((r) => `<tr>
          <td class="head" data-l="المستخلص">${core.esc(r.project)} — ${core.esc(r.label)}</td>
          <td data-l="التاريخ">${core.esc(r.date)}</td>
          <td class="r" data-l="وعاء المستجد">${fmtMoney(r.deltaBase)}</td>
          <td class="r" data-l="الضريبة (${fmtPct(r.taxPct)})"><strong>${fmtMoney(r.vatAmt)}</strong></td>
          <td data-l="جهة التوريد">${r.withheldByClient ? '<span class="erp-chip">تورّدها الجهة</span>' : '<span class="erp-chip amber">تورّدها الشركة</span>'}</td>
          <td class="r" data-l="خصم منبع">${r.whtAmt > 0 ? fmtMoney(r.whtAmt) : '—'}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : '<p style="color:var(--muted); text-align:center; font-size:13px;">لا توجد مستخلصات موثّقة عليها ضريبة في هذه الفترة.</p>'}
    </div>
  </div>`;
}

/* ============================================================
   6) شاشة المصاريف الثابتة وصافي ربح الشركة الحقيقي (للمدير فقط)
   ============================================================ */
function renderFixedExpensesScreen() {
  if (!core.isAdmin()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 المصاريف الثابتة وصافي ربح الشركة سرّية للمدير فقط.</p></div>';
  }
  const ym = ui.fixedMonth || currentYearMonth();
  ui.fixedMonth = ym;

  // حساب إجمالي هامش المشاريع النشطة
  let projectsGross = 0, projectsCosts = 0;
  if (window.ReviseErpContracts && window.ReviseErpSite) {
    core.getProjects().filter((p) => !p.archived).forEach((p) => {
      const f = window.ReviseErpContracts.getProjectFinancials(p.id);
      const act = window.ReviseErpSite.computeProjectActualCosts(p.id);
      projectsGross = core.round2(projectsGross + Number(f.gross || 0));
      projectsCosts = core.round2(projectsCosts + Number(act.total || 0));
    });
  }
  const projectsMargin = core.round2(projectsGross - projectsCosts);

  // إجمالي المصاريف الثابتة المسددة (كل الفترات)
  const totalFixedPaidAll = core.round2(
    treasuryEntries.filter((te) => te.kind === 'fixed_expense').reduce((s, x) => s + Number(x.amount || 0), 0)
  );
  const companyNetProfit = core.round2(projectsMargin - totalFixedPaidAll);

  // تسويات مشاريع سابقة (بند مستقل تماماً لا يشوّه أرباح السنة الحالية أو هامش المشاريع النشطة)
  const priorAdjTxs = (core.getAllTxs ? core.getAllTxs() : []).filter(
    (t) => t && t.deleted !== true && t.status === 'approved' && (t.category === 'prior_project_adjustment' || t.isPriorProjectAdjustment === true)
  );
  const priorAdjNet = core.round2(
    priorAdjTxs.reduce((s, t) => s + (t.type === 'in' ? Number(t.amount || 0) : -Number(t.amount || 0)), 0)
  );

  let monthDue = 0, monthPaid = 0;
  const activeItems = fixedExpenses.filter((fx) => fx.active !== false);
  activeItems.forEach((fx) => {
    const rec = fx.paidMonths?.[ym];
    if (rec) monthPaid = core.round2(monthPaid + Number(rec.amount || 0));
    else monthDue = core.round2(monthDue + Number(fx.amount || 0));
  });

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">📈 صافي ربح الشركة الحقيقي (سرّي للمدير فقط)</div>
      <div class="hero-amt" style="color:${companyNetProfit >= 0 ? '#34d399' : '#f87171'};">${fmtMoney(companyNetProfit)}</div>
      <div class="hero-grid">
        <div class="hero-sub"><small>إجمالي هامش المشاريع</small><strong style="color:#facc15;">${fmtMoney(projectsMargin)}</strong></div>
        <div class="hero-sub"><small>إجمالي المصاريف الثابتة المسددة</small><strong style="color:#f87171;">− ${fmtMoney(totalFixedPaidAll)}</strong></div>
      </div>
      <div style="margin-top:9px; padding-top:8px; border-top:1px solid rgba(255,255,255,0.12); display:flex; justify-content:space-between; align-items:center; font-size:12px; color:#e2e8f0; gap:8px; flex-wrap:wrap;">
        <span>📌 تسويات مشاريع سابقة (مستقلة — ${priorAdjTxs.length} حركة)</span>
        <strong style="color:${priorAdjNet >= 0 ? '#34d399' : '#fca5a5'};">${priorAdjNet > 0 ? '+' : ''}${fmtMoney(priorAdjNet)}</strong>
      </div>
    </div>

    <div class="card">
      <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        <div>
          <strong style="font-size:14.5px;">🏢 المصاريف الثابتة لشهر (${core.esc(ym)})</strong>
          <div style="font-size:11.5px; color:var(--muted);">مسدّد: <strong style="color:var(--green);">${fmtMoneyPlain(monthPaid)}</strong> • متبقي للشهر: <strong style="color:var(--orange);">${fmtMoneyPlain(monthDue)}</strong></div>
        </div>
        <div class="row" style="gap:6px;">
          <input type="month" value="${core.esc(ym)}" data-ef-fixedmonth="1" style="width:auto; margin:0; padding:5px 8px;">
          <button type="button" class="sm gold" data-ef-modal="addFixed">+ مصروف ثابت</button>
        </div>
      </div>

      ${activeItems.length ? activeItems.map((fx) => {
        const paidRec = fx.paidMonths?.[ym];
        return `<div class="erp-stmt-item">
          <div class="erp-stmt-item-head">
            <div>
              <div class="erp-stmt-item-title">${core.esc(fx.title)} <span class="erp-chip">${core.esc(fx.category || 'ثابت')}</span></div>
              <div style="font-size:11.5px; color:var(--muted); margin-top:2px;">
                استحقاق يوم ${Number(fx.dueDay || 1)} من كل شهر
                ${paidRec ? ` • <strong style="color:var(--green);">✅ سُدّد في ${core.esc(paidRec.date)} (${core.esc(getBankNameById(paidRec.bankAccountId) || 'خزينة')})</strong>` : ''}
              </div>
            </div>
            <div style="text-align:left;">
              <strong>${fmtMoney(paidRec ? paidRec.amount : fx.amount)}</strong><br>
              <span class="erp-chip ${paidRec ? 'green' : 'amber'}">${paidRec ? '✅ مسدّد' : '⏳ غير مسدّد'}</span>
            </div>
          </div>
          <div class="erp-action-row">
            ${!paidRec
              ? `<button type="button" class="sm green" data-ef-modal="payFixed" data-id="${core.esc(fx.id)}">✅ سُدّد الآن</button>`
              : `<button type="button" class="sm secondary" data-ef-undofixed="${core.esc(fx.id)}">↩️ إلغاء سداد الشهر</button>`}
            <button type="button" class="sm secondary" data-ef-modal="editFixed" data-id="${core.esc(fx.id)}">✏️ تعديل</button>
            <button type="button" class="sm red" data-ef-delfixed="${core.esc(fx.id)}">حذف</button>
          </div>
        </div>`;
      }).join('') : '<p style="color:var(--muted); text-align:center; font-size:13px;">أضف مصاريفك الثابتة الشهرية (إيجار مكتب، مرتبات إدارة، أقساط، كهرباء) لتتابعها بضغطة زر.</p>'}
    </div>
  </div>`;
}

/* ============ النماذج المنبثقة (Modals) ============ */
function openFinanceModal(kind, id = '', extra = '') {
  const today = core.getLocalDateStr();
  const projs = core.getProjects().filter((p) => !p.archived);
  const allUsers = core.getUsers().filter((u) => u.active !== false);

  if (kind === 'addBank' || kind === 'editBank') {
    if (!core.isAdmin()) return;
    const acc = kind === 'editBank' ? bankAccounts.find((b) => b.id === id) : null;
    openErpModal(acc ? '✏️ تعديل خزينة / بنك' : '🏦 إضافة خزينة أو حساب بنكي', `
      <form data-ef-form="${acc ? 'editBank' : 'addBank'}" data-id="${core.esc(acc?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>اسم الخزينة / البنك</label><input name="name" required value="${core.esc(acc?.name || '')}" placeholder="مثلاً: الخزينة الرئيسية أو بنك مصر أو إنستاباي"></div>
          <div class="erp-field"><label>النوع</label>
            <select name="type">
              <option value="cash" ${acc?.type !== 'bank' ? 'selected' : ''}>💵 خزينة نقدية (كاش)</option>
              <option value="bank" ${acc?.type === 'bank' ? 'selected' : ''}>🏦 حساب بنكي / محفظة</option>
            </select>
          </div>
          <div class="erp-field"><label>تاريخ البدء (للرصيد الافتتاحي)</label><input type="date" name="startDate" required value="${core.esc(acc?.startDate || today)}"></div>
          <div class="erp-field full"><label>الرصيد الافتتاحي الفعلي في هذا التاريخ (جنيه)</label><input type="number" name="openingBalance" step="any" required value="${acc ? Number(acc.openingBalance || 0) : 0}"></div>
        </div>
        <label class="erp-toggle-row">
          <span class="erp-toggle-txt">⭐ جعلها الخزينة الافتراضية<small>تُختار تلقائياً في نافذة (+) السريعة وباقي الشاشات</small></span>
          <input type="checkbox" name="isDefault" value="1" ${acc?.isDefault || !bankAccounts.length ? 'checked' : ''}>
        </label>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ الحساب</button>
        ${acc ? `<button type="button" class="red" style="margin-top:8px;" data-ef-delbank="${core.esc(acc.id)}">🗑️ حذف هذا الحساب</button>` : ''}
      </form>`);
  } else if (kind === 'transfer') {
    if (!core.isAdmin()) return;
    if (getBankAccounts().length < 2) {
      core.showToast('أضف حسابين على الأقل (مثلاً خزينة + بنك) لإجراء تحويل داخلي', { error: true });
      return;
    }
    openErpModal('🔄 تحويل داخلي بين الخزينة والبنك', `
      <form data-ef-form="transfer">
        <div class="erp-info-strip">التحويل الداخلي ينقل الكاش بين حساباتك فقط بدون أي تأثير على مصروفات أو أرباح المشاريع.</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>من حساب</label><select name="fromId" required>${buildBankSelectOptions('', '')}</select></div>
          <div class="erp-field"><label>إلى حساب</label><select name="toId" required>${buildBankSelectOptions(getBankAccounts()[1]?.id || '', '')}</select></div>
          <div class="erp-field"><label>المبلغ (جنيه)</label><input type="number" name="amount" min="1" step="any" required></div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="txDate" value="${today}" required></div>
          <div class="erp-field full"><label>البيان</label><input name="note" placeholder="مثلاً: سحب نقدي من بنك مصر للخزينة"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تنفيذ التحويل الداخلي</button>
      </form>`);
  } else if (kind === 'ownerDraw') {
    if (!core.isAdmin()) return;
    const isFounder = Boolean(core.isFounder && core.isFounder());
    openErpModal('👤 مسحوبات شخصية / تمويل مالك', `
      <form data-ef-form="ownerDraw">
        <div class="erp-info-strip">تُعدّل رصيد خزينة الشركة فقط ولا تُحسب كمصروف مشروع أو خسارة على الشركة.</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field full"><label>نوع الحركة</label>
            <select name="mode">
              <option value="draw">➖ مسحوبات شخصية من خزينة الشركة (ينقص خزينة الشركة ← يزيد خزينتك الخاصة)</option>
              <option value="fund">➕ تمويل من جيبك الشخصي للشركة (يزيد خزينة الشركة ← ينقص خزينتك الخاصة)</option>
            </select>
          </div>
          <div class="erp-field"><label>الخزينة / البنك</label><select name="bankAccountId" required>${buildBankSelectOptions('', '')}</select></div>
          <div class="erp-field"><label>المبلغ (جنيه)</label><input type="number" name="amount" min="1" step="any" required></div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="txDate" value="${today}" required></div>
          <div class="erp-field"><label>البيان</label><input name="note" placeholder="مثلاً: مصاريف شخصية / دعم سيولة"></div>
        </div>
        ${isFounder ? `
          <label class="erp-toggle-row">
            <span class="erp-toggle-txt">🔐 تسجيل تلقائي في «الخزينة الخاصة»<small>ينزل فوراً كـ «وارد» عند السحب أو «مصروف» عند التمويل (للمؤسس فقط)</small></span>
            <input type="checkbox" name="syncPrivate" value="1" checked>
          </label>` : ''}
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ الحركة</button>
      </form>`);
  } else if (kind === 'addCheck' || kind === 'editCheck') {
    if (!core.isAdmin()) return;
    const ck = kind === 'editCheck' ? checksList.find((x) => x.id === id) : null;
    openErpModal(ck ? '✏️ تعديل شيك' : '🧾 تسجيل شيك جديد', `
      <form data-ef-form="${ck ? 'editCheck' : 'addCheck'}" data-id="${core.esc(ck?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field"><label>النوع</label>
            <select name="direction">
              <option value="in" ${ck?.direction !== 'out' ? 'selected' : ''}>⬇️ شيك وارد (من عميل)</option>
              <option value="out" ${ck?.direction === 'out' ? 'selected' : ''}>⬆️ شيك صادر (لمورد / مقاول / غيره)</option>
            </select>
          </div>
          <div class="erp-field"><label>رقم الشيك</label><input name="checkNo" required value="${core.esc(ck?.checkNo || '')}" placeholder="مثلاً: 104520"></div>
          <div class="erp-field full"><label>اسم العميل / المستفيد</label><input name="partyName" required value="${core.esc(ck?.partyName || '')}"></div>
          <div class="erp-field"><label>المبلغ (جنيه)</label><input type="number" name="amount" min="1" step="any" required value="${ck ? ck.amount : ''}"></div>
          <div class="erp-field"><label>تاريخ الاستحقاق</label><input type="date" name="dueDate" required value="${core.esc(ck?.dueDate || today)}"></div>
          <div class="erp-field"><label>البنك المسحوب عليه</label><input name="bankName" value="${core.esc(ck?.bankName || '')}" placeholder="مثلاً: CIB / الأهلي"></div>
          <div class="erp-field"><label>ربط بمشروع (اختياري)</label>
            <select name="projectId"><option value="">— عام —</option>${projs.map((p) => `<option value="${core.esc(p.id)}" ${ck?.projectId === p.id ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('')}</select>
          </div>
          <div class="erp-field"><label>ربط بمورد (للشيك الصادر)</label>
            <select name="supplierId"><option value="">— لا يوجد —</option>${suppliersList.map((s) => `<option value="${core.esc(s.id)}" ${ck?.supplierId === s.id ? 'selected' : ''}>${core.esc(s.name)}</option>`).join('')}</select>
          </div>
          <div class="erp-field"><label>ربط بمقاول باطن (للصادر)</label>
            <select name="subcontractorId"><option value="">— لا يوجد —</option>${subcontractorsList.map((s) => `<option value="${core.esc(s.id)}" ${ck?.subcontractorId === s.id ? 'selected' : ''}>${core.esc(s.name)}</option>`).join('')}</select>
          </div>
          <div class="erp-field full"><label>ملاحظة</label><input name="note" value="${core.esc(ck?.note || '')}"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ الشيك</button>
      </form>`);
  } else if (kind === 'clearCheck') {
    if (!core.isAdmin()) return;
    const ck = checksList.find((x) => x.id === id);
    if (!ck) return;
    const isIn = ck.direction === 'in';
    openErpModal(isIn ? '✅ تأكيد تحصيل شيك وارد' : '✅ تأكيد صرف شيك صادر', `
      <form data-ef-form="clearCheck" data-id="${core.esc(ck.id)}">
        <div class="erp-info-strip">شيك #${core.esc(ck.checkNo)} (${core.esc(ck.partyName)}) بقيمة <strong>${fmtMoney(ck.amount)}</strong>. سيُنفّذ القيد البنكي وتسوية الحساب المرتبط به تلقائياً بضغطة واحدة.</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>تاريخ التحصيل / الصرف الفعلي</label><input type="date" name="clearDate" value="${today}" required></div>
          <div class="erp-field"><label>البنك / الخزينة</label><select name="bankAccountId" required>${buildBankSelectOptions('', '')}</select></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تنفيذ التحصيل / الصرف</button>
      </form>`);
  } else if (kind === 'addSup' || kind === 'editSup') {
    const sup = kind === 'editSup' ? suppliersList.find((x) => x.id === id) : null;
    openErpModal(sup ? '✏️ تعديل بيانات مورد' : '🏪 إضافة مورد جديد', `
      <form data-ef-form="${sup ? 'editSup' : 'addSup'}" data-id="${core.esc(sup?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>اسم المورد / المحل / الشركة</label><input name="name" required value="${core.esc(sup?.name || '')}" placeholder="مثلاً: معرض جوتن للدهانات"></div>
          <div class="erp-field"><label>التخصص</label><input name="specialty" value="${core.esc(sup?.specialty || '')}" placeholder="دهانات / حديد وأسمنت / سباكة..."></div>
          <div class="erp-field"><label>رقم الهاتف</label><input name="phone" value="${core.esc(sup?.phone || '')}" placeholder="01xxxxxxxxx"></div>
          <div class="erp-field full"><label>ملاحظات</label><input name="notes" value="${core.esc(sup?.notes || '')}"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ المورد</button>
      </form>`);
  } else if (kind === 'addSupInv' || kind === 'addSupRet' || kind === 'editSupInv') {
    const isEdit = kind === 'editSupInv';
    const inv = isEdit ? supplierInvoices.find((x) => x.id === id) : null;
    const supId = isEdit ? inv?.supplierId : id;
    const isRet = isEdit ? (inv?.kind === 'return') : (kind === 'addSupRet');
    openErpModal(isEdit ? '✏️ تعديل فاتورة/مرتجع' : (isRet ? '↩️ تسجيل مرتجع / خصم للمورد' : '🧾 فاتورة شراء آجل جديدة'), `
      <form data-ef-form="${isEdit ? 'editSupInv' : 'addSupInv'}" data-id="${core.esc(inv?.id || '')}" data-supid="${core.esc(supId || '')}" data-invkind="${isRet ? 'return' : 'invoice'}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>المشروع (تدخل تكلفته فوراً)</label>
            <select name="projectId" required>
              ${projs.map((p) => `<option value="${core.esc(p.id)}" ${inv?.projectId === p.id ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('')}
              <option value="" ${inv && !inv.projectId ? 'selected' : ''}>عام / مخزون</option>
            </select>
          </div>
          <div class="erp-field"><label>قيمة ${isRet ? 'المرتجع / الخصم' : 'الفاتورة'} (جنيه)</label><input type="number" name="amount" min="1" step="any" required value="${inv ? inv.amount : ''}"></div>
          <div class="erp-field"><label>ضريبة مدخلات بالفاتورة (اختياري)</label><input type="number" name="vatAmt" min="0" step="any" value="${inv ? Number(inv.vatAmt || 0) : 0}" placeholder="0"></div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="txDate" required value="${core.esc(inv?.txDate || today)}"></div>
          <div class="erp-field"><label>تاريخ الاستحقاق (اختياري)</label><input type="date" name="dueDate" value="${core.esc(inv?.dueDate || '')}"></div>
          <div class="erp-field"><label>رقم الفاتورة / الإذن</label><input name="invNo" value="${core.esc(inv?.invNo || '')}" placeholder="اختياري"></div>
          <div class="erp-field"><label>بند الميزانية</label>
            <select name="costGroup">${COST_GROUPS.map((g) => `<option value="${core.esc(g)}" ${(inv?.costGroup || 'خامات') === g ? 'selected' : ''}>${core.esc(g)}</option>`).join('')}</select>
          </div>
          <div class="erp-field full"><label>تفاصيل الأصناف</label><input name="note" required value="${core.esc(inv?.note || '')}" placeholder="${isRet ? 'مثلاً: مرتجع 5 بستلات دهان' : 'مثلاً: 50 بستلة جوتن + 10 شيكارة معجون'}"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ ${isRet ? 'المرتجع' : 'الفاتورة الآجلة'}</button>
      </form>`);
  } else if (kind === 'paySup') {
    if (!core.isAdmin()) return;
    const sup = suppliersList.find((x) => x.id === id);
    if (!sup) return;
    const st = calcSupplierAccount(sup.id);
    openErpModal(`💸 سداد دفعة للمورد — ${sup.name}`, `
      <form data-ef-form="paySup" data-supid="${core.esc(sup.id)}">
        <div class="erp-info-strip">المتبقي للمورد: <strong>${fmtMoney(st.balance)}</strong>. هذا السداد ينقص الخزينة/البنك ويخفض رصيد المورد <strong>دون تكرار المصروف على المشروع</strong>.</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>المبلغ المسدد (جنيه)</label><input type="number" name="amount" min="1" step="any" required value="${st.balance > 0 ? st.balance : ''}"></div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="txDate" value="${today}" required></div>
          <div class="erp-field full"><label>الخزينة / البنك</label><select name="bankAccountId" required>${buildBankSelectOptions('', '')}</select></div>
          <div class="erp-field full"><label>البيان</label><input name="note" value="سداد دفعة للمورد - ${core.esc(sup.name)}" required></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تأكيد السداد</button>
      </form>`);
  } else if (kind === 'addSub' || kind === 'editSub') {
    const sub = kind === 'editSub' ? subcontractorsList.find((x) => x.id === id) : null;
    openErpModal(sub ? '✏️ تعديل عقد مقاول باطن' : '👷 عقد مقاول باطن جديد', `
      <form data-ef-form="${sub ? 'editSub' : 'addSub'}" data-id="${core.esc(sub?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>اسم مقاول الباطن</label><input name="name" required value="${core.esc(sub?.name || '')}" placeholder="مثلاً: الأسطى محمود - مقاول نقاشة"></div>
          <div class="erp-field"><label>المشروع</label>
            <select name="projectId" required>${projs.map((p) => `<option value="${core.esc(p.id)}" ${sub?.projectId === p.id ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('')}</select>
          </div>
          <div class="erp-field"><label>التخصص / البند</label><input name="trade" value="${core.esc(sub?.trade || '')}" placeholder="نقاشة / محارة / سباكة..."></div>
          <div class="erp-field"><label>نسبة حجز الضمان %</label><input type="number" name="retentionPct" min="0" max="25" step="0.5" value="${sub ? Number(sub.retentionPct || 0) : 0}"></div>
          <div class="erp-field"><label>رقم الهاتف</label><input name="phone" value="${core.esc(sub?.phone || '')}"></div>
          <div class="erp-field full"><label>ربط اختياري بحساب في «الفريق» (لمنع تكرار الدفعات)</label>
            <select name="linkedUserId">
              <option value="">— مستقل (غير مربوط بحساب في الفريق) —</option>
              ${allUsers.map((u) => `<option value="${core.esc(u.id)}" ${sub?.linkedUserId === u.id ? 'selected' : ''}>${core.esc(u.name)} (${core.esc(u.role)})</option>`).join('')}
            </select>
          </div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ عقد مقاول الباطن</button>
      </form>`);
  } else if (kind === 'addSubItem' || kind === 'editSubItem') {
    const sub = subcontractorsList.find((x) => x.id === id);
    if (!sub) return;
    const it = kind === 'editSubItem' ? (sub.items || []).find((x) => x.id === extra) : null;
    const isLump = isLumpSumUnit(it?.unit);
    openErpModal(it ? '✏️ تحديث بند وكمية مقاول الباطن' : '+ إضافة بند لعقد مقاول الباطن', `
      <form data-ef-form="${it ? 'editSubItem' : 'addSubItem'}" data-subid="${core.esc(sub.id)}" data-iid="${core.esc(it?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>وصف البند</label><input name="name" required value="${core.esc(it?.name || '')}" placeholder="مثلاً: مصنعية دهان واجهة أمامية"></div>
          <div class="erp-field full"><label>الوحدة</label>${renderUnitPickerHtml('unit', it?.unit || 'م²')}</div>
          <div class="erp-field"><label>كمية العقد (1 للمقطوعية)</label><input type="number" name="contractQty" step="any" min="0.01" required value="${it ? it.contractQty : ''}"></div>
          <div class="erp-field"><label>سعر الوحدة (جنيه)</label><input type="number" name="unitPrice" step="any" min="0" required value="${it ? it.unitPrice : ''}"></div>
          <div class="erp-field full"><label>${isLump ? 'النسبة المنفذة حتى اليوم %' : 'الكمية المنفذة حتى اليوم (أو % للمقطوعية)'}</label><input type="number" name="executedQty" step="any" min="0" value="${it ? (isLump ? core.round2(it.executedQty * 100) : it.executedQty) : 0}"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ البند</button>
      </form>`);
  } else if (kind === 'addSubDed') {
    const sub = subcontractorsList.find((x) => x.id === id);
    if (!sub) return;
    openErpModal(`− خصم خامات مُسلَّمة — ${sub.name}`, `
      <form data-ef-form="addSubDed" data-subid="${core.esc(sub.id)}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>البيان</label><input name="label" required placeholder="مثلاً: خامات أو معدة مُسلّمة أو خصم تكسير"></div>
          <div class="erp-field"><label>المبلغ المخصوم (جنيه)</label><input type="number" name="amount" min="1" step="any" required></div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="date" value="${today}" required></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تسجيل الخصم</button>
      </form>`);
  } else if (kind === 'paySub' || kind === 'releaseSubRet') {
    if (!core.isAdmin()) return;
    const sub = subcontractorsList.find((x) => x.id === id);
    if (!sub) return;
    const st = calcSubcontractorAccount(sub);
    const isRet = kind === 'releaseSubRet';
    openErpModal(isRet ? `✅ صرف حجز ضمان — ${sub.name}` : `💸 صرف دفعة لمقاول الباطن — ${sub.name}`, `
      <form data-ef-form="${kind}" data-subid="${core.esc(sub.id)}">
        <div class="erp-info-strip">${isRet ? `حجز الضمان المتبقي: <strong>${fmtMoney(st.retentionRemain)}</strong>` : `صافي المستحق لمقاول الباطن: <strong>${fmtMoney(st.balance)}</strong>`}.${sub.linkedUserId ? ' سيُسجّل قيد واحد مشترك يظهر في كشف الفريق أيضاً.' : ''}</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>المبلغ المصروف (جنيه)</label><input type="number" name="amount" min="1" step="any" required value="${isRet ? st.retentionRemain : (st.balance > 0 ? st.balance : '')}"></div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="txDate" value="${today}" required></div>
          <div class="erp-field full"><label>الخزينة / البنك</label><select name="bankAccountId" required>${buildBankSelectOptions('', '')}</select></div>
          <div class="erp-field full"><label>البيان</label><input name="note" value="${isRet ? 'صرف حجز ضمان مقاول باطن' : 'دفعة مقاول باطن'} - ${core.esc(sub.name)}" required></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تأكيد الصرف</button>
      </form>`);
  } else if (kind === 'editPayTx') {
    if (!core.isAdmin()) return;
    const tx = core.getAllTxs().find((t) => t.id === id);
    if (!tx) return;
    openErpModal('✏️ تعديل دفعة مقاول الباطن', `
      <form data-ef-form="editPayTx" data-id="${core.esc(tx.id)}">
        <div class="erp-fgrid">
          <div class="erp-field"><label>المبلغ (جنيه)</label><input type="number" name="amount" min="1" step="any" required value="${tx.amount}"></div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="txDate" value="${core.esc(tx.txDate || today)}" required></div>
          <div class="erp-field full"><label>الخزينة / البنك</label><select name="bankAccountId">${buildBankSelectOptions(tx.bankAccountId || '', '— بدون تحديد —')}</select></div>
          <div class="erp-field full"><label>البيان</label><input name="note" value="${core.esc(tx.note || '')}" required></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ التعديل (يتحدث في المكانين)</button>
      </form>`);
  } else if (kind === 'addFixed' || kind === 'editFixed') {
    if (!core.isAdmin()) return;
    const fx = kind === 'editFixed' ? fixedExpenses.find((x) => x.id === id) : null;
    openErpModal(fx ? '✏️ تعديل مصروف ثابت' : '🏢 إضافة مصروف ثابت شهري', `
      <form data-ef-form="${fx ? 'editFixed' : 'addFixed'}" data-id="${core.esc(fx?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>اسم المصروف</label><input name="title" required value="${core.esc(fx?.title || '')}" placeholder="مثلاً: إيجار المكتب / مرتب المحاسب / قسط"></div>
          <div class="erp-field"><label>التصنيف</label>
            <select name="category">
              ${['إيجار', 'مرتبات إدارة', 'أقساط', 'مرافق وإنترنت', 'ضرائب وتأمينات', 'أخرى'].map((c) => `<option ${fx?.category === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
          <div class="erp-field"><label>يوم الاستحقاق بالشهر (1-28)</label><input type="number" name="dueDay" min="1" max="28" value="${fx ? Number(fx.dueDay || 1) : 1}"></div>
          <div class="erp-field full"><label>القيمة الشهرية المتوقعة (جنيه)</label><input type="number" name="amount" min="1" step="any" required value="${fx ? fx.amount : ''}"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ المصروف الثابت</button>
      </form>`);
  } else if (kind === 'payFixed') {
    if (!core.isAdmin()) return;
    const fx = fixedExpenses.find((x) => x.id === id);
    if (!fx) return;
    const ym = ui.fixedMonth || currentYearMonth();
    openErpModal(`✅ سداد ${fx.title} — شهر ${ym}`, `
      <form data-ef-form="payFixed" data-id="${core.esc(fx.id)}" data-ym="${core.esc(ym)}">
        <div class="erp-fgrid">
          <div class="erp-field"><label>المبلغ المدفوع فعلياً</label><input type="number" name="amount" min="1" step="any" required value="${fx.amount}"></div>
          <div class="erp-field"><label>تاريخ السداد</label><input type="date" name="txDate" value="${today}" required></div>
          <div class="erp-field full"><label>الخزينة / البنك</label><select name="bankAccountId" required>${buildBankSelectOptions('', '')}</select></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تأكيد السداد وخصم من الخزينة</button>
      </form>`);
  }
}

/* ============ مشاركة كشوف PDF مباشرة لواتساب (الموردين، الباطن، الضرائب) ============ */
async function shareSupplierPdf(btn, supId) {
  const ec = window.ReviseErpContracts;
  if (!ec || !ec.shareHtmlAsPdf) return;
  const sup = suppliersList.find((x) => x.id === supId);
  if (!sup) return;
  const st = calcSupplierAccount(supId);
  const { header, footer } = ec.buildPdfHeaderFooter(core.getCompanySettings());

  const invRows = st.invs.map((inv, i) => `<tr>
    <td>${i + 1}</td><td>${core.esc(inv.txDate || '')}</td>
    <td class="pdf-note-cell">${inv.kind === 'return' ? '↩️ مرتجع: ' : ''}${core.esc(inv.note || '')} (${core.esc(inv.projectName || projNameById(inv.projectId))})</td>
    <td>${inv.kind === 'return' ? '—' : fmtMoneyPlain(inv.amount)}</td>
    <td>${inv.kind === 'return' ? fmtMoneyPlain(inv.amount) : '—'}</td>
  </tr>`).join('');
  const payRows = st.payTxs.map((t, i) => `<tr>
    <td>${st.invs.length + i + 1}</td><td>${core.esc(t.txDate || '')}</td>
    <td class="pdf-note-cell">دفعة مسددة: ${core.esc(t.note || '')}</td>
    <td>—</td><td style="color:#166534; font-weight:bold;">${fmtMoneyPlain(t.amount)}</td>
  </tr>`).join('');

  const html = `<div class="pdf-doc" dir="rtl">
    ${header}
    <h3 style="text-align:center; color:#1d4ed8; margin:6px 0;">كشف حساب مورد — ${core.esc(sup.name)}</h3>
    <p style="text-align:center; font-size:12px; color:#334155;">التاريخ: ${core.getLocalDateStr()}${sup.phone ? ' • ' + core.esc(sup.phone) : ''}</p>
    <table class="pdf-table">
      <thead><tr><th style="width:7%;">م</th><th style="width:15%;">التاريخ</th><th style="width:46%;">البيان</th><th style="width:16%;">له (فواتير)</th><th style="width:16%;">عليه (سداد/مرتجع)</th></tr></thead>
      <tbody>
        ${invRows}${payRows}
        <tr style="font-weight:bold; background:#f1f5f9;"><td colspan="3" style="text-align:right;">الإجماليات</td><td>${fmtMoneyPlain(st.invoicesTotal)}</td><td>${fmtMoneyPlain(core.round2(st.returnsTotal + st.paidTotal))}</td></tr>
        <tr style="font-weight:bold;"><td colspan="3" style="text-align:right;">صافي الرصيد المتبقي للمورد</td><td colspan="2" style="background:#dcfce7; color:#166534; font-size:13px;">${fmtMoneyPlain(st.balance)}</td></tr>
      </tbody>
    </table>
    ${footer}
  </div>`;
  await ec.shareHtmlAsPdf(btn, html, `كشف-مورد-${sup.name}-${core.getLocalDateStr()}.pdf`, `كشف حساب مورد - ${sup.name}`);
}

async function shareSubcontractorPdf(btn, subId) {
  const ec = window.ReviseErpContracts;
  if (!ec || !ec.shareHtmlAsPdf) return;
  const sub = subcontractorsList.find((x) => x.id === subId);
  if (!sub) return;
  const st = calcSubcontractorAccount(sub);
  const { header, footer } = ec.buildPdfHeaderFooter(core.getCompanySettings());

  const itemRows = st.items.map((it, i) => `<tr>
    <td>${i + 1}</td><td class="pdf-note-cell">${core.esc(it.name)}</td><td>${core.esc(it.unit)}</td>
    <td>${isLumpSumUnit(it.unit) ? '100%' : fmtNum(it.contractQty)}</td>
    <td><strong>${fmtQtyByUnit(it.executedQty, it.unit)}</strong></td>
    <td>${fmtNum(it.unitPrice)}</td>
    <td><strong>${fmtNum(core.round2(Number(it.executedQty || 0) * Number(it.unitPrice || 0)))}</strong></td>
  </tr>`).join('');

  const html = `<div class="pdf-doc" dir="rtl">
    ${header}
    <h3 style="text-align:center; color:#1d4ed8; margin:6px 0;">كشف حساب مقاول باطن — ${core.esc(sub.name)}</h3>
    <p style="text-align:center; font-size:12px; color:#334155;">المشروع: <strong>${core.esc(projNameById(sub.projectId))}</strong> • التاريخ: ${core.getLocalDateStr()}</p>
    <table class="pdf-table">
      <thead><tr><th style="width:6%;">م</th><th style="width:34%;">البند</th><th style="width:10%;">الوحدة</th><th style="width:12%;">العقد</th><th style="width:12%;">المنفذ</th><th style="width:12%;">الفئة</th><th style="width:14%;">الإجمالي</th></tr></thead>
      <tbody>
        ${itemRows || '<tr><td colspan="7">لا توجد بنود</td></tr>'}
        <tr style="font-weight:bold; background:#f1f5f9;"><td colspan="6" style="text-align:right;">إجمالي قيمة الأعمال المنفذة</td><td>${fmtMoneyPlain(st.executedGross)}</td></tr>
        ${st.retentionHeld > 0 ? `<tr><td colspan="6" style="text-align:right;">يُخصم: حجز ضمان (${fmtPct(st.retPct)})</td><td style="color:#dc2626;">− ${fmtMoneyPlain(st.retentionHeld)}</td></tr>` : ''}
        ${st.dedsTotal > 0 ? `<tr><td colspan="6" style="text-align:right;">يُخصم: خامات مُسلّمة وخصومات</td><td style="color:#dc2626;">− ${fmtMoneyPlain(st.dedsTotal)}</td></tr>` : ''}
        <tr><td colspan="6" style="text-align:right;">يُخصم: الدفعات المنصرفة سابقاً</td><td style="color:#166534;">− ${fmtMoneyPlain(st.paidTotal)}</td></tr>
        <tr style="font-weight:bold;"><td colspan="6" style="text-align:right;">صافي المستحق للصرف الآن</td><td style="background:#dcfce7; color:#166534; font-size:13px;">${fmtMoneyPlain(st.balance)}</td></tr>
      </tbody>
    </table>
    ${footer}
  </div>`;
  await ec.shareHtmlAsPdf(btn, html, `كشف-مقاول-باطن-${sub.name}-${core.getLocalDateStr()}.pdf`, `كشف حساب - ${sub.name}`);
}

async function shareTaxReportPdf(btn) {
  const ec = window.ReviseErpContracts;
  if (!ec || !ec.shareHtmlAsPdf) return;
  const t = computeTaxReportData(ui.taxMonth);
  const { header, footer } = ec.buildPdfHeaderFooter(core.getCompanySettings());
  const html = `<div class="pdf-doc" dir="rtl">
    ${header}
    <h3 style="text-align:center; color:#1d4ed8; margin:6px 0;">التقرير الضريبي — ${ui.taxMonth || 'إجمالي كل الفترات'}</h3>
    <table class="pdf-table">
      <thead><tr><th>المشروع والمستخلص</th><th>التاريخ</th><th>وعاء المستجد</th><th>الضريبة</th><th>جهة التوريد</th><th>خصم منبع</th></tr></thead>
      <tbody>
        ${t.rows.map((r) => `<tr>
          <td class="pdf-note-cell">${core.esc(r.project)} — ${core.esc(r.label)}</td>
          <td>${core.esc(r.date)}</td><td>${fmtMoneyPlain(r.deltaBase)}</td>
          <td>${fmtMoneyPlain(r.vatAmt)} (${fmtPct(r.taxPct)})</td>
          <td>${r.withheldByClient ? 'الجهة' : 'الشركة'}</td>
          <td>${fmtMoneyPlain(r.whtAmt)}</td>
        </tr>`).join('') || '<tr><td colspan="6">لا توجد مستخلصات خاضعة للضريبة</td></tr>'}
        <tr style="font-weight:bold; background:#f1f5f9;"><td colspan="4" style="text-align:right;">ضريبة مخرجات للتوريد (الشركة) − ضريبة مدخلات الموردين (${fmtMoneyPlain(t.vatInputs)})</td><td colspan="2">${fmtMoneyPlain(t.netVatPayable)}</td></tr>
        <tr style="font-weight:bold;"><td colspan="4" style="text-align:right;">إجمالي رصيد ضريبة الخصم من المنبع (لك)</td><td colspan="2" style="color:#166534;">${fmtMoneyPlain(t.totalWhtCredit)}</td></tr>
      </tbody>
    </table>
    ${footer}
  </div>`;
  await ec.shareHtmlAsPdf(btn, html, `التقرير-الضريبي-${ui.taxMonth || core.getLocalDateStr()}.pdf`, 'التقرير الضريبي - REVISE');
}

/* ============ معالجة الأحداث والنماذج ============ */
function bindEvents() {
  document.addEventListener('click', async (e) => {
    if (!core || !core.canAccessErp()) return;

    const mod = e.target.closest('[data-ef-modal]');
    if (mod) { openFinanceModal(mod.dataset.efModal, mod.dataset.id || '', mod.dataset.extra || ''); return; }

    const pickU = e.target.closest('[data-ef-pickunit]');
    if (pickU) {
      const uid = pickU.dataset.target;
      const val = pickU.dataset.efPickunit;
      const wrap = document.getElementById(`${uid}_wrap`);
      const inp = document.getElementById(`${uid}_inp`);
      if (wrap && inp) {
        wrap.querySelectorAll('.erp-unit-chip').forEach((b) => b.classList.remove('active'));
        pickU.classList.add('active');
        if (val === '__custom__') { inp.classList.remove('hidden'); inp.value = ''; inp.focus(); }
        else { inp.classList.add('hidden'); inp.value = val; }
      }
      return;
    }

    const chkF = e.target.closest('[data-ef-chkf]');
    if (chkF) { ui.checkFilter = chkF.dataset.efChkf; core.refreshErpView(); return; }

    const openSup = e.target.closest('[data-ef-opensup]');
    if (openSup) { ui.selectedSupId = openSup.dataset.efOpensup; core.refreshErpView(); return; }

    const openSub = e.target.closest('[data-ef-opensub]');
    if (openSub) { ui.selectedSubId = openSub.dataset.efOpensub; core.refreshErpView(); return; }

    const clrTaxM = e.target.closest('[data-ef-cleartaxm]');
    if (clrTaxM) { ui.taxMonth = ''; core.refreshErpView(); return; }

    const supPdf = e.target.closest('[data-ef-suppdf]');
    if (supPdf) { await shareSupplierPdf(supPdf, supPdf.dataset.efSuppdf); return; }

    const subPdf = e.target.closest('[data-ef-subpdf]');
    if (subPdf) { await shareSubcontractorPdf(subPdf, subPdf.dataset.efSubpdf); return; }

    const taxPdf = e.target.closest('[data-ef-taxpdf]');
    if (taxPdf) { await shareTaxReportPdf(taxPdf); return; }

    const supWa = e.target.closest('[data-ef-supwa]');
    if (supWa) {
      const s = suppliersList.find((x) => x.id === supWa.dataset.efSupwa);
      if (!s) return;
      const st = calcSupplierAccount(s.id);
      const msg = core.renderWaTemplate('supplier', { party: s.name, total: fmtMoneyPlain(st.netPurchases), paid: fmtMoneyPlain(st.paidTotal), balance: fmtMoneyPlain(st.balance) });
      core.openWaPreview(`💬 واتساب مورد — ${s.name}`, msg, s.phone || '');
      return;
    }

    const subWa = e.target.closest('[data-ef-subwa]');
    if (subWa) {
      const sub = subcontractorsList.find((x) => x.id === subWa.dataset.efSubwa);
      if (!sub) return;
      const st = calcSubcontractorAccount(sub);
      const msg = core.renderWaTemplate('subcontractor', { party: sub.name, project: projNameById(sub.projectId), total: fmtMoneyPlain(st.executedGross), paid: fmtMoneyPlain(st.paidTotal), balance: fmtMoneyPlain(st.balance) });
      core.openWaPreview(`💬 واتساب مقاول باطن — ${sub.name}`, msg, sub.phone || '');
      return;
    }

    const chkWa = e.target.closest('[data-ef-chkwa]');
    if (chkWa) {
      const c = checksList.find((x) => x.id === chkWa.dataset.efChkwa);
      if (!c) return;
      const msg = core.renderWaTemplate('check', { checkNo: c.checkNo || '—', party: c.partyName || '', amount: fmtMoneyPlain(c.amount), dueDate: c.dueDate || '', direction: c.direction === 'in' ? 'شيك وارد' : 'شيك صادر' });
      core.openWaPreview(`💬 تذكير شيك #${c.checkNo || ''}`, msg, '');
      return;
    }

    const efCsv = e.target.closest('[data-ef-csv]');
    if (efCsv) {
      const kind = efCsv.dataset.efCsv;
      if (kind === 'suppliers') {
        if (!suppliersList.length) { core.showToast('لا يوجد موردون للتصدير', { error: true }); return; }
        const rows = suppliersList.map((s) => { const st = calcSupplierAccount(s.id); return [s.name, s.specialty || '', s.phone || '', st.invoicesTotal, st.returnsTotal, st.paidTotal, st.balance]; });
        core.exportCsvFile(`suppliers-${core.getLocalDateStr()}.csv`, ['المورد', 'التخصص', 'الهاتف', 'الفواتير', 'المرتجعات', 'المسدد', 'المتبقي'], rows);
      } else if (kind === 'subcontractors') {
        if (!subcontractorsList.length) { core.showToast('لا يوجد مقاولو باطن للتصدير', { error: true }); return; }
        const rows = subcontractorsList.map((sub) => { const st = calcSubcontractorAccount(sub); return [sub.name, projNameById(sub.projectId), sub.trade || '', sub.phone || '', st.contractTotal, st.executedGross, st.retentionRemain, st.paidTotal, st.balance]; });
        core.exportCsvFile(`subcontractors-${core.getLocalDateStr()}.csv`, ['مقاول الباطن', 'المشروع', 'التخصص', 'الهاتف', 'العقد', 'المنفذ', 'حجز الضمان', 'المصروف', 'المتبقي'], rows);
      } else if (kind === 'checks') {
        if (!checksList.length) { core.showToast('لا توجد شيكات للتصدير', { error: true }); return; }
        const rows = checksList.map((c) => [c.checkNo || '', c.direction === 'in' ? 'وارد' : 'صادر', c.partyName || '', Number(c.amount || 0), c.dueDate || '', c.bankName || '', c.status || '', c.note || '']);
        core.exportCsvFile(`checks-${core.getLocalDateStr()}.csv`, ['رقم الشيك', 'النوع', 'الطرف', 'القيمة', 'الاستحقاق', 'البنك', 'الحالة', 'ملاحظة'], rows);
      }
      return;
    }

    // حذف حساب خزينة/بنك
    const delBank = e.target.closest('[data-ef-delbank]');
    if (delBank && core.isAdmin()) {
      if (!confirm('حذف هذا الحساب؟')) return;
      await core.withBusy(delBank, '...', async () => {
        await core.fs.deleteDoc(core.fs.doc(core.db, 'bank_accounts', delBank.dataset.efDelbank));
        closeErpModal();
        core.showToast('تم حذف الحساب');
      });
      return;
    }

    // حذف حركة خزينة داخلية (مع حذف شريك التحويل أو قيد الخزينة الخاصة المرتبط)
    const delTe = e.target.closest('[data-ef-delte]');
    if (delTe && core.isAdmin()) {
      const te = treasuryEntries.find((x) => x.id === delTe.dataset.efDelte);
      if (!te || !confirm('حذف هذه الحركة من الخزينة؟')) return;
      await core.withBusy(delTe, '...', async () => {
        const { doc, writeBatch } = core.fs;
        const b = writeBatch(core.db);
        b.delete(doc(core.db, 'treasury_entries', te.id));
        if (te.pairId) {
          treasuryEntries.filter((x) => x.pairId === te.pairId && x.id !== te.id)
            .forEach((p) => b.delete(doc(core.db, 'treasury_entries', p.id)));
        }
        if (te.privateLedgerId && core.isFounder && core.isFounder()) {
          b.delete(doc(core.db, 'private_ledger', te.privateLedgerId));
        }
        await b.commit();
        core.showToast('تم حذف الحركة');
      });
      return;
    }

    // شيك مرتد / تأجيل / حذف شيك
    const bChk = e.target.closest('[data-ef-bouncechk]');
    if (bChk && core.isAdmin()) {
      const reason = prompt('سبب ارتداد الشيك (مثلاً: عدم كفاية الرصيد / توقيع غير مطابق):', 'ارتداد من البنك');
      if (reason === null) return;
      await core.withBusy(bChk, '...', async () => {
        await core.fs.updateDoc(core.fs.doc(core.db, 'checks', bChk.dataset.efBouncechk), {
          status: 'bounced',
          bounceReason: reason.trim(),
          updatedAt: core.fs.serverTimestamp()
        });
        core.showToast('❌ تم تسجيل الشيك كمرتد (رصيد العميل/المورد لم يتغير)');
      });
      return;
    }

    const pChk = e.target.closest('[data-ef-postponechk]');
    if (pChk && core.isAdmin()) {
      const ck = checksList.find((x) => x.id === pChk.dataset.efPostponechk);
      const nextDate = prompt('أدخل تاريخ الاستحقاق الجديد (YYYY-MM-DD):', ck?.dueDate || core.getLocalDateStr());
      if (!nextDate || !/^\d{4}-\d{2}-\d{2}$/.test(nextDate.trim())) return;
      await core.withBusy(pChk, '...', async () => {
        await core.fs.updateDoc(core.fs.doc(core.db, 'checks', ck.id), {
          dueDate: nextDate.trim(),
          status: 'pending',
          updatedAt: core.fs.serverTimestamp()
        });
        core.showToast('📅 تم تأجيل موعد الشيك وتحديث التنبيه');
      });
      return;
    }

    const dChk = e.target.closest('[data-ef-delchk]');
    if (dChk && core.isAdmin()) {
      if (!confirm('حذف هذا الشيك من السجل؟')) return;
      await core.withBusy(dChk, '...', async () => {
        await core.fs.deleteDoc(core.fs.doc(core.db, 'checks', dChk.dataset.efDelchk));
        core.showToast('تم حذف الشيك');
      });
      return;
    }

    // حذف مورد / فاتورة / دفعة
    const delSup = e.target.closest('[data-ef-delsup]');
    if (delSup && core.isAdmin()) {
      if (!confirm('حذف هذا المورد؟')) return;
      await core.withBusy(delSup, '...', async () => {
        await core.fs.deleteDoc(core.fs.doc(core.db, 'suppliers', delSup.dataset.efDelsup));
        ui.selectedSupId = '';
        core.showToast('تم حذف المورد');
      });
      return;
    }

    const delInv = e.target.closest('[data-ef-delinv]');
    if (delInv && core.isAdmin()) {
      if (!confirm('حذف هذه الفاتورة / المرتجع؟')) return;
      await core.withBusy(delInv, '...', async () => {
        await core.fs.deleteDoc(core.fs.doc(core.db, 'supplier_invoices', delInv.dataset.efDelinv));
        core.showToast('تم حذف الفاتورة');
      });
      return;
    }

    const delPayTx = e.target.closest('[data-ef-delpaytx]');
    if (delPayTx && core.isAdmin()) {
      if (!confirm('حذف هذه الدفعة؟ (ستُحذف من الخزينة وكشف الفريق أيضاً)')) return;
      await core.withBusy(delPayTx, '...', async () => {
        await core.fs.updateDoc(core.fs.doc(core.db, 'transactions', delPayTx.dataset.efDelpaytx), {
          deleted: true,
          deletedByName: core.getUserName(),
          updatedBy: core.getUser().uid,
          updatedAt: core.fs.serverTimestamp()
        });
        core.showToast('تم حذف الدفعة');
      });
      return;
    }

    // حذف مقاول باطن / بند / خصم
    const delSub = e.target.closest('[data-ef-delsub]');
    if (delSub && core.isAdmin()) {
      if (!confirm('حذف عقد مقاول الباطن؟ (الدفعات النقدية السابقة تبقى محفوظة في الدفتر)')) return;
      await core.withBusy(delSub, '...', async () => {
        await core.fs.deleteDoc(core.fs.doc(core.db, 'subcontractors', delSub.dataset.efDelsub));
        ui.selectedSubId = '';
        core.showToast('تم حذف عقد مقاول الباطن');
      });
      return;
    }

    const delSubIt = e.target.closest('[data-ef-delsubitem]');
    if (delSubIt) {
      const sub = subcontractorsList.find((x) => x.id === delSubIt.dataset.subid);
      if (!sub || !confirm('حذف هذا البند؟')) return;
      const items = (sub.items || []).filter((x) => x.id !== delSubIt.dataset.efDelsubitem);
      await core.withBusy(delSubIt, '...', async () => {
        await core.fs.updateDoc(core.fs.doc(core.db, 'subcontractors', sub.id), { items, updatedAt: core.fs.serverTimestamp() });
        core.showToast('تم حذف البند');
      });
      return;
    }

    const delSubDed = e.target.closest('[data-ef-delsubded]');
    if (delSubDed) {
      const sub = subcontractorsList.find((x) => x.id === delSubDed.dataset.subid);
      if (!sub || !confirm('حذف هذا الخصم؟')) return;
      const materialDeductions = (sub.materialDeductions || []).filter((x) => x.id !== delSubDed.dataset.efDelsubded);
      await core.withBusy(delSubDed, '...', async () => {
        await core.fs.updateDoc(core.fs.doc(core.db, 'subcontractors', sub.id), { materialDeductions, updatedAt: core.fs.serverTimestamp() });
        core.showToast('تم حذف الخصم');
      });
      return;
    }

    // إلغاء سداد / حذف مصروف ثابت
    const undoFx = e.target.closest('[data-ef-undofixed]');
    if (undoFx && core.isAdmin()) {
      const fx = fixedExpenses.find((x) => x.id === undoFx.dataset.efUndofixed);
      const ym = ui.fixedMonth || currentYearMonth();
      const rec = fx?.paidMonths?.[ym];
      if (!fx || !rec || !confirm('إلغاء سداد هذا الشهر وإرجاع المبلغ للخزينة؟')) return;
      await core.withBusy(undoFx, '...', async () => {
        const nextPaid = { ...(fx.paidMonths || {}) };
        delete nextPaid[ym];
        const b = core.fs.writeBatch(core.db);
        b.update(core.fs.doc(core.db, 'fixed_expenses', fx.id), { paidMonths: nextPaid, updatedAt: core.fs.serverTimestamp() });
        if (rec.treasuryEntryId) b.delete(core.fs.doc(core.db, 'treasury_entries', rec.treasuryEntryId));
        await b.commit();
        core.showToast('تم إلغاء سداد الشهر');
      });
      return;
    }

    const delFx = e.target.closest('[data-ef-delfixed]');
    if (delFx && core.isAdmin()) {
      if (!confirm('حذف هذا المصروف الثابت من القائمة؟')) return;
      await core.withBusy(delFx, '...', async () => {
        await core.fs.deleteDoc(core.fs.doc(core.db, 'fixed_expenses', delFx.dataset.efDelfixed));
        core.showToast('تم حذف المصروف الثابت');
      });
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target.matches('[data-ef-taxmonth]')) {
      ui.taxMonth = e.target.value; core.refreshErpView();
    } else if (e.target.matches('[data-ef-fixedmonth]')) {
      ui.fixedMonth = e.target.value || currentYearMonth(); core.refreshErpView();
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-ef-form]');
    if (!form || !core || !core.canAccessErp()) return;
    e.preventDefault();
    const kind = form.dataset.efForm;
    const fd = new FormData(form);
    const btn = form.querySelector('button[type="submit"]');
    const { collection, doc, addDoc, updateDoc, writeBatch, serverTimestamp } = core.fs;

    await core.withBusy(btn, 'جاري الحفظ...', async () => {
      if (kind === 'addBank' || kind === 'editBank') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const isEdit = kind === 'editBank';
        const isDefault = fd.get('isDefault') === '1';
        const payload = {
          name: String(fd.get('name') || '').trim(),
          type: String(fd.get('type') || 'cash'),
          startDate: String(fd.get('startDate') || core.getLocalDateStr()),
          openingBalance: core.round2(Number(fd.get('openingBalance') || 0)),
          isDefault,
          archived: false,
          updatedAt: serverTimestamp()
        };
        if (!payload.name) throw new Error('أدخل اسم الخزينة أو البنك');
        const b = writeBatch(core.db);
        if (isDefault) {
          bankAccounts.forEach((acc) => {
            if (acc.isDefault && acc.id !== form.dataset.id) {
              b.update(doc(core.db, 'bank_accounts', acc.id), { isDefault: false });
            }
          });
        }
        if (isEdit) {
          b.update(doc(core.db, 'bank_accounts', form.dataset.id), payload);
        } else {
          const ref = doc(collection(core.db, 'bank_accounts'));
          b.set(ref, { ...payload, createdAt: serverTimestamp() });
        }
        await b.commit();
        closeErpModal();
        core.showToast('✅ تم حفظ حساب الخزينة / البنك');
      } else if (kind === 'transfer') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const fromId = String(fd.get('fromId') || '');
        const toId = String(fd.get('toId') || '');
        const amount = core.round2(Number(fd.get('amount') || 0));
        const txDate = String(fd.get('txDate') || core.getLocalDateStr());
        const note = String(fd.get('note') || '').trim();
        if (!fromId || !toId || fromId === toId) throw new Error('اختر حسابين مختلفين للتحويل');
        if (amount <= 0) throw new Error('أدخل مبلغاً أكبر من صفر');
        const pairId = genId('tr');
        const fromName = getBankNameById(fromId);
        const toName = getBankNameById(toId);
        const b = writeBatch(core.db);
        b.set(doc(collection(core.db, 'treasury_entries')), {
          kind: 'transfer_out', direction: 'out', pairId,
          bankAccountId: fromId, bankAccountName: fromName,
          amount, txDate, note: note || `تحويل إلى ${toName}`,
          createdBy: core.getUser().uid, createdByName: core.getUserName(), createdAt: serverTimestamp()
        });
        b.set(doc(collection(core.db, 'treasury_entries')), {
          kind: 'transfer_in', direction: 'in', pairId,
          bankAccountId: toId, bankAccountName: toName,
          amount, txDate, note: note || `تحويل من ${fromName}`,
          createdBy: core.getUser().uid, createdByName: core.getUserName(), createdAt: serverTimestamp()
        });
        await b.commit();
        closeErpModal();
        core.showToast(`✅ تم تحويل ${fmtMoneyPlain(amount)} بنجاح`);
      } else if (kind === 'ownerDraw') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const mode = String(fd.get('mode') || 'draw');
        const bankAccountId = String(fd.get('bankAccountId') || '');
        const amount = core.round2(Number(fd.get('amount') || 0));
        const txDate = String(fd.get('txDate') || core.getLocalDateStr());
        const note = String(fd.get('note') || '').trim() || (mode === 'draw' ? 'مسحوبات شخصية للمالك' : 'تمويل شخصي لخزينة الشركة');
        if (!bankAccountId || amount <= 0) throw new Error('اختر الخزينة وأدخل المبلغ');

        const syncPrivate = Boolean(core.isFounder && core.isFounder() && fd.get('syncPrivate') === '1');
        const b = writeBatch(core.db);
        let privateLedgerId = null;
        if (syncPrivate) {
          const privRef = doc(collection(core.db, 'private_ledger'));
          privateLedgerId = privRef.id;
          b.set(privRef, {
            type: mode === 'draw' ? 'in' : 'out',
            amount,
            note: `${mode === 'draw' ? 'من خزينة الشركة' : 'تمويل لخزينة الشركة'}: ${note}`,
            txDate,
            createdAt: serverTimestamp()
          });
        }
        b.set(doc(collection(core.db, 'treasury_entries')), {
          kind: mode === 'draw' ? 'owner_draw' : 'owner_fund',
          direction: mode === 'draw' ? 'out' : 'in',
          bankAccountId,
          bankAccountName: getBankNameById(bankAccountId),
          amount, txDate, note,
          ...(privateLedgerId ? { privateLedgerId } : {}),
          createdBy: core.getUser().uid, createdByName: core.getUserName(), createdAt: serverTimestamp()
        });
        await b.commit();
        closeErpModal();
        core.showToast(`✅ تم حفظ الحركة${syncPrivate ? ' وربطها بالخزينة الخاصة' : ''}`);
      } else if (kind === 'addCheck' || kind === 'editCheck') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const payload = {
          direction: String(fd.get('direction') || 'in'),
          checkNo: String(fd.get('checkNo') || '').trim(),
          partyName: String(fd.get('partyName') || '').trim(),
          amount: core.round2(Number(fd.get('amount') || 0)),
          dueDate: String(fd.get('dueDate') || core.getLocalDateStr()),
          bankName: String(fd.get('bankName') || '').trim(),
          projectId: String(fd.get('projectId') || ''),
          supplierId: String(fd.get('supplierId') || ''),
          subcontractorId: String(fd.get('subcontractorId') || ''),
          note: String(fd.get('note') || '').trim(),
          updatedAt: serverTimestamp()
        };
        if (!payload.partyName || payload.amount <= 0) throw new Error('أدخل اسم المستفيد/العميل ومبلغ الشيك');
        if (kind === 'editCheck') {
          await updateDoc(doc(core.db, 'checks', form.dataset.id), payload);
        } else {
          await addDoc(collection(core.db, 'checks'), { ...payload, status: 'pending', createdBy: core.getUser().uid, createdAt: serverTimestamp() });
        }
        closeErpModal();
        core.showToast('✅ تم حفظ الشيك');
      } else if (kind === 'clearCheck') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const ck = checksList.find((x) => x.id === form.dataset.id);
        if (!ck) return;
        const clearDate = String(fd.get('clearDate') || core.getLocalDateStr());
        const bankAccountId = String(fd.get('bankAccountId') || '');
        const bankAccountName = getBankNameById(bankAccountId);
        const b = writeBatch(core.db);
        b.update(doc(core.db, 'checks', ck.id), {
          status: 'cleared', clearDate, bankAccountId, bankAccountName, updatedAt: serverTimestamp()
        });
        if (ck.direction === 'in' && ck.projectId) {
          const txRef = doc(collection(core.db, 'transactions'));
          b.set(txRef, {
            type: 'in', category: 'income', paymentMethod: 'شيك',
            checkId: ck.id, checkNo: ck.checkNo,
            bankAccountId, bankAccountName,
            projectId: ck.projectId, project: projNameById(ck.projectId),
            accountId: null, accountName: '', workerId: null, workerName: '',
            txDate: clearDate, amount: Number(ck.amount),
            note: `تحصيل شيك #${ck.checkNo} - ${ck.partyName}`,
            deleted: false, status: 'approved',
            createdBy: core.getUser().uid, createdByName: core.getUserName(), createdByRole: core.getUserRole(),
            clientTs: Date.now(), receiptId: null, hasReceipt: false, createdAt: serverTimestamp()
          });
        } else if (ck.direction === 'out' && ck.supplierId) {
          const sup = suppliersList.find((x) => x.id === ck.supplierId);
          b.set(doc(collection(core.db, 'transactions')), {
            type: 'out', category: 'supplier_payment', isSupplierSettlement: true,
            paymentMethod: 'شيك', checkId: ck.id, checkNo: ck.checkNo,
            supplierId: ck.supplierId, supplierName: sup?.name || ck.partyName,
            bankAccountId, bankAccountName,
            projectId: ck.projectId || '', project: projNameById(ck.projectId),
            accountId: null, accountName: '', workerId: null, workerName: '',
            txDate: clearDate, amount: Number(ck.amount),
            note: `صرف شيك #${ck.checkNo} للمورد ${sup?.name || ck.partyName}`,
            deleted: false, status: 'approved',
            createdBy: core.getUser().uid, createdByName: core.getUserName(), createdByRole: core.getUserRole(),
            clientTs: Date.now(), receiptId: null, hasReceipt: false, createdAt: serverTimestamp()
          });
        } else if (ck.direction === 'out' && ck.subcontractorId) {
          const sub = subcontractorsList.find((x) => x.id === ck.subcontractorId);
          const linkedU = sub?.linkedUserId ? core.getUsers().find((u) => u.id === sub.linkedUserId) : null;
          b.set(doc(collection(core.db, 'transactions')), {
            type: 'out', category: 'subcontractor_payment', costGroup: 'مقاولين باطن',
            paymentMethod: 'شيك', checkId: ck.id, checkNo: ck.checkNo,
            subcontractorId: ck.subcontractorId, subcontractorName: sub?.name || ck.partyName,
            bankAccountId, bankAccountName,
            projectId: sub?.projectId || ck.projectId || '', project: projNameById(sub?.projectId || ck.projectId),
            accountId: null, accountName: '',
            workerId: linkedU?.id || null, workerName: linkedU?.name || '',
            txDate: clearDate, amount: Number(ck.amount),
            note: `صرف شيك #${ck.checkNo} لمقاول الباطن ${sub?.name || ck.partyName}`,
            deleted: false, status: 'approved',
            createdBy: core.getUser().uid, createdByName: core.getUserName(), createdByRole: core.getUserRole(),
            clientTs: Date.now(), receiptId: null, hasReceipt: false, createdAt: serverTimestamp()
          });
        } else {
          b.set(doc(collection(core.db, 'treasury_entries')), {
            kind: ck.direction === 'in' ? 'check_in' : 'check_out',
            direction: ck.direction,
            bankAccountId, bankAccountName,
            checkId: ck.id, amount: Number(ck.amount), txDate: clearDate,
            note: `${ck.direction === 'in' ? 'تحصيل' : 'صرف'} شيك #${ck.checkNo} - ${ck.partyName}`,
            createdBy: core.getUser().uid, createdByName: core.getUserName(), createdAt: serverTimestamp()
          });
        }
        await b.commit();
        closeErpModal();
        core.showToast('✅ تم تنفيذ الشيك وتحديث رصيد البنك والحساب');
      } else if (kind === 'addSup' || kind === 'editSup') {
        const payload = {
          name: String(fd.get('name') || '').trim(),
          specialty: String(fd.get('specialty') || '').trim(),
          phone: String(fd.get('phone') || '').trim(),
          notes: String(fd.get('notes') || '').trim(),
          updatedAt: serverTimestamp()
        };
        if (!payload.name) throw new Error('أدخل اسم المورد');
        if (kind === 'editSup') {
          await updateDoc(doc(core.db, 'suppliers', form.dataset.id), payload);
        } else {
          const ref = await addDoc(collection(core.db, 'suppliers'), { ...payload, createdBy: core.getUser().uid, createdAt: serverTimestamp() });
          ui.selectedSupId = ref.id;
        }
        closeErpModal();
        core.showToast('✅ تم حفظ بيانات المورد');
      } else if (kind === 'addSupInv' || kind === 'editSupInv') {
        const supId = form.dataset.supid;
        const sup = suppliersList.find((x) => x.id === supId);
        const pid = String(fd.get('projectId') || '');
        const payload = {
          supplierId: supId,
          supplierName: sup?.name || '',
          kind: form.dataset.invkind === 'return' ? 'return' : 'invoice',
          projectId: pid,
          projectName: projNameById(pid),
          costGroup: String(fd.get('costGroup') || 'خامات'),
          amount: core.round2(Number(fd.get('amount') || 0)),
          vatAmt: Math.max(0, core.round2(Number(fd.get('vatAmt') || 0))),
          txDate: String(fd.get('txDate') || core.getLocalDateStr()),
          dueDate: String(fd.get('dueDate') || ''),
          invNo: String(fd.get('invNo') || '').trim(),
          note: String(fd.get('note') || '').trim(),
          updatedAt: serverTimestamp()
        };
        if (payload.amount <= 0) throw new Error('أدخل قيمة أكبر من صفر');
        if (kind === 'editSupInv') {
          await updateDoc(doc(core.db, 'supplier_invoices', form.dataset.id), payload);
        } else {
          await addDoc(collection(core.db, 'supplier_invoices'), { ...payload, createdBy: core.getUser().uid, createdAt: serverTimestamp() });
        }
        closeErpModal();
        core.showToast(payload.kind === 'return' ? '↩️ تم تسجيل المرتجع وخصمه من التكلفة' : '✅ تم تسجيل الفاتورة الآجلة');
      } else if (kind === 'paySup') {
        if (!core.isAdmin()) throw new Error('سداد الموردين للمدير فقط');
        const sup = suppliersList.find((x) => x.id === form.dataset.supid);
        const amount = core.round2(Number(fd.get('amount') || 0));
        if (!sup || amount <= 0) throw new Error('أدخل مبلغاً أكبر من صفر');
        const bankAccountId = String(fd.get('bankAccountId') || '');
        const bankAccountName = getBankNameById(bankAccountId);
        await addDoc(collection(core.db, 'transactions'), {
          type: 'out', category: 'supplier_payment', isSupplierSettlement: true,
          supplierId: sup.id, supplierName: sup.name,
          paymentMethod: bankAccountName || 'نقداً',
          bankAccountId, bankAccountName,
          projectId: '', project: 'سداد موردين',
          accountId: null, accountName: '', workerId: null, workerName: '',
          txDate: String(fd.get('txDate') || core.getLocalDateStr()),
          amount,
          note: String(fd.get('note') || `سداد للمورد ${sup.name}`).trim(),
          deleted: false, status: 'approved',
          createdBy: core.getUser().uid, createdByName: core.getUserName(), createdByRole: core.getUserRole(),
          clientTs: Date.now(), receiptId: null, hasReceipt: false, createdAt: serverTimestamp()
        });
        closeErpModal();
        core.showToast(`✅ تم سداد ${fmtMoneyPlain(amount)} للمورد`);
      } else if (kind === 'addSub' || kind === 'editSub') {
        const pid = String(fd.get('projectId') || '');
        const payload = {
          name: String(fd.get('name') || '').trim(),
          projectId: pid,
          projectName: projNameById(pid),
          trade: String(fd.get('trade') || '').trim(),
          phone: String(fd.get('phone') || '').trim(),
          retentionPct: Math.max(0, Math.min(25, Number(fd.get('retentionPct') || 0))),
          linkedUserId: String(fd.get('linkedUserId') || ''),
          updatedAt: serverTimestamp()
        };
        if (!payload.name) throw new Error('أدخل اسم مقاول الباطن');
        if (kind === 'editSub') {
          await updateDoc(doc(core.db, 'subcontractors', form.dataset.id), payload);
        } else {
          const ref = await addDoc(collection(core.db, 'subcontractors'), {
            ...payload, items: [], materialDeductions: [], retentionReleasedAmt: 0,
            createdBy: core.getUser().uid, createdAt: serverTimestamp()
          });
          ui.selectedSubId = ref.id;
        }
        closeErpModal();
        core.showToast('✅ تم حفظ عقد مقاول الباطن');
      } else if (kind === 'addSubItem' || kind === 'editSubItem') {
        const sub = subcontractorsList.find((x) => x.id === form.dataset.subid);
        if (!sub) return;
        const unit = String(fd.get('unit') || 'م²').trim();
        const isLump = isLumpSumUnit(unit);
        const rawExec = Number(fd.get('executedQty') || 0);
        const item = {
          id: form.dataset.iid || genId('si'),
          name: String(fd.get('name') || '').trim(),
          unit,
          contractQty: core.round2(Number(fd.get('contractQty') || (isLump ? 1 : 0))),
          unitPrice: core.round2(Number(fd.get('unitPrice') || 0)),
          executedQty: isLump ? Math.round((rawExec / 100) * 10000) / 10000 : core.round2(rawExec)
        };
        if (!item.name || item.contractQty <= 0) throw new Error('أدخل اسم البند وكمية العقد');
        const items = kind === 'editSubItem'
          ? (sub.items || []).map((x) => x.id === item.id ? item : x)
          : [...(sub.items || []), item];
        await updateDoc(doc(core.db, 'subcontractors', sub.id), { items, updatedAt: serverTimestamp() });
        closeErpModal();
        core.showToast('✅ تم حفظ البند والكمية');
      } else if (kind === 'addSubDed') {
        const sub = subcontractorsList.find((x) => x.id === form.dataset.subid);
        if (!sub) return;
        const amount = core.round2(Number(fd.get('amount') || 0));
        if (amount <= 0) throw new Error('أدخل مبلغ الخصم');
        const materialDeductions = [...(sub.materialDeductions || []), {
          id: genId('sd'),
          label: String(fd.get('label') || 'خصم خامات').trim(),
          amount,
          date: String(fd.get('date') || core.getLocalDateStr())
        }];
        await updateDoc(doc(core.db, 'subcontractors', sub.id), { materialDeductions, updatedAt: serverTimestamp() });
        closeErpModal();
        core.showToast('✅ تم تسجيل الخصم على مقاول الباطن');
      } else if (kind === 'paySub' || kind === 'releaseSubRet') {
        if (!core.isAdmin()) throw new Error('الصرف للمدير فقط');
        const sub = subcontractorsList.find((x) => x.id === form.dataset.subid);
        const amount = core.round2(Number(fd.get('amount') || 0));
        if (!sub || amount <= 0) throw new Error('أدخل مبلغاً أكبر من صفر');
        const isRet = kind === 'releaseSubRet';
        const bankAccountId = String(fd.get('bankAccountId') || '');
        const bankAccountName = getBankNameById(bankAccountId);
        const linkedU = sub.linkedUserId ? core.getUsers().find((u) => u.id === sub.linkedUserId) : null;

        const b = writeBatch(core.db);
        b.set(doc(collection(core.db, 'transactions')), {
          type: 'out',
          category: 'subcontractor_payment',
          costGroup: 'مقاولين باطن',
          ...(isRet ? { isRetentionRelease: true } : {}),
          subcontractorId: sub.id,
          subcontractorName: sub.name,
          paymentMethod: bankAccountName || 'نقداً',
          bankAccountId, bankAccountName,
          projectId: sub.projectId || '',
          project: projNameById(sub.projectId),
          accountId: null, accountName: '',
          workerId: linkedU?.id || null,
          workerName: linkedU?.name || '',
          txDate: String(fd.get('txDate') || core.getLocalDateStr()),
          amount,
          note: String(fd.get('note') || `دفعة مقاول باطن - ${sub.name}`).trim(),
          deleted: false, status: 'approved',
          createdBy: core.getUser().uid, createdByName: core.getUserName(), createdByRole: core.getUserRole(),
          clientTs: Date.now(), receiptId: null, hasReceipt: false, createdAt: serverTimestamp()
        });
        if (isRet) {
          b.update(doc(core.db, 'subcontractors', sub.id), {
            retentionReleasedAmt: core.round2(Number(sub.retentionReleasedAmt || 0) + amount),
            updatedAt: serverTimestamp()
          });
        }
        await b.commit();
        closeErpModal();
        core.showToast(isRet ? '✅ تم صرف حجز الضمان لمقاول الباطن' : `✅ تم صرف ${fmtMoneyPlain(amount)} لمقاول الباطن`);
      } else if (kind === 'editPayTx') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const amount = core.round2(Number(fd.get('amount') || 0));
        if (amount <= 0) throw new Error('أدخل مبلغاً صحيحاً');
        const bankAccountId = String(fd.get('bankAccountId') || '');
        await updateDoc(doc(core.db, 'transactions', form.dataset.id), {
          amount,
          txDate: String(fd.get('txDate') || core.getLocalDateStr()),
          bankAccountId,
          bankAccountName: getBankNameById(bankAccountId),
          note: String(fd.get('note') || '').trim(),
          updatedBy: core.getUser().uid,
          updatedAt: serverTimestamp()
        });
        closeErpModal();
        core.showToast('✅ تم تعديل الدفعة في المكانين');
      } else if (kind === 'addFixed' || kind === 'editFixed') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const payload = {
          title: String(fd.get('title') || '').trim(),
          category: String(fd.get('category') || 'أخرى'),
          dueDay: Math.max(1, Math.min(28, parseInt(fd.get('dueDay') || '1', 10) || 1)),
          amount: core.round2(Number(fd.get('amount') || 0)),
          active: true,
          updatedAt: serverTimestamp()
        };
        if (!payload.title || payload.amount <= 0) throw new Error('أدخل اسم المصروف وقيمته');
        if (kind === 'editFixed') {
          await updateDoc(doc(core.db, 'fixed_expenses', form.dataset.id), payload);
        } else {
          await addDoc(collection(core.db, 'fixed_expenses'), { ...payload, paidMonths: {}, createdAt: serverTimestamp() });
        }
        closeErpModal();
        core.showToast('✅ تم حفظ المصروف الثابت');
      } else if (kind === 'payFixed') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const fx = fixedExpenses.find((x) => x.id === form.dataset.id);
        if (!fx) return;
        const ym = form.dataset.ym || currentYearMonth();
        const amount = core.round2(Number(fd.get('amount') || 0));
        const txDate = String(fd.get('txDate') || core.getLocalDateStr());
        const bankAccountId = String(fd.get('bankAccountId') || '');
        if (!bankAccountId || amount <= 0) throw new Error('اختر الخزينة وأدخل المبلغ');

        const tRef = doc(collection(core.db, 'treasury_entries'));
        const nextPaid = { ...(fx.paidMonths || {}), [ym]: { date: txDate, amount, bankAccountId, treasuryEntryId: tRef.id } };
        const b = writeBatch(core.db);
        b.set(tRef, {
          kind: 'fixed_expense', direction: 'out',
          fixedExpenseId: fx.id, monthKey: ym,
          bankAccountId, bankAccountName: getBankNameById(bankAccountId),
          amount, txDate, note: `مصروف ثابت (${ym}): ${fx.title}`,
          createdBy: core.getUser().uid, createdByName: core.getUserName(), createdAt: serverTimestamp()
        });
        b.update(doc(core.db, 'fixed_expenses', fx.id), { paidMonths: nextPaid, updatedAt: serverTimestamp() });
        await b.commit();
        closeErpModal();
        core.showToast(`✅ تم سداد ${fx.title} وخصمه من الخزينة`);
      }
    });
  });
}

let eventsBound = false;

export function init(reviseCore) {
  core = reviseCore;
  if (!eventsBound) {
    bindEvents();
    eventsBound = true;
  }
  if (!core.canAccessErp()) return api;
  if (initialized) return api;
  initialized = true;

  const { collection, onSnapshot } = core.fs;
  const onErr = (err) => {
    core.logClientError('erp-finance', err);
    core.showToast(core.friendlyError(err), { error: true });
  };

  // المجموعات المتاحة للمدير والمحاسب المصرح له (canAccessErp)
  unsubs.push(onSnapshot(collection(core.db, 'suppliers'), (snap) => {
    suppliersList = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
    core.onErpDataChanged();
  }, onErr));

  unsubs.push(onSnapshot(collection(core.db, 'supplier_invoices'), (snap) => {
    supplierInvoices = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    core.onErpDataChanged();
  }, onErr));

  unsubs.push(onSnapshot(collection(core.db, 'subcontractors'), (snap) => {
    subcontractorsList = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
    core.onErpDataChanged();
  }, onErr));

  // المجموعات السرية للمدير فقط (لا تُفتح إطلاقاً للمحاسب!)
  if (core.isAdmin()) {
    unsubs.push(onSnapshot(collection(core.db, 'bank_accounts'), (snap) => {
      bankAccounts = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)));
      core.onErpDataChanged();
    }, onErr));

    unsubs.push(onSnapshot(collection(core.db, 'treasury_entries'), (snap) => {
      treasuryEntries = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      core.onErpDataChanged();
    }, onErr));

    unsubs.push(onSnapshot(collection(core.db, 'checks'), (snap) => {
      checksList = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      core.onErpDataChanged();
    }, onErr));

    unsubs.push(onSnapshot(collection(core.db, 'fixed_expenses'), (snap) => {
      fixedExpenses = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      core.onErpDataChanged();
    }, onErr));
  }

  return api;
}

export function dispose() {
  unsubs.forEach((u) => { try { u && u(); } catch (e) {} });
  unsubs = [];
  initialized = false;
  bankAccounts = [];
  treasuryEntries = [];
  checksList = [];
  fixedExpenses = [];
  suppliersList = [];
  supplierInvoices = [];
  subcontractorsList = [];
}

const api = {
  init,
  dispose,
  renderView,
  getBankAccounts,
  getDefaultBankAccount,
  calcBankBalance,
  getProjectSupplierCosts,
  calcSupplierAccount,
  calcSubcontractorAccount,
  getSuppliers: () => suppliersList,
  getSubcontractors: () => subcontractorsList,
  getSupplierInvoices: () => supplierInvoices,
  getTreasuryEntries: () => treasuryEntries,
  getUpcomingChecksAlerts,
  getUnpaidFixedAlerts,
  getDrawerCounts,
  getBackupData
};

window.ReviseErpFinance = api;
export default api;

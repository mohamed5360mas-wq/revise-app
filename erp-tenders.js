// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// ============================================================
// Revise v15.1 — erp-tenders.js
// 1) تسعير المناقصات والعروض (تكلفة + هالك + هامش + ضريبة + PDF عرض سعر + تحويل لمشروع) [canAccessErp]
// 2) إيجار المعدات المؤجّرة (مارينا، سقالات، وأي عدة) — عدّاد ذكي + إرجاع جزئي/كامل + نقل + كشف مؤجّر [للمدير فقط!]
// ============================================================

const COST_GROUPS = ['خامات', 'عمالة', 'مقاولين باطن', 'معدات', 'مصاريف موقع'];
const UNIT_PRESETS = ['م²', 'م.ط', 'م³', 'مقطوعية', 'عدد', 'كجم', 'طن', 'نقطة', 'طقم', 'نقلة', 'يومية'];
const EQUIP_PRESETS = ['مارينا', 'سقالات', 'عدة كهرباء/يدوية', 'ونش / مولد'];

const RATE_UNITS = [
  { key: 'daily', label: 'باليوم', unitTxt: 'يوم' },
  { key: 'weekly', label: 'بالأسبوع', unitTxt: 'أسبوع' },
  { key: 'monthly', label: 'بالشهر', unitTxt: 'شهر' },
  { key: 'lump', label: 'مقطوعية', unitTxt: 'مقطوعية' }
];

const TENDER_STATUSES = ['مسودة', 'مُقدَّم للعميل', 'تمت الترسية', 'لم يرسُ', 'تم التحويل لمشروع'];

let core = null;
let unsubs = [];
let initialized = false;

let tendersList = [];
let rentalsList = [];

const ui = {
  activeView: null,
  selectedTenderId: '',
  eqFilter: 'active', // active | returned | owners | all
  eqProjFilter: ''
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

function getBankAccountsSafe() {
  if (window.ReviseErpFinance && typeof window.ReviseErpFinance.getBankAccounts === 'function') {
    return window.ReviseErpFinance.getBankAccounts();
  }
  return [];
}

function getBankNameById(bid) {
  if (!bid) return '';
  return getBankAccountsSafe().find((b) => b.id === bid)?.name || '';
}

function buildBankSelectOptions(selectedId = '', emptyLbl = '') {
  const list = getBankAccountsSafe();
  if (!list.length) return `<option value="">${emptyLbl || '— أضف خزينة من شاشة البنوك أولاً —'}</option>`;
  const def = list.find((b) => b.isDefault) || list[0];
  const target = selectedId || def?.id || '';
  return [
    emptyLbl ? `<option value="">${emptyLbl}</option>` : '',
    ...list.map((b) => `<option value="${core.esc(b.id)}" ${b.id === target ? 'selected' : ''}>${b.type === 'bank' ? '🏦' : '💵'} ${core.esc(b.name)}${b.isDefault ? ' (الأساسية)' : ''}</option>`)
  ].join('');
}

function renderUnitPickerHtml(inputName, currentUnit = 'م²', onPick = '') {
  const cur = String(currentUnit || 'م²').trim() || 'م²';
  const isCustom = !UNIT_PRESETS.includes(cur);
  const uid = genId('tup');
  return `<div id="${uid}_wrap">
    <div class="erp-unit-chips">
      ${UNIT_PRESETS.map((u) => `<button type="button" class="erp-unit-chip ${cur === u ? 'active' : ''}" data-et-pickunit="${core.esc(u)}" data-target="${uid}" data-onpick="${core.esc(onPick)}">${core.esc(u)}</button>`).join('')}
      <button type="button" class="erp-unit-chip ${isCustom ? 'active' : ''}" data-et-pickunit="__custom__" data-target="${uid}" data-onpick="${core.esc(onPick)}">✏️ أخرى</button>
    </div>
    <input type="text" id="${uid}_inp" name="${core.esc(inputName)}" value="${core.esc(cur)}" required placeholder="اسم الوحدة" class="${isCustom ? '' : 'hidden'}" style="margin-top:6px;">
  </div>`;
}

function renderEquipTypePickerHtml(inputName, currentType = 'مارينا') {
  const cur = String(currentType || 'مارينا').trim() || 'مارينا';
  const isCustom = !EQUIP_PRESETS.includes(cur);
  const uid = genId('eqp');
  return `<div id="${uid}_wrap">
    <div class="erp-unit-chips">
      ${EQUIP_PRESETS.map((u) => `<button type="button" class="erp-unit-chip ${cur === u ? 'active' : ''}" data-et-pickeq="${core.esc(u)}" data-target="${uid}">${core.esc(u)}</button>`).join('')}
      <button type="button" class="erp-unit-chip ${isCustom ? 'active' : ''}" data-et-pickeq="__custom__" data-target="${uid}">✏️ أخرى</button>
    </div>
    <input type="text" id="${uid}_inp" name="${core.esc(inputName)}" value="${core.esc(cur)}" required placeholder="اكتب نوع المعدة الجديدة" class="${isCustom ? '' : 'hidden'}" style="margin-top:6px;">
  </div>`;
}

/* ============ حسابات تسعير المناقصة ============ */
function calcTenderItem(it) {
  const qty = Math.max(0, Number(it.qty || 0));
  const unitCost = Math.max(0, Number(it.unitCost || 0));
  const wastePct = Math.max(0, Number(it.wastePct || 0));
  const effUnitCost = core.round2(unitCost * (1 + wastePct / 100));
  const totalCost = core.round2(effUnitCost * qty);

  let sellPrice = Number(it.sellPrice || 0);
  if (sellPrice <= 0 && effUnitCost > 0) {
    sellPrice = core.round2(effUnitCost * (1 + Number(it.marginPct || 0) / 100));
  }
  const totalSell = core.round2(sellPrice * qty);
  const profit = core.round2(totalSell - totalCost);
  const marginPct = totalCost > 0 ? core.round2((profit / totalCost) * 100) : 0;
  return { qty, unitCost, wastePct, effUnitCost, totalCost, sellPrice, totalSell, profit, marginPct };
}

function calcTenderSummary(t) {
  const items = Array.isArray(t?.items) ? t.items : [];
  let totalCost = 0;
  let totalSell = 0;
  const costByGroup = {};
  COST_GROUPS.forEach((g) => { costByGroup[g] = 0; });

  const lines = items.map((it) => {
    const c = calcTenderItem(it);
    totalCost = core.round2(totalCost + c.totalCost);
    totalSell = core.round2(totalSell + c.totalSell);
    const grp = COST_GROUPS.includes(it.costGroup) ? it.costGroup : 'خامات';
    costByGroup[grp] = core.round2((costByGroup[grp] || 0) + c.totalCost);
    return { ...it, _calc: c };
  });

  const taxPct = Math.max(0, Number(t?.taxPct || 0));
  const taxInclusive = Boolean(t?.taxInclusive);
  let taxAmt = 0;
  let grandTotal = totalSell;
  let netSellBeforeTax = totalSell;
  if (taxPct > 0 && totalSell > 0) {
    if (taxInclusive) {
      netSellBeforeTax = core.round2(totalSell / (1 + taxPct / 100));
      taxAmt = core.round2(totalSell - netSellBeforeTax);
      grandTotal = totalSell;
    } else {
      netSellBeforeTax = totalSell;
      taxAmt = core.round2(totalSell * (taxPct / 100));
      grandTotal = core.round2(totalSell + taxAmt);
    }
  }
  const expectedProfit = core.round2(netSellBeforeTax - totalCost);
  const profitPct = netSellBeforeTax > 0 ? core.round2((expectedProfit / netSellBeforeTax) * 100) : 0;
  return { lines, totalCost, totalSell, netSellBeforeTax, taxPct, taxInclusive, taxAmt, grandTotal, expectedProfit, profitPct, costByGroup };
}

/* ============ حسابات عدّاد إيجار المعدات الذكي (للمدير فقط) ============ */
function rateUnitLabel(key) {
  return RATE_UNITS.find((r) => r.key === key)?.label || 'باليوم';
}

function calcRentalPeriodRent(qty, rate, rateUnit, startDate, endDate) {
  const q = Math.max(0, Number(qty || 0));
  const r = Math.max(0, Number(rate || 0));
  if (q <= 0 || r <= 0) return { days: 0, rent: 0 };
  if (rateUnit === 'lump') {
    const d = Math.max(1, (daysBetween(endDate, startDate) || 0) + 1);
    return { days: d, rent: core.round2(q * r) };
  }
  const rawDays = daysBetween(endDate, startDate);
  const days = Math.max(1, (rawDays !== null ? rawDays : 0) + 1);
  let rent = 0;
  if (rateUnit === 'daily') rent = core.round2(q * r * days);
  else if (rateUnit === 'weekly') rent = core.round2(q * (r / 7) * days);
  else if (rateUnit === 'monthly') rent = core.round2(q * (r / 30) * days);
  else rent = core.round2(q * r * days);
  return { days, rent };
}

export function calcEquipmentState(eq) {
  const today = core ? core.getLocalDateStr() : new Date().toISOString().slice(0, 10);
  const start = eq.startDate || today;
  const origQty = Math.max(1, Number(eq.qty || 1));
  const partials = Array.isArray(eq.partialReturns) ? eq.partialReturns : [];
  const returnedPartialQty = core.round2(partials.reduce((s, p) => s + Number(p.qty || 0), 0));
  const activeQty = eq.status === 'returned' ? 0 : Math.max(0, core.round2(origQty - returnedPartialQty));

  const partialRentTotal = core.round2(partials.reduce((s, p) => s + Number(p.agreedRent || 0), 0));
  const partialDamageTotal = core.round2(partials.reduce((s, p) => s + Number(p.damageFee || 0), 0));

  let activeDays = 0;
  let activeRent = 0;
  if (eq.status === 'returned') {
    const end = eq.returnDate || today;
    const calc = calcRentalPeriodRent(Math.max(0, origQty - returnedPartialQty), eq.rate, eq.rateUnit, start, end);
    activeDays = calc.days;
    // استخدام الرقم النهائي المتفق عليه إن تم تعديله يدوياً عند التسليم (لكسر الشهر)
    activeRent = eq.finalAgreedRent !== undefined && eq.finalAgreedRent !== null
      ? core.round2(Number(eq.finalAgreedRent || 0))
      : calc.rent;
  } else {
    const calc = calcRentalPeriodRent(activeQty, eq.rate, eq.rateUnit, start, today);
    activeDays = calc.days;
    activeRent = calc.rent;
  }

  const transportFee = Math.max(0, core.round2(Number(eq.transportFee || 0)));
  const finalDamageFee = Math.max(0, core.round2(Number(eq.finalDamageFee || 0)));
  const totalDamages = core.round2(partialDamageTotal + finalDamageFee);
  const totalRent = core.round2(partialRentTotal + activeRent);
  const totalCost = core.round2(totalRent + transportFee + totalDamages);

  const payments = Array.isArray(eq.payments) ? eq.payments : [];
  const paidTotal = core.round2(payments.reduce((s, p) => s + Number(p.amount || 0), 0));
  const balanceDue = core.round2(totalCost - paidTotal);

  return {
    origQty, activeQty, returnedPartialQty,
    activeDays, activeRent, partialRentTotal, totalRent,
    transportFee, totalDamages, totalCost,
    payments, paidTotal, balanceDue
  };
}

/* ============ دوال التصدير لـ erp-site.js والنسخة الاحتياطية ============ */
export function getProjectEquipmentCosts(pid) {
  if (!core || !core.isAdmin()) return 0;
  let sum = 0;
  rentalsList.filter((r) => r.projectId === pid).forEach((r) => {
    sum = core.round2(sum + calcEquipmentState(r).totalCost);
  });
  return sum;
}

export function getActiveEquipmentCount() {
  if (!core || !core.isAdmin()) return 0;
  return rentalsList.filter((r) => r.status !== 'returned').length;
}

export function getEquipmentAlerts() {
  if (!core || !core.isAdmin()) return [];
  const out = [];
  rentalsList.filter((r) => r.status !== 'returned').forEach((r) => {
    const st = calcEquipmentState(r);
    if (r.rateUnit === 'monthly') {
      const modDay = st.activeDays % 30;
      const daysToCycle = modDay === 0 ? 0 : (30 - modDay);
      if (st.activeDays >= 26 && daysToCycle <= 4) {
        out.push({
          lvl: daysToCycle <= 1 ? 'red' : 'amber',
          action: 'equipment',
          txt: `معدة مؤجّرة (${r.name} — ${projNameById(r.projectId)}): مرّ ${st.activeDays} يوم، وقاربت تجديد شهر جديد (متبقي ${daysToCycle} يوم) — المستحق حتى اليوم ${fmtMoneyPlain(st.totalCost)}.`
        });
      }
    } else if (r.rateUnit === 'daily' && st.activeDays >= 14) {
      out.push({
        lvl: 'amber',
        action: 'equipment',
        txt: `معدة بالإيجار اليومي (${r.name} — ${projNameById(r.projectId)}): بالموقع منذ ${st.activeDays} يوم (مستحق ${fmtMoneyPlain(st.totalCost)}) — تأكد إن كانت ما زالت مطلوبة.`
      });
    }
  });
  return out;
}

export function getBackupData() {
  return {
    tenders: tendersList,
    ...(core && core.isAdmin() ? { equipmentRentals: rentalsList } : {})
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

/* ============ موجه عرض الشاشات ============ */
export function renderView(viewName, opts = {}) {
  ui.activeView = viewName;
  document.body.classList.remove('erp-hide-fab');
  if (viewName === 'tenders') return renderTendersScreen();
  if (viewName === 'equipment') return renderEquipmentScreen();
  return renderTendersScreen();
}

/* ============================================================
   1) شاشة تسعير المناقصات والعروض (canAccessErp)
   ============================================================ */
function renderTendersScreen() {
  if (!core.canAccessErp()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 شاشة المناقصات للمدير والمحاسب المصرح له فقط.</p></div>';
  }
  if (ui.selectedTenderId && !tendersList.some((x) => x.id === ui.selectedTenderId)) ui.selectedTenderId = '';
  const sel = ui.selectedTenderId ? tendersList.find((x) => x.id === ui.selectedTenderId) : null;

  let detailHtml = '';
  if (sel) {
    const s = calcTenderSummary(sel);
    const stColor = sel.status === 'تمت الترسية' || sel.status === 'تم التحويل لمشروع' ? 'green'
      : (sel.status === 'لم يرسُ' ? 'red' : 'amber');

    detailHtml = `<div class="card" style="border:2px solid var(--primary);">
      <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        <div>
          <strong style="font-size:15px; color:var(--primary);">📋 ${core.esc(sel.title)}</strong>
          <span class="erp-chip ${stColor}">${core.esc(sel.status || 'مسودة')}</span>
          <div style="font-size:11.5px; color:var(--muted); margin-top:2px;">
            ${sel.client ? `العميل/الجهة: <strong>${core.esc(sel.client)}</strong>` : ''}${sel.location ? ' • ' + core.esc(sel.location) : ''}${sel.date ? ' • ' + core.esc(sel.date) : ''}
          </div>
        </div>
        <button type="button" class="sm secondary" data-et-opentender="">✕ إغلاق</button>
      </div>

      <div class="erp-sumbox" style="margin-top:0;">
        <div class="erp-sumline"><span>التكلفة المباشرة المقدّرة (شامل الهالك)</span><strong class="erp-neg">${fmtMoney(s.totalCost)}</strong></div>
        <div class="erp-sumline"><span>إجمالي سعر البيع (قبل الضريبة)</span><strong>${fmtMoney(s.netSellBeforeTax)}</strong></div>
        ${s.taxAmt > 0 ? `<div class="erp-sumline"><span>الضريبة (${fmtPct(s.taxPct)} — ${s.taxInclusive ? 'شامل' : 'مضافة'})</span><strong>${fmtMoney(s.taxAmt)}</strong></div>` : ''}
        <div class="erp-sumline"><span>إجمالي عرض السعر النهائي للعميل</span><strong style="color:var(--primary);">${fmtMoney(s.grandTotal)}</strong></div>
        <div class="erp-sumline total"><span>الربح المتوقع (${fmtPct(s.profitPct)})</span><strong class="${s.expectedProfit >= 0 ? 'erp-pos' : 'erp-neg'}">${fmtMoney(s.expectedProfit)}</strong></div>
      </div>

      <div class="erp-action-row">
        <button type="button" class="sm gold" data-et-modal="addTenderItem" data-id="${core.esc(sel.id)}">+ بند تسعير</button>
        <button type="button" class="sm" style="background:var(--primary); color:#fff;" data-et-tenderpdf="${core.esc(sel.id)}">📄 عرض سعر PDF</button>
        ${core.isAdmin() ? `<button type="button" class="sm green" data-et-modal="convertTender" data-id="${core.esc(sel.id)}">🚀 تحويل لمشروع</button>` : ''}
        <button type="button" class="sm secondary" data-et-modal="editTender" data-id="${core.esc(sel.id)}">✏️ بيانات العرض</button>
        ${core.isAdmin() ? `<button type="button" class="sm red" data-et-deltender="${core.esc(sel.id)}">حذف</button>` : ''}
      </div>

      ${sel.convertedProjectId ? `<div class="erp-alert green" style="margin-top:8px;"><span class="erp-alert-ic">✅</span><div>تم تحويل هذه المناقصة إلى مشروع فعلي: <strong>${core.esc(projNameById(sel.convertedProjectId))}</strong></div></div>` : ''}

      <hr class="erp-divider">
      <strong style="font-size:13px;">📐 بنود المقايسة والتسعير (${s.lines.length})</strong>
      ${s.lines.length ? s.lines.map((it) => {
        const c = it._calc;
        return `<div class="erp-stmt-item" style="margin-top:6px;">
          <div class="erp-stmt-item-head">
            <div class="erp-stmt-item-title">${core.esc(it.name)} <span class="erp-chip">${core.esc(it.unit)}</span> <span class="erp-chip brand">${core.esc(it.costGroup || 'خامات')}</span></div>
            <strong class="erp-pos">${fmtMoney(c.totalSell)}</strong>
          </div>
          <div class="erp-stmt-grid">
            <div class="erp-stmt-cell"><small>الكمية</small><strong>${fmtNum(c.qty)}</strong></div>
            <div class="erp-stmt-cell"><small>تكلفة + هالك ${fmtPct(c.wastePct)}</small><strong>${fmtMoney(c.effUnitCost)}</strong></div>
            <div class="erp-stmt-cell"><small>فئة البيع / ربح</small><strong>${fmtNum(c.sellPrice)} (${fmtPct(c.marginPct)})</strong></div>
          </div>
          <div class="erp-action-row" style="margin-top:5px;">
            <button type="button" class="sm secondary" data-et-modal="editTenderItem" data-id="${core.esc(sel.id)}" data-extra="${core.esc(it.id)}">✏️ تعديل البند</button>
            <button type="button" class="sm red" data-et-delti="${core.esc(it.id)}" data-tid="${core.esc(sel.id)}">×</button>
          </div>
        </div>`;
      }).join('') : '<p style="font-size:12px; color:var(--muted); text-align:center;">اضغط «+ بند تسعير» لبناء مقايسة المناقصة وحساب التكلفة والهالك وهامش الربح.</p>'}
    </div>`;
  }

  let openVal = 0, wonCnt = 0;
  tendersList.forEach((t) => {
    const sm = calcTenderSummary(t);
    if (t.status === 'تمت الترسية' || t.status === 'تم التحويل لمشروع') wonCnt++;
    if (t.status !== 'لم يرسُ') openVal = core.round2(openVal + sm.grandTotal);
  });

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">🎯 تسعير المناقصات وعروض الأسعار</div>
      <div class="hero-grid">
        <div class="hero-sub"><small>إجمالي العروض النشطة</small><strong style="color:#facc15;">${fmtMoney(openVal)}</strong></div>
        <div class="hero-sub"><small>مناقصات تمت ترسيتها</small><strong style="color:#34d399;">${wonCnt} من ${tendersList.length}</strong></div>
      </div>
    </div>

    ${detailHtml}

    <div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">📋 سجل المناقصات والعروض (${tendersList.length})</h3>
        <button type="button" class="sm gold" data-et-modal="addTender">+ مناقصة / عرض جديد</button>
      </div>
      ${tendersList.length ? tendersList.map((t) => {
        const sm = calcTenderSummary(t);
        const stCls = (t.status === 'تمت الترسية' || t.status === 'تم التحويل لمشروع') ? 'green' : (t.status === 'لم يرسُ' ? 'red' : 'amber');
        return `<div class="tx-item" style="cursor:pointer;" data-et-opentender="${core.esc(t.id)}">
          <div style="flex:1;">
            <strong>📋 ${core.esc(t.title)}</strong> <span class="erp-chip ${stCls}">${core.esc(t.status || 'مسودة')}</span><br>
            <small style="color:var(--muted);">${core.esc(t.client || 'عميل')} • ${core.esc(t.date || '')} • ربح متوقع: ${fmtPct(sm.profitPct)}</small>
          </div>
          <div style="text-align:left;">
            <strong>${fmtMoney(sm.grandTotal)}</strong><br>
            <small style="color:var(--primary);">فتح التسعير ◀</small>
          </div>
        </div>`;
      }).join('') : '<p style="color:var(--muted); text-align:center; font-size:13px;">اضغط «+ مناقصة / عرض جديد» لتسعير أول عرض سعر وإرساله PDF للعميل.</p>'}
    </div>
  </div>`;
}

/* ============================================================
   2) شاشة إيجار المعدات المؤجّرة (للمدير فقط — سرّي لك وحدك)
   ============================================================ */
function renderEquipmentScreen() {
  if (!core.isAdmin()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 شاشة إيجار المعدات سرّية للمدير فقط.</p></div>';
  }

  let activeCnt = 0, totalAccrued = 0, totalPaid = 0, totalBalance = 0;
  const enriched = rentalsList.map((r) => {
    const st = calcEquipmentState(r);
    if (r.status !== 'returned') activeCnt++;
    totalAccrued = core.round2(totalAccrued + st.totalCost);
    totalPaid = core.round2(totalPaid + st.paidTotal);
    totalBalance = core.round2(totalBalance + Math.max(0, st.balanceDue));
    return { r, st };
  });

  const activeProjs = core.getProjects().filter((p) => !p.archived);
  const filtered = enriched.filter(({ r }) => {
    if (ui.eqProjFilter && r.projectId !== ui.eqProjFilter) return false;
    if (ui.eqFilter === 'active') return r.status !== 'returned';
    if (ui.eqFilter === 'returned') return r.status === 'returned';
    return true;
  }).sort((a, b) => Number(a.r.status === 'returned') - Number(b.r.status === 'returned') || (b.r.startDate || '').localeCompare(a.r.startDate || ''));

  // تبويب تجميع حساب كل مؤجّر (لو واخد مارينا + سقالات من نفس الشخص)
  let bodyHtml = '';
  if (ui.eqFilter === 'owners') {
    const ownersMap = new Map();
    enriched.forEach(({ r, st }) => {
      const key = (r.ownerName || 'مؤجّر غير مسمى').trim();
      const cur = ownersMap.get(key) || { name: key, phone: r.ownerPhone || '', items: [], totalCost: 0, paid: 0, due: 0, activeCnt: 0 };
      if (!cur.phone && r.ownerPhone) cur.phone = r.ownerPhone;
      cur.items.push({ r, st });
      cur.totalCost = core.round2(cur.totalCost + st.totalCost);
      cur.paid = core.round2(cur.paid + st.paidTotal);
      cur.due = core.round2(cur.due + st.balanceDue);
      if (r.status !== 'returned') cur.activeCnt++;
      ownersMap.set(key, cur);
    });
    const owners = [...ownersMap.values()];
    bodyHtml = owners.length ? owners.map((o) => `<div class="erp-stmt-item">
      <div class="erp-stmt-item-head">
        <div>
          <div class="erp-stmt-item-title">🤝 ${core.esc(o.name)} ${o.activeCnt > 0 ? `<span class="erp-chip amber">${o.activeCnt} بالموقع</span>` : '<span class="erp-chip green">مُسلَّم</span>'}</div>
          ${o.phone ? `<div style="font-size:11.5px; color:var(--muted);">📞 ${core.esc(o.phone)}</div>` : ''}
        </div>
        <div style="text-align:left;">
          <strong class="${o.due > 0 ? 'erp-neg' : 'erp-pos'}">${fmtMoney(o.due)}</strong><br>
          <small style="color:var(--muted);">متبقي للمؤجّر</small>
        </div>
      </div>
      <div class="erp-sumbox" style="margin-top:4px;">
        <div class="erp-sumline"><span>إجمالي الإيجار والنقل (${o.items.length} معدة)</span><strong>${fmtMoney(o.totalCost)}</strong></div>
        <div class="erp-sumline"><span>إجمالي المدفوع له</span><strong class="erp-pos">− ${fmtMoney(o.paid)}</strong></div>
      </div>
      <div style="margin-top:6px; font-size:11.5px; color:var(--muted);">
        ${o.items.map(({ r, st }) => `• <strong>${core.esc(r.name)}</strong> (${core.esc(projNameById(r.projectId))}): ${fmtMoneyPlain(st.totalCost)} ${r.status === 'returned' ? '✅' : `⏳ (${st.activeDays} يوم)`}`).join('<br>')}
      </div>
    </div>`).join('') : '<p style="color:var(--muted); text-align:center; font-size:13px;">لا يوجد مؤجّرون مسجلون بعد.</p>';
  } else {
    bodyHtml = filtered.length ? filtered.map(({ r, st }) => {
      const isRet = r.status === 'returned';
      const statusChip = isRet
        ? `<span class="erp-chip green">✅ تم التسليم (${core.esc(r.returnDate || '')})</span>`
        : `<span class="erp-chip amber">⏳ بالموقع منذ ${st.activeDays} يوم</span>`;
      const partialsHtml = (r.partialReturns || []).length
        ? `<div style="font-size:11px; color:var(--primary); margin-top:4px;">↩️ تسليمات جزئية: ${(r.partialReturns || []).map((p) => `${fmtNum(p.qty)} في ${core.esc(p.returnDate)} (${fmtMoneyPlain(p.agreedRent)})`).join(' • ')}</div>`
        : '';
      return `<div class="erp-stmt-item">
        <div class="erp-stmt-item-head">
          <div>
            <div class="erp-stmt-item-title">
              🏗️ ${core.esc(r.name)}
              <span class="erp-chip brand">${core.esc(r.equipType || 'معدة')}</span>
              <span class="erp-chip">${core.esc(projNameById(r.projectId))}</span>
            </div>
            <div style="font-size:11.5px; color:var(--muted); margin-top:2px;">
              المؤجّر: <strong>${core.esc(r.ownerName || '—')}</strong>${r.ownerPhone ? ` (${core.esc(r.ownerPhone)})` : ''}
              ${r.siteResponsible ? ` • المسؤول بالموقع: ${core.esc(r.siteResponsible)}` : ''}
            </div>
            <div style="font-size:11.5px; color:var(--muted); margin-top:2px;">
              استلام: ${core.esc(r.startDate || '')} • العدد: <strong>${isRet ? fmtNum(st.origQty) : `${fmtNum(st.activeQty)} من ${fmtNum(st.origQty)}`}</strong> • السعر: <strong>${fmtMoneyPlain(r.rate)} ${rateUnitLabel(r.rateUnit)}</strong>
            </div>
          </div>
          <div style="text-align:left;">
            <strong style="font-size:14px;">${fmtMoney(st.totalCost)}</strong><br>${statusChip}
          </div>
        </div>

        <div class="erp-mini-grid cols3" style="margin-top:6px;">
          <div class="erp-mini-stat"><small>الإيجار حتى اليوم</small><strong>${fmtMoney(st.totalRent)}</strong></div>
          <div class="erp-mini-stat"><small>نقل / توالف</small><strong>${fmtMoney(core.round2(st.transportFee + st.totalDamages))}</strong></div>
          <div class="erp-mini-stat"><small>مدفوع / متبقي</small><strong style="color:${st.balanceDue > 0 ? 'var(--red)' : 'var(--green)'};">${fmtMoney(st.balanceDue)}</strong></div>
        </div>

        ${r.depositAmt > 0 || r.depositNote ? `<div style="font-size:11.5px; color:var(--orange); margin-top:5px;">🛡️ تأمين/أمانة لدى المؤجّر: ${r.depositAmt > 0 ? fmtMoneyPlain(r.depositAmt) : ''} ${core.esc(r.depositNote || '')}</div>` : ''}
        ${partialsHtml}
        ${st.payments.length ? `<div style="font-size:11px; color:var(--muted); margin-top:4px;">💸 الدفعات (${st.payments.length}): ${st.payments.slice(-3).map((p) => `${core.esc(p.date)}: ${fmtMoneyPlain(p.amount)}`).join(' • ')}</div>` : ''}

        <div class="erp-action-row">
          ${r.receiptId ? `<button type="button" class="sm secondary" onclick="viewReceipt('${core.esc(r.receiptId)}')">📷 وصل الاستلام</button>` : ''}
          <button type="button" class="sm green" data-et-modal="payEquip" data-id="${core.esc(r.id)}">💸 دفع دفعة</button>
          ${!isRet ? `<button type="button" class="sm gold" data-et-modal="returnEquip" data-id="${core.esc(r.id)}">↩️ إرجاع / تسليم</button>` : ''}
          ${!isRet ? `<button type="button" class="sm secondary" data-et-modal="transferEquip" data-id="${core.esc(r.id)}">🚚 نقل لمشروع</button>` : ''}
          <button type="button" class="sm secondary" data-et-modal="editEquip" data-id="${core.esc(r.id)}">✏️</button>
          <button type="button" class="sm red" data-et-deleq="${core.esc(r.id)}">حذف</button>
        </div>
      </div>`;
    }).join('') : '<p style="color:var(--muted); text-align:center; font-size:13px;">لا توجد معدات مؤجّرة في هذا التصنيف — اضغط «+ تأجير معدة» لتسجيل مارينا أو سقالات.</p>';
  }

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">🏗️ إيجار المعدات المؤجّرة (سرّي للمدير فقط)</div>
      <div class="hero-grid-3">
        <div class="hero-sub"><small>بالموقع الآن</small><strong style="color:#facc15;">${activeCnt} معدة</strong></div>
        <div class="hero-sub"><small>إجمالي المستحق</small><strong>${fmtMoney(totalAccrued)}</strong></div>
        <div class="hero-sub"><small>متبقي للمؤجّرين</small><strong style="color:#f87171;">${fmtMoney(totalBalance)}</strong></div>
      </div>
      <div style="font-size:11px; color:#cbd5e1; margin-top:6px;">يدخل الإيجار تلقائياً في بند «🏗️ معدات» بميزانية المشروع، ولا ينقص من الخزينة إلا عند ضغط «💸 دفع دفعة».</div>
    </div>

    <div class="card">
      <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">🏗️ سجل المعدات المؤجّرة</h3>
        <button type="button" class="sm gold" data-et-modal="addEquip">+ تأجير معدة جديدة</button>
      </div>

      <div class="erp-subtabs">
        <button type="button" class="erp-tab ${ui.eqFilter === 'active' ? 'active' : ''}" data-et-eqf="active">⏳ بالموقع الآن (${activeCnt})</button>
        <button type="button" class="erp-tab ${ui.eqFilter === 'owners' ? 'active' : ''}" data-et-eqf="owners">🤝 حساب كل مؤجّر</button>
        <button type="button" class="erp-tab ${ui.eqFilter === 'returned' ? 'active' : ''}" data-et-eqf="returned">✅ تم تسليمها</button>
        <button type="button" class="erp-tab ${ui.eqFilter === 'all' ? 'active' : ''}" data-et-eqf="all">الكل (${rentalsList.length})</button>
      </div>

      ${ui.eqFilter !== 'owners' ? `<select data-et-eqproj="1" style="margin-bottom:8px;">
        <option value="">كل المشاريع</option>
        ${activeProjs.map((p) => `<option value="${core.esc(p.id)}" ${ui.eqProjFilter === p.id ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('')}
      </select>` : ''}

      ${bodyHtml}
    </div>
  </div>`;
}

/* ============ النماذج المنبثقة (Modals) للمناقصات والمعدات ============ */
function openTendersModal(kind, id = '', extra = '') {
  const today = core.getLocalDateStr();
  const projs = core.getProjects().filter((p) => !p.archived);

  if (kind === 'addTender' || kind === 'editTender') {
    const t = kind === 'editTender' ? tendersList.find((x) => x.id === id) : null;
    openErpModal(t ? '✏️ تعديل بيانات المناقصة / العرض' : '🎯 إنشاء مناقصة أو عرض سعر جديد', `
      <form data-et-form="${t ? 'editTender' : 'addTender'}" data-id="${core.esc(t?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>اسم المناقصة / المشروع المقترح</label><input name="title" required value="${core.esc(t?.title || '')}" placeholder="مثلاً: ترميم ودهان واجهة برج المعادي"></div>
          <div class="erp-field"><label>اسم العميل / الجهة</label><input name="client" value="${core.esc(t?.client || '')}" placeholder="اتحاد ملاك / مستشفى / شركة..."></div>
          <div class="erp-field"><label>الموقع</label><input name="location" value="${core.esc(t?.location || '')}"></div>
          <div class="erp-field"><label>تاريخ العرض</label><input type="date" name="date" value="${core.esc(t?.date || today)}"></div>
          <div class="erp-field"><label>الحالة</label>
            <select name="status">${TENDER_STATUSES.map((st) => `<option value="${core.esc(st)}" ${(t?.status || 'مسودة') === st ? 'selected' : ''}>${core.esc(st)}</option>`).join('')}</select>
          </div>
          <div class="erp-field"><label>الضريبة % (0 للأهالي / 5 أو 14)</label><input type="number" name="taxPct" min="0" max="50" step="0.5" value="${t ? Number(t.taxPct || 0) : 0}"></div>
          <div class="erp-field"><label>الأسعار</label>
            <select name="taxInclusive">
              <option value="0" ${!t?.taxInclusive ? 'selected' : ''}>غير شاملة الضريبة</option>
              <option value="1" ${t?.taxInclusive ? 'selected' : ''}>شاملة الضريبة</option>
            </select>
          </div>
          <div class="erp-field full"><label>شروط وملاحظات عرض السعر (تظهر في PDF للعميل)</label><textarea name="notes" placeholder="مثلاً: مدة التنفيذ 45 يوماً • صلاحية العرض 15 يوماً • الدفع على مستخلصات">${core.esc(t?.notes || '')}</textarea></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ المناقصة</button>
      </form>`);
  } else if (kind === 'addTenderItem' || kind === 'editTenderItem') {
    const t = tendersList.find((x) => x.id === id);
    if (!t) return;
    const it = kind === 'editTenderItem' ? (t.items || []).find((x) => x.id === extra) : null;
    openErpModal(it ? '✏️ تعديل بند التسعير' : '+ إضافة بند لتسعير المناقصة', `
      <form data-et-form="${it ? 'editTenderItem' : 'addTenderItem'}" data-tid="${core.esc(t.id)}" data-iid="${core.esc(it?.id || '')}" id="etTiForm">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>وصف البند</label><input name="name" required value="${core.esc(it?.name || '')}" placeholder="مثلاً: دهان واجهات خارجية جوتن شيلد"></div>
          <div class="erp-field full"><label>الوحدة</label>${renderUnitPickerHtml('unit', it?.unit || 'م²', 'tiQtyAuto')}</div>
          <div class="erp-field"><label>الكمية</label><input type="number" id="etTiQty" name="qty" step="any" min="0.01" required value="${it ? it.qty : ''}" data-et-tilive="1"></div>
          <div class="erp-field"><label>بند الميزانية عند التحويل</label>
            <select name="costGroup">${COST_GROUPS.map((g) => `<option value="${core.esc(g)}" ${(it?.costGroup || 'خامات') === g ? 'selected' : ''}>${core.esc(g)}</option>`).join('')}</select>
          </div>
          <div class="erp-field"><label>تكلفة الوحدة المباشرة (جنيه)</label><input type="number" id="etTiCost" name="unitCost" step="any" min="0" required value="${it ? it.unitCost : ''}" data-et-tilive="1" placeholder="خامات + مصنعية"></div>
          <div class="erp-field"><label>نسبة الهالك %</label><input type="number" id="etTiWaste" name="wastePct" step="0.5" min="0" max="50" value="${it ? Number(it.wastePct || 0) : 5}" data-et-tilive="1"></div>
          <div class="erp-field"><label>هامش الربح المستهدف %</label><input type="number" id="etTiMargin" name="marginPct" step="0.5" min="0" max="500" value="${it ? Number(it.marginPct || 25) : 25}" data-et-tilive="margin"></div>
          <div class="erp-field"><label>سعر البيع للعميل (جنيه)</label><input type="number" id="etTiSell" name="sellPrice" step="any" min="0" required value="${it ? it.sellPrice : ''}" data-et-tilive="sell"></div>
        </div>
        <div id="etTiPreview" class="erp-sumbox"></div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ البند</button>
      </form>`);
    updateTenderItemPreview('margin');
  } else if (kind === 'convertTender') {
    if (!core.isAdmin()) { core.showToast('تحويل المناقصة لمشروع للمدير فقط', { error: true }); return; }
    const t = tendersList.find((x) => x.id === id);
    if (!t) return;
    const sm = calcTenderSummary(t);
    if (!sm.lines.length) { core.showToast('أضف بنود التسعير أولاً قبل التحويل لمشروع', { error: true }); return; }
    openErpModal(`🚀 تحويل «${t.title}» إلى مشروع فعلي`, `
      <form data-et-form="convertTender" data-tid="${core.esc(t.id)}">
        <div class="erp-info-strip">سيُنقَل <strong>${sm.lines.length} بند</strong> بأسعار البيع إلى المقايسة (إجمالي ${fmtMoneyPlain(sm.totalSell)}) + تُنقل التكلفة المقدّرة (${fmtMoneyPlain(sm.totalCost)}) تلقائياً إلى الميزانية التقديرية.</div>
        <div class="erp-fgrid" style="margin-top:8px;">
          <div class="erp-field full"><label>طريقة التحويل</label>
            <select name="targetMode" onchange="document.getElementById('etConvNewBox').classList.toggle('hidden', this.value!=='new'); document.getElementById('etConvExBox').classList.toggle('hidden', this.value!=='existing');">
              <option value="new" selected>✨ إنشاء مشروع جديد تلقائياً بضغطة واحدة (الأفضل)</option>
              <option value="existing" ${projs.length ? '' : 'disabled'}>🔗 ربط بمشروع موجود عندي بالفعل</option>
            </select>
          </div>
          <div id="etConvNewBox" class="erp-field full"><label>اسم المشروع الجديد</label><input name="newProjName" value="${core.esc(t.title)}" maxlength="95"></div>
          <div id="etConvExBox" class="erp-field full hidden"><label>اختر المشروع الموجود</label>
            <select name="existingPid">${projs.map((p) => `<option value="${core.esc(p.id)}">${core.esc(p.name)}</option>`).join('')}</select>
          </div>
        </div>
        <label class="erp-toggle-row">
          <span class="erp-toggle-txt">📊 نقل التكاليف المقدّرة إلى الميزانية التقديرية تلقائياً</span>
          <input type="checkbox" name="copyBudget" value="1" checked>
        </label>
        <button type="submit" class="green" style="margin-top:12px;">🚀 تنفيذ التحويل الآن</button>
      </form>`);
  } else if (kind === 'addEquip' || kind === 'editEquip') {
    if (!core.isAdmin()) return;
    const eq = kind === 'editEquip' ? rentalsList.find((x) => x.id === id) : null;
    openErpModal(eq ? '✏️ تعديل بيانات معدة مؤجّرة' : '🏗️ تسجيل معدة مؤجّرة جديدة (مارينا / سقالات / عدة)', `
      <form data-et-form="${eq ? 'editEquip' : 'addEquip'}" data-id="${core.esc(eq?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>نوع المعدة</label>${renderEquipTypePickerHtml('equipType', eq?.equipType || 'مارينا')}</div>
          <div class="erp-field full"><label>اسم / وصف المعدة</label><input name="name" required value="${core.esc(eq?.name || '')}" placeholder="مثلاً: مارينا كهرباء 6 متر أو شباك سقالة + ألواح"></div>
          <div class="erp-field"><label>المشروع</label>
            <select name="projectId" required>${projs.map((p) => `<option value="${core.esc(p.id)}" ${eq?.projectId === p.id ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('')}</select>
          </div>
          <div class="erp-field"><label>العدد / الكمية</label><input type="number" name="qty" min="1" step="any" required value="${eq ? eq.qty : 1}"></div>
          <div class="erp-field"><label>اسم المؤجّر (صاحب العدة)</label><input name="ownerName" required value="${core.esc(eq?.ownerName || '')}" placeholder="مثلاً: الحاج سيد للسقالات"></div>
          <div class="erp-field"><label>تليفون المؤجّر (اختياري)</label><input name="ownerPhone" value="${core.esc(eq?.ownerPhone || '')}" placeholder="01xxxxxxxxx"></div>
          <div class="erp-field"><label>نظام الإيجار</label>
            <select name="rateUnit">${RATE_UNITS.map((u) => `<option value="${u.key}" ${(eq?.rateUnit || 'monthly') === u.key ? 'selected' : ''}>${u.label}</option>`).join('')}</select>
          </div>
          <div class="erp-field"><label>السعر للوحدة الواحدة (جنيه)</label><input type="number" name="rate" min="0" step="any" required value="${eq ? eq.rate : ''}" placeholder="مثلاً: 9000 أو 15 للشباك"></div>
          <div class="erp-field"><label>تاريخ الاستلام الفعلي</label><input type="date" name="startDate" required value="${core.esc(eq?.startDate || today)}"></div>
          <div class="erp-field"><label>نقل وتركيب وفك (مرة واحدة — اختياري)</label><input type="number" name="transportFee" min="0" step="any" value="${eq ? Number(eq.transportFee || 0) : 0}"></div>
          <div class="erp-field"><label>المسؤول عنها بالموقع (اختياري)</label><input name="siteResponsible" value="${core.esc(eq?.siteResponsible || '')}" placeholder="اسم المهندس أو المشرف"></div>
          <div class="erp-field"><label>تأمين / وصل أمانة (اختياري)</label><input type="number" name="depositAmt" min="0" step="any" value="${eq ? Number(eq.depositAmt || 0) : 0}" placeholder="مبلغ التأمين إن وجد"></div>
          <div class="erp-field full"><label>ملاحظة التأمين أو حالة العدة</label><input name="depositNote" value="${core.esc(eq?.depositNote || '')}" placeholder="مثلاً: وصل أمانة / 50 شباك + 100 مقص"></div>
          <div class="erp-field full"><label>📷 صورة العدة أو وصل الاستلام (سرّية للمدير فقط)</label><input type="file" name="receiptFile" accept="image/*"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ ${eq ? 'حفظ التعديلات' : 'بدء عدّاد الإيجار'}</button>
      </form>`);
  } else if (kind === 'payEquip') {
    if (!core.isAdmin()) return;
    const eq = rentalsList.find((x) => x.id === id);
    if (!eq) return;
    const st = calcEquipmentState(eq);
    openErpModal(`💸 دفع دفعة للمؤجّر — ${eq.ownerName}`, `
      <form data-et-form="payEquip" data-id="${core.esc(eq.id)}">
        <div class="erp-info-strip">المعدة: <strong>${core.esc(eq.name)}</strong> • المستحق حتى اليوم: <strong>${fmtMoney(st.totalCost)}</strong> • المتبقي: <strong>${fmtMoney(st.balanceDue)}</strong>. ستُخصم الدفعة من الخزينة/البنك فقط (بدون تكرار المصروف على المشروع).</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>المبلغ المدفوع (جنيه)</label><input type="number" name="amount" min="1" step="any" required value="${st.balanceDue > 0 ? st.balanceDue : ''}"></div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="txDate" value="${today}" required></div>
          <div class="erp-field full"><label>الخزينة / البنك</label><select name="bankAccountId" required>${buildBankSelectOptions('', '')}</select></div>
          <div class="erp-field full"><label>ملاحظة</label><input name="note" value="دفعة إيجار ${core.esc(eq.name)} - ${core.esc(eq.ownerName)}" required></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تأكيد الدفع وخصم من الخزينة</button>
      </form>`);
  } else if (kind === 'returnEquip') {
    if (!core.isAdmin()) return;
    const eq = rentalsList.find((x) => x.id === id);
    if (!eq) return;
    const st = calcEquipmentState(eq);
    const canPartial = st.activeQty > 1;
    openErpModal(`↩️ إرجاع / تسليم — ${eq.name}`, `
      <form data-et-form="returnEquip" data-id="${core.esc(eq.id)}" id="etRetForm">
        <div class="erp-info-strip">الموجود بالموقع حالياً: <strong>${fmtNum(st.activeQty)}</strong> • استلام من ${core.esc(eq.startDate)} • السعر ${fmtMoneyPlain(eq.rate)} ${rateUnitLabel(eq.rateUnit)}. يمكنك تعديل <strong>إجمالي الإيجار النهائي يدوياً</strong> حسب اتفاقك مع المؤجّر في كسر الشهر.</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>نوع التسليم</label>
            <select name="returnMode" id="etRetMode" data-et-retlive="${core.esc(eq.id)}">
              <option value="full" selected>✅ تسليم كامل (${fmtNum(st.activeQty)}) وإيقاف العدّاد</option>
              ${canPartial ? `<option value="partial">📦 تسليم جزئي (مثلاً جزء من السقالات)</option>` : ''}
            </select>
          </div>
          <div class="erp-field"><label>تاريخ التسليم الفعلي</label><input type="date" name="returnDate" id="etRetDate" value="${today}" required data-et-retlive="${core.esc(eq.id)}"></div>
          <div class="erp-field hidden" id="etRetQtyBox"><label>الكمية المُرجَعة الآن (أقل من ${fmtNum(st.activeQty)})</label><input type="number" name="returnQty" id="etRetQty" min="1" max="${Math.max(1, st.activeQty - 1)}" step="any" value="1" data-et-retlive="${core.esc(eq.id)}"></div>
          <div class="erp-field"><label>إيجار هذه الفترة المتفق عليه (قابل للتعديل)</label><input type="number" name="agreedRent" id="etRetAgreed" min="0" step="any" required value="${st.activeRent}"></div>
          <div class="erp-field"><label>توالف / مفقودات وقت التسليم (اختياري)</label><input type="number" name="damageFee" min="0" step="any" value="0" placeholder="مثلاً: لوح مكسور أو قمطة"></div>
          <div class="erp-field full"><label>ملاحظة التسليم</label><input name="note" placeholder="مثلاً: تم التسليم بحالة جيدة وتم استرداد وصل الأمانة"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تأكيد التسليم وتثبيت الحساب</button>
      </form>`);
  } else if (kind === 'transferEquip') {
    if (!core.isAdmin()) return;
    const eq = rentalsList.find((x) => x.id === id);
    if (!eq) return;
    const otherProjs = projs.filter((p) => p.id !== eq.projectId);
    if (!otherProjs.length) { core.showToast('لا يوجد مشروع نشط آخر لنقل المعدة إليه', { error: true }); return; }
    const st = calcEquipmentState(eq);
    openErpModal(`🚚 نقل «${eq.name}» لمشروع آخر`, `
      <form data-et-form="transferEquip" data-id="${core.esc(eq.id)}">
        <div class="erp-info-strip">سيُغلق عدّاد مشروع <strong>${core.esc(projNameById(eq.projectId))}</strong> في تاريخ النقل (بتكلفة حتى الآن ${fmtMoneyPlain(st.activeRent)})، ويبدأ عدّاد جديد على المشروع الهدف بنفس السعر والكمية (${fmtNum(st.activeQty)}).</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field full"><label>المشروع الجديد</label>
            <select name="targetProjectId" required>${otherProjs.map((p) => `<option value="${core.esc(p.id)}">${core.esc(p.name)}</option>`).join('')}</select>
          </div>
          <div class="erp-field"><label>تاريخ النقل</label><input type="date" name="transferDate" value="${today}" required></div>
          <div class="erp-field"><label>إيجار الفترة السابقة للمشروع الأول</label><input type="number" name="prevAgreedRent" min="0" step="any" required value="${st.activeRent}"></div>
          <div class="erp-field full"><label>مصاريف نقل وفك وتركيب بالموقع الجديد (اختياري)</label><input type="number" name="newTransportFee" min="0" step="any" value="0"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">🚚 تأكيد النقل للمشروع الجديد</button>
      </form>`);
  }
}

function updateTenderItemPreview(trigger = 'margin') {
  const box = document.getElementById('etTiPreview');
  if (!box) return;
  const qty = Math.max(0, Number(document.getElementById('etTiQty')?.value || 0));
  const unitCost = Math.max(0, Number(document.getElementById('etTiCost')?.value || 0));
  const wastePct = Math.max(0, Number(document.getElementById('etTiWaste')?.value || 0));
  const marginEl = document.getElementById('etTiMargin');
  const sellEl = document.getElementById('etTiSell');
  const effUnitCost = core.round2(unitCost * (1 + wastePct / 100));

  if (trigger === 'sell') {
    const sellP = Math.max(0, Number(sellEl?.value || 0));
    if (effUnitCost > 0 && marginEl) {
      marginEl.value = core.round2(((sellP - effUnitCost) / effUnitCost) * 100);
    }
  } else {
    const mPct = Math.max(0, Number(marginEl?.value || 0));
    if (effUnitCost > 0 && sellEl) {
      sellEl.value = core.round2(effUnitCost * (1 + mPct / 100));
    }
  }
  const sellPrice = Math.max(0, Number(sellEl?.value || 0));
  const totalCost = core.round2(effUnitCost * qty);
  const totalSell = core.round2(sellPrice * qty);
  const profit = core.round2(totalSell - totalCost);
  box.innerHTML = `
    <div class="erp-sumline"><span>التكلفة الفعلية للوحدة (بعد الهالك)</span><strong>${fmtMoney(effUnitCost)}</strong></div>
    <div class="erp-sumline"><span>إجمالي التكلفة / إجمالي البيع</span><strong>${fmtMoney(totalCost)} / ${fmtMoney(totalSell)}</strong></div>
    <div class="erp-sumline total"><span>الربح المتوقع لهذا البند</span><strong class="${profit >= 0 ? 'erp-pos' : 'erp-neg'}">${fmtMoney(profit)}</strong></div>`;
}

/* ============ مشاركة عرض سعر PDF مباشر لواتساب (بأسعار البيع فقط — سرية التكلفة والهالك!) ============ */
async function shareTenderQuotationPdf(btn, tid) {
  const ec = window.ReviseErpContracts;
  if (!ec || !ec.shareHtmlAsPdf) return;
  const t = tendersList.find((x) => x.id === tid);
  if (!t) return;
  const sm = calcTenderSummary(t);
  const { header, footer } = ec.buildPdfHeaderFooter(core.getCompanySettings());

  const rowsHtml = sm.lines.map((it, idx) => `<tr>
    <td>${idx + 1}</td>
    <td class="pdf-note-cell">${core.esc(it.name)}</td>
    <td>${core.esc(it.unit)}</td>
    <td>${fmtNum(it._calc.qty)}</td>
    <td>${fmtNum(it._calc.sellPrice)}</td>
    <td><strong>${fmtNum(it._calc.totalSell)}</strong></td>
  </tr>`).join('');

  const html = `<div class="pdf-doc" dir="rtl">
    ${header}
    <h3 style="text-align:center; color:#1d4ed8; margin:6px 0;">عرض سعر مالي وفني — ${core.esc(t.title)}</h3>
    <p style="text-align:center; font-size:12px; color:#334155; margin:0 0 8px;">السادة / <strong>${core.esc(t.client || '—')}</strong>${t.location ? ' • ' + core.esc(t.location) : ''} • التاريخ: <strong>${core.esc(t.date || core.getLocalDateStr())}</strong></p>
    <table class="pdf-table">
      <thead><tr><th style="width:6%;">م</th><th style="width:44%;">بيان الأعمال</th><th style="width:11%;">الوحدة</th><th style="width:12%;">الكمية</th><th style="width:13%;">الفئة</th><th style="width:14%;">الإجمالي</th></tr></thead>
      <tbody>
        ${rowsHtml || '<tr><td colspan="6">لا توجد بنود</td></tr>'}
        <tr style="font-weight:bold; background:#f1f5f9;"><td colspan="5" style="text-align:right;">إجمالي قيمة الأعمال${sm.taxPct > 0 && !sm.taxInclusive ? ' (قبل الضريبة)' : ''}</td><td>${fmtMoneyPlain(sm.totalSell)}</td></tr>
        ${sm.taxAmt > 0 && !sm.taxInclusive ? `<tr><td colspan="5" style="text-align:right;">يُضاف: ضريبة (${fmtPct(sm.taxPct)})</td><td>${fmtMoneyPlain(sm.taxAmt)}</td></tr>` : ''}
        ${sm.taxAmt > 0 && sm.taxInclusive ? `<tr><td colspan="6" style="font-size:11px; color:#475569;">* الأسعار شاملة ضريبة ${fmtPct(sm.taxPct)}.</td></tr>` : ''}
        <tr style="font-weight:bold;"><td colspan="5" style="text-align:right;">الإجمالي النهائي لعرض السعر</td><td style="background:#dcfce7; color:#166534; font-size:13px;">${fmtMoneyPlain(sm.grandTotal)}</td></tr>
        <tr><td colspan="6" style="font-weight:bold; color:#1d4ed8;">${core.esc(core.tafqeet(sm.grandTotal))}</td></tr>
      </tbody>
    </table>
    ${t.notes ? `<div style="margin-top:10px; font-size:11.5px; line-height:1.6; color:#334155;"><strong>الشروط والملاحظات:</strong><br>${core.esc(t.notes).replace(/\n/g, '<br>')}</div>` : ''}
    ${footer}
  </div>`;

  await ec.shareHtmlAsPdf(btn, html, `عرض-سعر-${t.title}-${t.date || core.getLocalDateStr()}.pdf`, `عرض سعر - ${t.title}`);
}

/* ============ معالجة الأحداث والنماذج ============ */
function bindEvents() {
  document.addEventListener('click', async (e) => {
    if (!core || !core.canAccessErp()) return;

    const mod = e.target.closest('[data-et-modal]');
    if (mod) { openTendersModal(mod.dataset.etModal, mod.dataset.id || '', mod.dataset.extra || ''); return; }

    const pickU = e.target.closest('[data-et-pickunit]');
    if (pickU) {
      const uid = pickU.dataset.target;
      const val = pickU.dataset.etPickunit;
      const wrap = document.getElementById(`${uid}_wrap`);
      const inp = document.getElementById(`${uid}_inp`);
      if (wrap && inp) {
        wrap.querySelectorAll('.erp-unit-chip').forEach((b) => b.classList.remove('active'));
        pickU.classList.add('active');
        if (val === '__custom__') { inp.classList.remove('hidden'); inp.value = ''; inp.focus(); }
        else {
          inp.classList.add('hidden'); inp.value = val;
          if (val === 'مقطوعية' && pickU.dataset.onpick === 'tiQtyAuto') {
            const q = document.getElementById('etTiQty');
            if (q && !q.value) q.value = '1';
          }
        }
      }
      return;
    }

    const pickEq = e.target.closest('[data-et-pickeq]');
    if (pickEq) {
      const uid = pickEq.dataset.target;
      const val = pickEq.dataset.etPickeq;
      const wrap = document.getElementById(`${uid}_wrap`);
      const inp = document.getElementById(`${uid}_inp`);
      if (wrap && inp) {
        wrap.querySelectorAll('.erp-unit-chip').forEach((b) => b.classList.remove('active'));
        pickEq.classList.add('active');
        if (val === '__custom__') { inp.classList.remove('hidden'); inp.value = ''; inp.focus(); }
        else { inp.classList.add('hidden'); inp.value = val; }
      }
      return;
    }

    const opT = e.target.closest('[data-et-opentender]');
    if (opT) { ui.selectedTenderId = opT.dataset.etOpentender; core.refreshErpView(); return; }

    const eqF = e.target.closest('[data-et-eqf]');
    if (eqF) { ui.eqFilter = eqF.dataset.etEqf; core.refreshErpView(); return; }

    const tPdf = e.target.closest('[data-et-tenderpdf]');
    if (tPdf) { await shareTenderQuotationPdf(tPdf, tPdf.dataset.etTenderpdf); return; }

    const delT = e.target.closest('[data-et-deltender]');
    if (delT && core.isAdmin()) {
      if (!confirm('حذف هذه المناقصة نهائياً؟')) return;
      await core.withBusy(delT, '...', async () => {
        await core.fs.deleteDoc(core.fs.doc(core.db, 'tenders', delT.dataset.etDeltender));
        ui.selectedTenderId = '';
        core.showToast('تم حذف المناقصة');
      });
      return;
    }

    const delTi = e.target.closest('[data-et-delti]');
    if (delTi) {
      const t = tendersList.find((x) => x.id === delTi.dataset.tid);
      if (!t || !confirm('حذف هذا البند من المناقصة؟')) return;
      const items = (t.items || []).filter((x) => x.id !== delTi.dataset.etDelti);
      await core.withBusy(delTi, '...', async () => {
        await core.fs.updateDoc(core.fs.doc(core.db, 'tenders', t.id), { items, updatedAt: core.fs.serverTimestamp() });
        core.showToast('تم حذف البند');
      });
      return;
    }

    const delEq = e.target.closest('[data-et-deleq]');
    if (delEq && core.isAdmin()) {
      const eq = rentalsList.find((x) => x.id === delEq.dataset.etDeleq);
      if (!eq || !confirm('حذف سجل هذه المعدة المؤجّرة؟ (ستُحذف قيود دفعاتها من الخزينة أيضاً)')) return;
      await core.withBusy(delEq, '...', async () => {
        const { doc, writeBatch } = core.fs;
        const b = writeBatch(core.db);
        b.delete(doc(core.db, 'equipment_rentals', eq.id));
        (eq.payments || []).forEach((p) => {
          if (p.treasuryEntryId) b.delete(doc(core.db, 'treasury_entries', p.treasuryEntryId));
        });
        await b.commit();
        core.showToast('تم حذف سجل المعدة');
      });
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target.matches('[data-et-eqproj]')) {
      ui.eqProjFilter = e.target.value; core.refreshErpView();
    } else if (e.target.matches('[data-et-retlive]')) {
      const eq = rentalsList.find((x) => x.id === e.target.dataset.etRetlive);
      if (!eq) return;
      const st = calcEquipmentState(eq);
      const mode = document.getElementById('etRetMode')?.value || 'full';
      const rDate = document.getElementById('etRetDate')?.value || core.getLocalDateStr();
      const qBox = document.getElementById('etRetQtyBox');
      if (qBox) qBox.classList.toggle('hidden', mode !== 'partial');
      const qtyForCalc = mode === 'partial' ? Math.max(1, Math.min(st.activeQty - 1, Number(document.getElementById('etRetQty')?.value || 1))) : st.activeQty;
      const calc = calcRentalPeriodRent(qtyForCalc, eq.rate, eq.rateUnit, eq.startDate, rDate);
      const agInp = document.getElementById('etRetAgreed');
      if (agInp) agInp.value = calc.rent;
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target.matches('[data-et-tilive]')) {
      updateTenderItemPreview(e.target.dataset.etTilive);
    } else if (e.target.matches('[data-et-retlive]')) {
      const eq = rentalsList.find((x) => x.id === e.target.dataset.etRetlive);
      if (!eq) return;
      const st = calcEquipmentState(eq);
      const mode = document.getElementById('etRetMode')?.value || 'full';
      const rDate = document.getElementById('etRetDate')?.value || core.getLocalDateStr();
      const qtyForCalc = mode === 'partial' ? Math.max(1, Math.min(st.activeQty - 1, Number(document.getElementById('etRetQty')?.value || 1))) : st.activeQty;
      const calc = calcRentalPeriodRent(qtyForCalc, eq.rate, eq.rateUnit, eq.startDate, rDate);
      const agInp = document.getElementById('etRetAgreed');
      if (agInp) agInp.value = calc.rent;
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-et-form]');
    if (!form || !core || !core.canAccessErp()) return;
    e.preventDefault();
    const kind = form.dataset.etForm;
    const fd = new FormData(form);
    const btn = form.querySelector('button[type="submit"]');
    const { collection, doc, addDoc, updateDoc, writeBatch, serverTimestamp } = core.fs;

    await core.withBusy(btn, 'جاري الحفظ...', async () => {
      if (kind === 'addTender' || kind === 'editTender') {
        const payload = {
          title: String(fd.get('title') || '').trim(),
          client: String(fd.get('client') || '').trim(),
          location: String(fd.get('location') || '').trim(),
          date: String(fd.get('date') || core.getLocalDateStr()),
          status: String(fd.get('status') || 'مسودة'),
          taxPct: Math.max(0, Math.min(50, Number(fd.get('taxPct') || 0))),
          taxInclusive: fd.get('taxInclusive') === '1',
          notes: String(fd.get('notes') || '').trim(),
          updatedAt: serverTimestamp()
        };
        if (!payload.title) throw new Error('أدخل اسم المناقصة أو العرض');
        if (kind === 'editTender') {
          await updateDoc(doc(core.db, 'tenders', form.dataset.id), payload);
        } else {
          const ref = await addDoc(collection(core.db, 'tenders'), { ...payload, items: [], createdBy: core.getUser().uid, createdAt: serverTimestamp() });
          ui.selectedTenderId = ref.id;
        }
        closeErpModal();
        core.showToast('✅ تم حفظ المناقصة');
      } else if (kind === 'addTenderItem' || kind === 'editTenderItem') {
        const t = tendersList.find((x) => x.id === form.dataset.tid);
        if (!t) return;
        const unit = String(fd.get('unit') || 'م²').trim();
        const item = {
          id: form.dataset.iid || genId('ti'),
          name: String(fd.get('name') || '').trim(),
          unit,
          qty: core.round2(Number(fd.get('qty') || (isLumpSumUnit(unit) ? 1 : 0))),
          costGroup: String(fd.get('costGroup') || 'خامات'),
          unitCost: core.round2(Number(fd.get('unitCost') || 0)),
          wastePct: Math.max(0, core.round2(Number(fd.get('wastePct') || 0))),
          marginPct: core.round2(Number(fd.get('marginPct') || 0)),
          sellPrice: core.round2(Number(fd.get('sellPrice') || 0))
        };
        if (!item.name || item.qty <= 0) throw new Error('أدخل وصف البند وكميته');
        const items = kind === 'editTenderItem'
          ? (t.items || []).map((x) => x.id === item.id ? item : x)
          : [...(t.items || []), item];
        await updateDoc(doc(core.db, 'tenders', t.id), { items, updatedAt: serverTimestamp() });
        closeErpModal();
        core.showToast('✅ تم حفظ البند في التسعير');
      } else if (kind === 'convertTender') {
        if (!core.isAdmin()) throw new Error('تحويل المناقصة لمشروع للمدير فقط');
        const ec = window.ReviseErpContracts;
        if (!ec) throw new Error('وحدة العقود غير جاهزة');
        const t = tendersList.find((x) => x.id === form.dataset.tid);
        if (!t) return;
        const sm = calcTenderSummary(t);
        const targetMode = String(fd.get('targetMode') || 'new');
        const copyBudget = fd.get('copyBudget') === '1';

        let targetPid = '';
        if (targetMode === 'new') {
          const pName = String(fd.get('newProjName') || t.title || '').trim().slice(0, 95);
          if (!pName) throw new Error('أدخل اسم المشروع الجديد');
          const pRef = doc(collection(core.db, 'projects'));
          targetPid = pRef.id;
          // حقول مطابقة 100% لقائمة hasOnly في firestore.rules
          const projPayload = { name: pName, category: 'active', isFavorite: false, visible: true, archived: false, createdAt: serverTimestamp() };
          const b = writeBatch(core.db);
          b.set(pRef, projPayload);
          core.addAuditToBatch(b, 'create', 'projects', targetPid, null, projPayload, `تحويل مناقصة إلى مشروع: ${pName}`);
          await b.commit();
        } else {
          targetPid = String(fd.get('existingPid') || '');
          if (!targetPid) throw new Error('اختر المشروع');
        }

        const c = ec.getContract(targetPid);
        c.client = c.client || t.client || '';
        c.location = c.location || t.location || '';
        c.taxPct = Number(t.taxPct || c.taxPct || 0);
        c.taxInclusive = Boolean(t.taxInclusive);
        const newBoqItems = sm.lines.map((it) => ({
          id: genId('boq'),
          name: it.name,
          unit: it.unit,
          qty: it._calc.qty,
          price: it._calc.sellPrice
        }));
        c.boq = [...(c.boq || []), ...newBoqItems];
        if (copyBudget) {
          COST_GROUPS.forEach((g) => {
            c.budget[g] = core.round2(Number(c.budget[g] || 0) + Number(sm.costByGroup[g] || 0));
          });
        }
        await ec.saveContractDoc(targetPid, c, `نقل مقايسة وميزانية مناقصة (${t.title}) للمشروع`);
        await updateDoc(doc(core.db, 'tenders', t.id), {
          status: 'تم التحويل لمشروع',
          convertedProjectId: targetPid,
          updatedAt: serverTimestamp()
        });
        closeErpModal();
        core.showToast('🚀 تم تحويل المناقصة إلى مشروع فعلي ونقل المقايسة والميزانية بنجاح!');
        core.openErpView('contracts', { projectId: targetPid, subTab: 'boq' });
      } else if (kind === 'addEquip' || kind === 'editEquip') {
        if (!core.isAdmin()) throw new Error('شاشة إيجار المعدات للمدير فقط');
        const isEdit = kind === 'editEquip';
        const oldEq = isEdit ? rentalsList.find((x) => x.id === form.dataset.id) : null;
        const pid = String(fd.get('projectId') || '');
        const file = fd.get('receiptFile');
        let receiptId = oldEq?.receiptId || null;
        if (file && file.size > 0) {
          const imgData = await core.compressImage(file, 800, 470000);
          // adminOnly: true لحماية صور وصلات المعدات من رؤية المحاسب والمهندسين
          const rRef = await addDoc(collection(core.db, 'receipts'), {
            imageData: imgData,
            adminOnly: true,
            createdBy: core.getUser().uid,
            workerId: null,
            createdAt: serverTimestamp()
          });
          receiptId = rRef.id;
        }
        const payload = {
          equipType: String(fd.get('equipType') || 'مارينا').trim(),
          name: String(fd.get('name') || '').trim(),
          projectId: pid,
          projectName: projNameById(pid),
          qty: Math.max(1, core.round2(Number(fd.get('qty') || 1))),
          ownerName: String(fd.get('ownerName') || '').trim(),
          ownerPhone: String(fd.get('ownerPhone') || '').trim(),
          rateUnit: String(fd.get('rateUnit') || 'monthly'),
          rate: Math.max(0, core.round2(Number(fd.get('rate') || 0))),
          startDate: String(fd.get('startDate') || core.getLocalDateStr()),
          transportFee: Math.max(0, core.round2(Number(fd.get('transportFee') || 0))),
          siteResponsible: String(fd.get('siteResponsible') || '').trim(),
          depositAmt: Math.max(0, core.round2(Number(fd.get('depositAmt') || 0))),
          depositNote: String(fd.get('depositNote') || '').trim(),
          receiptId,
          updatedAt: serverTimestamp()
        };
        if (!payload.name || !payload.ownerName) throw new Error('أدخل اسم المعدة واسم المؤجّر');
        if (isEdit) {
          await updateDoc(doc(core.db, 'equipment_rentals', oldEq.id), payload);
        } else {
          await addDoc(collection(core.db, 'equipment_rentals'), {
            ...payload,
            status: 'active',
            partialReturns: [],
            payments: [],
            finalDamageFee: 0,
            createdBy: core.getUser().uid,
            createdAt: serverTimestamp()
          });
        }
        closeErpModal();
        core.showToast(isEdit ? '✅ تم تعديل بيانات المعدة' : '✅ تم تسجيل المعدة وبدأ عدّاد الإيجار');
      } else if (kind === 'payEquip') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const eq = rentalsList.find((x) => x.id === form.dataset.id);
        if (!eq) return;
        const amount = core.round2(Number(fd.get('amount') || 0));
        const txDate = String(fd.get('txDate') || core.getLocalDateStr());
        const bankAccountId = String(fd.get('bankAccountId') || '');
        const bankAccountName = getBankNameById(bankAccountId);
        const note = String(fd.get('note') || `دفعة إيجار ${eq.name}`).trim();
        if (!bankAccountId || amount <= 0) throw new Error('اختر الخزينة وأدخل مبلغاً أكبر من صفر');

        const tRef = doc(collection(core.db, 'treasury_entries'));
        const nextPays = [...(eq.payments || []), {
          id: genId('ep'), date: txDate, amount, bankAccountId, bankAccountName, treasuryEntryId: tRef.id, note
        }];
        const b = writeBatch(core.db);
        b.set(tRef, {
          kind: 'equipment_pay', direction: 'out',
          equipmentId: eq.id, projectId: eq.projectId || '', projectName: projNameById(eq.projectId),
          bankAccountId, bankAccountName, amount, txDate, note,
          createdBy: core.getUser().uid, createdByName: core.getUserName(), createdAt: serverTimestamp()
        });
        b.update(doc(core.db, 'equipment_rentals', eq.id), { payments: nextPays, updatedAt: serverTimestamp() });
        await b.commit();
        closeErpModal();
        core.showToast(`✅ تم دفع ${fmtMoneyPlain(amount)} للمؤجّر وخصمها من الخزينة`);
      } else if (kind === 'returnEquip') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const eq = rentalsList.find((x) => x.id === form.dataset.id);
        if (!eq) return;
        const st = calcEquipmentState(eq);
        const mode = String(fd.get('returnMode') || 'full');
        const returnDate = String(fd.get('returnDate') || core.getLocalDateStr());
        const agreedRent = Math.max(0, core.round2(Number(fd.get('agreedRent') || 0)));
        const damageFee = Math.max(0, core.round2(Number(fd.get('damageFee') || 0)));
        const note = String(fd.get('note') || '').trim();

        if (mode === 'partial' && st.activeQty > 1) {
          const rQty = core.round2(Number(fd.get('returnQty') || 0));
          if (rQty <= 0 || rQty >= st.activeQty) throw new Error(`أدخل كمية بين 1 و ${st.activeQty - 1}`);
          const dCalc = calcRentalPeriodRent(rQty, eq.rate, eq.rateUnit, eq.startDate, returnDate);
          const partialReturns = [...(eq.partialReturns || []), {
            id: genId('pr'), qty: rQty, returnDate, days: dCalc.days, agreedRent, damageFee, note
          }];
          await updateDoc(doc(core.db, 'equipment_rentals', eq.id), { partialReturns, updatedAt: serverTimestamp() });
          closeErpModal();
          core.showToast(`✅ تم تسليم ${fmtNum(rQty)} ويستمر العدّاد على ${fmtNum(st.activeQty - rQty)} فقط`);
        } else {
          await updateDoc(doc(core.db, 'equipment_rentals', eq.id), {
            status: 'returned',
            returnDate,
            finalAgreedRent: agreedRent,
            finalDamageFee: core.round2(Number(eq.finalDamageFee || 0) + damageFee),
            returnNote: note,
            updatedAt: serverTimestamp()
          });
          closeErpModal();
          core.showToast('✅ تم تسليم المعدة بالكامل وإيقاف عدّاد الإيجار');
        }
      } else if (kind === 'transferEquip') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const eq = rentalsList.find((x) => x.id === form.dataset.id);
        if (!eq) return;
        const st = calcEquipmentState(eq);
        const targetPid = String(fd.get('targetProjectId') || '');
        const transferDate = String(fd.get('transferDate') || core.getLocalDateStr());
        const prevAgreedRent = Math.max(0, core.round2(Number(fd.get('prevAgreedRent') || 0)));
        const newTransportFee = Math.max(0, core.round2(Number(fd.get('newTransportFee') || 0)));
        if (!targetPid || targetPid === eq.projectId) throw new Error('اختر مشروعاً آخر');

        const b = writeBatch(core.db);
        b.update(doc(core.db, 'equipment_rentals', eq.id), {
          status: 'returned',
          returnDate: transferDate,
          finalAgreedRent: prevAgreedRent,
          returnNote: `نُقلت إلى مشروع ${projNameById(targetPid)}`,
          updatedAt: serverTimestamp()
        });
        b.set(doc(collection(core.db, 'equipment_rentals')), {
          equipType: eq.equipType || 'مارينا',
          name: eq.name,
          projectId: targetPid,
          projectName: projNameById(targetPid),
          qty: st.activeQty,
          ownerName: eq.ownerName,
          ownerPhone: eq.ownerPhone || '',
          rateUnit: eq.rateUnit,
          rate: eq.rate,
          startDate: transferDate,
          transportFee: newTransportFee,
          siteResponsible: eq.siteResponsible || '',
          depositAmt: 0,
          depositNote: `منقولة من ${projNameById(eq.projectId)}`,
          receiptId: eq.receiptId || null,
          status: 'active',
          partialReturns: [],
          payments: [],
          finalDamageFee: 0,
          createdBy: core.getUser().uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        await b.commit();
        closeErpModal();
        core.showToast(`🚚 تم نقل المعدة إلى ${projNameById(targetPid)} بنجاح`);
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
    core.logClientError('erp-tenders', err);
    core.showToast(core.friendlyError(err), { error: true });
  };

  unsubs.push(onSnapshot(collection(core.db, 'tenders'), (snap) => {
    tendersList = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    core.onErpDataChanged();
  }, onErr));

  // سجل المعدات المؤجّرة سرّي للمدير فقط — لا يُفتح أبداً للمحاسب أو المهندس
  if (core.isAdmin()) {
    unsubs.push(onSnapshot(collection(core.db, 'equipment_rentals'), (snap) => {
      rentalsList = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      core.onErpDataChanged();
    }, onErr));
  }

  return api;
}

export function dispose() {
  unsubs.forEach((u) => { try { u && u(); } catch (e) {} });
  unsubs = [];
  initialized = false;
  tendersList = [];
  rentalsList = [];
}

const api = {
  init,
  dispose,
  renderView,
  calcEquipmentState,
  getProjectEquipmentCosts,
  getActiveEquipmentCount,
  getEquipmentAlerts,
  getBackupData
};

window.ReviseErpTenders = api;
export default api;

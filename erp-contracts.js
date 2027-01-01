// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// ============================================================
// Revise v15.1 — erp-contracts.js
// المقايسة (BOQ) + المستخلصات (مسودة/موثق) + PDF مباشر (حكومي/أهالي)
// + الأوامر التغييرية + العملاء وحجز الضمان + التأمينات والضمانات
// + الضرائب واستقطاعات أمر الدفع + الوحدات والمقطوعية (%)
// سري 100%: لا يُحمّل ولا يقرأ إلا للمدير أو المحاسب المسموح له (canAccessErp)
// ============================================================

export const COST_GROUPS = ['خامات', 'عمالة', 'مقاولين باطن', 'معدات', 'مصاريف موقع'];
export const UNIT_PRESETS = ['م²', 'م.ط', 'م³', 'مقطوعية', 'عدد', 'كجم', 'طن', 'نقطة', 'طقم', 'نقلة', 'يومية'];

export const GUARANTEE_TYPES = ['تأمين ابتدائي', 'تأمين نهائي', 'ضمان دفعة مقدمة'];
export const GUARANTEE_METHODS = [
  { key: 'cash', label: '💵 نقدي (يد بيد بوصل)' },
  { key: 'visa', label: '💳 فيزا / دفع حكومي' },
  { key: 'transfer', label: '🏦 تحويل بنكي' },
  { key: 'check', label: '🧾 شيك' },
  { key: 'lg', label: '🏛️ خطاب ضمان بنكي' }
];

let core = null;
let unsubs = [];
let initialized = false;
let contractsMap = new Map();
let statementsList = [];

const ui = {
  pid: null,
  subTab: 'over',
  stmtPid: null,
  stmtId: null,
  activeView: null
};

const fmtNum = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
};
const fmtMoney = (n) => `<span class="erp-amt">${fmtNum(n)} ج</span>`;
const fmtMoneyPlain = (n) => `${fmtNum(n)} ج`;
const fmtPct = (n) => `${(Math.round((Number(n) || 0) * 10) / 10).toLocaleString('en-US')}%`;
const genId = (pref = 'id') => `${pref}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export function isLumpSumUnit(unit) {
  return String(unit || '').trim() === 'مقطوعية';
}

function fmtQtyByUnit(qty, unit) {
  const q = Number(qty || 0);
  if (isLumpSumUnit(unit)) return fmtPct(q * 100);
  return fmtNum(q);
}

function daysUntil(iso) {
  if (!iso) return null;
  const today = core.getLocalDateStr();
  const a = new Date(iso + 'T00:00:00').getTime();
  const b = new Date(today + 'T00:00:00').getTime();
  if (!isFinite(a) || !isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}

function shiftYear(iso, years = 1) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  if (isNaN(d.getTime())) return '';
  d.setFullYear(d.getFullYear() + years);
  return core.getLocalDateStr(d);
}

function getBankAccountsSafe() {
  if (window.ReviseErpFinance && typeof window.ReviseErpFinance.getBankAccounts === 'function') {
    return window.ReviseErpFinance.getBankAccounts();
  }
  return [];
}

function buildBankOptionsHtml(selectedId = '', allowEmptyLabel = '— بدون ربط بخزينة/بنك —') {
  const banks = getBankAccountsSafe();
  if (!banks.length) {
    return `<option value="">${allowEmptyLabel} (أضف خزينة من شاشة البنوك)</option>`;
  }
  const primary = banks.find((b) => b.isDefault) || banks[0];
  const targetId = selectedId || primary?.id || '';
  return [
    allowEmptyLabel ? `<option value="">${allowEmptyLabel}</option>` : '',
    ...banks.map((b) => `<option value="${core.esc(b.id)}" ${b.id === targetId ? 'selected' : ''}>${b.type === 'bank' ? '🏦' : '💵'} ${core.esc(b.name)}${b.isDefault ? ' (الأساسية)' : ''}</option>`)
  ].join('');
}

function getBankNameById(bid) {
  if (!bid) return '';
  return getBankAccountsSafe().find((b) => b.id === bid)?.name || '';
}

function renderUnitPickerHtml(inputName, currentUnit = 'م²', onChangeExpr = '') {
  const cur = String(currentUnit || 'م²').trim() || 'م²';
  const isCustom = !UNIT_PRESETS.includes(cur);
  const uid = genId('up');
  const chips = UNIT_PRESETS.map((u) =>
    `<button type="button" class="erp-unit-chip ${cur === u ? 'active' : ''}" data-ec-pickunit="${core.esc(u)}" data-target="${uid}" data-onpick="${core.esc(onChangeExpr)}">${core.esc(u)}</button>`
  ).join('');
  return `
    <div id="${uid}_wrap">
      <div class="erp-unit-chips">
        ${chips}
        <button type="button" class="erp-unit-chip ${isCustom ? 'active' : ''}" data-ec-pickunit="__custom__" data-target="${uid}" data-onpick="${core.esc(onChangeExpr)}">✏️ أخرى</button>
      </div>
      <input type="text" id="${uid}_inp" name="${core.esc(inputName)}" value="${core.esc(cur)}" required placeholder="اكتب اسم الوحدة" class="${isCustom ? '' : 'hidden'}" style="margin-top:6px;">
    </div>`;
}

function defaultContract(pid) {
  const budget = {};
  COST_GROUPS.forEach((g) => { budget[g] = 0; });
  return {
    projectId: pid,
    client: '',
    location: '',
    status: 'جارٍ التنفيذ',
    startDate: core ? core.getLocalDateStr() : '',
    advancePct: 0,
    retentionPct: 0,
    strictQtyLock: false,
    taxPct: 0,
    taxInclusive: false,
    taxWithheldByClient: true,
    whtPct: 0,
    defaultPdfMode: 'official',
    boq: [],
    changeOrders: [],
    budget,
    phases: [
      { id: 'ph1', name: 'التجهيز والأساسات', planned: 0, actual: 0 },
      { id: 'ph2', name: 'الأعمال الرئيسية', planned: 0, actual: 0 },
      { id: 'ph3', name: 'التشطيبات', planned: 0, actual: 0 },
      { id: 'ph4', name: 'التسليم', planned: 0, actual: 0 }
    ],
    guarantees: [],
    handover: { initial: '', initialExpected: '', final: '', finalExpected: '', notes: [] },
    approvedSiteQtys: {}
  };
}

export function getContract(pid) {
  const base = defaultContract(pid);
  const saved = contractsMap.get(pid);
  if (!saved) return base;
  return {
    ...base,
    ...saved,
    strictQtyLock: Boolean(saved.strictQtyLock),
    taxPct: Number(saved.taxPct || 0),
    taxInclusive: Boolean(saved.taxInclusive),
    taxWithheldByClient: saved.taxWithheldByClient === undefined ? true : Boolean(saved.taxWithheldByClient),
    whtPct: Number(saved.whtPct || 0),
    defaultPdfMode: saved.defaultPdfMode === 'simple' ? 'simple' : 'official',
    budget: { ...base.budget, ...(saved.budget || {}) },
    handover: { ...base.handover, ...(saved.handover || {}), notes: Array.isArray(saved.handover?.notes) ? saved.handover.notes : [] },
    boq: Array.isArray(saved.boq) ? saved.boq : [],
    changeOrders: Array.isArray(saved.changeOrders) ? saved.changeOrders : [],
    phases: Array.isArray(saved.phases) && saved.phases.length ? saved.phases : base.phases,
    guarantees: Array.isArray(saved.guarantees) ? saved.guarantees : [],
    approvedSiteQtys: { ...(saved.approvedSiteQtys || {}) }
  };
}

export function getAllContractsMap() {
  return contractsMap;
}

export function getAllStatements() {
  return statementsList;
}

export function getEffectiveBoq(pid) {
  const c = getContract(pid);
  const map = new Map();
  c.boq.forEach((it) => {
    map.set(it.id, {
      id: it.id,
      name: it.name || '',
      unit: it.unit || 'مقطوعية',
      qty: Number(it.qty || 0),
      price: Number(it.price || 0),
      isNewFromCo: false,
      isDeductionItem: false
    });
  });
  c.changeOrders.forEach((co) => {
    (co.items || []).forEach((ci) => {
      if (ci.newItem && ci.newItem.id) {
        const sign = Number(ci.sign || 1) < 0 ? -1 : 1;
        const unitPrice = Math.abs(Number(ci.newItem.price || 0)) * sign;
        const deltaQ = Number(ci.delta ?? ci.newItem.qty ?? 0);
        const ex = map.get(ci.newItem.id);
        if (ex) {
          ex.qty = core.round2(ex.qty + deltaQ);
        } else {
          map.set(ci.newItem.id, {
            id: ci.newItem.id,
            name: ci.newItem.name || '',
            unit: ci.newItem.unit || 'مقطوعية',
            qty: core.round2(Math.abs(deltaQ)),
            price: unitPrice,
            isNewFromCo: true,
            isDeductionItem: sign < 0
          });
        }
      } else if (ci.boqId && map.has(ci.boqId)) {
        const it = map.get(ci.boqId);
        it.qty = core.round2(it.qty + Number(ci.delta || 0));
      }
    });
  });
  return [...map.values()];
}

export function getBaseContractValue(pid) {
  const c = getContract(pid);
  return core.round2(c.boq.reduce((s, it) => s + Number(it.qty || 0) * Number(it.price || 0), 0));
}

export function getChangeOrdersTotal(pid) {
  const c = getContract(pid);
  const baseMap = new Map(c.boq.map((b) => [b.id, b]));
  let total = 0;
  c.changeOrders.forEach((co) => {
    (co.items || []).forEach((ci) => {
      if (ci.newItem) {
        const sign = Number(ci.sign || 1) < 0 ? -1 : 1;
        const q = Math.abs(Number(ci.delta ?? ci.newItem.qty ?? 0));
        total += q * Math.abs(Number(ci.newItem.price || 0)) * sign;
        baseMap.set(ci.newItem.id, { ...ci.newItem, price: Math.abs(Number(ci.newItem.price || 0)) * sign });
      } else if (ci.boqId) {
        const it = baseMap.get(ci.boqId);
        total += Number(ci.delta || 0) * Number(it?.price || 0);
      }
    });
  });
  return core.round2(total);
}

export function getContractValue(pid) {
  return core.round2(getBaseContractValue(pid) + getChangeOrdersTotal(pid));
}

export function getProjectStatements(pid) {
  return statementsList
    .filter((s) => s.projectId === pid)
    .sort((a, b) => Number(a.no || 0) - Number(b.no || 0));
}

export function isStatementLocked(stmt) {
  return stmt && stmt.status === 'locked';
}

export function calcStatementRaw(pid, stmt) {
  const c = getContract(pid);
  const boq = getEffectiveBoq(pid);
  const qtys = stmt?.qtys || {};
  let gross = 0;
  const lines = boq.map((it) => {
    const exec = Number(qtys[it.id] || 0);
    const value = core.round2(exec * Number(it.price || 0));
    gross = core.round2(gross + value);
    const pct = it.qty > 0 ? (exec / it.qty) * 100 : 0;
    const isOver = it.qty > 0 && exec > it.qty + 0.0005;
    return { ...it, exec, value, pct, isOver };
  });
  const baseCv = getBaseContractValue(pid);
  const advTotal = core.round2(baseCv * (Number(c.advancePct || 0) / 100));
  const retention = core.round2(Math.max(0, gross) * (Number(c.retentionPct || 0) / 100));
  const advRec = advTotal > 0 ? core.round2(Math.min(Math.max(0, gross) * (Number(c.advancePct || 0) / 100), advTotal)) : 0;
  const netBeforeExtras = core.round2(gross - retention - advRec);
  const extras = Array.isArray(stmt?.extraDeductions) ? stmt.extraDeductions : [];
  const extraDeductionsTotal = core.round2(extras.reduce((s, x) => s + Math.max(0, Number(x.amount || 0)), 0));
  return { lines, gross, retention, advTotal, advRec, netBeforeExtras, extras, extraDeductionsTotal };
}

export function calcStatementDue(pid, stmt) {
  const c = getContract(pid);
  const raw = calcStatementRaw(pid, stmt);
  const allSt = getProjectStatements(pid);
  const prevList = allSt.filter((s) => Number(s.no || 0) < Number(stmt.no || 0));
  const prevStmt = prevList.length ? prevList[prevList.length - 1] : null;
  const prevRaw = prevStmt ? calcStatementRaw(pid, prevStmt) : null;
  const prevNetBeforeExtras = prevRaw ? prevRaw.netBeforeExtras : 0;
  const prevGross = prevRaw ? prevRaw.gross : 0;
  const prevRetention = prevRaw ? prevRaw.retention : 0;
  const prevAdvRec = prevRaw ? prevRaw.advRec : 0;

  const currentGrossDelta = core.round2(raw.gross - prevGross);
  const currentRetentionDelta = core.round2(raw.retention - prevRetention);
  const currentAdvRecDelta = core.round2(raw.advRec - prevAdvRec);
  const currentBeforeExtras = core.round2(raw.netBeforeExtras - prevNetBeforeExtras);

  // حساب الضرائب على الأعمال المستجدة فقط (لا التراكمي أبداً!)
  const taxPct = stmt?.taxPct !== undefined ? Number(stmt.taxPct || 0) : Number(c.taxPct || 0);
  const whtPct = stmt?.whtPct !== undefined ? Number(stmt.whtPct || 0) : Number(c.whtPct || 0);
  const taxInclusive = stmt?.taxInclusive !== undefined ? Boolean(stmt.taxInclusive) : Boolean(c.taxInclusive);
  const taxWithheldByClient = stmt?.taxWithheldByClient !== undefined ? Boolean(stmt.taxWithheldByClient) : Boolean(c.taxWithheldByClient);

  const positiveDelta = Math.max(0, currentGrossDelta);
  let taxableBase = positiveDelta;
  let vatAmt = 0;
  let vatClientImpact = 0; // الأثر الفعلي للضريبة على المبلغ الذي سيحوله العميل للبنك

  if (taxPct > 0 && positiveDelta > 0) {
    if (taxInclusive) {
      taxableBase = core.round2(positiveDelta / (1 + taxPct / 100));
      vatAmt = core.round2(positiveDelta - taxableBase);
      // السعر شامل الضريبة: لو العميل يخصمها ويورّدها مباشرةً تنقص من المبلغ المحوّل؛ ولو يحوّلها لنا فلا تتغير القيمة
      vatClientImpact = taxWithheldByClient ? -vatAmt : 0;
    } else {
      taxableBase = positiveDelta;
      vatAmt = core.round2(taxableBase * (taxPct / 100));
      // السعر غير شامل الضريبة: لو العميل يحوّلها لنا تزيد على المستخلص؛ ولو يورّدها مباشرةً لا تدخل البنك
      vatClientImpact = taxWithheldByClient ? 0 : vatAmt;
    }
  }

  const whtAmt = (whtPct > 0 && taxableBase > 0) ? core.round2(taxableBase * (whtPct / 100)) : 0;

  const dueNow = core.round2(currentBeforeExtras + vatClientImpact - whtAmt - raw.extraDeductionsTotal);

  const linesWithPrev = raw.lines.map((l) => {
    const prevExec = prevStmt ? Number(prevStmt.qtys?.[l.id] || 0) : 0;
    const deltaExec = core.round2(l.exec - prevExec);
    const deltaValue = core.round2(deltaExec * Number(l.price || 0));
    return { ...l, prevExec, deltaExec, deltaValue };
  });

  return {
    ...raw,
    lines: linesWithPrev,
    prevStmt,
    prevGross,
    currentGrossDelta,
    currentRetentionDelta,
    currentAdvRecDelta,
    prevNetBeforeExtras,
    currentBeforeExtras,
    taxPct,
    whtPct,
    taxInclusive,
    taxWithheldByClient,
    taxableBase,
    vatAmt,
    vatClientImpact,
    whtAmt,
    dueNow
  };
}

export function getGuaranteeAmount(pid, g) {
  if (g && g.amount !== undefined && g.amount !== null && g.amount !== '') {
    return core.round2(Number(g.amount || 0));
  }
  const cv = getContractValue(pid);
  return core.round2(cv * (Number(g?.pct || 0) / 100));
}

export function getProjectFinancials(pid) {
  const c = getContract(pid);
  const baseCv = getBaseContractValue(pid);
  const coTot = getChangeOrdersTotal(pid);
  const cv = core.round2(baseCv + coTot);
  const sts = getProjectStatements(pid);

  const lockedSts = sts.filter((s) => isStatementLocked(s));
  const draftSts = sts.filter((s) => !isStatementLocked(s));
  const lastLocked = lockedSts.length ? lockedSts[lockedSts.length - 1] : null;
  const lastAny = sts.length ? sts[sts.length - 1] : null;

  let certifiedNet = 0;
  let totalExtraDeductions = 0;
  let totalVatOutputClientPaid = 0;
  let totalVatOutputSelfPay = 0;
  let totalWhtCredit = 0;

  lockedSts.forEach((s) => {
    const d = calcStatementDue(pid, s);
    certifiedNet = core.round2(certifiedNet + d.dueNow);
    totalExtraDeductions = core.round2(totalExtraDeductions + d.extraDeductionsTotal);
    if (d.vatAmt > 0) {
      if (d.taxWithheldByClient) totalVatOutputClientPaid = core.round2(totalVatOutputClientPaid + d.vatAmt);
      else totalVatOutputSelfPay = core.round2(totalVatOutputSelfPay + d.vatAmt);
    }
    if (d.whtAmt > 0) totalWhtCredit = core.round2(totalWhtCredit + d.whtAmt);
  });

  // المسودات تحت المراجعة (منفصلة عن المستحق المعتمد)
  let draftPendingNet = 0;
  draftSts.forEach((s) => {
    const d = calcStatementDue(pid, s);
    draftPendingNet = core.round2(draftPendingNet + d.dueNow);
  });

  const lastLockedRaw = lastLocked
    ? calcStatementRaw(pid, lastLocked)
    : { gross: 0, retention: 0, advTotal: core.round2(baseCv * (Number(c.advancePct || 0) / 100)), advRec: 0, netBeforeExtras: 0 };
  const lastAnyRaw = lastAny ? calcStatementRaw(pid, lastAny) : lastLockedRaw;

  // المقبوضات الفعلية من دفتر v14 الحقيقي + استقطاعات أمر الدفع + فصل استرداد حجز الضمان
  const allIncomeTxs = core.getAllTxs().filter((t) => t.projectId === pid && core.isProjectCashIncome(t));
  const retentionReleaseTxs = allIncomeTxs.filter((t) => t.isRetentionRelease === true);
  const regularPaidTxs = allIncomeTxs.filter((t) => t.isRetentionRelease !== true);

  const paid = core.round2(regularPaidTxs.reduce((s, t) => s + Number(t.amount || 0), 0));
  const orderDedTotal = core.round2(regularPaidTxs.reduce((s, t) => s + Number(t.orderDeductionAmt || 0), 0));
  const orderDedExpTotal = core.round2(allIncomeTxs.reduce((s, t) => s + Number(t.orderDeductionExpAmt || 0), 0));
  const orderDedTaxTotal = core.round2(allIncomeTxs.reduce((s, t) => s + Number(t.orderDeductionTaxAmt || 0), 0));
  const clientSettled = core.round2(paid + orderDedTotal);

  const retentionReleased = core.round2(retentionReleaseTxs.reduce((s, t) => s + Number(t.amount || 0) + Number(t.orderDeductionAmt || 0), 0));
  const retentionTotal = lastLockedRaw.retention;
  const retentionRemain = core.round2(Math.max(0, retentionTotal - retentionReleased));

  const balance = core.round2(certifiedNet - clientSettled);

  // التكاليف الفعلية لحظياً (شاملة مصروفات دفتر v14 + الآجل + استقطاعات أمر الدفع النهائية + إيجار المعدات)
  let costs = 0;
  if (window.ReviseErpSite && typeof window.ReviseErpSite.computeProjectActualCosts === 'function') {
    costs = window.ReviseErpSite.computeProjectActualCosts(pid).total;
  } else {
    costs = core.round2(
      core.getAllTxs()
        .filter((t) => t.projectId === pid && core.isProjectCashExpense(t))
        .reduce((s, t) => s + Number(t.amount || 0), 0) + orderDedExpTotal
    );
  }
  const budget = core.round2(COST_GROUPS.reduce((s, g) => s + Number(c.budget[g] || 0), 0));
  const progress = cv > 0 ? (lastLockedRaw.gross / cv) * 100 : 0;
  const spentPct = budget > 0 ? (costs / budget) * 100 : 0;
  const margin = core.round2(lastLockedRaw.gross - costs);

  // الأعمال المعتمدة بالموقع ولم تُدرج في أي مستخلص بعد (لإظهارها في الميزانية وحماية بند المواسير المؤجّل)
  const effBoq = getEffectiveBoq(pid);
  let siteApprovedValue = 0;
  const unbilledItems = [];
  effBoq.forEach((it) => {
    const stmtQ = Number(lastAny?.qtys?.[it.id] || 0);
    const siteQ = Math.max(Number(c.approvedSiteQtys?.[it.id] || 0), stmtQ);
    siteApprovedValue = core.round2(siteApprovedValue + siteQ * Number(it.price || 0));
    if (siteQ > stmtQ + 0.0005) {
      const diff = core.round2(siteQ - stmtQ);
      unbilledItems.push({
        id: it.id,
        name: it.name,
        unit: it.unit,
        diff,
        val: core.round2(diff * Number(it.price || 0))
      });
    }
  });
  const unbilledApprovedValue = core.round2(unbilledItems.reduce((s, x) => s + x.val, 0));

  return {
    cv, baseCv, coTot,
    last: lastLocked,
    lastAny,
    lockedCount: lockedSts.length,
    draftCount: draftSts.length,
    gross: lastLockedRaw.gross,
    draftGross: lastAnyRaw.gross,
    retention: retentionRemain,
    retentionTotal,
    retentionReleased,
    advTotal: lastLockedRaw.advTotal,
    advRec: lastLockedRaw.advRec,
    advRemain: core.round2(Math.max(0, lastLockedRaw.advTotal - lastLockedRaw.advRec)),
    totalExtraDeductions,
    certifiedNet,
    draftPendingNet,
    paid,
    orderDedTotal,
    orderDedExpTotal,
    orderDedTaxTotal,
    clientSettled,
    paidTxs: allIncomeTxs,
    regularPaidTxs,
    balance,
    progress,
    costs,
    budget,
    spentPct,
    margin,
    siteApprovedValue,
    unbilledApprovedValue,
    unbilledItems,
    totalVatOutputClientPaid,
    totalVatOutputSelfPay,
    totalWhtCredit: core.round2(totalWhtCredit + orderDedTaxTotal)
  };
}

export function getRetentionSchedule(pid) {
  const c = getContract(pid);
  const f = getProjectFinancials(pid);
  if (f.retention <= 0) return [];
  const h = c.handover || {};
  if (Number(c.retentionPct || 0) <= 5) {
    return [{ label: 'يُرد كاملاً بعد الاستلام النهائي', date: h.final || h.finalExpected || '', amount: f.retention }];
  }
  const firstDate = h.initial || h.initialExpected || '';
  const secondDate = h.final || h.finalExpected || (firstDate ? shiftYear(firstDate, 1) : '');
  return [
    { label: 'النصف الأول — عند الاستلام الابتدائي', date: firstDate, amount: core.round2(f.retention / 2) },
    { label: 'النصف الثاني — بعد انتهاء سنة الضمان', date: secondDate, amount: core.round2(f.retention / 2) }
  ];
}

// مزامنة نسخة المقايسة للموقع (خالية 100% من أي أسعار بيع أو أرباح)
export function buildSiteBoqPayload(pid, contractOverride = null) {
  const c = contractOverride || getContract(pid);
  const map = new Map();
  (c.boq || []).forEach((it) => {
    map.set(it.id, { id: it.id, name: it.name || '', unit: it.unit || 'مقطوعية', contractQty: Number(it.qty || 0) });
  });
  (c.changeOrders || []).forEach((co) => {
    (co.items || []).forEach((ci) => {
      if (ci.newItem && ci.newItem.id) {
        const sign = Number(ci.sign || 1) < 0 ? -1 : 1;
        if (sign < 0) return; // بنود الخصم المالي لا تدخل ككميات موقع
        const ex = map.get(ci.newItem.id);
        const dq = Math.abs(Number(ci.delta ?? ci.newItem.qty ?? 0));
        if (ex) ex.contractQty = core.round2(ex.contractQty + dq);
        else map.set(ci.newItem.id, { id: ci.newItem.id, name: ci.newItem.name || '', unit: ci.newItem.unit || 'مقطوعية', contractQty: core.round2(dq) });
      } else if (ci.boqId && map.has(ci.boqId)) {
        const it = map.get(ci.boqId);
        it.contractQty = core.round2(it.contractQty + Number(ci.delta || 0));
      }
    });
  });

  const sts = getProjectStatements(pid);
  const lastQtys = sts.length ? (sts[sts.length - 1].qtys || {}) : {};
  const approvedQtys = c.approvedSiteQtys || {};

  const items = [...map.values()].map((it) => ({
    id: it.id,
    name: it.name,
    unit: it.unit,
    contractQty: it.contractQty,
    executedQty: core.round2(Math.max(Number(approvedQtys[it.id] || 0), Number(lastQtys[it.id] || 0)))
  }));

  return {
    projectId: pid,
    strictQtyLock: Boolean(c.strictQtyLock),
    items,
    updatedAt: core.fs.serverTimestamp()
  };
}

export async function saveContractDoc(pid, nextContract, auditSummary) {
  const { doc, writeBatch, serverTimestamp } = core.fs;
  const beforeObj = contractsMap.get(pid) || null;
  const cleanPayload = {
    projectId: pid,
    client: String(nextContract.client || '').trim(),
    location: String(nextContract.location || '').trim(),
    status: String(nextContract.status || 'جارٍ التنفيذ'),
    startDate: String(nextContract.startDate || ''),
    advancePct: Math.max(0, Math.min(90, Number(nextContract.advancePct || 0))),
    retentionPct: Math.max(0, Math.min(25, Number(nextContract.retentionPct || 0))),
    strictQtyLock: Boolean(nextContract.strictQtyLock),
    taxPct: Math.max(0, Math.min(50, Number(nextContract.taxPct || 0))),
    taxInclusive: Boolean(nextContract.taxInclusive),
    taxWithheldByClient: nextContract.taxWithheldByClient === undefined ? true : Boolean(nextContract.taxWithheldByClient),
    whtPct: Math.max(0, Math.min(25, Number(nextContract.whtPct || 0))),
    defaultPdfMode: nextContract.defaultPdfMode === 'simple' ? 'simple' : 'official',
    boq: Array.isArray(nextContract.boq) ? nextContract.boq : [],
    changeOrders: Array.isArray(nextContract.changeOrders) ? nextContract.changeOrders : [],
    budget: nextContract.budget || defaultContract(pid).budget,
    phases: Array.isArray(nextContract.phases) ? nextContract.phases : defaultContract(pid).phases,
    guarantees: Array.isArray(nextContract.guarantees) ? nextContract.guarantees : [],
    handover: nextContract.handover || defaultContract(pid).handover,
    approvedSiteQtys: nextContract.approvedSiteQtys || {},
    updatedBy: core.getUser().uid,
    updatedByName: core.getUserName(),
    updatedAt: serverTimestamp()
  };

  const batch = writeBatch(core.db);
  batch.set(doc(core.db, 'project_contracts', pid), cleanPayload);
  batch.set(doc(core.db, 'project_site_boq', pid), buildSiteBoqPayload(pid, cleanPayload));
  if (auditSummary && (core.isAdmin() || core.canAccessErp())) {
    core.addAuditToBatch(batch, beforeObj ? 'update' : 'create', 'project_contracts', pid, beforeObj, cleanPayload, auditSummary);
  }
  await batch.commit();
}

function getActiveProjectsList() {
  return core.getProjects().filter((p) => !p.archived);
}

function ensureSelectedPid(preferredPid = null) {
  const list = getActiveProjectsList();
  if (preferredPid && core.getProjects().some((p) => p.id === preferredPid)) {
    ui.pid = preferredPid;
    return ui.pid;
  }
  if (ui.pid && core.getProjects().some((p) => p.id === ui.pid)) return ui.pid;
  ui.pid = list[0]?.id || core.getProjects()[0]?.id || null;
  return ui.pid;
}

function projNameById(pid) {
  return core.getProjects().find((p) => p.id === pid)?.name || 'مشروع';
}

/* ============ أداة مشاركة/تحميل PDF المباشر (بدل الطباعة) — متاحة لكل ملفات v15.1 ============ */
export async function shareHtmlAsPdf(btn, html, fileName, title = 'مستند REVISE') {
  const runner = async () => {
    if (typeof window.html2pdf === 'undefined') {
      throw new Error('مكتبة الـ PDF غير جاهزة بعد — تأكد من الاتصال بالإنترنت مرة واحدة لحفظها أوفلاين');
    }
    const overlay = document.getElementById('pdfOverlay');
    const host = document.getElementById('pdfRenderHost');
    if (!overlay || !host) throw new Error('عنصر تجهيز الـ PDF غير موجود في الصفحة');
    const prevScrollY = window.scrollY;
    overlay.classList.remove('hidden');
    host.innerHTML = html;
    host.classList.remove('hidden');
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 90));

    const targetEl = host.firstElementChild;
    const safeName = String(fileName || 'revise-doc.pdf').replace(/[\\/:*?"<>|]+/g, '-');
    const opt = {
      margin: [8, 6, 8, 6],
      filename: safeName,
      image: { type: 'jpeg', quality: 0.94 },
      html2canvas: { scale: 2, useCORS: true, logging: false, x: 0, y: 0, scrollX: 0, scrollY: 0, width: 750, windowWidth: 750, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['css', 'legacy'] }
    };
    try {
      const pdfBlob = await window.html2pdf().set(opt).from(targetEl).outputPdf('blob');
      const pdfFile = new File([pdfBlob], safeName, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        try {
          await navigator.share({ files: [pdfFile], title });
          core.showToast('✅ تم تجهيز ومشاركة ملف الـ PDF');
          return;
        } catch (se) {
          if (se && se.name === 'AbortError') return;
        }
      }
      const url = URL.createObjectURL(pdfBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      core.showToast('✅ تم تحميل ملف الـ PDF على جهازك');
    } finally {
      host.classList.add('hidden');
      host.innerHTML = '';
      overlay.classList.add('hidden');
      window.scrollTo(0, prevScrollY);
    }
  };
  if (btn) return core.withBusy(btn, 'جاري تجهيز الـ PDF...', runner);
  return runner();
}

export function buildPdfHeaderFooter(s) {
  const safeImg = (src) => (src && src.startsWith('data:image/')) ? `<img src="${src}" onerror="this.remove()">` : '';
  const header = `<div class="pdf-header">
    <div><strong>${core.esc(s.nameAr || 'شركة ريفايس للمقاولات')}</strong><br><small>${core.esc(s.phone || '')}${s.email ? '<br>' + core.esc(s.email) : ''}</small></div>
    ${safeImg(s.logo)}
    <div style="text-align:left;"><strong>${core.esc(s.nameEn || 'Revise Contracting')}</strong><br><small>${core.esc(s.addressAr || '')}</small></div>
  </div>`;
  const legalTxt = String(s.invoiceFooter || '').trim();
  const legalHtml = legalTxt ? `<div class="pdf-legal-footer">${core.esc(legalTxt).replace(/\n/g, '<br>')}</div>` : '';
  const stampHtml = (s.showStamp || s.showSignature) ? `<div class="pdf-footer">
    ${s.showSignature ? `<div><small>التوقيع</small>${safeImg(s.signature) || '<br>________'}</div>` : ''}
    ${s.showStamp ? `<div><small>ختم الشركة</small>${safeImg(s.stamp) || '<br>________'}</div>` : ''}
  </div>` : '';
  return { header, footer: legalHtml + stampHtml };
}

/* ============ شاشات العقود والمستخلصات والعملاء والتأمينات ============ */
export function renderView(viewName, opts = {}) {
  if (!core.canAccessErp()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 هذه الشاشة مخصصة للمدير أو المحاسب الموثوق فقط.</p></div>';
  }
  ui.activeView = viewName;
  if (opts.projectId) ui.pid = opts.projectId;
  if (opts.subTab) ui.subTab = opts.subTab;

  // إخفاء زر (+) الأصفر العائم داخل شاشة المستخلصات حتى لا يغطي الأسعار على الموبايل
  const hideFab = viewName === 'statements' || (viewName === 'contracts' && ui.subTab === 'statements');
  document.body.classList.toggle('erp-hide-fab', hideFab);

  if (viewName === 'contracts') return renderContractHub();
  if (viewName === 'statements') return renderStatementsScreen();
  if (viewName === 'clients') return renderClientsScreen();
  if (viewName === 'guarantees') return renderGuaranteesScreen();
  return renderContractHub();
}

function renderContractHub() {
  const allProjs = core.getProjects();
  if (!allProjs.length) {
    return '<div class="card"><p style="color:var(--muted); text-align:center;">أضف مشروعاً من تبويب «📂 التصنيفات» أولاً لفتح ملف عقده ومقايسته.</p></div>';
  }
  const pid = ensureSelectedPid(ui.pid);
  const c = getContract(pid);
  const f = getProjectFinancials(pid);

  const projSelector = `
    <div class="card" style="padding:12px;">
      <div class="between" style="margin-bottom:6px;">
        <strong style="font-size:14px; color:var(--primary);">📑 ملف العقد والمقايسة</strong>
        <div class="row" style="gap:4px;">
          ${c.strictQtyLock ? '<span class="erp-chip red">🔒 قفل الكميات</span>' : ''}
          <span class="erp-chip brand">${core.esc(c.status)}</span>
        </div>
      </div>
      <select data-ec-action="selectProj">
        ${allProjs.map((p) => `<option value="${core.esc(p.id)}" ${p.id === pid ? 'selected' : ''}>${core.esc(p.name)}${p.archived ? ' (مؤرشف)' : ''}</option>`).join('')}
      </select>
      <div style="font-size:12px; color:var(--muted); margin-top:6px;">
        ${c.client ? `العميل: <strong>${core.esc(c.client)}</strong>` : 'لم يُحدد اسم العميل بعد'}
        ${c.location ? ` • ${core.esc(c.location)}` : ''}
        ${c.startDate ? ` • بدأ ${core.esc(c.startDate)}` : ''}
        ${c.taxPct > 0 ? ` • ضريبة ${fmtPct(c.taxPct)} (${c.taxInclusive ? 'شامل' : 'غير شامل'})` : ''}
      </div>
      <div class="hero-card" style="margin-top:10px; margin-bottom:0; padding:12px;">
        <div class="hero-grid" style="margin-top:0;">
          <div class="hero-sub"><small>قيمة العقد الحالية</small><strong style="color:#facc15;">${fmtMoney(f.cv)}</strong></div>
          <div class="hero-sub"><small>منفذ موثّق (${fmtPct(f.progress)})</small><strong style="color:#34d399;">${fmtMoney(f.gross)}</strong></div>
          <div class="hero-sub"><small>مستحق معتمد عند العميل</small><strong style="color:${f.balance > 0 ? '#fbbf24' : '#34d399'};">${fmtMoney(f.balance)}</strong></div>
          <div class="hero-sub"><small>حجز ضمان متبقي (${fmtPct(c.retentionPct)})</small><strong>${fmtMoney(f.retention)}</strong></div>
        </div>
        ${f.draftPendingNet !== 0 ? `<div style="margin-top:7px; font-size:11.5px; color:#93c5fd;">📝 تحت المراجعة (مسودات غير موثّقة): <strong>${fmtMoney(f.draftPendingNet)}</strong></div>` : ''}
        ${f.unbilledApprovedValue > 0 ? `<div style="margin-top:5px; font-size:11.5px; color:#fde047;">💡 أعمال منفّذة بالموقع لم تدخل في مستخلص بعد: <strong>${fmtMoney(f.unbilledApprovedValue)}</strong> (${f.unbilledItems.length} بند)</div>` : ''}
      </div>
    </div>`;

  const subTabs = [
    ['over', '📋 العقد والضرائب والتسليم'],
    ['boq', `📐 المقايسة (${getEffectiveBoq(pid).length})`],
    ['changes', `✏️ التغييرية (${c.changeOrders.length})`],
    ['statements', `🧾 المستخلصات (${getProjectStatements(pid).length})`],
    ['guarantees', `🛡️ التأمينات (${c.guarantees.length})`]
  ];
  const tabsBar = `<div class="erp-subtabs">${subTabs.map(([k, lbl]) =>
    `<button type="button" class="erp-tab ${ui.subTab === k ? 'active' : ''}" data-ec-subtab="${k}">${lbl}</button>`
  ).join('')}</div>`;

  let body = '';
  if (ui.subTab === 'over') body = renderSubOverview(pid, c, f);
  else if (ui.subTab === 'boq') body = renderSubBoq(pid, c, f);
  else if (ui.subTab === 'changes') body = renderSubChanges(pid, c);
  else if (ui.subTab === 'statements') body = renderProjectStatementsCard(pid);
  else if (ui.subTab === 'guarantees') body = renderProjectGuaranteesCard(pid, c);

  return `<div class="erp-shell">${projSelector}${tabsBar}${body}</div>`;
}

function renderSubOverview(pid, c, f) {
  const sched = getRetentionSchedule(pid);
  const h = c.handover || {};
  const phasesHtml = c.phases.map((ph) => {
    const lag = Number(ph.actual || 0) < Number(ph.planned || 0);
    return `<div style="margin-bottom:10px;">
      <div class="between" style="font-size:12.5px;">
        <strong>${core.esc(ph.name)}</strong>
        <div>
          <span style="color:var(--muted);">مخطط ${Number(ph.planned || 0)}%</span> •
          <strong>فعلي ${Number(ph.actual || 0)}%</strong>
          <span class="erp-chip ${lag ? 'amber' : 'green'}">${lag ? 'متأخر ' + (Number(ph.planned) - Number(ph.actual)) + '%' : 'في الموعد'}</span>
        </div>
      </div>
      <div class="erp-barwrap">
        <div class="erp-bar"><i class="${lag ? 'amber' : ''}" style="width:${Math.min(100, Number(ph.actual || 0))}%"></i></div>
        <div class="erp-barmark" style="inset-inline-start:${Math.min(100, Number(ph.planned || 0))}%"></div>
      </div>
    </div>`;
  }).join('');

  return `
    <div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">⚙️ شروط العقد والضرائب والكميات</h3>
        <button type="button" class="sm gold" data-ec-modal="editContract" data-pid="${core.esc(pid)}">✏️ تعديل البيانات</button>
      </div>
      <div class="erp-sumbox" style="margin-top:0;">
        <div class="erp-sumline"><span>قيمة العقد الأصلية</span><strong>${fmtMoney(f.baseCv)}</strong></div>
        <div class="erp-sumline"><span>الأوامر التغييرية</span><strong class="${f.coTot < 0 ? 'erp-neg' : 'erp-pos'}">${f.coTot >= 0 ? '+' : ''}${fmtMoney(f.coTot)}</strong></div>
        <div class="erp-sumline"><span>الدفعة المقدمة / حجز الضمان</span><strong>${fmtPct(c.advancePct)} / ${fmtPct(c.retentionPct)}</strong></div>
        <div class="erp-sumline"><span>نظام تجاوز كمية العقد</span><strong>${c.strictQtyLock ? '<span class="erp-chip red">🔒 مقفول على حد العقد</span>' : '<span class="erp-chip amber">⚠️ تحذير أحمر فقط</span>'}</strong></div>
        <div class="erp-sumline"><span>نموذج PDF الافتراضي</span><strong>${c.defaultPdfMode === 'simple' ? '🏠 مستجد مبسّط (أهالي)' : '🏛️ تراكمي رسمي (حكومة/شركات)'}</strong></div>
        <div class="erp-sumline"><span>ضريبة القيمة المضافة / الجدول</span><strong>${c.taxPct > 0 ? `${fmtPct(c.taxPct)} (${c.taxInclusive ? 'شامل' : 'غير شامل'} • ${c.taxWithheldByClient ? 'تورّدها الجهة' : 'تُحوّل لي'})` : '0% (بدون ضريبة)'}</strong></div>
        ${c.whtPct > 0 ? `<div class="erp-sumline"><span>ضريبة خصم من المنبع (تحت الحساب)</span><strong>${fmtPct(c.whtPct)}</strong></div>` : ''}
        <div class="erp-sumline total"><span>المقبوض فعلياً (من دفتر v14)</span><strong class="erp-pos">${fmtMoney(f.paid)}</strong></div>
      </div>
      <label class="erp-toggle-row">
        <span class="erp-toggle-txt">
          🔒 منع تجاوز كمية العقد في هذا المشروع
          <small>${c.strictQtyLock ? 'مفعّل: لن يُسمح بحفظ كمية أكبر من العقد في المستخلص' : 'مغلق (الأساسي): يسمح بالتجاوز مع إظهار تحذير أحمر فقط'}</small>
        </span>
        <input type="checkbox" ${c.strictQtyLock ? 'checked' : ''} data-ec-togglelock="${core.esc(pid)}">
      </label>
    </div>

    <div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">📊 مراحل التنفيذ (مخطط مقابل فعلي)</h3>
        <button type="button" class="sm secondary" data-ec-modal="editPhases" data-pid="${core.esc(pid)}">✏️ تحديث النسب</button>
      </div>
      ${phasesHtml}
      <small style="color:var(--muted);">العلامة الرأسية = المخطط، والشريط الملون = المنفذ فعلياً.</small>
    </div>

    <div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">🏁 التسليم ومواعيد رد حجز الضمان</h3>
        <button type="button" class="sm secondary" data-ec-modal="editHandover" data-pid="${core.esc(pid)}">✏️ تعديل المحضر</button>
      </div>
      <div class="erp-sumbox" style="margin-top:0;">
        <div class="erp-sumline"><span>الاستلام الابتدائي</span><strong>${h.initial ? core.esc(h.initial) + ' ✅' : (h.initialExpected ? 'متوقع ' + core.esc(h.initialExpected) : 'لم يُحدد')}</strong></div>
        <div class="erp-sumline"><span>الاستلام النهائي</span><strong>${h.final ? core.esc(h.final) + ' ✅' : (h.finalExpected ? 'متوقع ' + core.esc(h.finalExpected) : 'لم يُحدد')}</strong></div>
      </div>
      ${sched.length ? `<div style="margin-top:8px;"><strong style="font-size:12.5px; display:block; margin-bottom:4px;">مواعيد استرداد حجز الضمان المتبقي (${fmtMoney(f.retention)}):</strong>${sched.map((r) => `<div class="erp-sumline" style="font-size:12px;"><span>${core.esc(r.label)}</span><strong>${fmtMoney(r.amount)}${r.date ? ' • ' + core.esc(r.date) : ''}</strong></div>`).join('')}</div>` : ''}
      ${(f.retention > 0 && core.isAdmin()) ? `<button type="button" class="sm green" style="margin-top:8px;" data-ec-modal="releaseRet" data-pid="${core.esc(pid)}">✅ تسجيل استرداد حجز الضمان</button>` : ''}
      ${(h.notes && h.notes.length) ? `<div style="margin-top:8px;"><strong style="font-size:12.5px; color:var(--orange);">ملاحظات محضر الاستلام (${h.notes.length}):</strong>${h.notes.map((n) => `<div style="font-size:12px; color:var(--muted); margin-top:3px;">• ${core.esc(n)}</div>`).join('')}</div>` : ''}
    </div>`;
}

function renderSubBoq(pid, c, f) {
  const boq = getEffectiveBoq(pid);
  const lastQtys = f.lastAny?.qtys || {};
  const siteQtys = c.approvedSiteQtys || {};
  const rows = boq.map((it) => {
    const stmtQ = Number(lastQtys[it.id] || 0);
    const siteQ = Math.max(Number(siteQtys[it.id] || 0), stmtQ);
    const baseExists = c.boq.some((b) => b.id === it.id);
    const unbilledQ = core.round2(Math.max(0, siteQ - stmtQ));
    return `<tr>
      <td class="head" data-l="البند">${core.esc(it.name)} ${it.isNewFromCo ? `<span class="erp-chip ${it.isDeductionItem ? 'red' : 'brand'}">${it.isDeductionItem ? 'خصم تغييري' : 'أمر تغييري'}</span>` : ''}</td>
      <td data-l="الوحدة">${core.esc(it.unit)}</td>
      <td class="r" data-l="كمية العقد">${fmtNum(it.qty)}</td>
      <td class="r" data-l="سعر الوحدة">${fmtMoney(it.price)}</td>
      <td class="r" data-l="قيمة العقد"><strong>${fmtMoney(it.qty * it.price)}</strong></td>
      <td class="r" data-l="بالمستخلص / بالموقع">${fmtQtyByUnit(stmtQ, it.unit)} / <strong style="color:var(--primary);">${fmtQtyByUnit(siteQ, it.unit)}</strong>${unbilledQ > 0 ? `<br><small style="color:var(--orange);">مؤجّل: ${fmtQtyByUnit(unbilledQ, it.unit)}</small>` : ''}</td>
      <td data-l="إجراء">${baseExists ? `<button type="button" class="sm secondary" data-ec-modal="editBoq" data-pid="${core.esc(pid)}" data-bid="${core.esc(it.id)}">✏️</button> <button type="button" class="sm red" data-ec-delboq="${core.esc(it.id)}" data-pid="${core.esc(pid)}">×</button>` : '<small style="color:var(--muted);">من أمر تغييري</small>'}</td>
    </tr>`;
  }).join('');

  return `<div class="card">
    <div class="between" style="margin-bottom:6px; flex-wrap:wrap;">
      <h3 style="margin:0; font-size:14.5px;">📐 بنود المقايسة (BOQ)</h3>
      <button type="button" class="sm gold" data-ec-modal="addBoq" data-pid="${core.esc(pid)}">+ إضافة بند</button>
    </div>
    <small style="color:var(--muted); display:block; margin-bottom:6px;">تُزامَن أسماء البنود والكميات فقط (بدون أسعار البيع) تلقائياً لشاشة مهندس الموقع.</small>
    <div class="erp-tblwrap">
      <table class="erp-tbl">
        <thead><tr><th>البند</th><th>الوحدة</th><th class="r">كمية العقد</th><th class="r">السعر</th><th class="r">إجمالي العقد</th><th class="r">مستخلص / موقع</th><th>إجراء</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد بنود في المقايسة بعد — اضغط «+ إضافة بند».</td></tr>'}</tbody>
        <tfoot><tr><td colspan="4">إجمالي قيمة العقد (بعد التعديلات)</td><td class="r">${fmtMoney(f.cv)}</td><td colspan="2"></td></tr></tfoot>
      </table>
    </div>
  </div>`;
}

function renderSubChanges(pid, c) {
  const eff = getEffectiveBoq(pid);
  const effMap = new Map(eff.map((x) => [x.id, x]));
  const itemsHtml = c.changeOrders.map((co) => {
    let coVal = 0;
    const det = (co.items || []).map((ci) => {
      if (ci.newItem) {
        const sign = Number(ci.sign || 1) < 0 ? -1 : 1;
        const q = Math.abs(Number(ci.delta ?? ci.newItem.qty ?? 0));
        const p = Math.abs(Number(ci.newItem.price || 0));
        coVal += q * p * sign;
        return `${sign < 0 ? 'خصم / إلغاء' : 'بند مستحدث'}: ${core.esc(ci.newItem.name)} (${fmtNum(q)} ${core.esc(ci.newItem.unit)} × ${fmtMoney(p)})`;
      }
      const it = effMap.get(ci.boqId) || c.boq.find((b) => b.id === ci.boqId);
      coVal += Number(ci.delta || 0) * Number(it?.price || 0);
      return `${Number(ci.delta) >= 0 ? 'زيادة' : 'خصم'}: ${core.esc(it?.name || ci.boqId)} (${fmtNum(Math.abs(ci.delta))} ${core.esc(it?.unit || '')} × ${fmtMoney(it?.price || 0)})`;
    }).join('<br>');
    const bNote = Number(co.budgetDelta || 0) !== 0
      ? `<br><span style="color:var(--primary);">📊 تعديل الميزانية (${core.esc(co.budgetGroup || 'خامات')}): ${Number(co.budgetDelta) > 0 ? '+' : ''}${fmtMoney(co.budgetDelta)}</span>`
      : '';
    return `<div class="tx-item">
      <div style="flex:1;">
        <strong>أمر تغييري #${co.no}</strong> <span class="erp-chip">${core.esc(co.date || '')}</span><br>
        <div style="font-size:12.5px; margin-top:2px;">${core.esc(co.desc || '')}</div>
        <small style="color:var(--muted);">${det}${bNote}</small>
      </div>
      <div style="text-align:left;">
        <strong class="${coVal >= 0 ? 'amt-in' : 'amt-out'}">${coVal >= 0 ? '+' : '−'}${fmtMoney(Math.abs(coVal))}</strong>
        ${core.isAdmin() ? `<br><button type="button" class="sm secondary" style="margin-top:4px; color:var(--red);" data-ec-delco="${core.esc(co.id)}" data-pid="${core.esc(pid)}">حذف</button>` : ''}
      </div>
    </div>`;
  }).join('');

  return `<div class="card">
    <div class="between" style="margin-bottom:6px;">
      <h3 style="margin:0; font-size:14.5px;">✏️ الأوامر التغييرية</h3>
      <button type="button" class="sm gold" data-ec-modal="addCo" data-pid="${core.esc(pid)}">+ أمر تغييري جديد</button>
    </div>
    <small style="color:var(--muted); display:block; margin-bottom:8px;">أي زيادة أو خصم أو بند مستحدث يُحدّث قيمة العقد والمقايسة والميزانية والمستخلصات فوراً.</small>
    ${itemsHtml || '<p style="color:var(--muted); text-align:center;">لا توجد أوامر تغييرية لهذا المشروع.</p>'}
  </div>`;
}

function renderStatementsScreen() {
  const allProjs = core.getProjects();
  if (!allProjs.length) return '<div class="card"><p style="color:var(--muted); text-align:center;">لا توجد مشاريع بعد.</p></div>';
  const pid = ui.stmtPid && allProjs.some((p) => p.id === ui.stmtPid) ? ui.stmtPid : ensureSelectedPid(ui.pid);
  ui.stmtPid = pid;
  return `<div class="erp-shell">
    <div class="card" style="padding:12px;">
      <div class="between" style="margin-bottom:6px;">
        <strong style="color:var(--primary);">🧾 المستخلصات للعملاء</strong>
        <div class="row" style="gap:5px;">
          <button type="button" class="sm secondary" data-ec-stmtcsv="${core.esc(pid)}">📊 Excel</button>
          <button type="button" class="sm gold" data-ec-modal="newStmt" data-pid="${core.esc(pid)}">+ مستخلص جديد</button>
        </div>
      </div>
      <select data-ec-action="selectStmtProj">
        ${allProjs.map((p) => `<option value="${core.esc(p.id)}" ${p.id === pid ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('')}
      </select>
    </div>
    ${renderProjectStatementsCard(pid)}
  </div>`;
}

function renderProjectStatementsCard(pid) {
  const c = getContract(pid);
  const sts = getProjectStatements(pid);
  const f = getProjectFinancials(pid);

  if (!sts.length) {
    return `<div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">🧾 مستخلصات ${core.esc(projNameById(pid))}</h3>
        <button type="button" class="sm gold" data-ec-modal="newStmt" data-pid="${core.esc(pid)}">+ مستخلص رقم 1</button>
      </div>
      <p style="color:var(--muted); text-align:center; font-size:13px;">لا توجد مستخلصات لهذا المشروع بعد. يبدأ أي مستخلص «مسودة» لتعدّل عليه كما تشاء حتى توثّقه.</p>
    </div>`;
  }

  const activeSt = sts.find((s) => s.id === ui.stmtId) || sts[sts.length - 1];
  ui.stmtId = activeSt.id;
  const isLatest = activeSt.id === sts[sts.length - 1].id;
  const locked = isStatementLocked(activeSt);
  const d = calcStatementDue(pid, activeSt);

  const tabs = `<div class="erp-subtabs">${sts.map((s) => {
    const lk = isStatementLocked(s);
    return `<button type="button" class="erp-tab ${s.id === activeSt.id ? 'active' : ''}" data-ec-stmtid="${core.esc(s.id)}">${lk ? '🔒' : '📝'} #${s.no}</button>`;
  }).join('')}</div>`;

  // عرض البنود المُدرَجة فقط بشكل مضغوط واضح (يعرض أكثر من بند على شاشة الموبايل)
  const visibleLines = d.lines.filter((l) => l.exec > 0 || l.prevExec > 0);
  const itemsCards = visibleLines.map((l) => {
    const isLump = isLumpSumUnit(l.unit);
    return `<div class="erp-stmt-item ${l.isOver ? 'over' : ''}">
      <div class="erp-stmt-item-head">
        <div class="erp-stmt-item-title">
          ${core.esc(l.name)}
          <span class="erp-chip">${core.esc(l.unit)}</span>
          ${l.isOver ? '<span class="erp-chip red">⚠️ تجاوز العقد</span>' : ''}
        </div>
        <strong class="erp-pos" style="font-size:13.5px;">${fmtMoney(l.value)}</strong>
      </div>
      <div class="erp-stmt-grid">
        <div class="erp-stmt-cell"><small>العقد / الفئة</small><strong>${fmtNum(l.qty)} × ${fmtNum(l.price)}</strong></div>
        <div class="erp-stmt-cell"><small>سابق / مستجد</small><strong>${fmtQtyByUnit(l.prevExec, l.unit)} / <span style="color:var(--primary);">+${fmtQtyByUnit(l.deltaExec, l.unit)}</span></strong></div>
        <div class="erp-stmt-cell"><small>التراكمي / إنجاز</small><strong>${isLump ? fmtPct(l.exec * 100) : `${fmtNum(l.exec)} (${fmtPct(l.pct)})`}</strong></div>
      </div>
    </div>`;
  }).join('');

  const extraLines = d.extras.map((ex) =>
    `<div class="erp-sumline"><span>يُخصم: ${core.esc(ex.label || 'استقطاع إضافي')}</span><strong class="erp-neg">− ${fmtMoney(ex.amount)}</strong></div>`
  ).join('');

  const taxLinesHtml = (() => {
    let h = '';
    if (d.vatAmt > 0) {
      if (d.taxInclusive && d.taxWithheldByClient) {
        h += `<div class="erp-sumline"><span>يُخصم: ضريبة ${fmtPct(d.taxPct)} (شامل — تورّدها الجهة مباشرة)</span><strong class="erp-neg">− ${fmtMoney(d.vatAmt)}</strong></div>`;
      } else if (!d.taxInclusive && !d.taxWithheldByClient) {
        h += `<div class="erp-sumline"><span>يُضاف: ضريبة ${fmtPct(d.taxPct)} (تُحوَّل وتورّدها الشركة)</span><strong class="erp-pos">+ ${fmtMoney(d.vatAmt)}</strong></div>`;
      } else if (!d.taxInclusive && d.taxWithheldByClient) {
        h += `<div class="erp-sumline"><span>ضريبة ${fmtPct(d.taxPct)} (تورّدها الجهة للضرائب — لا تدخل البنك)</span><strong style="color:var(--muted);">${fmtMoney(d.vatAmt)}</strong></div>`;
      } else {
        h += `<div class="erp-sumline"><span>مشمول ضريبة ${fmtPct(d.taxPct)} (تُحوَّل مع الدفعة للتوريد)</span><strong style="color:var(--muted);">${fmtMoney(d.vatAmt)}</strong></div>`;
      }
    }
    if (d.whtAmt > 0) {
      h += `<div class="erp-sumline"><span>يُخصم: ضريبة خصم من المنبع (${fmtPct(d.whtPct)})</span><strong class="erp-neg">− ${fmtMoney(d.whtAmt)}</strong></div>`;
    }
    return h;
  })();

  const statusBanner = locked
    ? `<div class="erp-alert green" style="margin-bottom:8px;"><span class="erp-alert-ic">🔒</span><div><strong>مستخلص موثّق رسمياً</strong> — دخل ضمن «مستحق معتمد» وملف الضرائب.${activeSt.lockedAtDate ? ` (${core.esc(activeSt.lockedAtDate)})` : ''}</div></div>`
    : `<div class="erp-alert amber" style="margin-bottom:8px;"><span class="erp-alert-ic">📝</span><div><strong>مسودة (تحت المراجعة)</strong> — يمكنك التعديل وإرسال PDF للاستشاري/المالك بحرية. لن يدخل في المستحق المعتمد إلا بعد ضغط <strong>«🔒 توثيق»</strong>.</div></div>`;

  const unbilledBanner = f.unbilledItems.length
    ? `<div class="erp-info-strip">💡 <strong>أعمال منفّذة بالموقع لم تدخل في مستخلص بعد (${fmtMoney(f.unbilledApprovedValue)}):</strong> ${f.unbilledItems.slice(0, 4).map((x) => `${core.esc(x.name)} (${fmtQtyByUnit(x.diff, x.unit)})`).join(' • ')}</div>`
    : '';

  return `${tabs}<div class="card">
    <div class="between" style="flex-wrap:wrap; gap:6px; margin-bottom:8px;">
      <div>
        <h3 style="margin:0; font-size:14.5px;">مستخلص رقم ${activeSt.no} — ${core.esc(projNameById(pid))}</h3>
        <small style="color:var(--muted);">التاريخ: ${core.esc(activeSt.date || '')} • ضمان ${fmtPct(c.retentionPct)} • مقدم ${fmtPct(c.advancePct)}</small>
      </div>
      <span class="erp-chip ${locked ? 'green' : 'amber'}">${locked ? '🔒 موثّق' : '📝 مسودة'}</span>
    </div>

    ${statusBanner}

    <div class="erp-action-row" style="margin-top:0; margin-bottom:10px;">
      ${!locked ? `<button type="button" class="sm gold" data-ec-modal="editStmt" data-pid="${core.esc(pid)}" data-bid="${core.esc(activeSt.id)}">✏️ تعديل</button>` : ''}
      ${(!locked && core.isAdmin()) ? `<button type="button" class="sm green" data-ec-lockstmt="${core.esc(activeSt.id)}" data-pid="${core.esc(pid)}">🔒 توثيق المستخلص</button>` : ''}
      ${(locked && isLatest && core.isAdmin()) ? `<button type="button" class="sm secondary" data-ec-unlockstmt="${core.esc(activeSt.id)}" data-pid="${core.esc(pid)}">🔓 فك التوثيق</button>` : ''}
      <button type="button" class="sm" style="background:var(--primary); color:#fff;" data-ec-modal="pdfStmt" data-pid="${core.esc(pid)}" data-bid="${core.esc(activeSt.id)}">📄 مشاركة PDF</button>
      <button type="button" class="sm green" data-ec-stmtwa="${core.esc(activeSt.id)}" data-pid="${core.esc(pid)}">💬 واتساب</button>
      <button type="button" class="sm secondary" data-ec-modal="newStmt" data-pid="${core.esc(pid)}">+ جديد</button>
      ${core.isAdmin() ? `<button type="button" class="sm red" data-ec-delstmt="${core.esc(activeSt.id)}" data-pid="${core.esc(pid)}">حذف</button>` : ''}
    </div>

    ${activeSt.note ? `<div style="font-size:12px; color:var(--muted); margin-bottom:8px;">📝 ${core.esc(activeSt.note)}</div>` : ''}

    ${itemsCards || '<p style="text-align:center; color:var(--muted); font-size:13px;">لم تُدرَج بنود بكميات في هذا المستخلص بعد — اضغط «✏️ تعديل» لاختيار البنود.</p>'}

    <div class="erp-sumbox">
      <div class="erp-sumline"><span>إجمالي الأعمال التراكمي</span><strong>${fmtMoney(d.gross)}</strong></div>
      <div class="erp-sumline"><span>الأعمال المستجدة في هذا المستخلص فقط</span><strong style="color:var(--primary);">${fmtMoney(d.currentGrossDelta)}</strong></div>
      ${d.retention > 0 ? `<div class="erp-sumline"><span>يُخصم: حجز الضمان التراكمي (${fmtPct(c.retentionPct)})</span><strong class="erp-neg">− ${fmtMoney(d.retention)}</strong></div>` : ''}
      ${d.advRec > 0 ? `<div class="erp-sumline"><span>يُخصم: استرداد الدفعة المقدمة (${fmtPct(c.advancePct)})</span><strong class="erp-neg">− ${fmtMoney(d.advRec)}</strong></div>` : ''}
      ${d.prevNetBeforeExtras > 0 ? `<div class="erp-sumline"><span>يُخصم: صافي المعتمد بالمستخلصات السابقة</span><strong class="erp-neg">− ${fmtMoney(d.prevNetBeforeExtras)}</strong></div>` : ''}
      ${taxLinesHtml}
      ${extraLines}
      <div class="erp-sumline total"><span>صافي المستحق في مستخلص #${activeSt.no}</span><strong class="${d.dueNow >= 0 ? 'erp-pos' : 'erp-neg'}">${fmtMoney(d.dueNow)}</strong></div>
      <div style="font-size:11.5px; color:var(--primary); font-weight:700;">${core.esc(core.tafqeet(d.dueNow))}</div>
    </div>
    ${unbilledBanner}
  </div>`;
}

function renderClientsScreen() {
  const projs = core.getProjects().filter((p) => !p.archived || contractsMap.has(p.id));
  if (!projs.length) return '<div class="card"><p style="color:var(--muted); text-align:center;">لا توجد مشاريع بعد.</p></div>';

  let totBalance = 0, totDraft = 0, totRet = 0, totPaid = 0;
  const cards = projs.map((p) => {
    const c = getContract(p.id);
    const f = getProjectFinancials(p.id);
    if (f.cv <= 0 && f.paid <= 0 && !c.client) return '';
    totBalance = core.round2(totBalance + Math.max(0, f.balance));
    totDraft = core.round2(totDraft + Math.max(0, f.draftPendingNet));
    totRet = core.round2(totRet + f.retention);
    totPaid = core.round2(totPaid + f.paid);
    const sched = getRetentionSchedule(p.id);

    return `<div class="card">
      <div class="between" style="flex-wrap:wrap; gap:6px;">
        <div>
          <strong>🤝 ${core.esc(c.client || 'عميل غير مسمى')}</strong> <span class="erp-chip brand">${core.esc(p.name)}</span>
        </div>
        <div class="row" style="gap:5px;">
          <button type="button" class="sm secondary" data-ec-openproj="${core.esc(p.id)}">ملف العقد</button>
          ${core.isAdmin() ? `<button type="button" class="sm green" data-ec-modal="clientPay" data-pid="${core.esc(p.id)}">+ دفعة مستلمة</button>` : ''}
        </div>
      </div>
      <div class="erp-sumbox">
        <div class="erp-sumline"><span>قيمة العقد الحالية</span><strong>${fmtMoney(f.cv)}</strong></div>
        <div class="erp-sumline"><span>أعمال موثّقة بالمستخلصات (${fmtPct(f.progress)})</span><strong>${fmtMoney(f.gross)}</strong></div>
        <div class="erp-sumline"><span>صافي المستحق المعتمد (الموثّق)</span><strong>${fmtMoney(f.certifiedNet)}</strong></div>
        ${f.draftPendingNet !== 0 ? `<div class="erp-sumline"><span>📝 تحت المراجعة (مسودات غير موثّقة)</span><strong style="color:var(--primary);">${fmtMoney(f.draftPendingNet)}</strong></div>` : ''}
        <div class="erp-sumline"><span>إجمالي المقبوض فعلياً (دخل البنك/الخزينة)</span><strong class="erp-pos">${fmtMoney(f.paid)}</strong></div>
        ${f.orderDedTotal > 0 ? `<div class="erp-sumline"><span>استقطاعات أمر الدفع (خصومات الصرف)</span><strong class="erp-neg">${fmtMoney(f.orderDedTotal)}</strong></div>` : ''}
        <div class="erp-sumline total"><span>المتبقي المستحق المعتمد عند العميل</span><strong style="color:${f.balance > 0 ? 'var(--orange)' : 'var(--green)'};">${fmtMoney(f.balance)}</strong></div>
        ${f.retentionTotal > 0 ? `<div class="erp-sumline"><span>حجز الضمان المتبقي (${fmtPct(c.retentionPct)})${f.retentionReleased > 0 ? ` — استُرد ${fmtMoneyPlain(f.retentionReleased)}` : ''}</span><strong>${fmtMoney(f.retention)}</strong></div>` : ''}
      </div>
      ${(f.retention > 0 && core.isAdmin()) ? `<button type="button" class="sm secondary" style="margin-top:8px; color:var(--green);" data-ec-modal="releaseRet" data-pid="${core.esc(p.id)}">✅ تسجيل استرداد حجز الضمان (${fmtMoneyPlain(f.retention)})</button>` : ''}
      ${sched.length ? `<div style="margin-top:8px; font-size:12px;"><strong style="color:var(--muted);">مواعيد رد حجز الضمان:</strong>${sched.map((r) => `<div class="erp-sumline" style="font-size:11.5px;"><span>${core.esc(r.label)}</span><strong>${fmtMoney(r.amount)}${r.date ? ' • ' + core.esc(r.date) : ''}</strong></div>`).join('')}</div>` : ''}
      ${f.paidTxs.length ? `<div style="margin-top:8px; font-size:12px;"><strong style="color:var(--muted);">آخر الدفعات المحصّلة:</strong>${f.paidTxs.slice(0, 5).map((t) => `<div class="erp-sumline" style="font-size:11.5px;"><span>${core.esc(t.txDate || '')} • ${t.isRetentionRelease ? '<span class="erp-chip green">رد ضمان</span> ' : ''}${core.esc(t.note || 'وارد')}${Number(t.orderDeductionAmt || 0) > 0 ? ` <small style="color:var(--red);">(+استقطاع ${fmtMoneyPlain(t.orderDeductionAmt)})</small>` : ''}</span><strong class="erp-pos">${fmtMoney(t.amount)}</strong></div>`).join('')}</div>` : ''}
    </div>`;
  }).filter(Boolean).join('');

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">🤝 ملخص مستحقات العملاء وحجز الضمان</div>
      <div class="hero-grid">
        <div class="hero-sub"><small>مستحق معتمد</small><strong style="color:#facc15;">${fmtMoney(totBalance)}</strong></div>
        <div class="hero-sub"><small>📝 تحت المراجعة</small><strong style="color:#93c5fd;">${fmtMoney(totDraft)}</strong></div>
        <div class="hero-sub"><small>حجز ضمان متبقي</small><strong>${fmtMoney(totRet)}</strong></div>
        <div class="hero-sub"><small>مقبوض فعلياً</small><strong style="color:#34d399;">${fmtMoney(totPaid)}</strong></div>
      </div>
    </div>
    ${!core.isAdmin() ? '<div class="erp-alert amber"><span class="erp-alert-ic">🔒</span><div>تسجيل الدفعات النقدية الواردة إلى الخزينة والبنك مخصص للمدير فقط.</div></div>' : ''}
    ${cards || '<div class="card"><p style="color:var(--muted); text-align:center;">ابدأ بإضافة بيانات العقد والمقايسة لأي مشروع من شاشة «📑 العقود والمقايسات».</p></div>'}
  </div>`;
}

function methodLabel(mKey) {
  return GUARANTEE_METHODS.find((x) => x.key === mKey)?.label || (mKey === 'lg' ? '🏛️ خطاب ضمان بنكي' : '💵 نقدي');
}

function normalizeGuaranteeType(t) {
  if (!t) return 'تأمين ابتدائي';
  if (t.includes('ابتدائي')) return 'تأمين ابتدائي';
  if (t.includes('نهائي')) return 'تأمين نهائي';
  if (t.includes('مقدمة')) return 'ضمان دفعة مقدمة';
  return t;
}

function renderGuaranteesScreen() {
  const rows = [];
  let activeTotal = 0;
  let releasedTotal = 0;
  core.getProjects().forEach((p) => {
    const c = getContract(p.id);
    c.guarantees.forEach((g) => {
      const amt = getGuaranteeAmount(p.id, g);
      if (g.released) releasedTotal = core.round2(releasedTotal + amt);
      else activeTotal = core.round2(activeTotal + amt);
      rows.push({ pid: p.id, pName: p.name, g, amt, days: daysUntil(g.expiry) });
    });
  });
  rows.sort((a, b) => Number(Boolean(a.g.released)) - Number(Boolean(b.g.released)) || (a.g.expiry || '9999').localeCompare(b.g.expiry || '9999'));
  const pidDefault = ensureSelectedPid(ui.pid);

  return `<div class="erp-shell">
    <div class="hero-card">
      <div class="hero-label">🛡️ التأمينات والضمانات المستردة لدى الغير</div>
      <div class="hero-grid">
        <div class="hero-sub"><small>تأمينات قائمة (مستردة لك)</small><strong style="color:#facc15;">${fmtMoney(activeTotal)}</strong></div>
        <div class="hero-sub"><small>تأمينات تم استردادها</small><strong style="color:#34d399;">${fmtMoney(releasedTotal)}</strong></div>
      </div>
      <div style="font-size:11px; color:#cbd5e1; margin-top:6px;">التأمينات تُخصم وتُرد من الخزينة/البنك فقط دون أن تُفسد حساب ربح المشروع.</div>
    </div>
    <div class="card">
      <div class="between" style="margin-bottom:8px;">
        <h3 style="margin:0; font-size:14.5px;">🛡️ سجل التأمينات والضمانات</h3>
        ${pidDefault ? `<button type="button" class="sm gold" data-ec-modal="addGuar" data-pid="${core.esc(pidDefault)}">+ تأمين / ضمان جديد</button>` : ''}
      </div>
      ${renderGuaranteesCardsHtml(rows)}
    </div>
  </div>`;
}

function renderProjectGuaranteesCard(pid, c) {
  const rows = c.guarantees.map((g) => ({ pid, pName: projNameById(pid), g, amt: getGuaranteeAmount(pid, g), days: daysUntil(g.expiry) }));
  return `<div class="card">
    <div class="between" style="margin-bottom:8px;">
      <h3 style="margin:0; font-size:14.5px;">🛡️ التأمينات والضمانات — ${core.esc(projNameById(pid))}</h3>
      <button type="button" class="sm gold" data-ec-modal="addGuar" data-pid="${core.esc(pid)}">+ تأمين جديد</button>
    </div>
    ${renderGuaranteesCardsHtml(rows)}
  </div>`;
}

function renderGuaranteesCardsHtml(rows) {
  if (!rows.length) return '<p style="color:var(--muted); text-align:center; font-size:13px;">لا توجد تأمينات أو ضمانات مسجلة بعد.</p>';
  return rows.map(({ pid, pName, g, amt, days }) => {
    const gType = normalizeGuaranteeType(g.type);
    const mKey = g.method || (g.bank ? 'lg' : 'cash');
    const isInitial = gType === 'تأمين ابتدائي' && !g.released;
    const chip = g.released
      ? '<span class="erp-chip green">✅ تم الاسترداد</span>'
      : (days === null ? '<span class="erp-chip brand">قائم</span>'
        : (days < 0 ? '<span class="erp-chip red">انتهى الموعد!</span>'
          : (days <= 10 ? `<span class="erp-chip red">متبقي ${days} يوم</span>`
            : (days <= 30 ? `<span class="erp-chip amber">متبقي ${days} يوم</span>` : `<span class="erp-chip green">متبقي ${days} يوم</span>`))));

    const details = [
      methodLabel(mKey),
      g.recipient ? `المستلم: ${core.esc(g.recipient)}` : '',
      g.bank ? `البنك: ${core.esc(g.bank)}` : '',
      g.no ? `رقم: ${core.esc(g.no)}` : '',
      g.payDate ? `بتاريخ ${core.esc(g.payDate)}` : '',
      g.expiry ? `الانتهاء/الاسترداد: ${core.esc(g.expiry)}` : '',
      (mKey === 'lg' && g.bankCoverAmt > 0) ? `غطاء محجوز: ${fmtMoneyPlain(g.bankCoverAmt)}` : '',
      g.released && g.refundedAmt !== undefined ? `المسترد فعلياً: ${fmtMoneyPlain(g.refundedAmt)}${Number(g.refundDedAmt || 0) > 0 ? ` (خصم ${fmtMoneyPlain(g.refundDedAmt)})` : ''}` : ''
    ].filter(Boolean).join(' • ');

    return `<div class="erp-stmt-item">
      <div class="erp-stmt-item-head">
        <div>
          <div class="erp-stmt-item-title">${core.esc(pName)} — <span style="color:var(--primary);">${core.esc(gType)}</span></div>
          <div style="font-size:11.5px; color:var(--muted); margin-top:2px;">${details}</div>
        </div>
        <div style="text-align:left;">
          <strong style="font-size:14px;">${fmtMoney(amt)}</strong><br>${chip}
        </div>
      </div>
      ${g.note ? `<div style="font-size:11.5px; color:var(--muted); margin-bottom:6px;">📝 ${core.esc(g.note)}</div>` : ''}
      <div class="erp-action-row" style="margin-top:4px;">
        ${g.receiptId ? `<button type="button" class="sm secondary" onclick="viewReceipt('${core.esc(g.receiptId)}')">📷 الوصل</button>` : ''}
        ${!g.released ? `<button type="button" class="sm green" data-ec-modal="refundGuar" data-pid="${core.esc(pid)}" data-bid="${core.esc(g.id)}">✅ تم الاسترداد</button>` : ''}
        ${isInitial ? `<button type="button" class="sm gold" data-ec-modal="upgradeGuar" data-pid="${core.esc(pid)}" data-bid="${core.esc(g.id)}">⬆️ استكمال لنهائي</button>` : ''}
        <button type="button" class="sm secondary" data-ec-modal="editGuar" data-pid="${core.esc(pid)}" data-bid="${core.esc(g.id)}">✏️ تعديل</button>
        ${core.isAdmin() ? `<button type="button" class="sm red" data-ec-delguar="${core.esc(g.id)}" data-pid="${core.esc(pid)}">حذف</button>` : ''}
      </div>
    </div>`;
  }).join('');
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

function buildStmtFormRowsHtml(pid, prevStmt, existingStmt = null) {
  const c = getContract(pid);
  const eff = getEffectiveBoq(pid);
  const siteQtys = c.approvedSiteQtys || {};
  return eff.map((it) => {
    const isLump = isLumpSumUnit(it.unit);
    const prevQ = prevStmt ? Number(prevStmt.qtys?.[it.id] || 0) : 0;
    const siteQ = Number(siteQtys[it.id] || 0);
    const hasPrev = prevQ > 0;
    const isEdit = Boolean(existingStmt);
    const savedQ = isEdit ? Number(existingStmt.qtys?.[it.id] || 0) : 0;

    let included = hasPrev;
    let initialQ = prevQ;
    if (isEdit) {
      included = hasPrev || savedQ > 0;
      initialQ = savedQ > 0 ? savedQ : prevQ;
    } else if (!hasPrev) {
      included = siteQ > 0;
      initialQ = siteQ;
    } else {
      initialQ = Math.max(prevQ, siteQ);
    }

    const displayVal = isLump ? core.round2(initialQ * 100) : initialQ;
    const isOver = it.qty > 0 && initialQ > it.qty + 0.0005;

    return `<div class="erp-pick-row ${included ? '' : 'excluded'} ${isOver ? 'over' : ''}" data-pick-row="${core.esc(it.id)}">
      <div class="erp-pick-head">
        <label class="erp-pick-check">
          ${hasPrev
            ? `<input type="checkbox" checked disabled><input type="hidden" name="inc_${core.esc(it.id)}" value="1">`
            : `<input type="checkbox" name="inc_${core.esc(it.id)}" value="1" ${included ? 'checked' : ''} data-ec-picktoggle="${core.esc(it.id)}" data-pid="${core.esc(pid)}">`}
          <span>${core.esc(it.name)}</span>
        </label>
        <div>
          ${hasPrev ? '<span class="erp-chip brand">🔒 سابق</span>' : ''}
          <span class="erp-chip">${core.esc(it.unit)}</span>
          <span class="erp-chip red ${isOver ? '' : 'hidden'}" data-over-badge="${core.esc(it.id)}">⚠️ تجاوز العقد</span>
        </div>
      </div>
      <div class="between" style="font-size:11px; color:var(--muted); margin-top:4px;">
        <span>عقد: ${isLump ? '100%' : fmtNum(it.qty)} × ${fmtMoneyPlain(it.price)} | سابق: ${fmtQtyByUnit(prevQ, it.unit)}</span>
        ${siteQ > prevQ ? `<span style="color:var(--green); font-weight:700;">بالموقع: ${fmtQtyByUnit(siteQ, it.unit)}</span>` : ''}
      </div>
      <div class="erp-pct-wrap">
        <input type="number" step="any" min="${isLump ? core.round2(prevQ * 100) : prevQ}" name="q_${core.esc(it.id)}" value="${included ? displayVal : ''}" ${included ? '' : 'disabled'} data-ec-stmtlive="${core.esc(pid)}" data-lump="${isLump ? '1' : '0'}" data-contractqty="${it.qty}" data-prevq="${prevQ}" placeholder="${isLump ? 'نسبة الإنجاز التراكمية % (مثلاً 50)' : 'الكمية التراكمية حتى اليوم'}">
        ${isLump ? '<span class="erp-pct-suffix">%</span>' : ''}
      </div>
    </div>`;
  }).join('');
}

function openContractFormModal(kind, pid, extraId = '') {
  const c = getContract(pid);
  const pName = projNameById(pid);

  if (kind === 'editContract') {
    openErpModal(`تعديل بيانات عقد — ${pName}`, `
      <form data-ec-form="editContract" data-pid="${core.esc(pid)}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>اسم العميل / المالك / الجهة</label><input name="client" value="${core.esc(c.client)}" placeholder="مثلاً: اتحاد ملاك برج الزمالك أو هيئة حكومية"></div>
          <div class="erp-field"><label>موقع المشروع</label><input name="location" value="${core.esc(c.location)}" placeholder="مثلاً: الزمالك - القاهرة"></div>
          <div class="erp-field"><label>حالة المشروع</label>
            <select name="status">
              ${['جارٍ التنفيذ', 'في مرحلة التجهيز', 'متوقف مؤقتاً', 'منتهي'].map((st) => `<option ${c.status === st ? 'selected' : ''}>${st}</option>`).join('')}
            </select>
          </div>
          <div class="erp-field"><label>تاريخ البدء</label><input type="date" name="startDate" value="${core.esc(c.startDate)}"></div>
          <div class="erp-field"><label>الدفعة المقدمة %</label><input type="number" name="advancePct" min="0" max="90" step="0.5" value="${Number(c.advancePct || 0)}"></div>
          <div class="erp-field"><label>حجز الضمان %</label><input type="number" name="retentionPct" min="0" max="25" step="0.5" value="${Number(c.retentionPct || 0)}"></div>
          <div class="erp-field"><label>نموذج PDF الافتراضي</label>
            <select name="defaultPdfMode">
              <option value="official" ${c.defaultPdfMode === 'official' ? 'selected' : ''}>🏛️ تراكمي رسمي (حكومة / شركات)</option>
              <option value="simple" ${c.defaultPdfMode === 'simple' ? 'selected' : ''}>🏠 مستجد مبسّط (أهالي / ملاك)</option>
            </select>
          </div>
        </div>

        <hr class="erp-divider">
        <strong style="font-size:13px; color:var(--primary);">🏛️ إعدادات الضرائب (اتركها 0% لشغل الأهالي)</strong>
        <div class="erp-fgrid">
          <div class="erp-field"><label>ضريبة القيمة المضافة / الجدول % (0 أو 5 أو 14)</label><input type="number" name="taxPct" min="0" max="50" step="0.5" value="${Number(c.taxPct || 0)}"></div>
          <div class="erp-field"><label>ضريبة خصم من المنبع % (0 أو 1 أو 3)</label><input type="number" name="whtPct" min="0" max="25" step="0.5" value="${Number(c.whtPct || 0)}"></div>
          <div class="erp-field full"><label>هل سعر المقايسة شامل الضريبة؟</label>
            <select name="taxInclusive">
              <option value="0" ${!c.taxInclusive ? 'selected' : ''}>غير شامل الضريبة (الضريبة تُضاف فوق السعر)</option>
              <option value="1" ${c.taxInclusive ? 'selected' : ''}>شامل الضريبة (الضريبة داخل سعر العقد)</option>
            </select>
          </div>
          <div class="erp-field full"><label>من يقوم بتوريد الضريبة لمصلحة الضرائب؟</label>
            <select name="taxWithheldByClient">
              <option value="1" ${c.taxWithheldByClient ? 'selected' : ''}>تخصمها الجهة وتورّدها مباشرة للضرائب (الافتراضي)</option>
              <option value="0" ${!c.taxWithheldByClient ? 'selected' : ''}>تُحوَّل لي مع المستخلص وأورّدها أنا</option>
            </select>
          </div>
        </div>

        <label class="erp-toggle-row">
          <span class="erp-toggle-txt">🔒 منع تجاوز كمية العقد في المستخلصات<small>الافتراضي مفتوح بتحذير أحمر فقط</small></span>
          <input type="checkbox" name="strictQtyLock" value="1" ${c.strictQtyLock ? 'checked' : ''}>
        </label>

        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ بيانات العقد</button>
      </form>`);
  } else if (kind === 'addBoq' || kind === 'editBoq') {
    const it = kind === 'editBoq' ? c.boq.find((b) => b.id === extraId) : null;
    openErpModal(it ? 'تعديل بند في المقايسة' : `إضافة بند جديد — ${pName}`, `
      <form data-ec-form="saveBoq" data-pid="${core.esc(pid)}" data-bid="${core.esc(it?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>وصف البند</label><input name="name" required value="${core.esc(it?.name || '')}" placeholder="مثلاً: دهانات واجهات خارجية جوتن"></div>
          <div class="erp-field full"><label>الوحدة (اختر بضغطة واحدة)</label>
            ${renderUnitPickerHtml('unit', it?.unit || 'م²', 'boqQtyAuto')}
          </div>
          <div class="erp-field"><label>كمية العقد</label><input type="number" id="ecBoqQtyInp" name="qty" step="any" min="0.01" required value="${it ? it.qty : ''}"></div>
          <div class="erp-field"><label>سعر الوحدة (جنيه — سري)</label><input type="number" name="price" step="any" min="0" required value="${it ? it.price : ''}"></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ البند ومزامنة الموقع</button>
      </form>`);
  } else if (kind === 'addCo') {
    const eff = getEffectiveBoq(pid);
    // إخفاء بنود «مقطوعية» من خيار زيادة كمية بند قائم (لأن الزيادة على المقطوعية تكون بنداً مستحدثاً)
    const nonLumpEff = eff.filter((b) => !isLumpSumUnit(b.unit) && !b.isDeductionItem);
    const hasQtyOpt = nonLumpEff.length > 0;
    openErpModal(`أمر تغييري جديد — ${pName}`, `
      <form data-ec-form="addCo" data-pid="${core.esc(pid)}">
        <div class="erp-fgrid">
          <div class="erp-field"><label>التاريخ</label><input type="date" name="date" value="${core.esc(core.getLocalDateStr())}" required></div>
          <div class="erp-field"><label>نوع التعديل</label>
            <select name="kind" id="ecCoKind" onchange="document.getElementById('ecCoQtyBox').classList.toggle('hidden', this.value!=='qty'); document.getElementById('ecCoNewBox').classList.toggle('hidden', this.value!=='new');">
              <option value="qty" ${hasQtyOpt ? '' : 'disabled'}>زيادة / خصم كمية بند قائم</option>
              <option value="new" ${hasQtyOpt ? '' : 'selected'}>بند مستحدث جديد (إضافة أو خصم)</option>
            </select>
          </div>
          <div class="erp-field full"><label>سبب / وصف الأمر التغييري</label><input name="desc" required placeholder="مثلاً: أعمال سقالات إضافية للدور الجديد"></div>
          <div id="ecCoQtyBox" class="full ${hasQtyOpt ? '' : 'hidden'}">
            <div class="erp-field"><label>البند (غير المقطوعية)</label><select name="boqId">${nonLumpEff.map((b) => `<option value="${core.esc(b.id)}">${core.esc(b.name)} (كمية حالية: ${fmtNum(b.qty)} ${core.esc(b.unit)})</option>`).join('')}</select></div>
            <div class="erp-field"><label>التغيير في الكمية (موجب للزيادة، سالب للخصم)</label><input type="number" name="delta" step="any" placeholder="مثلاً: 150 أو -50"></div>
          </div>
          <div id="ecCoNewBox" class="full ${hasQtyOpt ? 'hidden' : ''}">
            <div class="erp-fgrid">
              <div class="erp-field full"><label>طبيعة البند المستحدث</label>
                <select name="nsign">
                  <option value="1">➕ إضافة بند جديد (يزيد قيمة العقد)</option>
                  <option value="-1">➖ خصم / إلغاء جزئي (ينقص قيمة العقد)</option>
                </select>
              </div>
              <div class="erp-field full"><label>اسم البند المستحدث</label><input name="nname" placeholder="مثلاً: أعمال إضافية للدور الجديد"></div>
              <div class="erp-field full"><label>الوحدة</label>${renderUnitPickerHtml('nunit', 'مقطوعية', 'coQtyAuto')}</div>
              <div class="erp-field"><label>الكمية</label><input type="number" id="ecCoNewQty" name="nqty" step="any" value="1"></div>
              <div class="erp-field"><label>سعر الوحدة (جنيه)</label><input type="number" name="nprice" step="any"></div>
            </div>
          </div>
          <div class="erp-field"><label>زيادة/تعديل الميزانية التقديرية (اختياري)</label><input type="number" name="budgetDelta" step="any" placeholder="مثلاً: 75000"></div>
          <div class="erp-field"><label>بند الميزانية المستهدف</label>
            <select name="budgetGroup">${COST_GROUPS.map((g) => `<option value="${core.esc(g)}">${core.esc(g)}</option>`).join('')}</select>
          </div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ اعتماد الأمر التغييري</button>
      </form>`);
  } else if (kind === 'newStmt' || kind === 'editStmt') {
    const eff = getEffectiveBoq(pid);
    if (!eff.length) {
      core.showToast('أضف بنود المقايسة أولاً قبل إنشاء المستخلص', { error: true });
      return;
    }
    const sts = getProjectStatements(pid);
    const isEdit = kind === 'editStmt';
    const existing = isEdit ? statementsList.find((s) => s.id === extraId) : null;
    if (isEdit && (!existing || isStatementLocked(existing))) {
      core.showToast('لا يمكن تعديل مستخلص موثّق — فك التوثيق أولاً', { error: true });
      return;
    }
    const stmtNo = isEdit ? Number(existing.no) : (sts.length + 1);
    const prevList = sts.filter((s) => Number(s.no || 0) < stmtNo);
    const prevStmt = prevList.length ? prevList[prevList.length - 1] : null;
    const rowsHtml = buildStmtFormRowsHtml(pid, prevStmt, existing);

    const curTaxPct = isEdit && existing.taxPct !== undefined ? existing.taxPct : c.taxPct;
    const curWhtPct = isEdit && existing.whtPct !== undefined ? existing.whtPct : c.whtPct;
    const curTaxInc = isEdit && existing.taxInclusive !== undefined ? existing.taxInclusive : c.taxInclusive;
    const curTaxWh = isEdit && existing.taxWithheldByClient !== undefined ? existing.taxWithheldByClient : c.taxWithheldByClient;

    openErpModal(isEdit ? `✏️ تعديل مستخلص #${stmtNo} — ${pName}` : `إنشاء مستخلص #${stmtNo} (مسودة) — ${pName}`, `
      <form data-ec-form="${isEdit ? 'editStmt' : 'newStmt'}" data-pid="${core.esc(pid)}" data-sid="${core.esc(existing?.id || '')}" data-stmtno="${stmtNo}" id="ecStmtForm">
        <div class="erp-fgrid">
          <div class="erp-field"><label>تاريخ المستخلص</label><input type="date" name="date" value="${core.esc(existing?.date || core.getLocalDateStr())}" required></div>
          <div class="erp-field"><label>رقم المستخلص</label><input value="#${stmtNo} (${isEdit ? 'تعديل مسودة' : 'مسودة'})" disabled></div>
          <div class="erp-field full"><label>ملاحظة (اختياري)</label><input name="note" value="${core.esc(existing?.note || '')}" placeholder="مثلاً: مستخلص أعمال شهر نوفمبر"></div>
        </div>

        <div class="between" style="margin-top:10px; margin-bottom:6px; flex-wrap:wrap; gap:6px;">
          <strong style="font-size:12.5px; color:var(--primary);">📋 اختر البنود المُدرَجة في هذا المستخلص:</strong>
          <button type="button" class="sm gold" onclick="document.getElementById('ecQuickBoqInStmt').classList.toggle('hidden')">+ بند جديد سريع</button>
        </div>

        <div id="ecQuickBoqInStmt" class="hidden" style="background:rgba(29,78,216,0.06); border:1px solid var(--primary); border-radius:12px; padding:10px; margin-bottom:8px;">
          <strong style="font-size:12px; color:var(--primary);">➕ إضافة بند للمقايسة وإدراجه فوراً</strong>
          <div class="erp-fgrid" style="margin-top:4px;">
            <div class="erp-field full"><input type="text" id="ecQbName" placeholder="اسم البند (مثلاً: مواسير صرف)"></div>
            <div class="erp-field"><select id="ecQbUnit" onchange="if(this.value==='مقطوعية'){const q=document.getElementById('ecQbQty');if(q&&!q.value)q.value='1';}">${UNIT_PRESETS.map((u) => `<option value="${core.esc(u)}">${core.esc(u)}</option>`).join('')}</select></div>
            <div class="erp-field"><input type="number" id="ecQbQty" step="any" min="0.01" placeholder="كمية العقد"></div>
            <div class="erp-field full"><input type="number" id="ecQbPrice" step="any" min="0" placeholder="سعر الوحدة (جنيه)"></div>
          </div>
          <button type="button" class="sm green" style="margin-top:6px;" data-ec-quickboq="${core.esc(pid)}">✅ إضافة للمقايسة والمستخلص</button>
        </div>

        <div id="ecStmtRowsBox" style="max-height:300px; overflow-y:auto; padding:2px;">
          ${rowsHtml}
        </div>

        <details style="margin-top:8px; background:var(--bg); padding:8px 10px; border-radius:11px; border:1px solid var(--border);">
          <summary style="cursor:pointer; font-size:12px; font-weight:700; color:var(--primary);">🏛️ ضرائب هذا المستخلص (${curTaxPct > 0 || curWhtPct > 0 ? `${fmtPct(curTaxPct)} / منبع ${fmtPct(curWhtPct)}` : '0% — اضغط للتعديل'})</summary>
          <div class="erp-fgrid" style="margin-top:6px;">
            <div class="erp-field"><label>ضريبة مضافة/جدول %</label><input type="number" name="taxPct" min="0" max="50" step="0.5" value="${curTaxPct}" data-ec-stmtlive="${core.esc(pid)}"></div>
            <div class="erp-field"><label>ضريبة خصم منبع %</label><input type="number" name="whtPct" min="0" max="25" step="0.5" value="${curWhtPct}" data-ec-stmtlive="${core.esc(pid)}"></div>
            <div class="erp-field"><label>السعر</label>
              <select name="taxInclusive" data-ec-stmtlive="${core.esc(pid)}">
                <option value="0" ${!curTaxInc ? 'selected' : ''}>غير شامل</option>
                <option value="1" ${curTaxInc ? 'selected' : ''}>شامل الضريبة</option>
              </select>
            </div>
            <div class="erp-field"><label>التوريد</label>
              <select name="taxWithheldByClient" data-ec-stmtlive="${core.esc(pid)}">
                <option value="1" ${curTaxWh ? 'selected' : ''}>تخصمها الجهة</option>
                <option value="0" ${!curTaxWh ? 'selected' : ''}>تُحوّل لي</option>
              </select>
            </div>
          </div>
        </details>

        <div style="margin-top:8px; background:var(--bg); padding:9px; border-radius:12px;">
          <div class="between">
            <strong style="font-size:12.5px;">استقطاعات إضافية معروفة الآن (اختياري):</strong>
            <button type="button" class="sm secondary" data-ec-addded="${core.esc(pid)}">+ استقطاع</button>
          </div>
          <small style="color:var(--muted); display:block; font-size:11px;">الخصومات المفاجئة وقت الصرف تُسجّل لاحقاً في نافذة «+ دفعة مستلمة».</small>
          <div id="ecExtraDedsBox"></div>
        </div>
        <div id="ecStmtLiveBox" class="erp-sumbox"></div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ ${isEdit ? 'التعديلات' : `المستخلص #${stmtNo} كمسودة`}</button>
      </form>`);

    if (isEdit && Array.isArray(existing.extraDeductions)) {
      existing.extraDeductions.forEach((ex) => addExtraDedRow(pid, ex.label, ex.amount));
    }
    updateStmtLivePreview(pid);
  } else if (kind === 'pdfStmt') {
    const stmt = statementsList.find((s) => s.id === extraId);
    if (!stmt) return;
    const defMode = c.defaultPdfMode === 'simple' ? 'simple' : 'official';
    openErpModal(`📄 مشاركة PDF — مستخلص #${stmt.no}`, `
      <form data-ec-form="runPdfStmt" data-pid="${core.esc(pid)}" data-sid="${core.esc(stmt.id)}">
        <div class="erp-field">
          <label>اختر شكل ورقة المستخلص:</label>
          <div class="erp-seg">
            <button type="button" class="erp-seg-btn ${defMode === 'official' ? 'active' : ''}" data-ec-pdfmode="official">🏛️ تراكمي رسمي<br><small style="font-weight:500;">(حكومة / شركات)</small></button>
            <button type="button" class="erp-seg-btn ${defMode === 'simple' ? 'active' : ''}" data-ec-pdfmode="simple">🏠 مستجد مبسّط<br><small style="font-weight:500;">(أهالي / ملاك)</small></button>
          </div>
          <input type="hidden" name="pdfMode" id="ecPdfModeInp" value="${defMode}">
        </div>

        <div id="ecPdfSimpleOpts" class="${defMode === 'simple' ? '' : 'hidden'}" style="margin-top:8px;">
          <label class="erp-toggle-row">
            <span class="erp-toggle-txt">
              إظهار الدفعات المستلمة والمتبقي على العميل
              <small>يُظهر: شغل المستخلص الجديد + المتبقي السابق − الدفعات الواصلة = الصافي المطلوب الآن</small>
            </span>
            <input type="checkbox" name="showPayments" value="1" checked>
          </label>
        </div>

        <div class="erp-info-strip">✅ سيتم إخفاء البنود الصفرية تلقائياً وتجهيز ملف PDF مباشر بترويسة وختم وتوقيع الشركة للمشاركة على واتساب بدون شاشة طباعة.</div>
        <button type="submit" class="green" style="margin-top:12px;">📄 تجهيز ومشاركة PDF الآن</button>
      </form>`);
  } else if (kind === 'clientPay') {
    if (!core.isAdmin()) { core.showToast('تسجيل الدفعات النقدية للمدير فقط', { error: true }); return; }
    const f = getProjectFinancials(pid);
    const sts = getProjectStatements(pid);
    openErpModal(`💰 تسجيل دفعة مستلمة — ${pName}`, `
      <div class="erp-alert green"><span class="erp-alert-ic">✅</span><div>الفلوس الداخلة فعلياً تزوّد الخزينة/البنك، وأي <strong>استقطاعات أمر الدفع المفاجئة</strong> تصفّر حساب العميل 100% دون فتح المستخلص القديم.</div></div>
      <form data-ec-form="clientPay" data-pid="${core.esc(pid)}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>1️⃣ المبلغ الذي دخل البنك/الخزينة فعلياً (المتبقي عند العميل: ${fmtMoneyPlain(f.balance)})</label>
            <div class="amt-wrap">
              <input type="number" id="ecPayAmt" name="amount" min="0" step="any" required value="${f.balance > 0 ? f.balance : ''}">
              <button type="button" class="calc-trigger" onclick="openCalcFor('ecPayAmt')">🧮</button>
            </div>
          </div>
          <div class="erp-field"><label>التاريخ</label><input type="date" name="date" value="${core.esc(core.getLocalDateStr())}" required></div>
          <div class="erp-field"><label>طريقة الاستلام</label>
            <select name="method"><option>تحويل بنكي</option><option>نقداً</option><option>شيك</option><option>إنستا باي</option></select>
          </div>
          <div class="erp-field full"><label>الخزينة / البنك المستلم</label>
            <select name="bankAccountId">${buildBankOptionsHtml('', '— بدون تحديد خزينة —')}</select>
          </div>
          <div class="erp-field full"><label>ربط بمستخلص (اختياري)</label>
            <select name="statementId">
              <option value="">دفعة عامة / تحت الحساب / دفعة مقدمة</option>
              ${sts.map((s) => `<option value="${core.esc(s.id)}">مستخلص رقم #${s.no} (${core.esc(s.date || '')})</option>`).join('')}
            </select>
          </div>
          <div class="erp-field full"><label>البيان</label><input name="note" value="دفعة من العميل${c.client ? ' - ' + core.esc(c.client) : ''}" required></div>
        </div>

        <details style="margin-top:10px; background:var(--bg); padding:9px 10px; border-radius:11px; border:1px dashed var(--orange);">
          <summary style="cursor:pointer; font-size:12.5px; font-weight:800; color:var(--orange);">2️⃣ استقطاعات أمر الدفع المفاجئة وقت الصرف (اختياري)</summary>
          <small style="display:block; color:var(--muted); margin-top:4px;">مثل: دمغات، كهرباء ومياه، غرامة، أو ضريبة إضافية ظهرت عند صرف الجهة الحكومية.</small>
          <div class="erp-fgrid" style="margin-top:6px;">
            <div class="erp-field"><label>مصروف / خصم نهائي (دمغات، كهرباء...)</label><input type="number" name="dedExp" min="0" step="any" value="0" placeholder="0"></div>
            <div class="erp-field"><label>ضريبة مخصومة (رصيد لك بالضرائب)</label><input type="number" name="dedTax" min="0" step="any" value="0" placeholder="0"></div>
            <div class="erp-field full"><label>تفاصيل الاستقطاعات</label><input name="dedNote" placeholder="مثلاً: دمغات 1500 + كهرباء 2000"></div>
          </div>
        </details>

        <button type="submit" class="green" style="margin-top:12px;">✅ تسجيل الدفعة وتسوية حساب العميل</button>
      </form>`);
  } else if (kind === 'releaseRet') {
    if (!core.isAdmin()) { core.showToast('استرداد حجز الضمان للمدير فقط', { error: true }); return; }
    const f = getProjectFinancials(pid);
    openErpModal(`✅ استرداد حجز الضمان — ${pName}`, `
      <form data-ec-form="releaseRet" data-pid="${core.esc(pid)}">
        <div class="erp-info-strip">إجمالي حجز الضمان المتبقي لهذا المشروع: <strong>${fmtMoney(f.retention)}</strong>. سيُضاف المبلغ للخزينة/البنك ويصفّر حجز الضمان دون التأثير على حساب المستخلصات.</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>المبلغ المسترد فعلياً</label><input type="number" name="amount" min="0" step="any" required value="${f.retention}"></div>
          <div class="erp-field"><label>خصم من الضمان إن وجد (مصروف مشروع)</label><input type="number" name="dedAmt" min="0" step="any" value="0"></div>
          <div class="erp-field"><label>تاريخ الاسترداد</label><input type="date" name="date" value="${core.esc(core.getLocalDateStr())}" required></div>
          <div class="erp-field"><label>الخزينة / البنك المستلم</label><select name="bankAccountId">${buildBankOptionsHtml('', '— بدون تحديد خزينة —')}</select></div>
          <div class="erp-field full"><label>البيان</label><input name="note" value="استرداد حجز ضمان - ${core.esc(pName)}" required></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تأكيد استرداد حجز الضمان</button>
      </form>`);
  } else if (kind === 'addGuar' || kind === 'editGuar') {
    const projs = core.getProjects();
    const isEdit = kind === 'editGuar';
    const g = isEdit ? c.guarantees.find((x) => x.id === extraId) : null;
    const gType = normalizeGuaranteeType(g?.type || 'تأمين ابتدائي');
    const mKey = g?.method || (g?.bank ? 'lg' : 'cash');
    const amtVal = g ? getGuaranteeAmount(pid, g) : '';
    const isLg = mKey === 'lg';

    openErpModal(isEdit ? '✏️ تعديل تأمين / ضمان' : '🛡️ إضافة تأمين أو ضمان جديد', `
      <form data-ec-form="${isEdit ? 'editGuar' : 'addGuar'}" data-pid="${core.esc(pid)}" data-gid="${core.esc(g?.id || '')}">
        <div class="erp-fgrid">
          <div class="erp-field full"><label>المشروع</label>
            <select name="projectId" id="ecGuarProjSel" ${isEdit ? 'disabled' : ''}>${projs.map((p) => `<option value="${core.esc(p.id)}" ${p.id === pid ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('')}</select>
          </div>
          <div class="erp-field full"><label>نوع التأمين</label>
            <select name="type">${GUARANTEE_TYPES.map((t) => `<option value="${core.esc(t)}" ${gType === t ? 'selected' : ''}>${core.esc(t)}</option>`).join('')}</select>
          </div>
          <div class="erp-field full"><label>طريقة الدفع / التسليم</label>
            <select name="method" id="ecGuarMethodSel" data-ec-guarmethod="1">
              ${GUARANTEE_METHODS.map((m) => `<option value="${m.key}" ${mKey === m.key ? 'selected' : ''}>${m.label}</option>`).join('')}
            </select>
          </div>
          <div class="erp-field full">
            <div class="between">
              <label style="margin:0;">قيمة التأمين (بالجنيه مباشرة)</label>
              <button type="button" class="sm secondary" style="padding:2px 8px; font-size:11px;" data-ec-calcpct="1">أو احسبها بنسبة %</button>
            </div>
            <input type="number" id="ecGuarAmtInp" name="amount" min="1" step="any" required value="${amtVal}" placeholder="مثلاً: 100000">
          </div>
          <div class="erp-field"><label>تاريخ الدفع / الإصدار</label><input type="date" name="payDate" value="${core.esc(g?.payDate || core.getLocalDateStr())}"></div>
          <div class="erp-field"><label id="ecGuarExpLbl">${isLg ? 'تاريخ الانتهاء (إجباري)' : 'تاريخ الاسترداد المتوقع (اختياري)'}</label><input type="date" id="ecGuarExpInp" name="expiry" value="${core.esc(g?.expiry || '')}" ${isLg ? 'required' : ''}></div>

          <div class="erp-field full" id="ecGuarRecBox"><label>الجهة / الشخص المستلم</label><input name="recipient" value="${core.esc(g?.recipient || c.client || '')}" placeholder="مثلاً: اتحاد ملاك الزمالك أو جهة حكومية"></div>
          <div class="erp-field ${isLg ? '' : 'hidden'}" id="ecGuarBankBox"><label>البنك المُصدر</label><input name="bank" id="ecGuarBankInp" value="${core.esc(g?.bank || '')}" ${isLg ? 'required' : ''} placeholder="مثلاً: بنك مصر"></div>
          <div class="erp-field" id="ecGuarNoBox"><label id="ecGuarNoLbl">${isLg ? 'رقم خطاب الضمان' : 'رقم الوصل / الإيصال / الشيك (اختياري)'}</label><input name="no" id="ecGuarNoInp" value="${core.esc(g?.no || '')}" ${isLg ? 'required' : ''} placeholder="اختياري"></div>
          <div class="erp-field full ${isLg ? '' : 'hidden'}" id="ecGuarCoverBox"><label>الغطاء النقدي المحجوز فعلياً من البنك (اتركه فارغاً إذا كان 100%)</label><input type="number" name="bankCoverAmt" min="0" step="any" value="${g?.bankCoverAmt || ''}" placeholder="مثلاً: 25000 إذا كان الغطاء 25%"></div>

          <div class="erp-field full"><label>📷 صورة الوصل / إيصال الفيزا / الخطاب (اختياري)</label><input type="file" name="receiptFile" accept="image/*"></div>
          <div class="erp-field full"><label>ملاحظات (اختياري)</label><input name="note" value="${core.esc(g?.note || '')}" placeholder="أي تفاصيل إضافية"></div>
        </div>

        ${core.isAdmin() ? `
          <label class="erp-toggle-row">
            <span class="erp-toggle-txt">💸 اخصم من الخزينة / البنك الآن<small>شيل العلامة لو ده تأمين قديم دفعته قبل فتح الحساب عشان ما يتخصمش مرتين</small></span>
            <input type="checkbox" name="deductNow" value="1" ${isEdit ? (g?.deductedFromTreasury ? 'checked' : '') : 'checked'} onchange="document.getElementById('ecGuarTrBox').classList.toggle('hidden', !this.checked)">
          </label>
          <div id="ecGuarTrBox" class="erp-field ${isEdit && !g?.deductedFromTreasury ? 'hidden' : ''}">
            <label>الخزينة / البنك الذي خرج منه المبلغ</label>
            <select name="bankAccountId">${buildBankOptionsHtml(g?.bankAccountId || '', '')}</select>
          </div>` : ''}

        <button type="submit" class="green" style="margin-top:12px;">✅ ${isEdit ? 'حفظ التعديل' : 'حفظ التأمين'}</button>
      </form>`);
  } else if (kind === 'upgradeGuar') {
    const g = c.guarantees.find((x) => x.id === extraId);
    if (!g) return;
    const oldAmt = getGuaranteeAmount(pid, g);
    openErpModal('⬆️ استكمال التأمين الابتدائي إلى نهائي', `
      <form data-ec-form="upgradeGuar" data-pid="${core.esc(pid)}" data-gid="${core.esc(g.id)}">
        <div class="erp-info-strip">التأمين الابتدائي الحالي: <strong>${fmtMoney(oldAmt)}</strong>. أدخل <strong>الفرق الإضافي فقط</strong> ليُدمج معه ويصبح تأميناً نهائياً بدون تكرار.</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>الفرق الإضافي المدفوع (جنيه)</label><input type="number" name="diffAmt" min="0" step="any" required placeholder="مثلاً: 50000"></div>
          <div class="erp-field"><label>تاريخ الاستكمال</label><input type="date" name="date" value="${core.esc(core.getLocalDateStr())}" required></div>
          <div class="erp-field full"><label>تاريخ الانتهاء/الاسترداد الجديد (اختياري)</label><input type="date" name="expiry" value="${core.esc(g.expiry || '')}"></div>
        </div>
        ${core.isAdmin() ? `
          <label class="erp-toggle-row">
            <span class="erp-toggle-txt">💸 اخصم الفرق من الخزينة / البنك الآن</span>
            <input type="checkbox" name="deductNow" value="1" checked onchange="document.getElementById('ecUpTrBox').classList.toggle('hidden', !this.checked)">
          </label>
          <div id="ecUpTrBox" class="erp-field"><label>الخزينة / البنك</label><select name="bankAccountId">${buildBankOptionsHtml(g.bankAccountId || '', '')}</select></div>` : ''}
        <button type="submit" class="green" style="margin-top:12px;">✅ تحويل إلى تأمين نهائي</button>
      </form>`);
  } else if (kind === 'refundGuar') {
    const g = c.guarantees.find((x) => x.id === extraId);
    if (!g) return;
    const amt = getGuaranteeAmount(pid, g);
    const coverAmt = (g.method === 'lg' && Number(g.bankCoverAmt || 0) > 0) ? Number(g.bankCoverAmt) : amt;
    openErpModal('✅ استرداد / إفراج تأمين', `
      <form data-ec-form="refundGuar" data-pid="${core.esc(pid)}" data-gid="${core.esc(g.id)}">
        <div class="erp-info-strip">قيمة التأمين المسجّلة: <strong>${fmtMoney(amt)}</strong>${coverAmt !== amt ? ` (الغطاء المحجوز: ${fmtMoneyPlain(coverAmt)})` : ''}. لو خُصم منه فرق عند التسليم، سيُسجَّل الفرق تلقائياً كمصروف على المشروع.</div>
        <div class="erp-fgrid" style="margin-top:6px;">
          <div class="erp-field"><label>المبلغ الذي رجعلك فعلياً</label><input type="number" name="refundedAmt" min="0" step="any" required value="${coverAmt}"></div>
          <div class="erp-field"><label>تاريخ الاسترداد</label><input type="date" name="date" value="${core.esc(core.getLocalDateStr())}" required></div>
          <div class="erp-field full"><label>بيان الخصم (إن وجد فرق)</label><input name="dedNote" placeholder="مثلاً: مصاريف إدارية أو ملاحظة استلام"></div>
          ${core.isAdmin() ? `<div class="erp-field full"><label>إيداع المبلغ المسترد في خزينة / بنك</label><select name="bankAccountId">${buildBankOptionsHtml(g.bankAccountId || '', '— بدون إيداع بخزينة —')}</select></div>` : ''}
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ تأكيد الاسترداد وإغلاق التأمين</button>
      </form>`);
  } else if (kind === 'editPhases') {
    openErpModal(`📊 تحديث مراحل التنفيذ — ${pName}`, `
      <form data-ec-form="editPhases" data-pid="${core.esc(pid)}">
        ${c.phases.map((ph, idx) => `
          <div style="background:var(--bg); padding:8px; border-radius:10px; margin-bottom:8px;">
            <input name="ph_name_${idx}" value="${core.esc(ph.name)}" style="margin-top:0; font-weight:bold;">
            <div class="erp-fgrid" style="margin-top:4px;">
              <div class="erp-field"><label>المخطط %</label><input type="number" name="ph_plan_${idx}" min="0" max="100" value="${Number(ph.planned || 0)}"></div>
              <div class="erp-field"><label>الفعلي %</label><input type="number" name="ph_act_${idx}" min="0" max="100" value="${Number(ph.actual || 0)}"></div>
            </div>
          </div>`).join('')}
        <input type="hidden" name="phCount" value="${c.phases.length}">
        <button type="submit" class="green" style="margin-top:8px;">✅ حفظ نسب المراحل</button>
      </form>`);
  } else if (kind === 'editHandover') {
    const h = c.handover || {};
    openErpModal(`🏁 محضر التسليم والضمان — ${pName}`, `
      <form data-ec-form="editHandover" data-pid="${core.esc(pid)}">
        <div class="erp-fgrid">
          <div class="erp-field"><label>تاريخ الاستلام الابتدائي الفعلي</label><input type="date" name="initial" value="${core.esc(h.initial || '')}"></div>
          <div class="erp-field"><label>الابتدائي المتوقع</label><input type="date" name="initialExpected" value="${core.esc(h.initialExpected || '')}"></div>
          <div class="erp-field"><label>تاريخ الاستلام النهائي الفعلي</label><input type="date" name="final" value="${core.esc(h.final || '')}"></div>
          <div class="erp-field"><label>النهائي المتوقع</label><input type="date" name="finalExpected" value="${core.esc(h.finalExpected || '')}"></div>
          <div class="erp-field full"><label>ملاحظات محضر الاستلام (كل ملاحظة في سطر مستقل)</label><textarea name="notes">${core.esc((h.notes || []).join('\n'))}</textarea></div>
        </div>
        <button type="submit" class="green" style="margin-top:12px;">✅ حفظ بيانات التسليم</button>
      </form>`);
  }
}

function addExtraDedRow(pid, initLabel = '', initAmt = '') {
  const box = document.getElementById('ecExtraDedsBox');
  if (!box) return;
  const div = document.createElement('div');
  div.className = 'erp-ded-row';
  div.innerHTML = `
    <input type="text" class="ec-ded-lbl" value="${core.esc(initLabel)}" placeholder="البيان (تأمينات / دمغات / استشاري)" style="flex:1.6;">
    <input type="number" class="ec-ded-amt" step="any" min="0" value="${initAmt}" placeholder="المبلغ" style="flex:1;" data-ec-stmtlive="${core.esc(pid)}">
    <button type="button" class="sm red" onclick="this.parentElement.remove(); window.ReviseErpContracts.refreshStmtLive('${core.esc(pid)}');">×</button>`;
  box.appendChild(div);
}

function readExtraDedsFromForm() {
  const rows = [...document.querySelectorAll('#ecExtraDedsBox .erp-ded-row')];
  return rows.map((r) => ({
    label: (r.querySelector('.ec-ded-lbl')?.value || '').trim() || 'استقطاع إضافي',
    amount: Math.max(0, Number(r.querySelector('.ec-ded-amt')?.value || 0))
  })).filter((x) => x.amount > 0);
}

function collectQtysFromStmtForm(pid, form) {
  const eff = getEffectiveBoq(pid);
  const qtys = {};
  const overItems = [];
  eff.forEach((it) => {
    const isLump = isLumpSumUnit(it.unit);
    const incEl = form.querySelector(`[name="inc_${it.id}"]`);
    const included = incEl ? (incEl.type === 'checkbox' ? incEl.checked : incEl.value === '1') : false;
    const inp = form.querySelector(`[name="q_${it.id}"]`);
    const rowEl = form.querySelector(`[data-pick-row="${it.id}"]`);
    const badgeEl = form.querySelector(`[data-over-badge="${it.id}"]`);
    if (!included) {
      if (rowEl) rowEl.classList.remove('over');
      if (badgeEl) badgeEl.classList.add('hidden');
      return;
    }
    const rawVal = parseFloat(inp?.value || '0');
    const actualQ = isFinite(rawVal) && rawVal > 0 ? (isLump ? Math.round((rawVal / 100) * 10000) / 10000 : core.round2(rawVal)) : 0;
    if (actualQ > 0) qtys[it.id] = actualQ;
    const isOver = it.qty > 0 && actualQ > it.qty + 0.0005;
    if (rowEl) rowEl.classList.toggle('over', isOver);
    if (badgeEl) badgeEl.classList.toggle('hidden', !isOver);
    if (isOver) overItems.push({ name: it.name, actualQ, contractQty: it.qty, unit: it.unit });
  });
  return { qtys, overItems };
}

export function updateStmtLivePreview(pid) {
  const box = document.getElementById('ecStmtLiveBox');
  const form = document.getElementById('ecStmtForm');
  if (!box || !form) return;
  const { qtys, overItems } = collectQtysFromStmtForm(pid, form);
  const stmtNo = Number(form.dataset.stmtno || (getProjectStatements(pid).length + 1));
  const c = getContract(pid);

  const tmpStmt = {
    no: stmtNo,
    qtys,
    extraDeductions: readExtraDedsFromForm(),
    taxPct: Number(form.querySelector('[name="taxPct"]')?.value ?? c.taxPct ?? 0),
    whtPct: Number(form.querySelector('[name="whtPct"]')?.value ?? c.whtPct ?? 0),
    taxInclusive: form.querySelector('[name="taxInclusive"]')?.value === '1',
    taxWithheldByClient: form.querySelector('[name="taxWithheldByClient"]')?.value !== '0'
  };
  const d = calcStatementDue(pid, tmpStmt);
  box.innerHTML = `
    ${overItems.length ? `<div style="font-size:11.5px; color:var(--red); font-weight:700;">⚠️ تنبيه: ${overItems.length} بند تجاوز كمية العقد${c.strictQtyLock ? ' (قفل الكميات مفعّل — لن يُحفظ قبل التعديل)' : ' (تحذير فقط)'}</div>` : ''}
    <div class="erp-sumline"><span>إجمالي الأعمال التراكمي</span><strong>${fmtMoney(d.gross)}</strong></div>
    <div class="erp-sumline"><span>الأعمال المستجدة هذا المستخلص</span><strong style="color:var(--primary);">${fmtMoney(d.currentGrossDelta)}</strong></div>
    ${d.retention > 0 ? `<div class="erp-sumline"><span>حجز الضمان التراكمي</span><strong class="erp-neg">− ${fmtMoney(d.retention)}</strong></div>` : ''}
    ${d.advRec > 0 ? `<div class="erp-sumline"><span>استرداد المقدم</span><strong class="erp-neg">− ${fmtMoney(d.advRec)}</strong></div>` : ''}
    ${d.prevNetBeforeExtras > 0 ? `<div class="erp-sumline"><span>المعتمد بالمستخلصات السابقة</span><strong class="erp-neg">− ${fmtMoney(d.prevNetBeforeExtras)}</strong></div>` : ''}
    ${d.vatClientImpact !== 0 ? `<div class="erp-sumline"><span>أثر ضريبة ${fmtPct(d.taxPct)}</span><strong class="${d.vatClientImpact > 0 ? 'erp-pos' : 'erp-neg'}">${d.vatClientImpact > 0 ? '+' : '−'} ${fmtMoney(Math.abs(d.vatClientImpact))}</strong></div>` : ''}
    ${d.whtAmt > 0 ? `<div class="erp-sumline"><span>ضريبة خصم منبع (${fmtPct(d.whtPct)})</span><strong class="erp-neg">− ${fmtMoney(d.whtAmt)}</strong></div>` : ''}
    ${d.extraDeductionsTotal > 0 ? `<div class="erp-sumline"><span>استقطاعات إضافية</span><strong class="erp-neg">− ${fmtMoney(d.extraDeductionsTotal)}</strong></div>` : ''}
    <div class="erp-sumline total"><span>صافي المستحق في هذا المستخلص</span><strong class="${d.dueNow >= 0 ? 'erp-pos' : 'erp-neg'}">${fmtMoney(d.dueNow)}</strong></div>`;
}

/* ============ توليد PDF المباشر للمستخلص (تراكمي رسمي / مستجد مبسّط للأهالي) ============ */
async function generateStatementPdf(btn, pid, stmtId, mode = 'official', showPayments = false) {
  const stmt = statementsList.find((s) => s.id === stmtId);
  if (!stmt) return;
  const c = getContract(pid);
  const d = calcStatementDue(pid, stmt);
  const s = core.getCompanySettings();
  const { header, footer } = buildPdfHeaderFooter(s);
  const draftMark = !isStatementLocked(stmt) ? ' <span style="color:#b45309; font-size:11px;">(مسودة للمراجعة)</span>' : '';

  let tableHtml = '';

  if (mode === 'simple') {
    // نموذج الأهالي والملاك: الأعمال الجديدة في هذا المستخلص فقط (بلا سابق ولا تراكمي ولا بنود صفرية)
    const newLines = d.lines.filter((l) => l.deltaExec > 0);
    const trs = newLines.map((l, idx) => `<tr>
      <td>${idx + 1}</td>
      <td class="pdf-note-cell">${core.esc(l.name)}</td>
      <td>${core.esc(l.unit)}</td>
      <td><strong>${fmtQtyByUnit(l.deltaExec, l.unit)}</strong></td>
      <td>${fmtNum(l.price)}</td>
      <td><strong>${fmtNum(l.deltaValue)}</strong></td>
    </tr>`).join('');

    const extrasRows = d.extras.map((ex) =>
      `<tr><td colspan="5" style="text-align:right;">يُخصم: ${core.esc(ex.label)}</td><td style="color:#dc2626; font-weight:bold;">− ${fmtMoneyPlain(ex.amount)}</td></tr>`
    ).join('');

    const taxRows = `
      ${d.vatClientImpact !== 0 ? `<tr><td colspan="5" style="text-align:right;">${d.vatClientImpact > 0 ? 'يُضاف' : 'يُخصم'}: ضريبة (${fmtPct(d.taxPct)})</td><td style="color:${d.vatClientImpact > 0 ? '#166534' : '#dc2626'}; font-weight:bold;">${d.vatClientImpact > 0 ? '+' : '−'} ${fmtMoneyPlain(Math.abs(d.vatClientImpact))}</td></tr>` : ''}
      ${d.whtAmt > 0 ? `<tr><td colspan="5" style="text-align:right;">يُخصم: ضريبة خصم من المنبع (${fmtPct(d.whtPct)})</td><td style="color:#dc2626; font-weight:bold;">− ${fmtMoneyPlain(d.whtAmt)}</td></tr>` : ''}`;

    // حساب «صافي الفترة + الرصيد السابق − الدفعات الواصلة» بشكل متطابق 100% مع الرصيد الحقيقي
    let payRowsHtml = '';
    let finalAmountForTafqeet = d.dueNow;
    let finalLabel = `صافي المطلوب في مستخلص رقم (${stmt.no})`;

    if (showPayments) {
      const sts = getProjectStatements(pid);
      const priorSts = sts.filter((x) => Number(x.no || 0) < Number(stmt.no || 0));
      const prevSt = priorSts.length ? priorSts[priorSts.length - 1] : null;
      const priorIds = new Set(priorSts.map((x) => x.id));

      let priorDueSum = 0;
      priorSts.forEach((ps) => { priorDueSum = core.round2(priorDueSum + calcStatementDue(pid, ps).dueNow); });

      const regTxs = core.getAllTxs().filter((t) => t.projectId === pid && core.isProjectCashIncome(t) && t.isRetentionRelease !== true);
      let paidBefore = 0;
      let paidAfter = 0;
      regTxs.forEach((t) => {
        const val = core.round2(Number(t.amount || 0) + Number(t.orderDeductionAmt || 0));
        const belongsPrior = (t.statementId && priorIds.has(t.statementId))
          || (!t.statementId && prevSt && (t.txDate || '') <= (prevSt.date || ''));
        if (belongsPrior) paidBefore = core.round2(paidBefore + val);
        else paidAfter = core.round2(paidAfter + val);
      });

      const prevCarry = core.round2(priorDueSum - paidBefore);
      finalAmountForTafqeet = core.round2(d.dueNow + prevCarry - paidAfter);
      finalLabel = finalAmountForTafqeet >= 0 ? 'الصافي المطلوب منكم الآن' : 'فائض رصيد لكم تحت الحساب';

      payRowsHtml = `
        <tr style="background:#f8fafc; font-weight:bold;"><td colspan="5" style="text-align:right;">صافي أعمال مستخلص رقم (${stmt.no})</td><td>${fmtMoneyPlain(d.dueNow)}</td></tr>
        ${prevCarry > 0 ? `<tr><td colspan="5" style="text-align:right;">يُضاف: متبقي من الحساب السابق</td><td style="font-weight:bold;">+ ${fmtMoneyPlain(prevCarry)}</td></tr>` : ''}
        ${prevCarry < 0 ? `<tr><td colspan="5" style="text-align:right;">يُخصم: فائض مدفوع مسبقاً تحت الحساب</td><td style="color:#166534; font-weight:bold;">− ${fmtMoneyPlain(Math.abs(prevCarry))}</td></tr>` : ''}
        ${paidAfter > 0 ? `<tr><td colspan="5" style="text-align:right;">يُخصم: دفعات واصلة${prevSt ? ` بعد مستخلص #${prevSt.no}` : ''}</td><td style="color:#166534; font-weight:bold;">− ${fmtMoneyPlain(paidAfter)}</td></tr>` : ''}`;
    }

    tableHtml = `<table class="pdf-table">
      <thead><tr><th style="width:6%;">م</th><th style="width:42%;">بيان الأعمال الجديدة</th><th style="width:11%;">الوحدة</th><th style="width:13%;">الكمية</th><th style="width:13%;">الفئة</th><th style="width:15%;">الإجمالي</th></tr></thead>
      <tbody>
        ${trs || '<tr><td colspan="6">لا توجد أعمال جديدة في هذا المستخلص</td></tr>'}
        <tr style="font-weight:bold; background:#f1f5f9;"><td colspan="5" style="text-align:right;">إجمالي الأعمال الجديدة في مستخلص #${stmt.no}</td><td>${fmtMoneyPlain(d.currentGrossDelta)}</td></tr>
        ${d.currentRetentionDelta > 0 ? `<tr><td colspan="5" style="text-align:right;">يُخصم: حجز ضمان (${fmtPct(c.retentionPct)})</td><td style="color:#dc2626;">− ${fmtMoneyPlain(d.currentRetentionDelta)}</td></tr>` : ''}
        ${d.currentAdvRecDelta > 0 ? `<tr><td colspan="5" style="text-align:right;">يُخصم: استرداد دفعة مقدمة</td><td style="color:#dc2626;">− ${fmtMoneyPlain(d.currentAdvRecDelta)}</td></tr>` : ''}
        ${taxRows}
        ${extrasRows}
        ${payRowsHtml}
        <tr style="font-weight:bold;"><td colspan="5" style="text-align:right;">${finalLabel}</td><td style="background:#dcfce7; color:#166534; font-size:13px;">${fmtMoneyPlain(Math.abs(finalAmountForTafqeet))}</td></tr>
        <tr><td colspan="6" style="font-weight:bold; color:#1d4ed8;">${core.esc(core.tafqeet(Math.abs(finalAmountForTafqeet)))}</td></tr>
      </tbody>
    </table>`;
  } else {
    // نموذج الحكومة والشركات: تراكمي رسمي (يُخفي البنود التي لم يُنفذ فيها شيء مطلقاً)
    const execLines = d.lines.filter((l) => l.exec > 0 || l.prevExec > 0);
    const trs = execLines.map((l, idx) => `<tr>
      <td>${idx + 1}</td>
      <td class="pdf-note-cell">${core.esc(l.name)}</td>
      <td>${core.esc(l.unit)}</td>
      <td>${isLumpSumUnit(l.unit) ? '100%' : fmtNum(l.qty)}</td>
      <td>${fmtNum(l.price)}</td>
      <td>${fmtQtyByUnit(l.prevExec, l.unit)}</td>
      <td>${fmtQtyByUnit(l.deltaExec, l.unit)}</td>
      <td><strong>${fmtQtyByUnit(l.exec, l.unit)}</strong></td>
      <td><strong>${fmtNum(l.value)}</strong></td>
    </tr>`).join('');

    const extrasRows = d.extras.map((ex) =>
      `<tr><td colspan="7" style="text-align:right;">يُخصم: ${core.esc(ex.label)}</td><td colspan="2" style="color:#dc2626; font-weight:bold;">− ${fmtMoneyPlain(ex.amount)}</td></tr>`
    ).join('');

    const taxRows = `
      ${d.vatClientImpact !== 0 ? `<tr><td colspan="7" style="text-align:right;">${d.vatClientImpact > 0 ? 'يُضاف' : 'يُخصم'}: ضريبة (${fmtPct(d.taxPct)} على الأعمال المستجدة)</td><td colspan="2" style="color:${d.vatClientImpact > 0 ? '#166534' : '#dc2626'}; font-weight:bold;">${d.vatClientImpact > 0 ? '+' : '−'} ${fmtMoneyPlain(Math.abs(d.vatClientImpact))}</td></tr>` : ''}
      ${d.whtAmt > 0 ? `<tr><td colspan="7" style="text-align:right;">يُخصم: ضريبة خصم من المنبع (${fmtPct(d.whtPct)} على الأعمال المستجدة)</td><td colspan="2" style="color:#dc2626; font-weight:bold;">− ${fmtMoneyPlain(d.whtAmt)}</td></tr>` : ''}`;

    tableHtml = `<table class="pdf-table">
      <thead><tr><th style="width:5%;">م</th><th style="width:31%;">بيان الأعمال</th><th style="width:8%;">وحدة</th><th style="width:9%;">عقد</th><th style="width:9%;">فئة</th><th style="width:9%;">سابق</th><th style="width:9%;">مستجد</th><th style="width:9%;">تراكمي</th><th style="width:11%;">الإجمالي</th></tr></thead>
      <tbody>
        ${trs || '<tr><td colspan="9">لا توجد بنود منفّذة في هذا المستخلص</td></tr>'}
        <tr style="font-weight:bold; background:#f1f5f9;"><td colspan="7" style="text-align:right;">إجمالي قيمة الأعمال المنفذة التراكمي</td><td colspan="2">${fmtMoneyPlain(d.gross)}</td></tr>
        ${d.retention > 0 ? `<tr><td colspan="7" style="text-align:right;">يُخصم: حجز ضمان تراكمي (${fmtPct(c.retentionPct)})</td><td colspan="2" style="color:#dc2626;">− ${fmtMoneyPlain(d.retention)}</td></tr>` : ''}
        ${d.advRec > 0 ? `<tr><td colspan="7" style="text-align:right;">يُخصم: استرداد دفعة مقدمة (${fmtPct(c.advancePct)})</td><td colspan="2" style="color:#dc2626;">− ${fmtMoneyPlain(d.advRec)}</td></tr>` : ''}
        ${d.prevNetBeforeExtras > 0 ? `<tr><td colspan="7" style="text-align:right;">يُخصم: صافي المعتمد بالمستخلصات السابقة</td><td colspan="2" style="color:#dc2626;">− ${fmtMoneyPlain(d.prevNetBeforeExtras)}</td></tr>` : ''}
        ${taxRows}
        ${extrasRows}
        <tr style="font-weight:bold;"><td colspan="7" style="text-align:right;">صافي المستحق الصرف في مستخلص رقم (${stmt.no})</td><td colspan="2" style="background:#dcfce7; color:#166534; font-size:13px;">${fmtMoneyPlain(d.dueNow)}</td></tr>
        <tr><td colspan="9" style="font-weight:bold; color:#1d4ed8;">${core.esc(core.tafqeet(d.dueNow))}</td></tr>
      </tbody>
    </table>`;
  }

  const html = `<div class="pdf-doc" dir="rtl">
    ${header}
    <h3 style="text-align:center; color:#1d4ed8; margin:6px 0;">مستخلص رقم (${stmt.no}) — ${core.esc(projNameById(pid))}${draftMark}</h3>
    <p style="text-align:center; font-size:12px; color:#334155; margin:0 0 8px;">العميل: <strong>${core.esc(c.client || '—')}</strong> • التاريخ: <strong>${core.esc(stmt.date || '')}</strong>${stmt.note ? ` • ${core.esc(stmt.note)}` : ''}</p>
    ${tableHtml}
    ${footer}
  </div>`;

  closeErpModal();
  const fileName = `مستخلص-${stmt.no}-${projNameById(pid)}-${stmt.date || core.getLocalDateStr()}.pdf`;
  await shareHtmlAsPdf(btn, html, fileName, `مستخلص رقم ${stmt.no} - ${projNameById(pid)}`);
}

/* ============ مساعد رفع صورة وصل التأمين ============ */
async function uploadGuaranteeReceipt(file) {
  if (!file || !file.size) return null;
  const imgData = await core.compressImage(file, 960, 0.72);
  const { collection, addDoc, serverTimestamp } = core.fs;
  const ref = await addDoc(collection(core.db, 'receipts'), {
    imageData: imgData,
    createdBy: core.getUser().uid,
    workerId: null,
    createdAt: serverTimestamp()
  });
  return ref.id;
}

/* ============ معالجة الأحداث والنماذج ============ */
function bindEvents() {
  document.addEventListener('click', async (e) => {
    if (!core || !core.canAccessErp()) return;

    const sub = e.target.closest('[data-ec-subtab]');
    if (sub) { ui.subTab = sub.dataset.ecSubtab; core.refreshErpView(); return; }

    const stBtn = e.target.closest('[data-ec-stmtid]');
    if (stBtn) { ui.stmtId = stBtn.dataset.ecStmtid; core.refreshErpView(); return; }

    const openProj = e.target.closest('[data-ec-openproj]');
    if (openProj) { core.openErpView('contracts', { projectId: openProj.dataset.ecOpenproj, subTab: 'over' }); return; }

    const mod = e.target.closest('[data-ec-modal]');
    if (mod) { openContractFormModal(mod.dataset.ecModal, mod.dataset.pid, mod.dataset.bid || ''); return; }

    const addDed = e.target.closest('[data-ec-addded]');
    if (addDed) { addExtraDedRow(addDed.dataset.ecAddded); return; }

    const stmtWa = e.target.closest('[data-ec-stmtwa]');
    if (stmtWa) {
      const pid = stmtWa.dataset.pid;
      const st = statementsList.find((x) => x.id === stmtWa.dataset.ecStmtwa);
      if (!st) return;
      const c = getContract(pid);
      const d = calcStatementDue(pid, st);
      const msg = core.renderWaTemplate('statement_cert', {
        no: st.no,
        status: isStatementLocked(st) ? 'موثّق رسمياً' : 'مسودة للمراجعة',
        project: projNameById(pid),
        party: c.client || 'العميل',
        date: st.date || core.getLocalDateStr(),
        gross: fmtMoneyPlain(d.gross),
        due: fmtMoneyPlain(d.dueNow),
        tafqeet: core.tafqeet(d.dueNow)
      });
      core.openWaPreview(`💬 إشعار مستخلص #${st.no}`, msg, '');
      return;
    }

    const stmtCsv = e.target.closest('[data-ec-stmtcsv]');
    if (stmtCsv) {
      const pid = stmtCsv.dataset.ecStmtcsv;
      const sts = getProjectStatements(pid);
      if (!sts.length) { core.showToast('لا توجد مستخلصات للتصدير في هذا المشروع', { error: true }); return; }
      const rows = sts.map((st) => {
        const d = calcStatementDue(pid, st);
        return [st.no, st.date || '', isStatementLocked(st) ? 'موثّق' : 'مسودة', d.gross, d.currentGrossDelta, d.retention, d.vatAmt, d.whtAmt, d.extraDeductionsTotal, d.dueNow, st.note || ''];
      });
      core.exportCsvFile(`statements-${projNameById(pid)}-${core.getLocalDateStr()}.csv`, ['رقم المستخلص', 'التاريخ', 'الحالة', 'التراكمي', 'المستجد', 'حجز الضمان', 'الضريبة', 'خصم منبع', 'استقطاعات', 'صافي المستحق', 'ملاحظة'], rows);
      return;
    }

    // أزرار اختيار الوحدات السريعة
    const pickU = e.target.closest('[data-ec-pickunit]');
    if (pickU) {
      const uid = pickU.dataset.target;
      const val = pickU.dataset.ecPickunit;
      const wrap = document.getElementById(`${uid}_wrap`);
      const inp = document.getElementById(`${uid}_inp`);
      if (wrap && inp) {
        wrap.querySelectorAll('.erp-unit-chip').forEach((b) => b.classList.remove('active'));
        pickU.classList.add('active');
        if (val === '__custom__') {
          inp.classList.remove('hidden');
          inp.value = '';
          inp.focus();
        } else {
          inp.classList.add('hidden');
          inp.value = val;
          if (val === 'مقطوعية') {
            if (pickU.dataset.onpick === 'boqQtyAuto') {
              const qEl = document.getElementById('ecBoqQtyInp');
              if (qEl && !qEl.value) qEl.value = '1';
            } else if (pickU.dataset.onpick === 'coQtyAuto') {
              const qEl = document.getElementById('ecCoNewQty');
              if (qEl) qEl.value = '1';
            }
          }
        }
      }
      return;
    }

    // تبديل شكل PDF (حكومي / أهالي)
    const pdfM = e.target.closest('[data-ec-pdfmode]');
    if (pdfM) {
      const mode = pdfM.dataset.ecPdfmode;
      const inp = document.getElementById('ecPdfModeInp');
      if (inp) inp.value = mode;
      pdfM.parentElement.querySelectorAll('.erp-seg-btn').forEach((b) => b.classList.remove('active'));
      pdfM.classList.add('active');
      const sOpts = document.getElementById('ecPdfSimpleOpts');
      if (sOpts) sOpts.classList.toggle('hidden', mode !== 'simple');
      return;
    }

    // حساب قيمة التأمين بنسبة مئوية اختيارياً
    const calcPct = e.target.closest('[data-ec-calcpct]');
    if (calcPct) {
      const pSel = document.getElementById('ecGuarProjSel');
      const targetPid = pSel ? pSel.value : ui.pid;
      const cv = getContractValue(targetPid);
      if (cv <= 0) { core.showToast('قيمة العقد 0 ج — اكتب المبلغ بالجنيه مباشرة', { error: true }); return; }
      const raw = prompt(`قيمة العقد الحالية: ${fmtMoneyPlain(cv)}\nاكتب النسبة المئوية (مثلاً 5):`, '5');
      const pct = parseFloat(raw || '');
      if (isFinite(pct) && pct > 0) {
        const amtEl = document.getElementById('ecGuarAmtInp');
        if (amtEl) amtEl.value = core.round2(cv * (pct / 100));
      }
      return;
    }

    // إضافة بند سريع للمقايسة من داخل شاشة إنشاء/تعديل المستخلص
    const qbBtn = e.target.closest('[data-ec-quickboq]');
    if (qbBtn) {
      const pid = qbBtn.dataset.ecQuickboq;
      const name = String(document.getElementById('ecQbName')?.value || '').trim();
      const unit = String(document.getElementById('ecQbUnit')?.value || 'م²').trim();
      const qty = core.round2(Number(document.getElementById('ecQbQty')?.value || (isLumpSumUnit(unit) ? 1 : 0)));
      const price = core.round2(Number(document.getElementById('ecQbPrice')?.value || 0));
      if (!name || qty <= 0) { core.showToast('أدخل اسم البند وكمية العقد أولاً', { error: true }); return; }
      await core.withBusy(qbBtn, '...', async () => {
        const c = getContract(pid);
        const newItem = { id: genId('boq'), name, unit, qty, price };
        c.boq.push(newItem);
        await saveContractDoc(pid, c, `إضافة بند سريع من المستخلص: ${name}`);
        // إضافة الصف فوراً لنموذج المستخلص المفتوح دون فقدان ما كتبه المستخدم
        const rowsBox = document.getElementById('ecStmtRowsBox');
        if (rowsBox) {
          const isLump = isLumpSumUnit(unit);
          const wrap = document.createElement('div');
          wrap.innerHTML = `<div class="erp-pick-row" data-pick-row="${core.esc(newItem.id)}">
            <div class="erp-pick-head">
              <label class="erp-pick-check">
                <input type="checkbox" name="inc_${core.esc(newItem.id)}" value="1" checked data-ec-picktoggle="${core.esc(newItem.id)}" data-pid="${core.esc(pid)}">
                <span>${core.esc(newItem.name)}</span>
              </label>
              <div><span class="erp-chip">${core.esc(newItem.unit)}</span> <span class="erp-chip red hidden" data-over-badge="${core.esc(newItem.id)}">⚠️ تجاوز العقد</span></div>
            </div>
            <div class="between" style="font-size:11px; color:var(--muted); margin-top:4px;"><span>عقد: ${isLump ? '100%' : fmtNum(newItem.qty)} × ${fmtMoneyPlain(newItem.price)} | سابق: 0</span></div>
            <div class="erp-pct-wrap">
              <input type="number" step="any" min="0" name="q_${core.esc(newItem.id)}" value="" data-ec-stmtlive="${core.esc(pid)}" data-lump="${isLump ? '1' : '0'}" placeholder="${isLump ? 'نسبة الإنجاز %' : 'الكمية المنفذة'}">
              ${isLump ? '<span class="erp-pct-suffix">%</span>' : ''}
            </div>
          </div>`;
          rowsBox.appendChild(wrap.firstElementChild);
        }
        document.getElementById('ecQbName').value = '';
        document.getElementById('ecQbQty').value = '';
        document.getElementById('ecQbPrice').value = '';
        document.getElementById('ecQuickBoqInStmt')?.classList.add('hidden');
        core.showToast('✅ أُضيف البند للمقايسة ونزل في المستخلص');
      });
      return;
    }

    // توثيق مستخلص (مسودة -> موثّق رسمياً) — للمدير فقط
    const lockBtn = e.target.closest('[data-ec-lockstmt]');
    if (lockBtn && core.isAdmin()) {
      const sid = lockBtn.dataset.ecLockstmt, pid = lockBtn.dataset.pid;
      const st = statementsList.find((x) => x.id === sid);
      if (!st) return;
      if (!confirm(`توثيق مستخلص #${st.no} رسمياً؟\nسيدخل فوراً في «مستحق معتمد عند العميل» وملف الضرائب.`)) return;
      await core.withBusy(lockBtn, 'جاري التوثيق...', async () => {
        const { doc, writeBatch, serverTimestamp } = core.fs;
        const batch = writeBatch(core.db);
        const upd = {
          status: 'locked',
          lockedAtDate: core.getLocalDateStr(),
          lockedBy: core.getUser().uid,
          lockedByName: core.getUserName(),
          updatedAt: serverTimestamp()
        };
        batch.update(doc(core.db, 'project_statements', sid), upd);
        core.addAuditToBatch(batch, 'update', 'project_statements', sid, st, { ...st, ...upd }, `توثيق مستخلص #${st.no} — ${projNameById(pid)}`);
        await batch.commit();
        core.showToast(`🔒 تم توثيق مستخلص #${st.no} رسمياً`);
      });
      return;
    }

    // فك توثيق آخر مستخلص فقط — للمدير فقط
    const unlockBtn = e.target.closest('[data-ec-unlockstmt]');
    if (unlockBtn && core.isAdmin()) {
      const sid = unlockBtn.dataset.ecUnlockstmt, pid = unlockBtn.dataset.pid;
      const sts = getProjectStatements(pid);
      const st = statementsList.find((x) => x.id === sid);
      if (!st || !sts.length || sts[sts.length - 1].id !== sid) {
        core.showToast('يمكن فك توثيق آخر مستخلص فقط لحماية التسلسل التراكمي', { error: true });
        return;
      }
      if (!confirm(`فك توثيق مستخلص #${st.no} لإعادته إلى «مسودة» وتعديله؟`)) return;
      await core.withBusy(unlockBtn, '...', async () => {
        const { doc, writeBatch, serverTimestamp } = core.fs;
        const batch = writeBatch(core.db);
        const upd = { status: 'draft', updatedAt: serverTimestamp() };
        batch.update(doc(core.db, 'project_statements', sid), upd);
        core.addAuditToBatch(batch, 'update', 'project_statements', sid, st, { ...st, ...upd }, `فك توثيق مستخلص #${st.no} — ${projNameById(pid)}`);
        await batch.commit();
        core.showToast(`🔓 أُعيد مستخلص #${st.no} إلى «مسودة» للتعديل`);
      });
      return;
    }

    const delBoq = e.target.closest('[data-ec-delboq]');
    if (delBoq) {
      const pid = delBoq.dataset.pid, bid = delBoq.dataset.ecDelboq;
      if (!confirm('حذف هذا البند من المقايسة؟')) return;
      const c = getContract(pid);
      c.boq = c.boq.filter((b) => b.id !== bid);
      await core.withBusy(delBoq, '...', async () => {
        await saveContractDoc(pid, c, `حذف بند من مقايسة ${projNameById(pid)}`);
        core.showToast('تم حذف البند ومزامنة الموقع');
      });
      return;
    }

    const delCo = e.target.closest('[data-ec-delco]');
    if (delCo && core.isAdmin()) {
      const pid = delCo.dataset.pid, cid = delCo.dataset.ecDelco;
      if (!confirm('حذف هذا الأمر التغييري؟ سيتعدل إجمالي العقد والميزانية تلقائياً.')) return;
      const c = getContract(pid);
      const target = c.changeOrders.find((x) => x.id === cid);
      if (target && Number(target.budgetDelta || 0) !== 0 && target.budgetGroup) {
        c.budget[target.budgetGroup] = Math.max(0, core.round2(Number(c.budget[target.budgetGroup] || 0) - Number(target.budgetDelta || 0)));
      }
      c.changeOrders = c.changeOrders.filter((x) => x.id !== cid);
      await core.withBusy(delCo, '...', async () => {
        await saveContractDoc(pid, c, `حذف أمر تغييري من ${projNameById(pid)}`);
        core.showToast('تم حذف الأمر التغييري');
      });
      return;
    }

    const delStmt = e.target.closest('[data-ec-delstmt]');
    if (delStmt && core.isAdmin()) {
      const sid = delStmt.dataset.ecDelstmt, pid = delStmt.dataset.pid;
      if (!confirm('حذف هذا المستخلص نهائياً؟ (لن يحذف أي دفعة نقدية مسجلة في v14)')) return;
      await core.withBusy(delStmt, '...', async () => {
        const { doc, writeBatch } = core.fs;
        const beforeObj = statementsList.find((x) => x.id === sid);
        const batch = writeBatch(core.db);
        batch.delete(doc(core.db, 'project_statements', sid));
        core.addAuditToBatch(batch, 'delete', 'project_statements', sid, beforeObj, null, `حذف مستخلص #${beforeObj?.no || ''} (${projNameById(pid)})`);
        await batch.commit();
        ui.stmtId = null;
        core.showToast('تم حذف المستخلص');
      });
      return;
    }

    const delG = e.target.closest('[data-ec-delguar]');
    if (delG && core.isAdmin()) {
      const pid = delG.dataset.pid, gid = delG.dataset.ecDelguar;
      if (!confirm('حذف هذا التأمين؟ (سيُحذف قيد الخزينة المرتبط به إن وجد)')) return;
      const c = getContract(pid);
      const target = c.guarantees.find((g) => g.id === gid);
      c.guarantees = c.guarantees.filter((g) => g.id !== gid);
      await core.withBusy(delG, '...', async () => {
        const { doc, writeBatch } = core.fs;
        await saveContractDoc(pid, c, `حذف تأمين من ${projNameById(pid)}`);
        if (target?.treasuryEntryIds && Array.isArray(target.treasuryEntryIds) && target.treasuryEntryIds.length) {
          const b = writeBatch(core.db);
          target.treasuryEntryIds.forEach((tid) => b.delete(doc(core.db, 'treasury_entries', tid)));
          await b.commit();
        }
        core.showToast('تم حذف التأمين');
      });
    }
  });

  document.addEventListener('change', async (e) => {
    if (!core || !core.canAccessErp()) return;

    if (e.target.matches('[data-ec-action="selectProj"]')) {
      ui.pid = e.target.value; ui.stmtId = null; core.refreshErpView();
    } else if (e.target.matches('[data-ec-action="selectStmtProj"]')) {
      ui.stmtPid = e.target.value; ui.stmtId = null; core.refreshErpView();
    } else if (e.target.matches('[data-ec-togglelock]')) {
      const pid = e.target.dataset.ecTogglelock;
      const c = getContract(pid);
      c.strictQtyLock = e.target.checked;
      await saveContractDoc(pid, c, `${c.strictQtyLock ? 'تفعيل' : 'إلغاء'} قفل كميات العقد في ${projNameById(pid)}`);
      core.showToast(c.strictQtyLock ? '🔒 تم تفعيل قفل الكميات على حد العقد' : '⚠️ تم إلغاء القفل (تحذير أحمر فقط)');
    } else if (e.target.matches('[data-ec-picktoggle]')) {
      const bid = e.target.dataset.ecPicktoggle;
      const pid = e.target.dataset.pid;
      const form = document.getElementById('ecStmtForm');
      if (!form) return;
      const row = form.querySelector(`[data-pick-row="${bid}"]`);
      const inp = form.querySelector(`[name="q_${bid}"]`);
      const on = e.target.checked;
      if (row) row.classList.toggle('excluded', !on);
      if (inp) {
        inp.disabled = !on;
        if (on && !inp.value) {
          const c = getContract(pid);
          const siteQ = Number(c.approvedSiteQtys?.[bid] || 0);
          const isLump = inp.dataset.lump === '1';
          if (siteQ > 0) inp.value = isLump ? core.round2(siteQ * 100) : siteQ;
        }
      }
      updateStmtLivePreview(pid);
    } else if (e.target.matches('[data-ec-stmtlive]')) {
      updateStmtLivePreview(e.target.dataset.ecStmtlive);
    } else if (e.target.matches('[data-ec-guarmethod]')) {
      const m = e.target.value;
      const isLg = m === 'lg';
      document.getElementById('ecGuarBankBox')?.classList.toggle('hidden', !isLg);
      document.getElementById('ecGuarCoverBox')?.classList.toggle('hidden', !isLg);
      const bInp = document.getElementById('ecGuarBankInp');
      const nInp = document.getElementById('ecGuarNoInp');
      const eInp = document.getElementById('ecGuarExpInp');
      const eLbl = document.getElementById('ecGuarExpLbl');
      const nLbl = document.getElementById('ecGuarNoLbl');
      if (bInp) bInp.required = isLg;
      if (nInp) nInp.required = isLg;
      if (eInp) eInp.required = isLg;
      if (eLbl) eLbl.innerText = isLg ? 'تاريخ الانتهاء (إجباري)' : 'تاريخ الاسترداد المتوقع (اختياري)';
      if (nLbl) nLbl.innerText = isLg ? 'رقم خطاب الضمان' : 'رقم الوصل / الإيصال / الشيك (اختياري)';
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target.matches('[data-ec-stmtlive]')) {
      updateStmtLivePreview(e.target.dataset.ecStmtlive);
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-ec-form]');
    if (!form || !core || !core.canAccessErp()) return;
    e.preventDefault();
    const kind = form.dataset.ecForm;
    const pid = form.dataset.pid;
    const fd = new FormData(form);
    const btn = form.querySelector('button[type="submit"]');

    await core.withBusy(btn, 'جاري الحفظ...', async () => {
      if (kind === 'editContract') {
        const c = getContract(pid);
        c.client = String(fd.get('client') || '').trim();
        c.location = String(fd.get('location') || '').trim();
        c.status = String(fd.get('status') || 'جارٍ التنفيذ');
        c.startDate = String(fd.get('startDate') || '');
        c.advancePct = Math.max(0, Math.min(90, Number(fd.get('advancePct') || 0)));
        c.retentionPct = Math.max(0, Math.min(25, Number(fd.get('retentionPct') || 0)));
        c.defaultPdfMode = fd.get('defaultPdfMode') === 'simple' ? 'simple' : 'official';
        c.taxPct = Math.max(0, Math.min(50, Number(fd.get('taxPct') || 0)));
        c.whtPct = Math.max(0, Math.min(25, Number(fd.get('whtPct') || 0)));
        c.taxInclusive = fd.get('taxInclusive') === '1';
        c.taxWithheldByClient = fd.get('taxWithheldByClient') !== '0';
        c.strictQtyLock = fd.get('strictQtyLock') === '1';
        await saveContractDoc(pid, c, `تحديث بيانات عقد ${projNameById(pid)}`);
        closeErpModal();
        core.showToast('✅ تم حفظ بيانات العقد والضرائب');
      } else if (kind === 'saveBoq') {
        const c = getContract(pid);
        const bid = form.dataset.bid;
        const unit = String(fd.get('unit') || 'مقطوعية').trim();
        const item = {
          id: bid || genId('boq'),
          name: String(fd.get('name') || '').trim(),
          unit,
          qty: core.round2(Number(fd.get('qty') || (isLumpSumUnit(unit) ? 1 : 0))),
          price: core.round2(Number(fd.get('price') || 0))
        };
        if (!item.name || item.qty <= 0) throw new Error('أدخل اسم البند وكمية أكبر من صفر');
        if (bid) c.boq = c.boq.map((b) => b.id === bid ? item : b);
        else c.boq.push(item);
        await saveContractDoc(pid, c, `${bid ? 'تعديل' : 'إضافة'} بند مقايسة: ${item.name}`);
        closeErpModal();
        core.showToast('✅ تم حفظ البند ومزامنته مع الموقع (بدون سعر)');
      } else if (kind === 'addCo') {
        const c = getContract(pid);
        const coKind = String(fd.get('kind') || 'qty');
        const desc = String(fd.get('desc') || '').trim();
        const date = String(fd.get('date') || core.getLocalDateStr());
        const budgetDelta = core.round2(Number(fd.get('budgetDelta') || 0));
        const budgetGroup = String(fd.get('budgetGroup') || COST_GROUPS[0]);
        let items = [];
        if (coKind === 'new') {
          const nname = String(fd.get('nname') || '').trim();
          const nunit = String(fd.get('nunit') || 'مقطوعية').trim();
          const nqty = core.round2(Number(fd.get('nqty') || (isLumpSumUnit(nunit) ? 1 : 0)));
          const nprice = core.round2(Math.abs(Number(fd.get('nprice') || 0)));
          const nsign = Number(fd.get('nsign') || 1) < 0 ? -1 : 1;
          if (!nname || nqty <= 0) throw new Error('أدخل اسم البند المستحدث وكميته');
          items = [{ newItem: { id: genId('boq'), name: nname, unit: nunit, qty: nqty, price: nprice }, delta: nqty, sign: nsign }];
        } else {
          const boqId = String(fd.get('boqId') || '');
          const delta = core.round2(Number(fd.get('delta') || 0));
          if (!boqId || delta === 0) throw new Error('أدخل التغيير في الكمية (لا يساوي صفراً)');
          items = [{ boqId, delta }];
        }
        const no = c.changeOrders.length + 1;
        c.changeOrders.push({ id: genId('co'), no, date, desc, items, budgetDelta, budgetGroup });
        if (budgetDelta !== 0 && COST_GROUPS.includes(budgetGroup)) {
          c.budget[budgetGroup] = Math.max(0, core.round2(Number(c.budget[budgetGroup] || 0) + budgetDelta));
        }
        await saveContractDoc(pid, c, `أمر تغييري #${no} في ${projNameById(pid)}: ${desc}`);
        closeErpModal();
        core.showToast(`✅ تم اعتماد الأمر التغييري #${no}${budgetDelta !== 0 ? ' وتحديث الميزانية' : ''}`);
      } else if (kind === 'newStmt' || kind === 'editStmt') {
        const c = getContract(pid);
        const { qtys, overItems } = collectQtysFromStmtForm(pid, form);
        if (c.strictQtyLock && overItems.length) {
          throw new Error(`قفل الكميات مفعّل لهذا المشروع! البند «${overItems[0].name}» تجاوز حد العقد.`);
        }
        const date = String(fd.get('date') || core.getLocalDateStr());
        const note = String(fd.get('note') || '').trim();
        const extraDeductions = readExtraDedsFromForm();
        const taxPct = Math.max(0, Math.min(50, Number(fd.get('taxPct') ?? c.taxPct ?? 0)));
        const whtPct = Math.max(0, Math.min(25, Number(fd.get('whtPct') ?? c.whtPct ?? 0)));
        const taxInclusive = fd.get('taxInclusive') === '1';
        const taxWithheldByClient = fd.get('taxWithheldByClient') !== '0';

        const { collection, doc, writeBatch, serverTimestamp } = core.fs;
        const batch = writeBatch(core.db);

        // تحديث كميات الموقع لتعكس الأعلى فقط (دون مسح أي بند مؤجّل من الموقع!)
        const nextApproved = { ...(c.approvedSiteQtys || {}) };
        Object.entries(qtys).forEach(([bid, q]) => {
          nextApproved[bid] = Math.max(Number(nextApproved[bid] || 0), Number(q || 0));
        });
        c.approvedSiteQtys = nextApproved;

        if (kind === 'editStmt') {
          const sid = form.dataset.sid;
          const beforeObj = statementsList.find((x) => x.id === sid);
          if (!beforeObj || isStatementLocked(beforeObj)) throw new Error('لا يمكن تعديل مستخلص موثّق');
          const updPayload = {
            projectId: pid,
            no: Number(beforeObj.no),
            date,
            qtys,
            extraDeductions,
            note,
            taxPct,
            whtPct,
            taxInclusive,
            taxWithheldByClient,
            status: 'draft',
            updatedAt: serverTimestamp()
          };
          batch.update(doc(core.db, 'project_statements', sid), updPayload);
          batch.set(doc(core.db, 'project_contracts', pid), { ...c, updatedBy: core.getUser().uid, updatedByName: core.getUserName(), updatedAt: serverTimestamp() });
          batch.set(doc(core.db, 'project_site_boq', pid), buildSiteBoqPayload(pid, c));
          core.addAuditToBatch(batch, 'update', 'project_statements', sid, beforeObj, { ...beforeObj, ...updPayload }, `تعديل مسودة مستخلص #${beforeObj.no} — ${projNameById(pid)}`);
          await batch.commit();
          ui.stmtId = sid;
          closeErpModal();
          core.showToast(`✅ تم حفظ تعديلات مستخلص #${beforeObj.no}`);
        } else {
          const sts = getProjectStatements(pid);
          const no = sts.length + 1;
          const stRef = doc(collection(core.db, 'project_statements'));
          const payload = {
            projectId: pid,
            projectName: projNameById(pid),
            no,
            date,
            qtys,
            extraDeductions,
            note,
            taxPct,
            whtPct,
            taxInclusive,
            taxWithheldByClient,
            status: 'draft',
            createdBy: core.getUser().uid,
            createdByName: core.getUserName(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          };
          batch.set(stRef, payload);
          batch.set(doc(core.db, 'project_contracts', pid), { ...c, updatedBy: core.getUser().uid, updatedByName: core.getUserName(), updatedAt: serverTimestamp() });
          batch.set(doc(core.db, 'project_site_boq', pid), buildSiteBoqPayload(pid, c));
          core.addAuditToBatch(batch, 'create', 'project_statements', stRef.id, null, payload, `إنشاء مسودة مستخلص #${no} — ${projNameById(pid)}`);
          await batch.commit();
          ui.stmtId = stRef.id;
          closeErpModal();
          core.showToast(`📝 تم حفظ مستخلص #${no} كمسودة — عدّل عليه ووثّقه وقت الاعتماد`);
        }
      } else if (kind === 'runPdfStmt') {
        const sid = form.dataset.sid;
        const mode = String(fd.get('pdfMode') || 'official');
        const showPayments = fd.get('showPayments') === '1';
        await generateStatementPdf(null, pid, sid, mode, showPayments);
      } else if (kind === 'clientPay') {
        if (!core.isAdmin()) throw new Error('تسجيل الدفعات النقدية للمدير فقط');
        const amount = Math.max(0, core.round2(Number(fd.get('amount') || 0)));
        const dedExp = Math.max(0, core.round2(Number(fd.get('dedExp') || 0)));
        const dedTax = Math.max(0, core.round2(Number(fd.get('dedTax') || 0)));
        const dedTot = core.round2(dedExp + dedTax);
        const dedNote = String(fd.get('dedNote') || '').trim();
        if (amount <= 0 && dedTot <= 0) throw new Error('أدخل المبلغ المستلم أو قيمة الاستقطاعات');
        const txDate = String(fd.get('date') || core.getLocalDateStr());
        const paymentMethod = String(fd.get('method') || 'تحويل بنكي');
        const bankAccountId = String(fd.get('bankAccountId') || '');
        const bankAccountName = getBankNameById(bankAccountId);
        const statementId = String(fd.get('statementId') || '') || null;
        const note = String(fd.get('note') || '').trim() || `دفعة من العميل (${paymentMethod})`;
        const { collection, doc, writeBatch, serverTimestamp } = core.fs;
        const txRef = doc(collection(core.db, 'transactions'));
        const payload = {
          type: 'in',
          category: 'income',
          paymentMethod,
          ...(statementId ? { statementId } : {}),
          ...(bankAccountId ? { bankAccountId, bankAccountName } : {}),
          ...(dedTot > 0 ? {
            orderDeductionAmt: dedTot,
            orderDeductionExpAmt: dedExp,
            orderDeductionTaxAmt: dedTax,
            orderDeductionNote: dedNote || 'استقطاعات أمر الدفع'
          } : {}),
          projectId: pid,
          project: projNameById(pid),
          accountId: null,
          accountName: '',
          workerId: null,
          workerName: '',
          txDate,
          amount,
          note: `${note} (${paymentMethod})`,
          deleted: false,
          status: 'approved',
          createdBy: core.getUser().uid,
          createdByName: core.getUserName(),
          createdByRole: core.getUserRole(),
          clientTs: Date.now(),
          receiptId: null,
          hasReceipt: false,
          createdAt: serverTimestamp()
        };
        const batch = writeBatch(core.db);
        batch.set(txRef, payload);
        core.addAuditToBatch(batch, 'create', 'transactions', txRef.id, null, payload, `تحصيل دفعة عميل (${projNameById(pid)}): ${fmtMoneyPlain(amount)}${dedTot > 0 ? ` + استقطاع ${fmtMoneyPlain(dedTot)}` : ''}`);
        await batch.commit();
        closeErpModal();
        core.showToast(`✅ تم تسجيل الدفعة (${fmtMoneyPlain(amount)})${dedTot > 0 ? ' وتسوية استقطاعات الصرف' : ''}`);
      } else if (kind === 'releaseRet') {
        if (!core.isAdmin()) throw new Error('استرداد حجز الضمان للمدير فقط');
        const amount = Math.max(0, core.round2(Number(fd.get('amount') || 0)));
        const dedAmt = Math.max(0, core.round2(Number(fd.get('dedAmt') || 0)));
        if (amount <= 0 && dedAmt <= 0) throw new Error('أدخل المبلغ المسترد');
        const txDate = String(fd.get('date') || core.getLocalDateStr());
        const bankAccountId = String(fd.get('bankAccountId') || '');
        const bankAccountName = getBankNameById(bankAccountId);
        const note = String(fd.get('note') || `استرداد حجز ضمان - ${projNameById(pid)}`).trim();
        const { collection, doc, writeBatch, serverTimestamp } = core.fs;
        const txRef = doc(collection(core.db, 'transactions'));
        const payload = {
          type: 'in',
          category: 'income',
          isRetentionRelease: true,
          paymentMethod: bankAccountName || 'تحويل بنكي',
          ...(bankAccountId ? { bankAccountId, bankAccountName } : {}),
          ...(dedAmt > 0 ? {
            orderDeductionAmt: dedAmt,
            orderDeductionExpAmt: dedAmt,
            orderDeductionTaxAmt: 0,
            orderDeductionNote: 'خصم عند رد حجز الضمان'
          } : {}),
          projectId: pid,
          project: projNameById(pid),
          accountId: null,
          accountName: '',
          workerId: null,
          workerName: '',
          txDate,
          amount,
          note,
          deleted: false,
          status: 'approved',
          createdBy: core.getUser().uid,
          createdByName: core.getUserName(),
          createdByRole: core.getUserRole(),
          clientTs: Date.now(),
          receiptId: null,
          hasReceipt: false,
          createdAt: serverTimestamp()
        };
        const batch = writeBatch(core.db);
        batch.set(txRef, payload);
        core.addAuditToBatch(batch, 'create', 'transactions', txRef.id, null, payload, `استرداد حجز ضمان (${projNameById(pid)}): ${fmtMoneyPlain(amount)}`);
        await batch.commit();
        closeErpModal();
        core.showToast('✅ تم تسجيل استرداد حجز الضمان');
      } else if (kind === 'addGuar' || kind === 'editGuar') {
        const isEdit = kind === 'editGuar';
        const targetPid = isEdit ? pid : String(fd.get('projectId') || pid);
        const c = getContract(targetPid);
        const gid = isEdit ? form.dataset.gid : genId('lg');
        const oldG = isEdit ? c.guarantees.find((x) => x.id === gid) : null;
        const amount = core.round2(Number(fd.get('amount') || 0));
        if (amount <= 0) throw new Error('أدخل قيمة التأمين بالجنيه');
        const method = String(fd.get('method') || 'cash');
        const bankCoverRaw = Number(fd.get('bankCoverAmt') || 0);
        const bankCoverAmt = method === 'lg' && bankCoverRaw > 0 ? core.round2(bankCoverRaw) : 0;
        const deductNow = core.isAdmin() && fd.get('deductNow') === '1';
        const bankAccountId = deductNow ? String(fd.get('bankAccountId') || '') : '';
        const bankAccountName = getBankNameById(bankAccountId);
        const payDate = String(fd.get('payDate') || core.getLocalDateStr());

        const file = fd.get('receiptFile');
        const receiptId = (file && file.size > 0) ? await uploadGuaranteeReceipt(file) : (oldG?.receiptId || null);

        let treasuryEntryIds = Array.isArray(oldG?.treasuryEntryIds) ? [...oldG.treasuryEntryIds] : [];
        let newOutId = null;
        const { collection, doc, writeBatch, serverTimestamp } = core.fs;

        if (core.isAdmin()) {
          const outAmt = (method === 'lg' && bankCoverAmt > 0) ? bankCoverAmt : amount;
          // إذا كان تعديلاً وكان له قيد قديم نحدّثه أو نحذفه
          if (isEdit && oldG?.outTreasuryEntryId) {
            const tb = writeBatch(core.db);
            if (deductNow && bankAccountId) {
              tb.update(doc(core.db, 'treasury_entries', oldG.outTreasuryEntryId), {
                bankAccountId,
                bankAccountName,
                amount: outAmt,
                txDate: payDate,
                note: `${String(fd.get('type') || 'تأمين')} — ${projNameById(targetPid)}`
              });
              newOutId = oldG.outTreasuryEntryId;
            } else {
              tb.delete(doc(core.db, 'treasury_entries', oldG.outTreasuryEntryId));
              treasuryEntryIds = treasuryEntryIds.filter((id) => id !== oldG.outTreasuryEntryId);
            }
            await tb.commit();
          } else if (deductNow && bankAccountId) {
            const tRef = doc(collection(core.db, 'treasury_entries'));
            const tb = writeBatch(core.db);
            tb.set(tRef, {
              kind: 'guarantee_out',
              direction: 'out',
              bankAccountId,
              bankAccountName,
              projectId: targetPid,
              projectName: projNameById(targetPid),
              guaranteeId: gid,
              amount: outAmt,
              txDate: payDate,
              note: `${String(fd.get('type') || 'تأمين')} — ${projNameById(targetPid)}`,
              createdBy: core.getUser().uid,
              createdByName: core.getUserName(),
              createdAt: serverTimestamp()
            });
            await tb.commit();
            treasuryEntryIds.push(tRef.id);
            newOutId = tRef.id;
          }
        }

        const nextG = {
          id: gid,
          type: String(fd.get('type') || 'تأمين ابتدائي'),
          method,
          amount,
          pct: getContractValue(targetPid) > 0 ? core.round2((amount / getContractValue(targetPid)) * 100) : 0,
          payDate,
          expiry: String(fd.get('expiry') || ''),
          recipient: String(fd.get('recipient') || '').trim(),
          bank: method === 'lg' ? String(fd.get('bank') || '').trim() : '',
          no: String(fd.get('no') || '').trim(),
          bankCoverAmt,
          note: String(fd.get('note') || '').trim(),
          receiptId,
          deductedFromTreasury: Boolean(deductNow && bankAccountId),
          bankAccountId: bankAccountId || oldG?.bankAccountId || '',
          outTreasuryEntryId: newOutId,
          treasuryEntryIds,
          released: Boolean(oldG?.released),
          refundedAmt: oldG?.refundedAmt,
          refundDedAmt: oldG?.refundDedAmt
        };

        if (isEdit) c.guarantees = c.guarantees.map((x) => x.id === gid ? nextG : x);
        else c.guarantees.push(nextG);

        await saveContractDoc(targetPid, c, `${isEdit ? 'تعديل' : 'إضافة'} ${nextG.type} (${fmtMoneyPlain(amount)}) — ${projNameById(targetPid)}`);
        closeErpModal();
        core.showToast(`✅ تم حفظ ${nextG.type}`);
      } else if (kind === 'upgradeGuar') {
        const gid = form.dataset.gid;
        const c = getContract(pid);
        const g = c.guarantees.find((x) => x.id === gid);
        if (!g) return;
        const diffAmt = core.round2(Math.max(0, Number(fd.get('diffAmt') || 0)));
        const date = String(fd.get('date') || core.getLocalDateStr());
        const expiry = String(fd.get('expiry') || g.expiry || '');
        const deductNow = core.isAdmin() && fd.get('deductNow') === '1' && diffAmt > 0;
        const bankAccountId = deductNow ? String(fd.get('bankAccountId') || '') : '';
        const bankAccountName = getBankNameById(bankAccountId);

        const treasuryEntryIds = Array.isArray(g.treasuryEntryIds) ? [...g.treasuryEntryIds] : [];
        if (deductNow && bankAccountId) {
          const { collection, doc, writeBatch, serverTimestamp } = core.fs;
          const tRef = doc(collection(core.db, 'treasury_entries'));
          const tb = writeBatch(core.db);
          tb.set(tRef, {
            kind: 'guarantee_out',
            direction: 'out',
            bankAccountId,
            bankAccountName,
            projectId: pid,
            projectName: projNameById(pid),
            guaranteeId: gid,
            amount: diffAmt,
            txDate: date,
            note: `استكمال تأمين ابتدائي إلى نهائي — ${projNameById(pid)}`,
            createdBy: core.getUser().uid,
            createdByName: core.getUserName(),
            createdAt: serverTimestamp()
          });
          await tb.commit();
          treasuryEntryIds.push(tRef.id);
        }

        const newTotal = core.round2(getGuaranteeAmount(pid, g) + diffAmt);
        const updated = {
          ...g,
          type: 'تأمين نهائي',
          amount: newTotal,
          expiry,
          treasuryEntryIds,
          note: `${g.note ? g.note + ' | ' : ''}استُكمل لنهائي بتاريخ ${date} (+${fmtMoneyPlain(diffAmt)})`
        };
        c.guarantees = c.guarantees.map((x) => x.id === gid ? updated : x);
        await saveContractDoc(pid, c, `استكمال تأمين إلى نهائي (${fmtMoneyPlain(newTotal)}) — ${projNameById(pid)}`);
        closeErpModal();
        core.showToast(`✅ تم التحويل إلى تأمين نهائي بإجمالي ${fmtMoneyPlain(newTotal)}`);
      } else if (kind === 'refundGuar') {
        const gid = form.dataset.gid;
        const c = getContract(pid);
        const g = c.guarantees.find((x) => x.id === gid);
        if (!g) return;
        const origAmt = getGuaranteeAmount(pid, g);
        const expectedBack = (g.method === 'lg' && Number(g.bankCoverAmt || 0) > 0) ? Number(g.bankCoverAmt) : origAmt;
        const refundedAmt = core.round2(Math.max(0, Number(fd.get('refundedAmt') || 0)));
        const refundDedAmt = core.round2(Math.max(0, expectedBack - refundedAmt));
        const date = String(fd.get('date') || core.getLocalDateStr());
        const dedNote = String(fd.get('dedNote') || '').trim();
        const bankAccountId = core.isAdmin() ? String(fd.get('bankAccountId') || '') : '';
        const bankAccountName = getBankNameById(bankAccountId);

        const treasuryEntryIds = Array.isArray(g.treasuryEntryIds) ? [...g.treasuryEntryIds] : [];
        const { collection, doc, writeBatch, serverTimestamp } = core.fs;

        if (core.isAdmin()) {
          const tb = writeBatch(core.db);
          let hasWrites = false;
          if (refundedAmt > 0 && bankAccountId) {
            const tRef = doc(collection(core.db, 'treasury_entries'));
            tb.set(tRef, {
              kind: 'guarantee_in',
              direction: 'in',
              bankAccountId,
              bankAccountName,
              projectId: pid,
              projectName: projNameById(pid),
              guaranteeId: gid,
              amount: refundedAmt,
              txDate: date,
              note: `استرداد ${normalizeGuaranteeType(g.type)} — ${projNameById(pid)}`,
              createdBy: core.getUser().uid,
              createdByName: core.getUserName(),
              createdAt: serverTimestamp()
            });
            treasuryEntryIds.push(tRef.id);
            hasWrites = true;
          }
          // تسجيل الفرق المخصوم تلقائياً كمصروف على المشروع ليكون صافي الربح دقيقاً
          if (refundDedAmt > 0) {
            const expRef = doc(collection(core.db, 'transactions'));
            const expPayload = {
              type: 'out',
              category: 'general',
              costGroup: 'مصاريف موقع',
              guaranteeId: gid,
              projectId: pid,
              project: projNameById(pid),
              accountId: null,
              accountName: '',
              workerId: null,
              workerName: '',
              txDate: date,
              amount: refundDedAmt,
              note: `خصم عند استرداد ${normalizeGuaranteeType(g.type)}${dedNote ? ': ' + dedNote : ''}`,
              deleted: false,
              status: 'approved',
              createdBy: core.getUser().uid,
              createdByName: core.getUserName(),
              createdByRole: core.getUserRole(),
              clientTs: Date.now(),
              receiptId: null,
              hasReceipt: false,
              createdAt: serverTimestamp()
            };
            tb.set(expRef, expPayload);
            core.addAuditToBatch(tb, 'create', 'transactions', expRef.id, null, expPayload, `خصم استرداد تأمين (${projNameById(pid)}): ${fmtMoneyPlain(refundDedAmt)}`);
            hasWrites = true;
          }
          if (hasWrites) await tb.commit();
        }

        c.guarantees = c.guarantees.map((x) => x.id === gid ? {
          ...x,
          released: true,
          releasedDate: date,
          refundedAmt,
          refundDedAmt,
          treasuryEntryIds
        } : x);
        await saveContractDoc(pid, c, `استرداد ${normalizeGuaranteeType(g.type)} (${fmtMoneyPlain(refundedAmt)}) — ${projNameById(pid)}`);
        closeErpModal();
        core.showToast(`✅ تم استرداد التأمين${refundDedAmt > 0 ? ` وتسجيل فرق ${fmtMoneyPlain(refundDedAmt)} كمصروف على المشروع` : ''}`);
      } else if (kind === 'editPhases') {
        const c = getContract(pid);
        const count = Number(fd.get('phCount') || 0);
        const nextPh = [];
        for (let i = 0; i < count; i++) {
          nextPh.push({
            id: c.phases[i]?.id || genId('ph'),
            name: String(fd.get(`ph_name_${i}`) || `مرحلة ${i + 1}`).trim(),
            planned: Math.max(0, Math.min(100, Number(fd.get(`ph_plan_${i}`) || 0))),
            actual: Math.max(0, Math.min(100, Number(fd.get(`ph_act_${i}`) || 0)))
          });
        }
        c.phases = nextPh;
        await saveContractDoc(pid, c, `تحديث نسب مراحل ${projNameById(pid)}`);
        closeErpModal();
        core.showToast('✅ تم تحديث مراحل المشروع');
      } else if (kind === 'editHandover') {
        const c = getContract(pid);
        const rawNotes = String(fd.get('notes') || '').split('\n').map((s) => s.trim()).filter(Boolean);
        c.handover = {
          initial: String(fd.get('initial') || ''),
          initialExpected: String(fd.get('initialExpected') || ''),
          final: String(fd.get('final') || ''),
          finalExpected: String(fd.get('finalExpected') || ''),
          notes: rawNotes
        };
        await saveContractDoc(pid, c, `تحديث محضر تسليم ${projNameById(pid)}`);
        closeErpModal();
        core.showToast('✅ تم حفظ بيانات التسليم');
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
    core.logClientError('erp-contracts', err);
    core.showToast(core.friendlyError(err), { error: true });
  };

  unsubs.push(onSnapshot(collection(core.db, 'project_contracts'), (snap) => {
    const next = new Map();
    snap.docs.forEach((d) => next.set(d.id, { id: d.id, ...d.data() }));
    contractsMap = next;
    core.onErpDataChanged();
  }, onErr));

  unsubs.push(onSnapshot(collection(core.db, 'project_statements'), (snap) => {
    statementsList = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    core.onErpDataChanged();
  }, onErr));

  return api;
}

export function dispose() {
  unsubs.forEach((u) => { try { u && u(); } catch (e) {} });
  unsubs = [];
  initialized = false;
  contractsMap = new Map();
  statementsList = [];
  document.body.classList.remove('erp-hide-fab');
}

const api = {
  COST_GROUPS,
  UNIT_PRESETS,
  GUARANTEE_TYPES,
  GUARANTEE_METHODS,
  isLumpSumUnit,
  init,
  dispose,
  renderView,
  getContract,
  getAllContractsMap,
  getAllStatements,
  getEffectiveBoq,
  getBaseContractValue,
  getChangeOrdersTotal,
  getContractValue,
  getProjectStatements,
  isStatementLocked,
  calcStatementRaw,
  calcStatementDue,
  getGuaranteeAmount,
  getProjectFinancials,
  getRetentionSchedule,
  buildSiteBoqPayload,
  saveContractDoc,
  shareHtmlAsPdf,
  buildPdfHeaderFooter,
  refreshStmtLive: updateStmtLivePreview
};

window.ReviseErpContracts = api;
export default api;

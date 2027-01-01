// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// Revise v15.3 — erp-private.js (founder_scope / private_ledgers)
// Isolated Founder-only module (personal_categories & personal_tx). Zero impact on company projects/profits/audit_logs.

let core = null, initialized = false, eventsBound = false, unsubs = [];
let categoriesList = [], txList = [];
const ui = { month: '', typeFilter: 'all', catFilter: 'all', search: '', subTab: 'txs' };
const ICON_PRESETS = ['🏠', '🚗', '🛒', '💊', '⚡', '🎓', '🎁', '💰', '📈', '🛠️', '☕', '📌'];

const fmtNum = (n) => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
const fmtMoney = (n) => `<span class="erp-amt">${fmtNum(n)} ج</span>`;
const getSchemaVer = () => (core?.getSchema?.()?.SCHEMA_VER) || window.ReviseSchema?.SCHEMA_VER || 1;
const normRec = (col, obj) => (core?.normalizeRecord ? core.normalizeRecord(col, obj) : { ...obj, schemaVer: getSchemaVer() });
const currentMonthStr = () => (core ? core.getLocalDateStr() : new Date().toISOString().slice(0, 10)).slice(0, 7);
const isFounderAllowed = () => Boolean(core?.isFounder?.());
const getCatById = (cid) => categoriesList.find((c) => c.id === cid) || null;
const getCatLabel = (t) => {
  const c = t.categoryId ? getCatById(t.categoryId) : null;
  return c ? `${c.icon || '📌'} ${c.name}` : (t.categoryName ? `📌 ${t.categoryName}` : '📌 غير مصنّف');
};

function openSheet(title, html) {
  const modal = document.getElementById('erpSheetModal');
  const tEl = document.getElementById('erpSheetTitle');
  const bEl = document.getElementById('erpSheetBody');
  if (!modal || !tEl || !bEl) return;
  tEl.innerText = title;
  bEl.innerHTML = html;
  modal.classList.remove('hidden');
  core.pushNavState();
}

function getFilteredTxs() {
  const q = (ui.search || '').trim().toLowerCase();
  return txList.filter((t) => {
    if (ui.month && !(t.txDate || '').startsWith(ui.month)) return false;
    if (ui.typeFilter !== 'all' && t.type !== ui.typeFilter) return false;
    if (ui.catFilter !== 'all' && (t.categoryId || '__none__') !== ui.catFilter) return false;
    if (q) {
      const cat = getCatById(t.categoryId);
      const hay = `${t.note || ''} ${t.txDate || ''} ${t.categoryName || ''} ${cat?.name || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function exportPersonalCsv() {
  if (!isFounderAllowed()) return;
  const rows = getFilteredTxs();
  if (!rows.length) { core.showToast('لا توجد حركات مطابقة للتصدير', { error: true }); return; }
  const escCell = (v) => `"${String(v ?? '').split('"').join('""')}"`;
  const lines = [['التاريخ', 'النوع', 'التصنيف', 'المبلغ', 'التفاصيل'].map(escCell).join(',')];
  rows.forEach((t) => {
    const cat = getCatById(t.categoryId);
    lines.push([t.txDate || '', t.type === 'in' ? 'وارد' : 'منصرف', cat ? cat.name : (t.categoryName || 'غير مصنّف'), Number(t.amount || 0), t.note || ''].map(escCell).join(','));
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' }));
  a.download = `private-ledger-${ui.month || 'all'}-${core.getLocalDateStr()}.csv`;
  a.click();
  setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 4000);
  core.showToast(`✅ تم تصدير ${rows.length} حركة بصيغة Excel/CSV`);
}

function openTxFormModal(txId = '') {
  if (!isFounderAllowed()) return;
  const ex = txId ? txList.find((x) => x.id === txId) : null;
  const activeCats = categoriesList.filter((c) => !c.archived);
  const txType = ex?.type === 'in' ? 'in' : 'out';
  const catOpts = activeCats.map((c) => `<option value="${core.esc(c.id)}" ${ex?.categoryId === c.id ? 'selected' : ''}>${core.esc(c.icon || '📌')} ${core.esc(c.name)}</option>`).join('');
  openSheet(ex ? '✏️ تعديل حركة شخصية' : '➕ حركة شخصية جديدة', `
    <form data-epriv-form="${ex ? 'editTx' : 'addTx'}" data-id="${core.esc(ex?.id || '')}">
      <div class="erp-seg" style="margin-top:0;margin-bottom:10px;">
        <button type="button" class="erp-seg-btn ${txType === 'out' ? 'active red' : ''}" data-epriv-txtype="out">↓ منصرف شخصي</button>
        <button type="button" class="erp-seg-btn ${txType === 'in' ? 'active green' : ''}" data-epriv-txtype="in">↑ وارد شخصي</button>
      </div>
      <input type="hidden" name="type" id="epTxTypeInp" value="${txType}">
      <div class="erp-field"><label>المبلغ (جنيه)</label>
        <div class="amt-wrap">
          <input type="number" id="epTxAmount" name="amount" min="0.01" step="any" required inputmode="decimal" value="${ex ? Number(ex.amount || 0) : ''}" placeholder="0">
          <button type="button" class="calc-trigger" onclick="openCalcFor('epTxAmount')" title="آلة حاسبة">🧮</button>
        </div>
      </div>
      <div class="erp-field">
        <div class="between" style="margin-top:6px;">
          <label style="margin:0;">التصنيف الشخصي</label>
          <button type="button" class="sm secondary" style="padding:3px 8px;font-size:11px;" data-epriv-act="toggleQuickCat">+ تصنيف جديد</button>
        </div>
        <select name="categoryId" id="epTxCatSel"><option value="">-- بدون تصنيف محدد --</option>${catOpts}</select>
      </div>
      <div id="epQuickCatBox" class="hidden" style="background:var(--bg);border:1px dashed var(--primary);border-radius:12px;padding:9px;margin-top:8px;">
        <div class="row" style="gap:6px;">
          <input type="text" id="epQuickCatName" placeholder="اسم التصنيف..." style="flex:1.6;margin-top:0;">
          <select id="epQuickCatKind" style="flex:1;margin-top:0;"><option value="expense">منصرف</option><option value="income">وارد</option><option value="both">الاثنين</option></select>
        </div>
        <button type="button" class="sm green" style="margin-top:6px;width:100%;" data-epriv-act="saveQuickCat">✅ حفظ واختيار التصنيف</button>
      </div>
      <div class="erp-field"><label>التاريخ</label><input type="date" name="txDate" required value="${core.esc(ex?.txDate || core.getLocalDateStr())}"></div>
      <div class="erp-field"><label>التفاصيل</label><textarea name="note" rows="2" maxlength="400" placeholder="تفاصيل الحركة...">${core.esc(ex?.note || '')}</textarea></div>
      <button type="submit" class="green" style="margin-top:12px;">💾 ${ex ? 'حفظ التعديل' : 'حفظ الحركة'}</button>
    </form>`);
}

function openCatFormModal(catId = '') {
  if (!isFounderAllowed()) return;
  const ex = catId ? getCatById(catId) : null;
  const curIcon = ex?.icon || '📌';
  const curKind = ex?.kind || 'expense';
  openSheet(ex ? '✏️ تعديل تصنيف شخصي' : '🏷️ إضافة تصنيف شخصي', `
    <form data-epriv-form="${ex ? 'editCat' : 'addCat'}" data-id="${core.esc(ex?.id || '')}">
      <div class="erp-field"><label>اسم التصنيف</label><input type="text" name="name" required maxlength="80" value="${core.esc(ex?.name || '')}" placeholder="مثلاً: مصاريف المنزل، السيارة، ادخار..."></div>
      <div class="erp-field"><label>النوع</label>
        <select name="kind">
          <option value="expense" ${curKind === 'expense' ? 'selected' : ''}>↓ منصرف شخصي</option>
          <option value="income" ${curKind === 'income' ? 'selected' : ''}>↑ وارد شخصي</option>
          <option value="both" ${curKind === 'both' ? 'selected' : ''}>↕️ وارد ومنصرف</option>
        </select>
      </div>
      <div class="erp-field"><label>الأيقونة</label>
        <input type="hidden" name="icon" id="epCatIconInp" value="${core.esc(curIcon)}">
        <div class="erp-unit-chips">${ICON_PRESETS.map((ic) => `<button type="button" class="erp-unit-chip ${curIcon === ic ? 'active' : ''}" data-epriv-icon="${ic}">${ic}</button>`).join('')}</div>
      </div>
      <button type="submit" class="green" style="margin-top:12px;">💾 ${ex ? 'حفظ التعديل' : 'إضافة التصنيف'}</button>
    </form>`);
}

function renderCategoriesTab() {
  const active = categoriesList.filter((c) => !c.archived);
  const archived = categoriesList.filter((c) => c.archived);
  const cntMap = new Map();
  txList.forEach((t) => { if (t.categoryId) cntMap.set(t.categoryId, (cntMap.get(t.categoryId) || 0) + 1); });
  const row = (c) => {
    const kLbl = c.kind === 'income' ? 'وارد' : (c.kind === 'both' ? 'عام' : 'منصرف');
    const kCls = c.kind === 'income' ? 'green' : (c.kind === 'both' ? 'brand' : 'red');
    return `<div class="tx-item">
      <div style="flex:1;"><strong>${core.esc(c.icon || '📌')} ${core.esc(c.name)}</strong> <span class="erp-chip ${kCls}">${kLbl}</span> <span class="erp-chip">${cntMap.get(c.id) || 0} حركة</span></div>
      <div class="row" style="gap:5px;">
        <button type="button" class="sm secondary" data-epriv-act="editCat" data-id="${core.esc(c.id)}">✏️</button>
        <button type="button" class="sm secondary" data-epriv-act="toggleArchiveCat" data-id="${core.esc(c.id)}">${c.archived ? 'استعادة' : '📦 أرشفة'}</button>
      </div>
    </div>`;
  };
  return `<div class="card">
    <div class="between" style="margin-bottom:8px;"><h3 style="margin:0;font-size:14.5px;">🏷️ التصنيفات الشخصية (${active.length})</h3><button type="button" class="sm gold" data-epriv-act="openAddCat">+ تصنيف جديد</button></div>
    ${active.length ? active.map(row).join('') : '<p style="color:var(--muted);text-align:center;font-size:12.5px;">لا توجد تصنيفات بعد — أضف تصنيفاتك الخاصة لمتابعة مصاريفك بسهولة.</p>'}
  </div>${archived.length ? `<div class="card"><strong style="font-size:13px;color:var(--muted);display:block;margin-bottom:6px;">📦 مؤرشفة (${archived.length})</strong>${archived.map(row).join('')}</div>` : ''}`;
}

function buildTxsMetricsAndList() {
  const filtered = getFilteredTxs();
  let sumIn = 0, sumOut = 0;
  const outByCat = new Map();
  filtered.forEach((t) => {
    const a = Number(t.amount || 0);
    if (t.type === 'in') sumIn = core.round2(sumIn + a);
    else { sumOut = core.round2(sumOut + a); const l = getCatLabel(t); outByCat.set(l, core.round2((outByCat.get(l) || 0) + a)); }
  });
  const net = core.round2(sumIn - sumOut);
  const topCats = [...outByCat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);

  const heroHtml = `<div class="hero-card">
    <div class="between" style="margin-bottom:4px;"><div class="hero-label">💼 صافي الحسابات الشخصية (${core.esc(ui.month || 'كل الفترات')})</div><span class="erp-chip" style="background:rgba(255,255,255,0.12);color:#e2e8f0;border:none;">🔒 معزول عن الشركة</span></div>
    <div class="hero-main-val" style="color:${net >= 0 ? '#34d399' : '#f87171'};">${net < 0 ? '−' : ''}${fmtMoney(Math.abs(net))}</div>
    <div class="hero-grid"><div class="hero-sub"><small>↑ إجمالي الوارد</small><strong style="color:#34d399;">${fmtMoney(sumIn)}</strong></div><div class="hero-sub"><small>↓ إجمالي المنصرف</small><strong style="color:#f87171;">${fmtMoney(sumOut)}</strong></div></div>
  </div>`;

  const bkHtml = topCats.length ? `<div class="card" style="padding:12px;"><strong style="font-size:13px;color:var(--primary);display:block;margin-bottom:6px;">📊 توزيع المصاريف (${core.esc(ui.month || 'كل الفترات')})</strong>
    ${topCats.map(([l, v]) => {
      const pct = sumOut > 0 ? Math.round((v / sumOut) * 100) : 0;
      return `<div style="margin-bottom:7px;"><div class="between" style="font-size:12px;"><span>${core.esc(l)}</span><strong>${fmtMoney(v)} <small style="color:var(--muted);">(${pct}%)</small></strong></div><div class="erp-bar"><i style="width:${Math.min(100, pct)}%"></i></div></div>`;
    }).join('')}</div>` : '';

  const rowsHtml = filtered.length ? filtered.map((t) => {
    const isIn = t.type === 'in';
    return `<div class="tx-item">
      <div style="flex:1;"><div><span class="erp-chip ${isIn ? 'green' : 'brand'}">${core.esc(getCatLabel(t))}</span> <small style="color:var(--muted);">📅 ${core.esc(t.txDate || '')}</small></div>
        <div style="font-size:13px;margin-top:3px;"><strong>${core.esc(t.note || (isIn ? 'وارد شخصي' : 'مصروف شخصي'))}</strong></div></div>
      <div style="text-align:left;"><div class="${isIn ? 'amt-in' : 'amt-out'}">${isIn ? '+' : '−'}${fmtMoney(t.amount)}</div>
        <div class="row" style="justify-content:flex-end;gap:4px;margin-top:4px;">
          <button type="button" class="sm secondary" style="padding:2px 7px;" data-epriv-act="editTx" data-id="${core.esc(t.id)}">✏️</button>
          <button type="button" class="sm secondary" style="padding:2px 7px;color:var(--red);" data-epriv-act="delTx" data-id="${core.esc(t.id)}">🗑️</button>
        </div></div>
    </div>`;
  }).join('') : '<p style="color:var(--muted);text-align:center;font-size:13px;margin:10px 0;">لا توجد حركات مطابقة للفترة أو الفلتر الحالي.</p>';

  return { heroHtml, listHtml: `${bkHtml}<div class="card"><div class="between" style="margin-bottom:6px;"><strong style="font-size:14px;">📜 سجل الحركات (${filtered.length})</strong></div>${rowsHtml}</div>` };
}

function renderTxsTab() {
  const activeCats = categoriesList.filter((c) => !c.archived);
  const { heroHtml, listHtml } = buildTxsMetricsAndList();
  return `<div id="epHeroHost">${heroHtml}</div>
    <div class="card" style="padding:12px;">
      <div class="row" style="gap:6px;margin-bottom:8px;">
        <button type="button" class="green" style="flex:1.4;margin:0;" data-epriv-act="openAddTx">+ حركة شخصية</button>
        <button type="button" class="secondary" style="flex:1;margin:0;" data-epriv-act="exportCsv">📊 Excel</button>
      </div>
      <div class="row" style="gap:6px;align-items:center;">
        <input type="month" value="${core.esc(ui.month)}" data-epriv-change="month" style="flex:1;margin:0;padding:7px 9px;">
        <button type="button" class="sm ${ui.month ? 'secondary' : 'gold'}" data-epriv-act="clearMonth">${ui.month ? 'عرض الكل' : 'الكل ✓'}</button>
      </div>
      <div class="row" style="gap:6px;margin-top:8px;">
        <select data-epriv-change="typeFilter" style="flex:1;margin:0;padding:7px 9px;">
          <option value="all" ${ui.typeFilter === 'all' ? 'selected' : ''}>كل الحركات</option>
          <option value="out" ${ui.typeFilter === 'out' ? 'selected' : ''}>↓ المنصرف فقط</option>
          <option value="in" ${ui.typeFilter === 'in' ? 'selected' : ''}>↑ الوارد فقط</option>
        </select>
        <select data-epriv-change="catFilter" style="flex:1.3;margin:0;padding:7px 9px;">
          <option value="all" ${ui.catFilter === 'all' ? 'selected' : ''}>كل التصنيفات</option>
          <option value="__none__" ${ui.catFilter === '__none__' ? 'selected' : ''}>بدون تصنيف</option>
          ${activeCats.map((c) => `<option value="${core.esc(c.id)}" ${ui.catFilter === c.id ? 'selected' : ''}>${core.esc(c.icon || '📌')} ${core.esc(c.name)}</option>`).join('')}
        </select>
      </div>
      <input type="search" value="${core.esc(ui.search)}" data-epriv-input="search" placeholder="🔍 بحث في حركاتك الشخصية..." style="margin-top:8px;">
    </div>
    <div id="epTxsResults">${listHtml}</div>`;
}

export function renderView(viewName) {
  if (!isFounderAllowed()) return '<div class="card"><p style="color:var(--red);text-align:center;font-weight:bold;">🔒 هذه الشاشة خاصة بالمؤسس فقط.</p></div>';
  if (viewName !== 'personal_accounts') return '<div class="card"><p style="color:var(--muted);text-align:center;">شاشة غير معروفة</p></div>';
  document.body.classList.remove('erp-hide-fab');
  return `<div class="erp-shell">
    <div class="erp-subtabs" data-no-swipe="1">
      <button type="button" class="erp-tab ${ui.subTab === 'txs' ? 'active' : ''}" data-epriv-tab="txs">📒 الحركات والملخص (${txList.length})</button>
      <button type="button" class="erp-tab ${ui.subTab === 'categories' ? 'active' : ''}" data-epriv-tab="categories">🏷️ التصنيفات (${categoriesList.filter((c) => !c.archived).length})</button>
    </div>
    ${ui.subTab === 'categories' ? renderCategoriesTab() : renderTxsTab()}
  </div>`;
}

function bindEvents() {
  document.addEventListener('click', async (e) => {
    if (!isFounderAllowed()) return;
    const tabBtn = e.target.closest?.('[data-epriv-tab]');
    if (tabBtn) { ui.subTab = tabBtn.dataset.eprivTab || 'txs'; core.refreshErpView(); return; }
    const typeBtn = e.target.closest?.('[data-epriv-txtype]');
    if (typeBtn) {
      const val = typeBtn.dataset.eprivTxtype === 'in' ? 'in' : 'out';
      const inp = document.getElementById('epTxTypeInp');
      if (inp) inp.value = val;
      typeBtn.parentElement.querySelectorAll('.erp-seg-btn').forEach((b) => b.classList.remove('active', 'green', 'red'));
      typeBtn.classList.add('active', val === 'in' ? 'green' : 'red');
      return;
    }
    const icBtn = e.target.closest?.('[data-epriv-icon]');
    if (icBtn) {
      const inp = document.getElementById('epCatIconInp');
      if (inp) inp.value = icBtn.dataset.eprivIcon;
      icBtn.parentElement.querySelectorAll('.erp-unit-chip').forEach((b) => b.classList.remove('active'));
      icBtn.classList.add('active');
      return;
    }
    const actBtn = e.target.closest?.('[data-epriv-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.eprivAct;
    if (act === 'openAddTx') openTxFormModal('');
    else if (act === 'editTx') openTxFormModal(actBtn.dataset.id || '');
    else if (act === 'openAddCat') openCatFormModal('');
    else if (act === 'editCat') openCatFormModal(actBtn.dataset.id || '');
    else if (act === 'exportCsv') exportPersonalCsv();
    else if (act === 'clearMonth') { ui.month = ui.month ? '' : currentMonthStr(); core.refreshErpView(); }
    else if (act === 'toggleQuickCat') document.getElementById('epQuickCatBox')?.classList.toggle('hidden');
    else if (act === 'saveQuickCat') {
      const nameInp = document.getElementById('epQuickCatName');
      const kindSel = document.getElementById('epQuickCatKind');
      const name = String(nameInp?.value || '').trim().slice(0, 80);
      if (!name) { core.showToast('اكتب اسم التصنيف أولاً', { error: true }); return; }
      await core.withBusy(actBtn, 'جاري...', async () => {
        const { collection, addDoc, serverTimestamp } = core.fs;
        const payload = normRec('personal_categories', { name, kind: kindSel?.value || 'expense', icon: '📌', archived: false });
        const ref = await addDoc(collection(core.db, 'personal_categories'), { ...payload, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        const sel = document.getElementById('epTxCatSel');
        if (sel) { const o = document.createElement('option'); o.value = ref.id; o.textContent = `📌 ${name}`; o.selected = true; sel.appendChild(o); }
        if (nameInp) nameInp.value = '';
        document.getElementById('epQuickCatBox')?.classList.add('hidden');
        core.showToast('✅ تمت إضافة التصنيف واختياره');
      });
    } else if (act === 'delTx') {
      const tid = actBtn.dataset.id;
      const t = txList.find((x) => x.id === tid);
      if (!t || !confirm(`حذف هذه الحركة الشخصية (${fmtNum(t.amount)} ج) نهائياً؟`)) return;
      await core.withBusy(actBtn, '...', async () => {
        await core.fs.deleteDoc(core.fs.doc(core.db, 'personal_tx', tid));
        core.showToast('✅ تم حذف الحركة الشخصية');
      });
    } else if (act === 'toggleArchiveCat') {
      const cid = actBtn.dataset.id;
      const c = getCatById(cid);
      if (!c) return;
      await core.withBusy(actBtn, '...', async () => {
        await core.fs.updateDoc(core.fs.doc(core.db, 'personal_categories', cid), { archived: !c.archived, updatedAt: core.fs.serverTimestamp(), schemaVer: getSchemaVer() });
        core.showToast(c.archived ? '✅ تمت استعادة التصنيف' : '📦 تمت أرشفة التصنيف');
      });
    }
  });

  document.addEventListener('change', (e) => {
    if (!isFounderAllowed()) return;
    const ch = e.target.closest?.('[data-epriv-change]');
    if (!ch) return;
    const k = ch.dataset.eprivChange;
    if (k === 'month') ui.month = ch.value || '';
    else if (k === 'typeFilter') ui.typeFilter = ch.value || 'all';
    else if (k === 'catFilter') ui.catFilter = ch.value || 'all';
    core.refreshErpView();
  });

  document.addEventListener('input', (e) => {
    if (!isFounderAllowed()) return;
    const inp = e.target.closest?.('[data-epriv-input="search"]');
    if (!inp) return;
    ui.search = inp.value || '';
    const h = document.getElementById('epHeroHost');
    const r = document.getElementById('epTxsResults');
    if (h && r) { const { heroHtml, listHtml } = buildTxsMetricsAndList(); h.innerHTML = heroHtml; r.innerHTML = listHtml; }
    else core.refreshErpView();
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest?.('form[data-epriv-form]');
    if (!form || !isFounderAllowed()) return;
    e.preventDefault();
    const kind = form.dataset.eprivForm;
    const fd = new FormData(form);
    const btn = form.querySelector('button[type="submit"]');
    const { collection, doc, addDoc, updateDoc, serverTimestamp } = core.fs;

    await core.withBusy(btn, 'جاري الحفظ...', async () => {
      if (kind === 'addTx' || kind === 'editTx') {
        const type = String(fd.get('type') || 'out') === 'in' ? 'in' : 'out';
        const amount = core.round2(Number(fd.get('amount') || 0));
        const categoryId = String(fd.get('categoryId') || '').trim();
        const catObj = categoryId ? getCatById(categoryId) : null;
        const txDate = String(fd.get('txDate') || core.getLocalDateStr());
        const note = String(fd.get('note') || '').trim().slice(0, 400);
        if (!Number.isFinite(amount) || amount <= 0) throw new Error('أدخل مبلغاً أكبر من صفر');
        const payload = normRec('personal_tx', { categoryId, categoryName: catObj ? catObj.name : '', type, amount, txDate, note });
        if (kind === 'editTx') {
          await updateDoc(doc(core.db, 'personal_tx', form.dataset.id), { ...payload, updatedAt: serverTimestamp() });
          core.showToast('✅ تم تعديل الحركة');
        } else {
          await addDoc(collection(core.db, 'personal_tx'), { ...payload, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
          core.showToast('✅ تم تسجيل الحركة الشخصية');
        }
        core.closeModal('erpSheetModal');
      } else if (kind === 'addCat' || kind === 'editCat') {
        const name = String(fd.get('name') || '').trim().slice(0, 80);
        const cKind = String(fd.get('kind') || 'expense');
        const icon = String(fd.get('icon') || '📌').trim().slice(0, 8) || '📌';
        if (!name) throw new Error('أدخل اسم التصنيف');
        const ex = kind === 'editCat' ? getCatById(form.dataset.id) : null;
        const payload = normRec('personal_categories', { name, kind: ['expense', 'income', 'both'].includes(cKind) ? cKind : 'expense', icon, archived: Boolean(ex?.archived) });
        if (kind === 'editCat') {
          await updateDoc(doc(core.db, 'personal_categories', form.dataset.id), { ...payload, updatedAt: serverTimestamp() });
          core.showToast('✅ تم تحديث التصنيف');
        } else {
          await addDoc(collection(core.db, 'personal_categories'), { ...payload, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
          core.showToast('✅ تمت إضافة التصنيف');
        }
        core.closeModal('erpSheetModal');
      }
    });
  });
}

export function getCategories() { return isFounderAllowed() ? categoriesList : []; }
export function getTransactions() { return isFounderAllowed() ? txList : []; }
export function getBackupData() {
  return isFounderAllowed() ? { personalCategories: categoriesList, personalTx: txList } : { personalCategories: [], personalTx: [] };
}

export function init(reviseCore) {
  core = reviseCore;
  if (!eventsBound) { bindEvents(); eventsBound = true; }
  if (!isFounderAllowed() || initialized) return api;
  initialized = true;
  ui.month = currentMonthStr();
  const { collection, onSnapshot } = core.fs;
  const onErr = (err) => { if (err?.code !== 'permission-denied') core.logClientError('erp-private-fs', err); };
  unsubs.push(onSnapshot(collection(core.db, 'personal_categories'), (snap) => {
    categoriesList = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
    core.onErpDataChanged();
  }, onErr));
  unsubs.push(onSnapshot(collection(core.db, 'personal_tx'), (snap) => {
    txList = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.txDate || '').localeCompare(a.txDate || '') || ((b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)));
    core.onErpDataChanged();
  }, onErr));
  return api;
}

export function dispose() {
  unsubs.forEach((u) => { try { u && u(); } catch (e) {} });
  unsubs = []; initialized = false; categoriesList = []; txList = [];
}

const api = { init, dispose, renderView, getCategories, getTransactions, getBackupData };
if (typeof window !== 'undefined') window.ReviseErpPrivate = api;
export default api;

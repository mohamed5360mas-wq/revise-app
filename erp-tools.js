// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// ============================================================
// Revise v15.2 — erp-tools.js
// 1) مخزون الموقع (site_inventory): كميات ووحدات فقط بدون أي أسعار/تكاليف + ربط مرجعي اختياري غير مكرر
// 2) مدير الصور والأرشفة (ZIP): فهرس بـ 0 قراءات إضافية، حد أقصى 50/دفعة، حذف من receipts فقط مع حماية المعلق والتأمينات
// ============================================================

let core = null;
let initialized = false;
let unsubs = [];
let invList = [];
let invProjFilter = '';
let invExpandedLogs = new Set();

// حالة مدير الصور
let pmFilter = 'all'; // 'all' | 'deletable' | 'protected'
let pmSelected = new Set();
let pmDownloaded = new Set();
let pmHiddenDeleted = new Set();
let pmBusy = false;

const MAX_ZIP_BATCH = 50;
const SITE_INVENTORY_FORBIDDEN_FIELDS = Object.freeze([
  'price', 'unitPrice', 'cost', 'unitCost', 'amount', 'total', 'totalCost', 'rate', 'vatAmt'
]);

const SCHEMA_FALLBACK_VER = 1;

function getSchemaVer() {
  return (core?.getSchema?.()?.SCHEMA_VER) || (typeof window !== 'undefined' && window.ReviseSchema?.SCHEMA_VER) || SCHEMA_FALLBACK_VER;
}

function getForbiddenFields() {
  return core?.getSchema?.()?.SITE_INVENTORY_FORBIDDEN_FIELDS || (typeof window !== 'undefined' && window.ReviseSchema?.SITE_INVENTORY_FORBIDDEN_FIELDS) || SITE_INVENTORY_FORBIDDEN_FIELDS;
}

// ضمان صارم لعدم كتابة أي حقل سعر أو تكلفة داخل site_inventory
export function sanitizeSiteInventoryPayload(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const forbidden = new Set(getForbiddenFields());
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (forbidden.has(k) || v === undefined) continue;
    out[k] = v;
  }
  out.qty = Math.max(0, Number.isFinite(Number(out.qty)) ? Number(out.qty) : 0);
  out.minQty = Math.max(0, Number.isFinite(Number(out.minQty)) ? Number(out.minQty) : 0);
  out.schemaVer = Number.isFinite(Number(out.schemaVer)) && Number(out.schemaVer) > 0 ? Number(out.schemaVer) : getSchemaVer();
  return out;
}

function isMaintBlocked() {
  if (core?.isMaintenanceLockedForNonFounder?.()) {
    core.showToast('🛠️ التطبيق في وضع الصيانة حالياً — التعديل متاح للمؤسس فقط', { error: true });
    return true;
  }
  return false;
}

function getProjectName(pid) {
  if (!pid || pid === 'general') return 'عام';
  const p = (core?.getProjects?.() || []).find((x) => x.id === pid);
  return p?.name || pid;
}

export function getSiteInventory() {
  return invList;
}

export function getLowStockCount() {
  return invList.filter((it) => Number(it.minQty || 0) > 0 && Number(it.qty || 0) <= Number(it.minQty || 0)).length;
}

// ============================================================
// منشئ ZIP مدمج (Pure JS — STORE method + CRC32 + UTF-8 flag)
// يعمل أوفلاين 100% بدون أي CDN خارجي وسريع جداً للصور المضغوطة
// ============================================================
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()) {
  const year = Math.max(1980, d.getFullYear());
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return { date, time };
}

function toUtf8Bytes(str) {
  return new TextEncoder().encode(String(str || ''));
}

export function buildZipBytes(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const { date, time } = dosDateTime(new Date());
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const ent of list) {
    const nameBytes = toUtf8Bytes(ent.name || 'file.bin');
    const data = ent.data instanceof Uint8Array ? ent.data : new Uint8Array(ent.data || []);
    const crc = crc32(data);
    const size = data.length;

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); // PK\x03\x04
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // STORE (no compression)
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra length
    lh.set(nameBytes, 30);

    localParts.push(lh, data);

    // Central directory header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); // PK\x01\x02
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 filename flag
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // PK\x05\x06
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, list.length, true);
  ev.setUint16(10, list.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) { result.set(p, pos); pos += p.length; }
  for (const p of centralParts) { result.set(p, pos); pos += p.length; }
  result.set(eocd, pos);
  return result;
}

export function buildZipBlob(entries) {
  return new Blob([buildZipBytes(entries)], { type: 'application/zip' });
}

function dataUrlToBytes(dataUrl) {
  const s = String(dataUrl || '');
  const m = s.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/s);
  if (!m) return { bytes: new Uint8Array(0), ext: 'jpg' };
  const mime = (m[1] || 'image/jpeg').toLowerCase();
  const ext = mime.includes('png') ? 'png' : (mime.includes('webp') ? 'webp' : 'jpg');
  const b64 = m[2].replace(/\s+/g, '');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, ext };
}

function sanitizeZipPart(str) {
  return String(str || '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '_')
    .slice(0, 42) || 'item';
}

// ============================================================
// 1) شاشة مخزون الموقع (site_inventory) — كميات ووحدات فقط
// ============================================================
function getOptionalLinkCandidates(projectId) {
  const options = [];
  // 1) فواتير ومرتجعات الموردين القائمة (إن كانت وحدة المالية محمّلة)
  const sups = window.ReviseErpFinance?.getSuppliers?.() || [];
  const supName = (id) => sups.find((x) => x.id === id)?.name || 'مورد';
  const supInvs = window.ReviseErpFinance?.getSupplierInvoices?.() || [];
  supInvs
    .filter((inv) => inv && (!projectId || inv.projectId === projectId))
    .slice(0, 60)
    .forEach((inv) => {
      const kindLbl = inv.kind === 'return' ? 'مرتجع مورد' : 'فاتورة مورد';
      const label = `${kindLbl}: ${supName(inv.supplierId)} (${inv.txDate || ''})`;
      options.push({
        value: `supplier_invoice::${inv.id}`,
        type: 'supplier_invoice',
        id: inv.id,
        label
      });
    });

  // 2) حركات شراء خامات كاش من transactions
  (core?.getAllTxs?.() || [])
    .filter((t) => t && t.deleted !== true && t.category === 'material_purchase' && (!projectId || t.projectId === projectId))
    .slice(0, 60)
    .forEach((t) => {
      const label = `شراء كاش: ${(t.note || 'خامات').slice(0, 28)} (${t.txDate || ''})`;
      options.push({
        value: `transaction::${t.id}`,
        type: 'transaction',
        id: t.id,
        label
      });
    });

  return options;
}

function openToolsModal(title, bodyHtml) {
  const modal = document.getElementById('erpSheetModal');
  const titleEl = document.getElementById('erpSheetTitle');
  const bodyEl = document.getElementById('erpSheetBody');
  if (!modal || !titleEl || !bodyEl) return;
  titleEl.innerText = title;
  bodyEl.innerHTML = bodyHtml;
  modal.classList.remove('hidden');
  core?.pushNavState?.();
}

function openAddInventoryItemModal(defaultPid) {
  if (isMaintBlocked()) return;
  const visProjs = (core?.getVisibleProjects?.() || []).filter((p) => !p.archived);
  const pidOpts = visProjs.map((p) => `<option value="${core.esc(p.id)}" ${p.id === defaultPid ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('');
  if (!pidOpts) {
    core.showToast('لا توجد مشاريع نشطة متاحة لحسابك', { error: true });
    return;
  }
  const html = `
    <form id="etAddInvForm" data-etool-form="addInv">
      <p style="margin:0 0 8px; font-size:12px; color:var(--muted); background:rgba(29,78,216,0.08); padding:8px 10px; border-radius:10px;">
        📦 يسجّل هذا المخزون <strong>الكميات والوحدات فقط</strong> بدون أي أسعار أو تكاليف.
      </p>
      <div class="erp-field"><label>المشروع</label><select name="projectId" required>${pidOpts}</select></div>
      <div class="erp-field"><label>اسم الخامة / الصنف</label><input name="itemName" required maxlength="100" placeholder="مثلاً: أسمنت بورتلاندي، حديد 12 مم، رمل"></div>
      <div class="row" style="gap:8px;">
        <div class="erp-field" style="flex:1;"><label>الوحدة</label><input name="unit" required maxlength="30" placeholder="شكارة / طن / م³"></div>
        <div class="erp-field" style="flex:1;"><label>رصيد افتتاحي (كمية)</label><input type="number" name="qty" min="0" step="any" value="0" inputmode="decimal"></div>
      </div>
      <div class="erp-field"><label>حد التنبيه الأدنى (minQty)</label><input type="number" name="minQty" min="0" step="any" value="0" inputmode="decimal"></div>
      <div class="erp-field"><label>ملاحظة (اختياري)</label><textarea name="note" rows="2" maxlength="300" placeholder="موقع التشوين أو مواصفات..."></textarea></div>
      <button type="submit" class="green" style="margin-top:8px;">💾 حفظ الصنف (كمية فقط)</button>
    </form>`;
  openToolsModal('📦 إضافة صنف لمخزون الموقع', html);
}

function openInvMoveModal(invId, kind) {
  if (isMaintBlocked()) return;
  const it = invList.find((x) => x.id === invId);
  if (!it) return;
  const isIn = kind === 'in';
  const links = isIn ? getOptionalLinkCandidates(it.projectId) : [];
  const linkOpts = links.map((l) => `<option value="${core.esc(l.value)}">${core.esc(l.label)}</option>`).join('');
  const html = `
    <form id="etMoveInvForm" data-etool-form="moveInv" data-inv-id="${core.esc(invId)}" data-kind="${kind}">
      <div class="erp-sumbox" style="margin-top:0; margin-bottom:10px; font-size:12.5px;">
        <div class="erp-sumline"><span>الصنف</span><strong>${core.esc(it.itemName)}</strong></div>
        <div class="erp-sumline"><span>المشروع</span><strong>${core.esc(getProjectName(it.projectId))}</strong></div>
        <div class="erp-sumline"><span>الرصيد الحالي</span><strong>${Number(it.qty || 0).toLocaleString()} ${core.esc(it.unit)}</strong></div>
      </div>
      <div class="row" style="gap:8px;">
        <div class="erp-field" style="flex:1;"><label>${isIn ? 'الكمية الواردة' : 'الكمية المنصرفة'}</label><input type="number" name="moveQty" min="0.001" step="any" required inputmode="decimal" placeholder="0"></div>
        <div class="erp-field" style="flex:1;"><label>التاريخ</label><input type="date" name="txDate" value="${core.getLocalDateStr()}"></div>
      </div>
      ${isIn ? `
      <div class="erp-field">
        <label>🔗 ربط مرجعي اختياري بالتكلفة (بدون إنشاء قيد مالي مكرر)</label>
        <select name="linkedRef">
          <option value="">-- بدون ربط مرجعي --</option>
          ${linkOpts}
        </select>
        <small style="color:var(--muted); font-size:11px; display:block; margin-top:3px;">يُحفظ المرجع فقط (فاتورة مورد/مرتجع/شراء كاش) للتوثيق دون تكرار أي مصروف.</small>
      </div>` : ''}
      <div class="erp-field"><label>ملاحظة (اختياري)</label><textarea name="note" rows="2" maxlength="300" placeholder="${isIn ? 'رقم إذن الاستلام / السائق...' : 'بند الاستخدام بالموقع...'}"></textarea></div>
      <button type="submit" class="${isIn ? 'green' : 'red'}" style="margin-top:8px;">${isIn ? '➕ تسجيل وارد للموقع' : '➖ تسجيل صرف / استهلاك'}</button>
    </form>`;
  openToolsModal(isIn ? `➕ وارد: ${it.itemName}` : `➖ صرف: ${it.itemName}`, html);
}

function openEditInvModal(invId) {
  if (isMaintBlocked()) return;
  const it = invList.find((x) => x.id === invId);
  if (!it) return;
  const html = `
    <form id="etEditInvForm" data-etool-form="editInv" data-inv-id="${core.esc(invId)}">
      <div class="erp-field"><label>اسم الصنف</label><input name="itemName" required maxlength="100" value="${core.esc(it.itemName)}"></div>
      <div class="row" style="gap:8px;">
        <div class="erp-field" style="flex:1;"><label>الوحدة</label><input name="unit" required maxlength="30" value="${core.esc(it.unit)}"></div>
        <div class="erp-field" style="flex:1;"><label>حد التنبيه الأدنى</label><input type="number" name="minQty" min="0" step="any" value="${Number(it.minQty || 0)}" inputmode="decimal"></div>
      </div>
      <div class="erp-field"><label>ملاحظة</label><textarea name="note" rows="2" maxlength="300">${core.esc(it.note || '')}</textarea></div>
      <button type="submit" style="margin-top:8px;">💾 حفظ التعديل</button>
    </form>`;
  openToolsModal(`✏️ تعديل بيانات الصنف`, html);
}

function renderSiteInventoryScreen(opts = {}) {
  if (!core?.isStaff?.()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 هذه الشاشة متاحة لفريق العمل فقط.</p></div>';
  }
  const visProjs = core.getVisibleProjects ? core.getVisibleProjects() : (core.getProjects() || []);
  if (opts.projectId && visProjs.some((p) => p.id === opts.projectId)) {
    invProjFilter = opts.projectId;
  } else if (invProjFilter && invProjFilter !== '__all__' && !visProjs.some((p) => p.id === invProjFilter)) {
    invProjFilter = '';
  }

  const activePid = invProjFilter || '__all__';
  const filtered = invList
    .filter((it) => activePid === '__all__' || it.projectId === activePid)
    .sort((a, b) => (a.projectId || '').localeCompare(b.projectId || '') || (a.itemName || '').localeCompare(b.itemName || ''));
  const lowCount = filtered.filter((it) => Number(it.minQty || 0) > 0 && Number(it.qty || 0) <= Number(it.minQty || 0)).length;

  const projOpts = `<option value="__all__" ${activePid === '__all__' ? 'selected' : ''}>جميع المشاريع المتاحة</option>`
    + visProjs.map((p) => `<option value="${core.esc(p.id)}" ${p.id === activePid ? 'selected' : ''}>${core.esc(p.name)}</option>`).join('');

  const canAddInv = core.isAdmin() || core.canAdd();

  const cardsHtml = filtered.map((it) => {
    const qty = Number(it.qty || 0);
    const minQ = Number(it.minQty || 0);
    const isLow = minQ > 0 && qty <= minQ;
    const moves = Array.isArray(it.movements) ? [...it.movements].sort((a, b) => Number(b.tsMs || 0) - Number(a.tsMs || 0)).slice(0, 12) : [];
    const showLog = invExpandedLogs.has(it.id);

    const logHtml = showLog ? `<div style="margin-top:8px; padding-top:8px; border-top:1px dashed var(--border); font-size:11.5px;">
      ${moves.length ? moves.map((m) => `
        <div class="between" style="padding:4px 0; border-bottom:1px solid rgba(148,163,184,0.18); align-items:flex-start; gap:6px;">
          <div>
            <strong style="color:${m.kind === 'in' ? 'var(--green)' : 'var(--red)'};">${m.kind === 'in' ? '➕ وارد' : '➖ صرف'} ${Number(m.qty || 0).toLocaleString()} ${core.esc(it.unit)}</strong>
            <div style="color:var(--muted);">${core.esc(m.txDate || '')} • ${core.esc(m.byName || '')}</div>
            ${m.note ? `<div>${core.esc(m.note)}</div>` : ''}
            ${m.linkedRefLabel ? `<div style="color:var(--primary);">🔗 مرجع: ${core.esc(m.linkedRefLabel)}</div>` : ''}
          </div>
        </div>`).join('') : '<p style="margin:4px 0; color:var(--muted); text-align:center;">لا توجد حركات مسجلة بعد</p>'}
    </div>` : '';

    return `<div class="card" style="padding:12px; border-right:4px solid ${isLow ? 'var(--red)' : 'var(--primary)'};">
      <div class="between" style="align-items:flex-start; gap:8px;">
        <div>
          <strong style="font-size:14px;">📦 ${core.esc(it.itemName)}</strong>
          ${isLow ? '<span class="erp-chip red">⚠️ وصل للحد الأدنى</span>' : ''}
          <div style="font-size:11.5px; color:var(--muted); margin-top:2px;">${core.esc(getProjectName(it.projectId))}${minQ > 0 ? ` • حد أدنى: ${minQ.toLocaleString()} ${core.esc(it.unit)}` : ''}</div>
          ${it.note ? `<div style="font-size:11.5px; color:var(--muted); margin-top:2px;">${core.esc(it.note)}</div>` : ''}
        </div>
        <div style="text-align:left; white-space:nowrap;">
          <div style="font-size:17px; font-weight:800; color:${isLow ? 'var(--red)' : 'var(--green)'};">${qty.toLocaleString()}</div>
          <small style="color:var(--muted);">${core.esc(it.unit)}</small>
        </div>
      </div>
      <div class="row" style="margin-top:10px; gap:6px; flex-wrap:wrap;">
        ${canAddInv ? `<button type="button" class="sm green" style="flex:1;" data-etool-act="moveIn" data-id="${core.esc(it.id)}">➕ وارد</button>` : ''}
        ${canAddInv ? `<button type="button" class="sm red" style="flex:1;" data-etool-act="moveOut" data-id="${core.esc(it.id)}">➖ صرف</button>` : ''}
        <button type="button" class="sm secondary" data-etool-act="toggleLog" data-id="${core.esc(it.id)}">📜 السجل (${Array.isArray(it.movements) ? it.movements.length : 0})</button>
        ${canAddInv ? `<button type="button" class="sm secondary" data-etool-act="editInv" data-id="${core.esc(it.id)}">✏️</button>` : ''}
        ${core.isAdmin() ? `<button type="button" class="sm secondary" style="color:var(--red);" data-etool-act="delInv" data-id="${core.esc(it.id)}">🗑️</button>` : ''}
      </div>
      ${logHtml}
    </div>`;
  }).join('');

  return `<div class="erp-shell">
    <div class="card" style="padding:12px;">
      <div class="between" style="margin-bottom:8px; gap:8px; flex-wrap:wrap;">
        <div>
          <strong style="color:var(--primary); font-size:14.5px;">📦 مخزون الموقع (كميات فقط)</strong>
          <div style="font-size:11px; color:var(--muted);">بدون أي أسعار أو تكاليف — لا يؤثر على أرباح أو مصروفات المشاريع.</div>
        </div>
        <div class="row" style="gap:5px;">
          <button type="button" class="sm secondary" data-etool-act="invExportCsv">📊 Excel</button>
          <button type="button" class="sm secondary" data-etool-act="invWaReq">💬 طلب خامات</button>
          ${canAddInv ? `<button type="button" class="sm green" data-etool-act="openAddInv" data-pid="${core.esc(activePid === '__all__' ? '' : activePid)}">+ إضافة صنف</button>` : ''}
        </div>
      </div>
      <div class="row" style="gap:8px; align-items:center;">
        <select id="etInvProjSel" data-etool-change="invProj" style="flex:1; margin:0;">${projOpts}</select>
        <span class="erp-chip ${lowCount > 0 ? 'red' : 'green'}">${lowCount > 0 ? `⚠️ ${lowCount} منخفض` : `✅ ${filtered.length} صنف`}</span>
      </div>
    </div>
    ${cardsHtml || '<div class="card"><p style="color:var(--muted); text-align:center; margin:6px 0;">لا توجد أصناف مسجلة في مخزون هذا المشروع بعد.</p></div>'}
  </div>`;
}

// ============================================================
// 2) مدير الصور والأرشفة ZIP (zero-read index — للمدير فقط)
// ============================================================
export function buildPhotoIndex() {
  const map = new Map();
  const addEntry = (ent) => {
    if (!ent || !ent.receiptId || pmHiddenDeleted.has(ent.receiptId)) return;
    const prev = map.get(ent.receiptId);
    if (prev) {
      // إذا كان مرتبطاً بأكثر من سجل، نحتفظ بأعلى مستوى حماية
      if (ent.protected) {
        prev.protected = true;
        prev.protectReason = prev.protectReason || ent.protectReason;
      }
      return;
    }
    map.set(ent.receiptId, ent);
  };

  // 1) العمليات من الذاكرة المحمّلة (allTxs)
  (core?.getAllTxs?.() || []).forEach((t) => {
    if (!t || !t.receiptId) return;
    const isPending = t.status === 'pending';
    const isGuar = Boolean(t.guaranteeId);
    const protReasons = [];
    if (isPending) protReasons.push('عملية معلقة');
    if (isGuar) protReasons.push('تأمين/ضمان');
    addEntry({
      receiptId: t.receiptId,
      source: 'transactions',
      sourceLabel: 'عملية مالية',
      docId: t.id,
      projectId: t.projectId || 'general',
      projectName: t.project || getProjectName(t.projectId),
      txDate: t.txDate || '',
      title: (t.note || t.category || 'عملية').slice(0, 48),
      protected: protReasons.length > 0,
      protectReason: protReasons.join(' + ')
    });
  });

  // 2) التأمينات والضمانات داخل project_contracts (محمية بالكامل دائماً)
  const cMap = window.ReviseErpContracts?.getAllContractsMap?.();
  if (cMap && typeof cMap.forEach === 'function') {
    cMap.forEach((c, pid) => {
      (c?.guarantees || []).forEach((g) => {
        if (!g || !g.receiptId) return;
        addEntry({
          receiptId: g.receiptId,
          source: 'guarantee',
          sourceLabel: 'تأمين/ضمان',
          docId: pid,
          guaranteeId: g.id || '',
          projectId: pid,
          projectName: getProjectName(pid),
          txDate: g.date || g.issueDate || '',
          title: (g.label || g.type || 'وصل تأمين/ضمان').slice(0, 48),
          protected: true,
          protectReason: 'تأمين / ضمان'
        });
      });
    });
  }

  // 3) طلبات الكميات من erp-site.js
  (window.ReviseErpSite?.getAllQtyRequests?.() || []).forEach((q) => {
    if (!q || !q.receiptId) return;
    const isPending = q.status === 'pending';
    addEntry({
      receiptId: q.receiptId,
      source: 'quantity_requests',
      sourceLabel: 'طلب كميات',
      docId: q.id,
      projectId: q.projectId || 'general',
      projectName: q.projectName || getProjectName(q.projectId),
      txDate: q.txDate || '',
      title: (q.boqItemName || q.note || 'كمية موقع').slice(0, 48),
      protected: isPending,
      protectReason: isPending ? 'طلب كميات معلق' : ''
    });
  });

  // 4) التقارير اليومية من erp-site.js
  (window.ReviseErpSite?.getAllDailyReports?.() || []).forEach((r) => {
    if (!r || !r.receiptId) return;
    addEntry({
      receiptId: r.receiptId,
      source: 'daily_reports',
      sourceLabel: 'تقرير يومي',
      docId: r.id,
      projectId: r.projectId || 'general',
      projectName: r.projectName || getProjectName(r.projectId),
      txDate: r.txDate || '',
      title: (r.works || r.notes || 'صورة موقع').slice(0, 48),
      protected: false,
      protectReason: ''
    });
  });

  // 5) وصلات استلام المعدات من erp-tenders.js (إن كانت محمّلة)
  (window.ReviseErpTenders?.getBackupData?.()?.equipmentRentals || []).forEach((eq) => {
    if (!eq || !eq.receiptId) return;
    addEntry({
      receiptId: eq.receiptId,
      source: 'equipment_rentals',
      sourceLabel: 'إيجار معدات',
      docId: eq.id,
      projectId: eq.projectId || 'general',
      projectName: getProjectName(eq.projectId),
      txDate: eq.startDate || '',
      title: (eq.name || 'وصل معدة').slice(0, 48),
      protected: false,
      protectReason: ''
    });
  });

  return [...map.values()].sort((a, b) => (b.txDate || '').localeCompare(a.txDate || ''));
}

function renderPhotoManagerScreen() {
  if (!core?.isAdmin?.()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 مدير الصور والأرشفة مخصص للمدير فقط.</p></div>';
  }
  const all = buildPhotoIndex();
  const protCount = all.filter((x) => x.protected).length;
  const delCount = all.length - protCount;
  // تنظيف أي محدد لم يعد موجوداً أو أصبح محمياً
  const validDelSet = new Set(all.filter((x) => !x.protected).map((x) => x.receiptId));
  for (const rid of [...pmSelected]) {
    if (!validDelSet.has(rid)) pmSelected.delete(rid);
  }

  const shown = all.filter((x) => {
    if (pmFilter === 'deletable') return !x.protected;
    if (pmFilter === 'protected') return x.protected;
    return true;
  });

  const rowsHtml = shown.map((x) => {
    const isSel = pmSelected.has(x.receiptId);
    const isDl = pmDownloaded.has(x.receiptId);
    return `<div class="card" style="padding:10px 12px; margin-bottom:8px; border-right:4px solid ${x.protected ? 'var(--orange)' : (isDl ? 'var(--green)' : 'var(--primary)')};">
      <div class="between" style="align-items:flex-start; gap:8px;">
        <label style="display:flex; align-items:flex-start; gap:8px; flex:1; cursor:${x.protected ? 'not-allowed' : 'pointer'};">
          <input type="checkbox" ${isSel ? 'checked' : ''} ${x.protected || pmBusy ? 'disabled' : ''} data-etool-chk="pmSel" data-rid="${core.esc(x.receiptId)}" style="width:18px; height:18px; margin-top:2px; flex-shrink:0;">
          <div>
            <strong style="font-size:13px;">${core.esc(x.title)}</strong>
            <div style="font-size:11px; color:var(--muted); margin-top:2px;">${core.esc(x.sourceLabel)} • ${core.esc(x.projectName)} • ${core.esc(x.txDate || 'بدون تاريخ')}</div>
            <div style="margin-top:4px; display:flex; gap:4px; flex-wrap:wrap;">
              ${x.protected ? `<span class="erp-chip amber">🔒 محمية (${core.esc(x.protectReason || 'معلق / تأمين')})</span>` : '<span class="erp-chip green">قابلة للأرشفة والحذف</span>'}
              ${isDl ? '<span class="erp-chip brand">✅ تم تنزيلها</span>' : ''}
            </div>
          </div>
        </label>
        <button type="button" class="sm secondary" onclick="viewReceipt('${core.esc(x.receiptId)}')" title="معاينة الصورة (1 قراءة)">👁️</button>
      </div>
    </div>`;
  }).join('');

  return `<div class="erp-shell">
    <div class="card" style="padding:12px;">
      <div class="between" style="margin-bottom:6px; gap:6px; flex-wrap:wrap;">
        <strong style="color:var(--primary); font-size:14.5px;">🗂️ مدير الصور والأرشفة (ZIP)</strong>
        <span class="erp-chip brand">0 قراءات للفهرس</span>
      </div>
      <p style="margin:0 0 10px; font-size:11.5px; color:var(--muted); line-height:1.6;">
        يُبنى الفهرس من الذاكرة المحمّلة فقط — لا تُقرأ أي صورة من <code>receipts</code> إلا عند المعاينة أو التنزيل. الحد الأقصى <strong>${MAX_ZIP_BATCH} صورة</strong> في الدفعة الواحدة. الحذف يمسح الصورة فقط ولا يمس أي عملية أو تقرير.
      </p>
      <div class="erp-sumbox" style="margin-top:0; margin-bottom:10px; font-size:12px;">
        <div class="erp-sumline"><span>الإجمالي بالفهرس / قابلة للحذف / محمية</span><strong>${all.length} / ${delCount} / ${protCount}</strong></div>
        <div class="erp-sumline"><span>المحدد الآن (الحد الأقصى ${MAX_ZIP_BATCH})</span><strong>${pmSelected.size} / ${MAX_ZIP_BATCH}</strong></div>
      </div>
      <div class="erp-subtabs" data-no-swipe="1" style="margin-bottom:8px;">
        <button type="button" class="erp-tab ${pmFilter === 'all' ? 'active' : ''}" data-etool-act="pmFilter" data-val="all">الكل (${all.length})</button>
        <button type="button" class="erp-tab ${pmFilter === 'deletable' ? 'active' : ''}" data-etool-act="pmFilter" data-val="deletable">قابلة للحذف (${delCount})</button>
        <button type="button" class="erp-tab ${pmFilter === 'protected' ? 'active' : ''}" data-etool-act="pmFilter" data-val="protected">🔒 محمية (${protCount})</button>
      </div>
      <div class="row" style="gap:6px; flex-wrap:wrap; margin-bottom:8px;">
        <button type="button" class="sm secondary" data-etool-act="pmSelect50" ${pmBusy ? 'disabled' : ''}>☑️ تحديد أول ${MAX_ZIP_BATCH}</button>
        <button type="button" class="sm secondary" data-etool-act="pmClearSel" ${pmBusy ? 'disabled' : ''}>مسح التحديد</button>
      </div>
      <div class="row" style="gap:8px; flex-wrap:wrap;">
        <button type="button" class="green" style="flex:1;" data-etool-act="pmDownloadZip" ${pmBusy || !pmSelected.size ? 'disabled' : ''}>⬇️ تنزيل ZIP (${pmSelected.size})</button>
        <button type="button" class="red" style="flex:1;" data-etool-act="pmDeleteSelected" ${pmBusy || !pmSelected.size ? 'disabled' : ''}>🗑️ حذف الصور المحددة</button>
      </div>
      <div id="pmProgressTxt" style="margin-top:6px; font-size:12px; color:var(--primary); font-weight:bold; text-align:center;"></div>
    </div>
    ${rowsHtml || '<div class="card"><p style="color:var(--muted); text-align:center; margin:6px 0;">لا توجد صور مطابقة للعرض حالياً.</p></div>'}
  </div>`;
}

async function downloadSelectedZip() {
  if (!core?.isAdmin?.() || pmBusy) return;
  const idxMap = new Map(buildPhotoIndex().map((x) => [x.receiptId, x]));
  const ids = [...pmSelected].filter((id) => idxMap.has(id) && !idxMap.get(id).protected).slice(0, MAX_ZIP_BATCH);
  if (!ids.length) {
    core.showToast('اختر صورة واحدة على الأقل (قابلة للحذف)', { error: true });
    return;
  }
  pmBusy = true;
  const prog = document.getElementById('pmProgressTxt');
  const entries = [];
  const failed = [];
  const { doc, getDoc } = core.fs;
  try {
    for (let i = 0; i < ids.length; i++) {
      const rid = ids[i];
      const meta = idxMap.get(rid);
      if (prog) prog.innerText = `⏳ جاري تجهيز الصورة ${i + 1} من ${ids.length}...`;
      try {
        const snap = await getDoc(doc(core.db, 'receipts', rid));
        if (!snap.exists() || !snap.data()?.imageData) {
          failed.push(rid);
          continue;
        }
        const { bytes, ext } = dataUrlToBytes(snap.data().imageData);
        if (!bytes.length) { failed.push(rid); continue; }
        const dt = sanitizeZipPart(meta.txDate || 'nodate');
        const pj = sanitizeZipPart(meta.projectName || 'general');
        const src = sanitizeZipPart(meta.sourceLabel || 'receipt');
        const shortId = sanitizeZipPart(rid.slice(0, 8));
        entries.push({ name: `${dt}_${pj}_${src}_${shortId}.${ext}`, data: bytes });
        pmDownloaded.add(rid);
      } catch (e) {
        failed.push(rid);
        core.logClientError('pm-fetch:' + rid, e);
      }
    }
    if (!entries.length) {
      core.showToast('تعذر تحميل أي صورة من السيرفر', { error: true });
      return;
    }
    const blob = buildZipBlob(entries);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `revise-receipts-${core.getLocalDateStr()}-${entries.length}img.zip`;
    a.click();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 4000);
    core.showToast(`✅ تم تنزيل ZIP (${entries.length} صورة)${failed.length ? ` • تعذر ${failed.length}` : ''}`);
  } finally {
    pmBusy = false;
    core.refreshErpView();
  }
}

async function deleteSelectedReceipts() {
  if (!core?.isAdmin?.() || pmBusy) return;
  if (isMaintBlocked()) return;
  const idxMap = new Map(buildPhotoIndex().map((x) => [x.receiptId, x]));
  // حماية صارمة لا يمكن تجاوزها: إعادة التحقق من أن أي صورة محمية لن تُحذف أبداً
  const targets = [...pmSelected]
    .map((id) => idxMap.get(id))
    .filter((x) => x && !x.protected)
    .slice(0, MAX_ZIP_BATCH);
  if (!targets.length) {
    core.showToast('لا توجد صور قابلة للحذف ضمن التحديد (الصور المعلقة والتأمينات محمية)', { error: true });
    return;
  }
  const notDlCount = targets.filter((x) => !pmDownloaded.has(x.receiptId)).length;
  const warnDl = notDlCount > 0 ? `\n⚠️ تنبيه: ${notDlCount} صورة لم تُنزّل بعد كـ ZIP في هذه الجلسة!` : '';
  const ok = confirm(`تأكيد حذف ${targets.length} صورة من مجموعة receipts فقط؟\nلن تُحذف أي عملية مالية أو تقرير يومي أو طلب كميات — سيُزال رابط الصورة فقط لتوفير المساحة.${warnDl}`);
  if (!ok) return;

  pmBusy = true;
  const { doc, deleteDoc, updateDoc } = core.fs;
  let deletedCount = 0;
  const prog = document.getElementById('pmProgressTxt');
  try {
    for (let i = 0; i < targets.length; i++) {
      const item = targets[i];
      if (item.protected) continue; // حارس إضافي
      if (prog) prog.innerText = `🗑️ جاري حذف الصورة ${i + 1} من ${targets.length}...`;
      try {
        await deleteDoc(doc(core.db, 'receipts', item.receiptId));
        // تحديث رابط الصورة في المستند الأصلي (إن أمكن)
        if (item.source === 'transactions' && item.docId) {
          await updateDoc(doc(core.db, 'transactions', item.docId), { receiptId: null, hasReceipt: false }).catch(() => {});
        } else if (item.source === 'quantity_requests' && item.docId) {
          await updateDoc(doc(core.db, 'quantity_requests', item.docId), { receiptId: null, hasReceipt: false }).catch(() => {});
        } else if (item.source === 'daily_reports' && item.docId) {
          await updateDoc(doc(core.db, 'daily_reports', item.docId), { receiptId: null, hasReceipt: false }).catch(() => {});
        } else if (item.source === 'equipment_rentals' && item.docId) {
          await updateDoc(doc(core.db, 'equipment_rentals', item.docId), { receiptId: null }).catch(() => {});
        }
        pmHiddenDeleted.add(item.receiptId);
        pmSelected.delete(item.receiptId);
        deletedCount += 1;
      } catch (e) {
        core.logClientError('pm-del:' + item.receiptId, e);
      }
    }
    core.showToast(`✅ تم حذف ${deletedCount} صورة من receipts بنجاح (العمليات والتقارير سليمة)`);
  } finally {
    pmBusy = false;
    core.refreshErpView();
  }
}

function renderWaTemplatesScreen() {
  if (!core?.isAdmin?.()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 تعديل قوالب واتساب للمدير فقط.</p></div>';
  }
  const tpls = core.getWaTemplates ? core.getWaTemplates() : {};
  const meta = [
    { key: 'statement', title: '📒 كشف حساب عام / فريق / فرع', vars: '{{company}} {{title}} {{date}} {{totalIn}} {{totalOut}} {{side}} {{balance}} {{tafqeet}} {{extra}}' },
    { key: 'statement_cert', title: '🧾 إشعار مستخلص للعميل', vars: '{{company}} {{phone}} {{no}} {{status}} {{project}} {{party}} {{date}} {{gross}} {{due}} {{tafqeet}}' },
    { key: 'supplier', title: '🏪 كشف حساب مورد', vars: '{{company}} {{party}} {{date}} {{total}} {{paid}} {{balance}}' },
    { key: 'subcontractor', title: '👷 كشف حساب مقاول باطن', vars: '{{company}} {{party}} {{project}} {{date}} {{total}} {{paid}} {{balance}}' },
    { key: 'check', title: '🧾 تذكير استحقاق شيك', vars: '{{company}} {{checkNo}} {{party}} {{amount}} {{dueDate}} {{direction}}' },
    { key: 'material_request', title: '📦 طلب توريد خامات للموقع', vars: '{{company}} {{project}} {{date}} {{items}}' }
  ];
  return `<div class="erp-shell">
    <div class="card" style="padding:12px;">
      <div class="between" style="margin-bottom:6px; gap:6px; flex-wrap:wrap;">
        <strong style="color:var(--primary); font-size:15px;">💬 قوالب رسائل واتساب المخصصة</strong>
        <button type="button" class="sm secondary" data-etool-act="resetWaTpls">↺ استعادة الافتراضي</button>
      </div>
      <p style="margin:0 0 10px; font-size:11.5px; color:var(--muted); line-height:1.6;">
        عدّل صياغة الرسائل التي تُرسلها للعملاء والموردين والمقاولين والمهندسين، مع تنسيق تلقائي لأرقام مصر (<code>01</code> → <code>201</code>) وزر نسخ النص.
      </p>
      <form data-etool-form="saveWaTpls">
        ${meta.map((m) => `
          <div class="erp-field" style="margin-bottom:10px;">
            <label>${m.title}</label>
            <textarea name="wa_${m.key}" rows="4" style="font-size:12px; line-height:1.55;">${core.esc(tpls[m.key] || '')}</textarea>
            <small style="display:block; color:var(--muted); font-size:10.5px; margin-top:2px; direction:ltr; text-align:right;">المتغيرات: ${core.esc(m.vars)}</small>
          </div>`).join('')}
        <button type="submit" class="green" style="margin-top:8px;">💾 حفظ قوالب واتساب</button>
      </form>
    </div>
  </div>`;
}

export function renderView(viewName, opts = {}) {
  if (viewName === 'site_inventory') return renderSiteInventoryScreen(opts);
  if (viewName === 'photo_manager') return renderPhotoManagerScreen(opts);
  if (viewName === 'wa_templates') return renderWaTemplatesScreen();
  return '<div class="card"><p style="color:var(--muted); text-align:center;">شاشة غير معروفة</p></div>';
}

// ============================================================
// معالجات الأحداث (Clicks / Changes / Forms)
// ============================================================
function bindEvents() {
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest?.('[data-etool-act]');
    if (!btn || !core) return;
    const act = btn.dataset.etoolAct;
    if (act === 'openAddInv') {
      openAddInventoryItemModal(btn.dataset.pid || '');
    } else if (act === 'moveIn') {
      openInvMoveModal(btn.dataset.id, 'in');
    } else if (act === 'moveOut') {
      openInvMoveModal(btn.dataset.id, 'out');
    } else if (act === 'editInv') {
      openEditInvModal(btn.dataset.id);
    } else if (act === 'toggleLog') {
      const id = btn.dataset.id;
      if (invExpandedLogs.has(id)) invExpandedLogs.delete(id);
      else invExpandedLogs.add(id);
      core.refreshErpView();
    } else if (act === 'delInv') {
      if (!core.isAdmin() || isMaintBlocked()) return;
      const it = invList.find((x) => x.id === btn.dataset.id);
      if (!it || !confirm(`حذف الصنف "${it.itemName}" من مخزون الموقع؟`)) return;
      try {
        const { doc, writeBatch } = core.fs;
        const b = writeBatch(core.db);
        b.delete(doc(core.db, 'site_inventory', it.id));
        core.addAuditToBatch(b, 'delete', 'site_inventory', it.id, it, null, `حذف صنف مخزون: ${it.itemName}`);
        await b.commit();
        core.showToast('✅ تم حذف الصنف');
      } catch (err) {
        core.showToast(core.friendlyError(err), { error: true });
      }
    } else if (act === 'pmFilter') {
      pmFilter = btn.dataset.val || 'all';
      core.refreshErpView();
    } else if (act === 'pmSelect50') {
      pmSelected.clear();
      buildPhotoIndex()
        .filter((x) => !x.protected)
        .slice(0, MAX_ZIP_BATCH)
        .forEach((x) => pmSelected.add(x.receiptId));
      core.refreshErpView();
    } else if (act === 'pmClearSel') {
      pmSelected.clear();
      core.refreshErpView();
    } else if (act === 'pmDownloadZip') {
      await downloadSelectedZip();
    } else if (act === 'pmDeleteSelected') {
      await deleteSelectedReceipts();
    } else if (act === 'invExportCsv') {
      const activePid = invProjFilter || '__all__';
      const rows = invList
        .filter((it) => activePid === '__all__' || it.projectId === activePid)
        .map((it) => [getProjectName(it.projectId), it.itemName || '', it.unit || '', Number(it.qty || 0), Number(it.minQty || 0), it.note || '']);
      if (!rows.length) { core.showToast('لا توجد أصناف للتصدير', { error: true }); return; }
      core.exportCsvFile(`site-inventory-${core.getLocalDateStr()}.csv`, ['المشروع', 'الخامة / الصنف', 'الوحدة', 'الرصيد الحالي', 'الحد الأدنى', 'ملاحظات'], rows);
    } else if (act === 'invWaReq') {
      const activePid = invProjFilter || '__all__';
      const scoped = invList.filter((it) => activePid === '__all__' || it.projectId === activePid);
      const low = scoped.filter((it) => Number(it.minQty || 0) > 0 && Number(it.qty || 0) <= Number(it.minQty || 0));
      const target = low.length ? low : scoped;
      if (!target.length) { core.showToast('لا توجد أصناف مسجلة لإعداد طلب خامات', { error: true }); return; }
      const projLabel = activePid === '__all__' ? 'جميع المواقع' : getProjectName(activePid);
      const itemsTxt = target.map((it, i) => `${i + 1}. ${it.itemName} (المتاح: ${Number(it.qty || 0)} ${it.unit}${Number(it.minQty || 0) > 0 ? ' / حد الطلب: ' + it.minQty : ''})`).join('\n');
      const msg = core.renderWaTemplate('material_request', { project: projLabel, items: itemsTxt });
      core.openWaPreview('💬 طلب توريد خامات للموقع', msg, '');
    } else if (act === 'resetWaTpls') {
      if (!core.isAdmin() || isMaintBlocked()) return;
      if (!confirm('استعادة جميع قوالب واتساب إلى الصياغة الافتراضية؟')) return;
      try {
        const { doc, setDoc, serverTimestamp } = core.fs;
        const defs = core.DEFAULT_WA_TEMPLATES ? { ...core.DEFAULT_WA_TEMPLATES() } : {};
        await setDoc(doc(core.db, 'settings', 'company'), { waTemplates: defs, updatedAt: serverTimestamp(), schemaVer: getSchemaVer() }, { merge: true });
        core.showToast('↺ تمت استعادة القوالب الافتراضية');
        core.refreshErpView();
      } catch (err) {
        core.showToast(core.friendlyError(err), { error: true });
      }
    }
  });

  document.addEventListener('change', (e) => {
    const sel = e.target.closest?.('[data-etool-change="invProj"]');
    if (sel) {
      invProjFilter = sel.value || '';
      core?.refreshErpView?.();
      return;
    }
    const chk = e.target.closest?.('[data-etool-chk="pmSel"]');
    if (chk) {
      const rid = chk.dataset.rid;
      const item = buildPhotoIndex().find((x) => x.receiptId === rid);
      if (!item || item.protected) {
        chk.checked = false;
        core?.showToast('🔒 هذه الصورة محمية (معلق / تأمين) ولا يمكن تحديدها للحذف', { error: true });
        return;
      }
      if (chk.checked) {
        if (pmSelected.size >= MAX_ZIP_BATCH) {
          chk.checked = false;
          core?.showToast(`الحد الأقصى ${MAX_ZIP_BATCH} صورة في الدفعة الواحدة`, { error: true });
          return;
        }
        pmSelected.add(rid);
      } else {
        pmSelected.delete(rid);
      }
      core?.refreshErpView?.();
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest?.('[data-etool-form]');
    if (!form || !core) return;
    e.preventDefault();
    if (isMaintBlocked()) return;
    const fKind = form.dataset.etoolForm;
    const fd = new FormData(form);
    const { collection, doc, writeBatch, serverTimestamp } = core.fs;
    const btn = form.querySelector('button[type="submit"]');

    await core.withBusy(btn, 'جاري الحفظ...', async () => {
      if (fKind === 'addInv') {
        const projectId = String(fd.get('projectId') || '').trim();
        const itemName = String(fd.get('itemName') || '').trim().slice(0, 100);
        const unit = String(fd.get('unit') || '').trim().slice(0, 30);
        const qty = Math.max(0, Number(fd.get('qty') || 0));
        const minQty = Math.max(0, Number(fd.get('minQty') || 0));
        const note = String(fd.get('note') || '').trim().slice(0, 300);
        if (!projectId || !itemName || !unit) throw new Error('أكمل المشروع والاسم والوحدة');

        const movements = qty > 0 ? [{
          kind: 'in', qty, txDate: core.getLocalDateStr(), note: 'رصيد افتتاحي',
          by: core.getUser().uid, byName: core.getUserName(), tsMs: Date.now()
        }] : [];
        const payload = sanitizeSiteInventoryPayload({
          projectId, itemName, unit, qty, minQty, note, movements,
          updatedBy: core.getUser().uid, updatedByName: core.getUserName(),
          updatedAt: serverTimestamp(), schemaVer: getSchemaVer()
        });
        const ref = doc(collection(core.db, 'site_inventory'));
        const b = writeBatch(core.db);
        b.set(ref, payload);
        core.addAuditToBatch(b, 'create', 'site_inventory', ref.id, null, { projectId, itemName, unit, qty, minQty }, `إضافة صنف مخزون: ${itemName} (${qty} ${unit})`);
        await b.commit();
        core.closeModal('erpSheetModal');
        core.showToast('✅ تم إضافة الصنف لمخزون الموقع (كميات فقط)');
      } else if (fKind === 'moveInv') {
        const invId = form.dataset.invId;
        const kind = form.dataset.kind === 'in' ? 'in' : 'out';
        const it = invList.find((x) => x.id === invId);
        if (!it) throw new Error('الصنف غير موجود');
        const moveQty = core.round2(Number(fd.get('moveQty') || 0));
        if (!Number.isFinite(moveQty) || moveQty <= 0) throw new Error('أدخل كمية صحيحة أكبر من صفر');
        const txDate = String(fd.get('txDate') || core.getLocalDateStr());
        const note = String(fd.get('note') || '').trim().slice(0, 300);
        const curQty = Number(it.qty || 0);
        if (kind === 'out' && moveQty > curQty && !confirm(`الكمية المنصرفة (${moveQty}) أكبر من المتوفر (${curQty}). تسجيل الرصيد كصفر؟`)) return;
        const nextQty = core.round2(Math.max(0, kind === 'in' ? curQty + moveQty : curQty - moveQty));

        const moveEntry = {
          kind, qty: moveQty, txDate, note,
          by: core.getUser().uid, byName: core.getUserName(), tsMs: Date.now()
        };
        if (kind === 'in') {
          const refVal = String(fd.get('linkedRef') || '').trim();
          if (refVal && refVal.includes('::')) {
            const [linkedRefType, linkedRefId] = refVal.split('::');
            const cand = getOptionalLinkCandidates(it.projectId).find((x) => x.value === refVal);
            moveEntry.linkedRefType = linkedRefType;
            moveEntry.linkedRefId = linkedRefId;
            moveEntry.linkedRefLabel = cand ? cand.label : refVal;
          }
        }
        const prevMoves = Array.isArray(it.movements) ? it.movements : [];
        const movements = [...prevMoves, moveEntry].slice(-80);
        const payload = sanitizeSiteInventoryPayload({
          projectId: it.projectId, itemName: it.itemName, unit: it.unit,
          qty: nextQty, minQty: Number(it.minQty || 0), note: it.note || '',
          movements, updatedBy: core.getUser().uid, updatedByName: core.getUserName(),
          updatedAt: serverTimestamp(), schemaVer: getSchemaVer()
        });
        const b = writeBatch(core.db);
        b.update(doc(core.db, 'site_inventory', invId), payload);
        core.addAuditToBatch(b, 'update', 'site_inventory', invId, { qty: curQty }, { qty: nextQty }, `${kind === 'in' ? 'وارد' : 'صرف'} مخزون: ${it.itemName} (${moveQty} ${it.unit})`);
        await b.commit();
        core.closeModal('erpSheetModal');
        core.showToast(kind === 'in' ? '✅ تم تسجيل الوارد (بدون تكرار أي مصروف)' : '✅ تم تسجيل الصرف');
      } else if (fKind === 'editInv') {
        const invId = form.dataset.invId;
        const it = invList.find((x) => x.id === invId);
        if (!it) throw new Error('الصنف غير موجود');
        const itemName = String(fd.get('itemName') || '').trim().slice(0, 100);
        const unit = String(fd.get('unit') || '').trim().slice(0, 30);
        const minQty = Math.max(0, Number(fd.get('minQty') || 0));
        const note = String(fd.get('note') || '').trim().slice(0, 300);
        if (!itemName || !unit) throw new Error('أكمل الاسم والوحدة');
        const payload = sanitizeSiteInventoryPayload({
          projectId: it.projectId, itemName, unit,
          qty: Number(it.qty || 0), minQty, note,
          movements: Array.isArray(it.movements) ? it.movements : [],
          updatedBy: core.getUser().uid, updatedByName: core.getUserName(),
          updatedAt: serverTimestamp(), schemaVer: getSchemaVer()
        });
        const b = writeBatch(core.db);
        b.update(doc(core.db, 'site_inventory', invId), payload);
        core.addAuditToBatch(b, 'update', 'site_inventory', invId, { itemName: it.itemName, minQty: it.minQty }, { itemName, minQty }, `تعديل صنف مخزون: ${itemName}`);
        await b.commit();
        core.closeModal('erpSheetModal');
        core.showToast('✅ تم حفظ بيانات الصنف');
      } else if (fKind === 'saveWaTpls') {
        if (!core.isAdmin()) throw new Error('للمدير فقط');
        const keys = ['statement', 'statement_cert', 'supplier', 'subcontractor', 'check', 'material_request'];
        const waTemplates = {};
        keys.forEach((k) => { waTemplates[k] = String(fd.get('wa_' + k) || '').trim().slice(0, 1200); });
        const { setDoc } = core.fs;
        await setDoc(doc(core.db, 'settings', 'company'), { waTemplates, updatedAt: serverTimestamp(), schemaVer: getSchemaVer() }, { merge: true });
        core.showToast('✅ تم حفظ قوالب واتساب بنجاح');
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
  if (initialized) return;
  initialized = true;
  if (!core?.isStaff?.()) return;

  const { collection, query, where, onSnapshot } = core.fs;
  const onErr = (err) => {
    if (err?.code !== 'permission-denied') core.logClientError('erp-tools-fs', err);
  };

  if (core.isAdmin() || core.canAccessErp()) {
    unsubs.push(onSnapshot(collection(core.db, 'site_inventory'), (snap) => {
      invList = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      core.onErpDataChanged();
    }, onErr));
  } else {
    const pList = (core.getAssignedProjects?.() || []).slice(0, 30);
    if (pList.length) {
      unsubs.push(onSnapshot(query(collection(core.db, 'site_inventory'), where('projectId', 'in', pList)), (snap) => {
        invList = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        core.onErpDataChanged();
      }, onErr));
    }
  }
}

export function dispose() {
  unsubs.forEach((u) => { try { u && u(); } catch (e) {} });
  unsubs = [];
  initialized = false;
  invList = [];
  pmSelected.clear();
  pmDownloaded.clear();
  pmHiddenDeleted.clear();
}

const api = {
  init,
  dispose,
  renderView,
  getSiteInventory,
  getLowStockCount,
  buildPhotoIndex,
  buildZipBytes,
  buildZipBlob,
  sanitizeSiteInventoryPayload
};

if (typeof window !== 'undefined') {
  window.ReviseErpTools = api;
}

export default api;

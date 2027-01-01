// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
(function () {
  'use strict';

  if (window.ErpHelp && window.ErpHelp.__loaded) {
    return;
  }

  var state = {
    active: false,
    entries: {},
    pinnedItems: [],
    rafId: null,
    observer: null,
    toastTimer: null
  };

  var DEFAULT_ENTRIES = {
    'help-toggle': {
      title: 'وضع الشرح التفاعلي',
      selectors: ['#btn-erp-help', '[data-erp-help-toggle]', '#erp-help-fab'],
      what: 'زر يشغّل دليل الاستخدام التفاعلي داخل الشاشة المفتوحة أمامك ويُظهر نقطة ذهبية على كل زر وخانة لها شرح.',
      when: 'استخدمه في أي وقت تنسى فيه وظيفة زر أو خانة، أو عند تدريب موظف جديد على النظام.',
      example: 'لو نسيت الفرق بين العُهدة والسلفة، شغّل وضع الشرح واضغط على خانة العُهدة لتقرأ شرحها ومثالها فوراً.',
      warning: 'أثناء تشغيل وضع الشرح لا يتم تنفيذ أي زر ولا يفتح الكيبورد حفاظاً على بياناتك؛ اضغط إنهاء الشرح للعودة للعمل العادي.'
    }
  };

  function escapeHtml(text) {
    if (text == null) return '';
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isHelpUiElement(node) {
    if (!node || !node.closest) return false;
    return Boolean(
      node.closest('#erp-help-banner') ||
      node.closest('#erp-help-card-backdrop') ||
      node.closest('#erp-help-fab') ||
      node.closest('#btn-erp-help') ||
      node.closest('[data-erp-help-toggle]') ||
      node.closest('#erp-help-toast')
    );
  }

  function injectStyles() {
    if (document.getElementById('erp-help-styles')) return;
    var style = document.createElement('style');
    style.id = 'erp-help-styles';
    style.textContent = [
      '#erp-help-banner {',
      '  position: fixed; top: 0; left: 0; right: 0; z-index: 99990;',
      '  background: linear-gradient(90deg, #1e293b, #0f172a);',
      '  color: #f8fafc; border-bottom: 2px solid #f59e0b;',
      '  padding: 10px 14px; display: none; align-items: center;',
      '  justify-content: space-between; gap: 10px; direction: rtl;',
      '  font-family: inherit; font-size: 13px; box-shadow: 0 4px 16px rgba(0,0,0,0.3);',
      '}',
      '#erp-help-banner.is-open { display: flex; }',
      '#erp-help-banner-text { display: flex; align-items: center; gap: 8px; line-height: 1.4; }',
      '#erp-help-banner-dot {',
      '  width: 10px; height: 10px; border-radius: 50%; background: #f59e0b;',
      '  flex-shrink: 0; box-shadow: 0 0 0 3px rgba(245,158,11,0.3);',
      '}',
      '#erp-help-banner-close {',
      '  background: #f59e0b; color: #0f172a; border: none; border-radius: 8px;',
      '  padding: 6px 12px; font-weight: 700; font-size: 12px; cursor: pointer;',
      '  flex-shrink: 0; font-family: inherit;',
      '}',
      '#erp-help-pins-layer {',
      '  position: fixed; inset: 0; pointer-events: none; z-index: 99980; display: none;',
      '}',
      'body.erp-help-active #erp-help-pins-layer { display: block; }',
      '.erp-help-pin {',
      '  position: fixed; width: 12px; height: 12px; border-radius: 50%;',
      '  background: #f59e0b; border: 2px solid #ffffff;',
      '  box-shadow: 0 0 0 2px rgba(245,158,11,0.45), 0 2px 6px rgba(0,0,0,0.35);',
      '  transform: translate(-50%, -50%);',
      '  animation: erpHelpPulse 1.8s infinite ease-in-out;',
      '}',
      '@keyframes erpHelpPulse {',
      '  0%, 100% { transform: translate(-50%, -50%) scale(1); }',
      '  50% { transform: translate(-50%, -50%) scale(1.22); }',
      '}',
      '#erp-help-card-backdrop {',
      '  position: fixed; inset: 0; z-index: 99995;',
      '  background: rgba(15, 23, 42, 0.62); backdrop-filter: blur(2px);',
      '  display: none; align-items: center; justify-content: center;',
      '  padding: 16px; direction: rtl; font-family: inherit;',
      '}',
      '#erp-help-card-backdrop.is-open { display: flex; }',
      '#erp-help-card {',
      '  width: 100%; max-width: 440px; max-height: 82vh; overflow-y: auto;',
      '  background: #ffffff; color: #0f172a; border-radius: 16px;',
      '  border-top: 4px solid #f59e0b;',
      '  box-shadow: 0 20px 50px rgba(0,0,0,0.35);',
      '  padding: 18px; box-sizing: border-box;',
      '}',
      '#erp-help-card-header {',
      '  display: flex; align-items: center; justify-content: space-between;',
      '  gap: 10px; border-bottom: 1px solid #e2e8f0; padding-bottom: 10px; margin-bottom: 12px;',
      '}',
      '#erp-help-card-title { margin: 0; font-size: 16px; font-weight: 800; color: #0f172a; }',
      '#erp-help-card-close {',
      '  background: #f1f5f9; color: #334155; border: none; border-radius: 8px;',
      '  width: 32px; height: 32px; font-size: 16px; font-weight: 700; cursor: pointer;',
      '}',
      '.erp-help-section { margin-bottom: 11px; font-size: 14px; line-height: 1.65; }',
      '.erp-help-section-label { display: block; font-weight: 800; color: #1e293b; margin-bottom: 2px; font-size: 13px; }',
      '.erp-help-section-warning {',
      '  background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px;',
      '  padding: 10px 12px; color: #92400e;',
      '}',
      '.erp-help-section-warning .erp-help-section-label { color: #b45309; }',
      '#erp-help-card-hint {',
      '  margin-top: 12px; padding-top: 8px; border-top: 1px dashed #e2e8f0;',
      '  font-size: 12px; color: #64748b; text-align: center;',
      '}',
      '#erp-help-toast {',
      '  position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);',
      '  z-index: 99996; background: #0f172a; color: #f8fafc; padding: 10px 16px;',
      '  border-radius: 10px; font-size: 13px; direction: rtl; display: none;',
      '  box-shadow: 0 8px 24px rgba(0,0,0,0.3); max-width: 90vw; text-align: center;',
      '}',
      '#erp-help-toast.is-open { display: block; }',
      '#erp-help-fab {',
      '  position: fixed; bottom: 84px; left: 14px; z-index: 99985;',
      '  width: 42px; height: 42px; border-radius: 50%; border: 2px solid #f59e0b;',
      '  background: #0f172a; color: #fbbf24; font-size: 18px; font-weight: 800;',
      '  cursor: pointer; display: none; align-items: center; justify-content: center;',
      '  box-shadow: 0 6px 18px rgba(0,0,0,0.28);',
      '}',
      '#erp-help-fab.is-visible { display: flex; }',
      'body.erp-help-active #btn-erp-help, body.erp-help-active [data-erp-help-toggle], body.erp-help-active #erp-help-fab {',
      '  background: #f59e0b !important; color: #0f172a !important;',
      '  box-shadow: 0 0 0 3px rgba(245,158,11,0.4) !important;',
      '}'
    ].join('\n');
    document.head.appendChild(style);
  }

  function ensureShell() {
    injectStyles();

    if (!document.getElementById('erp-help-banner')) {
      var banner = document.createElement('div');
      banner.id = 'erp-help-banner';
      banner.setAttribute('role', 'status');
      banner.innerHTML =
        '<div id="erp-help-banner-text">' +
          '<span id="erp-help-banner-dot"></span>' +
          '<span>وضع الشرح شغّال — اضغط على أي عنصر عليه نقطة ذهبية لمعرفة وظيفته</span>' +
        '</div>' +
        '<button type="button" id="erp-help-banner-close">إنهاء الشرح ✕</button>';
      document.body.appendChild(banner);
      document.getElementById('erp-help-banner-close').addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        closeHelpMode();
      });
    }

    if (!document.getElementById('erp-help-pins-layer')) {
      var pinsLayer = document.createElement('div');
      pinsLayer.id = 'erp-help-pins-layer';
      pinsLayer.setAttribute('aria-hidden', 'true');
      document.body.appendChild(pinsLayer);
    }

    if (!document.getElementById('erp-help-card-backdrop')) {
      var backdrop = document.createElement('div');
      backdrop.id = 'erp-help-card-backdrop';
      backdrop.innerHTML =
        '<div id="erp-help-card" role="dialog" aria-modal="true" aria-labelledby="erp-help-card-title">' +
          '<div id="erp-help-card-header">' +
            '<h3 id="erp-help-card-title"></h3>' +
            '<button type="button" id="erp-help-card-close" aria-label="إغلاق">✕</button>' +
          '</div>' +
          '<div id="erp-help-card-body"></div>' +
          '<div id="erp-help-card-hint">اضغط في أي مكان خارج البطاقة للإغلاق</div>' +
        '</div>';
      document.body.appendChild(backdrop);

      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop) {
          closeCard();
        }
      });
      document.getElementById('erp-help-card-close').addEventListener('click', function () {
        closeCard();
      });
    }

    if (!document.getElementById('erp-help-toast')) {
      var toast = document.createElement('div');
      toast.id = 'erp-help-toast';
      document.body.appendChild(toast);
    }

    if (!document.getElementById('erp-help-fab')) {
      var fab = document.createElement('button');
      fab.type = 'button';
      fab.id = 'erp-help-fab';
      fab.title = 'وضع الشرح التفاعلي';
      fab.setAttribute('aria-label', 'وضع الشرح التفاعلي');
      fab.textContent = '؟';
      fab.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        toggleHelpMode();
      });
      document.body.appendChild(fab);
    }

    syncFabVisibility();
  }

  function syncFabVisibility() {
    var fab = document.getElementById('erp-help-fab');
    if (!fab) return;
    var headerBtn = document.getElementById('btn-erp-help') || document.querySelector('[data-erp-help-toggle]');
    if (!headerBtn) {
      fab.classList.add('is-visible');
      return;
    }
    var rect = headerBtn.getBoundingClientRect();
    var hiddenOrCovered = rect.width === 0 || rect.height === 0 || rect.top < 0;
    if (!hiddenOrCovered) {
      var topEl = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (topEl && !headerBtn.contains(topEl) && !topEl.contains(headerBtn) && !isHelpUiElement(topEl)) {
        hiddenOrCovered = true;
      }
    }
    fab.classList.toggle('is-visible', hiddenOrCovered);
  }

  function showToast(msg) {
    var toast = document.getElementById('erp-help-toast');
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add('is-open');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      toast.classList.remove('is-open');
    }, 2400);
  }

  function isElementVisibleOnTop(el) {
    if (!el || !el.isConnected) return false;
    var style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    var rect = el.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6) return false;
    if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
      return false;
    }
    var cx = Math.min(Math.max(rect.left + rect.width / 2, 1), window.innerWidth - 1);
    var cy = Math.min(Math.max(rect.top + rect.height / 2, 1), window.innerHeight - 1);
    var hit = document.elementFromPoint(cx, cy);
    if (!hit) return false;
    if (hit === el || el.contains(hit) || hit.contains(el)) return true;
    return false;
  }

  function collectMatchedElements() {
    var results = [];
    var seen = new Set();

    var tagged = document.querySelectorAll('[data-help-key]');
    for (var i = 0; i < tagged.length; i++) {
      var el = tagged[i];
      var key = el.getAttribute('data-help-key');
      if (key && state.entries[key] && !seen.has(el) && isElementVisibleOnTop(el)) {
        seen.add(el);
        results.push({ el: el, key: key, entry: state.entries[key] });
      }
    }

    var keys = Object.keys(state.entries);
    for (var k = 0; k < keys.length; k++) {
      var entryKey = keys[k];
      var entry = state.entries[entryKey];
      if (!entry || !Array.isArray(entry.selectors)) continue;
      for (var s = 0; s < entry.selectors.length; s++) {
        var nodes;
        try {
          nodes = document.querySelectorAll(entry.selectors[s]);
        } catch (err) {
          continue;
        }
        for (var n = 0; n < nodes.length; n++) {
          var node = nodes[n];
          if (!seen.has(node) && !isHelpUiElement(node) && isElementVisibleOnTop(node)) {
            seen.add(node);
            results.push({ el: node, key: entryKey, entry: entry });
          }
        }
      }
    }

    return results;
  }

  function renderPins() {
    if (!state.active) return;
    var layer = document.getElementById('erp-help-pins-layer');
    if (!layer) return;

    var matched = collectMatchedElements();
    state.pinnedItems = matched;
    layer.innerHTML = '';

    var frag = document.createDocumentFragment();
    for (var i = 0; i < matched.length; i++) {
      var rect = matched[i].el.getBoundingClientRect();
      var pin = document.createElement('span');
      pin.className = 'erp-help-pin';
      pin.style.left = Math.max(8, Math.min(window.innerWidth - 8, rect.left + 4)) + 'px';
      pin.style.top = Math.max(54, Math.min(window.innerHeight - 8, rect.top + 4)) + 'px';
      frag.appendChild(pin);
    }
    layer.appendChild(frag);
    syncFabVisibility();
  }

  function scheduleRenderPins() {
    if (!state.active) return;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.rafId = requestAnimationFrame(function () {
      state.rafId = null;
      renderPins();
    });
  }

  function findEntryForTarget(target) {
    if (!target || !target.closest) return null;

    var tagged = target.closest('[data-help-key]');
    if (tagged) {
      var k = tagged.getAttribute('data-help-key');
      if (k && state.entries[k]) return state.entries[k];
    }

    for (var i = 0; i < state.pinnedItems.length; i++) {
      var item = state.pinnedItems[i];
      if (item.el === target || item.el.contains(target)) {
        return item.entry;
      }
    }

    var keys = Object.keys(state.entries);
    for (var j = 0; j < keys.length; j++) {
      var entry = state.entries[keys[j]];
      if (!entry || !Array.isArray(entry.selectors)) continue;
      for (var s = 0; s < entry.selectors.length; s++) {
        try {
          if (target.closest(entry.selectors[s])) return entry;
        } catch (err) {
          continue;
        }
      }
    }

    return null;
  }

  function openCard(entry) {
    if (!entry) return;
    var backdrop = document.getElementById('erp-help-card-backdrop');
    var titleEl = document.getElementById('erp-help-card-title');
    var bodyEl = document.getElementById('erp-help-card-body');
    if (!backdrop || !titleEl || !bodyEl) return;

    titleEl.textContent = entry.title || 'شرح العنصر';

    var html = '';
    if (entry.what) {
      html += '<div class="erp-help-section"><span class="erp-help-section-label">إيه ده؟</span>' + escapeHtml(entry.what) + '</div>';
    }
    if (entry.when) {
      html += '<div class="erp-help-section"><span class="erp-help-section-label">إمتى تستخدمه؟</span>' + escapeHtml(entry.when) + '</div>';
    }
    if (entry.example) {
      html += '<div class="erp-help-section"><span class="erp-help-section-label">مثال من شغل المقاولات:</span>' + escapeHtml(entry.example) + '</div>';
    }
    if (entry.warning) {
      html += '<div class="erp-help-section erp-help-section-warning"><span class="erp-help-section-label">خد بالك:</span>' + escapeHtml(entry.warning) + '</div>';
    }

    bodyEl.innerHTML = html;
    backdrop.classList.add('is-open');
  }

  function closeCard() {
    var backdrop = document.getElementById('erp-help-card-backdrop');
    if (backdrop) backdrop.classList.remove('is-open');
  }

  function onFocusInCapture(e) {
    if (!state.active) return;
    if (isHelpUiElement(e.target)) return;
    if (e.target && typeof e.target.blur === 'function') {
      e.target.blur();
    }
  }

  function onMouseDownCapture(e) {
    if (!state.active) return;
    if (isHelpUiElement(e.target)) return;
    var tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      e.preventDefault();
    }
  }

  function onClickCapture(e) {
    if (!state.active) return;
    if (isHelpUiElement(e.target)) return;

    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') {
      e.stopImmediatePropagation();
    }

    var entry = findEntryForTarget(e.target);
    if (entry) {
      openCard(entry);
    } else {
      showToast('اضغط على أي عنصر عليه نقطة ذهبية لقراءة شرحه');
    }
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape') return;
    var backdrop = document.getElementById('erp-help-card-backdrop');
    if (backdrop && backdrop.classList.contains('is-open')) {
      closeCard();
    } else if (state.active) {
      closeHelpMode();
    }
  }

  function openHelpMode() {
    ensureShell();
    state.active = true;
    document.body.classList.add('erp-help-active');
    var banner = document.getElementById('erp-help-banner');
    if (banner) banner.classList.add('is-open');

    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }

    renderPins();

    if (!state.observer && typeof MutationObserver !== 'undefined') {
      state.observer = new MutationObserver(function () {
        scheduleRenderPins();
      });
      state.observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden']
      });
    }
  }

  function closeHelpMode() {
    state.active = false;
    document.body.classList.remove('erp-help-active');
    closeCard();
    var banner = document.getElementById('erp-help-banner');
    if (banner) banner.classList.remove('is-open');
    var layer = document.getElementById('erp-help-pins-layer');
    if (layer) layer.innerHTML = '';
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    syncFabVisibility();
  }

  function toggleHelpMode() {
    if (state.active) {
      closeHelpMode();
    } else {
      openHelpMode();
    }
  }

  function register(map) {
    if (!map || typeof map !== 'object') return;
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      state.entries[keys[i]] = map[keys[i]];
    }
    if (state.active) scheduleRenderPins();
  }

  function init() {
    register(DEFAULT_ENTRIES);
    ensureShell();

    document.addEventListener('focusin', onFocusInCapture, true);
    document.addEventListener('mousedown', onMouseDownCapture, true);
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', scheduleRenderPins, true);
    window.addEventListener('resize', function () {
      syncFabVisibility();
      scheduleRenderPins();
    });
  }

  window.ErpHelp = {
    __loaded: true,
    version: '15.3.1',
    toggle: toggleHelpMode,
    open: openHelpMode,
    close: closeHelpMode,
    register: register,
    refresh: scheduleRenderPins,
    isActive: function () { return state.active; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

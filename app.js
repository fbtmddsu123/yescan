/* =========================================================
   옌스캔 (YenScan) — 일본 상품 바코드 한국 가격비교 PWA
   - 카메라 바코드 스캔 (html5-qrcode)
   - Open Food Facts v2 상품 조회
   - Yahoo! 쇼핑 v3 API (Client ID / 프록시, 선택)
   - 실시간 JPY→KRW 환율 (open.er-api.com) + 차익 계산기
   - 쿠팡 · 크림 · 네이버쇼핑 비교 + 쿠팡 파트너스 공유 카드
   ========================================================= */
(() => {
  'use strict';

  /* ---------------- 상수 ---------------- */
  const STORAGE = {
    settings: 'yenscan.settings.v1',
    saved: 'yenscan.saved.v1',
    current: 'yenscan.current.v1',
    rate: 'yenscan.rate.v1',
    aiSummary: 'yenscan.aiSummary.v1',
    websearch: 'yenscan.websearch.v1',
  };
  const AI_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const AI_CACHE_MAX = 80;

  const DEFAULT_SETTINGS = {
    yahooClientId: '',
    yahooProxyUrl: '',
    partnerProxyUrl: '',
    theme: 'auto',
    autoRate: true,
    fallbackRate: 8.5,
  };

  const DEFAULT_RATE = 8.5;
  const RATE_URL = 'https://open.er-api.com/v6/latest/JPY';
  const OFF_BASE = 'https://world.openfoodfacts.org/api/v2/product/';
  // 식품 외 상품(뷰티·생활용품)도 무료 공개 DB에서 함께 찾아본다
  const BEAUTY_BASE = 'https://world.openbeautyfacts.org/api/v2/product/';
  const PRODUCTS_BASE = 'https://world.openproductsfacts.org/api/v2/product/';
  const KREAM_SEARCH_BASE = 'https://kream.co.kr/search?keyword=';
  const FASHION_CATEGORIES = ['의류', '신발', '가방', '패션잡화'];
  const VISION_MAX_SIDE = 1024;
  const VISION_MAX_DATA_URL = 900000;
  const YAHOO_ENDPOINT = 'https://shopping.yahooapis.jp/ShoppingWebService/v3/itemSearch';
  const DISCLOSURE = '이 페이지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.';
  const TABS = ['scan', 'compare', 'calc', 'saved', 'settings'];
  const SHARE_QRY = 'p';
  const ADMIN_KEY = 'yenscan.admin';

  /* 화면 모드별 안내 문구 — 관리자 전용 카드는 style.css가 html[data-mode]로 숨깁니다 */
  const MODE_COPY = {
    heroDesc: {
      admin: '일본 상품 바코드를 스캔하거나 옷·잡화 사진을 찍어 상품 정보 · 엔화 환산가 · 크림/쿠팡/네이버 최저가를 한 번에 확인하고, 내 쿠팡 파트너스 링크로 공유하세요.',
      customer: '일본 상품 바코드를 스캔하거나 옷·잡화 사진을 찍어 상품 정보 · 엔화 환산가 · 크림/쿠팡/네이버 최저가를 한 번에 확인하세요.',
    },
    compareHint: {
      admin: '쿠팡 버튼은 일반 검색 링크예요. 수익은 아래에 내 파트너스 간편링크를 붙여 공유 카드로 만들면 연결돼요.',
      customer: '쿠팡·크림·네이버쇼핑을 새 탭으로 열어 국내 가격을 비교해 보세요.',
    },
    settingsDesc: {
      admin: '외부 API 연동과 앱 환경을 설정해요. 입력한 값은 이 브라우저에만 저장돼요.',
      customer: '화면 테마와 환율, 저장 데이터를 관리해요. 설정은 이 브라우저에만 저장돼요.',
    },
    privacyHint: {
      admin: '보관함과 설정은 이 브라우저(localStorage)에만 저장되며 서버로 전송되지 않아요. 상품 조회 시 Open Food Facts·Open Beauty Facts·Open Products Facts, 옷·잡화 사진 인식 시 Google Gemini, 환율 조회 시 open.er-api.com, Yahoo! API를 설정한 경우에만 Yahoo! JAPAN으로 요청이 가요. 찍은 사진은 저장하지 않아요.',
      customer: '보관함과 설정은 이 브라우저(localStorage)에만 저장되며 서버로 전송되지 않아요. 상품 조회 시 Open Food Facts·Open Beauty Facts·Open Products Facts, 옷·잡화 사진 인식 시 Google Gemini, 환율 조회 시 open.er-api.com으로만 요청이 가요. 찍은 사진은 저장하지 않아요.',
    },
    savedEmptyDesc: {
      admin: '비교 탭에서 쿠팡 파트너스 간편링크와 판매가를 붙이고 저장해 보세요.',
      customer: '저장한 추천 카드는 이 기기에만 보관돼요.',
    },
    btnApplyName: {
      admin: '이 이름으로 검색어·공유 카드에 적용',
      customer: '이 이름으로 검색어에 적용',
    },
  };

  /* ---------------- DOM 헬퍼 ---------------- */
  const els = new Proxy({}, {
    get(_, id) { return document.getElementById(String(id)); },
  });
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ---------------- 문자열/숫자 유틸 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function sanitizeStr(v, max = 200) {
    return String(v == null ? '' : v)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max);
  }

  function safeUrl(raw, allowedPrefixes) {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.length > 600) return '';
    try {
      const u = new URL(s);
      if (u.protocol !== 'https:') return '';
      const href = u.href;
      if (Array.isArray(allowedPrefixes) && allowedPrefixes.length &&
          !allowedPrefixes.some((p) => href.startsWith(p))) return '';
      return href;
    } catch (_) {
      return '';
    }
  }

  function isCoupangPartnerLink(v) {
    return safeUrl(v, ['https://link.coupang.com/']) !== '';
  }

  function parseNumber(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    const s = String(v == null ? '' : v).replace(/[,\s₩¥원엔]/g, '').trim();
    if (s === '') return NaN;
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    return Number(s);
  }

  function fmtInt(n) {
    if (!Number.isFinite(n)) return '—';
    return Math.round(n).toLocaleString('ko-KR');
  }

  function fmtNum(n) {
    if (!Number.isFinite(n)) return '—';
    return Number(n).toLocaleString('ko-KR', { maximumFractionDigits: 1 });
  }

  function won(n) {
    if (!Number.isFinite(n)) return '—';
    const neg = n < 0;
    return (neg ? '-' : '') + '₩' + Math.round(Math.abs(n)).toLocaleString('ko-KR');
  }

  function fmtDateTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString('ko-KR', {
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      });
    } catch (_) {
      return '';
    }
  }

  /* ---------------- localStorage ---------------- */
  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* 저장 공간/시크릿 모드 */ }
  }

  function removeKey(key) {
    try { localStorage.removeItem(key); } catch (_) { /* noop */ }
  }

  /* ---------------- 전역 상태 ---------------- */
  let settings = { ...DEFAULT_SETTINGS };
  let current = null;           // 현재 조회/편집 중인 상품
  let activeTab = 'scan';
  let rate = DEFAULT_RATE;
  let rateInfo = { source: 'default', fetchedAt: 0, manual: false };
  let rateFailed = false;
  let lookupSeq = 0;
  let lastInvalidCode = '';
  let deferredInstallPrompt = null;
  let persistTimer = null;
  let toastTimer = null;

  const scanner = {
    instance: null,
    running: false,
    locked: false,
    torchOn: false,
    starting: false,
    switching: false,
    stopChain: Promise.resolve(),
    session: 0,
    cameras: [],
    cameraIndex: -1,
    activeMode: '',
    activeLabel: '',
  };

  // 카메라 라벨 판별 (Android Chrome: "camera2 0, facing back" / iOS: "Back Camera" / 한·일 표기 포함)
  const REAR_LABEL_RE = /(back|rear|environment|outer|facing[\s_-]*back|후면|외부|背面|後\s?카메라|후방)/i;
  const FRONT_LABEL_RE = /(front|facing[\s_-]*front|user|전면|앞면|前面|전방)/i;

  /* =========================================================
     설정 / 테마
     ========================================================= */
  function loadSettings() {
    const raw = readJSON(STORAGE.settings, {});
    const merged = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
    for (const k of ['yahooClientId', 'yahooProxyUrl', 'partnerProxyUrl']) {
      merged[k] = typeof merged[k] === 'string' ? merged[k].trim() : '';
    }
    if (!['auto', 'dark', 'light'].includes(merged.theme)) merged.theme = 'auto';
    const fb = Number(merged.fallbackRate);
    merged.fallbackRate = (Number.isFinite(fb) && fb > 0 && fb < 1000) ? fb : DEFAULT_SETTINGS.fallbackRate;
    merged.autoRate = merged.autoRate !== false;
    return merged;
  }

  function saveSettings() {
    writeJSON(STORAGE.settings, settings);
  }

  const mqlDark = (window.matchMedia) ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function applyTheme() {
    const pref = settings.theme || 'auto';
    const resolved = pref === 'auto'
      ? ((mqlDark && mqlDark.matches) ? 'dark' : 'light')
      : pref;
    document.documentElement.dataset.theme = resolved;
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0b1220' : '#f2f5fa');
    $$('#themeSegmented .seg-btn').forEach((b) => {
      const on = b.dataset.themeChoice === pref;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  /* =========================================================
     환율
     ========================================================= */
  function loadRateFromCache() {
    const cached = readJSON(STORAGE.rate, null);
    if (cached && Number.isFinite(Number(cached.rate)) && Number(cached.rate) > 0) {
      rate = Number(cached.rate);
      rateInfo = {
        source: cached.source || 'cache',
        fetchedAt: Number(cached.fetchedAt) || 0,
        manual: !!cached.manual,
      };
    } else {
      rate = settings.fallbackRate || DEFAULT_RATE;
      rateInfo = { source: 'default', fetchedAt: 0, manual: false };
    }
  }

  function persistRate() {
    writeJSON(STORAGE.rate, {
      rate,
      source: rateInfo.source,
      fetchedAt: rateInfo.fetchedAt,
      manual: !!rateInfo.manual,
    });
  }

  function formatRateInput(r) {
    return String(Number(Number(r).toFixed(4)));
  }

  function renderRate() {
    if (!els.rate100) return;
    els.rateChipValue.textContent = '₩' + Math.round(rate * 100).toLocaleString('ko-KR');
    els.rate100.textContent = '100엔 = ₩' + (rate * 100).toLocaleString('ko-KR', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
    let metaText;
    if (rateFailed) {
      metaText = '환율 서버에 연결하지 못해 저장된 값/기본값을 사용 중이에요';
    } else if (rateInfo.manual) {
      metaText = `1엔 = ${rate.toFixed(4)}원 · 직접 입력한 환율`;
    } else if (rateInfo.source === 'api') {
      metaText = `1엔 = ${rate.toFixed(4)}원 · ${fmtDateTime(rateInfo.fetchedAt)} 기준 · open.er-api.com`;
    } else if (rateInfo.source === 'cache') {
      metaText = `1엔 = ${rate.toFixed(4)}원 · 저장된 환율(${fmtDateTime(rateInfo.fetchedAt)})`;
    } else {
      metaText = `1엔 = ${rate.toFixed(4)}원 · 오프라인 기본값`;
    }
    els.rateMeta.textContent = metaText;
    if (document.activeElement !== els.rateInput) els.rateInput.value = formatRateInput(rate);
    if (els.rateNote) {
      els.rateNote.textContent = '환율은 참고용이에요. 실제 카드 결제·환전 환율과 다를 수 있어요.';
    }
    if (els.setFallbackRate && document.activeElement !== els.setFallbackRate) {
      els.setFallbackRate.value = String(settings.fallbackRate);
    }
    recalc();
  }

  async function fetchJsonWithTimeout(url, ms = 12000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadRate({ force = false } = {}) {
    if (!force) {
      if (rateInfo.manual) { renderRate(); return; }
      if (!settings.autoRate) { renderRate(); return; }
    }
    if (els.btnRefreshRate) els.btnRefreshRate.disabled = true;
    try {
      const data = await fetchJsonWithTimeout(RATE_URL, 10000);
      const krwRate = data && data.rates ? Number(data.rates.KRW) : NaN;
      if (!Number.isFinite(krwRate) || krwRate <= 0) throw new Error('invalid rate');
      rate = krwRate;
      rateInfo = { source: 'api', fetchedAt: Date.now(), manual: false };
      rateFailed = false;
      persistRate();
      renderRate();
      renderSharePreview();
      schedulePersist();
      if (force) toast('오늘의 환율을 새로 불러왔어요');
    } catch (_) {
      rateFailed = true;
      renderRate();
      if (force) toast('환율을 불러오지 못했어요. 저장된 환율/기본값을 사용할게요');
    } finally {
      if (els.btnRefreshRate) els.btnRefreshRate.disabled = false;
    }
  }

  function applyManualRate() {
    const v = parseNumber(els.rateInput.value);
    if (!Number.isFinite(v) || v <= 0 || v > 1000) {
      toast('1엔 환율을 숫자로 입력해 주세요 (예: 8.28)');
      els.rateInput.focus();
      return;
    }
    rate = v;
    rateInfo = { source: 'manual', fetchedAt: Date.now(), manual: true };
    rateFailed = false;
    persistRate();
    renderRate();
    renderSharePreview();
    schedulePersist();
    toast('환율을 적용했어요');
  }

  /* =========================================================
     현재 상품 상태
     ========================================================= */
  function blankCurrent(barcode) {
    return {
      barcode: barcode || '',
      name: '',
      jpName: '',
      brand: '',
      quantity: '',
      modelCode: '',
      tagBarcode: '',        // 가격택에 인쇄된 바코드(상품 바코드와 별개)
      priceOriginal: '',     // 할인 스티커가 붙기 전 정가(엔)
      category: '',
      color: '',
      material: '',
      kreamQuery: '',
      vision: null,          // 사진 인식 결과 메타 { confidence, notes }
      image: '',
      source: '',            // 'off' | 'obf' | 'opf' | 'notfound' | 'manual' | 'yahoo' | 'shared' | 'vision' | ''
      note: '',
      nameEdited: false,
      searchKeyword: '',
      jpy: '',
      taxFree: true,
      sell: '',
      extra: '',
      partnerLink: '',
      memo: '',
      yahooItems: [],
      partnerItems: [],
      websearch: null,        // 🔎 한국 웹·블로그 검색 결과 { query, results, counts, cached }
      websearchLoading: false,
      websearchError: '',
      websearchTried: false,
      loading: false,
      updatedAt: Date.now(),
    };
  }

  function sanitizeYahooItem(it) {
    if (!it || typeof it !== 'object') return null;
    const name = sanitizeStr(it.name, 120);
    if (!name) return null;
    const price = Number(it.price);
    return {
      name,
      price: Number.isFinite(price) && price > 0 ? price : 0,
      url: safeUrl(it.url, ['https://']),
      image: safeUrl(it.image, ['https://']),
    };
  }

  function sanitizePartnerItem(it) {
    if (!it || typeof it !== 'object') return null;
    const title = sanitizeStr(it.title, 120);
    const link = safeUrl(it.link, ['https://link.coupang.com/', 'https://www.coupang.com/']);
    if (!title || !link) return null;
    const price = Number(it.price);
    return {
      title,
      price: Number.isFinite(price) && price > 0 ? price : 0,
      image: safeUrl(it.image, ['https://']),
      link,
    };
  }

  function loadCurrentFromStorage() {
    const c = readJSON(STORAGE.current, null);
    if (!c || typeof c !== 'object') return null;
    const barcode = String(c.barcode || '').replace(/\D/g, '').slice(0, 14);
    // 사진 인식 상품은 바코드가 없을 수 있다 — 이 경우 상품명이 있으면 복원
    const isVision = c.source === 'vision' && typeof c.name === 'string' && c.name.trim() !== '';
    if (!barcode && !isVision) return null;
    const cur = blankCurrent(barcode);
    const strFields = ['name', 'jpName', 'brand', 'quantity', 'modelCode', 'tagBarcode', 'priceOriginal', 'category', 'color', 'material', 'kreamQuery', 'source', 'note', 'searchKeyword', 'jpy', 'sell', 'extra', 'memo'];
    for (const k of strFields) {
      if (typeof c[k] === 'string') cur[k] = c[k].slice(0, 300);
    }
    cur.name = sanitizeStr(cur.name, 120);
    cur.jpName = sanitizeStr(cur.jpName, 160);
    cur.brand = sanitizeStr(cur.brand, 60);
    cur.quantity = sanitizeStr(cur.quantity, 40);
    cur.modelCode = sanitizeStr(cur.modelCode, 40);
    cur.tagBarcode = cur.tagBarcode.replace(/\D/g, '').slice(0, 14);
    cur.priceOriginal = sanitizeStr(cur.priceOriginal, 16);
    cur.category = sanitizeStr(cur.category, 20);
    cur.color = sanitizeStr(cur.color, 20);
    cur.material = sanitizeStr(cur.material, 30);
    cur.kreamQuery = sanitizeStr(cur.kreamQuery, 80);
    cur.memo = sanitizeStr(cur.memo, 80);
    cur.jpy = sanitizeStr(cur.jpy, 16);
    cur.sell = sanitizeStr(cur.sell, 16);
    cur.extra = sanitizeStr(cur.extra, 16);
    cur.image = safeUrl(c.image, ['https://']);
    cur.partnerLink = isCoupangPartnerLink(c.partnerLink) ? String(c.partnerLink).trim() : '';
    cur.taxFree = c.taxFree !== false;
    cur.nameEdited = !!c.nameEdited;
    cur.loading = false;
    cur.vision = (c.vision && typeof c.vision === 'object')
      ? { confidence: sanitizeStr(c.vision.confidence, 10), notes: sanitizeStr(c.vision.notes, 40) }
      : null;
    cur.yahooItems = Array.isArray(c.yahooItems)
      ? c.yahooItems.slice(0, 12).map(sanitizeYahooItem).filter(Boolean) : [];
    cur.partnerItems = Array.isArray(c.partnerItems)
      ? c.partnerItems.slice(0, 12).map(sanitizePartnerItem).filter(Boolean) : [];
    return cur;
  }

  function persistCurrentNow() {
    if (!current) { removeKey(STORAGE.current); return; }
    current.updatedAt = Date.now();
    writeJSON(STORAGE.current, current);
  }

  function schedulePersist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persistCurrentNow, 250);
  }

  /* =========================================================
     토스트 / 클립보드
     ========================================================= */
  function toast(msg) {
    const t = els.toast;
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) { /* fallthrough */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  async function readClipboard() {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        return typeof text === 'string' ? text : '';
      }
    } catch (_) { /* 권한 거부 등 */ }
    return null;
  }

  /* =========================================================
     바코드
     ========================================================= */
  function normalizeBarcode(raw) {
    return String(raw == null ? '' : raw).replace(/[^0-9]/g, '').slice(0, 14);
  }

  function isValidBarcode(digits) {
    return /^\d+$/.test(digits) && [8, 12, 13].includes(digits.length);
  }

  function hasValidCheckDigit(code) {
    if (!/^\d+$/.test(code) || ![8, 12, 13].includes(code.length)) return false;
    const digits = code.split('').map(Number);
    const check = digits.pop();
    let sum = 0;
    let w = 3;
    for (let i = digits.length - 1; i >= 0; i--) {
      sum += digits[i] * w;
      w = w === 3 ? 1 : 3;
    }
    return ((10 - (sum % 10)) % 10) === check;
  }

  /* =========================================================
     카메라 스캐너 (html5-qrcode)
     ========================================================= */
  function setScannerStatus(text, kind) {
    const el = els.scannerStatus;
    if (!el) return;
    el.textContent = text || '';
    el.className = 'scanner-status' + (kind ? ' ' + kind : '');
  }

  function describeCameraError(err) {
    const name = (err && err.name) || '';
    const msg = (err && err.message) || String(err || '');
    const all = name + ' ' + msg;
    if (/NotAllowedError|PermissionDeniedError|SecurityError/i.test(all)) {
      return '카메라 권한이 거부됐어요. 주소창의 자물쇠(또는 카메라) 아이콘 → 권한 허용 후 다시 눌러 주세요. 카카오톡·인스타그램 등 앱 내 브라우저에서는 카메라가 막힐 수 있으니 Chrome·Safari에서 열어 주세요.';
    }
    if (/NotFoundError|DevicesNotFoundError|no camera/i.test(all)) {
      return '카메라를 찾을 수 없어요. 아래에서 바코드를 직접 입력해 주세요.';
    }
    if (/NotReadableError|TrackStartError/i.test(all)) {
      return '다른 앱이 카메라를 사용 중이에요. 다른 앱을 닫고 다시 시도해 주세요.';
    }
    if (/OverconstrainedError/i.test(all)) {
      return '이 기기의 카메라 설정을 지원하지 않아요. 다시 시도하거나 바코드를 직접 입력해 주세요.';
    }
    return '카메라를 시작하지 못했어요.' + (msg ? ' (' + msg + ')' : '') + ' 바코드를 직접 입력해 주세요.';
  }

  function resetScannerUI() {
    els.scannerStage.classList.remove('scanning');
    els.scannerControls.classList.add('hidden');
    els.btnTorch.hidden = true;
    els.btnTorch.textContent = '플래시 켜기';
    els.btnTorch.setAttribute('aria-pressed', 'false');
    if (els.btnSwitchCamera) {
      els.btnSwitchCamera.hidden = false;
      els.btnSwitchCamera.disabled = false;
      els.btnSwitchCamera.title = '다음 카메라로 전환';
    }
    els.zoomWrap.hidden = true;
    els.btnStopScan.hidden = false;
    scanner.torchOn = false;
  }

  function stopScanner() {
    scanner.running = false;
    scanner.locked = false;
    scanner.torchOn = false;
    scanner.session += 1;
    const inst = scanner.instance;
    scanner.instance = null;
    scanner.stopChain = scanner.stopChain.then(async () => {
      if (inst) {
        try { if (inst.isScanning) await inst.stop(); } catch (_) { /* noop */ }
        try { inst.clear(); } catch (_) { /* noop */ }
      }
      resetScannerUI();
    }).catch(() => {});
    return scanner.stopChain;
  }

  // 라벨에 후면 표시가 있는 카메라 중 기본 후면(광각)을 우선 선택
  // Android Chrome은 "camera2 0, facing back"(기본 후면) · "camera2 2, facing back"(초광각) 등으로 노출됨
  function pickRearCameraIndex(cams) {
    if (!Array.isArray(cams)) return -1;
    const rearIndexes = [];
    cams.forEach((cam, idx) => {
      if (REAR_LABEL_RE.test(String((cam && cam.label) || ''))) rearIndexes.push(idx);
    });
    if (!rearIndexes.length) return -1;
    const zero = rearIndexes.find((idx) => /camera2\s*0\b/i.test(String(cams[idx].label || '')));
    if (zero !== undefined) return zero;
    let best = -1;
    let bestNum = Infinity;
    for (const idx of rearIndexes) {
      const m = /camera2\s*(\d+)/i.exec(String(cams[idx].label || ''));
      if (m) {
        const n = Number(m[1]);
        if (n < bestNum) { bestNum = n; best = idx; }
      }
    }
    if (best >= 0) return best;
    return rearIndexes[0];
  }

  // 카메라 시도 순서 구성
  // - 후면 라벨을 찾으면 그 deviceId 우선
  // - 라벨이 비었거나 후면 판별이 안 되면 facingMode exact environment → environment → deviceId 순 (전면은 마지막)
  function buildCameraAttempts(cams, preferredIndex) {
    const attempts = [];
    const seen = new Set();
    const base = () => ({
      width: { ideal: 1280 },
      height: { ideal: 720 },
    });
    const addDevice = (idx) => {
      if (idx == null || idx < 0 || idx >= cams.length || seen.has('d' + idx)) return;
      const cam = cams[idx];
      const deviceId = cam && cam.id ? String(cam.id) : '';
      if (!deviceId) return;
      seen.add('d' + idx);
      attempts.push({
        mode: 'device',
        cameraIndex: idx,
        label: String((cam && cam.label) || ''),
        arg: deviceId,
        videoConstraints: { deviceId: { exact: deviceId }, ...base() },
      });
    };
    const addFacing = (facingMode) => {
      const key = 'f' + JSON.stringify(facingMode);
      if (seen.has(key)) return;
      seen.add(key);
      attempts.push({
        mode: typeof facingMode === 'object' ? 'facing-exact' : 'facing',
        cameraIndex: -1,
        label: '',
        arg: { facingMode },
        videoConstraints: { facingMode, ...base() },
      });
    };

    const rearIdx = pickRearCameraIndex(cams);
    if (typeof preferredIndex === 'number' && cams[preferredIndex]) {
      addDevice(preferredIndex);
    } else if (rearIdx >= 0) {
      addDevice(rearIdx);
    }

    // 후면을 라벨로 못 찾았을 때는 deviceId보다 facingMode exact environment를 먼저 시도
    addFacing({ exact: 'environment' });
    addFacing('environment');

    // 그래도 실패하면 나머지 카메라들 (전면 라벨은 뒤로)
    const rest = cams.map((_, i) => i).filter((i) => !seen.has('d' + i) && cams[i] && cams[i].id);
    rest.sort((a, b) => {
      const af = FRONT_LABEL_RE.test(String(cams[a].label || '')) ? 1 : 0;
      const bf = FRONT_LABEL_RE.test(String(cams[b].label || '')) ? 1 : 0;
      return af - bf;
    });
    rest.forEach(addDevice);

    if (!attempts.length) addFacing('user');
    return attempts;
  }

  async function startScannerAttempt(attempt) {
    const formats = [
      Html5QrcodeSupportedFormats.EAN_13,
      Html5QrcodeSupportedFormats.EAN_8,
      Html5QrcodeSupportedFormats.UPC_A,
      Html5QrcodeSupportedFormats.CODE_128,
    ];
    const inst = new Html5Qrcode('reader', {
      formatsToSupport: formats,
      useBarCodeDetectorIfSupported: true,
      verbose: false,
    });
    scanner.instance = inst;
    const config = {
      fps: 12,
      qrbox: (vw, vh) => {
        const w = Math.floor(Math.min(vw * 0.86, 340));
        const h = Math.floor(Math.min(w * 0.5, vh * 0.5));
        return { width: Math.max(140, w), height: Math.max(80, h) };
      },
      aspectRatio: 1.3333,
      disableFlip: true,
      // html5-qrcode는 config.videoConstraints가 있으면 첫 인자(cameraIdOrConfig) 대신 이것을 그대로 getUserMedia에 넘김
      videoConstraints: attempt.videoConstraints,
    };
    await inst.start(attempt.arg, config, onScanSuccess, () => { /* 프레임마다 발생하는 미인식 콜백 무시 */ });
    return inst;
  }

  async function startScanner(opts = {}) {
    if (scanner.running || scanner.starting) return;
    if (scanner.switching && !opts.fromSwitch) return;
    if (typeof Html5Qrcode === 'undefined' || typeof Html5QrcodeSupportedFormats === 'undefined') {
      setScannerStatus('스캐너 라이브러리를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 새로고침해 주세요.', 'error');
      return;
    }
    if (!window.isSecureContext) {
      setScannerStatus('카메라는 HTTPS 주소에서만 사용할 수 있어요.', 'error');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScannerStatus('이 브라우저는 카메라를 지원하지 않아요. 아래에서 바코드를 직접 입력해 주세요.', 'error');
      return;
    }

    scanner.starting = true;
    els.btnStartScan.disabled = true;
    setScannerStatus(opts.switching ? '카메라를 전환하는 중…' : '카메라 권한을 확인하는 중…');
    const session = scanner.session;
    await scanner.stopChain;

    try {
      const cams = await Html5Qrcode.getCameras();
      if (session !== scanner.session) return; // 시작 중 중지/탭 이동됨
      if (!cams || cams.length === 0) {
        const err = new Error('no camera');
        err.name = 'NotFoundError';
        throw err;
      }
      scanner.cameras = cams;

      const preferredIndex = typeof opts.cameraIndex === 'number' ? opts.cameraIndex : null;
      const attempts = buildCameraAttempts(cams, preferredIndex);
      let startedAttempt = null;
      let lastErr = null;
      for (const attempt of attempts) {
        try {
          await startScannerAttempt(attempt);
          if (session !== scanner.session) {
            const inst = scanner.instance;
            scanner.instance = null;
            try { if (inst && inst.isScanning) await inst.stop(); } catch (_) { /* noop */ }
            try { if (inst) inst.clear(); } catch (_) { /* noop */ }
            return;
          }
          startedAttempt = attempt;
          break;
        } catch (err) {
          lastErr = err;
          const inst = scanner.instance;
          scanner.instance = null;
          if (inst) {
            try { if (inst.isScanning) await inst.stop(); } catch (_) { /* noop */ }
            try { inst.clear(); } catch (_) { /* noop */ }
          }
          const all = ((err && err.name) || '') + ' ' + ((err && err.message) || String(err || ''));
          if (/NotAllowedError|PermissionDeniedError|SecurityError/i.test(all)) break; // 권한 거부는 재시도 무의미
        }
      }
      if (!startedAttempt) {
        throw lastErr || new Error('no camera could be started');
      }

      scanner.running = true;
      scanner.locked = false;
      scanner.torchOn = false;
      scanner.cameraIndex = startedAttempt.cameraIndex;
      scanner.activeMode = startedAttempt.mode;
      scanner.activeLabel = startedAttempt.label;

      els.scannerStage.classList.add('scanning');
      els.scannerControls.classList.remove('hidden');
      els.btnStopScan.hidden = false;
      els.btnTorch.hidden = true;
      els.btnTorch.textContent = '플래시 켜기';
      els.btnTorch.setAttribute('aria-pressed', 'false');
      if (els.btnSwitchCamera) {
        els.btnSwitchCamera.hidden = false;
        els.btnSwitchCamera.disabled = false;
        els.btnSwitchCamera.title = '현재: ' + (startedAttempt.label || '카메라') + ' · 다음 카메라로 전환';
      }
      els.zoomWrap.hidden = true;
      setScannerStatus('바코드를 사각형 안에 맞춰 주세요', 'ok');
      if (opts.switching) {
        const name = startedAttempt.label || ('카메라 ' + (startedAttempt.cameraIndex >= 0 ? startedAttempt.cameraIndex + 1 : ''));
        toast('카메라를 전환했어요' + (name ? ': ' + name.trim() : ''));
      }

      // 후면 카메라 기능(플래시·줌) 감지
      const inst = scanner.instance;
      try {
        const caps = (inst && typeof inst.getRunningTrackCapabilities === 'function')
          ? inst.getRunningTrackCapabilities() : {};
        if (caps && caps.torch) els.btnTorch.hidden = false;
        if (caps && caps.zoom && typeof caps.zoom.max === 'number' &&
            typeof caps.zoom.min === 'number' && caps.zoom.max > caps.zoom.min) {
          els.zoomRange.min = String(caps.zoom.min);
          els.zoomRange.max = String(caps.zoom.max);
          els.zoomRange.step = String(caps.zoom.step || 0.1);
          els.zoomRange.value = String(caps.zoom.min);
          els.zoomWrap.hidden = false;
        }
      } catch (_) { /* 기능 감지 실패는 무시 */ }
    } catch (err) {
      scanner.instance = null;
      scanner.running = false;
      resetScannerUI();
      setScannerStatus(describeCameraError(err), 'error');
    } finally {
      scanner.starting = false;
      els.btnStartScan.disabled = false;
    }
  }

  async function switchScannerCamera() {
    if (!scanner.running || scanner.starting || scanner.switching) return;
    const cams = scanner.cameras || [];
    if (cams.length < 2) {
      toast('전환할 다른 카메라가 없어요');
      return;
    }
    const nextIndex = scanner.cameraIndex >= 0 ? (scanner.cameraIndex + 1) % cams.length : 0;
    scanner.switching = true;
    if (els.btnSwitchCamera) els.btnSwitchCamera.disabled = true;
    try {
      await stopScanner();
      await startScanner({ cameraIndex: nextIndex, switching: true, fromSwitch: true });
    } finally {
      scanner.switching = false;
      if (els.btnSwitchCamera) els.btnSwitchCamera.disabled = false;
    }
  }

  function onScanSuccess(decodedText) {
    if (!scanner.running || scanner.locked) return;
    const digits = normalizeBarcode(decodedText);
    // EAN-13 / EAN-8 / UPC-A 이면서 체크디지트가 맞는 코드만 채택 (오인식 방지)
    if (!isValidBarcode(digits) || !hasValidCheckDigit(digits)) return;
    scanner.locked = true;
    try { if (navigator.vibrate) navigator.vibrate(60); } catch (_) { /* noop */ }
    stopScanner();
    setScannerStatus('바코드를 인식했어요: ' + digits, 'ok');
    handleBarcode(digits);
  }

  async function toggleTorch() {
    if (!scanner.instance || !scanner.running) return;
    const next = !scanner.torchOn;
    try {
      await scanner.instance.applyVideoConstraints({ advanced: [{ torch: next }] });
      scanner.torchOn = next;
      els.btnTorch.textContent = next ? '플래시 끄기' : '플래시 켜기';
      els.btnTorch.setAttribute('aria-pressed', String(next));
    } catch (_) {
      toast('이 기기에서는 플래시를 지원하지 않아요');
    }
  }

  async function applyZoom(value) {
    if (!scanner.instance || !scanner.running) return;
    try {
      await scanner.instance.applyVideoConstraints({ advanced: [{ zoom: value }] });
    } catch (_) { /* 무시 */ }
  }

  /* =========================================================
     Open Food Facts / Yahoo / 파트너스 프록시
     ========================================================= */
  async function fetchFactsProduct(baseUrl, barcode) {
    const fields = 'code,status,product_name,product_name_ja,product_name_ko,brands,quantity,image_front_small_url,image_front_url';
    const url = baseUrl + encodeURIComponent(barcode) + '.json?fields=' + fields;
    try {
      const data = await fetchJsonWithTimeout(url, 12000);
      if (!data || Number(data.status) !== 1 || !data.product) return { found: false, error: 'notfound' };
      const p = data.product;
      const jpRaw = sanitizeStr(p.product_name_ja || p.product_name || '', 120);
      const koName = sanitizeStr(p.product_name_ko || '', 120);
      const brand = sanitizeStr(String(p.brands || '').split(',')[0] || '', 60);
      const quantity = sanitizeStr(p.quantity || '', 40);
      const name = koName || jpRaw || brand || '상품';
      const jpName = sanitizeStr([brand, jpRaw, quantity].filter(Boolean).join(' · '), 160);
      let image = String(p.image_front_small_url || p.image_front_url || '').trim();
      image = safeUrl(image, ['https://']);
      return { found: true, name, jpName, brand, quantity, image };
    } catch (err) {
      if (err && err.status === 404) return { found: false, error: 'notfound' };
      return {
        found: false,
        error: (err && err.name === 'AbortError') ? 'timeout' : 'network',
      };
    }
  }

  // 식품(OFF) → 뷰티(OBF) → 생활용품(OPF) 순으로 우선순위를 두고 한 번에 조회
  async function fetchPublicProduct(barcode) {
    const bases = [
      { base: OFF_BASE, source: 'off' },
      { base: BEAUTY_BASE, source: 'obf' },
      { base: PRODUCTS_BASE, source: 'opf' },
    ];
    const settled = await Promise.allSettled(bases.map((b) => fetchFactsProduct(b.base, barcode)));
    const results = settled.map((r) => (r.status === 'fulfilled' && r.value ? r.value : { found: false, error: 'network' }));
    for (let i = 0; i < results.length; i += 1) {
      if (results[i].found) return { ...results[i], source: bases[i].source };
    }
    const networkHit = results.some((r) => r.error === 'network');
    const allTimeout = results.every((r) => r.error === 'timeout');
    return { found: false, error: networkHit ? 'network' : (allTimeout ? 'timeout' : 'notfound') };
  }

  function buildDefaultKeyword() {
    if (!current) return '';
    const parts = [current.brand, current.name, current.quantity].filter(Boolean);
    return sanitizeStr(parts.join(' '), 100);
  }

  function getKeyword() {
    if (!current) return '';
    return sanitizeStr(current.searchKeyword || current.name || '', 100);
  }

  function extractYahooHits(data) {
    let raw = [];
    if (Array.isArray(data)) raw = data;
    else if (data && Array.isArray(data.hits)) raw = data.hits;
    else if (data && Array.isArray(data.items)) raw = data.items;
    return raw.slice(0, 12).map((it) => {
      if (!it || typeof it !== 'object') return null;
      const name = sanitizeStr(it.name || it.title || '', 120);
      const priceNum = Number(String(it.price != null ? it.price : (it.salePrice != null ? it.salePrice : '')).replace(/[^\d.]/g, ''));
      const url = safeUrl(it.url || it.link || '', ['https://']);
      const img = it.image && typeof it.image === 'object'
        ? (it.image.small || it.image.medium || it.image.url || '')
        : (it.image || it.imageUrl || '');
      return sanitizeYahooItem({
        name,
        price: Number.isFinite(priceNum) ? priceNum : 0,
        url,
        image: img,
      });
    }).filter(Boolean);
  }

  function setYahooMsg(text) {
    if (els.yahooMsg) els.yahooMsg.textContent = text || '';
  }

  async function searchYahoo() {
    if (!current) return;
    const appid = (settings.yahooClientId || '').trim();
    if (!appid) {
      setYahooMsg('설정 탭에서 Yahoo! 쇼핑 Client ID를 먼저 입력해 주세요.');
      toast('설정 탭에서 Yahoo! Client ID를 입력해 주세요');
      return;
    }
    const proxy = (settings.yahooProxyUrl || '').trim();
    const barcode = current.barcode;
    setYahooMsg('Yahoo! 쇼핑에서 조회 중…');
    els.btnYahooSearch.disabled = true;
    try {
      let url;
      if (proxy) {
        url = proxy + (proxy.includes('?') ? '&' : '?') +
          'appid=' + encodeURIComponent(appid) +
          '&jan=' + encodeURIComponent(barcode) + '&results=10';
      } else {
        url = YAHOO_ENDPOINT + '?appid=' + encodeURIComponent(appid) +
          '&jan_code=' + encodeURIComponent(barcode) + '&results=10';
      }
      let data = await fetchJsonWithTimeout(url, 12000);
      let hits = extractYahooHits(data);

      if (!hits.length) {
        const kw = getKeyword();
        if (kw) {
          const url2 = proxy
            ? proxy + (proxy.includes('?') ? '&' : '?') + 'appid=' + encodeURIComponent(appid) +
              '&query=' + encodeURIComponent(kw) + '&results=10'
            : YAHOO_ENDPOINT + '?appid=' + encodeURIComponent(appid) +
              '&query=' + encodeURIComponent(kw) + '&results=10';
          data = await fetchJsonWithTimeout(url2, 12000);
          hits = extractYahooHits(data);
        }
      }

      current.yahooItems = hits;
      if (hits.length) setYahooMsg('Yahoo! 쇼핑 결과 ' + hits.length + '개 — 마음에 드는 상품의 "이름 적용"을 눌러 주세요.');
      else setYahooMsg('Yahoo! 쇼핑에서 검색 결과가 없어요. 상품명을 바꿔 다시 시도하거나 아래 "Yahoo! JAPAN" 버튼으로 직접 확인해 보세요.');
      persistCurrentNow();
      renderYahooResults();
    } catch (_) {
      current.yahooItems = [];
      renderYahooResults();
      setYahooMsg('브라우저에서 Yahoo! API 직접 호출이 차단됐어요(CORS). 설정 탭에 프록시 URL을 넣거나, 아래 "Yahoo! JAPAN" 버튼으로 직접 확인해 주세요.');
    } finally {
      els.btnYahooSearch.disabled = false;
    }
  }

  function renderYahooUI() {
    const hasId = !!(settings.yahooClientId || '').trim();
    const hasProxy = !!(settings.yahooProxyUrl || '').trim();
    els.yahooBadge.textContent = hasId ? (hasProxy ? '프록시 설정됨' : '설정됨') : '미설정';
    els.yahooBadge.className = 'badge' + (hasId ? ' badge-ok' : '');
    els.yahooDesc.textContent = hasId
      ? (hasProxy
        ? 'Yahoo! 쇼핑 API를 프록시로 호출해 일본 판매가와 상품명을 불러와요.'
        : 'Yahoo! 쇼핑 API로 바코드의 일본 판매가와 상품명을 불러와요.')
      : '설정 탭에서 Yahoo! 쇼핑 Client ID를 입력하면 바코드로 일본 판매가와 상품명을 불러올 수 있어요.';
    if (!hasId) setYahooMsg('');
  }

  function renderYahooResults() {
    const items = (current && Array.isArray(current.yahooItems)) ? current.yahooItems : [];
    if (!items.length) { els.yahooResults.innerHTML = ''; return; }
    els.yahooResults.innerHTML = items.map((it, i) => {
      const titleHtml = it.url
        ? `<a class="result-title" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.name)}</a>`
        : `<span class="result-title">${esc(it.name)}</span>`;
      return `
        <li class="result-item">
          <div class="result-thumb">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '🛍️'}</div>
          <div class="result-main">
            ${titleHtml}
            ${it.price > 0 ? `<span class="result-price">¥${esc(fmtNum(it.price))}</span>` : ''}
          </div>
          <div class="result-actions">
            <button class="btn btn-ghost btn-sm" type="button" data-yahoo-idx="${i}">이름 적용</button>
          </div>
        </li>`;
    }).join('');
  }

  function applyYahooItem(idx) {
    if (!current) return;
    const it = current.yahooItems[idx];
    if (!it) return;
    current.name = sanitizeStr(it.name, 120);
    current.jpName = sanitizeStr(it.name, 160);
    current.searchKeyword = sanitizeStr(it.name, 100);
    if (it.price > 0 && !current.jpy) current.jpy = String(it.price);
    if (it.image && !current.image) current.image = it.image;
    if (current.source === 'notfound' || current.source === '') current.source = 'yahoo';
    else current.nameEdited = true;
    persistCurrentNow();
    renderCompare();
    renderCalc();
    renderSharePreview();
    toast('Yahoo! 쇼핑 상품명을 적용했어요');
  }

  function setPartnerProxyMsg(text) {
    if (els.partnerProxyMsg) els.partnerProxyMsg.textContent = text || '';
  }

  async function searchPartnerProxy() {
    if (!current) return;
    const endpoint = (settings.partnerProxyUrl || '').trim();
    if (!endpoint) { toast('설정 탭에서 파트너스 프록시 URL을 먼저 입력해 주세요'); return; }
    const kw = getKeyword() || current.barcode;
    if (!kw) { toast('검색어가 없어요'); return; }
    els.btnPartnerProxy.disabled = true;
    setPartnerProxyMsg('쿠팡 API로 조회 중…');
    try {
      const url = endpoint + (endpoint.includes('?') ? '&' : '?') + 'q=' + encodeURIComponent(kw);
      const data = await fetchJsonWithTimeout(url, 15000);
      const raw = Array.isArray(data) ? data : (data && Array.isArray(data.items) ? data.items : []);
      const items = raw.slice(0, 12).map((it) => sanitizePartnerItem({
        title: it && (it.title || it.name),
        price: it && (it.price != null ? it.price : it.salePrice),
        image: it && (it.image || it.imageUrl),
        link: it && (it.link || it.url || it.productUrl),
      })).filter(Boolean);
      current.partnerItems = items;
      setPartnerProxyMsg(items.length
        ? '쿠팡 결과 ' + items.length + '개 — "적용"을 누르면 링크와 가격이 채워져요.'
        : '쿠팡 결과가 없어요. 검색어를 바꿔 보세요.');
      persistCurrentNow();
      renderPartnerProxyResults();
    } catch (_) {
      current.partnerItems = [];
      renderPartnerProxyResults();
      setPartnerProxyMsg('프록시 API 호출에 실패했어요. 주소와 응답 형식({"items":[{"title","price","image","link"}]})을 확인해 주세요.');
    } finally {
      els.btnPartnerProxy.disabled = false;
    }
  }

  function renderPartnerProxyResults() {
    const enabled = !!(settings.partnerProxyUrl || '').trim();
    els.partnerProxyBox.classList.toggle('hidden', !enabled);
    if (!enabled) { els.partnerProxyResults.innerHTML = ''; return; }
    const items = (current && Array.isArray(current.partnerItems)) ? current.partnerItems : [];
    if (!items.length) { els.partnerProxyResults.innerHTML = ''; return; }
    els.partnerProxyResults.innerHTML = items.map((it, i) => `
      <li class="result-item">
        <div class="result-thumb">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '🛒'}</div>
        <div class="result-main">
          <a class="result-title" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>
          ${it.price > 0 ? `<span class="result-price">${esc(won(it.price))}</span>` : ''}
        </div>
        <div class="result-actions">
          <button class="btn btn-ghost btn-sm" type="button" data-partner-idx="${i}">적용</button>
        </div>
      </li>`).join('');
  }

  function applyPartnerItem(idx) {
    if (!current) return;
    const it = current.partnerItems[idx];
    if (!it) return;
    current.partnerLink = it.link;
    els.partnerLink.value = it.link;
    if (it.price > 0) {
      const sellStr = String(Math.round(it.price));
      current.sell = sellStr;
      els.koreaPrice.value = fmtInt(it.price);
      els.sellPrice.value = fmtInt(it.price);
    }
    hideError(els.partnerLinkError);
    persistCurrentNow();
    renderSharePreview();
    recalc();
    toast('쿠팡 상품 링크와 가격을 적용했어요');
  }

  /* =========================================================
     상품 조회 플로우
     ========================================================= */
  async function handleBarcode(rawBarcode) {
    const barcode = normalizeBarcode(rawBarcode);
    if (!isValidBarcode(barcode)) {
      toast('바코드 숫자를 확인해 주세요 (8·12·13자리)');
      return;
    }
    const seq = ++lookupSeq;
    stopScanner();
    current = blankCurrent(barcode);
    current.loading = true;
    persistCurrentNow();
    els.pasteName.value = '';
    hideError(els.manualError);
    els.manualBarcode.value = '';
    renderCompare();
    renderCalc();
    renderSharePreview();
    setTab('compare');

    const facts = await fetchPublicProduct(barcode);
    if (seq !== lookupSeq) return; // 더 최신 조회가 시작됨
    current.loading = false;
    if (facts.found) {
      current.source = facts.source || 'off';
      current.name = facts.name;
      current.jpName = facts.jpName;
      current.brand = facts.brand;
      current.quantity = facts.quantity;
      current.image = facts.image;
      current.searchKeyword = buildDefaultKeyword();
      current.note = '';
    } else {
      current.source = 'notfound';
      current.name = '';
      current.jpName = '';
      current.brand = '';
      current.quantity = '';
      current.image = '';
      current.searchKeyword = '';
      current.note = facts.error === 'network' || facts.error === 'timeout'
        ? '네트워크 오류로 상품 정보를 불러오지 못했어요. 아래에서 직접 찾아보세요.'
        : '';
    }
    persistCurrentNow();
    renderCompare();
    renderCalc();
    renderSharePreview();

    if (facts.found) {
      toast('상품 정보를 불러왔어요');
      loadAiSummaryForCurrent();
      loadWebsearchForCurrent();
    } else if (settings.yahooClientId) {
      searchYahoo();
    }
  }

  /* =========================================================
     AI 상품 한눈에 보기 (Gemini + 24시간 localStorage 캐시)
     ========================================================= */
  let aiReqSeq = 0;

  function aiCacheKey(item) {
    if (!item) return '';
    const title = sanitizeStr(item.name || item.jpName || '', 120).toLowerCase();
    const brand = sanitizeStr(item.brand || '', 60).toLowerCase();
    if (!title) return '';
    return `${item.barcode || ''}|${title}|${brand}`;
  }

  function readAiCache(key) {
    if (!key) return null;
    const map = readJSON(STORAGE.aiSummary, {});
    if (!map || typeof map !== 'object') return null;
    const entry = map[key];
    if (!entry || !entry.summary) return null;
    if (Date.now() - (Number(entry.at) || 0) > AI_CACHE_TTL_MS) return null;
    return entry.summary;
  }

  function writeAiCache(key, summary) {
    if (!key || !summary) return;
    const map = readJSON(STORAGE.aiSummary, {}) || {};
    const now = Date.now();
    const entries = Object.entries(map)
      .filter(([, v]) => v && now - (Number(v.at) || 0) <= AI_CACHE_TTL_MS)
      .sort((a, b) => (Number(b[1].at) || 0) - (Number(a[1].at) || 0))
      .slice(0, AI_CACHE_MAX - 1);
    const next = Object.fromEntries(entries);
    next[key] = { at: now, summary };
    writeJSON(STORAGE.aiSummary, next);
  }

  function renderAiSummary() {
    const card = els.aiSummaryCard;
    if (!card) return;
    if (!current || current.loading) {
      card.classList.add('hidden');
      return;
    }
    const title = sanitizeStr(current.name || current.jpName || '', 120);
    if (!title) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');

    const key = aiCacheKey(current);
    const summary = current.aiSummary || readAiCache(key);

    if (current.aiLoading) {
      els.aiSummaryLoading.classList.remove('hidden');
      els.aiSummaryBody.classList.add('hidden');
      els.aiSummaryError.classList.add('hidden');
      els.aiSummaryBadge.textContent = '정리 중';
      return;
    }

    if (summary) {
      els.aiSummaryLoading.classList.add('hidden');
      els.aiSummaryBody.classList.remove('hidden');
      els.aiSummaryError.classList.add('hidden');
      els.aiSummaryBadge.textContent = summary.cached ? 'Gemini · 캐시' : 'Gemini';
      els.aiSummaryHeadline.textContent = summary.headline || '';
      els.aiSummaryFeatures.innerHTML = '';
      (Array.isArray(summary.features) ? summary.features : []).forEach((f) => {
        const li = document.createElement('li');
        li.textContent = f;
        els.aiSummaryFeatures.appendChild(li);
      });
      if (summary.tip) {
        els.aiSummaryTip.textContent = '💡 ' + summary.tip;
        els.aiSummaryTip.classList.remove('hidden');
      } else {
        els.aiSummaryTip.classList.add('hidden');
      }
      return;
    }

    if (current.aiError) {
      els.aiSummaryLoading.classList.add('hidden');
      els.aiSummaryBody.classList.add('hidden');
      els.aiSummaryError.classList.remove('hidden');
      els.aiSummaryBadge.textContent = 'Gemini';
      els.aiSummaryErrorText.textContent = current.aiError;
      return;
    }

    card.classList.add('hidden');
  }

  async function loadAiSummaryForCurrent({ force = false } = {}) {
    if (!current || current.loading) return;
    const title = sanitizeStr(current.name || current.jpName || '', 120);
    if (!title) return;

    const key = aiCacheKey(current);
    if (!force) {
      const cached = readAiCache(key);
      if (cached) {
        current.aiSummary = { ...cached, cached: true };
        current.aiLoading = false;
        current.aiError = '';
        renderAiSummary();
        return;
      }
    }

    const seq = ++aiReqSeq;
    const targetBarcode = current.barcode;
    current.aiLoading = true;
    current.aiError = '';
    if (force) current.aiSummary = null;
    renderAiSummary();

    try {
      const qs = new URLSearchParams({
        barcode: current.barcode || '',
        name: sanitizeStr(current.name || '', 120),
        jpName: sanitizeStr(current.jpName || '', 120),
        brand: sanitizeStr(current.brand || '', 60),
        quantity: sanitizeStr(current.quantity || '', 40),
      });
      const res = await fetch('/api/summary?' + qs.toString(), {
        headers: { Accept: 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (seq !== aiReqSeq || !current || current.barcode !== targetBarcode) return;

      current.aiLoading = false;
      if (!res.ok || !data || !data.ok || !data.summary) {
        current.aiError = (data && data.message) || 'AI 요약을 불러오지 못했어요.';
        renderAiSummary();
        return;
      }
      current.aiSummary = { ...data.summary, cached: !!data.cached };
      current.aiError = '';
      writeAiCache(key, data.summary);
      renderAiSummary();
      // AI가 더 나은 한국어 검색어를 줬으면 웹·블로그 검색을 그 검색어로 다시 한다
      const usedQuery = current.websearch && current.websearch.query;
      const smart = preferredWebsearchQuery(current);
      if (smart && hasHangulText(smart) && (!usedQuery || usedQuery !== smart)) {
        loadWebsearchForCurrent({ force: true });
      }
    } catch (_) {
      if (seq !== aiReqSeq || !current || current.barcode !== targetBarcode) return;
      current.aiLoading = false;
      current.aiError = '네트워크 문제로 AI 요약을 불러오지 못했어요.';
      renderAiSummary();
    }
  }

  /* =========================================================
     🔎 한국 웹·블로그 검색 (NAVER API HUB + 6시간 localStorage 캐시)
     - 상품명이 잡히면 자동으로 /api/summary?mode=websearch 를 불러 카드에 바로 띄운다
     - 서버가 일일 하드캡·레이트 리밋으로 보호하므로, 429면 안내만 보여 준다
     ========================================================= */
  const WEB_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  const WEB_CACHE_MAX = 40;
  let webReqSeq = 0;

  function websearchQueryFor(item) {
    if (!item) return '';
    const kw = sanitizeStr(item.searchKeyword || '', 100);
    if (kw) return kw;
    return sanitizeStr([item.brand, item.name || item.jpName].filter(Boolean).join(' '), 100);
  }

  // 영문·일문 상품명은 네이버에서 한국 문서를 잘 못 찾는다 — AI 요약이 준 한국어 검색어를 우선 쓴다
  function preferredWebsearchQuery(item) {
    if (!item) return '';
    const ko = sanitizeStr(item.aiSummary && item.aiSummary.searchKo, 40);
    if (ko && /[\uAC00-\uD7A3]/.test(ko)) return ko;
    return websearchQueryFor(item);
  }

  function hasHangulText(s) {
    return /[\uAC00-\uD7A3]/.test(String(s || ''));
  }

  // AI 요약이 아직 안 왔을 때만 잠깐 기다린다 (최대 maxMs)
  function waitForAiSummary(maxMs) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (!current) return resolve();
        if (current.aiSummary || current.aiError || !current.aiLoading) return resolve();
        if (Date.now() - started > maxMs) return resolve();
        setTimeout(tick, 250);
      };
      tick();
    });
  }

  function webCacheKey(query) {
    return sanitizeStr(query, 100).toLowerCase();
  }

  function readWebCache(key) {
    if (!key) return null;
    const map = readJSON(STORAGE.websearch, {});
    if (!map || typeof map !== 'object') return null;
    const entry = map[key];
    if (!entry || !entry.at || !Array.isArray(entry.results)) return null;
    if (Date.now() - (Number(entry.at) || 0) > WEB_CACHE_TTL_MS) return null;
    return { query: entry.query || '', results: entry.results, counts: entry.counts || null };
  }

  function writeWebCache(key, payload) {
    if (!key || !payload) return;
    const map = readJSON(STORAGE.websearch, {}) || {};
    const now = Date.now();
    const entries = Object.entries(map)
      .filter(([, v]) => v && now - (Number(v.at) || 0) <= WEB_CACHE_TTL_MS)
      .sort((a, b) => (Number(b[1].at) || 0) - (Number(a[1].at) || 0))
      .slice(0, WEB_CACHE_MAX - 1);
    const next = Object.fromEntries(entries);
    next[key] = { at: now, query: payload.query || '', results: payload.results || [], counts: payload.counts || null };
    writeJSON(STORAGE.websearch, next);
  }

  // 서버·캐시에서 온 결과를 화면에 넣기 전에 한 번 더 정제
  function sanitizeWebResult(it) {
    if (!it || typeof it !== 'object') return null;
    const title = sanitizeStr(it.title, 120);
    const link = safeUrl(it.link, ['https://', 'http://']);
    if (!title || !link) return null;
    const source = it.source === 'blog' ? 'blog' : 'web';
    return {
      title,
      link,
      description: sanitizeStr(it.description, 180),
      source,
      blogger: sanitizeStr(it.blogger, 30),
      date: sanitizeStr(it.date, 10),
    };
  }

  function webResultMeta(r) {
    const bits = [];
    bits.push(r.source === 'blog' ? '블로그' : '웹문서');
    if (r.blogger) bits.push(r.blogger);
    if (r.date) bits.push(r.date);
    return bits.join(' · ');
  }

  function renderWebsearch() {
    const card = els.websearchCard;
    if (!card) return;
    if (!current || current.loading) {
      card.classList.add('hidden');
      return;
    }
    const title = sanitizeStr(current.name || current.jpName || '', 120);
    const query = preferredWebsearchQuery(current);
    if (!title || !query) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');

    const state = current.websearch || null;
    if (els.websearchQueryLine) {
      els.websearchQueryLine.textContent = '검색어 · ' + ((state && state.query) || query);
    }

    if (current.websearchLoading) {
      els.websearchLoading.classList.remove('hidden');
      els.websearchList.classList.add('hidden');
      els.websearchEmpty.classList.add('hidden');
      els.websearchError.classList.add('hidden');
      els.websearchFoot.classList.add('hidden');
      els.websearchBadge.textContent = '찾는 중';
      return;
    }

    const results = (state && Array.isArray(state.results))
      ? state.results.map(sanitizeWebResult).filter(Boolean) : [];

    if (results.length) {
      els.websearchLoading.classList.add('hidden');
      els.websearchEmpty.classList.add('hidden');
      els.websearchError.classList.add('hidden');
      els.websearchList.classList.remove('hidden');
      els.websearchList.innerHTML = '';
      results.forEach((r) => {
        const li = document.createElement('li');
        li.className = 'websearch-item';

        const a = document.createElement('a');
        a.className = 'websearch-link';
        a.href = r.link;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';

        const t = document.createElement('span');
        t.className = 'websearch-title';
        t.textContent = r.title;
        a.appendChild(t);

        const meta = document.createElement('span');
        meta.className = 'websearch-meta';
        meta.textContent = webResultMeta(r);
        a.appendChild(meta);

        if (r.description) {
          const d = document.createElement('span');
          d.className = 'websearch-desc';
          d.textContent = r.description;
          a.appendChild(d);
        }

        li.appendChild(a);
        els.websearchList.appendChild(li);
      });
      els.websearchFoot.classList.remove('hidden');
      els.websearchBadge.textContent = state && state.cached ? '네이버 · 캐시' : '네이버';
      return;
    }

    if (current.websearchError) {
      els.websearchLoading.classList.add('hidden');
      els.websearchList.classList.add('hidden');
      els.websearchEmpty.classList.add('hidden');
      els.websearchError.classList.remove('hidden');
      els.websearchFoot.classList.add('hidden');
      els.websearchBadge.textContent = '네이버';
      els.websearchErrorText.textContent = current.websearchError;
      return;
    }

    if (state) {
      els.websearchLoading.classList.add('hidden');
      els.websearchList.classList.add('hidden');
      els.websearchError.classList.add('hidden');
      els.websearchEmpty.classList.remove('hidden');
      els.websearchFoot.classList.remove('hidden');
      els.websearchBadge.textContent = '네이버';
      return;
    }

    if (current.websearchTried) {
      // 검색어를 고쳐서 다시 찾기 전 상태 — 카드가 사라지지 않게 안내만 한다
      els.websearchLoading.classList.add('hidden');
      els.websearchList.classList.add('hidden');
      els.websearchError.classList.add('hidden');
      els.websearchEmpty.classList.remove('hidden');
      els.websearchFoot.classList.remove('hidden');
      els.websearchBadge.textContent = '네이버';
      return;
    }

    card.classList.add('hidden');
  }

  async function loadWebsearchForCurrent({ force = false, query: explicitQuery = '' } = {}) {
    if (!current || current.loading) return;

    // 영문·일문 검색어뿐이고 AI 요약이 아직 오는 중이면, 한국어 검색어를 받아서 찾는다
    if (!explicitQuery && !hasHangulText(websearchQueryFor(current)) && !current.websearch) {
      await waitForAiSummary(6000);
      if (!current) return;
    }
    const query = sanitizeStr(explicitQuery, 100) || preferredWebsearchQuery(current);
    if (!query) return;
    const key = webCacheKey(query);

    if (!force) {
      const cached = readWebCache(key);
      if (cached) {
        current.websearch = { ...cached, cached: true };
        current.websearchLoading = false;
        current.websearchError = '';
        current.websearchTried = true;
        renderWebsearch();
        return;
      }
    }

    const seq = ++webReqSeq;
    const targetBarcode = current.barcode || '';
    const targetQuery = query;
    current.websearchLoading = true;
    current.websearchError = '';
    if (force) current.websearch = null;
    renderWebsearch();

    try {
      const qs = new URLSearchParams({
        mode: 'websearch',
        query,
        // 결과가 적을 때 서버가 상품명만으로 한 번 더 찾아볼 수 있게 함께 보낸다
        name: sanitizeStr(current.name || current.jpName || '', 100),
        brand: sanitizeStr(current.brand || '', 60),
      });
      const res = await fetch('/api/summary?' + qs.toString(), {
        headers: { Accept: 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (seq !== webReqSeq || !current || (current.barcode || '') !== targetBarcode) return;

      current.websearchLoading = false;
      current.websearchTried = true;
      if (preferredWebsearchQuery(current) !== targetQuery && websearchQueryFor(current) !== targetQuery) {
        // 불러오는 사이에 검색어가 바뀜 — 이 응답은 버리고 안내만 다시 그린다
        renderWebsearch();
        return;
      }
      if (!res.ok || !data || !data.ok) {
        current.websearchError = (data && data.message) || (res.status === 404
          ? '한국 웹·블로그 검색은 yenscan.vercel.app 에서 볼 수 있어요.'
          : '한국 웹·블로그 검색을 불러오지 못했어요.');
        renderWebsearch();
        return;
      }
      const payload = {
        query: sanitizeStr(data.query, 100) || query,
        results: (Array.isArray(data.results) ? data.results : []).slice(0, 6),
        counts: data.counts && typeof data.counts === 'object' ? data.counts : null,
      };
      current.websearch = { ...payload, cached: !!data.cached };
      current.websearchError = '';
      writeWebCache(key, payload);
      renderWebsearch();
    } catch (_) {
      if (seq !== webReqSeq || !current || (current.barcode || '') !== targetBarcode) return;
      current.websearchLoading = false;
      current.websearchError = '네트워크 문제로 한국 웹·블로그 검색을 불러오지 못했어요.';
      current.websearchTried = true;
      renderWebsearch();
    }
  }

  /* =========================================================
     사진(옷·잡화) AI 인식
     - 카메라로 찍거나 앨범에서 고른 사진을 최대 1024px JPEG로 축소
     - /api/summary (mode: 'vision')로 보내 브랜드·상품명(한/영/일)·품번·엔화 가격·KREAM 검색어를 받는다
     - 사진은 저장하지 않고 이 화면 미리보기로만 메모리에 둔다
     ========================================================= */
  let scanMode = 'barcode';
  const photo = { busy: false, seq: 0, previewUrl: '' };

  function setPhotoStatus(text, kind) {
    const el = els.photoStatus;
    if (!el) return;
    el.textContent = text || '';
    el.className = 'photo-status' + (kind ? ' ' + kind : '');
  }

  function setScanMode(mode) {
    scanMode = mode === 'photo' ? 'photo' : 'barcode';
    $$('.scan-mode-btn').forEach((b) => {
      const on = b.dataset.scanMode === scanMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    if (els.scanPanelBarcode) els.scanPanelBarcode.classList.toggle('hidden', scanMode !== 'barcode');
    if (els.scanPanelPhoto) els.scanPanelPhoto.classList.toggle('hidden', scanMode !== 'photo');
    if (scanMode === 'photo') stopScanner();
  }

  function openPhotoInput(kind) {
    const input = kind === 'camera' ? els.photoInputCamera : els.photoInputFile;
    if (!input) return;
    try { input.click(); } catch (_) { toast('이 브라우저에서는 사진을 열 수 없어요'); }
  }

  // 바코드 미등록 안내에서 사진 스캔으로 바로 이어 준다
  function goPhotoScan(kind) {
    setTab('scan', { scroll: false });
    setScanMode('photo');
    const card = els.photoCard;
    if (card && card.scrollIntoView) {
      try { card.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) { /* noop */ }
    }
    openPhotoInput(kind);
  }

  function loadImageElement(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode_failed')); };
      img.src = url;
    });
  }

  async function fileToJpegDataUrl(file) {
    if (!file) throw new Error('not_image');
    const type = String(file.type || '');
    // 일부 안드로이드 카메라·피커는 type을 비워 보낸다 — 비었으면 디코딩으로 판단
    if (type && !/^image\//.test(type)) throw new Error('not_image');
    let source = null;
    try {
      if (typeof createImageBitmap === 'function') {
        source = await createImageBitmap(file, { imageOrientation: 'from-image' });
      }
    } catch (_) { source = null; }
    if (!source) source = await loadImageElement(file);

    const w0 = source.width || source.naturalWidth || 0;
    const h0 = source.height || source.naturalHeight || 0;
    if (!w0 || !h0) throw new Error('decode_failed');

    const scale = Math.min(1, VISION_MAX_SIDE / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('decode_failed');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    if (source.close) { try { source.close(); } catch (_) { /* noop */ } }

    let quality = 0.82;
    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    while (dataUrl.length > VISION_MAX_DATA_URL && quality > 0.45) {
      quality -= 0.12;
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    }
    return dataUrl;
  }

  function showPhotoPreview(dataUrl) {
    photo.previewUrl = dataUrl || '';
    if (els.photoPreview && dataUrl) els.photoPreview.src = dataUrl;
    if (els.photoPreviewWrap) els.photoPreviewWrap.classList.toggle('hidden', !dataUrl);
    renderProductImage();
  }

  function clearPhoto() {
    photo.seq += 1;
    photo.busy = false;
    showPhotoPreview('');
    if (els.photoPreview) els.photoPreview.removeAttribute('src');
    setPhotoStatus('사진을 지웠어요. 다시 찍어 보세요.');
    if (els.photoLoading) els.photoLoading.classList.add('hidden');
    if (els.btnPhotoCapture) els.btnPhotoCapture.disabled = false;
    if (els.btnPhotoPick) els.btnPhotoPick.disabled = false;
  }

  async function handlePhotoFile(file) {
    if (!file || photo.busy) return;
    photo.busy = true;
    const seq = ++photo.seq;
    els.photoLoading.classList.remove('hidden');
    setPhotoStatus('사진을 준비하는 중…');
    if (els.btnPhotoCapture) els.btnPhotoCapture.disabled = true;
    if (els.btnPhotoPick) els.btnPhotoPick.disabled = true;
    try {
      const dataUrl = await fileToJpegDataUrl(file);
      if (seq !== photo.seq) return;
      showPhotoPreview(dataUrl);
      setPhotoStatus('사진에서 브랜드·품번·가격을 읽는 중…');

      const res = await fetch('/api/summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ mode: 'vision', image: dataUrl }),
      });
      const data = await res.json().catch(() => null);
      if (seq !== photo.seq) return;

      if (!res.ok || !data || !data.ok || !data.vision) {
        setPhotoStatus((data && data.message) || '사진을 인식하지 못했어요. 가격택을 가까이에서 다시 찍어 주세요.', 'error');
        return;
      }
      if (data.vision.empty) {
        setPhotoStatus(data.message || '사진에서 상품 정보를 읽지 못했어요. 가격택이나 라벨을 가까이에서 다시 찍어 주세요.', 'error');
        return;
      }
      setPhotoStatus('사진에서 읽었어요. 비교 탭에서 확인하세요.', 'ok');
      applyVisionResult(data.vision);
    } catch (err) {
      if (seq !== photo.seq) return;
      const msg = err && err.message === 'not_image'
        ? '사진 파일(이미지)만 올릴 수 있어요.'
        : '사진을 처리하지 못했어요. 다시 찍어 주세요.';
      setPhotoStatus(msg, 'error');
    } finally {
      photo.busy = false;
      if (els.photoLoading) els.photoLoading.classList.add('hidden');
      if (els.btnPhotoCapture) els.btnPhotoCapture.disabled = false;
      if (els.btnPhotoPick) els.btnPhotoPick.disabled = false;
    }
  }

  function applyVisionResult(v) {
    const brand = sanitizeStr(v.brand, 60);
    const nameKo = sanitizeStr(v.nameKo, 80);
    const nameEn = sanitizeStr(v.nameEn, 90);
    const nameJa = sanitizeStr(v.nameJa, 90);
    const modelCode = sanitizeStr(v.modelCode || v.itemCode, 40);
    const title = nameKo || nameEn || nameJa || brand || (modelCode ? '품번 ' + modelCode : '사진 인식 상품');

    const cur = blankCurrent('');
    cur.source = 'vision';
    cur.brand = brand;
    cur.name = title;
    cur.jpName = sanitizeStr([brand, nameJa || nameEn].filter(Boolean).join(' '), 160);
    cur.modelCode = modelCode;
    cur.tagBarcode = String(v.barcode || '').replace(/\D/g, '').slice(0, 14);
    cur.priceOriginal = v.priceOriginalJpy ? String(v.priceOriginalJpy) : '';
    cur.category = sanitizeStr(v.category, 20);
    cur.color = sanitizeStr(v.color, 20);
    cur.material = sanitizeStr(v.material, 30);
    // 크림 검색어: AI가 준 영문 검색어 → 없으면 「브랜드 품번」 또는 품번만
    cur.kreamQuery = sanitizeStr(v.kreamQuery, 80) ||
      sanitizeStr([brand, modelCode].filter(Boolean).join(' '), 80);
    cur.vision = { confidence: sanitizeStr(v.confidence, 10), notes: sanitizeStr(v.notes, 40) };
    cur.searchKeyword = sanitizeStr([brand, nameKo || nameEn || modelCode].filter(Boolean).join(' ') || title, 100);
    if (v.priceJpy) {
      cur.jpy = String(v.priceJpy);
      // 税込 가격이면 면세 10% 계산을 켜고, 税抜 가격이면 그대로 둔다
      cur.taxFree = v.priceIncludesTax !== false;
    } else {
      cur.jpy = '';
      cur.taxFree = true;
    }
    cur.loading = false;

    current = cur;
    persistCurrentNow();
    renderCompare();
    renderCalc();
    renderSharePreview();
    setTab('compare');

    // 사진에서 품번·상품명을 읽었으니 한국 웹·블로그 검색도 바로 돌린다
    loadWebsearchForCurrent();

    if (v.priceJpy) {
      const eff = cur.taxFree ? v.priceJpy / 1.1 : v.priceJpy;
      const saved = (v.priceOriginalJpy && v.priceOriginalJpy > v.priceJpy)
        ? ' (정가 ¥' + fmtNum(v.priceOriginalJpy) + ')'
        : '';
      toast('사진에서 읽었어요 · ¥' + fmtNum(v.priceJpy) + saved + ' → 약 ' + won(eff * rate));
    } else {
      toast(modelCode ? '사진에서 품번 ' + modelCode + '을 읽었어요' : '사진에서 상품 정보를 읽었어요');
    }
  }

  function isFashionCategory(cat) {
    return FASHION_CATEGORIES.includes(String(cat || '').trim());
  }

  // 크림 검색어: AI가 만든 영문 검색어 → 없으면 브랜드 + 영문/한글 상품명
  function kreamKeyword() {
    if (!current) return '';
    if (current.kreamQuery) return sanitizeStr(current.kreamQuery, 80);
    const parts = [current.brand, current.nameEn || current.name].filter(Boolean);
    return sanitizeStr(parts.join(' '), 80);
  }

  function buildKreamUrl(query) {
    const q = sanitizeStr(query, 80);
    return KREAM_SEARCH_BASE + encodeURIComponent(q);
  }

  function openKreamSearch(query) {
    const q = sanitizeStr(query, 80);
    if (!q) { toast('크림에서 검색할 브랜드·모델명을 입력해 주세요'); if (els.kreamQuery) els.kreamQuery.focus(); return; }
    let win = null;
    try { win = window.open(buildKreamUrl(q), '_blank'); } catch (_) { win = null; }
    if (win) { try { win.opener = null; } catch (_) { /* noop */ } }
    else { toast('팝업이 차단됐어요. 아래 크림 버튼을 눌러 주세요'); }
  }

  function renderKreamQuick() {
    const card = els.kreamQuickCard;
    if (!card) return;
    const show = !!(current && (current.kreamQuery || isFashionCategory(current.category)));
    card.classList.toggle('hidden', !show);
    if (!show) return;
    const kw = kreamKeyword();
    if (els.kreamQuery && document.activeElement !== els.kreamQuery) els.kreamQuery.value = kw;
    if (els.kreamHint) {
      els.kreamHint.textContent = current.kreamQuery
        ? 'AI가 고른 영문 검색어예요. 크림은 영문 브랜드명으로 찾을 때 가장 잘 나와요.'
        : '브랜드·모델명으로 검색어를 채웠어요. 필요하면 고쳐 주세요.';
    }
  }

  /* =========================================================
     비교 탭 렌더
     ========================================================= */
  function hideError(el) { if (el) { el.hidden = true; el.textContent = ''; } }
  function showError(el, msg) { if (el) { el.hidden = false; el.textContent = msg; } }

  function sourceLabel(src) {
    switch (src) {
      case 'off': return 'Open Food Facts';
      case 'obf': return 'Open Beauty Facts';
      case 'opf': return 'Open Products Facts';
      case 'notfound': return 'DB 미등록';
      case 'manual': return '직접 입력';
      case 'yahoo': return 'Yahoo! 쇼핑';
      case 'shared': return '공유 카드';
      case 'vision': return 'AI 사진 인식';
      default: return '상품 정보';
    }
  }

  function noteText() {
    if (!current) return '';
    if (current.loading) return '';
    if (current.nameEdited) return '직접 입력한 상품명이 적용돼 있어요.';
    if (current.source === 'vision') {
      const v = current.vision || {};
      const bits = ['사진에서 읽은 정보예요'];
      if (v.notes) bits.push(v.notes);
      if (v.confidence === 'low') bits.push('정확도가 낮아요 — 가격택을 가까이에서 다시 찍어 보세요');
      else if (v.confidence === 'medium') bits.push('사진만 보고 추정했어요 — 가격택을 찍으면 더 정확해요');
      return bits.join(' · ');
    }
    if (current.source === 'off') return 'Open Food Facts에서 불러온 정보예요.';
    if (current.source === 'obf') return 'Open Beauty Facts에서 불러온 뷰티 정보예요.';
    if (current.source === 'opf') return 'Open Products Facts에서 불러온 정보예요.';
    if (current.source === 'notfound') return '공개 DB에 등록되지 않은 상품이에요. 위의 📸 사진 탭에서 가격택을 찍거나 아래에서 상품명을 확인해 주세요.';
    if (current.source === 'yahoo') return 'Yahoo! 쇼핑 결과에서 가져온 상품명이에요.';
    if (current.source === 'manual') return '직접 입력한 상품명이에요.';
    return current.note || '';
  }

  function updateLookupLinks() {
    // 일본 상품 정보 더 찾아보기: 바코드 → 품번 → 택 바코드 → 검색어 순으로 쓴다
    const q = encodeURIComponent(
      current.barcode || current.modelCode || current.tagBarcode || getKeyword() || ''
    );
    els.lookGoogle.href = 'https://www.google.com/search?q=' + q;
    els.lookYahoo.href = 'https://search.yahoo.co.jp/search?p=' + q;
    els.lookRakuten.href = 'https://search.rakuten.co.jp/search/mall/' + q + '/';
    els.lookAmazon.href = 'https://www.amazon.co.jp/s?k=' + q;
  }

  function updateCompareLinks() {
    const kw = getKeyword() || (current ? (current.barcode || current.modelCode) : '') || '';
    const q = encodeURIComponent(kw);
    els.linkCoupang.href = 'https://www.coupang.com/np/search?q=' + q;
    els.linkKream.href = buildKreamUrl(kreamKeyword() || kw);
    els.linkNaver.href = 'https://search.shopping.naver.com/search/all?query=' + q + '&sort=price_asc';
  }

  function renderProductImage() {
    const img = els.productImage;
    const ph = els.productPlaceholder;
    const photoSrc = (current && current.source === 'vision' && !current.image) ? photo.previewUrl : '';
    const src = (current && current.image) || photoSrc;
    if (src) {
      img.onerror = () => { img.hidden = true; ph.hidden = false; };
      img.src = src;
      img.hidden = false;
      ph.hidden = true;
    } else {
      img.hidden = true;
      img.removeAttribute('src');
      ph.hidden = false;
    }
  }

  // 사진에서 읽은 엔화 가격 → 면세·원화 환산을 상품 카드에 바로 보여 준다
  function renderProductPriceLine() {
    const el = els.productPriceLine;
    if (!el) return;
    const jpy = current ? parseNumber(current.jpy) : NaN;
    if (!Number.isFinite(jpy) || jpy <= 0) {
      el.innerHTML = '';
      el.classList.add('hidden');
      return;
    }
    const taxFree = current.taxFree !== false;
    const eff = taxFree ? jpy / 1.1 : jpy;
    const orig = parseNumber(current.priceOriginal);
    const parts = [];
    if (Number.isFinite(orig) && orig > jpy) {
      const off = Math.round((1 - jpy / orig) * 100);
      parts.push(`<span class="pp-orig">¥${esc(fmtNum(orig))}</span> → <b>¥${esc(fmtNum(jpy))}</b> <span class="pp-off">${off}% 할인</span>`);
    } else {
      parts.push(`일본 <b>¥${esc(fmtNum(jpy))}</b>`);
    }
    parts.push(taxFree
      ? `<span class="pp-dim">면세 ¥${esc(fmtInt(eff))}</span>`
      : '<span class="pp-dim">세금 포함가 그대로</span>');
    parts.push(`→ 약 <b>${esc(won(eff * rate))}</b>`);
    el.innerHTML = parts.join(' ');
    el.classList.remove('hidden');
  }

  function renderVisionMeta() {
    const el = els.productVisionMeta;
    if (!el) return;
    if (!current || current.source !== 'vision') {
      el.innerHTML = '';
      el.classList.add('hidden');
      return;
    }
    const chips = [];
    if (current.category) chips.push(`<span class="vm-chip">${esc(current.category)}</span>`);
    if (current.modelCode) chips.push(`<span class="vm-chip vm-code">품번 ${esc(current.modelCode)}</span>`);
    if (current.color) chips.push(`<span class="vm-chip">${esc(current.color)}</span>`);
    if (current.material) chips.push(`<span class="vm-chip">${esc(current.material)}</span>`);
    if (current.vision && current.vision.confidence === 'low') chips.push('<span class="vm-chip vm-warn">정확도 낮음</span>');
    if (current.tagBarcode) {
      chips.push(`<button class="vm-chip vm-link" type="button" data-barcode-lookup="${esc(current.tagBarcode)}">택 바코드 ${esc(current.tagBarcode)} 조회</button>`);
    }
    el.innerHTML = chips.join('');
    el.classList.toggle('hidden', chips.length === 0);
  }

  function renderCompare() {
    if (!els.compareEmpty) return;
    if (!current) {
      els.compareEmpty.classList.remove('hidden');
      els.compareTopBody.classList.add('hidden');
      els.compareBottomBody.classList.add('hidden');
      return;
    }
    els.compareEmpty.classList.add('hidden');
    els.compareTopBody.classList.remove('hidden');
    els.compareBottomBody.classList.remove('hidden');

    els.productLoading.classList.toggle('hidden', !current.loading);

    // 상품 카드
    let title = current.name;
    if (!title) title = current.loading ? '조회 중…' : '상품명 미확인';
    els.productName.textContent = title;

    const metaParts = [];
    if (current.brand) metaParts.push(current.brand);
    if (current.quantity) metaParts.push(current.quantity);
    // 상품명이 이미 품번으로 시작하면 메타에서 중복 표시하지 않음
    if (current.modelCode && !String(current.name || '').includes(current.modelCode)) {
      metaParts.push('품번 ' + current.modelCode);
    }
    els.productMeta.textContent = metaParts.join(' · ');

    renderProductPriceLine();
    renderVisionMeta();
    els.productNote.textContent = noteText();

    els.productSource.textContent = current.loading ? '조회 중…' : sourceLabel(current.source);
    let badgeCls = 'badge';
    if (current.source === 'notfound') badgeCls += ' badge-warn';
    else if (current.source === 'off' || current.source === 'obf' || current.source === 'opf') badgeCls += ' badge-ok';
    else if (current.source === 'vision') badgeCls += ' badge-ai';
    els.productSource.className = badgeCls;

    if (current.barcode) {
      els.productBarcodeBtn.textContent = current.barcode;
      els.productBarcodeBtn.title = '바코드 복사';
      els.productBarcodeBtn.classList.remove('hidden');
    } else {
      els.productBarcodeBtn.textContent = '';
      els.productBarcodeBtn.classList.add('hidden');
    }

    renderProductImage();

    els.notFoundCard.classList.toggle('hidden', !(current.loading === false && current.source === 'notfound'));

    updateLookupLinks();
    updateCompareLinks();

    if (document.activeElement !== els.searchKeyword) {
      els.searchKeyword.value = current.searchKeyword || '';
    }

    renderYahooUI();
    renderPartnerProxyResults();
    renderAiSummary();
    renderKreamQuick();
    renderWebsearch();

    if (document.activeElement !== els.partnerLink) els.partnerLink.value = current.partnerLink || '';
    if (document.activeElement !== els.cardMemo) els.cardMemo.value = current.memo || '';
    if (document.activeElement !== els.koreaPrice) els.koreaPrice.value = current.sell || '';

    renderSharePreview();
  }

  /* =========================================================
     계산기
     ========================================================= */
  function recalc() {
    if (!els.jpyPrice) return;
    const jpyText = els.jpyPrice.value.trim();
    const jpy = parseNumber(jpyText);
    const taxFree = els.taxFreeToggle.checked;
    const hasJpy = jpyText !== '' && Number.isFinite(jpy) && jpy > 0;

    let eff = NaN;
    let krw = NaN;
    if (hasJpy) {
      eff = taxFree ? (jpy / 1.1) : jpy;
      krw = eff * rate;
      els.taxFreePrice.textContent = taxFree
        ? `¥${fmtNum(eff)} (세금 ¥${fmtNum(jpy - eff)} 제외)`
        : `¥${fmtNum(jpy)} (세금 포함)`;
      els.convertedKrw.textContent = won(krw);
    } else {
      els.taxFreePrice.textContent = '—';
      els.convertedKrw.textContent = '—';
    }

    const sellText = els.sellPrice.value.trim();
    const sell = parseNumber(sellText);
    const extra = parseNumber(els.extraCost.value);
    const extraVal = Number.isFinite(extra) && extra > 0 ? extra : 0;
    const hasSell = sellText !== '' && Number.isFinite(sell) && sell >= 0;

    if (Number.isFinite(krw) && hasSell) {
      const profit = sell - krw - extraVal;
      const cost = krw + extraVal;
      const margin = cost > 0 ? (profit / cost) * 100 : NaN;
      els.profitKrw.textContent = (profit > 0 ? '+' : '') + won(profit);
      els.profitRate.textContent = Number.isFinite(margin)
        ? (margin > 0 ? '+' : '') + margin.toFixed(1) + '%'
        : '—';
      els.profitBox.classList.toggle('positive', profit > 0);
      els.profitBox.classList.toggle('negative', profit < 0);
    } else {
      els.profitKrw.textContent = '—';
      els.profitRate.textContent = '—';
      els.profitBox.classList.remove('positive', 'negative');
    }
  }

  function renderCalc() {
    if (!els.calcProductChip) return;
    if (current) {
      els.calcProductChip.classList.remove('hidden');
      els.calcProductChip.innerHTML =
        `<span>현재 상품: ${esc(current.name || '상품명 미확인')}</span>` +
        '<button type="button" data-calc-action="open-compare">비교 탭 보기</button>';
      if (document.activeElement !== els.jpyPrice) els.jpyPrice.value = current.jpy || '';
      els.taxFreeToggle.checked = current.taxFree !== false;
      if (document.activeElement !== els.sellPrice) els.sellPrice.value = current.sell || '';
      if (document.activeElement !== els.extraCost) els.extraCost.value = current.extra || '';
      if (document.activeElement !== els.koreaPrice) els.koreaPrice.value = current.sell || '';
    } else {
      els.calcProductChip.classList.add('hidden');
      els.calcProductChip.innerHTML = '';
    }
    recalc();
  }

  /* =========================================================
     공유 카드 (인코딩/디코딩)
     ========================================================= */
  function sharePayload() {
    if (!current) return null;
    return {
      v: 1,
      c: current.barcode || '',
      n: sanitizeStr(current.name, 120),
      j: sanitizeStr(current.jpName, 160),
      b: sanitizeStr(current.brand, 60),
      q: sanitizeStr(current.quantity, 40),
      i: safeUrl(current.image, ['https://']).slice(0, 300),
      y: String(current.jpy || '').slice(0, 16),
      t: current.taxFree ? 1 : 0,
      s: String(current.sell || '').slice(0, 16),
      e: String(current.extra || '').slice(0, 16),
      l: isCoupangPartnerLink(current.partnerLink) ? current.partnerLink.trim().slice(0, 300) : '',
      m: sanitizeStr(current.memo, 120),
      r: Number(rate.toFixed(4)),
    };
  }

  function payloadFromItem(it) {
    if (!it || typeof it !== 'object') return null;
    return {
      v: 1,
      c: String(it.barcode || '').replace(/\D/g, '').slice(0, 14),
      n: sanitizeStr(it.name, 120),
      j: sanitizeStr(it.jpName, 160),
      b: sanitizeStr(it.brand, 60),
      q: sanitizeStr(it.quantity, 40),
      i: safeUrl(it.image, ['https://']).slice(0, 300),
      y: String(it.jpy || '').slice(0, 16),
      t: it.taxFree ? 1 : 0,
      s: String(it.sell || '').slice(0, 16),
      e: String(it.extra || '').slice(0, 16),
      l: isCoupangPartnerLink(it.partnerLink) ? String(it.partnerLink).trim().slice(0, 300) : '',
      m: sanitizeStr(it.memo, 120),
      r: Number(rate.toFixed(4)),
    };
  }

  function encodePayload(obj) {
    const json = JSON.stringify(obj);
    const bytes = new TextEncoder().encode(json);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodePayload(str) {
    try {
      if (!str || typeof str !== 'string' || str.length > 4000) return null;
      const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
      const bin = atob(b64 + pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const obj = JSON.parse(new TextDecoder().decode(bytes));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
      return obj;
    } catch (_) {
      return null;
    }
  }

  function buildShareUrlFromPayload(payload) {
    return location.origin + location.pathname + '?' + SHARE_QRY + '=' + encodePayload(payload);
  }

  function shareTextFromPayload(p, url) {
    const lines = [];
    lines.push('【옌스캔 추천】 ' + (p.n || '일본 상품'));
    const jpy = parseNumber(p.y);
    const r = Number(p.r) > 0 ? Number(p.r) : rate;
    const sell = parseNumber(p.s);
    if (Number.isFinite(jpy) && jpy > 0) {
      const eff = p.t ? jpy / 1.1 : jpy;
      lines.push('일본 현지가 ¥' + fmtNum(jpy) + (p.t ? ' (면세 적용)' : '') +
        ' → 약 ' + won(eff * r));
    }
    if (Number.isFinite(sell) && sell > 0) lines.push('한국 판매가 ' + won(sell));
    if (p.m) lines.push(String(p.m));
    if (p.l) lines.push('🛒 쿠팡에서 보기: ' + p.l);
    if (url) lines.push('👉 ' + url);
    lines.push('※ ' + DISCLOSURE);
    return lines.join('\n');
  }

  function renderSharePreview() {
    if (!els.sharePreview) return;
    if (!current) {
      els.sharePreview.innerHTML = '<div class="preview-card"><div class="preview-empty">상품을 조회하면 공유 카드 미리보기가 표시돼요.</div></div>';
      return;
    }
    const p = sharePayload();
    if (!p.n && !p.c) { els.sharePreview.innerHTML = ''; return; }
    const jpy = parseNumber(p.y);
    const r = Number(p.r) > 0 ? Number(p.r) : rate;
    const bits = [];
    if (Number.isFinite(jpy) && jpy > 0) {
      const eff = p.t ? jpy / 1.1 : jpy;
      bits.push('¥' + fmtNum(jpy) + ' → ' + won(eff * r));
    }
    const sell = parseNumber(p.s);
    if (Number.isFinite(sell) && sell > 0) bits.push('판매가 <strong>' + esc(won(sell)) + '</strong>');
    if (!bits.length) bits.push('가격 미입력');
    const hasLink = !!p.l;

    els.sharePreview.innerHTML = `
      <div class="preview-card">
        <div class="preview-label">공유 카드 미리보기</div>
        <div class="preview-body">
          <div class="preview-thumb">${p.i ? `<img src="${esc(p.i)}" alt="" referrerpolicy="no-referrer">` : '📦'}</div>
          <div class="preview-text">
            <div class="preview-name">${esc(p.n || '상품명 미확인')}</div>
            <div class="preview-price">${bits.join(' · ')}</div>
          </div>
        </div>
        ${p.m ? `<div class="saved-memo">${esc(p.m)}</div>` : ''}
        <div class="preview-cta">${hasLink ? '🛒 쿠팡에서 보기 → 수익 링크 연결됨' : '쿠팡 파트너스 간편링크를 붙이면 수익 링크가 연결돼요'}</div>
      </div>`;
  }

  function validatePartnerLinkField() {
    const val = els.partnerLink.value.trim();
    if (!val) { hideError(els.partnerLinkError); return true; }
    if (!isCoupangPartnerLink(val)) {
      showError(els.partnerLinkError, '쿠팡 파트너스 간편링크는 https://link.coupang.com/ 로 시작해야 해요.');
      return false;
    }
    hideError(els.partnerLinkError);
    return true;
  }

  async function copyShareLink() {
    if (!current) return;
    if (!validatePartnerLinkField()) { toast('파트너스 간편링크를 확인해 주세요'); return; }
    const p = sharePayload();
    if (!p.l) {
      toast('쿠팡 파트너스 간편링크를 먼저 붙여넣어 주세요');
      els.partnerLink.focus();
      return;
    }
    const url = buildShareUrlFromPayload(p);
    const ok = await copyText(url);
    toast(ok ? '공유 링크를 복사했어요' : '복사에 실패했어요. 길게 눌러 직접 복사해 주세요');
    if (ok) saveToSaved({ silent: true });
  }

  async function shareCurrentCard() {
    if (!current) return;
    if (!validatePartnerLinkField()) { toast('파트너스 간편링크를 확인해 주세요'); return; }
    const p = sharePayload();
    if (!p.l) {
      toast('쿠팡 파트너스 간편링크를 먼저 붙여넣어 주세요');
      els.partnerLink.focus();
      return;
    }
    await shareOrCopy(p, { saveAfter: true });
  }

  async function shareOrCopy(p, opts = {}) {
    const url = buildShareUrlFromPayload(p);
    const text = shareTextFromPayload(p, url);
    if (opts.saveAfter) saveToSaved({ silent: true });
    if (navigator.share) {
      try {
        await navigator.share({ title: (p.n || '옌스캔 추천 상품'), text, url });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    const ok = await copyText(text);
    toast(ok ? '공유 문구를 복사했어요. 붙여넣어 공유해 보세요' : '복사에 실패했어요');
  }

  /* =========================================================
     공유 링크(?p=) 열었을 때 보여주는 카드
     ========================================================= */
  function showSharedCard(encoded) {
    const p = decodePayload(encoded);
    if (!p) { toast('공유 링크가 올바르지 않아요'); return false; }

    const name = sanitizeStr(p.n, 120) || '공유된 상품';
    const jp = sanitizeStr(p.j, 160);
    const barcode = String(p.c || '').replace(/\D/g, '').slice(0, 14);
    const image = safeUrl(p.i, ['https://']);
    const jpy = parseNumber(p.y);
    const taxFree = !!p.t;
    const sell = parseNumber(p.s);
    const link = safeUrl(p.l, ['https://link.coupang.com/']);
    const memo = sanitizeStr(p.m, 120);
    const r = Number(p.r) > 0 ? Number(p.r) : rate;

    let krw = NaN;
    if (Number.isFinite(jpy) && jpy > 0) {
      const eff = taxFree ? jpy / 1.1 : jpy;
      krw = eff * r;
    }

    const priceBoxes = [];
    if (Number.isFinite(krw)) {
      priceBoxes.push(`<div class="shared-price-box"><span>일본 현지가${taxFree ? ' (면세)' : ''}</span><strong>¥${esc(fmtNum(jpy))}</strong></div>`);
      priceBoxes.push(`<div class="shared-price-box highlight"><span>원화 환산가</span><strong>${esc(won(krw))}</strong></div>`);
    }
    if (Number.isFinite(sell) && sell > 0) {
      priceBoxes.push(`<div class="shared-price-box highlight"><span>추천 판매가</span><strong>${esc(won(sell))}</strong></div>`);
      if (Number.isFinite(krw)) {
        const profit = sell - krw;
        priceBoxes.push(`<div class="shared-price-box"><span>예상 차익</span><strong>${profit > 0 ? '+' : ''}${esc(won(profit))}</strong></div>`);
      }
    }

    els.sharedView.innerHTML = `
      <div class="shared-card">
        <span class="shared-eyebrow">🔗 공유된 추천 상품</span>
        <div class="shared-product">
          <div class="product-media">
            ${image ? `<img src="${esc(image)}" alt="상품 이미지" referrerpolicy="no-referrer">` : '<div class="product-placeholder" aria-hidden="true">📦</div>'}
          </div>
          <div class="shared-body">
            <div class="shared-name">${esc(name)}</div>
            ${jp && jp !== name ? `<div class="shared-jp">${esc(jp)}</div>` : ''}
            ${barcode ? `<div class="product-badges" style="margin-top:6px"><span class="barcode-chip">${esc(barcode)}</span></div>` : ''}
          </div>
        </div>
        ${priceBoxes.length ? `<div class="shared-prices">${priceBoxes.join('')}</div>` : ''}
        ${memo ? `<div class="shared-memo">${esc(memo)}</div>` : ''}
        ${link ? `<a class="shared-cta" href="${esc(link)}" target="_blank" rel="noopener noreferrer sponsored">🛒 쿠팡에서 보기 →</a>` : ''}
        <div class="shared-disclosure">${esc(DISCLOSURE)}</div>
        <div class="shared-actions">
          <button class="btn btn-primary" type="button" data-shared-action="save">내 보관함에 저장</button>
          <button class="btn btn-secondary" type="button" data-shared-action="scan" data-barcode="${esc(barcode)}">이 상품 다시 조회</button>
          <button class="btn btn-ghost" type="button" data-shared-action="close">닫기</button>
        </div>
      </div>`;

    // 공유 카드에서 바로 보관함 저장할 수 있도록 payload 보관
    els.sharedView.dataset.payload = encoded;
    els.sharedView.classList.remove('hidden');
    return true;
  }

  function closeSharedCard() {
    els.sharedView.classList.add('hidden');
    els.sharedView.innerHTML = '';
    delete els.sharedView.dataset.payload;
    try {
      const url = new URL(location.href);
      url.searchParams.delete(SHARE_QRY);
      history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
    } catch (_) { /* noop */ }
  }

  function saveSharedPayload(p) {
    const entry = {
      id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      savedAt: Date.now(),
      barcode: String(p.c || '').replace(/\D/g, '').slice(0, 14),
      name: sanitizeStr(p.n, 120) || '공유된 상품',
      jpName: sanitizeStr(p.j, 160),
      brand: sanitizeStr(p.b, 60),
      quantity: sanitizeStr(p.q, 40),
      image: safeUrl(p.i, ['https://']),
      searchKeyword: sanitizeStr(p.n, 100),
      jpy: sanitizeStr(p.y, 16),
      taxFree: !!p.t,
      sell: sanitizeStr(p.s, 16),
      extra: sanitizeStr(p.e, 16),
      partnerLink: safeUrl(p.l, ['https://link.coupang.com/']),
      memo: sanitizeStr(p.m, 120),
      source: 'shared',
    };
    const items = loadSaved();
    const idx = entry.barcode ? items.findIndex((x) => x && x.barcode && x.barcode === entry.barcode) : -1;
    if (idx >= 0) { entry.id = items[idx].id; items[idx] = entry; }
    else items.unshift(entry);
    writeJSON(STORAGE.saved, items.slice(0, 100));
    renderSaved();
    toast(idx >= 0 ? '보관함의 기존 항목을 업데이트했어요' : '보관함에 저장했어요');
  }

  /* =========================================================
     보관함
     ========================================================= */
  function loadSaved() {
    const arr = readJSON(STORAGE.saved, []);
    return Array.isArray(arr) ? arr.filter((x) => x && typeof x === 'object') : [];
  }

  function saveToSaved({ silent = false } = {}) {
    if (!current) return null;
    if (current.partnerLink && !isCoupangPartnerLink(current.partnerLink)) {
      showError(els.partnerLinkError, '쿠팡 파트너스 간편링크는 https://link.coupang.com/ 로 시작해야 해요.');
      toast('파트너스 간편링크를 확인해 주세요');
      els.partnerLink.focus();
      return null;
    }
    const items = loadSaved();
    const entry = {
      id: '',
      savedAt: Date.now(),
      barcode: current.barcode || '',
      name: sanitizeStr(current.name, 120) || '상품명 미확인',
      jpName: sanitizeStr(current.jpName, 160),
      brand: sanitizeStr(current.brand, 60),
      quantity: sanitizeStr(current.quantity, 40),
      modelCode: sanitizeStr(current.modelCode, 40),
      category: sanitizeStr(current.category, 20),
      kreamQuery: sanitizeStr(current.kreamQuery, 80),
      image: safeUrl(current.image, ['https://']),
      searchKeyword: sanitizeStr(current.searchKeyword, 100),
      jpy: String(current.jpy || '').slice(0, 16),
      taxFree: current.taxFree !== false,
      sell: String(current.sell || '').slice(0, 16),
      extra: String(current.extra || '').slice(0, 16),
      partnerLink: isCoupangPartnerLink(current.partnerLink) ? current.partnerLink.trim() : '',
      memo: sanitizeStr(current.memo, 80),
      source: current.source || '',
    };
    const idx = entry.barcode ? items.findIndex((x) => x && x.barcode && x.barcode === entry.barcode) : -1;
    if (idx >= 0) {
      entry.id = items[idx].id || ('c' + Date.now().toString(36));
      entry.savedAt = Date.now();
      items[idx] = entry;
    } else {
      entry.id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      items.unshift(entry);
    }
    writeJSON(STORAGE.saved, items.slice(0, 100));
    if (!silent) toast(idx >= 0 ? '보관함의 기존 항목을 업데이트했어요' : '보관함에 저장했어요');
    renderSaved();
    return entry;
  }

  function itemHtml(it) {
    const id = esc(String(it.id || ''));
    const name = sanitizeStr(it.name, 120) || '상품명 미확인';
    const image = safeUrl(it.image, ['https://']);
    const barcode = String(it.barcode || '').replace(/\D/g, '');
    const date = it.savedAt ? new Date(it.savedAt).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }) : '';

    const tags = [];
    const jpy = parseNumber(it.jpy);
    const taxFree = it.taxFree !== false;
    if (Number.isFinite(jpy) && jpy > 0) {
      const eff = taxFree ? jpy / 1.1 : jpy;
      tags.push(`<span class="price-tag">¥${esc(fmtNum(jpy))}${taxFree ? ' 면세' : ''} → ${esc(won(eff * rate))}</span>`);
    }
    const sell = parseNumber(it.sell);
    if (Number.isFinite(sell) && sell > 0) {
      tags.push(`<span class="price-tag sell">판매 ${esc(won(sell))}</span>`);
      if (Number.isFinite(jpy) && jpy > 0) {
        const eff = taxFree ? jpy / 1.1 : jpy;
        const extra = parseNumber(it.extra);
        const extraVal = Number.isFinite(extra) && extra > 0 ? extra : 0;
        const profit = sell - eff * rate - extraVal;
        tags.push(`<span class="price-tag ${profit >= 0 ? 'profit' : 'loss'}">차익 ${profit > 0 ? '+' : ''}${esc(won(profit))}</span>`);
      }
    }
    if (isCoupangPartnerLink(it.partnerLink)) tags.push('<span class="price-tag link">수익 링크</span>');

    return `
      <div class="saved-item" data-id="${id}">
        <div class="saved-top">
          <div class="saved-thumb">${image ? `<img src="${esc(image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '📦'}</div>
          <div class="saved-info">
            <div class="saved-name">${esc(name)}</div>
            <div class="saved-sub">${barcode ? esc(barcode) + ' · ' : ''}${esc(date)}</div>
          </div>
        </div>
        ${tags.length ? `<div class="saved-prices">${tags.join('')}</div>` : ''}
        ${it.memo ? `<div class="saved-memo">${esc(sanitizeStr(it.memo, 120))}</div>` : ''}
        <div class="saved-actions">
          <button class="btn btn-primary" type="button" data-saved-action="copy-link" data-id="${id}">링크 복사</button>
          <button class="btn btn-secondary" type="button" data-saved-action="share" data-id="${id}">공유</button>
          <button class="btn btn-ghost" type="button" data-saved-action="load" data-id="${id}">불러오기</button>
          <button class="btn btn-ghost danger" type="button" data-saved-action="delete" data-id="${id}">삭제</button>
        </div>
      </div>`;
  }

  function renderSaved() {
    if (!els.savedList) return;
    const items = loadSaved();
    els.savedCount.textContent = String(items.length);
    els.btnClearSaved.classList.toggle('hidden', items.length === 0);
    els.savedEmpty.classList.toggle('hidden', items.length > 0);
    els.savedList.innerHTML = items.map(itemHtml).join('');
  }

  function itemToCurrent(it) {
    const c = blankCurrent(String(it.barcode || '').replace(/\D/g, '').slice(0, 14));
    c.name = sanitizeStr(it.name, 120);
    c.jpName = sanitizeStr(it.jpName, 160);
    c.brand = sanitizeStr(it.brand, 60);
    c.quantity = sanitizeStr(it.quantity, 40);
    c.modelCode = sanitizeStr(it.modelCode, 40);
    c.category = sanitizeStr(it.category, 20);
    c.kreamQuery = sanitizeStr(it.kreamQuery, 80);
    c.image = safeUrl(it.image, ['https://']);
    c.source = it.source || (c.name ? 'manual' : '');
    c.searchKeyword = sanitizeStr(it.searchKeyword, 100) || c.name;
    c.jpy = String(it.jpy || '').slice(0, 16);
    c.taxFree = it.taxFree !== false;
    c.sell = String(it.sell || '').slice(0, 16);
    c.extra = String(it.extra || '').slice(0, 16);
    c.partnerLink = isCoupangPartnerLink(it.partnerLink) ? String(it.partnerLink).trim() : '';
    c.memo = sanitizeStr(it.memo, 80);
    c.yahooItems = [];
    c.partnerItems = [];
    return c;
  }

  async function handleSavedAction(action, id) {
    const items = loadSaved();
    const it = items.find((x) => String(x.id) === String(id));
    if (!it) return;

    if (action === 'delete') {
      if (!window.confirm('이 항목을 보관함에서 삭제할까요?')) return;
      const next = items.filter((x) => String(x.id) !== String(id));
      writeJSON(STORAGE.saved, next);
      renderSaved();
      toast('삭제했어요');
      return;
    }
    if (action === 'load') {
      current = itemToCurrent(it);
      persistCurrentNow();
      renderAll();
      setTab('compare');
      toast('보관함에서 불러왔어요');
      return;
    }
    if (action === 'copy-link' || action === 'share') {
      const p = payloadFromItem(it);
      if (!p) return;
      if (action === 'share') { await shareOrCopy(p); return; }
      if (!p.l) { toast('이 항목에는 쿠팡 파트너스 링크가 없어요'); return; }
      const url = buildShareUrlFromPayload(p);
      const ok = await copyText(url);
      toast(ok ? '공유 링크를 복사했어요' : '복사에 실패했어요');
    }
  }

  function clearSaved() {
    if (loadSaved().length === 0) return;
    if (!window.confirm('보관함의 모든 항목을 삭제할까요?')) return;
    removeKey(STORAGE.saved);
    renderSaved();
    toast('보관함을 비웠어요');
  }

  /* =========================================================
     설정 탭 렌더/저장
     ========================================================= */
  function renderSettings() {
    if (!els.setYahooId) return;
    if (document.activeElement !== els.setYahooId) els.setYahooId.value = settings.yahooClientId || '';
    if (document.activeElement !== els.setYahooProxy) els.setYahooProxy.value = settings.yahooProxyUrl || '';
    if (document.activeElement !== els.setPartnerProxy) els.setPartnerProxy.value = settings.partnerProxyUrl || '';

    const hasYahoo = !!(settings.yahooClientId || '').trim();
    els.setYahooBadge.textContent = hasYahoo ? '설정됨' : '미설정';
    els.setYahooBadge.className = 'badge' + (hasYahoo ? ' badge-ok' : '');

    const hasPartner = !!(settings.partnerProxyUrl || '').trim();
    els.setPartnerBadge.textContent = hasPartner ? '설정됨' : '미설정';
    els.setPartnerBadge.className = 'badge' + (hasPartner ? ' badge-ok' : '');

    els.setAutoRate.checked = settings.autoRate !== false;
    if (document.activeElement !== els.setFallbackRate) {
      els.setFallbackRate.value = String(settings.fallbackRate);
    }
    applyTheme();
  }

  /* =========================================================
     내 주변 일본 매장 찾기 (geolocation → Google 지도 새 탭)
     - 위치 좌표는 서버로 보내지 않고, 이 브라우저에서 지도 링크를 만드는 데만 사용
     - 권한 거부·시간 초과·미지원·PC 등 좌표 획득 실패 시 좌표 없는
       Google Maps 검색으로 폴백
     ========================================================= */
  const NEARBY_CACHE_MS = 5 * 60 * 1000;
  let nearbyCoords = null; // { lat, lng, ts } — 메모리에만 잠시 보관

  function buildGoogleMapsUrl(query, coords) {
    const q = encodeURIComponent(String(query || '').trim());
    if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
      const lat = Number(coords.lat.toFixed(6));
      const lng = Number(coords.lng.toFixed(6));
      return 'https://www.google.com/maps/search/' + q + '/@' + lat + ',' + lng + ',15z';
    }
    return 'https://www.google.com/maps/search/' + q;
  }

  function requestNearbyPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
        reject({ code: 0 });
        return;
      }
      try {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const c = pos && pos.coords;
            if (!c || !Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) {
              reject({ code: 2 });
              return;
            }
            resolve({ lat: c.latitude, lng: c.longitude, ts: Date.now() });
          },
          (err) => reject(err || { code: 2 }),
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
        );
      } catch (_) {
        reject({ code: 2 });
      }
    });
  }

  function setNearbyStatus(text) {
    if (els.nearbyLocStatus) els.nearbyLocStatus.textContent = text;
  }

  function nearbyCoordsFresh() {
    return !!(nearbyCoords && (Date.now() - nearbyCoords.ts) < NEARBY_CACHE_MS);
  }

  function nearbyFailureMessage(err) {
    if (err && err.code === 1) return '위치 권한이 거부되어 있어요. 위치 없이 Google Maps로 검색할게요.';
    if (err && err.code === 3) return '위치 확인 시간이 초과됐어요. 위치 없이 Google Maps로 검색할게요.';
    if (err && err.code === 0) return '이 브라우저에서는 위치를 쓸 수 없어요. 위치 없이 Google Maps로 검색할게요.';
    return '현재 위치를 확인하지 못했어요. 위치 없이 Google Maps로 검색할게요.';
  }

  // 빈 새 탭을 먼저 열어 두고(팝업 차단 회피) 준비된 URL로 이동한다
  function openBlankMapTab() {
    let win = null;
    try { win = window.open('about:blank', '_blank'); } catch (_) { win = null; }
    if (!win) return null;
    try {
      win.document.write('<!doctype html><html lang="ko"><meta charset="utf-8"><title>Google 지도 여는 중…</title><body style="font-family:sans-serif;padding:24px;color:#333">Google 지도를 여는 중…</body></html>');
      win.document.close();
    } catch (_) { /* noop */ }
    try { win.opener = null; } catch (_) { /* noop */ }
    return win;
  }

  function navigateMapTab(win, url) {
    if (win && !win.closed) {
      try { win.location.replace(url); return true; } catch (_) { /* noop */ }
      try { win.location.href = url; return true; } catch (_) { /* noop */ }
    }
    // 열어 둔 탭이 없거나 팝업이 차단되면 새 탭 → 그래도 막히면 같은 탭에서 연다
    let w = null;
    try { w = window.open(url, '_blank'); } catch (_) { w = null; }
    if (w) {
      try { w.opener = null; } catch (_) { /* noop */ }
      return true;
    }
    try { window.location.href = url; } catch (_) { /* noop */ }
    return false;
  }

  function openNearbyUrlWithToast(query, label, coords, prefix) {
    const url = buildGoogleMapsUrl(query, coords);
    navigateMapTab(null, url);
    const msg = prefix + label + ' 주변을 Google 지도에서 열었어요.';
    setNearbyStatus(msg);
    toast(msg);
    return url;
  }

  async function locateNearbyNow() {
    const btn = els.btnNearbyLocate;
    if (nearbyCoordsFresh()) {
      const m = '현재 위치 확인됨 (' + nearbyCoords.lat.toFixed(3) + ', ' + nearbyCoords.lng.toFixed(3) + ') — 매장 버튼을 누르면 이 위치 기준으로 열려요.';
      setNearbyStatus(m);
      toast('현재 위치를 확인했어요. 원하는 매장 버튼을 눌러 주세요');
      return nearbyCoords;
    }
    if (btn) btn.disabled = true;
    setNearbyStatus('현재 위치를 확인하는 중…');
    try {
      nearbyCoords = await requestNearbyPosition();
      const m = '현재 위치 확인됨 (' + nearbyCoords.lat.toFixed(3) + ', ' + nearbyCoords.lng.toFixed(3) + ') — 매장 버튼을 누르면 이 위치 기준으로 열려요.';
      setNearbyStatus(m);
      toast('현재 위치를 확인했어요. 원하는 매장 버튼을 눌러 주세요');
      return nearbyCoords;
    } catch (err) {
      nearbyCoords = null;
      const msg = nearbyFailureMessage(err);
      setNearbyStatus(msg);
      toast(msg);
      return null;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function openNearbyStore(query, label) {
    const q = String(query || '').trim();
    if (!q) return;
    const name = label || '매장';

    // 최근에 확인한 좌표가 있으면 바로 새 탭으로 연다
    if (nearbyCoordsFresh()) {
      openNearbyUrlWithToast(q, name, nearbyCoords, '');
      return;
    }

    // 위치 확인 중에도 새 탭이 팝업 차단에 걸리지 않도록 빈 탭을 먼저 열어 둔다
    const win = openBlankMapTab();
    setNearbyStatus('현재 위치를 확인하는 중…');

    let coords = null;
    let failMsg = '';
    try {
      coords = await requestNearbyPosition();
      nearbyCoords = coords;
    } catch (err) {
      nearbyCoords = null;
      failMsg = nearbyFailureMessage(err);
    }

    const url = buildGoogleMapsUrl(q, coords);
    navigateMapTab(win, url);

    if (coords) {
      const msg = name + ' 주변을 Google 지도에서 열었어요.';
      setNearbyStatus(msg);
      toast(msg);
    } else {
      setNearbyStatus(failMsg);
      toast(failMsg);
    }
  }

  /* =========================================================
     화면 모드 (내 전용 / 고객 전용)
     - <head> 인라인 스크립트가 ?admin=1·?admin=0를 처리해 html[data-mode]를 정해 둔다
     - 여기서는 그 값에 맞춰 안내 문구만 바꿔 준다 (카드 숨김은 CSS 담당)
     ========================================================= */
  function isAdminMode() {
    return document.documentElement.getAttribute('data-mode') === 'admin';
  }

  function applyModeCopy() {
    const mode = isAdminMode() ? 'admin' : 'customer';
    Object.keys(MODE_COPY).forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.textContent = MODE_COPY[id][mode];
    });
    // 관리자 전용 UI는 DOM에는 남기되, 고객 모드에서는 접근성 트리에서도 빠지도록 hidden 처리
    ['settingYahooCard', 'settingPartnerCard', 'yahooCard', 'partnerCard'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (mode === 'admin') {
        el.hidden = false;
        el.removeAttribute('aria-hidden');
      } else {
        el.hidden = true;
        el.setAttribute('aria-hidden', 'true');
      }
    });
  }

  function normalizeUrlInput(v) {
    const s = String(v || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      return u.href;
    } catch (_) {
      return null;
    }
  }

  /* =========================================================
     탭 전환
     ========================================================= */
  function setTab(tab, opts = {}) {
    if (!TABS.includes(tab)) tab = 'scan';
    activeTab = tab;
    $$('.tab-btn').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    $$('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === tab));
    if (tab !== 'scan') stopScanner();
    if (tab === 'saved') renderSaved();
    if (tab === 'settings') renderSettings();
    if (tab === 'compare') renderCompare();
    if (tab === 'calc') renderCalc();
    if (opts.scroll !== false) {
      try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch (_) { window.scrollTo(0, 0); }
    }
  }

  /* =========================================================
     전체 렌더
     ========================================================= */
  function renderAll() {
    renderCompare();
    renderCalc();
    renderSharePreview();
    renderSaved();
    renderSettings();
    renderRate();
    renderPartnerProxyResults();
  }

  /* =========================================================
     URL 파라미터 처리 (?p= 공유 카드, ?tab=)
     ========================================================= */
  function handleUrlParams() {
    let params;
    try { params = new URLSearchParams(location.search); } catch (_) { return; }
    const p = params.get(SHARE_QRY);
    if (p) showSharedCard(p);
    const tab = params.get('tab');
    if (tab && TABS.includes(tab)) {
      setTab(tab);
      try {
        const url = new URL(location.href);
        url.searchParams.delete('tab');
        history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
      } catch (_) { /* noop */ }
    }
  }

  /* =========================================================
     입력값 콤마 포맷 (blur 시)
     ========================================================= */
  function bindCommaFormat(el, allowDecimal) {
    if (!el) return;
    el.addEventListener('blur', () => {
      const raw = el.value.trim();
      if (!raw) return;
      const n = parseNumber(raw);
      if (!Number.isFinite(n)) return;
      el.value = allowDecimal
        ? n.toLocaleString('ko-KR', { maximumFractionDigits: 2 })
        : Math.round(n).toLocaleString('ko-KR');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  /* =========================================================
     이벤트 바인딩
     ========================================================= */
  function bindEvents() {
    // 탭바
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.dataset.tab));
    });
    els.rateChip.addEventListener('click', () => setTab('calc'));
    els.btnGoScan.addEventListener('click', () => setTab('scan'));
    els.btnEmptyToScan.addEventListener('click', () => setTab('scan'));

    // 샘플 상품
    els.sampleGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('.sample-item');
      if (!btn) return;
      handleBarcode(btn.dataset.barcode);
    });

    // 스캔 방식 전환 (바코드 / 사진)
    $$('.scan-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => setScanMode(btn.dataset.scanMode));
    });

    // 사진(옷·잡화) AI 스캔 마운트
    if (els.btnPhotoCapture) els.btnPhotoCapture.addEventListener('click', () => openPhotoInput('camera'));
    if (els.btnPhotoPick) els.btnPhotoPick.addEventListener('click', () => openPhotoInput('file'));
    [els.photoInputCamera, els.photoInputFile].forEach((input) => {
      if (!input) return;
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        input.value = '';
        if (file) handlePhotoFile(file);
      });
    });
    if (els.btnPhotoClear) els.btnPhotoClear.addEventListener('click', clearPhoto);

    // 바코드 미등록 안내 → 사진 스캔으로 이어서
    if (els.btnNotFoundCapture) els.btnNotFoundCapture.addEventListener('click', () => goPhotoScan('camera'));
    if (els.btnNotFoundPick) els.btnNotFoundPick.addEventListener('click', () => goPhotoScan('file'));

    // 크림 시세 바로 검색
    if (els.btnKreamSearch) {
      els.btnKreamSearch.addEventListener('click', () => openKreamSearch(els.kreamQuery ? els.kreamQuery.value : ''));
    }
    if (els.kreamQuery) {
      els.kreamQuery.addEventListener('input', () => {
        if (current) { current.kreamQuery = els.kreamQuery.value.slice(0, 80); schedulePersist(); }
        updateCompareLinks();
      });
      els.kreamQuery.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); openKreamSearch(els.kreamQuery.value); }
      });
    }

    // 사진에서 읽은 택 바코드 → 공개 DB 조회
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-barcode-lookup]');
      if (!btn) return;
      const code = normalizeBarcode(btn.dataset.barcodeLookup || '');
      if (!isValidBarcode(code)) { toast('바코드 번호를 확인해 주세요'); return; }
      setTab('scan', { scroll: false });
      handleBarcode(code);
    });

    // 내 주변 일본 매장 찾기
    if (els.nearbyGrid) {
      els.nearbyGrid.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-nearby-query]');
        if (!btn) return;
        openNearbyStore(btn.dataset.nearbyQuery, btn.dataset.nearbyLabel);
      });
    }
    if (els.btnNearbyLocate) els.btnNearbyLocate.addEventListener('click', locateNearbyNow);

    // 수동 바코드 입력
    els.manualBarcode.addEventListener('input', () => {
      const v = els.manualBarcode.value.replace(/\D/g, '').slice(0, 13);
      if (v !== els.manualBarcode.value) els.manualBarcode.value = v;
      hideError(els.manualError);
      lastInvalidCode = '';
    });
    els.manualForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = normalizeBarcode(els.manualBarcode.value);
      if (!isValidBarcode(code)) {
        showError(els.manualError, '바코드 숫자 8·12·13자리를 입력해 주세요.');
        return;
      }
      if (!hasValidCheckDigit(code)) {
        if (lastInvalidCode === code) {
          lastInvalidCode = '';
          hideError(els.manualError);
          handleBarcode(code);
        } else {
          lastInvalidCode = code;
          showError(els.manualError, '체크디지트가 맞지 않는 바코드예요. 그래도 조회하려면 한 번 더 눌러 주세요.');
        }
        return;
      }
      lastInvalidCode = '';
      hideError(els.manualError);
      handleBarcode(code);
    });

    // 스캐너
    els.btnStartScan.addEventListener('click', startScanner);
    els.btnStopScan.addEventListener('click', () => {
      stopScanner();
      setScannerStatus('스캔을 중지했어요.');
    });
    els.btnTorch.addEventListener('click', toggleTorch);
    if (els.btnSwitchCamera) els.btnSwitchCamera.addEventListener('click', switchScannerCamera);
    els.zoomRange.addEventListener('change', () => applyZoom(Number(els.zoomRange.value)));

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && scanner.running) stopScanner();
    });

    // 상품 카드
    els.productBarcodeBtn.addEventListener('click', async () => {
      if (!current || !current.barcode) return;
      const ok = await copyText(current.barcode);
      toast(ok ? '바코드를 복사했어요: ' + current.barcode : '복사에 실패했어요');
    });

    // 상품명 붙여넣기
    els.btnPasteClipboard.addEventListener('click', async () => {
      const text = await readClipboard();
      if (text === null) {
        toast('클립보드 읽기 권한이 없어요. 입력칸을 길게 눌러 직접 붙여넣어 주세요');
        els.pasteName.focus();
        return;
      }
      const clean = sanitizeStr(text, 120);
      if (!clean) { toast('클립보드가 비어 있어요'); return; }
      els.pasteName.value = clean;
      els.pasteName.focus();
      toast('붙여넣었어요. 아래 "적용"을 눌러 주세요');
    });
    els.btnApplyName.addEventListener('click', () => {
      if (!current) return;
      const name = sanitizeStr(els.pasteName.value, 120);
      if (!name) { toast('적용할 상품명을 입력해 주세요'); els.pasteName.focus(); return; }
      current.name = name;
      if (!current.jpName) current.jpName = name.slice(0, 160);
      current.searchKeyword = name.slice(0, 100);
      if (current.source === 'notfound' || !current.source) current.source = 'manual';
      else current.nameEdited = true;
      current.aiSummary = null;
      current.aiError = '';
      persistCurrentNow();
      renderCompare();
      renderCalc();
      renderSharePreview();
      toast('상품명을 적용했어요');
      loadAiSummaryForCurrent();
      loadWebsearchForCurrent({ force: true, query: name });
    });

    if (els.btnAiRetry) {
      els.btnAiRetry.addEventListener('click', () => loadAiSummaryForCurrent({ force: true }));
    }
    if (els.btnWebsearchRetry) {
      els.btnWebsearchRetry.addEventListener('click', () => loadWebsearchForCurrent({ force: true }));
    }
    if (els.btnWebsearchAgain) {
      els.btnWebsearchAgain.addEventListener('click', () => loadWebsearchForCurrent({ force: true }));
    }

    // 검색어
    els.searchKeyword.addEventListener('input', () => {
      if (!current) return;
      current.searchKeyword = els.searchKeyword.value.slice(0, 100);
      updateCompareLinks();
      schedulePersist();
      renderSharePreview();
    });
    els.btnResetKeyword.addEventListener('click', () => {
      if (!current) return;
      current.searchKeyword = buildDefaultKeyword();
      renderCompare();
      schedulePersist();
      loadWebsearchForCurrent({ force: true, query: current.searchKeyword });
    });
    // 검색어를 고치고 Enter를 누르면 그 검색어로 한국 웹·블로그를 다시 찾는다
    els.searchKeyword.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (!current) return;
      const typed = sanitizeStr(els.searchKeyword.value, 100);
      current.searchKeyword = typed;
      loadWebsearchForCurrent({ force: true, query: typed });
    });

    // Yahoo
    els.btnYahooSearch.addEventListener('click', () => {
      if (!settings.yahooClientId) {
        toast('설정 탭에서 Yahoo! 쇼핑 Client ID를 먼저 입력해 주세요');
        setTab('settings');
        return;
      }
      searchYahoo();
    });
    els.yahooResults.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-yahoo-idx]');
      if (!btn) return;
      applyYahooItem(Number(btn.dataset.yahooIdx));
    });

    // 파트너스 프록시
    els.btnPartnerProxy.addEventListener('click', searchPartnerProxy);
    els.partnerProxyResults.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-partner-idx]');
      if (!btn) return;
      applyPartnerItem(Number(btn.dataset.partnerIdx));
    });

    // 파트너스 링크/판매가/메모
    els.partnerLink.addEventListener('input', () => {
      if (!current) return;
      current.partnerLink = els.partnerLink.value.trim();
      hideError(els.partnerLinkError);
      schedulePersist();
      renderSharePreview();
    });
    els.partnerLink.addEventListener('blur', validatePartnerLinkField);
    els.btnPasteLink.addEventListener('click', async () => {
      const text = await readClipboard();
      if (text === null) {
        toast('클립보드 읽기 권한이 없어요. 입력칸을 길게 눌러 직접 붙여넣어 주세요');
        els.partnerLink.focus();
        return;
      }
      const clean = String(text || '').trim();
      if (!clean) { toast('클립보드가 비어 있어요'); return; }
      els.partnerLink.value = clean;
      els.partnerLink.dispatchEvent(new Event('input', { bubbles: true }));
      els.partnerLink.dispatchEvent(new Event('blur'));
      if (isCoupangPartnerLink(clean)) toast('파트너스 간편링크를 붙여넣었어요');
    });
    els.cardMemo.addEventListener('input', () => {
      if (!current) return;
      current.memo = els.cardMemo.value.slice(0, 80);
      schedulePersist();
      renderSharePreview();
    });
    els.koreaPrice.addEventListener('input', () => {
      if (els.sellPrice.value !== els.koreaPrice.value) els.sellPrice.value = els.koreaPrice.value;
      if (current) { current.sell = els.koreaPrice.value.trim(); schedulePersist(); }
      recalc();
      renderSharePreview();
    });
    els.btnSaveCard.addEventListener('click', () => { saveToSaved(); renderSharePreview(); });
    els.btnCopyShareLink.addEventListener('click', copyShareLink);
    els.btnShareCard.addEventListener('click', shareCurrentCard);

    // 계산기
    els.jpyPrice.addEventListener('input', () => {
      if (current) { current.jpy = els.jpyPrice.value.trim(); schedulePersist(); }
      recalc();
    });
    els.taxFreeToggle.addEventListener('change', () => {
      if (current) { current.taxFree = els.taxFreeToggle.checked; schedulePersist(); renderSharePreview(); }
      recalc();
    });
    els.sellPrice.addEventListener('input', () => {
      if (els.koreaPrice.value !== els.sellPrice.value) els.koreaPrice.value = els.sellPrice.value;
      if (current) { current.sell = els.sellPrice.value.trim(); schedulePersist(); }
      recalc();
      renderSharePreview();
    });
    els.extraCost.addEventListener('input', () => {
      if (current) { current.extra = els.extraCost.value.trim(); schedulePersist(); }
      recalc();
    });
    els.calcProductChip.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-calc-action="open-compare"]');
      if (btn) setTab('compare');
    });
    $$('.quick-row .chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const factor = Number(btn.dataset.markup);
        const jpy = parseNumber(els.jpyPrice.value);
        if (!Number.isFinite(jpy) || jpy <= 0) {
          toast('일본 현지 가격을 먼저 입력해 주세요');
          els.jpyPrice.focus();
          return;
        }
        const taxFree = els.taxFreeToggle.checked;
        const eff = taxFree ? jpy / 1.1 : jpy;
        const extra = parseNumber(els.extraCost.value);
        const extraVal = Number.isFinite(extra) && extra > 0 ? extra : 0;
        const suggested = Math.ceil(((eff * rate + extraVal) * factor) / 100) * 100;
        const str = String(suggested);
        els.sellPrice.value = suggested.toLocaleString('ko-KR');
        els.koreaPrice.value = els.sellPrice.value;
        if (current) { current.sell = str; schedulePersist(); }
        recalc();
        renderSharePreview();
        toast('판매가를 ' + won(suggested) + '로 설정했어요');
      });
    });
    els.btnCalcToCard.addEventListener('click', () => {
      if (!current) {
        toast('먼저 스캔 탭에서 상품을 조회해 주세요');
        setTab('scan');
        return;
      }
      setTab('compare');
      const target = $('.partners-card');
      if (target && target.scrollIntoView) {
        setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }
    });
    bindCommaFormat(els.jpyPrice, true);
    bindCommaFormat(els.sellPrice, false);
    bindCommaFormat(els.extraCost, false);
    bindCommaFormat(els.koreaPrice, false);

    // 환율
    els.btnRefreshRate.addEventListener('click', () => loadRate({ force: true }));
    els.btnApplyRate.addEventListener('click', applyManualRate);
    els.rateInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyManualRate(); }
    });

    // 보관함
    els.savedList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-saved-action]');
      if (!btn) return;
      handleSavedAction(btn.dataset.savedAction, btn.dataset.id);
    });
    els.btnClearSaved.addEventListener('click', clearSaved);
    els.btnClearSaved2.addEventListener('click', clearSaved);

    // 공유 카드 뷰
    els.sharedView.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-shared-action]');
      if (!btn) return;
      const action = btn.dataset.sharedAction;
      if (action === 'close') { closeSharedCard(); return; }
      if (action === 'save') {
        const encoded = els.sharedView.dataset.payload || '';
        const p = decodePayload(encoded);
        if (p) saveSharedPayload(p);
        return;
      }
      if (action === 'scan') {
        const code = normalizeBarcode(btn.dataset.barcode || '');
        closeSharedCard();
        if (isValidBarcode(code)) handleBarcode(code);
        else setTab('scan');
      }
    });

    // 설정
    els.btnSaveYahooId.addEventListener('click', () => {
      settings.yahooClientId = els.setYahooId.value.trim();
      saveSettings();
      renderSettings();
      renderCompare();
      toast(settings.yahooClientId ? 'Yahoo! 쇼핑 Client ID를 저장했어요' : 'Yahoo! 쇼핑 Client ID를 비웠어요');
    });
    els.btnSaveYahooProxy.addEventListener('click', () => {
      const raw = els.setYahooProxy.value.trim();
      const norm = normalizeUrlInput(raw);
      if (norm === null) { toast('http(s)로 시작하는 올바른 URL을 입력해 주세요'); return; }
      settings.yahooProxyUrl = norm;
      saveSettings();
      renderSettings();
      renderCompare();
      toast(norm ? 'Yahoo API 프록시 URL을 저장했어요' : '프록시 URL을 비웠어요');
    });
    els.btnSavePartnerProxy.addEventListener('click', () => {
      const raw = els.setPartnerProxy.value.trim();
      const norm = normalizeUrlInput(raw);
      if (norm === null) { toast('http(s)로 시작하는 올바른 URL을 입력해 주세요'); return; }
      settings.partnerProxyUrl = norm;
      saveSettings();
      renderSettings();
      renderCompare();
      toast(norm ? '파트너스 프록시 URL을 저장했어요' : '프록시 URL을 비웠어요');
    });
    els.themeSegmented.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-theme-choice]');
      if (!btn) return;
      settings.theme = btn.dataset.themeChoice;
      saveSettings();
      applyTheme();
    });
    els.setAutoRate.addEventListener('change', () => {
      settings.autoRate = els.setAutoRate.checked;
      saveSettings();
      if (settings.autoRate && !rateInfo.manual) loadRate();
    });
    els.btnSaveFallbackRate.addEventListener('click', () => {
      const v = parseNumber(els.setFallbackRate.value);
      if (!Number.isFinite(v) || v <= 0 || v > 1000) {
        toast('0보다 크고 1000보다 작은 숫자를 입력해 주세요');
        return;
      }
      settings.fallbackRate = v;
      saveSettings();
      if (rateInfo.source === 'default') { rate = v; renderRate(); renderSharePreview(); }
      toast('오프라인 기본 환율을 저장했어요');
    });
    els.btnResetSettings.addEventListener('click', () => {
      if (!window.confirm('설정을 기본값으로 되돌릴까요? (보관함은 유지돼요)')) return;
      settings = { ...DEFAULT_SETTINGS };
      saveSettings();
      applyTheme();
      renderSettings();
      renderCompare();
      toast('설정을 초기화했어요');
    });
    els.btnInstall.addEventListener('click', async () => {
      if (!deferredInstallPrompt) {
        toast('설치 버튼을 지금은 쓸 수 없어요. 브라우저 메뉴에서 "앱 설치"를 눌러 주세요');
        return;
      }
      deferredInstallPrompt.prompt();
      try { await deferredInstallPrompt.userChoice; } catch (_) { /* noop */ }
      deferredInstallPrompt = null;
      els.btnInstall.classList.add('hidden');
    });

    // 설치 프롬프트
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      els.btnInstall.classList.remove('hidden');
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      els.btnInstall.classList.add('hidden');
      toast('앱을 설치했어요');
    });

    // 이미지 로드 실패 시 숨김
    document.addEventListener('error', (e) => {
      const t = e.target;
      if (t && t.tagName === 'IMG' && t !== els.productImage) {
        t.style.visibility = 'hidden';
      }
    }, true);

    // 시스템 테마 변경 시
    if (mqlDark) {
      const onChange = () => { if (settings.theme === 'auto') applyTheme(); };
      if (mqlDark.addEventListener) mqlDark.addEventListener('change', onChange);
      else if (mqlDark.addListener) mqlDark.addListener(onChange);
    }
  }

  /* =========================================================
     서비스 워커
     ========================================================= */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const okProto = location.protocol === 'https:' ||
      location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!okProto) return;

    // 새 서비스 워커가 제어권을 가져가면 최신 셸로 자동 새로고침
    // (최초 설치가 아니라 기존 controller가 있었을 때만 1회)
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      window.location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
        // 페이지를 열 때마다 sw.js 갱신을 즉시 확인
        if (reg && typeof reg.update === 'function') reg.update().catch(() => {});
      }).catch((err) => {
        console.warn('[yenscan] service worker registration failed:', err && err.message);
      });
    });
  }

  /* =========================================================
     초기화
     ========================================================= */
  function init() {
    settings = loadSettings();
    applyModeCopy();
    applyTheme();
    loadRateFromCache();
    current = loadCurrentFromStorage();
    bindEvents();
    renderAll();
    // 저장된 상품으로 다시 열었을 때도 한국 웹·블로그 검색 결과를 바로 보여 준다
    if (current && (current.name || current.jpName)) loadWebsearchForCurrent();
    handleUrlParams();
    loadRate();
    registerServiceWorker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

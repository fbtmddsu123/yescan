/* =========================================================
   옌스캔 (YenScan) — Gemini API (텍스트 요약 + 사진 인식)
   - GET/POST  /api/summary?barcode=...&name=...&brand=...
       → 상품 정보 AI 요약
   - POST      /api/summary  { mode: 'vision', image: 'data:image/jpeg;base64,...' }
       → 옷·신발·잡화 가격택/라벨/실물 사진에서 브랜드·상품명·품번·엔화 가격·KREAM 검색어 추출
   - GET/POST  /api/summary?mode=websearch&query=...
       → NAVER API HUB 웹문서(webkr)·블로그(blog) 검색으로 한국 관련 상품·후기 5건
   - 무료 티어 보호: Edge CDN 캐시(24h) + 인메모리 캐시(300건) + IP별 분당 요청 제한
   - 과다 사용 자동 차단(v1.0.9): 일일 글로벌 하드캡(네이버 3,000 · Gemini 1,500)
     + 검색 IP 레이트 리밋(분당 10 · 시간당 60) + 검색 인메모리 캐시(500건 · 6시간)
   ========================================================= */

const GEMINI_MODEL = 'gemini-flash-lite-latest';
// 1차 모델이 503(과부하)·429(쿼터)일 때만 순서대로 넘어가는 대체 모델
const GEMINI_FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_SIZE = 300;
const RATE_WINDOW_MS = 60 * 1000;
const TEXT_RATE_MAX = 12;     // IP당 분당 텍스트 요약 횟수
const VISION_RATE_MAX = 6;    // IP당 분당 사진 인식 횟수 (이미지 토큰이 더 비쌈)
const MAX_IMAGE_B64 = 3500000; // base64 약 3.5MB (원본 약 2.6MB)까지 허용
const VISION_TIMEOUT_MS = 15000;   // 모델 1회 시도 한도
const VISION_DEADLINE_MS = 40000;  // 전체 재시도 포함 한도
const TEXT_TIMEOUT_MS = 8000;
const TEXT_DEADLINE_MS = 20000;
const VISION_CATEGORIES = ['의류', '신발', '가방', '패션잡화', '화장품', '식품', '생활잡화', '기타'];

/* ---------- NAVER API HUB (검색) ---------- */
const NAVER_BASE = 'https://naverapihub.apigw.ntruss.com';
const NAVER_TIMEOUT_MS = 7000;
const SEARCH_CACHE_TTL_MS = 6 * 60 * 60 * 1000;  // 6시간
const SEARCH_CACHE_MAX = 500;
const SEARCH_RATE_MIN_MAX = 10;                  // IP당 분당 검색 횟수
const SEARCH_RATE_HOUR_MAX = 60;                 // IP당 시간당 검색 횟수
const SEARCH_DISPLAY = 5;                        // 엔드포인트당 가져올 결과 수
const SEARCH_RESULT_MAX = 5;                     // 화면에 돌려줄 결과 수

/* ---------- 과다 사용 자동 차단 (일일 글로벌 하드캡) ---------- */
// 서버리스 인메모리 카운터 — 한국 시간 자정에 리셋된다.
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
// 운영 중 필요하면 Vercel 환경변수(NAVER_DAILY_CAP · GEMINI_DAILY_CAP)로 조정할 수 있다
function capFromEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
const DAILY_CAP = {
  naver: capFromEnv('NAVER_DAILY_CAP', 3000),   // 네이버 무료 25,000회의 12% 선에서 조기 차단
  gemini: capFromEnv('GEMINI_DAILY_CAP', 1500),
};
const DAILY_LIMIT_MESSAGE = '오늘 검색 한도를 채워 자동 보호 모드로 전환했어요';
const dailyUsage = { day: '', naver: 0, gemini: 0 };

// Warm serverless instance용 인메모리 캐시 및 레이트 리밋
const summaryCache = new Map();
const searchCache = new Map();
const rateBuckets = new Map();

function todayKst() {
  return new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function dailyResetIfNeeded() {
  const today = todayKst();
  if (dailyUsage.day !== today) {
    dailyUsage.day = today;
    dailyUsage.naver = 0;
    dailyUsage.gemini = 0;
  }
}

function dailyRemaining(kind) {
  dailyResetIfNeeded();
  const cap = kind === 'naver' ? DAILY_CAP.naver : DAILY_CAP.gemini;
  return Math.max(0, cap - dailyUsage[kind]);
}

function dailyCount(kind, n = 1) {
  dailyResetIfNeeded();
  dailyUsage[kind] += n;
  return dailyUsage[kind];
}

// 한도 초과 시 429 + 안내 문구 (외부 API 호출은 하지 않는다)
function dailyLimitResponse(res, messages) {
  dailyResetIfNeeded();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Retry-After', '3600');
  return res.status(429).json({
    ok: false,
    error: 'daily_limit_reached',
    message: (messages && messages.limit) || DAILY_LIMIT_MESSAGE,
    dailyCap: dailyUsage.day,
  });
}

function cleanText(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

function cleanBarcode(val) {
  if (typeof val !== 'string') return '';
  return val.replace(/\D/g, '').slice(0, 14);
}

function readBody(req) {
  let body = req ? req.body : null;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = null; }
  }
  return (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
}

function getClientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function isRateLimited(ip, scope, max) {
  const now = Date.now();
  // 오래된 버킷 정리
  if (rateBuckets.size > 800) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now - v.start > RATE_WINDOW_MS) rateBuckets.delete(k);
    }
  }
  const key = scope + '|' + ip;
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    rateBuckets.set(key, { start: now, count: 1 });
    return false;
  }
  if (bucket.count >= max) {
    return true;
  }
  bucket.count += 1;
  return false;
}

// 창(window) 기반 레이트 리밋 — scope|ip 키로 분/시간 버킷을 따로 센다
function hitRateLimit(scope, ip, windowMs, max) {
  const now = Date.now();
  if (rateBuckets.size > 1200) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now - v.start > 60 * 60 * 1000) rateBuckets.delete(k);
    }
  }
  const key = scope + '|' + ip;
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > windowMs) {
    rateBuckets.set(key, { start: now, count: 1 });
    return false;
  }
  if (bucket.count >= max) return true;
  bucket.count += 1;
  return false;
}

function getCached(cacheKey) {
  const entry = summaryCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    summaryCache.delete(cacheKey);
    return null;
  }
  return entry.data;
}

function setCached(cacheKey, data) {
  if (summaryCache.size >= MAX_CACHE_SIZE) {
    const firstKey = summaryCache.keys().next().value;
    if (firstKey) summaryCache.delete(firstKey);
  }
  summaryCache.set(cacheKey, { at: Date.now(), data });
}

function getSearchCached(cacheKey) {
  const entry = searchCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.at > SEARCH_CACHE_TTL_MS) {
    searchCache.delete(cacheKey);
    return null;
  }
  return entry.data;
}

function setSearchCached(cacheKey, data) {
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const firstKey = searchCache.keys().next().value;
    if (firstKey) searchCache.delete(firstKey);
  }
  searchCache.set(cacheKey, { at: Date.now(), data });
}

// 이미지 base64의 짧은 해시 (같은 사진 재전송 시 캐시 재사용)
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36) + ':' + s.length;
}

function parseAiJson(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  try {
    return JSON.parse(rawText);
  } catch (_) {
    const match = rawText.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try { return JSON.parse(match[0]); } catch (__) { return null; }
  }
}

function callGeminiModel(apiKey, model, parts, opts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  return fetch(url, {
    method: 'POST',
    signal: ctrl.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        temperature: opts.temperature,
        maxOutputTokens: opts.maxOutputTokens,
        responseMimeType: 'application/json',
      },
    }),
  }).then(async (res) => {
    if (res.ok) {
      const data = await res.json().catch(() => null);
      return { ok: true, model, data };
    }
    const detail = await res.text().catch(() => '');
    return { ok: false, model, status: res.status, detail: String(detail).slice(0, 160) };
  }).catch((err) => ({
    ok: false,
    model,
    status: 0,
    abort: !!(err && err.name === 'AbortError'),
    detail: String((err && err.message) || '').slice(0, 120),
  })).finally(() => clearTimeout(timer));
}

// 1차 모델이 과부하·한도일 때만 대체 모델로 재시도 (전체 시간 한도 안에서)
async function generateWithFallback(apiKey, parts, opts) {
  const models = opts.models && opts.models.length ? opts.models : [GEMINI_MODEL];
  let last = null;
  for (const model of models) {
    const remaining = opts.deadlineAt - Date.now();
    if (remaining < 2000) break;
    // 일일 Gemini 하드캡 — 남은 호출이 없으면 외부 요청을 보내지 않는다
    if (dailyRemaining('gemini') <= 0) {
      return { ok: false, model: models[0], status: 429, localLimit: true, detail: 'daily_cap' };
    }
    dailyCount('gemini');
    const attempt = await callGeminiModel(apiKey, model, parts, {
      ...opts,
      timeoutMs: Math.min(opts.timeoutMs, remaining),
    });
    if (attempt.ok) return attempt;
    last = attempt;
    if (!RETRYABLE_STATUS.has(attempt.status)) return attempt;
  }
  return last || { ok: false, model: models[0], status: 0, detail: 'no_attempt' };
}

function upstreamFailure(res, r, messages) {
  const status = (r && r.status) || 0;
  if (r && r.abort) {
    return res.status(504).json({ ok: false, error: 'timeout', message: messages.timeout });
  }
  if (status === 429) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ ok: false, error: 'rate_limited', message: messages.quota });
  }
  if (status === 503) {
    res.setHeader('Retry-After', '60');
    return res.status(503).json({ ok: false, error: 'model_busy', message: messages.busy });
  }
  return res.status(502).json({
    ok: false,
    error: 'upstream_error',
    status,
    message: messages.failed,
    detail: r && r.detail ? String(r.detail).slice(0, 120) : undefined,
  });
}

/* =========================================================
   사진 인식 (mode: 'vision')
   ========================================================= */
const VISION_PROMPT = [
  '당신은 일본에서 쇼핑하는 한국인을 돕는 상품 인식 도우미입니다. 사진 한 장을 보고 상품 정보를 추출하세요.',
  '',
  '사진은 다음 중 하나일 수 있습니다.',
  '- 일본 매장·아울렛의 가격택(값표)이나 상품택: 품번, 바코드, 색상·사이즈, 本体/税込 가격, 그 위에 붙은 할인 스티커가 있음',
  '- 옷의 케어라벨·브랜드 탭·사이즈 탭',
  '- 옷·신발·가방을 입거나 펼쳐 놓고 찍은 실물 사진 (택이 없을 수도 있음)',
  '- 상품 박스·쇼핑백·패키지',
  '',
  '규칙:',
  '1. 사진에서 실제로 보이거나 읽히는 내용만 채우고, 확실하지 않으면 빈 문자열("")로 두세요. 절대 지어내지 마세요.',
  '2. [가장 중요] modelCode: 택에 인쇄된 품번·모델코드·스타일코드를 영문+숫자 그대로 읽으세요. 예: CE6SCW038, 455359-DM1, 1301-0-F. 영문자와 숫자가 섞인 짧은 코드가 품번일 확률이 높고, 다른 모든 정보보다 정확히 읽는 것이 중요합니다.',
  '3. 바코드(JAN, 8·12·13자리 숫자)는 modelCode가 아니라 barcode에 넣으세요. 둘이 모두 보이면 둘 다 채우고, 서로 섞지 마세요.',
  '4. brand는 로고·라벨·인쇄된 상표명으로 확인될 때만 적으세요. 택에 브랜드가 없으면 ""로 두세요. ドン・キホーテ(돈키호테)·ドンキ·DON QUIJOTE·アウトレット·SALE 같은 판매점 이름·가격 스티커 문구는 상품 브랜드가 아니므로 brand에 넣지 마세요.',
  '5. nameJa는 사진에 인쇄된 일본어 상품명(없으면 ""), nameEn은 영문 상품명, nameKo는 한국 쇼핑몰에서 통하는 자연스러운 한국어 이름.',
  '6. 가격은 여러 개가 함께 있을 수 있습니다: 本体(정가), 税込(세금 포함 정가), 그리고 그 위에 붙은 할인 스티커(돈키호테·アウトレット·SALE 등).',
  '   - 할인 스티커가 붙어 있으면: priceJpy에는 스티커의 税込 최종 판매가를 넣고, priceOriginalJpy에는 원래 税込 정가를 넣으세요.',
  '   - 스티커가 없으면: priceJpy에 税込 정가, priceOriginalJpy는 null.',
  '   - 예: 本体 ¥2,999 / 税込 ¥3,299 위에 ¥1,799(税込 ¥1,979) 스티커가 붙어 있으면 → priceJpy=1979, priceOriginalJpy=3299, priceIncludesTax=true.',
  '   - 가격이 아예 없으면 priceJpy=null, priceOriginalJpy=null.',
  '7. kreamQuery는 KREAM(kream.co.kr) 검색창에 그대로 넣을 영문 검색어입니다. 3~5단어.',
  '   - 브랜드를 확실히 알면 "영문 브랜드명 + 모델/아이템명": "Supreme Box Logo Hoodie", "Nike Air Force 1 Low", "Uniqlo Airism Tee". 브랜드 + 품번도 좋습니다: "FILA CE6SCW038".',
  '   - 브랜드가 택에 없거나 확실하지 않으면 품번만 넣으세요: "CE6SCW038". 품번을 읽었는데도 비워 두지 마세요.',
  '   - 일본어·한국어는 쓰지 말고, 확실하지 않은 모델명은 지어내지 마세요.',
  '8. category는 다음 중 하나만: 의류, 신발, 가방, 패션잡화, 화장품, 식품, 생활잡화, 기타. color·material은 보일 때만.',
  '9. confidence: 품번·가격택이 선명하게 읽히면 "high", 실물 사진으로 추정했으면 "medium", 거의 판독이 안 되면 "low".',
  '10. notes는 무엇을 보고 읽었는지 20자 이내 (예: "가격택 판독", "할인 스티커 적용", "실물 사진 추정").',
  '',
  '반드시 아래 JSON 스키마로만 응답하세요:',
  '{"brand":"","nameKo":"","nameEn":"","nameJa":"","modelCode":"","barcode":"","priceJpy":null,"priceOriginalJpy":null,"priceIncludesTax":null,"category":"","color":"","material":"","kreamQuery":"","confidence":"medium","notes":""}',
].join('\n');

function parseImagePayload(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { error: 'missing_image' };
  let s = raw.trim();
  let mime = 'image/jpeg';
  const m = /^data:(image\/(?:jpe?g|png|webp));base64,/i.exec(s);
  if (m) {
    mime = m[1].toLowerCase().replace('image/jpg', 'image/jpeg');
    s = s.slice(m[0].length);
  }
  s = s.replace(/[\r\n]/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(s)) return { error: 'invalid_image' };
  if (s.length < 400) return { error: 'invalid_image' };
  if (s.length > MAX_IMAGE_B64) return { error: 'image_too_large' };
  return { mime, data: s };
}

function sanitizeVision(parsed) {
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  const pick = (v, max) => cleanText(typeof v === 'string' ? v : '', max);
  const toYen = (v) => {
    const n = Number(String(v == null ? '' : v).replace(/[^\d.]/g, ''));
    return Number.isFinite(n) && n > 0 && n < 5000000 ? Math.round(n) : null;
  };
  const category = VISION_CATEGORIES.includes(String(p.category || '').trim())
    ? String(p.category).trim()
    : '기타';
  const confidence = ['high', 'medium', 'low'].includes(String(p.confidence || '').trim())
    ? String(p.confidence).trim()
    : 'medium';
  const taxRaw = p.priceIncludesTax;
  const priceIncludesTax = taxRaw === true ? true : (taxRaw === false ? false : null);

  // 품번/모델코드: 영문·숫자·-·_ 만 남긴다 (itemCode로 온 응답도 받아 줌)
  const modelCode = pick(p.modelCode || p.itemCode, 40)
    .replace(/[^A-Za-z0-9\-_]/g, '')
    .slice(0, 40)
    .toUpperCase();
  const barcodeRaw = String(p.barcode == null ? '' : p.barcode).replace(/\D/g, '');
  const barcode = [8, 12, 13, 14].includes(barcodeRaw.length) ? barcodeRaw : '';

  const priceJpy = toYen(p.priceJpy);
  let priceOriginalJpy = toYen(p.priceOriginalJpy);
  if (priceOriginalJpy && priceJpy && priceOriginalJpy <= priceJpy) priceOriginalJpy = null;

  let kreamQuery = pick(p.kreamQuery, 80)
    .replace(/[^A-Za-z0-9\s'&.\-+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // 모델코드만 있고 검색어가 비었으면 품번(또는 영문 브랜드 + 품번)으로 채운다
  if (!kreamQuery) {
    const latinBrand = /^[A-Za-z0-9 .&'\-]+$/.test(pick(p.brand, 60)) ? pick(p.brand, 60) : '';
    kreamQuery = [latinBrand, modelCode].filter(Boolean).join(' ').trim();
  }

  const vision = {
    brand: pick(p.brand, 60),
    nameKo: pick(p.nameKo, 80),
    nameEn: pick(p.nameEn, 90),
    nameJa: pick(p.nameJa, 90),
    modelCode,
    barcode,
    priceJpy,
    priceOriginalJpy,
    priceIncludesTax,
    category,
    color: pick(p.color, 20),
    material: pick(p.material, 30),
    kreamQuery,
    confidence,
    notes: pick(p.notes, 40),
  };
  vision.empty = !vision.brand && !vision.nameKo && !vision.nameEn && !vision.nameJa &&
    !vision.modelCode && !vision.barcode && !vision.kreamQuery && !vision.priceJpy;
  return vision;
}

async function handleVision(req, res, body) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }

  const img = parseImagePayload(body.image);
  if (img.error) {
    const messages = {
      missing_image: '사진이 전달되지 않았어요. 다시 찍어 주세요.',
      invalid_image: '사진 형식을 읽지 못했어요. JPG·PNG 사진으로 다시 시도해 주세요.',
      image_too_large: '사진 용량이 너무 커요. 조금 더 가까이에서 다시 찍어 주세요.',
    };
    return res.status(400).json({ ok: false, error: img.error, message: messages[img.error] });
  }

  const cacheKey = 'v1|' + hashString(img.data);
  const cached = getCached(cacheKey);
  if (cached) {
    res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    res.setHeader('X-YenScan-Cache', 'HIT');
    return res.status(200).json({ ok: true, cached: true, vision: cached });
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip, 'vision', VISION_RATE_MAX)) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({
      ok: false,
      error: 'rate_limited',
      message: '사진 인식 요청이 잠시 몰렸어요. 1분 뒤 다시 시도해 주세요.',
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      error: 'missing_api_key',
      message: 'AI 사진 인식 설정이 아직 준비되지 않았어요.',
    });
  }

  if (dailyRemaining('gemini') <= 0) {
    return dailyLimitResponse(res, { limit: '오늘 AI 사진 인식 한도를 채워 자동 보호 모드로 전환했어요' });
  }

  try {
    const r = await generateWithFallback(apiKey, [
      { inline_data: { mime_type: img.mime, data: img.data } },
      { text: VISION_PROMPT },
    ], {
      models: [GEMINI_MODEL].concat(GEMINI_FALLBACK_MODELS),
      timeoutMs: VISION_TIMEOUT_MS,
      deadlineAt: Date.now() + VISION_DEADLINE_MS,
      temperature: 0.1,
      maxOutputTokens: 480,
    });

    if (!r || !r.ok) {
      if (r && r.localLimit) {
        return dailyLimitResponse(res, { limit: '오늘 AI 사진 인식 한도를 채워 자동 보호 모드로 전환했어요' });
      }
      return upstreamFailure(res, r, {
        timeout: '사진 인식 시간이 초과됐어요. 다시 시도해 주세요.',
        quota: 'AI 무료 호출 한도에 잠시 도달했어요. 잠시 후 다시 시도해 주세요.',
        busy: 'AI가 잠시 붐비고 있어요. 1분 뒤 다시 시도해 주세요.',
        failed: '사진을 인식하지 못했어요.',
      });
    }

    const data = r.data;
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = parseAiJson(rawText);
    if (!parsed || typeof parsed !== 'object') {
      return res.status(502).json({
        ok: false,
        error: 'invalid_ai_output',
        message: '사진 인식 결과를 해석하지 못했어요. 다시 찍어 주세요.',
      });
    }

    const vision = sanitizeVision(parsed);
    if (!vision.empty) setCached(cacheKey, vision);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-YenScan-Cache', 'MISS');
    return res.status(200).json({
      ok: true,
      cached: false,
      vision,
      message: vision.empty
        ? '사진에서 상품 정보를 읽지 못했어요. 가격택이나 라벨을 가까이에서 다시 찍어 주세요.'
        : '',
    });
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      ok: false,
      error: isTimeout ? 'timeout' : 'fetch_failed',
      message: isTimeout
        ? '사진 인식 시간이 초과됐어요. 다시 시도해 주세요.'
        : 'AI 사진 인식 서버 연결에 실패했어요.',
    });
  }
}
/* =========================================================
   웹·블로그 검색 (mode: 'websearch') — NAVER API HUB
   - 엔드포인트: /search/v1/webkr, /search/v1/blog
   - 헤더: X-NCP-APIGW-API-KEY-ID / X-NCP-APIGW-API-KEY (openapi.naver.com 아님)
   ========================================================= */
const SEARCH_STOPWORDS = new Set([
  '가격', '시세', '최저가', '후기', '리뷰', '추천', '일본', '한국', '상품', '구매',
  '판매', '정품', '직구', '과자', '할인', '쿠팡', '네이버', '정보', '종류', '사는', '어디',
]);

const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s) {
  return String(s == null ? '' : s).replace(/&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, g) => {
    const key = String(g).toLowerCase();
    if (key.charAt(0) === '#') {
      const code = key.charAt(1) === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, key) ? HTML_ENTITIES[key] : m;
  });
}

// <b> 강조 태그·엔티티·제어문자를 걷어내고, 인코딩이 깨진 문서는 버린다
function cleanSearchText(raw, maxLen) {
  const s = decodeEntities(String(raw == null ? '' : raw))
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f\u00a0]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  // 깨진 문자·깨진 엔티티(예: 연속된 "=EC=BD=94")·모지바케는 버린다
  if (/\uFFFD|Ã|â€|ï¿½/.test(s)) return '';
  if ((s.match(/=[0-9A-F]{2}/g) || []).length >= 3) return '';
  return s.slice(0, maxLen);
}

function hasHangul(s) {
  return /[\uAC00-\uD7A3]/.test(String(s || ''));
}

function searchTokens(query) {
  const raw = String(query || '').toLowerCase().split(/[^0-9a-z\uAC00-\uD7A3\u3040-\u30FF\u4E00-\u9FFF]+/i);
  const out = [];
  for (const t of raw) {
    const tok = t.trim();
    if (tok.length < 2) continue;              // 한 글자 토큰은 우연 매칭이 많다
    if (SEARCH_STOPWORDS.has(tok)) continue;   // "가격" 같은 부가어는 판별에서 제외
    if (!out.includes(tok)) out.push(tok);
  }
  return out.slice(0, 6);
}

function relevanceScore(tokens, title, desc) {
  if (!tokens.length) return 0;
  const hay = (title + ' ' + desc).toLowerCase();
  let score = 0;
  for (const t of tokens) if (hay.includes(t)) score += 1;
  return score;
}

function safeSearchLink(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 500) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.href;
  } catch (_) {
    return '';
  }
}

function normalizeSearchQuery(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

function buildSearchQuery(body) {
  const explicit = normalizeSearchQuery(body.query);
  if (explicit) return explicit;
  const name = normalizeSearchQuery(body.name || body.jpName);
  const brand = normalizeSearchQuery(body.brand);
  const modelCode = normalizeSearchQuery(body.modelCode);
  const parts = [];
  if (brand && !name.toLowerCase().includes(brand.toLowerCase())) parts.push(brand);
  if (name) parts.push(name);
  if (!parts.length && modelCode) parts.push(modelCode);
  return parts.join(' ').slice(0, 100);
}

async function fetchNaverSearch(endpoint, query) {
  const clientId = process.env.NAVER_CLIENT_ID;
  const clientSecret = process.env.NAVER_CLIENT_SECRET;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), NAVER_TIMEOUT_MS);
  const url = `${NAVER_BASE}/search/v1/${endpoint}?query=${encodeURIComponent(query)}&display=${SEARCH_DISPLAY}&format=json`;
  dailyCount('naver');
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: ctrl.signal,
      headers: {
        'X-NCP-APIGW-API-KEY-ID': clientId,
        'X-NCP-APIGW-API-KEY': clientSecret,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { ok: false, endpoint, status: res.status, detail: String(detail).slice(0, 120) };
    }
    const data = await res.json().catch(() => null);
    const items = (data && Array.isArray(data.items)) ? data.items : [];
    return { ok: true, endpoint, status: 200, items };
  } catch (err) {
    return {
      ok: false,
      endpoint,
      status: 0,
      abort: !!(err && err.name === 'AbortError'),
      detail: String((err && err.message) || '').slice(0, 120),
    };
  } finally {
    clearTimeout(timer);
  }
}

// 네이버 검색 결과 한 건 → 화면에 그대로 쓸 수 있는 형태로 정제
function mapSearchItem(it, source) {
  if (!it || typeof it !== 'object') return null;
  const title = cleanSearchText(it.title, 120);
  const desc = cleanSearchText(it.description, 180);
  const link = safeSearchLink(it.link);
  if (!title || !link) return null;
  const item = { title, link, description: desc, source };
  if (source === 'blog') {
    const blogger = cleanSearchText(it.bloggername, 30);
    if (blogger) item.blogger = blogger;
    const post = String(it.postdate == null ? '' : it.postdate).replace(/\D/g, '').slice(0, 8);
    if (post.length === 8) item.date = `${post.slice(0, 4)}-${post.slice(4, 6)}-${post.slice(6, 8)}`;
  }
  return item;
}

// 검색어와 무관한 문서·인코딩 깨짐·중복 링크를 걷어내고 관련도 순으로 추린다
const SHOPPING_HINTS = ['가격', '최저가', '판매가', '판매', '할인', '직구', '구매', '무료배송', '세일', '사은품'];

function pickSearchResults(candidates, tokens) {
  const seen = new Set();
  const seenTitle = new Set();
  const scored = [];
  for (const item of candidates) {
    if (!item) continue;
    let key = '';
    try {
      const u = new URL(item.link);
      key = (u.host + u.pathname).replace(/\/$/, '').toLowerCase();
    } catch (_) {
      key = item.link.toLowerCase();
    }
    if (seen.has(key)) continue;
    seen.add(key);

    const score = relevanceScore(tokens, item.title, item.description);
    // 토큰이 2개 이상이면 2개 이상 맞아야, 1개면 1개 이상 맞아야 관련 있는 문서로 본다
    const need = tokens.length >= 2 ? 2 : tokens.length;
    if (tokens.length && score < need) continue;
    // 여러 단어 검색어일 때 제목에 아무 단어도 없는 문서는 다른 상품을 나열한 글일 가능성이 높다
    if (tokens.length >= 2 && relevanceScore(tokens, item.title, '') === 0) continue;

    // 같은 기사가 여러 사이트에 올라간 경우 한 번만
    const titleKey = item.title.toLowerCase().replace(/[^0-9a-z\uAC00-\uD7A3]+/g, '').slice(0, 40);
    if (titleKey && seenTitle.has(titleKey)) continue;
    if (titleKey) seenTitle.add(titleKey);

    const hay = (item.title + ' ' + item.description).toLowerCase();
    const shopping = SHOPPING_HINTS.some((h) => hay.includes(h)) ? 1 : 0;
    scored.push({
      ...item,
      score,
      shopping,
      korean: hasHangul(item.title + ' ' + item.description) || /\.kr(\/|$)/i.test(item.link),
    });
  }

  // 한국어 문서가 충분하면 해외 사이트 문서는 뒤로 밀어낸다
  const korean = scored.filter((i) => i.korean);
  const ordered = korean.length >= 2
    ? korean
    : scored.slice().sort((a, b) => Number(b.korean) - Number(a.korean));

  return ordered
    .slice()
    .sort((a, b) => (b.score + b.shopping * 0.5) - (a.score + a.shopping * 0.5))
    .slice(0, SEARCH_RESULT_MAX);
}

async function handleWebSearch(req, res, body) {
  // GET은 쿼리스트링, POST는 바디 — 둘 다 받는다
  const params = { ...(req.query || {}), ...(body && typeof body === 'object' ? body : {}) };
  const query = buildSearchQuery(params);
  if (query.replace(/\s/g, '').length < 2) {
    return res.status(400).json({
      ok: false,
      error: 'missing_query',
      message: '검색어가 확인된 뒤에 한국 웹·블로그 검색을 할 수 있어요.',
    });
  }

  res.setHeader('Cache-Control', 'no-store');
  const cacheKey = 'ws1|' + query.toLowerCase();
  const cached = getSearchCached(cacheKey);
  if (cached) {
    res.setHeader('Cache-Control', 'public, s-maxage=21600, stale-while-revalidate=86400');
    res.setHeader('X-YenScan-Cache', 'HIT');
    return res.status(200).json({ ok: true, cached: true, query, ...cached });
  }

  const ip = getClientIp(req);
  if (hitRateLimit('search_min', ip, 60 * 1000, SEARCH_RATE_MIN_MAX) ||
      hitRateLimit('search_hour', ip, 60 * 60 * 1000, SEARCH_RATE_HOUR_MAX)) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({
      ok: false,
      error: 'rate_limited',
      message: '검색 요청이 잠시 몰렸어요. 잠시 뒤 다시 시도해 주세요.',
    });
  }

  const clientId = process.env.NAVER_CLIENT_ID;
  const clientSecret = process.env.NAVER_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return res.status(503).json({
      ok: false,
      error: 'missing_api_key',
      message: '네이버 검색 설정이 아직 준비되지 않았어요.',
    });
  }

  // 일일 하드캡에 걸렸으면 외부 API를 부르지 않고 즉시 보호 모드로
  if (dailyRemaining('naver') <= 0) {
    return dailyLimitResponse(res);
  }

  // 다단어라도 영문 검색어는 한국어 문서를 끌어오는 "가격"을 붙이고, 이미 한국어면 그대로 찾는다
  const addContext = !hasHangul(query) || searchTokens(query).length < 2;
  const webQuery = (addContext && !/가격\s*$/.test(query)) ? (query + ' 가격').slice(0, 100) : query;
  const blogQuery = query;
  const settled = await Promise.all([
    fetchNaverSearch('webkr', webQuery),
    fetchNaverSearch('blog', blogQuery),
  ]);

  const [webRes, blogRes] = settled;
  const okResults = settled.filter((r) => r && r.ok);
  if (!okResults.length) {
    const first = settled[0] || {};
    if (first.abort) {
      return res.status(504).json({ ok: false, error: 'timeout', message: '네이버 검색 응답이 늦어지고 있어요. 잠시 뒤 다시 시도해 주세요.' });
    }
    if (first.status === 429) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ ok: false, error: 'quota', message: '네이버 검색 한도에 잠시 도달했어요. 잠시 뒤 다시 시도해 주세요.' });
    }
    if (first.status === 401 || first.status === 403) {
      return res.status(502).json({ ok: false, error: 'unauthorized', message: '네이버 검색 인증에 실패했어요.' });
    }
    return res.status(502).json({ ok: false, error: 'upstream_error', message: '네이버 검색 결과를 불러오지 못했어요.' });
  }

  const tokens = searchTokens(query);
  const webItems = (webRes.ok ? webRes.items : []).map((it) => mapSearchItem(it, 'web')).filter(Boolean);
  const blogItems = (blogRes.ok ? blogRes.items : []).map((it) => mapSearchItem(it, 'blog')).filter(Boolean);
  let results = pickSearchResults(webItems.concat(blogItems), tokens);

  // 결과가 너무 적으면 브랜드명을 뺀 상품명만으로 한 번 더 찾아 본다 (하루 한도 안에서만)
  if (results.length < 4 && dailyRemaining('naver') > 0) {
    const nameOnly = normalizeSearchQuery(params.name || params.jpName || '');
    if (nameOnly && nameOnly.toLowerCase() !== query.toLowerCase()) {
      const needContext = !hasHangul(nameOnly) || searchTokens(nameOnly).length < 2;
      const fbQuery = (needContext && !/가격\s*$/.test(nameOnly))
        ? (nameOnly + ' 가격').slice(0, 100)
        : nameOnly;
      const fb = await fetchNaverSearch('webkr', fbQuery);
      if (fb.ok) {
        const fbItems = fb.items.map((it) => mapSearchItem(it, 'web')).filter(Boolean);
        const merged = pickSearchResults(webItems.concat(blogItems).concat(fbItems), tokens);
        if (merged.length > results.length) results = merged;
      }
    }
  }

  const payload = {
    results: results.map((r) => ({
      title: r.title,
      link: r.link,
      description: r.description,
      source: r.source,
      ...(r.blogger ? { blogger: r.blogger } : {}),
      ...(r.date ? { date: r.date } : {}),
    })),
    counts: { web: webItems.length, blog: blogItems.length },
  };
  if (results.length) setSearchCached(cacheKey, payload);

  res.setHeader('Cache-Control', 'public, s-maxage=21600, stale-while-revalidate=86400');
  res.setHeader('X-YenScan-Cache', 'MISS');
  return res.status(200).json({ ok: true, cached: false, query, ...payload });
}

/* =========================================================
   텍스트 요약 (기본)
   ========================================================= */
function koreanSearchKeyword(raw) {
  const s = String(raw == null ? '' : raw)
    .replace(/[^0-9A-Za-z\uAC00-\uD7A3\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return /[\uAC00-\uD7A3]/.test(s) ? s : '';
}

function parseParams(req, body) {
  const src = req.method === 'POST' ? body : (req.query || {});
  return {
    barcode: cleanBarcode(String(src.barcode || '')),
    name: cleanText(String(src.name || ''), 120),
    jpName: cleanText(String(src.jpName || ''), 120),
    brand: cleanText(String(src.brand || ''), 60),
    quantity: cleanText(String(src.quantity || ''), 40),
  };
}

async function handleSummary(req, res, body) {
  const { barcode, name, jpName, brand, quantity } = parseParams(req, body);
  const displayTitle = name || jpName;

  if (!displayTitle) {
    return res.status(400).json({
      ok: false,
      error: 'missing_name',
      message: '상품명이 확인된 뒤에 AI 요약을 생성할 수 있어요.',
    });
  }

  const cacheKey = `${barcode}|${displayTitle.toLowerCase()}|${brand.toLowerCase()}`;
  const cached = getCached(cacheKey);
  if (cached) {
    res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    res.setHeader('X-YenScan-Cache', 'HIT');
    return res.status(200).json({ ok: true, cached: true, summary: cached });
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip, 'text', TEXT_RATE_MAX)) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({
      ok: false,
      error: 'rate_limited',
      message: '요청이 잠시 몰렸어요. 1분 뒤 다시 시도해 주세요.',
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      error: 'missing_api_key',
      message: 'AI 요약 설정이 아직 준비되지 않았어요.',
    });
  }

  if (dailyRemaining('gemini') <= 0) {
    return dailyLimitResponse(res, { limit: '오늘 AI 요약 한도를 채워 자동 보호 모드로 전환했어요' });
  }

  const lines = [
    `상품명: ${displayTitle}`,
    jpName && jpName !== displayTitle ? `일본어명: ${jpName}` : '',
    brand ? `브랜드: ${brand}` : '',
    quantity ? `용량/수량: ${quantity}` : '',
    barcode ? `바코드(JAN/EAN): ${barcode}` : '',
  ].filter(Boolean).join('\n');

  const prompt = [
    '당신은 일본 쇼핑 도우미입니다. 아래 일본 상품 정보를 보고 한국인 여행자·직구 소비자가 5초 만에 이해할 수 있게 정리해 주세요.',
    '사실이 불확실한 가격·성분·효능은 지어내지 말고, 상품명/브랜드/용량에서 알 수 있는 핵심만 간결하고 자연스러운 한국어로 답하세요.',
    '',
    lines,
    '',
    '반드시 아래 JSON 스키마로만 응답하세요:',
    '{"headline":"무슨 상품인지 1줄 요약(35자 이내)","features":["핵심 특징 1(40자 이내)","핵심 특징 2(40자 이내)"],"tip":"일본 구매·보관·면세·활용 팁 1줄(45자 이내)","searchKo":"한국 쇼핑몰·블로그에서 통할 한국어 검색어(브랜드+상품명 2~4단어, 가격·후기 같은 말 제외)"}',
  ].join('\n');

  try {
    const r = await generateWithFallback(apiKey, [{ text: prompt }], {
      models: [GEMINI_MODEL].concat(GEMINI_FALLBACK_MODELS),
      timeoutMs: TEXT_TIMEOUT_MS,
      deadlineAt: Date.now() + TEXT_DEADLINE_MS,
      temperature: 0.25,
      maxOutputTokens: 360,
    });

    if (!r || !r.ok) {
      if (r && r.localLimit) {
        return dailyLimitResponse(res, { limit: '오늘 AI 요약 한도를 채워 자동 보호 모드로 전환했어요' });
      }
      return upstreamFailure(res, r, {
        timeout: 'AI 요약 응답 시간이 초과됐어요.',
        quota: 'AI 무료 호출 한도에 잠시 도달했어요. 잠시 후 다시 시도해 주세요.',
        busy: 'AI가 잠시 붐비고 있어요. 1분 뒤 다시 시도해 주세요.',
        failed: 'AI 요약을 불러오지 못했어요.',
      });
    }

    const data = r.data;
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = parseAiJson(rawText);

    if (!parsed || typeof parsed.headline !== 'string') {
      return res.status(502).json({
        ok: false,
        error: 'invalid_ai_output',
        message: 'AI 요약 형식을 해석하지 못했어요.',
      });
    }

    const summary = {
      headline: String(parsed.headline || '').trim().slice(0, 80),
      features: Array.isArray(parsed.features)
        ? parsed.features.map((f) => String(f || '').trim().slice(0, 90)).filter(Boolean).slice(0, 3)
        : [],
      tip: String(parsed.tip || '').trim().slice(0, 100),
      searchKo: koreanSearchKeyword(parsed.searchKo),
      model: r.model || GEMINI_MODEL,
    };

    setCached(cacheKey, summary);
    res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    res.setHeader('X-YenScan-Cache', 'MISS');
    return res.status(200).json({ ok: true, cached: false, summary });
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return res.status(504).json({
      ok: false,
      error: isTimeout ? 'timeout' : 'fetch_failed',
      message: isTimeout ? 'AI 요약 응답 시간이 초과됐어요.' : 'AI 요약 서버 연결에 실패했어요.',
    });
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }

  const body = readBody(req);
  const mode = String(body.mode || (req.query && req.query.mode) || '').toLowerCase();

  if (mode === 'vision') {
    return handleVision(req, res, body);
  }
  if (mode === 'websearch') {
    return handleWebSearch(req, res, body);
  }
  return handleSummary(req, res, body);
};

// 사진 인식은 이미지 업로드·추론·대체 모델 재시도 시간이 필요해 기본 10초보다 여유를 둔다
module.exports.config = { maxDuration: 45 };

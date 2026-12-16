/* =========================================================
   옌스캔 (YenScan) — Gemini AI 상품 요약 API
   GET /api/summary?barcode=...&name=...&brand=...&quantity=...
   - 무료 티어 보호: Edge CDN 캐시(24h) + 인메모리 캐시(300건) + IP당 분당 12회 제한
   ========================================================= */

const GEMINI_MODEL = 'gemini-flash-lite-latest';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_SIZE = 300;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 12;

// Warm serverless instance용 인메모리 캐시 및 레이트 리밋
const summaryCache = new Map();
const rateBuckets = new Map();

function cleanText(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

function cleanBarcode(val) {
  if (typeof val !== 'string') return '';
  return val.replace(/\D/g, '').slice(0, 14);
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isRateLimited(ip) {
  const now = Date.now();
  // 오래된 버킷 정리
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now - v.start > RATE_WINDOW_MS) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    rateBuckets.set(ip, { start: now, count: 1 });
    return false;
  }
  if (bucket.count >= RATE_LIMIT_MAX) {
    return true;
  }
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

function parseParams(req) {
  const src = req.method === 'POST' && req.body && typeof req.body === 'object'
    ? req.body
    : req.query || {};
  return {
    barcode: cleanBarcode(String(src.barcode || '')),
    name: cleanText(String(src.name || ''), 120),
    jpName: cleanText(String(src.jpName || ''), 120),
    brand: cleanText(String(src.brand || ''), 60),
    quantity: cleanText(String(src.quantity || ''), 40),
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }

  const { barcode, name, jpName, brand, quantity } = parseParams(req);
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
  if (isRateLimited(ip)) {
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
    '{"headline":"무슨 상품인지 1줄 요약(35자 이내)","features":["핵심 특징 1(40자 이내)","핵심 특징 2(40자 이내)"],"tip":"일본 구매·보관·면세·활용 팁 1줄(45자 이내)"}',
  ].join('\n');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);

  try {
    const apiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.25,
            maxOutputTokens: 320,
            responseMimeType: 'application/json',
          },
        }),
      }
    );

    if (!apiRes.ok) {
      const errText = await apiRes.text().catch(() => '');
      return res.status(apiRes.status === 429 ? 429 : 502).json({
        ok: false,
        error: 'upstream_error',
        status: apiRes.status,
        message: apiRes.status === 429
          ? 'AI 무료 호출 한도에 잠시 도달했어요. 잠시 후 다시 시도해 주세요.'
          : 'AI 요약을 불러오지 못했어요.',
        detail: errText.slice(0, 120),
      });
    }

    const data = await apiRes.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {
      const match = rawText.match(/\{[\s\S]*\}/);
      if (match) {
        try { parsed = JSON.parse(match[0]); } catch (__) { parsed = null; }
      }
    }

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
      model: GEMINI_MODEL,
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
  } finally {
    clearTimeout(timer);
  }
};

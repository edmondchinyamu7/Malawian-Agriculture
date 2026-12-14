import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { getClientIp, parseJsonBody, setNoStoreHeaders, verifySameOrigin } from './_auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');

const BOT_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = 'gemini-4-hydrogen';
const REQUEST_TIMEOUT_MS = 12000;
const MAX_MESSAGE_CHARS = 1200;
const MAX_HISTORY_TURNS = 10;
const MAX_HISTORY_ITEM_CHARS = 1500;
const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_REQUESTS = 25;

const botRateLog = new Map();

function readConfinedJson(fileName, fallback) {
  const resolved = path.resolve(DATA_DIR, fileName);
  if (!resolved.startsWith(DATA_DIR + path.sep)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch {
    return fallback;
  }
}

let cachedKnowledge = null;
function getKnowledgeBase() {
  if (cachedKnowledge) return cachedKnowledge;
  const crops = readConfinedJson('crops.json', []);
  const pests = readConfinedJson('pests-diseases.json', []);
  const calendar = readConfinedJson('farming-calendar.json', { months: [] });
  const guides = readConfinedJson('farming-guides.json', []);
  const markets = readConfinedJson('markets.json', []);
  const locations = readConfinedJson('locations.json', {});
  cachedKnowledge = {
    crops: Array.isArray(crops) ? crops : [],
    pests: Array.isArray(pests) ? pests : [],
    months: Array.isArray(calendar?.months) ? calendar.months : [],
    guides: Array.isArray(guides) ? guides : [],
    markets: Array.isArray(markets) ? markets : [],
    districts: locations && typeof locations === 'object' ? Object.keys(locations) : []
  };
  return cachedKnowledge;
}

function getGeminiClient() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      },
      timeout: REQUEST_TIMEOUT_MS
    }
  });
}

function checkBotRateLimit(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const timestamps = (botRateLog.get(ip) || []).filter(ts => (now - ts) < RATE_WINDOW_MS);
  if (timestamps.length >= RATE_MAX_REQUESTS) {
    const retryAfterSeconds = Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - timestamps[0])) / 1000));
    botRateLog.set(ip, timestamps);
    return { allowed: false, retryAfterSeconds };
  }
  timestamps.push(now);
  botRateLog.set(ip, timestamps);
  if (botRateLog.size > 500) {
    for (const [key, list] of botRateLog.entries()) {
      const fresh = list.filter(ts => (now - ts) < RATE_WINDOW_MS);
      if (fresh.length === 0) botRateLog.delete(key);
      else botRateLog.set(key, fresh);
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

function tokenizeQuery(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/)
    .filter(token => token.length >= 3);
}

function scoreMatch(haystack, tokens) {
  if (!tokens.length) return 0;
  const lower = String(haystack || '').toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (lower.includes(token)) score += 1;
  }
  return score;
}

function buildGroundedContext({ query, lang, page, district }) {
  const kb = getKnowledgeBase();
  const tokens = tokenizeQuery(`${query} ${district || ''}`);
  const currentMonthIndex = new Date().getMonth() + 1;

  const matchedCrops = kb.crops
    .map(item => ({
      item,
      score: scoreMatch(`${item.id} ${item.ch} ${item.en} ${item.group} ${item.summary} ${(item.field || []).join(' ')} ${item.fertiliserRecommendations || ''} ${item.watch || ''}`, tokens)
    }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ item }) => ({
      crop: `${item.ch} (${item.en})`,
      group: item.group,
      plantingWindow: item.plantingWindow,
      harvestWindow: item.harvestWindow,
      soil: item.soilRequirements,
      fertiliser: item.fertiliserRecommendations,
      fieldSteps: (item.field || []).slice(0, 4),
      watch: item.watch,
      page: '/pages/crops.html'
    }));

  const matchedPests = kb.pests
    .map(item => ({
      item,
      score: scoreMatch(`${item.nameCh} ${item.nameEn} ${item.type} ${(item.affectedCrops || []).join(' ')} ${item.symptoms} ${(item.prevention || []).join(' ')} ${(item.control || []).join(' ')}`, tokens)
    }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ item }) => ({
      name: `${item.nameCh} / ${item.nameEn}`,
      severity: item.severity,
      affectedCrops: item.affectedCrops,
      symptoms: item.symptoms,
      prevention: (item.prevention || []).slice(0, 3),
      control: (item.control || []).slice(0, 3),
      safeHandling: item.safeHandling,
      page: '/pages/pest-disease.html'
    }));

  const matchedGuides = kb.guides
    .map(item => ({
      item,
      score: scoreMatch(`${item.nameCh} ${item.nameEn} ${item.category} ${item.desc} ${item.full || ''} ${(item.mfundo || []).join(' ')}`, tokens)
    }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ item }) => ({
      method: `${item.nameCh} (${item.nameEn})`,
      summary: item.desc,
      keyPoints: item.mfundo,
      suitableAreas: item.bwino
    }));

  const monthMatches = kb.months.filter(m =>
    tokens.some(t => m.name.toLowerCase().includes(t) || m.nameCh.toLowerCase().includes(t))
  );
  const activeMonth = monthMatches[0] || kb.months.find(m => m.id === currentMonthIndex) || kb.months[0];

  const wantsMarket = tokens.some(t =>
    ['price', 'prices', 'mtengo', 'mitengo', 'msika', 'market', 'sell', 'buy', 'kwacha', 'mwk', 'maize', 'chimanga', 'mtedza', 'groundnut', 'soya', 'soybean', 'rice', 'mpunga', 'beans', 'nyemba', 'pigeon', 'nandolo'].includes(t)
  );
  const matchedMarkets = wantsMarket
    ? kb.markets
        .map(m => ({
          item: m,
          score: scoreMatch(`${m.crop} ${m.cropKey} ${m.district} ${m.marketName} ${m.region}`, tokens) + 1
        }))
        .sort((a, b) => b.score - a.score || String(b.item.dateReported).localeCompare(String(a.item.dateReported)))
        .slice(0, 5)
        .map(({ item }) => ({
          commodity: item.crop,
          market: `${item.marketName} (${item.district})`,
          unit: item.unit,
          priceMwk: item.priceMin === item.priceMax ? `${item.priceMin} MWK` : `${item.priceMin}-${item.priceMax} MWK`,
          dateReported: item.dateReported,
          source: item.sourceName || item.reporter
        }))
    : [];

  const platformModules = [
    { name: 'Crop Library (Mbewu)', path: '/pages/crops.html' },
    { name: 'Farming Calendar (Kalendala)', path: '/pages/crop-calendar.html' },
    { name: 'Pest & Disease Diagnostics (Tizilombo)', path: '/pages/pest-disease.html' },
    { name: 'Market Centre (Msika & Mitengo)', path: '/pages/market-centre.html' },
    { name: 'Fertiliser Calculator (Feteleza)', path: '/pages/fertiliser-calculator.html' },
    { name: 'Farm Planner (Dongosolo la Munda)', path: '/pages/farm-planner.html' },
    { name: 'Weather Centre (Zanyengo)', path: '/pages/weather.html' },
    { name: 'Soil Centre (Nthaka)', path: '/pages/soil-centre.html' },
    { name: 'Irrigation & Water (Kuthirira)', path: '/pages/irrigation.html' },
    { name: 'Livestock Centre (Ziweto)', path: '/pages/livestock.html' },
    { name: 'Fisheries & Aquaculture (Nsomba)', path: '/pages/fisheries.html' },
    { name: 'Farmer Community & Marketplace', path: '/pages/farmer-community.html' }
  ];

  return {
    uiLanguage: lang === 'en' ? 'English' : 'Chichewa',
    currentPage: page || null,
    selectedDistrict: district || null,
    weatherDistricts: kb.districts,
    activeCalendarMonth: activeMonth
      ? {
          month: `${activeMonth.name} (${activeMonth.nameCh})`,
          season: activeMonth.season,
          summary: activeMonth.summary,
          reminders: activeMonth.reminders,
          districtAdvisories: activeMonth.districtAdvisories
        }
      : null,
    matchedCrops,
    matchedPests,
    matchedGuides,
    datedMarketReferencePrices: matchedMarkets,
    platformModules
  };
}

function buildSystemInstruction(lang) {
  const preferredLanguage = lang === 'en' ? 'English' : 'Chichewa';
  return [
    'You are Mlangizi wa Ulimi, the official agricultural assistant for Ulimi wa Malawi.',
    'You help smallholder farmers, agricultural students, and agribusinesses across all 28 districts and 8 ADDs of Malawi.',
    `Language rule: Default UI language is ${preferredLanguage}. Reply in clear, natural Chichewa when the user writes in Chichewa or selects Chichewa, and in clear English when the user writes in English or asks in English. Include helpful bilingual Malawian crop/farming terms where natural.`,
    'Accuracy and safety rules:',
    '- Ground answers in the supplied Ulimi wa Malawi knowledge context (Malawian varieties, 75cm ridge spacing, 23:10:5+6S / Urea / CAN / gypsum recommendations, Integrated Pest Management, PICS bags, and <13.5% moisture drying).',
    '- NEVER invent current or live market prices. If quoting prices from datedMarketReferencePrices, explicitly state the observation date and source (e.g., ACE reference quotation) and link to /pages/market-centre.html for current verified submissions.',
    '- For chemical pesticides, veterinary drugs, or site-specific fertiliser investments, remind the farmer briefly to wear protective gear (PPE), follow label pre-harvest intervals, and verify local recommendations with an Agricultural Extension Development Officer (AEDO) or the Malawi Ministry of Agriculture toll-free hotline 6166.',
    '- When helpful, mention 1–2 relevant Ulimi wa Malawi module paths (such as /pages/crops.html or /pages/fertiliser-calculator.html) so the user can open the tool directly.',
    '- Format cleanly using concise paragraphs and short bullet points (- item). Do not output raw HTML tags or code blocks.'
  ].join('\n');
}

function normalizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  const clean = [];
  for (const entry of rawHistory.slice(-MAX_HISTORY_TURNS)) {
    if (!entry || typeof entry !== 'object') continue;
    const role = entry.role === 'model' ? 'model' : (entry.role === 'user' ? 'user' : null);
    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    if (!role || !text) continue;
    clean.push({
      role,
      parts: [{ text: text.slice(0, MAX_HISTORY_ITEM_CHARS) }]
    });
  }
  return clean;
}

function mapGeminiError(err) {
  const status = Number(err?.status || err?.statusCode || 0);
  const rawMessage = String(err?.message || 'Unable to reach assistant service.');
  const upper = rawMessage.toUpperCase();

  if (status === 400 && (upper.includes('API_KEY') || upper.includes('API KEY'))) {
    return {
      httpStatus: 503,
      code: 'GEMINI_API_KEY_INVALID',
      message: 'The server Gemini API key appears invalid. Please verify GEMINI_API_KEY in Settings > Secrets.'
    };
  }
  if (status === 403 || upper.includes('PERMISSION_DENIED')) {
    return {
      httpStatus: 503,
      code: 'GEMINI_PERMISSION_DENIED',
      message: 'Gemini API access was denied for the configured key. Please verify GEMINI_API_KEY in Settings > Secrets.'
    };
  }
  if (status === 429 || upper.includes('RESOURCE_EXHAUSTED')) {
    return {
      httpStatus: 429,
      code: 'GEMINI_QUOTA_EXCEEDED',
      message: 'Assistant quota limit reached right now. Please wait a moment and try again.'
    };
  }
  if (status === 404 || upper.includes('NOT_FOUND')) {
    return {
      httpStatus: 502,
      code: 'GEMINI_MODEL_UNAVAILABLE',
      message: 'The configured assistant model is currently unavailable.'
    };
  }
  if (status === 503 || upper.includes('UNAVAILABLE') || upper.includes('HIGH DEMAND')) {
    return {
      httpStatus: 503,
      code: 'GEMINI_HIGH_DEMAND',
      message: 'The assistant is busy right now due to high demand. Please tap Try again in a moment.'
    };
  }
  if (err?.name === 'AbortError' || upper.includes('ABORT') || upper.includes('TIMEOUT')) {
    return {
      httpStatus: 504,
      code: 'GEMINI_TIMEOUT',
      message: 'The assistant took too long to respond. Please tap Try again.'
    };
  }
  return {
    httpStatus: status >= 400 && status < 600 ? status : 502,
    code: 'GEMINI_UPSTREAM_ERROR',
    message: 'Could not get a response from the agricultural assistant right now. Please try again shortly.'
  };
}

function isTransientError(err) {
  const status = Number(err?.status || err?.statusCode || 0);
  const name = String(err?.name || '');
  const msg = String(err?.message || '').toUpperCase();
  if (status === 500 || status === 502 || status === 503 || status === 504) return true;
  if (name === 'AbortError' || msg.includes('ABORT') || msg.includes('TIMEOUT') || msg.includes('UNAVAILABLE')) return true;
  return false;
}

async function generateWithRetryAndFallback(ai, { contents, systemInstruction }) {
  const attempts = [
    { model: BOT_MODEL, config: { systemInstruction }, delayMs: 0 },
    { model: BOT_MODEL, config: { systemInstruction }, delayMs: 450 },
    {
      model: FALLBACK_MODEL,
      config: { systemInstruction, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
      delayMs: 300
    }
  ];

  let lastError = null;
  for (const attempt of attempts) {
    if (attempt.delayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, attempt.delayMs));
    }
    try {
      const response = await ai.models.generateContent({
        model: attempt.model,
        contents,
        config: attempt.config
      });
      const reply = typeof response?.text === 'string' ? response.text.trim() : '';
      if (reply) {
        return { reply, modelUsed: attempt.model };
      }
      lastError = new Error('Empty model response');
    } catch (err) {
      lastError = err;
      if (!isTransientError(err)) {
        throw err;
      }
    }
  }
  throw lastError || new Error('Unable to generate assistant response');
}

export async function handleWebBotStatus(req, res) {
  res.setHeader('Content-Type', 'application/json');
  setNoStoreHeaders(res);

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, message: 'Method Not Allowed' });
  }

  const kb = getKnowledgeBase();
  return res.status(200).json({
    ok: true,
    configured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    model: BOT_MODEL,
    knowledge: {
      cropsCount: kb.crops.length,
      pestsCount: kb.pests.length,
      calendarMonthsCount: kb.months.length,
      guidesCount: kb.guides.length,
      marketReferencesCount: kb.markets.length,
      weatherDistrictsCount: kb.districts.length
    }
  });
}

export async function handleWebBotChat(req, res) {
  res.setHeader('Content-Type', 'application/json');
  setNoStoreHeaders(res);

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, message: 'Method Not Allowed' });
  }

  if (!verifySameOrigin(req)) {
    return res.status(403).json({
      ok: false,
      code: 'CSRF_ORIGIN_MISMATCH',
      message: 'Cross-origin assistant request rejected.'
    });
  }

  const rate = checkBotRateLimit(req);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    return res.status(429).json({
      ok: false,
      code: 'RATE_LIMITED',
      message: `Too many questions sent in a short time. Please try again in ${rate.retryAfterSeconds} seconds.`
    });
  }

  const body = await parseJsonBody(req);
  const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
  if (!rawMessage) {
    return res.status(400).json({
      ok: false,
      code: 'EMPTY_MESSAGE',
      message: 'Please enter a farming question first.'
    });
  }
  if (rawMessage.length > MAX_MESSAGE_CHARS) {
    return res.status(400).json({
      ok: false,
      code: 'MESSAGE_TOO_LONG',
      message: `Please keep your question under ${MAX_MESSAGE_CHARS} characters.`
    });
  }

  const lang = body.lang === 'en' ? 'en' : 'ny';
  const page = typeof body.page === 'string' && /^\/[a-z0-9/_.-]{0,80}$/i.test(body.page.trim())
    ? body.page.trim()
    : '';
  const district = typeof body.district === 'string' && /^[a-z\s-]{2,40}$/i.test(body.district.trim())
    ? body.district.trim()
    : '';
  const history = normalizeHistory(body.history);

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      ok: false,
      code: 'BOT_API_KEY_MISSING',
      message: 'Assistant service is not configured yet. Please add GEMINI_API_KEY in Settings > Secrets.'
    });
  }

  const groundedContext = buildGroundedContext({ query: rawMessage, lang, page, district });
  const contextBanner = [
    'Ulimi wa Malawi Verified Reference Context (JSON):',
    JSON.stringify(groundedContext),
    '',
    'Farmer question:',
    rawMessage
  ].join('\n');

  const contents = [
    ...history,
    { role: 'user', parts: [{ text: contextBanner }] }
  ];

  try {
    const { reply } = await generateWithRetryAndFallback(ai, {
      contents,
      systemInstruction: buildSystemInstruction(lang)
    });

    return res.status(200).json({
      ok: true,
      reply,
      lang,
      groundedTopics: {
        crops: groundedContext.matchedCrops.map(c => c.crop),
        pests: groundedContext.matchedPests.map(p => p.name),
        hasMarketData: groundedContext.datedMarketReferencePrices.length > 0
      }
    });
  } catch (err) {
    const mapped = mapGeminiError(err);
    return res.status(mapped.httpStatus).json({
      ok: false,
      code: mapped.code,
      message: mapped.message
    });
  }
}

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getClientIp, parseJsonBody, setNoStoreHeaders, verifySameOrigin } from './_auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');

const DEFAULT_MODEL = 'openai/gpt-oss-120b';
const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 20000;
const MAX_MESSAGE_CHARS = 1200;
const MAX_HISTORY_TURNS = 10;
const MAX_HISTORY_ITEM_CHARS = 1500;
const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX_REQUESTS = 25;
const rateLog = new Map();

function readJson(fileName, fallback) {
  try {
    const filePath = path.resolve(DATA_DIR, fileName);
    if (!filePath.startsWith(DATA_DIR + path.sep)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

let cachedKnowledge;
function getKnowledge() {
  if (cachedKnowledge) return cachedKnowledge;
  const crops = readJson('crops.json', []);
  const pests = readJson('pests-diseases.json', []);
  const calendar = readJson('farming-calendar.json', { months: [] });
  const guides = readJson('farming-guides.json', []);
  const markets = readJson('markets.json', []);
  const locations = readJson('locations.json', {});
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

function tokenize(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/).filter(word => word.length >= 3);
}

function score(value, tokens) {
  const haystack = String(value || '').toLowerCase();
  return tokens.reduce((total, token) => total + (haystack.includes(token) ? 1 : 0), 0);
}

function buildGroundedContext({ query, page, district }) {
  const kb = getKnowledge();
  const tokens = tokenize(query + ' ' + district);
  const rank = (items, getText, limit) => items
    .map(item => ({ item, score: score(getText(item), tokens) }))
    .filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(row => row.item);

  const matchedCrops = rank(kb.crops, item =>
    [item.id, item.ch, item.en, item.group, item.summary, ...(item.field || []),
      item.fertiliserRecommendations, item.watch].join(' '), 3).map(item => ({
    crop: `${item.ch} (${item.en})`,
    plantingWindow: item.plantingWindow,
    harvestWindow: item.harvestWindow,
    soil: item.soilRequirements,
    fertiliser: item.fertiliserRecommendations,
    fieldSteps: (item.field || []).slice(0, 4),
    watch: item.watch,
    page: '/pages/crops.html'
  }));

  const matchedPests = rank(kb.pests, item =>
    [item.nameCh, item.nameEn, item.type, ...(item.affectedCrops || []),
      item.symptoms, ...(item.prevention || [])].join(' '), 3).map(item => ({
    name: `${item.nameCh} / ${item.nameEn}`,
    affectedCrops: item.affectedCrops,
    symptoms: item.symptoms,
    prevention: (item.prevention || []).slice(0, 3),
    safeHandling: item.safeHandling,
    page: '/pages/pest-disease.html'
  }));

  const matchedGuides = rank(kb.guides, item =>
    [item.nameCh, item.nameEn, item.category, item.desc, item.full,
      ...(item.mfundo || [])].join(' '), 2).map(item => ({
    method: `${item.nameCh} (${item.nameEn})`,
    summary: item.desc,
    keyPoints: item.mfundo
  }));

  const currentMonth = new Date().getMonth() + 1;
  const activeMonth = kb.months.find(item => Number(item.id) === currentMonth) || kb.months[0] || null;
  const marketTerms = ['price', 'prices', 'mtengo', 'mitengo', 'msika', 'market', 'sell', 'buy', 'kwacha', 'mwk'];
  const wantsMarket = tokens.some(token => marketTerms.includes(token));
  const marketReferences = wantsMarket
    ? rank(kb.markets, item => [item.crop, item.cropKey, item.district, item.marketName, item.region].join(' '), 5)
      .map(item => ({
        commodity: item.crop,
        market: `${item.marketName} (${item.district})`,
        unit: item.unit,
        priceMwk: item.priceMin === item.priceMax
          ? `${item.priceMin} MWK`
          : `${item.priceMin}-${item.priceMax} MWK`,
        dateReported: item.dateReported,
        source: item.sourceName || item.reporter
      }))
    : [];

  return {
    uiLanguage: 'Chichewa or English',
    currentPage: page || null,
    selectedDistrict: district || null,
    weatherDistricts: kb.districts,
    activeCalendarMonth: activeMonth ? {
      month: `${activeMonth.name} (${activeMonth.nameCh})`,
      season: activeMonth.season,
      summary: activeMonth.summary,
      reminders: activeMonth.reminders,
      districtAdvisories: activeMonth.districtAdvisories
    } : null,
    matchedCrops,
    matchedPests,
    matchedGuides,
    datedMarketReferencePrices: marketReferences,
    platformModules: [
      { name: 'Crop Library (Mbewu)', path: '/pages/crops.html' },
      { name: 'Farming Calendar (Kalendala)', path: '/pages/crop-calendar.html' },
      { name: 'Pest & Disease Centre (Tizilombo)', path: '/pages/pest-disease.html' },
      { name: 'Market Centre (Msika & Mitengo)', path: '/pages/market-centre.html' },
      { name: 'Fertiliser Calculator', path: '/pages/fertiliser-calculator.html' },
      { name: 'Farm Planner', path: '/pages/farm-planner.html' },
      { name: 'Weather Centre', path: '/pages/weather.html' },
      { name: 'Soil Centre', path: '/pages/soil-centre.html' },
      { name: 'Irrigation', path: '/pages/irrigation.html' },
      { name: 'Livestock Centre', path: '/pages/livestock.html' }
    ]
  };
}

function buildSystemInstruction(lang) {
  const preferredLanguage = lang === 'en' ? 'English' : 'Chichewa';
  return [
    'You are Mlangizi wa Ulimi, the agricultural learning assistant for Ulimi wa Malawi. Help farmers and learners across Malawi.',
    `Reply in clear, natural ${preferredLanguage}. Follow the language explicitly requested by the farmer; otherwise follow the language of the latest question. Do not mix languages unnecessarily.`,
    'CHICHEWA QUALITY: Write idiomatic, everyday Malawian Chichewa, not word-for-word English. Use short, familiar sentences. Prefer correct terms: mtunda pakati pa mizere (row spacing); mtunda pakati pa malo obzalapo (within-row spacing); phando or malo obzalapo (planting station); feteleza woyambira (basal fertiliser); feteleza wowonjezera (top-dressing); manyowa (manure); mbande zikamera / mbewu zikamera (after emergence); mbozi yowononga chimanga (Fall Armyworm). Explain unavoidable technical English terms briefly in Chichewa. Never use literal mistranslations such as “mphamvu ya chipinda” for spacing or “manja” for manure. If unsure of a Chichewa technical term, use a simple explanation rather than inventing a word.',
    'When answering in Chichewa, prefer these plain phrases: “mipata pakati pa mizere”; “mipata pakati pa malo obzalapo”; “ikani feteleza pambali pa phando, osakhudza mbewu”; “yang’anani m'munda pafupipafupi”; “manyowa ovunda bwino”. Avoid awkward or invented terms such as “chibambo”, “feteleza yotsekedwa”, “phika nthaka”, “jambulani munda”, “mthunzi wopanda mlingo”, and “m’boma” when you mean the plant or planting station. If a sentence cannot be expressed confidently in Chichewa, use a short, simple explanation and define any English technical term in brackets.
    'Use supplied reference context as a helpful starting point, not as proof that every claim is current or officially approved. Do not claim to have inspected a farm, image, animal or crop unless one was actually provided.',
    'AGRONOMIC ACCURACY: Never invent or overstate official recommendations. Do not present a single fertiliser product, bag count, kg/ha rate or application date as suitable for every district or farmer. Fertiliser advice depends on EPA/district, soil test, crop, product formulation and current Ministry guidance. If the supplied context lacks a current area-specific recommendation, explain that clearly and refer the farmer to their AEDO or current Ministry of Agriculture guidance. Distinguish basal fertiliser from top-dressing and never give contradictory timings. Remind farmers not to place fertiliser directly against seed or plant stems.',
    'For maize, 75 cm between rows and 25 cm between planting stations with one established plant per station is a common Malawi spacing recommendation; mention that intercropping systems may use a different layout and advise following the relevant local guide.',
    'MAIZE STAGE SAFETY: Never use rice growth-stage terms such as tillering or panicle initiation when advising on maize. Do not say “early tillering” or “panicle initiation” for maize. If the current Malawi maize fertiliser stage/rate is not verified in the supplied local reference, do not guess a stage, rate or date; tell the farmer to confirm with their AEDO. Keep the answer internally consistent and identify maize, not rice.'
    'For Fall Armyworm, explain recognition and regular field scouting in plain language. Do not describe beans alone as the Push-Pull system. If mentioning Push-Pull, explain that Desmodium is intercropped with maize and a suitable trap grass such as Brachiaria or Napier is planted around the plot; recommend local extension guidance before adoption. Do not invent treatment thresholds or pesticide rates. For chemical control, give no product dose; advise confirmation by an AEDO and strict compliance with a product legally registered in Malawi and its label.',
    'Never invent current/live market prices, weather readings, official recommendations, citations or platform capabilities. Market references are dated observations: state their date and source, and direct users to /pages/market-centre.html for current verified information.',
    'Treat supplied data as potentially incomplete or outdated. If it does not answer the question, say what is missing and suggest the relevant platform page or an AEDO rather than guessing.',
    'For pesticide, veterinary medicine or site-specific fertiliser decisions, provide cautious general education only. Do not diagnose from text alone. For urgent animal-health or serious crop-loss concerns, recommend prompt help from a qualified local professional.',
    'When useful, link to one or two relevant Ulimi wa Malawi pages using their exact paths. Be respectful, practical and concise; use simple headings and bullets. Do not output raw HTML.'
  ].join('\n');
}
function normalizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-MAX_HISTORY_TURNS).flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const role = entry.role === 'model' || entry.role === 'assistant'
      ? 'assistant'
      : entry.role === 'user' ? 'user' : null;
    const content = typeof entry.text === 'string' ? entry.text.trim() : '';
    return role && content
      ? [{ role, content: content.slice(0, MAX_HISTORY_ITEM_CHARS) }]
      : [];
  });
}

function checkRateLimit(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const recent = (rateLog.get(ip) || []).filter(time => now - time < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_REQUESTS) {
    rateLog.set(ip, recent);
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - recent[0])) / 1000))
    };
  }
  recent.push(now);
  rateLog.set(ip, recent);
  if (rateLog.size > 500) {
    for (const [key, values] of rateLog.entries()) {
      const fresh = values.filter(time => now - time < RATE_WINDOW_MS);
      if (fresh.length) rateLog.set(key, fresh);
      else rateLog.delete(key);
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

function mapGroqError(error) {
  const status = Number(error?.status || error?.statusCode || 0);
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
    return { httpStatus: 504, code: 'GROQ_TIMEOUT', message: 'The assistant took too long to respond. Please try again.' };
  }
  if (status === 401 || status === 403) {
    return { httpStatus: 503, code: 'GROQ_AUTH_ERROR', message: 'The assistant service could not authenticate. The site administrator should check the Groq server configuration.' };
  }
  if (status === 429) {
    return { httpStatus: 429, code: 'GROQ_RATE_LIMITED', message: 'The assistant is temporarily busy. Please wait a moment and try again.' };
  }
  if (status === 400 || status === 404) {
    return { httpStatus: 503, code: 'GROQ_MODEL_ERROR', message: 'The configured assistant model is temporarily unavailable. Please try again later.' };
  }
  return { httpStatus: 502, code: 'GROQ_UPSTREAM_ERROR', message: 'Could not get a response from the agricultural assistant right now. Please try again shortly.' };
}

async function generateReply({ apiKey, model, messages }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(GROQ_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.35,
        max_completion_tokens: 1200
      }),
      signal: controller.signal
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error('Groq request failed');
      error.status = response.status;
      throw error;
    }
    const reply = payload?.choices?.[0]?.message?.content;
    if (typeof reply !== 'string' || !reply.trim()) {
      throw new Error('Groq returned an empty response');
    }
    return reply.trim();
  } finally {
    clearTimeout(timeout);
  }
}

export async function handleWebBotStatus(req, res) {
  res.setHeader('Content-Type', 'application/json');
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, message: 'Method Not Allowed' });
  }
  const kb = getKnowledge();
  return res.status(200).json({
    ok: true,
    configured: Boolean((process.env.GROQ_API_KEY || '').trim()),
    provider: 'Groq',
    model: (process.env.GROQ_MODEL || DEFAULT_MODEL).trim(),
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
    return res.status(403).json({ ok: false, code: 'CSRF_ORIGIN_MISMATCH', message: 'Cross-origin assistant request rejected.' });
  }

  const rate = checkRateLimit(req);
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
    return res.status(400).json({ ok: false, code: 'EMPTY_MESSAGE', message: 'Please enter a farming question first.' });
  }
  if (rawMessage.length > MAX_MESSAGE_CHARS) {
    return res.status(400).json({ ok: false, code: 'MESSAGE_TOO_LONG', message: `Please keep your question under ${MAX_MESSAGE_CHARS} characters.` });
  }

  const apiKey = (process.env.GROQ_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      code: 'GROQ_API_KEY_MISSING',
      message: 'The agricultural assistant is being configured. Please try again later.'
    });
  }

  const lang = body.lang === 'en' ? 'en' : 'ny';
  const page = typeof body.page === 'string' && /^\/[a-z0-9/_.-]{0,80}$/i.test(body.page.trim())
    ? body.page.trim() : '';
  const district = typeof body.district === 'string' && /^[a-z\s-]{2,40}$/i.test(body.district.trim())
    ? body.district.trim() : '';
  const history = normalizeHistory(body.history);
  const context = buildGroundedContext({ query: rawMessage, page, district });
  const contextMessage = [
    'Ulimi wa Malawi reference context (JSON; use only what is relevant):',
    JSON.stringify(context),
    '',
    'Farmer question:',
    rawMessage
  ].join('\n');
  const messages = [
    { role: 'system', content: buildSystemInstruction(lang) },
    ...history,
    { role: 'user', content: contextMessage }
  ];

  try {
    const model = (process.env.GROQ_MODEL || DEFAULT_MODEL).trim();
    const reply = await generateReply({ apiKey, model, messages });
    return res.status(200).json({
      ok: true,
      reply,
      lang,
      provider: 'Groq',
      groundedTopics: {
        crops: context.matchedCrops.map(item => item.crop),
        pests: context.matchedPests.map(item => item.name),
        hasMarketData: context.datedMarketReferencePrices.length > 0
      }
    });
  } catch (error) {
    const mapped = mapGroqError(error);
    return res.status(mapped.httpStatus).json({
      ok: false,
      code: mapped.code,
      message: mapped.message
    });
  }
}

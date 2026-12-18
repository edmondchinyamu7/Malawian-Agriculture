/**
 * Ulimi wa Malawi | Agricultural Web Assistant ("Mlangizi wa Ulimi")
 * Renders either the site-wide floating drawer on public pages or the
 * full-page workspace on /pages/assistant.html.
 */

const SESSION_HISTORY_KEY = 'ulimi_web_bot_history_v1';
const SESSION_DISTRICT_KEY = 'ulimi_web_bot_district_v1';
const MAX_STORED_TURNS = 16;

const DISTRICTS = [
  'Lilongwe',
  'Blantyre',
  'Mzuzu',
  'Zomba',
  'Kasungu',
  'Mangochi',
  'Salima',
  'Dedza',
  'Karonga',
  'Nsanje',
  'Chitipa',
  'Balaka'
];

const COPY = {
  ny: {
    launcherLabel: 'Funsani Mlangizi',
    launcherAria: 'Tsegulani mlangizi wa ulimi wa pa webusaiti',
    title: 'Mlangizi wa Ulimi',
    subtitle: 'Mbewu, tizilombo, feteleza & msika',
    districtLabel: 'Boma:',
    allDistricts: 'Maboma onse',
    expandLabel: 'Tsamba lathunthu',
    clearLabel: 'Chatsopano',
    closeLabel: 'Tsekani',
    placeholder: 'Lembani funso lanu la ulimi…',
    sendLabel: 'Tumiza',
    sendingLabel: 'Kutumiza…',
    thinkingText: 'Ndikupeza malangizo oyenera…',
    retryLabel: 'Yesaninso',
    disclaimer: 'Uphungu wothandiza kuphunzira; tsimikizirani zisankho zazikulu ndi AEDO kapena foni 6166.',
    welcome: 'Moni mlimi! Ndine **Mlangizi wa Ulimi**. Ndingakuthandizeni pa mbewu za m\'Malawi, kalendala ya ulimi, tizilombo ndi matenda, feteleza, komanso zokolola. Muli ndi funso lotani lero?'
  },
  en: {
    launcherLabel: 'Ask Farm Bot',
    launcherAria: 'Open Ulimi wa Malawi agricultural web assistant',
    title: 'Ulimi Farm Assistant',
    subtitle: 'Crops, pests, fertiliser & markets',
    districtLabel: 'District:',
    allDistricts: 'All districts',
    expandLabel: 'Open full page',
    clearLabel: 'New chat',
    closeLabel: 'Close',
    placeholder: 'Ask a farming question…',
    sendLabel: 'Send',
    sendingLabel: 'Sending…',
    thinkingText: 'Checking Malawi farming guidance…',
    retryLabel: 'Try again',
    disclaimer: 'Educational guidance; confirm critical decisions with your local AEDO or hotline 6166.',
    welcome: 'Moni farmer! I am **Mlangizi wa Ulimi**, the Ulimi wa Malawi web assistant. Ask me about Malawi crops, planting windows, Fall Armyworm and crop diseases, fertiliser rates, storage, or market centres.'
  }
};

function getLang() {
  try {
    return localStorage.getItem('ulimi_lang') === 'en' ? 'en' : 'ny';
  } catch {
    return 'ny';
  }
}

function getDict() {
  return COPY[getLang()] || COPY.ny;
}

function getCurrentPath() {
  return window.location.pathname || '/';
}

function isInPagesDir() {
  return /\/pages\//i.test(getCurrentPath());
}

function resolvePageHref(rootRelativePath) {
  const clean = String(rootRelativePath || '').replace(/^\/+/, '');
  if (!clean) return '#';
  return isInPagesDir() ? `../${clean}` : clean;
}

function ensureStylesheetLoaded() {
  if (document.querySelector('link[data-ulimi-bot-css="true"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../css/bot.css?v=20261214-2', import.meta.url).href;
  link.setAttribute('data-ulimi-bot-css', 'true');
  document.head.appendChild(link);
}

function getContextStarters() {
  const lang = getLang();
  const path = getCurrentPath().toLowerCase();

  if (path.includes('pest-disease')) {
    return lang === 'en'
      ? [
          { label: 'Fall Armyworm control', prompt: 'How do I identify and safely control Fall Armyworm in maize?' },
          { label: 'Groundnut Rosette signs', prompt: 'What causes Groundnut Rosette disease and how can I prevent it?' },
          { label: 'Tomato blight care', prompt: 'How do I manage blight on tomatoes safely?' }
        ]
      : [
          { label: 'Kuthana ndi Mbozi ya Nkhondo', prompt: 'Ndingazindikire ndi kuthana bwanji ndi mbozi ya Fall Armyworm m\'chimanga?' },
          { label: 'Chikasu cha mtedza', prompt: 'Nchiyani chimayambitsa chikasu cha mtedza ndipo tingachipewe bwanji?' },
          { label: 'Chiwawu cha tomato', prompt: 'Ndingateteze bwanji tomato wanga ku chiwawu?' }
        ];
  }

  if (path.includes('market-centre') || path.includes('marketplace')) {
    return lang === 'en'
      ? [
          { label: 'Reference crop prices', prompt: 'What are the latest dated ACE reference prices for groundnuts and soya?' },
          { label: 'Safe maize storage', prompt: 'How should I dry and store maize to get better market prices?' },
          { label: 'Where to check market prices', prompt: 'How can I compare prices across Malawi districts on this platform?' }
        ]
      : [
          { label: 'Mitengo yotsimikizidwa pamsika', prompt: 'Mitengo ya mtedza ndi soya pa mareferensi a ACE ili bwanji?' },
          { label: 'Kusunga chimanga bwino', prompt: 'Ndiyanike ndi kusunga bwanji chimanga kuti chisaonongeke ndi nankafumbwe?' },
          { label: 'Kuyerekeza misika', prompt: 'Ndingayerekeze bwanji mitengo m\'maboma osiyanasiyana pa webusaitiyi?' }
        ];
  }

  if (path.includes('fertiliser') || path.includes('soil')) {
    return lang === 'en'
      ? [
          { label: 'Maize fertiliser rates', prompt: 'How much 23:10:5+6S and Urea per hectare does maize need in Malawi?' },
          { label: 'Making Mbeya manure', prompt: 'How do I make compost and Mbeya organic manure to reduce fertiliser costs?' },
          { label: 'Groundnut gypsum', prompt: 'Why do groundnuts need gypsum instead of Urea?' }
        ]
      : [
          { label: 'Feteleza wa chimanga', prompt: 'Chimanga chimafuna feteleza wochuluka bwanji wa 23:10:5+6S ndi Urea pa hekitala?' },
          { label: 'Kupanga manyowa a Mbeya', prompt: 'Ndingapange bwanji manyowa a kompositi kapena Mbeya kuti ndichepetse kugula feteleza?' },
          { label: 'Jipusamu pa mtedza', prompt: 'Chifukwa chiyani mtedza umafuna gypsum osati Urea?' }
        ];
  }

  return lang === 'en'
    ? [
        { label: 'Maize planting & spacing', prompt: 'What is the recommended ridge spacing and planting guide for maize in Malawi?' },
        { label: 'Current month tasks', prompt: 'What farming activities should I prioritise this month in Malawi?' },
        { label: 'Fall Armyworm safety', prompt: 'How do I control Fall Armyworm early without harming beneficial insects?' },
        { label: 'Storage & moisture limit', prompt: 'What moisture level prevents aflatoxin and weevils in maize and groundnuts?' }
      ]
    : [
        { label: 'Kubzala chimanga m\'mizere', prompt: 'Mipata yoyenera yobzala chimanga pa mizere ya 75cm ndi yotani ku Malawi?' },
        { label: 'Ntchito za mwezi uno', prompt: 'Ndi ntchito ziti za m\'munda zomwe ndiyenera kusamalira mwezi uno ku Malawi?' },
        { label: 'Mbozi ya Fall Armyworm', prompt: 'Ndingateteze bwanji chimanga ku mbozi ya Nkhondo (Fall Armyworm) mwachangu?' },
        { label: 'Kusunga zokolola bwino', prompt: 'Ndiyanike bwanji mtedza ndi chimanga kuti ndipewe nkhungu ya aflatoxin?' }
      ];
}

function loadHistory() {
  try {
    const raw = sessionStorage.getItem(SESSION_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(item => item && (item.role === 'user' || item.role === 'model') && typeof item.text === 'string')
      .slice(-MAX_STORED_TURNS);
  } catch {
    return [];
  }
}

function saveHistory(items) {
  try {
    sessionStorage.setItem(SESSION_HISTORY_KEY, JSON.stringify(items.slice(-MAX_STORED_TURNS)));
  } catch {
    // Ignore storage quota errors
  }
}

function loadDistrict() {
  try {
    const val = sessionStorage.getItem(SESSION_DISTRICT_KEY) || '';
    return DISTRICTS.includes(val) ? val : '';
  } catch {
    return '';
  }
}

function saveDistrict(val) {
  try {
    if (DISTRICTS.includes(val)) sessionStorage.setItem(SESSION_DISTRICT_KEY, val);
    else sessionStorage.removeItem(SESSION_DISTRICT_KEY);
  } catch {
    // Ignore
  }
}

/**
 * Safely renders inline bold (**text**) and internal /pages/*.html links without innerHTML.
 */
function appendFormattedInline(parentEl, text) {
  const pattern = /(\*\*[^*]+\*\*|\/pages\/[a-z0-9-]+\.html|\/(?:index|modules)\.html)/gi;
  let lastIndex = 0;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parentEl.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parentEl.appendChild(strong);
    } else if (/^\/(?:pages\/[a-z0-9-]+\.html|index\.html|modules\.html)$/i.test(token)) {
      const link = document.createElement('a');
      link.className = 'ulimi-bot-inline-link';
      link.href = resolvePageHref(token);
      link.textContent = token;
      parentEl.appendChild(link);
    } else {
      parentEl.appendChild(document.createTextNode(token));
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    parentEl.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

/**
 * Safely parses simple paragraphs and bullet/numbered lists into DOM nodes.
 */
function renderSafeMessageBody(container, rawText) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
  let activeList = null;
  let activeListType = null;

  const flushList = () => {
    if (activeList) {
      container.appendChild(activeList);
      activeList = null;
      activeListType = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }

    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    const numberedMatch = line.match(/^\d+[.)]\s+(.+)$/);

    if (bulletMatch) {
      if (activeListType !== 'ul') {
        flushList();
        activeList = document.createElement('ul');
        activeListType = 'ul';
      }
      const li = document.createElement('li');
      appendFormattedInline(li, bulletMatch[1]);
      activeList.appendChild(li);
      continue;
    }

    if (numberedMatch) {
      if (activeListType !== 'ol') {
        flushList();
        activeList = document.createElement('ol');
        activeListType = 'ol';
      }
      const li = document.createElement('li');
      appendFormattedInline(li, numberedMatch[1]);
      activeList.appendChild(li);
      continue;
    }

    flushList();
    const p = document.createElement('p');
    appendFormattedInline(p, line);
    container.appendChild(p);
  }

  flushList();
}

function createLeafSvg(size = 18) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p1.setAttribute('d', 'M12 22v-8');
  const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p2.setAttribute('d', 'M12 14C6 14 3 10 3 4c6 0 9 3 9 10Z');
  const p3 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p3.setAttribute('d', 'M12 17c0-5 3-8 9-8 0 5-3 8-9 8Z');
  svg.append(p1, p2, p3);
  return svg;
}

class UlimiBotController {
  constructor(elements) {
    this.els = elements;
    this.history = loadHistory();
    this.isSending = false;
    this.lastFailedPrompt = '';
    this.bindEvents();
    this.applyLanguageStrings();
    this.renderMessages();
  }

  bindEvents() {
    const { form, input, clearBtn, districtSelect } = this.els;

    if (districtSelect) {
      districtSelect.value = loadDistrict();
      districtSelect.addEventListener('change', () => {
        saveDistrict(districtSelect.value);
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        this.history = [];
        this.lastFailedPrompt = '';
        saveHistory([]);
        this.renderMessages();
        input?.focus();
      });
    }

    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          form?.requestSubmit();
        }
      });
      input.addEventListener('input', () => {
        input.style.height = 'auto';
        input.style.height = `${Math.min(112, input.scrollHeight)}px`;
      });
    }

    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = (input?.value || '').trim();
        if (!text || this.isSending) return;
        if (input) {
          input.value = '';
          input.style.height = 'auto';
        }
        this.sendMessage(text);
      });
    }

    window.addEventListener('languageChanged', () => {
      this.applyLanguageStrings();
      this.renderMessages();
    });
  }

  applyLanguageStrings() {
    const dict = getDict();
    const {
      launcherLabelEl,
      launcherBtn,
      titleEl,
      subtitleEl,
      districtLabelEl,
      districtSelect,
      expandLink,
      clearBtn,
      closeBtn,
      input,
      sendBtn,
      footnoteEl
    } = this.els;

    if (launcherLabelEl) launcherLabelEl.textContent = dict.launcherLabel;
    if (launcherBtn) launcherBtn.setAttribute('aria-label', dict.launcherAria);
    if (titleEl) titleEl.textContent = dict.title;
    if (subtitleEl) subtitleEl.textContent = dict.subtitle;
    if (districtLabelEl) districtLabelEl.textContent = dict.districtLabel;
    if (districtSelect && districtSelect.options.length > 0) {
      districtSelect.options[0].textContent = dict.allDistricts;
    }
    if (expandLink) {
      expandLink.title = dict.expandLabel;
      expandLink.setAttribute('aria-label', dict.expandLabel);
    }
    if (clearBtn) clearBtn.textContent = dict.clearLabel;
    if (closeBtn) closeBtn.setAttribute('aria-label', dict.closeLabel);
    if (input) input.placeholder = dict.placeholder;
    if (sendBtn && !this.isSending) sendBtn.textContent = dict.sendLabel;
    if (footnoteEl) footnoteEl.textContent = dict.disclaimer;

    this.renderStarters();
  }

  renderStarters() {
    const { startersEl } = this.els;
    if (!startersEl) return;
    startersEl.replaceChildren();
    const starters = getContextStarters();
    for (const item of starters) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ulimi-bot-starter-btn';
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        if (!this.isSending) {
          this.sendMessage(item.prompt);
        }
      });
      startersEl.appendChild(btn);
    }
  }

  renderMessages({ errorText = '' } = {}) {
    const { messagesEl, startersEl } = this.els;
    if (!messagesEl) return;
    const dict = getDict();
    messagesEl.replaceChildren();

    // Welcome bubble
    const welcomeWrap = document.createElement('div');
    welcomeWrap.className = 'ulimi-bot-msg ulimi-bot-msg-model';
    const welcomeBubble = document.createElement('div');
    welcomeBubble.className = 'ulimi-bot-bubble';
    renderSafeMessageBody(welcomeBubble, dict.welcome);
    welcomeWrap.appendChild(welcomeBubble);
    messagesEl.appendChild(welcomeWrap);

    // Show starter suggestions cleanly inside the scroll pane only before the first message
    if (startersEl) {
      const hasMessages = this.history.length > 0 || this.isSending;
      startersEl.hidden = hasMessages;
      if (!hasMessages && startersEl.parentElement !== messagesEl) {
        messagesEl.appendChild(startersEl);
      } else if (!hasMessages) {
        messagesEl.appendChild(startersEl);
      }
    }

    for (const entry of this.history) {
      const wrap = document.createElement('div');
      wrap.className = `ulimi-bot-msg ${entry.role === 'user' ? 'ulimi-bot-msg-user' : 'ulimi-bot-msg-model'}`;
      const bubble = document.createElement('div');
      bubble.className = 'ulimi-bot-bubble';
      if (entry.role === 'user') {
        bubble.textContent = entry.text;
      } else {
        renderSafeMessageBody(bubble, entry.text);
      }
      wrap.appendChild(bubble);
      messagesEl.appendChild(wrap);
    }

    if (this.isSending) {
      const pendingWrap = document.createElement('div');
      pendingWrap.className = 'ulimi-bot-msg ulimi-bot-msg-model';
      const pendingBubble = document.createElement('div');
      pendingBubble.className = 'ulimi-bot-bubble';
      pendingBubble.textContent = dict.thinkingText;
      pendingWrap.appendChild(pendingBubble);
      messagesEl.appendChild(pendingWrap);
    }

    if (errorText) {
      const errWrap = document.createElement('div');
      errWrap.className = 'ulimi-bot-msg ulimi-bot-msg-model ulimi-bot-msg-error';
      const errBubble = document.createElement('div');
      errBubble.className = 'ulimi-bot-bubble';
      const errMsg = document.createElement('p');
      errMsg.textContent = errorText;
      errBubble.appendChild(errMsg);

      if (this.lastFailedPrompt) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'ulimi-bot-retry-btn';
        retryBtn.textContent = dict.retryLabel;
        const promptToRetry = this.lastFailedPrompt;
        retryBtn.addEventListener('click', () => {
          if (!this.isSending) this.sendMessage(promptToRetry, { isRetry: true });
        });
        errBubble.appendChild(retryBtn);
      }
      errWrap.appendChild(errBubble);
      messagesEl.appendChild(errWrap);
    }

    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  async sendMessage(text, { isRetry = false } = {}) {
    const clean = String(text || '').trim();
    if (!clean || this.isSending) return;

    const dict = getDict();
    let historyToSend = [...this.history];

    if (isRetry) {
      while (historyToSend.length > 0 && historyToSend[historyToSend.length - 1].role === 'user') {
        historyToSend.pop();
      }
      if (this.history.length === 0 || this.history[this.history.length - 1].text !== clean) {
        this.history.push({ role: 'user', text: clean });
      }
    } else {
      this.history.push({ role: 'user', text: clean });
    }

    this.lastFailedPrompt = '';
    this.isSending = true;
    if (this.els.sendBtn) {
      this.els.sendBtn.disabled = true;
      this.els.sendBtn.textContent = dict.sendingLabel;
    }
    this.renderMessages();

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 23000) : null;

    try {
      const response = await fetch('/api/bot', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch'
        },
        signal: controller ? controller.signal : undefined,
        body: JSON.stringify({
          message: clean,
          lang: getLang(),
          page: getCurrentPath(),
          district: this.els.districtSelect ? this.els.districtSelect.value : loadDistrict(),
          history: historyToSend.slice(-10)
        })
      });

      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok || typeof payload.reply !== 'string') {
        const errMessage = payload?.message || `Request failed (${response.status}).`;
        this.lastFailedPrompt = clean;
        this.isSending = false;
        if (this.els.sendBtn) {
          this.els.sendBtn.disabled = false;
          this.els.sendBtn.textContent = dict.sendLabel;
        }
        this.renderMessages({ errorText: errMessage });
        return;
      }

      this.history.push({ role: 'model', text: payload.reply });
      saveHistory(this.history);
      this.isSending = false;
      if (this.els.sendBtn) {
        this.els.sendBtn.disabled = false;
        this.els.sendBtn.textContent = dict.sendLabel;
      }
      this.renderMessages();
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      this.lastFailedPrompt = clean;
      this.isSending = false;
      if (this.els.sendBtn) {
        this.els.sendBtn.disabled = false;
        this.els.sendBtn.textContent = dict.sendLabel;
      }
      this.renderMessages({
        errorText: isTimeout
          ? (getLang() === 'en'
              ? 'The assistant took too long to answer. Please tap Try again.'
              : 'Mlangizi watenga nthawi yayitali kuyankha. Dinani Yesaninso.')
          : (getLang() === 'en'
              ? 'Network error reaching the agricultural assistant. Check your connection and try again.'
              : 'Kulephera kulumikizana ndi mlangizi wa ulimi. Onani intaneti yanu ndipo yesaninso.')
      });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }
}

function buildDistrictSelect() {
  const select = document.createElement('select');
  select.className = 'ulimi-bot-district-select';
  select.setAttribute('aria-label', 'Select district');
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = getDict().allDistricts;
  select.appendChild(allOpt);
  for (const d of DISTRICTS) {
    const opt = document.createElement('option');
    opt.value = d;
    opt.textContent = d;
    select.appendChild(opt);
  }
  return select;
}

export function initFloatingWebBot() {
  if (typeof document === 'undefined') return null;
  const path = getCurrentPath().toLowerCase();
  if (/^\/?(?:pages\/)?admin/i.test(path) || document.querySelector('.admin-shell')) {
    return null;
  }
  if (path.includes('assistant.html') || document.getElementById('assistantWorkspace')) {
    return null;
  }
  if (document.getElementById('ulimiBotLauncher')) {
    return null;
  }

  ensureStylesheetLoaded();

  const launcherBtn = document.createElement('button');
  launcherBtn.id = 'ulimiBotLauncher';
  launcherBtn.type = 'button';
  launcherBtn.className = 'ulimi-bot-launcher';
  launcherBtn.setAttribute('aria-expanded', 'false');
  launcherBtn.setAttribute('aria-controls', 'ulimiBotDrawer');

  const launcherIcon = document.createElement('span');
  launcherIcon.className = 'ulimi-bot-launcher-icon';
  launcherIcon.appendChild(createLeafSvg(17));
  const launcherLabelEl = document.createElement('span');
  launcherBtn.append(launcherIcon, launcherLabelEl);

  const drawer = document.createElement('section');
  drawer.id = 'ulimiBotDrawer';
  drawer.className = 'ulimi-bot-drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'false');
  drawer.setAttribute('aria-labelledby', 'ulimiBotTitle');
  drawer.hidden = true;

  const head = document.createElement('header');
  head.className = 'ulimi-bot-head';

  const headInfo = document.createElement('div');
  headInfo.className = 'ulimi-bot-head-info';
  const avatar = document.createElement('div');
  avatar.className = 'ulimi-bot-avatar';
  avatar.appendChild(createLeafSvg(20));

  const titleWrap = document.createElement('div');
  titleWrap.className = 'ulimi-bot-title-wrap';
  const titleEl = document.createElement('h2');
  titleEl.id = 'ulimiBotTitle';
  titleEl.className = 'ulimi-bot-head-title';
  const subtitleEl = document.createElement('p');
  subtitleEl.className = 'ulimi-bot-head-sub';
  titleWrap.append(titleEl, subtitleEl);
  headInfo.append(avatar, titleWrap);

  const headActions = document.createElement('div');
  headActions.className = 'ulimi-bot-head-actions';

  const expandLink = document.createElement('a');
  expandLink.className = 'ulimi-bot-icon-btn';
  expandLink.href = resolvePageHref('pages/assistant.html');
  expandLink.textContent = '↗';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ulimi-bot-icon-btn';
  closeBtn.textContent = '×';

  headActions.append(expandLink, closeBtn);
  head.append(headInfo, headActions);

  const contextBar = document.createElement('div');
  contextBar.className = 'ulimi-bot-context-bar';
  const districtLabelWrap = document.createElement('label');
  districtLabelWrap.className = 'ulimi-bot-district-wrap';
  const districtLabelEl = document.createElement('span');
  const districtSelect = buildDistrictSelect();
  districtLabelWrap.append(districtLabelEl, districtSelect);

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'ulimi-bot-clear-btn';

  contextBar.append(districtLabelWrap, clearBtn);

  const messagesEl = document.createElement('div');
  messagesEl.className = 'ulimi-bot-messages';
  messagesEl.setAttribute('aria-live', 'polite');

  const startersEl = document.createElement('div');
  startersEl.className = 'ulimi-bot-starters';
  messagesEl.appendChild(startersEl);

  const form = document.createElement('form');
  form.className = 'ulimi-bot-composer';

  const input = document.createElement('textarea');
  input.className = 'ulimi-bot-input';
  input.rows = 1;
  input.maxLength = 1200;

  const sendBtn = document.createElement('button');
  sendBtn.type = 'submit';
  sendBtn.className = 'ulimi-bot-send-btn';

  form.append(input, sendBtn);

  const footnoteEl = document.createElement('div');
  footnoteEl.className = 'ulimi-bot-footnote';

  drawer.append(head, contextBar, messagesEl, form, footnoteEl);
  document.body.append(launcherBtn, drawer);

  const setOpen = (open) => {
    drawer.hidden = !open;
    launcherBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
      input.focus();
    } else {
      launcherBtn.focus();
    }
  };

  launcherBtn.addEventListener('click', () => setOpen(true));
  closeBtn.addEventListener('click', () => setOpen(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !drawer.hidden) {
      setOpen(false);
    }
  });

  return new UlimiBotController({
    launcherBtn,
    launcherLabelEl,
    titleEl,
    subtitleEl,
    districtLabelEl,
    districtSelect,
    expandLink,
    clearBtn,
    closeBtn,
    messagesEl,
    startersEl,
    form,
    input,
    sendBtn,
    footnoteEl
  });
}

export function initBotWorkspace(containerId = 'assistantWorkspace') {
  const root = document.getElementById(containerId);
  if (!root) return null;
  ensureStylesheetLoaded();

  const titleEl = document.getElementById('assistantTitle');
  const subtitleEl = document.getElementById('assistantSubtitle');
  const districtLabelEl = document.getElementById('assistantDistrictLabel');
  const districtSelect = document.getElementById('assistantDistrictSelect');
  const clearBtn = document.getElementById('assistantClearBtn');
  const messagesEl = document.getElementById('assistantMessages');
  const startersEl = document.getElementById('assistantStarters');
  const form = document.getElementById('assistantForm');
  const input = document.getElementById('assistantInput');
  const sendBtn = document.getElementById('assistantSendBtn');
  const footnoteEl = document.getElementById('assistantFootnote');

  const controller = new UlimiBotController({
    titleEl,
    subtitleEl,
    districtLabelEl,
    districtSelect,
    clearBtn,
    messagesEl,
    startersEl,
    form,
    input,
    sendBtn,
    footnoteEl
  });

  document.querySelectorAll('[data-bot-prompt]').forEach(btn => {
    btn.addEventListener('click', () => {
      const prompt = btn.getAttribute('data-bot-prompt') || '';
      if (prompt) controller.sendMessage(prompt);
    });
  });

  return controller;
}

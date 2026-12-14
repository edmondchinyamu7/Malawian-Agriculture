/**
 * Ulimi wa Malawi | Farmer Memberships & Subscriptions Engine
 * Connects with Supabase, auth session, mobile money payments & bilingual i18n.
 * Preserves all 4 existing plans, pricing, benefits, and payment methods.
 */

import { supabase, getAccount } from './auth.js';
import { getIconSvg } from './icons.js';
import { hasAdminPreviewAccess } from './admin-preview.js';

function esc(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// Plan configurations & bilingual content (Preserved verbatim prices & benefits)
const DEFAULT_PLANS = [
  {
    id: 'free',
    name: 'Free Farmer',
    name_ny: 'Mlimi Waulere',
    kicker: 'Kwaulere Nthawi Yonse',
    kicker_en: 'Free Forever',
    monthly_price: 0,
    yearly_price: 0,
    description: 'Maphunziro ndi chidziwitso chofunikira chaulimi popanda kulipira chilichonse.',
    description_en: 'Essential agricultural knowledge and standard guides at no cost.',
    features_ny: [
      'Mbewu za m\'Malawi (Laibulale ya mbewu 16+)',
      'Kalendala yoyambira ulimi wa nyengo',
      'Nkhani za ulimi ndi zanyengo zatsiku ndi tsiku',
      'Malangizo oyambirira a m\'munda'
    ],
    features_en: [
      'Crop library profiles (16+ Malawian varieties)',
      'Basic seasonal farming calendar',
      'Daily agricultural news & weather updates',
      'Standard practical field guides'
    ],
    ads_enabled: true,
    featured: false
  },
  {
    id: 'standard',
    name: 'Standard Farmer',
    name_ny: 'Mlimi Wodziwika',
    kicker: 'Kulima Mwanzeru',
    kicker_en: 'Practical Farmer',
    monthly_price: 2000,
    yearly_price: 20000,
    yearly_original: 24000,
    description: 'Maupangiri ochulukirapo, zosungira zolemba ndi kalendala yatsatanetsatane.',
    description_en: 'More practical guides, saved field bookmarks and detailed farming calendars.',
    features_ny: [
      'Zonse zopezeka pa Mlimi Waulere',
      'Kalendala ya ulimi yatsatanetsatane ya mwezi ndi mwezi',
      'Maupangiri apadera amadera ndi nthaka za m\'Malawi',
      'Kusunga zolemba za munda ndi zithunzi zothandiza',
      'Chidziwitso cha matenda a mbewu ndi chithandizo'
    ],
    features_en: [
      'Everything included in Free Farmer',
      'Detailed monthly interactive crop calendars',
      'Regional zoning and climate recommendations',
      'Saved farming notes and offline bookmarks',
      'Visual pest and disease diagnostic guide'
    ],
    ads_enabled: true,
    featured: false
  },
  {
    id: 'professional',
    name: 'Professional Farmer',
    name_ny: 'Mlimi Waluso',
    kicker: 'Yotchuka Kwambiri',
    kicker_en: 'Most Popular',
    monthly_price: 5000,
    yearly_price: 50000,
    yearly_original: 60000,
    description: 'Zipangizo zamakono zowerengera bajeti ya ulimi ndi maphunziro apamwamba.',
    description_en: 'Precision calculators, complete farm budgeting and advanced learning resources.',
    features_ny: [
      'Zonse zopezeka pa Mlimi Wodziwika',
      'Chiwerengero chenicheni cha feteleza (Basal & Top dressing)',
      'Dongosolo lonse la ndalama ndi bajeti ya ulimi (Farm Planner)',
      'Maupangiri ndi mabuku a PDF oti mutsitse pa foni',
      'Maphunziro apamwamba a ulimi wopindulitsa (Learning Centre)',
      '100% Yopanda zotsatsa zilizonse'
    ],
    features_en: [
      'Everything included in Standard Farmer',
      'Precision fertiliser rate calculator (Basal & Top)',
      'Comprehensive farm planning & budget tool',
      'Downloadable PDF field guides for offline use',
      'Full access to all Learning Centre modules',
      '100% Guaranteed advertisement-free experience'
    ],
    ads_enabled: false,
    featured: true
  },
  {
    id: 'agribusiness',
    name: 'Agribusiness Premium',
    name_ny: 'Mabizinesi Azaulimi',
    kicker: 'Bizinesi Yaulimi',
    kicker_en: 'Commercial Enterprise',
    monthly_price: 10000,
    yearly_price: 100000,
    yearly_original: 120000,
    description: 'Chidziwitso cha misika yapamwamba, mitengo yogulitsira ndi zida za mabizinesi.',
    description_en: 'Commercial agri-business tools, real-time market intelligence and bulk trade.',
    features_ny: [
      'Zonse zopezeka pa Mlimi Waluso',
      'Chidziwitso cha mitengo yovomerezeka ya misika ya m\'Malawi',
      'Mwayi wolumikizana ndi ogula katundu wambiri pamsika',
      'Mapulani ndi zowerengera za makampani azaulimi',
      'Thandizo loyambirira kuchokera kwa akatswiri a Ulimi wa Malawi',
      'Kusamalira mbiri ya gulu kapena mgwirizano wa alimi'
    ],
    features_en: [
      'Everything included in Professional Farmer',
      'Verified agricultural commodity prices & market trends',
      'Priority buyer network & wholesale marketplace access',
      'Commercial agribusiness financial modeling templates',
      'Direct priority technical support from agronomists',
      'Cooperative & multi-farm profile management'
    ],
    ads_enabled: false,
    featured: false
  }
];

let currentBilling = 'monthly';
let userAccess = { plan_id: 'free', plan_name: 'Free Farmer', is_authenticated: false };
let currentLang = localStorage.getItem('ulimi_lang') || 'ny';
let selectedPlanForPayment = null;

const formatMoney = (n) => 'MWK ' + Number(n || 0).toLocaleString('en-MW');

function showToast(msg) {
  let toast = document.getElementById('subscriptionToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'subscriptionToast';
    toast.className = 'subscription-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.display = 'block';
  setTimeout(() => {
    toast.style.display = 'none';
  }, 4000);
}

// Render or update plan cards
function renderCards() {
  const container = document.getElementById('planCards');
  if (!container) return;
  container.innerHTML = `
    <article class="plan-card free-access-card">
      <div class="plan-header">
        <span class="plan-kicker">OPEN ACCESS</span>
        <h2>${currentLang === 'ny' ? 'Kufikira kwaulere' : 'Free access for everyone'}</h2>
        <p class="plan-description">${currentLang === 'ny' ? 'Zida zonse ndi maphunziro a Ulimi wa Malawi zilipo kwa aliyense.' : 'All Ulimi wa Malawi tools, guides and learning resources are available to everyone.'}</p>
      </div>
      <ul class="plan-features">
        <li><span class="check-icon">✓</span><span>${currentLang === 'ny' ? 'Mitu yonse ndi zida zonse zaulimi' : 'All agricultural modules and tools'}</span></li>
        <li><span class="check-icon">✓</span><span>${currentLang === 'ny' ? 'Mlangizi wa Ulimi ndi maphunziro' : 'Mlangizi wa Ulimi and learning resources'}</span></li>
        <li><span class="check-icon">✓</span><span>${currentLang === 'ny' ? 'Palibe ndalama kapena umembala wolipira' : 'No fees, paid tiers or subscription required'}</span></li>
      </ul>
    </article>
  `;
  const status = document.getElementById('plansStatus');
  if (status) {
    status.textContent = currentLang === 'ny'
      ? 'Zida zonse zaulimi zilipo kwa aliyense kwaulere.'
      : 'Every agricultural resource is free for everyone.';
    status.classList.remove('error');
  }
}

// Open Payment Modal (handles both authenticated submission and clear sign-in prompt without window.confirm)
function openPaymentModal(plan) {
  selectedPlanForPayment = plan;
  const modal = document.getElementById('paymentModal');
  if (!modal) return;

  const isYearly = currentBilling === 'yearly';
  const isNy = currentLang === 'ny';
  const price = isYearly ? plan.yearly_price : plan.monthly_price;
  const freq = isYearly ? (isNy ? 'Chaka chimodzi' : '1 Year') : (isNy ? 'Mwezi umodzi' : '1 Month');

  document.getElementById('modalPlanTitle').textContent = isNy ? (plan.name_ny || plan.name) : plan.name;
  document.getElementById('modalPlanPeriod').textContent = freq;
  document.getElementById('modalPlanAmount').textContent = formatMoney(price);

  const refInput = document.getElementById('paymentRefInput');
  const confirmBtn = document.getElementById('btnConfirmPayment');
  const alertBox = document.getElementById('paymentAlert');

  if (refInput) {
    refInput.value = '';
    refInput.disabled = !userAccess.is_authenticated;
  }

  if (confirmBtn) {
    confirmBtn.disabled = false;
    confirmBtn.textContent = userAccess.is_authenticated
      ? (isNy ? 'Tumizani Chitupa Chotsimikizira' : 'Submit Payment Reference')
      : (isNy ? 'Lowani / Lembetsani Kuti Mupitirize →' : 'Sign In / Register to Continue →');
  }

  if (alertBox) {
    if (!userAccess.is_authenticated) {
      alertBox.textContent = isNy
        ? 'Chonde lowani mu akaunti yanu ya Ulimi wa Malawi musanatumize nambala ya malipiro.'
        : 'Please sign in to your Ulimi wa Malawi account before submitting a mobile money reference.';
      alertBox.className = 'payment-alert error';
      alertBox.style.display = 'block';
    } else {
      alertBox.style.display = 'none';
      alertBox.className = 'payment-alert';
    }
  }

  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
}

function closePaymentModal() {
  const modal = document.getElementById('paymentModal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
}

// Plan selection handler (no browser window.confirm)
function handlePlanSelect(planId) {
  const plan = DEFAULT_PLANS.find(p => p.id === planId);
  if (!plan) return;

  const isNy = currentLang === 'ny';

  if (planId === 'free') {
    showToast(isNy
      ? 'Free Farmer ndi plan yoyambira yaulere kwa aliyense wolembetsedwa.'
      : 'Free Farmer is active by default for all visitors and free accounts.');
    return;
  }

  if (!userAccess.is_authenticated) {
    openPaymentModal(plan);
    return;
  }

  openPaymentModal(plan);
}

// Submit a payment reference for administrator review. Does NOT self-activate paid access.
async function submitPaymentRequest() {
  if (!selectedPlanForPayment) return;

  if (!userAccess.is_authenticated) {
    window.location.assign(`/login.html?redirect=${encodeURIComponent('/pages/subscriptions.html')}&plan=${encodeURIComponent(selectedPlanForPayment.id)}`);
    return;
  }

  const isNy = currentLang === 'ny';
  const alertBox = document.getElementById('paymentAlert');
  const refInput = document.getElementById('paymentRefInput');
  const refValue = refInput ? refInput.value.trim() : '';
  const confirmBtn = document.getElementById('btnConfirmPayment');

  const showAlert = (message, type = 'error') => {
    if (!alertBox) return;
    alertBox.textContent = message;
    alertBox.className = 'payment-alert ' + type;
    alertBox.style.display = 'block';
  };

  if (!refValue || refValue.length < 3) {
    showAlert(isNy
      ? 'Chonde lembani nambala yolondola ya chitupa cha malipiro (osachepera zilembo 3).'
      : 'Please enter a valid transaction reference (at least 3 characters).');
    return;
  }

  const acc = await getAccount().catch(() => null);
  if (!acc?.user?.id) {
    showAlert(isNy
      ? 'Chonde lowani mu akaunti yanu musanatumize malipiro.'
      : 'Please sign in before submitting a payment reference.');
    return;
  }

  const originalText = confirmBtn ? confirmBtn.textContent : '';
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = isNy ? 'Zikutumizidwa…' : 'Submitting for review…';
  }

  try {
    const amount = currentBilling === 'yearly'
      ? selectedPlanForPayment.yearly_price
      : selectedPlanForPayment.monthly_price;

    const { error } = await supabase.from('subscriptions').insert({
      user_id: acc.user.id,
      plan_id: selectedPlanForPayment.id,
      status: 'pending',
      provider: 'manual',
      provider_reference: refValue,
      billing_period: currentBilling,
      amount_mwk: amount,
      started_at: null,
      expires_at: null,
      auto_renewing: false
    });

    if (error) throw error;

    showAlert(isNy
      ? 'Zikomo. Pempho lanu la malipiro latumizidwa kuti liyang’anidwe. Umembala udzatsegulidwa pambuyo potsimikizira malipiro.'
      : 'Payment reference submitted for review. Your paid membership will remain locked until payment is verified.', 'success');

    setTimeout(() => {
      closePaymentModal();
      showToast(isNy
        ? 'Pempho latumizidwa; likuyembekezera kutsimikizidwa.'
        : 'Payment submitted; awaiting verification.');
      renderCards();
    }, 2200);
  } catch (error) {
    console.error('Payment submission failed:', error);
    showAlert(isNy
      ? 'Sitinathe kutumiza pempho lanu. Chonde yesaninso kapena funsani thandizo.'
      : 'We could not submit your request. Please try again or contact support.');
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = originalText;
    }
  }
}

async function initSubscriptions() {
  currentLang = localStorage.getItem('ulimi_lang') || 'ny';
  // Legacy membership data is intentionally not queried or used for public access.
  localStorage.removeItem('ulimi_simulated_plan');
  localStorage.removeItem('ulimi_plan_ref');
  renderCards();
  window.addEventListener('languageChanged', (e) => {
    currentLang = e?.detail?.lang || localStorage.getItem('ulimi_lang') || 'ny';
    renderCards();
  });

  const manuals = {
    maize: {
      title: "Buku la Ulimi wa Chimanga ku Malawi",
      title_en: "Malawi Maize Production Field Guide",
      subtitle: "Njira Zabwino Zokwezera Zokolola za Chimanga (2026)",
      content: `
        <div style="font-size:13px;line-height:1.7;color:#284234;">
          <h4 style="color:#092d22;margin:12px 0 6px;">1. Kukonzekera Munda ndi Kubzala</h4>
          <p>Konzani mizere ya 75cm. Dzalanani mbewu imodzi pa dzenje lililonse pa mtunda wa 25cm. Izi zimapereka mbewu zokwana 53,333 pa hekitala imodzi (pafupifupi 21,500 pa ekala).</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">2. Kuthira Feteleza Woyambira (Basal Dressing)</h4>
          <p>Gwiritsani ntchito feteleza wa <strong>23:10:5 + 6S + 1Zn</strong>. Thirani feteleza pobzala kapena pasanathe masiku 7 mbewu zitamera. Mlingo: Chivundikiro chimodzi cha botolo pambali pa dzenje la mbewu, pafupifupi 5cm kuchokera pa mtengo.</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">3. Feteleza wa Pamwamba (Top Dressing - Urea)</h4>
          <p>Thirani <strong>Urea (46% N)</strong> pamene chimanga chafika m'mawondo (masabata 3 mpaka 4 mutabzala). Feteleza aziyikidwa pa nthaka yonyowa ndipo muphimbe nthawi yomweyo kuti mpweya wa nayitrojeni usapite m'mwamba.</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">4. Kuthana ndi Mbozi ya Kasikisi (Fall Armyworm)</h4>
          <p>Fufuzani m'munda kawiri pa sabata. Ngati mwaona mbozi pa mitengo 10 pa 100 iliyonse, tsirani mankhwala ovomerezeka monga Emamectin Benzoate m'mawa kwambiri kapena madzulo. Mutha kuthiranso phulusa kapena mchenga m'mitima ya chimanga.</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">5. Kukolola ndi Kusunga Zokolola</h4>
          <p>Kololani chimanga chikauma bwino pa chinyezi chosapitirira 12.5%. Gwiritsani ntchito matumba a <strong>PICS (Purdue Improved Crop Storage)</strong> amene alibe mpweya kuti muteteze zokolola.</p>
        </div>
      `
    },
    legumes: {
      title: "Maupangiri a Ulimi wa Mtedza ndi Soya",
      title_en: "Groundnut & Soybean Yield Handbook",
      subtitle: "Kusamalira Mitundu Yovomerezeka ku Malawi",
      content: `
        <div style="font-size:13px;line-height:1.7;color:#284234;">
          <h4 style="color:#092d22;margin:12px 0 6px;">1. Mitundu ya Mtedza Yovomerezeka</h4>
          <p><strong>CG7:</strong> Mtundu wabwino wopatsa mafuta ambiri komanso wogulitsidwa pamitengo yabwino. <strong>Nsinjiro &amp; Chitala:</strong> Zosachedwa kucha komanso zopirira chilala.</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">2. Makulidwe a Mizere ndi Kubzala</h4>
          <p>Dzalanani mtedza mizere iwiri pa mzere umodzi wa 75cm, pa mtunda wa 15cm pakati pa mbewu. Izi zimateteza mtedza ku matenda a Chikasu (Groundnut Rosette Virus).</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">3. Ulimi wa Soya ndi Inoculant</h4>
          <p>Mukadzala soya, sakanizani mbewu ndi <em>Rhizobium Inoculant</em>. Izi zimathandiza kuti soya azidzitengera yekha nayitrojeni m'mpweya.</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">4. Kupewa Aflatoxin</h4>
          <p>Osasiya mtedza pansi pamtunda utakolola. Yanikani pa machira kapena zikwa pamtunda kuti uume mwamsanga ndikupewa bowa wa aflatoxin.</p>
        </div>
      `
    },
    mbeya: {
      title: "Kupanga ndi Kugwiritsa Ntchito Feteleza wa Mbeya",
      title_en: "Mbeya Organic Fertiliser Guide",
      subtitle: "Njira Yaulimi Wotsika Mtengo Pogwiritsa Ntchito Zipangizo za m'Khola",
      content: `
        <div style="font-size:13px;line-height:1.7;color:#284234;">
          <h4 style="color:#092d22;margin:12px 0 6px;">1. Zipangizo Zofunika</h4>
          <ul>
            <li>Manyowa a ng'ombe, mbuzi kapena nkhuku: <strong>Makilogalamu 20</strong></li>
            <li>Madeya a chimanga kapena mpunga: <strong>Makilogalamu 20</strong></li>
            <li>Phulusa loyera lophika: <strong>Makilogalamu 10</strong></li>
            <li>Feteleza wa m'fakitale (23:10:5 kapena CAN): <strong>Makilogalamu 5 okha</strong></li>
            <li>Madzi abwino aukhondo: <strong>Malita 20</strong></li>
          </ul>
          <h4 style="color:#092d22;margin:12px 0 6px;">2. Kusakaniza ndi Kuwundika (Masiku 21)</h4>
          <p>Sakanizani zipangizozo pamthunzi ndipo muwaze madzi pang'onopang'ono. Phimbani ndi pulasitiki yakuda, mutembenuze sabata iliyonse. Pakatha masiku 21 fetelezayo amakhala wokonzeka.</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">3. Mlingo m'Munda</h4>
          <p>Thirani dzanja limodzi modzaza pa dzenje lililonse la chimanga pobzala.</p>
        </div>
      `
    },
    soil: {
      title: "Kusamalira Nthaka ndi Madzi m'Munda",
      title_en: "Soil &amp; Water Conservation Field Guide",
      subtitle: "Kupanga Mipanda ndi Kusunga Chinyezi m'Madambo ndi m'Mapiri",
      content: `
        <div style="font-size:13px;line-height:1.7;color:#284234;">
          <h4 style="color:#092d22;margin:12px 0 6px;">1. Kupanga Mipanda ya Nthaka ndi A-Frame</h4>
          <p>Gwiritsani ntchito chipangizo cha A-frame kuti mupeze mzere wolunjika pa mapiri ndikupanga mipanda yotchinga madzi (contour ridges).</p>
          <h4 style="color:#092d22;margin:12px 0 6px;">2. Kubzala Msipu wa Vetiver &amp; Mulching</h4>
          <p>Bzalani msipu wa Vetiver pambali pa mipanda ndikuphimba munda ndi udzu wouma kapena zotsala za chimanga kuti nthaka isataye chinyezi.</p>
        </div>
      `
    }
  };

  document.querySelectorAll('.manual-download-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const manualKey = btn.getAttribute('data-manual');
      const manual = manuals[manualKey];
      if (!manual) return;

      const isNy = currentLang === 'ny';
      // Downloadable learning guides are open to every visitor.
      const modal = document.getElementById('manualModal');
      const titleEl = document.getElementById('manualModalTitle');
      const subtitleEl = document.getElementById('manualModalSubtitle');
      const bodyEl = document.getElementById('manualModalBody');

      if (modal && bodyEl) {
        titleEl.textContent = isNy ? manual.title : manual.title_en;
        subtitleEl.textContent = manual.subtitle;
        bodyEl.innerHTML = `
          <div style="background:#f4f9f6;border:1px solid #d8e8dd;border-radius:12px;padding:14px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <span style="font-size:12px;font-weight:700;color:#134b34;display:inline-flex;align-items:center;gap:6px;">${getIconSvg('book')} Ulimi wa Malawi • Buku Lotsimikizika la Alimi</span>
            <button id="btnPrintManual" type="button" class="btn btn-primary" style="padding:7px 14px;font-size:12px;">${getIconSvg('printer')} Sindikizani / Print PDF</button>
          </div>
          ${manual.content}
        `;
        modal.classList.add('open');
        modal.setAttribute('aria-hidden', 'false');

        const printBtn = document.getElementById('btnPrintManual');
        if (printBtn) {
          printBtn.addEventListener('click', () => window.print());
        }
      }
    });
  });

  const manualClose = document.getElementById('manualModalClose');
  const manualModal = document.getElementById('manualModal');
  if (manualClose) manualClose.addEventListener('click', () => manualModal.classList.remove('open'));
  if (manualModal) {
    manualModal.addEventListener('click', (e) => {
      if (e.target === manualModal) manualModal.classList.remove('open');
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSubscriptions, { once: true });
} else {
  initSubscriptions();
}

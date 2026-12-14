/**
 * Ulimi wa Malawi | Open-access learning resources
 * Legacy filename retained for compatibility with existing script references.
 * No membership tiers, subscriptions, payment collection or paid feature locks.
 */

import { getIconSvg } from './icons.js';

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

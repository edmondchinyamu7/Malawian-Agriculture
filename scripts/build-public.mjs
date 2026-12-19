import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

const isProtectedAdminPage = fileName => /^admin(?:-[a-z0-9-]+)?\.html$/i.test(fileName);
const ROOT_HTML_FILES = ['index.html', 'login.html', 'modules.html', 'profile.html', 'reset-password.html', '404.html'];
const SYNC_DIRS = ['assets', 'css', 'data', 'js', 'partials'];
const UNSAFE_PUBLIC_PATHS = [
  'admin-login.html',
  'vercel.json',
  '.env.example',
  'api'
];

const CROP_IMAGES = {
  maize: '/images/crops/maize.webp',
  groundnut: '/images/crops/groundnuts.webp',
  soybean: '/images/crops/soybean.webp',
  rice: '/images/crops/rice.webp',
  cassava: '/images/crops/cassava.webp',
  sweetpotato: '/images/crops/sweetpotato.webp',
  tomato: '/images/crops/tomato.webp',
  pigeonpea: '/images/crops/pigeonpea.webp',
  irishpotato: '/images/crops/irishpotato.webp',
  beans: '/images/crops/beans.webp',
  cotton: '/images/crops/cotton.webp',
  tobacco: '/images/crops/tobacco.webp',
  tea: '/images/crops/tea.webp',
  coffee: '/images/crops/coffee.webp',
  sunflower: '/images/crops/sunflower.webp',
  vegetables: '/images/crops/vegetables.webp',
  sorghum: '/images/crops/sorghum.webp',
  millet: '/images/crops/millet.webp'
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

function extractSpacingText(crop) {
  const fieldSteps = Array.isArray(crop.field) ? crop.field : [];
  const spacingSteps = fieldSteps.filter(step =>
    /spacing|between|apart|cm\b|m\b|ridge|station|hill|double row|contour/i.test(step)
  );
  if (spacingSteps.length > 0) return spacingSteps.slice(0, 2).join(' ');
  return fieldSteps.slice(0, 2).join(' ') || 'Follow local ADD spacing guidance.';
}

function renderCropsGridHtml(crops) {
  return crops.map(c => {
    const imgSrc = CROP_IMAGES[c.id];
    const imgTag = imgSrc
      ? `<img class="crop-photo" src="${escapeHtml(imgSrc)}" alt="${escapeHtml(c.en)} (${escapeHtml(c.ch)}) crop in Malawi" width="800" height="600" loading="lazy" decoding="async" style="display:block;width:100%;height:160px;object-fit:cover;border-radius:12px;margin-bottom:14px">`
      : '';
    const spacing = extractSpacingText(c);

    return `        <article class="crop-card" data-crop-card-id="${escapeHtml(c.id)}" tabindex="0" role="button" aria-label="${escapeHtml(c.en)} guide">
          ${imgTag}
          <div class="crop-card-head">
            <span class="crop-group-pill">${escapeHtml(c.group)}</span>
          </div>
          <h3>${escapeHtml(c.en)} (${escapeHtml(c.ch)})</h3>
          <div class="crop-en">${escapeHtml(c.ch)} · ${escapeHtml(c.group)}</div>
          <p class="crop-summary">${escapeHtml(c.summary)}</p>
          <div class="crop-chips">
            <div class="crop-chip"><span><strong>Zones:</strong> ${escapeHtml(c.ecologicalSuitability || 'Malawi-wide')}</span></div>
            <div class="crop-chip"><span><strong>Planting:</strong> ${escapeHtml(c.plantingWindow || 'Nov – Dec')}</span></div>
            <div class="crop-chip"><span><strong>Spacing:</strong> ${escapeHtml(spacing)}</span></div>
            <div class="crop-chip"><span><strong>Fertiliser:</strong> ${escapeHtml(c.fertiliserRecommendations || 'Confirm with local AEDO')}</span></div>
            <div class="crop-chip"><span><strong>Harvest:</strong> ${escapeHtml(c.harvestWindow || 'Apr – May')}</span></div>
          </div>
          <button type="button" data-crop-id="${escapeHtml(c.id)}">Explore crop guide →</button>
        </article>`;
  }).join('\n');
}

function renderPestGridHtml(pests) {
  return pests.map(item => {
    const isPest = item.type === 'pest';
    const typeLabel = isPest ? 'Insect Pest' : 'Crop Disease';
    const typeStyle = isPest
      ? 'background:#fff3e0;color:#b45309;font-weight:800;display:inline-flex;align-items:center;gap:4px'
      : 'background:#fce7f3;color:#be185d;font-weight:800;display:inline-flex;align-items:center;gap:4px';
    const severityColor = item.severity === 'Critical' ? '#dc2626' : '#d97706';
    const firstPrevention = Array.isArray(item.prevention) && item.prevention[0] ? item.prevention[0] : '';
    const firstControl = Array.isArray(item.control) && item.control[0] ? item.control[0] : '';

    return `        <article class="farm-card" style="min-height:auto" tabindex="0" role="button" data-pest-id="${escapeHtml(item.id)}" aria-label="Diagnose ${escapeHtml(item.nameEn)}">
          <div class="card-top">
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              <span class="tag" style="${typeStyle}">${typeLabel}</span>
              <span style="font-size:10px;font-weight:850;color:${severityColor};background:#fff;border:1px solid ${severityColor}40;border-radius:999px;padding:3px 8px">${escapeHtml(item.severity)}</span>
            </div>
          </div>
          <h3 style="margin-top:12px">${escapeHtml(item.nameEn)} (${escapeHtml(item.nameCh)})</h3>
          <div class="english">${escapeHtml(item.nameCh)} (${escapeHtml(item.scientificName)})</div>
          <p class="desc" style="margin-bottom:10px"><strong>Key Symptoms:</strong> ${escapeHtml(item.symptoms)}</p>
          ${firstPrevention ? `<p class="desc" style="margin-bottom:8px"><strong>Prevention:</strong> ${escapeHtml(firstPrevention)}</p>` : ''}
          ${firstControl ? `<p class="desc" style="margin-bottom:12px"><strong>Control:</strong> ${escapeHtml(firstControl)}</p>` : ''}
          <div class="tags" style="margin-bottom:12px">
            ${(item.affectedCrops || []).map(c => `<span class="tag">${escapeHtml(c)}</span>`).join('')}
          </div>
          <div class="card-foot"><span>View Diagnostics &amp; Treatment →</span></div>
        </article>`;
  }).join('\n');
}

function renderCalendarActiveMonthHtml(calendar) {
  const month = (calendar.months || []).find(m => m.id === 11) || (calendar.months || [])[0];
  if (!month) return '';
  return `        <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px;margin-bottom:18px">
          <div>
            <span class="eyebrow" style="background:#e8f4ed;border-color:#c4e2cf;color:var(--forest)">${escapeHtml(month.season)}</span>
            <h3 style="font-size:24px;font-weight:900;color:var(--forest);margin:8px 0 4px">${escapeHtml(month.name)} • ${escapeHtml(month.nameCh)}</h3>
            <p style="font-size:14px;color:#405247;margin:0;max-width:750px">${escapeHtml(month.summary)}</p>
          </div>
        </div>
        <div style="background:#f4f9f5;border:1px solid #d4e8db;border-radius:16px;padding:18px;margin-bottom:18px">
          <h4 style="font-size:14px;font-weight:850;color:var(--forest);margin:0 0 10px">Priority Seasonal Reminders for ${escapeHtml(month.name)}:</h4>
          <ul style="padding-left:20px;margin:0;font-size:13px;line-height:1.75;color:#30493b">
            ${(month.reminders || []).map(r => `<li>${escapeHtml(r)}</li>`).join('')}
          </ul>
        </div>
        <div class="modal-grid">
          <div class="modal-box">
            <h4>Crops in Active Focus</h4>
            <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">
              ${(month.cropsInFocus || []).map(c => `<span class="tag" style="background:#fff;border-color:#cbdad0">${escapeHtml(c)}</span>`).join('')}
            </div>
          </div>
          <div class="modal-box">
            <h4>Regional Ecological Advisories</h4>
            <p style="font-size:13px;line-height:1.65;color:#355342;margin:4px 0 0"><strong>Central:</strong> ${escapeHtml(month.districtAdvisories?.Central || '')}</p>
          </div>
        </div>`;
}

function renderCalendarTimelineHtml(calendar) {
  const crop = (calendar.cropTimelines || [])[0];
  if (!crop) return '';
  return `        <div style="background:#fff;border:1px solid var(--line);border-radius:18px;padding:22px;box-shadow:0 8px 24px rgba(11,53,32,0.04)">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:16px;border-bottom:1px solid #edf2ee;padding-bottom:14px">
            <div>
              <h3 style="font-size:20px;font-weight:900;color:var(--forest);margin:0">${escapeHtml(crop.name)}</h3>
              <span style="font-size:12px;color:var(--muted);font-weight:600">Maturity Window: <strong>${escapeHtml(crop.durationDays)}</strong></span>
            </div>
            <span class="badge-verified">${escapeHtml(crop.ecology)}</span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(260px, 1fr));gap:14px">
            ${(crop.stages || []).map((st, idx) => `<div style="background:#f7faf8;border:1px solid #e1ebe3;border-radius:14px;padding:16px">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <span style="font-size:10px;font-weight:850;color:var(--green);text-transform:uppercase;letter-spacing:0.08em">Phase ${idx + 1}</span>
                <span style="font-size:11px;font-weight:800;color:var(--forest);background:#e7f3ec;padding:3px 8px;border-radius:999px">${escapeHtml(st.timing)}</span>
              </div>
              <h4 style="font-size:15px;font-weight:850;color:var(--forest);margin:0 0 6px">${escapeHtml(st.phase)}</h4>
              <p style="font-size:12px;color:#45594e;line-height:1.6;margin:0">${escapeHtml(st.notes)}</p>
            </div>`).join('')}
          </div>
        </div>`;
}

function renderCalendarSummaryHtml(calendar) {
  return (calendar.months || []).map(month => `        <article class="guide">
          <div>
            <h3>${escapeHtml(month.name)} (${escapeHtml(month.nameCh)}) — ${escapeHtml(month.season)}</h3>
            <p>${escapeHtml(month.summary)}</p>
            <p><strong>Crops in focus:</strong> ${escapeHtml((month.cropsInFocus || []).join(', '))}</p>
            <ul style="margin:6px 0 8px;padding-left:18px">
              ${(month.reminders || []).slice(0, 3).map(r => `<li>${escapeHtml(r)}</li>`).join('')}
            </ul>
            <p><strong>Southern / Central / Northern:</strong> ${escapeHtml(month.districtAdvisories?.Southern || '')} · ${escapeHtml(month.districtAdvisories?.Central || '')} · ${escapeHtml(month.districtAdvisories?.Northern || '')}</p>
          </div>
        </article>`).join('\n');
}

function replaceSsrBlock(html, marker, rendered) {
  const regex = new RegExp(`<!-- SSR:${marker} -->[\\s\\S]*?<!-- /SSR:${marker} -->`, 'g');
  return html.replace(regex, `<!-- SSR:${marker} -->\n${rendered}\n      <!-- /SSR:${marker} -->`);
}

function injectBuildTimeSsr() {
  const crops = readJson('data/crops.json');
  const pests = readJson('data/pests-diseases.json');
  const calendar = readJson('data/farming-calendar.json');

  const pageUpdates = [
    {
      relPath: path.join('pages', 'crops.html'),
      transform: html => replaceSsrBlock(html, 'CROPS_GRID', renderCropsGridHtml(crops))
    },
    {
      relPath: path.join('pages', 'pest-disease.html'),
      transform: html => replaceSsrBlock(html, 'PEST_GRID', renderPestGridHtml(pests))
    },
    {
      relPath: path.join('pages', 'crop-calendar.html'),
      transform: html => {
        let out = replaceSsrBlock(html, 'MONTH_ACTIVE', renderCalendarActiveMonthHtml(calendar));
        out = replaceSsrBlock(out, 'CROP_TIMELINE', renderCalendarTimelineHtml(calendar));
        out = replaceSsrBlock(out, 'CALENDAR_SUMMARY', renderCalendarSummaryHtml(calendar));
        return out;
      }
    }
  ];

  for (const item of pageUpdates) {
    const srcPath = path.join(ROOT, item.relPath);
    const pubPath = path.join(PUBLIC, item.relPath);
    if (fs.existsSync(srcPath)) {
      const updated = item.transform(fs.readFileSync(srcPath, 'utf8'));
      fs.writeFileSync(srcPath, updated, 'utf8');
      if (fs.existsSync(pubPath)) {
        fs.writeFileSync(pubPath, updated, 'utf8');
      }
    }
  }
}

function copyRecursive(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.mkdirSync(PUBLIC, { recursive: true });

// Remove files that must never be exposed statically from public/
for (const relPath of UNSAFE_PUBLIC_PATHS) {
  const fullPath = path.join(PUBLIC, relPath);
  if (fs.existsSync(fullPath)) {
    fs.rmSync(fullPath, { recursive: true, force: true });
  }
}

// Sync root HTML entry points
let syncedFiles = 0;
for (const file of ROOT_HTML_FILES) {
  const src = path.join(ROOT, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(PUBLIC, file));
    syncedFiles++;
  }
}

// Sync public static asset/code directories
for (const dir of SYNC_DIRS) {
  copyRecursive(path.join(ROOT, dir), path.join(PUBLIC, dir));
}

// Sync non-admin pages into public/pages/ and strip any protected admin*.html files
const pagesSrc = path.join(ROOT, 'pages');
const pagesDest = path.join(PUBLIC, 'pages');
fs.mkdirSync(pagesDest, { recursive: true });
if (fs.existsSync(pagesDest)) {
  for (const entry of fs.readdirSync(pagesDest, { withFileTypes: true })) {
    if (entry.isFile() && isProtectedAdminPage(entry.name)) {
      fs.rmSync(path.join(pagesDest, entry.name), { force: true });
    }
  }
}
if (fs.existsSync(pagesSrc)) {
  for (const entry of fs.readdirSync(pagesSrc, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (isProtectedAdminPage(entry.name)) continue;
    fs.copyFileSync(path.join(pagesSrc, entry.name), path.join(pagesDest, entry.name));
    syncedFiles++;
  }
}

// Pre-render static data-driven content into crops, pest-disease, and crop-calendar pages
injectBuildTimeSsr();

// Copy search-engine discovery and icon files into the deployed public directory.
for (const file of ['robots.txt', 'sitemap.xml', 'llms.txt', 'favicon.svg']) {
  const src = path.join(ROOT, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(PUBLIC, file));
  }
}

console.log(`Build complete: synced ${syncedFiles} HTML files and static assets to public/ (protected admin pages excluded, SSR content updated).`);

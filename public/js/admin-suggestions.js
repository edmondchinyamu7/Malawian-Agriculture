import { supabase } from './auth.js';
import { escapeHtml, showToast } from './main.js';
import {
  VALID_SUGGESTION_STATUSES,
  formatCategoryLabel,
  computeSuggestionStats,
  filterAndSortSuggestions,
  validateSuggestionUpdate,
  formatCsvCell,
  buildSuggestionsCsv
} from './admin-utils.js';

export {
  formatCategoryLabel,
  computeSuggestionStats,
  filterAndSortSuggestions,
  validateSuggestionUpdate,
  formatCsvCell,
  buildSuggestionsCsv
};

const list = document.getElementById('adminSuggestionsList');
const count = document.getElementById('adminSuggestionsCount');
const statusFilter = document.getElementById('suggestionStatusFilter');
const categoryFilter = document.getElementById('suggestionCategoryFilter');
const searchInput = document.getElementById('suggestionSearch');
const sortSelect = document.getElementById('suggestionSort');
const notice = document.getElementById('adminSuggestionsNotice');
const resultsText = document.getElementById('suggestionResultsText');
const refreshButton = document.getElementById('refreshSuggestionsBtn');
const exportButton = document.getElementById('exportSuggestionsBtn');
let suggestions = [];
let isLoading = false;
const savingIds = new Set();

const statusLabels = { new: 'New', reviewing: 'Reviewing', responded: 'Responded', closed: 'Closed' };

function setNotice(message, error = false) {
  if (!notice) return;
  notice.textContent = message;
  notice.className = error ? 'admin-suggestion-notice is-error' : 'admin-suggestion-notice';
}

function setCardFeedback(card, message, isError = false) {
  const feedback = card?.querySelector('.admin-suggestion-card-feedback');
  if (!feedback) return;
  if (!message) {
    feedback.hidden = true;
    feedback.textContent = '';
    feedback.className = 'admin-suggestion-card-feedback';
    return;
  }
  feedback.hidden = false;
  feedback.textContent = message;
  feedback.className = isError
    ? 'admin-suggestion-card-feedback is-error'
    : 'admin-suggestion-card-feedback is-success';
}

function dateLabel(value) {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat('en-MW', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function updateStats() {
  const stats = computeSuggestionStats(suggestions);
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setText('suggestionStatTotal', stats.total);
  setText('suggestionStatNew', stats.newCount);
  setText('suggestionStatReviewing', stats.reviewingCount);
  setText('suggestionStatDone', stats.resolvedCount);
}

function populateCategories() {
  if (!categoryFilter) return;
  const current = categoryFilter.value;
  const categories = [...new Set(suggestions.map(item => item.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  categoryFilter.innerHTML = '<option value="all">All categories</option>' + categories.map(category =>
    '<option value="' + escapeHtml(category) + '">' + escapeHtml(formatCategoryLabel(category)) + '</option>'
  ).join('');
  categoryFilter.value = categories.includes(current) ? current : 'all';
}

function getFilteredSuggestions() {
  return filterAndSortSuggestions(suggestions, {
    search: searchInput?.value || '',
    status: statusFilter?.value || 'all',
    category: categoryFilter?.value || 'all',
    sort: sortSelect?.value || 'newest'
  });
}

function render() {
  if (!list) return;
  const items = getFilteredSuggestions();
  if (count) count.textContent = String(items.length);
  if (resultsText) resultsText.textContent = 'Showing ' + items.length + ' of ' + suggestions.length + ' suggestions';
  if (!items.length) {
    list.innerHTML = '<div class="admin-suggestion-empty"><strong>No suggestions found.</strong><span>Try changing your search or filters.</span></div>';
    return;
  }
  list.innerHTML = items.map(item => {
    const safeId = escapeHtml(item.id || '');
    const safeStatus = VALID_SUGGESTION_STATUSES.has(item.status) ? item.status : 'new';
    const category = formatCategoryLabel(item.category);
    const status = statusLabels[safeStatus] || safeStatus || 'Unknown';
    const hasUpdatedAt = item.updated_at && item.created_at && item.updated_at !== item.created_at;
    const isSaving = savingIds.has(String(item.id));
    return `
      <article class="admin-suggestion-item ${safeStatus === 'new' ? 'is-new' : ''}" data-id="${safeId}" data-prev-status="${escapeHtml(safeStatus)}">
        <div class="admin-suggestion-item-head">
          <div class="admin-suggestion-title">
            <span class="admin-eyebrow">${escapeHtml(category)} · ${escapeHtml(dateLabel(item.created_at))}</span>
            <h3>${escapeHtml(item.subject || 'Untitled suggestion')}</h3>
          </div>
          <span class="suggestion-status suggestion-status-${escapeHtml(safeStatus)}">${escapeHtml(status)}</span>
        </div>
        <p class="admin-suggestion-message">${escapeHtml(item.message || '')}</p>
        <details class="admin-suggestion-details">
          <summary>Submission details</summary>
          <div class="admin-suggestion-meta">Submission ID: <code>${safeId || 'Unavailable'}</code></div>
          <div class="admin-suggestion-meta">Farmer account ID: <code>${escapeHtml(item.user_id || 'Unavailable')}</code></div>
          <div class="admin-suggestion-meta">Submitted: ${escapeHtml(dateLabel(item.created_at))}</div>
          <div class="admin-suggestion-meta">Last updated: ${escapeHtml(dateLabel(hasUpdatedAt ? item.updated_at : item.created_at))}</div>
        </details>
        <label for="suggestion-response-${safeId}">Admin response</label>
        <textarea id="suggestion-response-${safeId}" rows="3" maxlength="3000" placeholder="Write a clear, helpful response to the farmer…" ${isSaving ? 'disabled' : ''}>${escapeHtml(item.admin_response || '')}</textarea>
        <div class="admin-suggestion-card-feedback" role="status" aria-live="polite" hidden></div>
        <div class="admin-suggestion-actions">
          <label class="admin-suggestion-status-label">Status
            <select class="suggestion-row-status" ${isSaving ? 'disabled' : ''}>
              <option value="new" ${safeStatus === 'new' ? 'selected' : ''}>New</option>
              <option value="reviewing" ${safeStatus === 'reviewing' ? 'selected' : ''}>Reviewing</option>
              <option value="responded" ${safeStatus === 'responded' ? 'selected' : ''}>Responded</option>
              <option value="closed" ${safeStatus === 'closed' ? 'selected' : ''}>Closed</option>
            </select>
          </label>
          <button type="button" class="btn btn-primary save-suggestion" ${isSaving ? 'disabled' : ''}>${isSaving ? 'Saving…' : 'Save changes'}</button>
        </div>
      </article>`;
  }).join('');
}

async function loadSuggestions({ showSuccessNotice = false } = {}) {
  if (isLoading) return;
  isLoading = true;
  if (refreshButton) refreshButton.disabled = true;
  setNotice('Loading farmer suggestions…');
  try {
    const { data, error } = await supabase.from('farmer_suggestions')
      .select('id,user_id,category,subject,message,status,admin_response,created_at,updated_at')
      .order('created_at', { ascending: false });
    if (error) {
      console.error('Admin suggestions:', error);
      setNotice('Suggestions could not be loaded: ' + (error.message || 'Confirm the existing database migration and administrator permissions.'), true);
      if (list) list.innerHTML = '<div class="admin-suggestion-empty">Unable to load suggestions. Please refresh and try again.</div>';
      return;
    }
    suggestions = Array.isArray(data) ? data : [];
    updateStats();
    populateCategories();
    render();
    setNotice(
      showSuccessNotice
        ? `Refreshed suggestions (${suggestions.length} total).`
        : 'Suggestions loaded. Changes are saved to the existing farmer suggestions records.'
    );
  } catch (err) {
    console.error('Admin suggestions network error:', err);
    setNotice('Network error while loading suggestions. Please check your connection and try again.', true);
  } finally {
    isLoading = false;
    if (refreshButton) refreshButton.disabled = false;
  }
}

async function syncServerSessionFromSupabase() {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return null;
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`,
        'X-Requested-With': 'fetch'
      },
      body: JSON.stringify({ accessToken: session.access_token })
    });
    if (!res.ok) return null;
    const payload = await res.json().catch(() => ({}));
    return payload.authenticated ? payload.user : null;
  } catch {
    return null;
  }
}

async function verifyAdmin() {
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) {
    setNotice('Sign in with the administrator Supabase account to view suggestions.', true);
    window.location.replace('../login.html?redirect=' + encodeURIComponent(window.location.pathname) + '&admin=true');
    return false;
  }
  const { data: admin, error: adminError } = await supabase.from('admin_access')
    .select('user_id').eq('user_id', user.id).maybeSingle();
  if (adminError || !admin) {
    setNotice('This account is not linked to admin_access. Access denied.', true);
    window.location.replace('../login.html?redirect=' + encodeURIComponent(window.location.pathname) + '&admin=true');
    return false;
  }
  const response = await fetch('/api/admin/session', { credentials: 'same-origin', cache: 'no-store' });
  const session = response.ok ? await response.json().catch(() => ({})) : null;
  if (!session?.authenticated) {
    const syncedUser = await syncServerSessionFromSupabase();
    if (!syncedUser) {
      setNotice('Your server administrator session is not active. Please sign in again.', true);
      window.location.replace('../login.html?redirect=' + encodeURIComponent(window.location.pathname) + '&admin=true');
      return false;
    }
  }
  return true;
}

function exportCsv() {
  const items = getFilteredSuggestions();
  if (!items.length) {
    setNotice('There are no suggestions in the current view to export.', true);
    showToast('No filtered suggestions to export.');
    return;
  }
  const csv = '\uFEFF' + buildSuggestionsCsv(items);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'ulimi-farmer-suggestions-' + new Date().toISOString().slice(0, 10) + '.csv';
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setNotice(`CSV export prepared (${items.length} suggestion${items.length === 1 ? '' : 's'}).`);
  showToast(`Exported ${items.length} suggestion${items.length === 1 ? '' : 's'} to CSV.`);
}

list?.addEventListener('click', async event => {
  const button = event.target.closest('.save-suggestion');
  if (!button) return;
  const card = button.closest('.admin-suggestion-item');
  const id = card?.dataset.id;
  if (!id || savingIds.has(id)) return;

  const textarea = card.querySelector('textarea');
  const statusSelect = card.querySelector('.suggestion-row-status');
  const existingItem = suggestions.find(item => String(item.id) === String(id));
  const validation = validateSuggestionUpdate({
    responseText: textarea?.value || '',
    nextStatus: statusSelect?.value || existingItem?.status || 'new',
    previousStatus: existingItem?.status || card.dataset.prevStatus || 'new',
    existingResponse: existingItem?.admin_response || null
  });

  if (!validation.ok) {
    setCardFeedback(card, validation.message, true);
    setNotice(validation.message, true);
    textarea?.focus();
    return;
  }

  savingIds.add(id);
  setCardFeedback(card, '');
  button.disabled = true;
  button.textContent = 'Saving…';
  if (textarea) textarea.disabled = true;
  if (statusSelect) statusSelect.disabled = true;

  try {
    const { data, error } = await supabase
      .from('farmer_suggestions')
      .update({
        admin_response: validation.admin_response,
        status: validation.status
      })
      .eq('id', id)
      .select('id,user_id,category,subject,message,status,admin_response,created_at,updated_at');

    if (error || !Array.isArray(data) || data.length !== 1) {
      const msg = error?.message
        ? `Could not save response: ${error.message}`
        : 'Response was not saved. Confirm administrator permissions and reload.';
      setCardFeedback(card, msg, true);
      setNotice(msg, true);
      showToast('Failed to save suggestion response.');
      return;
    }

    const updatedRecord = data[0];
    suggestions = suggestions.map(item => (String(item.id) === String(id) ? updatedRecord : item));
    updateStats();
    render();
    setNotice('Suggestion response and status saved successfully.');
    showToast('Suggestion response saved.');

    const refreshedCard = list.querySelector(`.admin-suggestion-item[data-id="${CSS.escape(String(id))}"]`);
    if (refreshedCard) {
      setCardFeedback(refreshedCard, 'Saved to database.', false);
    }
  } catch (err) {
    console.error('Save farmer suggestion:', err);
    const msg = 'Network error while saving response. Your draft has not been lost — please try again.';
    setCardFeedback(card, msg, true);
    setNotice(msg, true);
    showToast('Network error saving response.');
  } finally {
    savingIds.delete(id);
    if (card.isConnected) {
      button.disabled = false;
      button.textContent = 'Save changes';
      if (textarea) textarea.disabled = false;
      if (statusSelect) statusSelect.disabled = false;
    }
  }
});

[searchInput, statusFilter, categoryFilter, sortSelect].forEach(control => control?.addEventListener('input', render));
[statusFilter, categoryFilter, sortSelect].forEach(control => control?.addEventListener('change', render));
refreshButton?.addEventListener('click', () => loadSuggestions({ showSuccessNotice: true }));
exportButton?.addEventListener('click', exportCsv);
document.getElementById('clearSuggestionFilters')?.addEventListener('click', () => {
  if (searchInput) searchInput.value = '';
  if (statusFilter) statusFilter.value = 'all';
  if (categoryFilter) categoryFilter.value = 'all';
  if (sortSelect) sortSelect.value = 'newest';
  render();
});

document.getElementById('adminLogoutBtn')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await fetch('/api/admin/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'fetch' }
    });
  } catch (_) {}
  try { await supabase.auth.signOut(); } catch (_) {}
  window.location.assign('../login.html?admin=true');
});

if (typeof document !== 'undefined' && list) {
  (async () => {
    if (await verifyAdmin()) await loadSuggestions();
  })();
}

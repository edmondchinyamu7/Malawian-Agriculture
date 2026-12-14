import { supabase } from './auth.js';
import { escapeHtml, showToast } from './main.js';

const list = document.getElementById('communityAdminList');
const notice = document.getElementById('communityAdminNotice');
const search = document.getElementById('communityAdminSearch');
const statusFilter = document.getElementById('communityAdminStatus');
const categoryFilter = document.getElementById('communityAdminCategory');
const refreshButton = document.getElementById('communityAdminRefresh');
let posts = [];
let loading = false;
const saving = new Set();

const categories = {
  crop_production: 'Crop production', livestock: 'Livestock', fisheries: 'Fisheries',
  soil_and_water: 'Soil and water', pests_and_diseases: 'Pests and diseases',
  markets: 'Markets and cooperatives', other: 'Other'
};
const dateLabel = value => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable'
    : new Intl.DateTimeFormat('en-MW', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};
const setNotice = (message, error = false) => {
  notice.textContent = message;
  notice.className = 'community-admin-notice' + (error ? ' is-error' : '');
};
const shortId = value => String(value || '').slice(0, 8);

function updateStats() {
  document.getElementById('communityTotal').textContent = posts.length;
  document.getElementById('communityPending').textContent = posts.filter(p => p.status === 'pending').length;
  document.getElementById('communityPublished').textContent = posts.filter(p => p.status === 'published').length;
}
function filteredPosts() {
  const term = (search.value || '').trim().toLowerCase();
  return posts.filter(post => {
    const matchesStatus = statusFilter.value === 'all' || post.status === statusFilter.value;
    const matchesCategory = categoryFilter.value === 'all' || post.category === categoryFilter.value;
    const haystack = [post.body, post.district, post.category, post.user_id].join(' ').toLowerCase();
    return matchesStatus && matchesCategory && (!term || haystack.includes(term));
  });
}
function statusControl(kind, item) {
  const key = kind + ':' + item.id;
  const busy = saving.has(key);
  return `<div class="community-admin-actions">
    <label>Visibility
      <select data-community-status data-kind="${kind}" data-id="${escapeHtml(item.id)}" ${busy ? 'disabled' : ''}>
        <option value="pending" ${item.status === 'pending' ? 'selected' : ''}>Pending review</option>
        <option value="published" ${item.status === 'published' ? 'selected' : ''}>Published</option>
        <option value="hidden" ${item.status === 'hidden' ? 'selected' : ''}>Hidden</option>
      </select>
    </label>
    <button class="btn btn-primary" type="button" data-community-save data-kind="${kind}" data-id="${escapeHtml(item.id)}" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Save status'}</button>
  </div>`;
}
function render() {
  const items = filteredPosts();
  if (!items.length) {
    list.innerHTML = '<div class="community-admin-empty">No discussions match these filters.</div>';
    return;
  }
  list.innerHTML = items.map(post => {
    const replies = post.replies || [];
    return `<article class="community-admin-item" data-post-id="${escapeHtml(post.id)}">
      <div class="community-admin-meta"><strong>${escapeHtml(categories[post.category] || 'Community')}</strong><span>District: ${escapeHtml(post.district || 'Not supplied')}</span><span>Farmer ID: ${escapeHtml(shortId(post.user_id))}</span><span>${escapeHtml(dateLabel(post.created_at))}</span><span class="community-admin-status">${escapeHtml(post.status)}</span></div>
      <p class="community-admin-body">${escapeHtml(post.body)}</p>
      ${statusControl('post', post)}
      <div class="community-admin-replies"><strong>Replies (${replies.length})</strong>
        ${replies.length ? replies.map(reply => `<article class="community-admin-reply">
          <div class="community-admin-meta"><span>Farmer ID: ${escapeHtml(shortId(reply.user_id))}</span><span>${escapeHtml(dateLabel(reply.created_at))}</span><span class="community-admin-status">${escapeHtml(reply.status)}</span></div>
          <p class="community-admin-body">${escapeHtml(reply.body)}</p>
          ${statusControl('reply', reply)}
        </article>`).join('') : '<p class="community-admin-body">No replies yet.</p>'}
      </div>
    </article>`;
  }).join('');
}
async function load() {
  if (loading) return;
  loading = true;
  refreshButton.disabled = true;
  list.innerHTML = '<div class="community-admin-empty">Loading community submissions…</div>';
  setNotice('Loading discussions and replies…');
  try {
    const { data, error } = await supabase.from('community_posts')
      .select('id,user_id,category,district,body,status,created_at,updated_at')
      .order('created_at', { ascending: false }).limit(100);
    if (error) throw error;
    posts = data || [];
    if (posts.length) {
      const ids = posts.map(post => post.id);
      const { data: replies, error: replyError } = await supabase.from('community_replies')
        .select('id,post_id,user_id,body,status,created_at')
        .in('post_id', ids).order('created_at', { ascending: true });
      if (replyError) throw replyError;
      const byPost = new Map();
      for (const reply of replies || []) {
        if (!byPost.has(reply.post_id)) byPost.set(reply.post_id, []);
        byPost.get(reply.post_id).push(reply);
      }
      posts = posts.map(post => ({ ...post, replies: byPost.get(post.id) || [] }));
    }
    updateStats();
    render();
    setNotice(`Loaded ${posts.length} discussion${posts.length === 1 ? '' : 's'} and their replies.`);
  } catch (error) {
    console.error('Community moderation load:', error);
    posts = [];
    updateStats();
    list.innerHTML = '<div class="community-admin-empty">Unable to load community submissions. Check that supabase/farmer-community.sql has been applied and admin permissions are active.</div>';
    setNotice(error?.message || 'Community submissions could not be loaded.', true);
  } finally {
    loading = false;
    refreshButton.disabled = false;
  }
}
async function syncServerSession() {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return false;
    const response = await fetch('/api/admin/login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}`, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ accessToken: session.access_token })
    });
    if (!response.ok) return false;
    const payload = await response.json().catch(() => ({}));
    return !!payload.authenticated;
  } catch { return false; }
}
async function verifyAdmin() {
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) {
    setNotice('Sign in with the administrator account to continue.', true);
    window.location.replace('../login.html?redirect=' + encodeURIComponent(window.location.pathname) + '&admin=true');
    return false;
  }
  const { data: admin, error: adminError } = await supabase.from('admin_access')
    .select('user_id').eq('user_id', user.id).maybeSingle();
  if (adminError || !admin) {
    setNotice('This account is not authorised to moderate the community.', true);
    window.location.replace('../login.html?redirect=' + encodeURIComponent(window.location.pathname) + '&admin=true');
    return false;
  }
  const sessionResponse = await fetch('/api/admin/session', { credentials: 'same-origin', cache: 'no-store' });
  const session = sessionResponse.ok ? await sessionResponse.json().catch(() => ({})) : null;
  if (!session?.authenticated && !(await syncServerSession())) {
    setNotice('Your administrator session could not be verified. Please sign in again.', true);
    window.location.replace('../login.html?redirect=' + encodeURIComponent(window.location.pathname) + '&admin=true');
    return false;
  }
  return true;
}
list.addEventListener('click', async event => {
  const button = event.target.closest('[data-community-save]');
  if (!button) return;
  const { kind, id } = button.dataset;
  const key = kind + ':' + id;
  if (!id || saving.has(key)) return;
  const card = button.closest(kind === 'post' ? '.community-admin-item' : '.community-admin-reply');
  const select = [...(card?.querySelectorAll('select[data-community-status]') || [])].find(el => el.dataset.kind === kind && el.dataset.id === id);
  if (!select) return;
  const nextStatus = select.value;
  if (!['pending', 'published', 'hidden'].includes(nextStatus)) return;
  saving.add(key);
  button.disabled = true;
  button.textContent = 'Saving…';
  try {
    const table = kind === 'post' ? 'community_posts' : 'community_replies';
    const { error } = await supabase.from(table).update({ status: nextStatus }).eq('id', id);
    if (error) throw error;
    showToast(kind === 'post' ? 'Discussion status updated.' : 'Reply status updated.');
    await load();
  } catch (error) {
    console.error('Community moderation update:', error);
    setNotice(error?.message || 'Could not save this moderation change.', true);
    button.disabled = false;
    button.textContent = 'Save status';
  } finally {
    saving.delete(key);
  }
});
[search, statusFilter, categoryFilter].forEach(control => control.addEventListener('input', render));
document.getElementById('communityAdminClear').addEventListener('click', () => {
  search.value = '';
  statusFilter.value = 'all';
  categoryFilter.value = 'all';
  render();
});
refreshButton.addEventListener('click', load);
if (await verifyAdmin()) await load();

const API = '/api';
let refreshTimer = null;
let urls = [];
const openPreviews = new Set(); // Track which cards have preview open

// --- API Helpers ---
async function apiFetch(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.error?.message || 'Request failed');
  return data;
}

// --- Toast ---
function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.className = `toast ${type}`;
  setTimeout(() => toast.classList.add('hidden'), 3000);
}

// --- Render ---
function getStatusClass(url) {
  if (!url.is_active) return 'inactive';
  if (url.consecutive_failures >= 3) return 'down';
  if (url.consecutive_failures >= 1) return 'warn';
  return 'up';
}

function getBadgeHtml(url) {
  const status = getStatusClass(url);
  const labels = { up: 'UP', down: 'DOWN', warn: 'WARN', inactive: 'PAUSED' };
  return `<span class="badge badge-${status}">${labels[status]}</span>`;
}

function timeAgo(dateStr) {
  if (!dateStr) return 'Never';
  const diff = Date.now() - new Date(dateStr + 'Z').getTime();
  if (diff < 60000) return `${Math.round(diff / 1000)}s ago`;
  if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.round(diff / 3600000)}h ago`;
  return `${Math.round(diff / 86400000)}d ago`;
}

function uptimeColor(pct) {
  if (pct >= 99) return 'var(--green)';
  if (pct >= 95) return 'var(--yellow)';
  return 'var(--red)';
}

function renderCard(url) {
  const status = getStatusClass(url);
  const uptime = url.total_pings > 0
    ? ((url.successful_pings / url.total_pings) * 100).toFixed(1)
    : '100.0';
  const responseTime = url.last_response_time != null ? `${url.last_response_time}ms` : '--';
  const lastPing = timeAgo(url.last_ping_at);
  const previewOpen = openPreviews.has(url.id);

  return `
    <div class="url-card status-${status}" data-id="${url.id}">
      <div class="card-header">
        <span class="card-url">${escapeHtml(url.url)}</span>
        ${getBadgeHtml(url)}
      </div>
      <div class="card-stats">
        <div class="stat">
          <div class="stat-value ${status}">${uptime}%</div>
          <div class="stat-label">Uptime</div>
        </div>
        <div class="stat">
          <div class="stat-value">${responseTime}</div>
          <div class="stat-label">Response</div>
        </div>
        <div class="stat">
          <div class="stat-value">${url.total_pings}</div>
          <div class="stat-label">Pings</div>
        </div>
      </div>
      <div class="uptime-bar">
        <div class="uptime-fill" style="width: ${uptime}%; background: ${uptimeColor(parseFloat(uptime))}"></div>
      </div>
      <div class="preview-container ${previewOpen ? 'open' : ''}" id="preview-${url.id}">
        <div class="preview-loading" id="preview-loading-${url.id}">Loading preview...</div>
        <iframe
          class="preview-iframe"
          id="preview-iframe-${url.id}"
          ${previewOpen ? `src="/api/proxy/${url.id}"` : ''}
          sandbox="allow-scripts allow-same-origin allow-forms"
          loading="lazy"
          onload="document.getElementById('preview-loading-${url.id}').style.display='none'"
        ></iframe>
      </div>
      <div class="card-footer">
        <span class="card-meta">Last: ${lastPing} | Every ${url.interval_seconds}s</span>
        <div class="card-actions">
          <button class="btn-icon ${previewOpen ? 'btn-icon-active' : ''}" title="Preview" onclick="togglePreview(${url.id})">&#128065;</button>
          <button class="btn-icon" title="Expand Preview" onclick="openPreviewModal(${url.id})">&#x26F6;</button>
          <button class="btn-icon" title="History" onclick="openHistory(${url.id})">&#128203;</button>
          <button class="btn-icon" title="${url.is_active ? 'Pause' : 'Resume'}" onclick="toggleUrl(${url.id})">${url.is_active ? '&#9208;' : '&#9654;'}</button>
          <button class="btn-icon" title="Edit" onclick="openEditModal(${url.id})">&#9998;</button>
          <button class="btn-icon" title="Delete" onclick="deleteUrl(${url.id})" style="color: var(--red)">&#128465;</button>
        </div>
      </div>
    </div>
  `;
}

function renderUrls() {
  const list = document.getElementById('url-list');
  const empty = document.getElementById('empty-state');
  const banner = document.getElementById('alert-banner');
  const countEl = document.getElementById('active-count');

  if (urls.length === 0) {
    list.innerHTML = '<p class="empty-state">No URLs being monitored. Add one to get started.</p>';
    banner.classList.add('hidden');
    countEl.textContent = '0 active';
    return;
  }

  const downCount = urls.filter(u => u.is_active && u.consecutive_failures >= 3).length;
  const activeCount = urls.filter(u => u.is_active).length;
  countEl.textContent = `${activeCount} active`;

  if (downCount > 0) {
    banner.textContent = `${downCount} server(s) currently DOWN`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  list.innerHTML = urls.map(renderCard).join('');
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// --- Data Fetching ---
async function loadUrls() {
  try {
    const res = await apiFetch('/urls');
    urls = res.data;
    renderUrls();
    document.getElementById('last-refresh').textContent = `Updated ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    console.error('Failed to load URLs:', err);
  }
}

function startAutoRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(loadUrls, 10000);
}

// --- Actions ---
async function handleSubmit(e) {
  e.preventDefault();
  const editId = document.getElementById('edit-id').value;
  const payload = {
    url: document.getElementById('url-input').value.trim(),
    intervalSeconds: parseInt(document.getElementById('interval-input').value),
    timeoutMs: parseInt(document.getElementById('timeout-input').value),
  };

  try {
    if (editId) {
      await apiFetch(`/urls/${editId}`, { method: 'PUT', body: JSON.stringify(payload) });
      showToast('URL updated');
    } else {
      await apiFetch('/urls', { method: 'POST', body: JSON.stringify(payload) });
      showToast('URL added');
    }
    closeModal('add-modal');
    await loadUrls();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteUrl(id) {
  if (!confirm('Delete this URL and all its history?')) return;
  try {
    await apiFetch(`/urls/${id}`, { method: 'DELETE' });
    showToast('URL deleted');
    await loadUrls();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function toggleUrl(id) {
  try {
    await apiFetch(`/urls/${id}/toggle`, { method: 'PATCH' });
    await loadUrls();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// --- Modals ---
function openAddModal() {
  document.getElementById('modal-title').textContent = 'Add URL';
  document.getElementById('submit-btn').textContent = 'Add';
  document.getElementById('edit-id').value = '';
  document.getElementById('url-input').value = '';
  document.getElementById('interval-input').value = '300';
  document.getElementById('timeout-input').value = '10000';
  document.getElementById('add-modal').classList.remove('hidden');
}

function openEditModal(id) {
  const url = urls.find(u => u.id === id);
  if (!url) return;
  document.getElementById('modal-title').textContent = 'Edit URL';
  document.getElementById('submit-btn').textContent = 'Save';
  document.getElementById('edit-id').value = id;
  document.getElementById('url-input').value = url.url;
  document.getElementById('interval-input').value = url.interval_seconds;
  document.getElementById('timeout-input').value = url.timeout_ms;
  document.getElementById('add-modal').classList.remove('hidden');
}

function closeModal(modalId) {
  document.getElementById(modalId).classList.add('hidden');
  // Clear preview modal iframe when closing
  if (modalId === 'preview-modal') {
    document.getElementById('preview-modal-iframe').src = 'about:blank';
  }
}

// --- History ---
let historyUrlId = null;
let historyOffset = 0;
const historyLimit = 20;

async function openHistory(id) {
  historyUrlId = id;
  historyOffset = 0;
  const url = urls.find(u => u.id === id);
  document.getElementById('history-title').textContent = `History: ${url ? url.url : id}`;
  document.getElementById('history-modal').classList.remove('hidden');
  await loadHistory();
}

async function loadHistory() {
  try {
    const res = await apiFetch(`/urls/${historyUrlId}/history?limit=${historyLimit}&offset=${historyOffset}`);
    const tbody = document.getElementById('history-tbody');
    const { data, pagination } = res;

    if (data.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted)">No history yet</td></tr>';
    } else {
      tbody.innerHTML = data.map(h => `
        <tr>
          <td>${new Date(h.pinged_at + 'Z').toLocaleString()}</td>
          <td>${h.status_code != null ? h.status_code : '--'}</td>
          <td>${h.response_time != null ? h.response_time + 'ms' : '--'}</td>
          <td><span class="badge ${h.success ? 'badge-up' : 'badge-down'}">${h.success ? 'OK' : 'FAIL'}</span></td>
          <td style="color:var(--text-muted);font-size:12px">${h.error_message ? escapeHtml(h.error_message) : ''}</td>
        </tr>
      `).join('');
    }

    // Pagination
    const pagDiv = document.getElementById('history-pagination');
    const totalPages = Math.ceil(pagination.total / historyLimit);
    const currentPage = Math.floor(historyOffset / historyLimit) + 1;

    if (totalPages <= 1) {
      pagDiv.innerHTML = '';
    } else {
      let html = '';
      if (currentPage > 1) html += `<button class="btn btn-sm btn-secondary" onclick="historyPage(${historyOffset - historyLimit})">Prev</button>`;
      html += `<span class="meta" style="padding:4px 8px">Page ${currentPage} of ${totalPages}</span>`;
      if (currentPage < totalPages) html += `<button class="btn btn-sm btn-secondary" onclick="historyPage(${historyOffset + historyLimit})">Next</button>`;
      pagDiv.innerHTML = html;
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function historyPage(offset) {
  historyOffset = offset;
  loadHistory();
}

// Close modals on backdrop click
document.addEventListener('click', (e) => {
  if (e.target.classList.contains('modal')) {
    e.target.classList.add('hidden');
    // Clear preview iframe on backdrop close
    if (e.target.id === 'preview-modal') {
      document.getElementById('preview-modal-iframe').src = 'about:blank';
    }
  }
});

// --- Preview ---
function togglePreview(id) {
  const container = document.getElementById(`preview-${id}`);
  const iframe = document.getElementById(`preview-iframe-${id}`);
  const loading = document.getElementById(`preview-loading-${id}`);

  if (openPreviews.has(id)) {
    openPreviews.delete(id);
    container.classList.remove('open');
    iframe.src = '';
  } else {
    openPreviews.add(id);
    container.classList.add('open');
    loading.style.display = '';
    iframe.src = `/api/proxy/${id}`;
  }
}

function openPreviewModal(id) {
  const url = urls.find(u => u.id === id);
  document.getElementById('preview-title').textContent = `Preview: ${url ? url.url : id}`;
  document.getElementById('preview-modal-iframe').src = `/api/proxy/${id}`;
  document.getElementById('preview-modal').classList.remove('hidden');
}

// --- Init ---
loadUrls();
startAutoRefresh();

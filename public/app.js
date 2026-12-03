/**
 * @file: app.js
 * @description: Logika frontend SPA — auth, polling metrik, process list, chart rendering, service control, log viewer, cron CRUD, file manager
 * @dependencies: Chart.js (CDN), Lucide Icons (CDN)
 * @state: Stable
 * @last_updated: 2026-11-28 v1.0.0
 */

/* ==========================================
   SEGMENT: STATE & CONFIG
   ========================================== */

const APP = {
  token: localStorage.getItem('monyx_token') || null,
  pollInterval: null,
  pollRate: 5000, // 5 detik
  chart: null,
  chartData: {
    labels: [],
    temp: [],
    cpuUsage: [],
    ram: [],
    disk: []
  },
  maxChartPoints: 60, // 5 menit data
  chartRange: 'live',
  processSort: 'cpu',
  lastProcesses: [],
  logEventSource: null,
  lastLogs: []
};

/* ==========================================
   SEGMENT: UTILITY FUNCTIONS
   ========================================== */

/**
 * Fetch wrapper dengan JWT Bearer token.
 */
async function apiFetch(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...options.headers
  };

  if (APP.token) {
    headers['Authorization'] = `Bearer ${APP.token}`;
  }

  const res = await fetch(url, { ...options, headers });

  if (res.status === 401) {
    logout();
    throw new Error('Session expired');
  }

  return res;
}

/**
 * Format bytes ke human-readable string.
 */
function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

/**
 * Format bytes ke human-readable string (short, 2 decimal).
 */
function formatBytesShort(bytes) {
  if (bytes === 0) return '0 B/s';
  const k = 1024;
  const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

/**
 * Toast notification.
 */
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

/**
 * Tentukan class progress bar berdasarkan persentase.
 */
function getProgressClass(percent) {
  if (percent >= 90) return 'danger';
  if (percent >= 70) return 'warning';
  return 'safe';
}

/**
 * Tentukan status card ('safe' | 'warning' | 'critical') berdasarkan persentase.
 */
function getCardStatus(percent) {
  if (percent >= 90) return 'critical';
  if (percent >= 70) return 'warning';
  return 'safe';
}

/* ==========================================
   SEGMENT: AUTHENTICATION
   ========================================== */

async function login(username, password) {
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });

    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.error || 'Login failed');
    }

    APP.token = data.token;
    localStorage.setItem('monyx_token', data.token);
    showDashboard();
    showToast(`Welcome back, ${data.username}!`, 'success');
  } catch (err) {
    const errEl = document.getElementById('loginError');
    errEl.textContent = err.message;
    errEl.classList.add('show');
    setTimeout(() => errEl.classList.remove('show'), 3000);
  }
}

async function verifyToken() {
  if (!APP.token) return false;

  try {
    const res = await apiFetch('/api/auth/verify');
    const data = await res.json();
    return data.valid === true;
  } catch (_) {
    return false;
  }
}

function logout() {
  APP.token = null;
  localStorage.removeItem('monyx_token');
  stopPolling();
  document.getElementById('loginPage').style.display = '';
  document.getElementById('dashboard').classList.remove('active');
}

/* ==========================================
   SEGMENT: DASHBOARD INIT
   ========================================== */

function showDashboard() {
  document.getElementById('loginPage').style.display = 'none';
  document.getElementById('dashboard').classList.add('active');

  // Init Lucide icons
  if (window.lucide) lucide.createIcons();

  // Init chart
  initChart();

  // Start polling
  startPolling();

  // Load initial data
  fetchMetrics();
  fetchProcesses();
  fetchServices();
  fetchCronJobs();
  loadTelegramSettings();
  loadAlertThresholds();
  fetchModuleStatus();
}

/* ==========================================
   SEGMENT: METRICS POLLING
   ========================================== */

function startPolling() {
  stopPolling();
  APP.pollInterval = setInterval(() => {
    fetchMetrics();
    fetchProcesses();
  }, APP.pollRate);
}

function stopPolling() {
  if (APP.pollInterval) {
    clearInterval(APP.pollInterval);
    APP.pollInterval = null;
  }
}

async function fetchMetrics() {
  try {
    const res = await apiFetch('/api/metrics');
    const data = await res.json();
    APP.lastMetricsData = data;
    updateMetricsUI(data);
  } catch (err) {
    console.error('[Metrics] Fetch error:', err.message);
  }
}

function updateMetricsUI(data) {
  // CPU Temperature
  const temp = data.cpu.temp;
  document.getElementById('cpuTempValue').textContent = temp.toFixed(1);
  document.getElementById('cpuTempSource').textContent = `${data.cpu.source} · ${getCardStatus(Math.min(temp, 100))}`;
  const tempPercent = Math.min((temp / 100) * 100, 100);
  const tempBar = document.getElementById('cpuTempBar');
  tempBar.style.width = tempPercent + '%';
  tempBar.className = `progress-fill ${getProgressClass(tempPercent)}`;
  const cardTemp = document.getElementById('cardTemp');
  if (cardTemp) cardTemp.dataset.status = getCardStatus(tempPercent);

  // CPU Usage
  const cpuPct = data.cpuUsage ? data.cpuUsage.totalPercent : 0;
  const cpuEl = document.getElementById('cpuUsageValue');
  if (cpuEl) {
    cpuEl.textContent = cpuPct.toFixed(1);
    const cpuBar = document.getElementById('cpuUsageBar');
    if (cpuBar) {
      cpuBar.style.width = cpuPct + '%';
      cpuBar.className = `progress-fill ${getProgressClass(cpuPct)}`;
    }
    const cpuModel = document.getElementById('cpuModelDetail');
    if (cpuModel && data.cpuUsage) cpuModel.textContent = data.cpuUsage.model;
    const cardCpu = document.getElementById('cardCpu');
    if (cardCpu) cardCpu.dataset.status = getCardStatus(cpuPct);
  }

  // RAM + Swap / Cache breakdown
  const ramPct = data.memory.percent;
  document.getElementById('ramValue').textContent = ramPct.toFixed(1);
  document.getElementById('ramDetail').textContent =
    `${formatBytes(data.memory.used)} / ${formatBytes(data.memory.total)}`;
  const ramExtra = document.getElementById('ramExtraDetail');
  if (ramExtra) {
    const cacheTotal = (data.memory.buffers || 0) + (data.memory.cached || 0);
    const swap = data.memory.swap;
    const swapText = swap && swap.total > 0
      ? `Swap ${formatBytes(swap.used)}/${formatBytes(swap.total)}`
      : 'No Swap';
    ramExtra.textContent = `Cache ${formatBytes(cacheTotal)} · ${swapText}`;
  }
  const ramBar = document.getElementById('ramBar');
  ramBar.style.width = ramPct + '%';
  ramBar.className = `progress-fill ${getProgressClass(ramPct)}`;
  const cardRam = document.getElementById('cardRam');
  if (cardRam) cardRam.dataset.status = getCardStatus(ramPct);

  // Per-core CPU, governor & throttling
  const govEl = document.getElementById('cpuGovernor');
  if (govEl && data.cpuUsage?.governor) {
    const maxStr = data.cpuUsage.maxMhz ? ` · max ${data.cpuUsage.maxMhz} MHz` : '';
    govEl.textContent = `${data.cpuUsage.governor}${maxStr}`;
  }
  const throttleEl = document.getElementById('cpuThrottleBadge');
  if (throttleEl) {
    throttleEl.style.display = data.cpuUsage?.throttled ? '' : 'none';
  }
  const coresGrid = document.getElementById('cpuCoresGrid');
  if (coresGrid && data.cpuUsage?.cores?.length > 0) {
    coresGrid.innerHTML = data.cpuUsage.cores.map(c => `
      <div class="core-item">
        <div class="core-top">
          <span class="core-name">C${c.core}</span>
          <span class="core-mhz">${c.mhz ? c.mhz + ' MHz' : '—'}</span>
          <span class="core-pct">${Number(c.percent).toFixed(0)}%</span>
        </div>
        <div class="progress-bar" style="margin-top:0">
          <div class="progress-fill ${getProgressClass(c.percent)}" style="width:${Math.min(c.percent, 100)}%"></div>
        </div>
      </div>
    `).join('');
  }

  // OOM Killer indicator
  const oomBadge = document.getElementById('oomBadge');
  if (oomBadge) {
    const hasOom = Array.isArray(data.oomEvents) && data.oomEvents.length > 0;
    oomBadge.style.display = hasOom ? '' : 'none';
    if (hasOom) oomBadge.title = data.oomEvents[data.oomEvents.length - 1];
  }

  // Disk I/O summary
  if (data.diskIO) {
    const readEl = document.getElementById('diskReadSummary');
    const writeEl = document.getElementById('diskWriteSummary');
    if (readEl) readEl.textContent = `R ${formatBytesShort(data.diskIO.read_bytes_sec)}`;
    if (writeEl) writeEl.textContent = `W ${formatBytesShort(data.diskIO.write_bytes_sec)}`;
  }

  // Disk (use root partition)
  const rootDisk = data.disk.root || data.disk;
  const diskPct = rootDisk.percent || 0;
  document.getElementById('diskValue').textContent = diskPct.toFixed(1);
  document.getElementById('diskDetail').textContent =
    `${rootDisk.used} / ${rootDisk.total}`;
  const diskBar = document.getElementById('diskBar');
  diskBar.style.width = diskPct + '%';
  diskBar.className = `progress-fill ${getProgressClass(diskPct)}`;
  const cardDisk = document.getElementById('cardDisk');
  if (cardDisk) cardDisk.dataset.status = getCardStatus(diskPct);

  // Overall Server Health
  const maxMetric = Math.max(tempPercent, cpuPct, ramPct, diskPct);
  const healthState = maxMetric >= 90 ? 'critical' : maxMetric >= 70 ? 'warning' : 'healthy';
  const healthLabel = healthState === 'critical' ? 'Critical' : healthState === 'warning' ? 'Warning' : 'Healthy';
  const topDot = document.getElementById('serverHealthDot');
  const headerDot = document.getElementById('healthDot');
  const healthWord = document.getElementById('healthWord');
  if (topDot) topDot.className = `status-dot ${healthState}`;
  if (headerDot) headerDot.className = `status-dot ${healthState}`;
  if (healthWord) healthWord.textContent = healthLabel;

  // Render additional partitions if present
  const partListEl = document.getElementById('partitionsList');
  if (partListEl && data.disk.partitions && data.disk.partitions.length > 1) {
    partListEl.innerHTML = data.disk.partitions
      .filter(p => p.mountpoint !== '/')
      .map(p => `
        <div class="partition-item">
          <span class="part-mount">${escapeHtml(p.mountpoint)}</span>
          <span class="part-type tag-${p.type}">${p.type}</span>
          <span class="part-usage">${p.used}/${p.total} (${p.percent}%)</span>
          <div class="progress-bar" style="flex:1;min-width:60px;margin-top:0">
            <div class="progress-fill ${getProgressClass(p.percent)}" style="width:${p.percent}%"></div>
          </div>
        </div>
      `).join('');
    const partContainer = document.getElementById('partitionsContainer');
    if (partContainer) partContainer.style.display = '';
  } else if (partListEl) {
    partListEl.innerHTML = '';
    const partContainer = document.getElementById('partitionsContainer');
    if (partContainer) partContainer.style.display = 'none';
  }

  // Network — summary + all interfaces
  const primaryIface = data.network.interfaces.find(i => i.status === 'up' && i.type !== 'docker' && i.type !== 'veth') || data.network.interfaces[0];
  if (primaryIface) {
    const rxEl = document.getElementById('netRxSummary');
    const txEl = document.getElementById('netTxSummary');
    if (rxEl) rxEl.textContent = `↓ ${formatBytesShort(primaryIface.rx_bytes_sec)}`;
    if (txEl) txEl.textContent = `↑ ${formatBytesShort(primaryIface.tx_bytes_sec)}`;
  }

  // Render all network interfaces
  const netListEl = document.getElementById('networkList');
  if (netListEl && data.network.interfaces.length > 0) {
    const filterPhys = document.getElementById('filterPhysNet')?.checked;
    let interfacesToRender = data.network.interfaces;

    if (filterPhys) {
      interfacesToRender = interfacesToRender.filter(iface => {
        const name = iface.name.toLowerCase();
        return !name.startsWith('veth') &&
          !name.startsWith('br-') &&
          !name.startsWith('docker') &&
          name !== 'lo';
      });
    }

    netListEl.innerHTML = interfacesToRender.map(iface => `
      <div class="net-item">
        <div class="net-info">
          <span class="status-dot ${iface.status === 'up' ? 'healthy' : 'critical'}"></span>
          <span class="net-name">${escapeHtml(iface.name)}</span>
          <span class="net-type-tag">${escapeHtml(iface.type)}</span>
          <span class="net-ip">${escapeHtml(iface.ip || 'No IP')}</span>
        </div>
        <div class="net-rates">
          <span class="rx">↓ ${formatBytesShort(iface.rx_bytes_sec)}</span>
          <span class="tx" style="margin-left:12px">↑ ${formatBytesShort(iface.tx_bytes_sec)}</span>
        </div>
      </div>
    `).join('');
  }

  // System Info Bar
  if (data.system) {
    document.getElementById('uptimeValue').textContent = data.system.uptime.formatted;
    document.getElementById('loadValue').textContent =
      `${data.system.loadAvg['1m']} / ${data.system.loadAvg['5m']} / ${data.system.loadAvg['15m']}`;
    document.getElementById('cpuCoresValue').textContent = data.system.cpuCores;
    document.getElementById('platformValue').textContent = data.system.osRelease || `${data.system.platform} (${data.system.arch})`;
    document.getElementById('hostnameDisplay').textContent = data.system.hostname;
    // Board/kernel info
    const boardEl = document.getElementById('boardValue');
    if (boardEl) boardEl.textContent = data.system.boardName || '-';
    const kernelEl = document.getElementById('kernelValue');
    if (kernelEl) kernelEl.textContent = data.system.kernelVersion || '-';
  }

  // Update chart
  updateChart(temp, cpuPct, ramPct, diskPct);
}

/* ==========================================
   SEGMENT: PROCESS LIST
   ========================================== */

async function fetchProcesses() {
  try {
    const res = await apiFetch(`/api/processes?sort=${APP.processSort}&limit=15`);
    const data = await res.json();
    APP.lastProcesses = data.processes || [];
    renderProcesses();
  } catch (err) {
    console.error('[Processes] Fetch error:', err.message);
  }
}

function renderProcesses() {
  const tbody = document.getElementById('processTableBody');
  const countEl = document.getElementById('processCount');
  const query = (document.getElementById('processSearch')?.value || '').trim().toLowerCase();
  if (!tbody) return;

  const filtered = query
    ? APP.lastProcesses.filter(p => p.command.toLowerCase().includes(query) || String(p.pid).includes(query))
    : APP.lastProcesses;

  if (countEl) countEl.textContent = `${filtered.length} shown`;

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No matching processes.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(p => `
    <tr>
      <td>${p.pid}</td>
      <td class="process-name" title="${escapeHtml(p.command)}">${escapeHtml(p.command)}</td>
      <td class="right">${Number(p.cpu).toFixed(1)}%</td>
      <td class="right">${Number(p.mem).toFixed(1)}%</td>
      <td class="right">
        ${p.pid > 1 ? `<button class="btn-sm stop" onclick="killProcessPrompt(${p.pid}, '${escapeHtml(p.command.replace(/'/g, ''))}')">Kill</button>` : '—'}
      </td>
    </tr>
  `).join('');
}

async function killProcessPrompt(pid, command) {
  if (!confirm(`Terminate process PID ${pid} (${command}) with SIGTERM?`)) return;
  try {
    const res = await apiFetch(`/api/processes/${pid}/kill`, {
      method: 'POST',
      body: JSON.stringify({ signal: 'SIGTERM' })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`Process ${pid} terminated`, 'success');
      setTimeout(fetchProcesses, 500);
    } else {
      showToast(data.error || 'Failed to kill process', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

/* ==========================================
   SEGMENT: DOCKER MONITOR
   ========================================== */

async function fetchDockerContainers() {
  const container = document.getElementById('dockerList');
  if (!container) return;

  try {
    const res = await apiFetch('/api/docker/containers');
    const data = await res.json();

    if (!data.installed) {
      container.innerHTML = '<div class="empty-state">Docker is not installed on this server.</div>';
      return;
    }
    if (!data.available) {
      container.innerHTML = `<div class="empty-state">Docker daemon unreachable: ${escapeHtml(data.error || 'permission denied')}</div>`;
      return;
    }
    if (!data.containers || data.containers.length === 0) {
      container.innerHTML = '<div class="empty-state">No Docker containers found.</div>';
      return;
    }

    container.innerHTML = data.containers.map(c => {
      const running = c.state === 'running';
      return `
        <div class="service-item">
          <div class="service-info">
            <div class="service-badge ${running ? 'active' : 'inactive'}"></div>
            <div>
              <div class="service-name">${escapeHtml(c.name)} <span class="net-type-tag">${escapeHtml(c.image)}</span></div>
              <div class="service-status">${escapeHtml(c.status)}${running ? ` · CPU ${escapeHtml(c.cpu)} · MEM ${escapeHtml(c.mem)}` : ''}</div>
            </div>
          </div>
          <div class="service-actions">
            ${!running ? `<button class="btn-sm start" onclick="controlDocker('${escapeHtml(c.id)}','start')">Start</button>` : ''}
            ${running ? `<button class="btn-sm stop" onclick="controlDocker('${escapeHtml(c.id)}','stop')">Stop</button>` : ''}
            <button class="btn-sm restart" onclick="controlDocker('${escapeHtml(c.id)}','restart')">Restart</button>
            <button class="btn-sm" onclick="viewDockerLogs('${escapeHtml(c.id)}','${escapeHtml(c.name)}')">Logs</button>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-state">Error: ${escapeHtml(err.message)}</div>`;
  }
}

async function controlDocker(id, action) {
  try {
    const res = await apiFetch(`/api/docker/containers/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(`Container ${id}: ${action} successful`, 'success');
      setTimeout(fetchDockerContainers, 800);
    } else {
      showToast(data.error || `Failed to ${action} container`, 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function viewDockerLogs(id, name) {
  const modal = document.getElementById('mediaPreviewModal');
  const title = document.getElementById('previewTitle');
  const body = document.getElementById('previewBody');
  if (!modal || !title || !body) return;

  title.textContent = `Docker Logs: ${name}`;
  body.innerHTML = '<div class="spinner"></div>';
  modal.style.display = 'flex';

  try {
    const res = await apiFetch(`/api/docker/containers/${encodeURIComponent(id)}/logs?lines=100`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to fetch logs');
    body.innerHTML = `<pre class="preview-text">${escapeHtml(data.logs || 'No logs.')}</pre>`;
  } catch (err) {
    body.innerHTML = `<div style="color:var(--red-text);padding:1rem">${escapeHtml(err.message)}</div>`;
  }
}

/* ==========================================
   SEGMENT: CHART.JS INITIALIZATION
   ========================================== */

function initChart() {
  const ctx = document.getElementById('metricsChart');
  if (!ctx) return;

  if (APP.chart) APP.chart.destroy();

  APP.chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: APP.chartData.labels,
      datasets: [
        {
          label: 'CPU Temp (°C)',
          data: APP.chartData.temp,
          borderColor: '#ef4444',
          backgroundColor: 'rgba(239, 68, 68, 0.1)',
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.4,
          fill: true
        },
        {
          label: 'CPU Usage (%)',
          data: APP.chartData.cpuUsage,
          borderColor: '#f59e0b',
          backgroundColor: 'rgba(245, 158, 11, 0.1)',
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.4,
          fill: true
        },
        {
          label: 'RAM (%)',
          data: APP.chartData.ram,
          borderColor: '#06b6d4',
          backgroundColor: 'rgba(6, 182, 212, 0.1)',
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.4,
          fill: true
        },
        {
          label: 'Disk (%)',
          data: APP.chartData.disk,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.1)',
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.4,
          fill: true
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 300 },
      interaction: { intersect: false, mode: 'index' },
      plugins: {
        legend: {
          labels: {
            color: '#a1a1aa',
            font: { family: 'Inter', size: 11 },
            usePointStyle: true,
            pointStyle: 'circle'
          }
        },
        tooltip: {
          backgroundColor: '#18181b',
          titleColor: '#fafafa',
          bodyColor: '#a1a1aa',
          borderColor: '#27272a',
          borderWidth: 1,
          cornerRadius: 6,
          padding: 10
        }
      },
      scales: {
        x: {
          display: true,
          ticks: { color: '#71717a', font: { size: 10, family: 'JetBrains Mono' }, maxTicksLimit: 10 },
          grid: { color: 'rgba(255,255,255,0.03)' }
        },
        y: {
          display: true,
          min: 0,
          max: 100,
          ticks: { color: '#71717a', font: { size: 10, family: 'JetBrains Mono' }, stepSize: 25 },
          grid: { color: 'rgba(255,255,255,0.04)' }
        }
      }
    }
  });
}

function updateChart(temp, cpuUsage, ram, disk) {
  const now = new Date();
  const label = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  APP.chartData.labels.push(label);
  APP.chartData.temp.push(temp);
  APP.chartData.cpuUsage.push(cpuUsage);
  APP.chartData.ram.push(ram);
  APP.chartData.disk.push(disk);

  // Limit data points
  if (APP.chartData.labels.length > APP.maxChartPoints) {
    APP.chartData.labels.shift();
    APP.chartData.temp.shift();
    APP.chartData.cpuUsage.shift();
    APP.chartData.ram.shift();
    APP.chartData.disk.shift();
  }

  if (APP.chart && APP.chartRange === 'live') {
    APP.chart.data.labels = APP.chartData.labels;
    APP.chart.data.datasets[0].data = APP.chartData.temp;
    APP.chart.data.datasets[1].data = APP.chartData.cpuUsage;
    APP.chart.data.datasets[2].data = APP.chartData.ram;
    APP.chart.data.datasets[3].data = APP.chartData.disk;
    APP.chart.update('none');
  }
}

async function setChartRange(range) {
  APP.chartRange = range;
  document.querySelectorAll('#chartRangeGroup .range-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.range === range);
  });

  if (!APP.chart) return;

  if (range === 'live') {
    APP.chart.data.labels = APP.chartData.labels;
    APP.chart.data.datasets[0].data = APP.chartData.temp;
    APP.chart.data.datasets[1].data = APP.chartData.cpuUsage;
    APP.chart.data.datasets[2].data = APP.chartData.ram;
    APP.chart.data.datasets[3].data = APP.chartData.disk;
    APP.chart.update('none');
    return;
  }

  try {
    const res = await apiFetch(`/api/metrics/history?range=${encodeURIComponent(range)}`);
    const json = await res.json();
    const rows = json.data || [];

    APP.chart.data.labels = rows.map(r => {
      const d = new Date(r.timestamp * 1000);
      return range === '7d'
        ? d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit' })
        : d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    });
    APP.chart.data.datasets[0].data = rows.map(r => r.cpu_temp);
    APP.chart.data.datasets[1].data = rows.map(() => null); // CPU usage not stored in legacy schema
    APP.chart.data.datasets[2].data = rows.map(r => r.ram_percent);
    APP.chart.data.datasets[3].data = rows.map(r => r.disk_percent);
    APP.chart.update('none');
  } catch (err) {
    showToast(`Failed to load ${range} history: ${err.message}`, 'error');
  }
}

/* ==========================================
   SEGMENT: SERVICE MANAGEMENT
   ========================================== */

async function fetchServices() {
  try {
    const res = await apiFetch('/api/services');
    const data = await res.json();
    renderServices(data.services);

    if (data.whitelist) {
      populateLogServiceDropdown(data.whitelist);
    }
  } catch (err) {
    console.error('[Services] Fetch error:', err.message);
  }
}

function populateLogServiceDropdown(whitelist) {
  const dropdown = document.getElementById('logService');
  if (!dropdown) return;

  const currentValue = dropdown.value;
  dropdown.innerHTML = '<option value="">System Log</option>' +
    whitelist.map(svc => `<option value="${svc}">${escapeHtml(svc)}</option>`).join('');

  // Restore previous selected value if still in the whitelist
  if (whitelist.includes(currentValue)) {
    dropdown.value = currentValue;
  } else {
    dropdown.value = '';
  }
}

function renderServices(services) {
  const container = document.getElementById('serviceList');
  container.innerHTML = services.map(svc => `
    <div class="service-item">
      <div class="service-info">
        <div class="service-badge ${svc.active ? 'active' : 'inactive'}"></div>
        <div>
          <div class="service-name">${svc.name}</div>
          <div class="service-status">${svc.status}</div>
        </div>
      </div>
      <div class="service-actions">
        ${!svc.active ? `<button class="btn-sm start" onclick="controlService('${svc.name}','start')">Start</button>` : ''}
        ${svc.active ? `<button class="btn-sm stop" onclick="controlService('${svc.name}','stop')">Stop</button>` : ''}
        <button class="btn-sm restart" onclick="controlService('${svc.name}','restart')">Restart</button>
      </div>
    </div>
  `).join('');
}

async function controlService(name, action) {
  try {
    const res = await apiFetch(`/api/services/${name}/${action}`, { method: 'POST' });
    const data = await res.json();

    if (res.ok) {
      showToast(`${name}: ${action} successful`, 'success');
      setTimeout(fetchServices, 1000);
    } else {
      showToast(data.error || `Failed to ${action} ${name}`, 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

/* ==========================================
   SEGMENT: SECURITY & NETWORK AUDIT
   ========================================== */

async function fetchSecurityAudit() {
  try {
    const res = await apiFetch('/api/security/audit');
    const data = await res.json();
    renderSecurityAudit(data);
  } catch (err) {
    console.error('[Security] Audit error:', err.message);
  }
}

function renderSecurityAudit(data) {
  // Fail2ban badge
  const f2b = document.getElementById('fail2banBadge');
  if (f2b && data.fail2ban) {
    if (!data.fail2ban.installed) {
      f2b.textContent = 'Fail2ban: Not Installed';
      f2b.className = 'tag-badge';
    } else if (data.fail2ban.active) {
      const banCount = data.fail2ban.bannedIps?.length || 0;
      f2b.textContent = `Fail2ban: Active (${banCount} banned)`;
      f2b.className = banCount > 0 ? 'tag-badge warn' : 'tag-badge';
    } else {
      f2b.textContent = 'Fail2ban: Inactive';
      f2b.className = 'tag-badge danger';
    }
  }

  // SSH failed count badge
  const sshBadge = document.getElementById('sshFailedBadge');
  if (sshBadge && data.ssh) {
    const cnt = data.ssh.failedCount || 0;
    sshBadge.textContent = `SSH Failed: ${cnt}`;
    sshBadge.className = cnt >= 10 ? 'tag-badge danger' : cnt > 0 ? 'tag-badge warn' : 'tag-badge';
  }

  // Listening ports
  const portsBody = document.getElementById('portsTableBody');
  const portsCount = document.getElementById('portsCount');
  if (portsBody) {
    const ports = data.ports || [];
    if (portsCount) portsCount.textContent = `${ports.length} listening`;
    if (ports.length === 0) {
      portsBody.innerHTML = '<tr><td colspan="5" class="empty-state">No listening ports found.</td></tr>';
    } else {
      portsBody.innerHTML = ports.map(p => `
        <tr>
          <td>${escapeHtml(p.proto)}</td>
          <td>${escapeHtml(p.address)}</td>
          <td class="process-name">${escapeHtml(p.port)}</td>
          <td>${escapeHtml(p.process)} <span style="color:var(--text-muted)">(${escapeHtml(p.pid)})</span></td>
          <td class="right"><span class="tag-badge ${p.exposure === 'public' ? 'warn' : ''}">${escapeHtml(p.exposure)}</span></td>
        </tr>
      `).join('');
    }
  }

  // Active connections
  const connsBody = document.getElementById('connsTableBody');
  const connsCount = document.getElementById('connsCount');
  if (connsBody) {
    const conns = data.connections || [];
    if (connsCount) connsCount.textContent = `${conns.length} established`;
    if (conns.length === 0) {
      connsBody.innerHTML = '<tr><td colspan="3" class="empty-state">No established connections.</td></tr>';
    } else {
      connsBody.innerHTML = conns.map(c => `
        <tr>
          <td>${escapeHtml(c.proto)}</td>
          <td>${escapeHtml(c.local)}</td>
          <td class="process-name">${escapeHtml(c.remote)}</td>
        </tr>
      `).join('');
    }
  }

  // Recent SSH logins
  const loginsBody = document.getElementById('sshLoginsBody');
  if (loginsBody && data.ssh) {
    const logins = data.ssh.recentLogins || [];
    if (logins.length === 0) {
      loginsBody.innerHTML = '<tr><td colspan="3" class="empty-state">No recent SSH logins.</td></tr>';
    } else {
      loginsBody.innerHTML = logins.map(l => `
        <tr>
          <td class="process-name">${escapeHtml(l.user)}</td>
          <td>${escapeHtml(l.ip)}</td>
          <td>${escapeHtml(l.when)}</td>
        </tr>
      `).join('');
    }
  }

  // Recent failed SSH attempts
  const failedBody = document.getElementById('sshFailedBody');
  if (failedBody && data.ssh) {
    const failed = data.ssh.recentFailed || [];
    if (failed.length === 0) {
      failedBody.innerHTML = '<tr><td colspan="2" class="empty-state">No recent failed attempts.</td></tr>';
    } else {
      failedBody.innerHTML = failed.map(f => `
        <tr>
          <td class="process-name">${escapeHtml(f.ip)}</td>
          <td>${escapeHtml(f.user)}</td>
        </tr>
      `).join('');
    }
  }
}

/* ==========================================
   SEGMENT: MAINTENANCE & DIAGNOSTICS
   ========================================== */

async function runSystemDiagnose() {
  const container = document.getElementById('diagnoseList');
  if (!container) return;
  container.innerHTML = '<div class="empty-state"><div class="spinner"></div> Running diagnostics...</div>';

  try {
    const res = await apiFetch('/api/maintenance/diagnose');
    const data = await res.json();
    const findings = data.findings || [];

    container.innerHTML = findings.map(f => {
      const badgeCls = f.severity === 'critical' ? 'danger' : f.severity === 'warning' ? 'warn' : '';
      return `
        <div class="service-item">
          <div class="service-info" style="align-items:flex-start">
            <div class="service-badge ${f.severity === 'ok' ? 'active' : 'inactive'}" style="margin-top:5px"></div>
            <div>
              <div class="service-name">
                ${escapeHtml(f.title)}
                <span class="tag-badge ${badgeCls}" style="margin-left:6px">${escapeHtml(f.severity)}</span>
              </div>
              <div class="service-status" style="margin-top:3px">${escapeHtml(f.detail)}</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:4px">Fix: ${escapeHtml(f.fixTip)}</div>
            </div>
          </div>
          ${f.quickFix ? `<div class="service-actions"><button class="btn-sm start" onclick="executeQuickFix('${escapeHtml(f.quickFix)}')">Quick Fix</button></div>` : ''}
        </div>
      `;
    }).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-state">Error: ${escapeHtml(err.message)}</div>`;
  }
}

async function executeQuickFix(fixId) {
  try {
    showToast(`Running quick fix (${fixId})...`, 'info');
    const res = await apiFetch('/api/maintenance/diagnose/fix', {
      method: 'POST',
      body: JSON.stringify({ fixId })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Quick fix applied!', 'success');
      runSystemDiagnose();
    } else {
      showToast(data.error || 'Quick fix failed', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function scanCleanerTargets() {
  const container = document.getElementById('cleanerList');
  const totalEl = document.getElementById('cleanerTotalSize');
  if (!container) return;
  container.innerHTML = '<div class="empty-state"><div class="spinner"></div> Scanning safe targets...</div>';

  try {
    const res = await apiFetch('/api/maintenance/cleaner/scan');
    const data = await res.json();
    const targets = data.targets || [];
    if (totalEl) totalEl.textContent = `Reclaimable: ${formatBytes(data.totalBytes || 0)}`;

    container.innerHTML = targets.map(t => `
      <label class="service-item" style="cursor:pointer">
        <div class="service-info">
          <input type="checkbox" class="cleaner-checkbox" value="${escapeHtml(t.id)}" ${t.sizeBytes > 0 ? 'checked' : ''} style="accent-color:var(--blue);width:15px;height:15px">
          <div>
            <div class="service-name">${escapeHtml(t.label)}</div>
            <div class="service-status">${escapeHtml(t.safeNote)}</div>
          </div>
        </div>
        <span class="tag-badge">${formatBytes(t.sizeBytes)}</span>
      </label>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-state">Error: ${escapeHtml(err.message)}</div>`;
  }
}

async function runDeepClean() {
  const selected = Array.from(document.querySelectorAll('.cleaner-checkbox:checked')).map(el => el.value);
  if (selected.length === 0) {
    showToast('Select at least one target to clean.', 'error');
    return;
  }
  if (!confirm(`Safely clean ${selected.length} selected target(s)? Production folders will not be touched.`)) return;

  try {
    showToast('Cleaning selected targets...', 'info');
    const res = await apiFetch('/api/maintenance/cleaner/run', {
      method: 'POST',
      body: JSON.stringify({ targets: selected })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Deep clean completed!', 'success');
      scanCleanerTargets();
    } else {
      showToast(data.error || 'Clean failed', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function fetchSystemUpdates(refresh = false) {
  const tbody = document.getElementById('updatesTableBody');
  const rebootBadge = document.getElementById('rebootRequiredBadge');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="4" class="empty-state"><div class="spinner"></div> Checking APT updates...</td></tr>';

  try {
    const res = await apiFetch(`/api/maintenance/updates?refresh=${refresh ? '1' : '0'}`);
    const data = await res.json();
    if (rebootBadge) rebootBadge.style.display = data.rebootRequired ? '' : 'none';

    const updates = data.updates || [];
    if (updates.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty-state">System is up to date.</td></tr>';
      return;
    }

    tbody.innerHTML = updates.map(u => `
      <tr>
        <td class="process-name">${escapeHtml(u.name)}</td>
        <td>${escapeHtml(u.current)}</td>
        <td>${escapeHtml(u.candidate)}</td>
        <td class="right"><span class="tag-badge ${u.security ? 'danger' : ''}">${u.security ? 'security' : 'update'}</span></td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-state">Error: ${escapeHtml(err.message)}</td></tr>`;
  }
}

async function runSystemUpgrade() {
  if (!confirm('Run apt-get upgrade -y on this server?')) return;
  try {
    showToast('Upgrading packages... this may take a minute.', 'info');
    const res = await apiFetch('/api/maintenance/updates/upgrade', { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast('System upgrade completed!', 'success');
      fetchSystemUpdates(false);
    } else {
      showToast(data.error || 'Upgrade failed', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function searchAptPackages() {
  const q = (document.getElementById('pkgSearchInput')?.value || '').trim();
  const container = document.getElementById('pkgSearchResults');
  if (!container) return;
  if (q.length < 2) {
    showToast('Enter at least 2 characters to search.', 'error');
    return;
  }

  container.innerHTML = '<div class="empty-state"><div class="spinner"></div> Searching APT...</div>';
  try {
    const res = await apiFetch(`/api/maintenance/packages/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    const pkgs = data.packages || [];
    if (pkgs.length === 0) {
      container.innerHTML = '<div class="empty-state">No matching packages found.</div>';
      return;
    }

    container.innerHTML = pkgs.map(p => `
      <div class="service-item">
        <div class="service-info">
          <div class="service-badge ${p.installed ? 'active' : 'inactive'}"></div>
          <div>
            <div class="service-name">${escapeHtml(p.name)}</div>
            <div class="service-status">${escapeHtml(p.description)}</div>
          </div>
        </div>
        <div class="service-actions">
          ${!p.installed ? `<button class="btn-sm start" onclick="installAptPackage('${escapeHtml(p.name)}')">Install</button>` : ''}
          ${p.installed && !p.protected ? `<button class="btn-sm stop" onclick="uninstallAptPackage('${escapeHtml(p.name)}')">Uninstall</button>` : ''}
          ${p.installed && p.protected ? `<span class="tag-badge">Protected</span>` : ''}
        </div>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-state">Error: ${escapeHtml(err.message)}</div>`;
  }
}

async function installAptPackage(name) {
  if (!confirm(`Install package "${name}"?`)) return;
  try {
    showToast(`Installing ${name}...`, 'info');
    const res = await apiFetch('/api/maintenance/packages/install', {
      method: 'POST',
      body: JSON.stringify({ name })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`Installed ${name}`, 'success');
      searchAptPackages();
    } else {
      showToast(data.error || 'Install failed', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function uninstallAptPackage(name) {
  if (!confirm(`Uninstall package "${name}"?`)) return;
  try {
    showToast(`Removing ${name}...`, 'info');
    const res = await apiFetch('/api/maintenance/packages/uninstall', {
      method: 'POST',
      body: JSON.stringify({ name })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`Removed ${name}`, 'success');
      searchAptPackages();
    } else {
      showToast(data.error || 'Uninstall failed', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

/* ==========================================
   SEGMENT: LOG VIEWER
   ========================================== */

async function fetchLogs() {
  const service = document.getElementById('logService').value;
  const lines = document.getElementById('logLines').value || 50;
  const output = document.getElementById('logOutput');

  output.innerHTML = '<div class="spinner"></div> Loading logs...';

  try {
    const res = await apiFetch(`/api/logs?service=${service}&lines=${lines}`);
    const data = await res.json();

    APP.lastLogs = data.logs || [];
    renderLogs();
  } catch (err) {
    output.innerHTML = `<span style="color:var(--red)">Error: ${escapeHtml(err.message)}</span>`;
  }
}

function renderLogs() {
  const output = document.getElementById('logOutput');
  const query = (document.getElementById('logSearch')?.value || '').trim().toLowerCase();
  if (!output) return;

  const filtered = query
    ? APP.lastLogs.filter(line => line.toLowerCase().includes(query))
    : APP.lastLogs;

  if (filtered.length > 0) {
    output.innerHTML = filtered
      .map((line, idx) => {
        const lower = line.toLowerCase();
        const cls = (lower.includes('error') || lower.includes('fail') || lower.includes('crit'))
          ? 'error'
          : (lower.includes('warn'))
            ? 'warn'
            : '';
        return `<div class="log-line ${cls}"><span class="log-line-num">${idx + 1}</span><span>${escapeHtml(line)}</span></div>`;
      })
      .join('');
    output.scrollTop = output.scrollHeight;
  } else {
    output.innerHTML = '<span style="color:var(--text-muted)">No matching logs found.</span>';
  }
}

function stopLiveLogs() {
  if (APP.logEventSource) {
    APP.logEventSource.close();
    APP.logEventSource = null;
  }
  const btn = document.getElementById('toggleLiveLogsBtn');
  if (btn) btn.classList.remove('active');
}

function toggleLiveLogs() {
  if (APP.logEventSource) {
    stopLiveLogs();
    showToast('Live log tail stopped', 'info');
    return;
  }

  const service = document.getElementById('logService').value;
  const btn = document.getElementById('toggleLiveLogsBtn');
  const url = `/api/logs/stream?service=${encodeURIComponent(service)}&token=${encodeURIComponent(APP.token)}`;

  APP.lastLogs = [];
  renderLogs();

  const es = new EventSource(url);
  APP.logEventSource = es;
  if (btn) btn.classList.add('active');

  es.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.line) {
        APP.lastLogs.push(payload.line);
        if (APP.lastLogs.length > 300) APP.lastLogs.shift();
        renderLogs();
      }
    } catch (_) {}
  };

  es.onerror = () => {
    stopLiveLogs();
    showToast('Live log stream disconnected', 'error');
  };
}

/* ==========================================
   SEGMENT: CRON MANAGEMENT
   ========================================== */

async function fetchCronJobs() {
  try {
    const res = await apiFetch('/api/cron');
    const data = await res.json();
    renderCronJobs(data.jobs);
  } catch (err) {
    console.error('[Cron] Fetch error:', err.message);
  }
}

function renderCronJobs(jobs) {
  const container = document.getElementById('cronList');

  if (jobs.length === 0) {
    container.innerHTML = '<div style="text-align:center;padding:2rem;color:var(--text-muted)">No cron jobs configured.</div>';
    return;
  }

  container.innerHTML = jobs.map(job => `
    <div class="cron-item">
      <div class="cron-schedule">${escapeHtml(job.schedule)}</div>
      <div class="cron-command">${escapeHtml(job.command)}</div>
      <div class="cron-actions">
        <button class="btn-sm stop" onclick="deleteCronJob(${job.id})">Delete</button>
      </div>
    </div>
  `).join('');
}

async function addCronJob() {
  const schedule = document.getElementById('cronSchedule').value.trim();
  const command = document.getElementById('cronCommand').value.trim();

  if (!schedule || !command) {
    showToast('Schedule and command are required.', 'error');
    return;
  }

  try {
    const res = await apiFetch('/api/cron', {
      method: 'POST',
      body: JSON.stringify({ schedule, command })
    });

    if (res.ok) {
      showToast('Cron job added successfully!', 'success');
      document.getElementById('cronSchedule').value = '';
      document.getElementById('cronCommand').value = '';
      fetchCronJobs();
    } else {
      const data = await res.json();
      showToast(data.error || 'Failed to add cron job.', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function deleteCronJob(id) {
  if (!confirm('Delete this cron job?')) return;

  try {
    const res = await apiFetch(`/api/cron/${id}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('Cron job deleted.', 'success');
      fetchCronJobs();
    } else {
      const data = await res.json();
      showToast(data.error || 'Failed to delete.', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

/* ==========================================
   SEGMENT: TELEGRAM SETTINGS
   ========================================== */

async function loadTelegramSettings() {
  try {
    const res = await apiFetch('/api/settings/telegram');
    const data = await res.json();
    document.getElementById('telegramChatId').value = data.chatId || '';
    document.getElementById('telegramToken').value = data.configured ? '' : '';
    document.getElementById('telegramToken').placeholder = data.configured
      ? '***configured*** (leave empty to keep)'
      : 'e.g. 123456:ABC-DEF...';
  } catch (_) { }
}

async function saveTelegramSettings() {
  const chatId = document.getElementById('telegramChatId').value.trim();
  const token = document.getElementById('telegramToken').value.trim();
  const hasPlaceholder = document.getElementById('telegramToken').placeholder.includes('configured');

  if (!chatId) {
    showToast('Chat ID is required.', 'error');
    return;
  }
  if (!token && !hasPlaceholder) {
    showToast('Bot Token is required.', 'error');
    return;
  }

  try {
    const res = await apiFetch('/api/settings/telegram', {
      method: 'PUT',
      body: JSON.stringify({ chatId, token: token || '***configured***' })
    });

    if (res.ok) {
      showToast('Telegram configuration saved!', 'success');
      loadTelegramSettings();
    } else {
      const data = await res.json();
      showToast(data.error || 'Failed to save.', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function testTelegramNotification() {
  try {
    const res = await apiFetch('/api/settings/telegram/test', { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast('Test notification sent!', 'success');
    } else {
      showToast(data.error || 'Test failed', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function loadAlertThresholds() {
  try {
    const res = await apiFetch('/api/settings/alerts');
    const data = await res.json();
    if (document.getElementById('alertRam')) document.getElementById('alertRam').value = data.ram ?? 90;
    if (document.getElementById('alertTemp')) document.getElementById('alertTemp').value = data.temp ?? 80;
    if (document.getElementById('alertDisk')) document.getElementById('alertDisk').value = data.disk ?? 90;
  } catch (_) {}
}

async function saveAlertThresholds() {
  const ram = Number(document.getElementById('alertRam')?.value || 90);
  const temp = Number(document.getElementById('alertTemp')?.value || 80);
  const disk = Number(document.getElementById('alertDisk')?.value || 90);

  try {
    const res = await apiFetch('/api/settings/alerts', {
      method: 'PUT',
      body: JSON.stringify({ ram, temp, disk })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Alert thresholds saved!', 'success');
    } else {
      showToast(data.error || 'Failed to save thresholds', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

/* ==========================================
   SEGMENT: TAB NAVIGATION
   ========================================== */

function switchTab(tabName) {
  // Update sidebar nav buttons
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  // Update tab panels
  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });

  // Load data for specific tabs
  if (tabName === 'services') fetchServices();
  if (tabName === 'docker') fetchDockerContainers();
  if (tabName === 'security') fetchSecurityAudit();
  if (tabName === 'maintenance') {
    runSystemDiagnose();
    scanCleanerTargets();
    fetchSystemUpdates(false);
  }
  if (tabName === 'cron') fetchCronJobs();
  if (tabName === 'files') fetchFiles();
}

/* ==========================================
   SEGMENT: EVENT LISTENERS
   ========================================== */

document.addEventListener('DOMContentLoaded', async () => {
  // Login form
  document.getElementById('loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const username = document.getElementById('username').value;
    const password = document.getElementById('password').value;
    login(username, password);
  });

  // Sidebar navigation
  document.getElementById('sidebarNav').addEventListener('click', (e) => {
    const tab = e.target.closest('.nav-item');
    if (tab) switchTab(tab.dataset.tab);
  });

  // Logout
  document.getElementById('logoutBtn').addEventListener('click', logout);

  // Refresh
  document.getElementById('refreshBtn').addEventListener('click', () => {
    fetchMetrics();
    fetchProcesses();
    showToast('Refreshed', 'info');
  });

  // Fetch logs & live search filter
  document.getElementById('fetchLogsBtn').addEventListener('click', () => {
    stopLiveLogs();
    fetchLogs();
  });
  document.getElementById('toggleLiveLogsBtn')?.addEventListener('click', toggleLiveLogs);
  document.getElementById('logSearch')?.addEventListener('input', renderLogs);

  // Chart range selector
  document.getElementById('chartRangeGroup')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.range-btn');
    if (btn && btn.dataset.range) setChartRange(btn.dataset.range);
  });

  // Process sort & filter
  document.getElementById('processSortGroup')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.range-btn');
    if (btn && btn.dataset.sort) {
      APP.processSort = btn.dataset.sort;
      document.querySelectorAll('#processSortGroup .range-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.sort === APP.processSort);
      });
      fetchProcesses();
    }
  });
  document.getElementById('processSearch')?.addEventListener('input', renderProcesses);

  // Docker refresh
  document.getElementById('refreshDockerBtn')?.addEventListener('click', () => {
    fetchDockerContainers();
    showToast('Docker list refreshed', 'info');
  });

  // Security audit refresh
  document.getElementById('refreshSecurityBtn')?.addEventListener('click', () => {
    fetchSecurityAudit();
    showToast('Security audit updated', 'info');
  });

  // Maintenance & Diagnostics listeners
  document.getElementById('runDiagnoseBtn')?.addEventListener('click', runSystemDiagnose);
  document.getElementById('scanCleanerBtn')?.addEventListener('click', scanCleanerTargets);
  document.getElementById('runCleanerBtn')?.addEventListener('click', runDeepClean);
  document.getElementById('checkUpdatesBtn')?.addEventListener('click', () => fetchSystemUpdates(true));
  document.getElementById('runUpgradeBtn')?.addEventListener('click', runSystemUpgrade);
  document.getElementById('pkgSearchBtn')?.addEventListener('click', searchAptPackages);
  document.getElementById('pkgSearchInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') searchAptPackages();
  });

  // Add cron
  document.getElementById('addCronBtn').addEventListener('click', addCronJob);

  // Save & Test Telegram + Alert Thresholds
  document.getElementById('saveTelegramBtn').addEventListener('click', saveTelegramSettings);
  document.getElementById('testTelegramBtn')?.addEventListener('click', testTelegramNotification);
  document.getElementById('saveAlertsBtn')?.addEventListener('click', saveAlertThresholds);

  // Network Interfaces filter listener
  document.getElementById('filterPhysNet')?.addEventListener('change', () => {
    if (APP.lastMetricsData) {
      updateMetricsUI(APP.lastMetricsData);
    }
  });

  // Module toggle — File Manager
  document.getElementById('moduleFileManager')?.addEventListener('change', (e) => {
    toggleModule('module_filemanager', e.target.checked ? '1' : '0');
  });

  // File Manager event listeners
  document.getElementById('fileRefreshBtn')?.addEventListener('click', () => fetchFiles());
  document.getElementById('fileMkdirBtn')?.addEventListener('click', createNewFolder);
  document.getElementById('fileUploadInput')?.addEventListener('change', handleFileUpload);
  document.getElementById('fileBreadcrumb')?.addEventListener('click', (e) => {
    const item = e.target.closest('.breadcrumb-item');
    if (item && item.dataset.path) {
      APP.currentFilePath = item.dataset.path;
      fetchFiles();
    }
  });

  // Init context menu & close preview handlers
  initFileContextEvents();
  document.getElementById('closePreviewBtn')?.addEventListener('click', closeMediaPreview);

  // Check existing session
  const valid = await verifyToken();
  if (valid) {
    showDashboard();
  }
});

/* ==========================================
   SEGMENT: SYSTEM POWER ACTION
   ========================================== */

async function systemPowerAction(action) {
  if (!confirm(`Are you absolutely sure you want to ${action} the server?`)) {
    return;
  }

  try {
    const res = await apiFetch(`/api/system/power/${action}`, { method: 'POST' });
    const data = await res.json();

    if (res.ok) {
      showToast(`Server action "${action}" initiated: ${data.output}`, 'success');
    } else {
      showToast(data.error || `Failed to initiate ${action}`, 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

/* ==========================================
   SEGMENT: MODULE MANAGEMENT
   ========================================== */

async function fetchModuleStatus() {
  try {
    const res = await apiFetch('/api/modules');
    const data = await res.json();
    const fm = data.modules?.module_filemanager === '1';

    // Update toggle checkbox
    const toggle = document.getElementById('moduleFileManager');
    if (toggle) toggle.checked = fm;

    // Show/hide Files tab
    const filesTab = document.getElementById('navItemFiles');
    if (filesTab) filesTab.style.display = fm ? '' : 'none';

    // Re-init Lucide icons for the newly visible tab
    if (fm && window.lucide) lucide.createIcons();
  } catch (err) {
    console.error('[Modules] Fetch error:', err.message);
  }
}

async function toggleModule(key, value) {
  try {
    const res = await apiFetch(`/api/modules/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value })
    });
    const data = await res.json();

    if (res.ok) {
      showToast(`Module ${value === '1' ? 'enabled' : 'disabled'}`, 'success');
      fetchModuleStatus();
    } else {
      showToast(data.error || 'Failed to toggle module', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

/* ==========================================
   SEGMENT: FILE MANAGER
   ========================================== */

// Track current file browsing path
APP.currentFilePath = '/mnt';
APP.selectedFileContext = null;

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let size = bytes;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return `${size.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatFileDate(isoStr) {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  return d.toLocaleDateString('id-ID', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
}

async function fetchFiles() {
  const wrapper = document.querySelector('.file-table-wrapper');
  if (wrapper) wrapper.classList.add('loading');

  try {
    const res = await apiFetch(`/api/files?path=${encodeURIComponent(APP.currentFilePath)}`);

    if (res.status === 403) {
      const data = await res.json();
      const tbody = document.getElementById('fileTableBody');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;padding:2rem;color:var(--text-muted)">${escapeHtml(data.error)}</td></tr>`;
      }
      return;
    }

    const data = await res.json();
    renderFiles(data.files, data.path);
  } catch (err) {
    console.error('[Files] Fetch error:', err.message);
    showToast(`Failed to load files: ${err.message}`, 'error');
  } finally {
    if (wrapper) wrapper.classList.remove('loading');
  }
}

function renderFiles(files, currentPath) {
  APP.currentFilePath = currentPath || APP.currentFilePath;

  // Render breadcrumb
  const bc = document.getElementById('fileBreadcrumb');
  if (bc) {
    const parts = APP.currentFilePath.split('/').filter(Boolean);
    let accumulated = '';
    let html = '';

    for (let i = 0; i < parts.length; i++) {
      accumulated += '/' + parts[i];
      const isLast = i === parts.length - 1;
      if (i > 0) html += '<span class="breadcrumb-sep">/</span>';
      html += `<span class="breadcrumb-item" data-path="${escapeHtml(accumulated)}">${isLast ? '/' : ''}${escapeHtml(parts[i])}</span>`;
    }

    bc.innerHTML = html;
  }

  // Render table
  const tbody = document.getElementById('fileTableBody');
  if (!tbody) return;

  if (!files || files.length === 0) {
    let parentRow = '';
    if (APP.currentFilePath !== '/mnt') {
      const parent = APP.currentFilePath.split('/').slice(0, -1).join('/') || '/mnt';
      parentRow = `
        <tr class="file-row" data-path="${escapeHtml(parent)}" data-type="directory" data-name="..">
          <td><span class="file-name is-dir"><i data-lucide="corner-left-up" class="file-icon"></i> ..</span></td>
          <td class="file-size">—</td>
          <td class="file-date">—</td>
          <td></td>
        </tr>`;
    }
    tbody.innerHTML = parentRow + `<tr><td colspan="4" class="empty-state">Empty directory</td></tr>`;
    if (window.lucide) lucide.createIcons();
    return;
  }

  let rows = '';
  if (APP.currentFilePath !== '/mnt') {
    const parent = APP.currentFilePath.split('/').slice(0, -1).join('/') || '/mnt';
    rows += `
      <tr class="file-row" data-path="${escapeHtml(parent)}" data-type="directory" data-name="..">
        <td><span class="file-name is-dir"><i data-lucide="corner-left-up" class="file-icon"></i> ..</span></td>
        <td class="file-size">—</td>
        <td class="file-date">—</td>
        <td></td>
      </tr>`;
  }

  for (const f of files) {
    const fullPath = APP.currentFilePath + '/' + f.name;
    const isDir = f.type === 'directory';
    const iconName = isDir ? 'folder' : getFileIcon(f.name);

    rows += `
      <tr class="file-row" data-path="${escapeHtml(fullPath)}" data-type="${isDir ? 'directory' : 'file'}" data-name="${escapeHtml(f.name)}">
        <td>
          <span class="file-name ${isDir ? 'is-dir' : ''}">
            <i data-lucide="${iconName}" class="file-icon"></i> ${escapeHtml(f.name)}
          </span>
        </td>
        <td class="file-size">${isDir ? '—' : formatFileSize(f.size)}</td>
        <td class="file-date">${formatFileDate(f.modified)}</td>
        <td>
          <div class="file-actions">
            ${!isDir ? `<button onclick="event.stopPropagation(); downloadFile('${escapeHtml(fullPath)}')" title="Download" aria-label="Download"><i data-lucide="download" style="width:12px;height:12px"></i></button>` : ''}
            ${!isDir ? `<button onclick="event.stopPropagation(); previewFile('${escapeHtml(fullPath)}', '${escapeHtml(f.name)}')" title="Preview" aria-label="Preview"><i data-lucide="eye" style="width:12px;height:12px"></i></button>` : ''}
            <button onclick="event.stopPropagation(); renameFilePrompt('${escapeHtml(fullPath)}', '${escapeHtml(f.name)}')" title="Rename" aria-label="Rename"><i data-lucide="pencil" style="width:12px;height:12px"></i></button>
            <button class="btn-delete" onclick="event.stopPropagation(); deleteFileConfirm('${escapeHtml(fullPath)}', '${escapeHtml(f.name)}')" title="Delete" aria-label="Delete"><i data-lucide="trash-2" style="width:12px;height:12px"></i></button>
          </div>
        </td>
      </tr>`;
  }

  tbody.innerHTML = rows;
  if (window.lucide) lucide.createIcons();
}

function getFileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  const icons = {
    pdf: 'file-text', doc: 'file-text', docx: 'file-text', txt: 'file-text', md: 'file-text',
    jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', svg: 'image', webp: 'image',
    mp4: 'film', mkv: 'film', avi: 'film', mov: 'film',
    mp3: 'music', wav: 'music', flac: 'music',
    zip: 'archive', tar: 'archive', gz: 'archive', rar: 'archive', '7z': 'archive',
    js: 'file-code', py: 'file-code', sh: 'file-code', json: 'file-code', yml: 'file-code', yaml: 'file-code',
    sql: 'database', db: 'database', sqlite: 'database',
    html: 'globe', css: 'globe', xml: 'globe',
    iso: 'disc', img: 'disc'
  };
  return icons[ext] || 'file';
}

function navigateToDir(dirPath) {
  APP.currentFilePath = dirPath;
  fetchFiles();
}

function downloadFile(filePath) {
  const url = `/api/files/download?path=${encodeURIComponent(filePath)}`;
  const a = document.createElement('a');
  a.href = url;
  a.setAttribute('download', '');

  apiFetch(url)
    .then(res => res.blob())
    .then(blob => {
      const blobUrl = URL.createObjectURL(blob);
      a.href = blobUrl;
      a.download = filePath.split('/').pop();
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    })
    .catch(err => showToast(`Download failed: ${err.message}`, 'error'));
}

async function createNewFolder() {
  const name = prompt('Enter new folder name:');
  if (!name || !name.trim()) return;

  const safeName = name.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  const fullPath = APP.currentFilePath + '/' + safeName;

  try {
    const res = await apiFetch('/api/files/mkdir', {
      method: 'POST',
      body: JSON.stringify({ path: fullPath })
    });
    const data = await res.json();

    if (res.ok) {
      showToast(`Folder "${safeName}" created`, 'success');
      fetchFiles();
    } else {
      showToast(data.error || 'Failed to create folder', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function renameFilePrompt(filePath, oldName) {
  const newName = prompt(`Rename "${oldName}" to:`, oldName);
  if (!newName || newName.trim() === oldName) return;

  const parentDir = filePath.substring(0, filePath.lastIndexOf('/'));
  const newPath = parentDir + '/' + newName.trim();

  try {
    const res = await apiFetch('/api/files/rename', {
      method: 'POST',
      body: JSON.stringify({ oldPath: filePath, newPath })
    });
    const data = await res.json();

    if (res.ok) {
      showToast(`Renamed to "${newName.trim()}"`, 'success');
      fetchFiles();
    } else {
      showToast(data.error || 'Rename failed', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function deleteFileConfirm(filePath, name) {
  if (!confirm(`Are you sure you want to delete "${name}"?`)) return;

  try {
    const res = await apiFetch(`/api/files?path=${encodeURIComponent(filePath)}`, {
      method: 'DELETE'
    });
    const data = await res.json();

    if (res.ok) {
      showToast(`Deleted "${name}"`, 'success');
      fetchFiles();
    } else {
      showToast(data.error || 'Delete failed', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function handleFileUpload(e) {
  const file = e.target.files[0];
  if (!file) return;

  if (file.size > 100 * 1024 * 1024) {
    showToast('File exceeds 100MB limit', 'error');
    e.target.value = '';
    return;
  }

  const formData = new FormData();
  formData.append('file', file);
  formData.append('path', APP.currentFilePath);

  try {
    showToast(`Uploading "${file.name}"...`, 'info');

    const headers = {};
    if (APP.token) {
      headers['Authorization'] = `Bearer ${APP.token}`;
    }

    const res = await fetch('/api/files/upload', {
      method: 'POST',
      headers,
      body: formData
    });
    const data = await res.json();

    if (res.ok) {
      showToast(`Uploaded "${data.filename}" (${formatFileSize(data.size)})`, 'success');
      fetchFiles();
    } else {
      showToast(data.error || 'Upload failed', 'error');
    }
  } catch (err) {
    showToast(`Upload error: ${err.message}`, 'error');
  }

  e.target.value = '';
}

async function previewFile(filePath, name) {
  const modal = document.getElementById('mediaPreviewModal');
  const title = document.getElementById('previewTitle');
  const body = document.getElementById('previewBody');

  if (!modal || !title || !body) return;

  title.textContent = `Preview: ${name}`;
  body.innerHTML = '<div class="spinner"></div>';
  modal.style.display = 'flex';

  const ext = name.split('.').pop().toLowerCase();
  const previewUrl = `/api/files/preview?path=${encodeURIComponent(filePath)}`;

  try {
    if (['jpg', 'jpeg', 'png', 'gif', 'svg', 'webp'].includes(ext)) {
      const res = await apiFetch(previewUrl);
      if (!res.ok) throw new Error('File not accessible');
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);

      body.innerHTML = `<img src="${blobUrl}" class="preview-image" alt="${escapeHtml(name)}">`;
      body.dataset.blobUrl = blobUrl;
    }
    else if (['mp4', 'webm', 'mkv', 'ogg'].includes(ext)) {
      const authenticatedUrl = `${previewUrl}&token=${encodeURIComponent(APP.token)}`;
      body.innerHTML = `
        <video src="${authenticatedUrl}" controls autoplay class="preview-video">
          Browser Anda tidak mendukung tag video.
        </video>`;
    }
    else if (['mp3', 'wav', 'flac', 'ogg'].includes(ext)) {
      const authenticatedUrl = `${previewUrl}&token=${encodeURIComponent(APP.token)}`;
      body.innerHTML = `
        <audio src="${authenticatedUrl}" controls autoplay class="preview-audio">
          Browser Anda tidak mendukung tag audio.
        </audio>`;
    }
    else if (['txt', 'md', 'json', 'log', 'conf', 'sh', 'yaml', 'yml', 'js', 'xml', 'css', 'html', 'sql'].includes(ext)) {
      const res = await apiFetch(previewUrl);
      if (!res.ok) throw new Error('File not accessible');
      const text = await res.text();
      body.innerHTML = `<pre class="preview-text">${escapeHtml(text)}</pre>`;
    }
    else {
      body.innerHTML = `
        <div class="preview-unsupported">
          <i data-lucide="file-warning" style="width:48px;height:48px;color:var(--text-muted)"></i>
          <p>Preview tidak tersedia untuk file ini (${ext.toUpperCase()})</p>
          <button class="btn-sm font-semibold" style="margin-top:1rem" onclick="downloadFile('${escapeHtml(filePath)}')">
            Download File (↓)
          </button>
        </div>`;
      if (window.lucide) lucide.createIcons();
    }
  } catch (err) {
    body.innerHTML = `
      <div style="color:var(--accent-red);text-align:center;padding:2rem">
        <p>Gagal memuat preview: ${escapeHtml(err.message)}</p>
      </div>`;
  }
}

function closeMediaPreview() {
  const modal = document.getElementById('mediaPreviewModal');
  const body = document.getElementById('previewBody');
  if (!modal || !body) return;

  const video = body.querySelector('video');
  const audio = body.querySelector('audio');
  if (video) video.pause();
  if (audio) audio.pause();

  if (body.dataset.blobUrl) {
    URL.revokeObjectURL(body.dataset.blobUrl);
    delete body.dataset.blobUrl;
  }

  body.innerHTML = '';
  modal.style.display = 'none';
}

function initFileContextEvents() {
  const tbody = document.getElementById('fileTableBody');
  const contextMenu = document.getElementById('fileContextMenu');

  if (!tbody || !contextMenu) return;

  tbody.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.file-row');
    if (!row) return;

    e.preventDefault();

    const path = row.getAttribute('data-path');
    const type = row.getAttribute('data-type');
    const name = row.getAttribute('data-name');

    // Skip parent directory link ".." from showing context menu
    if (name === '..') return;

    APP.selectedFileContext = { path, type, name };

    contextMenu.style.top = `${e.pageY}px`;
    contextMenu.style.left = `${e.pageX}px`;
    contextMenu.style.display = 'block';
  });

  document.addEventListener('click', () => {
    contextMenu.style.display = 'none';
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      contextMenu.style.display = 'none';
    }
  });

  tbody.addEventListener('dblclick', (e) => {
    const row = e.target.closest('.file-row');
    if (!row) return;

    const path = row.getAttribute('data-path');
    const type = row.getAttribute('data-type');
    const name = row.getAttribute('data-name');

    if (type === 'directory') {
      navigateToDir(path);
    } else {
      previewFile(path, name);
    }
  });

  tbody.addEventListener('click', (e) => {
    const row = e.target.closest('.file-row');
    if (!row || e.target.closest('button') || e.target.closest('.file-actions')) return;

    const path = row.getAttribute('data-path');
    const type = row.getAttribute('data-type');

    if (type === 'directory') {
      navigateToDir(path);
    }
  });

  document.getElementById('ctxOpenBtn')?.addEventListener('click', () => {
    if (!APP.selectedFileContext) return;
    const { path, type, name } = APP.selectedFileContext;
    if (type === 'directory') {
      navigateToDir(path);
    } else {
      previewFile(path, name);
    }
  });

  document.getElementById('ctxDownloadBtn')?.addEventListener('click', () => {
    if (!APP.selectedFileContext || APP.selectedFileContext.type === 'directory') return;
    downloadFile(APP.selectedFileContext.path);
  });

  document.getElementById('ctxRenameBtn')?.addEventListener('click', () => {
    if (!APP.selectedFileContext) return;
    renameFilePrompt(APP.selectedFileContext.path, APP.selectedFileContext.name);
  });

  document.getElementById('ctxDeleteBtn')?.addEventListener('click', () => {
    if (!APP.selectedFileContext) return;
    deleteFileConfirm(APP.selectedFileContext.path, APP.selectedFileContext.name);
  });
}

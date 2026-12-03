/**
 * @file: systemMaintenance.js
 * @description: Safe Deep Storage Cleaner, System Update Monitor/Action, Package Manager (apt),
 *               dan System Diagnose + Fix Tips dengan guardrails ketat.
 * @dependencies: child_process, fs, os, services/sysInfo
 * @state: Stable
 * @last_updated: 2026-12-04 v1.5.0
 */

const { execSync, exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const sysInfo = require('./sysInfo');

const IS_LINUX = os.platform() === 'linux';

// Paket kritis sistem yang dilarang untuk di-uninstall dari UI
const PROTECTED_PACKAGES = new Set([
  'systemd', 'init', 'bash', 'dash', 'coreutils', 'libc6', 'apt', 'dpkg',
  'sudo', 'openssh-server', 'openssh-client', 'ssh', 'nodejs', 'npm',
  'sqlite3', 'iproute2', 'net-tools', 'network-manager', 'ufw'
]);

function isProtectedPackage(pkg) {
  if (PROTECTED_PACKAGES.has(pkg)) return true;
  if (/^(linux-image|linux-headers|armbian-|systemd-|libpam|libssl)/.test(pkg)) return true;
  return false;
}

function isAptBusy() {
  if (!IS_LINUX) return false;
  try {
    execSync('fuser /var/lib/dpkg/lock-frontend /var/lib/apt/lists/lock >/dev/null 2>&1', { timeout: 2000 });
    return true;
  } catch (_) {
    return false;
  }
}

/* ==========================================
   SEGMENT: SAFE DEEP STORAGE CLEANER
   ========================================== */

function getDirBytes(dirPath) {
  try {
    const out = execSync(`du -sb ${dirPath} 2>/dev/null | awk '{print $1}'`, { encoding: 'utf8', timeout: 4000 }).trim();
    return parseInt(out, 10) || 0;
  } catch (_) {
    return 0;
  }
}

function scanCleanableStorage() {
  if (!IS_LINUX) {
    return {
      targets: [
        { id: 'journald', label: 'Systemd Journal Logs (>50MB)', sizeBytes: 148 * 1024 * 1024, safeNote: 'Keeps latest 50MB logs' },
        { id: 'apt_cache', label: 'APT Package Cache', sizeBytes: 86 * 1024 * 1024, safeNote: 'Cached .deb installers only' },
        { id: 'old_logs', label: 'Rotated Old Logs (*.gz, *.1)', sizeBytes: 24 * 1024 * 1024, safeNote: 'Never touches active .log files' },
        { id: 'tmp_old', label: 'Stale /tmp Files (>7 days)', sizeBytes: 12 * 1024 * 1024, safeNote: 'Skips sockets & lock files' },
        { id: 'apt_autoremove', label: 'Unused APT Dependencies', sizeBytes: 42 * 1024 * 1024, safeNote: 'Orphaned library packages' },
        { id: 'docker_dangling', label: 'Docker Dangling Images & Build Cache', sizeBytes: 210 * 1024 * 1024, safeNote: 'Never touches active containers or volumes' }
      ],
      totalBytes: 522 * 1024 * 1024,
      source: 'mock'
    };
  }

  const targets = [];

  // 1. Journald usage
  let journalBytes = 0;
  try {
    const jOut = execSync('journalctl --disk-usage 2>/dev/null', { encoding: 'utf8', timeout: 3000 });
    const m = jOut.match(/([\d.]+)([KMGTP]?)/i);
    if (m) {
      const val = parseFloat(m[1]);
      const unit = (m[2] || '').toUpperCase();
      const mult = unit === 'G' ? 1024 ** 3 : unit === 'M' ? 1024 ** 2 : unit === 'K' ? 1024 : 1;
      journalBytes = Math.max(0, Math.round(val * mult) - 50 * 1024 * 1024);
    }
  } catch (_) {}
  targets.push({ id: 'journald', label: 'Systemd Journal Logs (>50MB)', sizeBytes: journalBytes, safeNote: 'Keeps latest 50MB logs' });

  // 2. APT Cache
  const aptBytes = getDirBytes('/var/cache/apt/archives');
  targets.push({ id: 'apt_cache', label: 'APT Package Cache', sizeBytes: aptBytes, safeNote: 'Cached .deb installers only' });

  // 3. Rotated logs in /var/log
  let oldLogsBytes = 0;
  try {
    const lOut = execSync('find /var/log -type f \\( -name "*.gz" -o -name "*.[0-9]" \\) -printf "%s\\n" 2>/dev/null | awk "{s+=\\$1} END {print s+0}"', {
      encoding: 'utf8', timeout: 4000
    }).trim();
    oldLogsBytes = parseInt(lOut, 10) || 0;
  } catch (_) {}
  targets.push({ id: 'old_logs', label: 'Rotated Old Logs (*.gz, *.1)', sizeBytes: oldLogsBytes, safeNote: 'Never touches active .log files' });

  // 4. Stale /tmp files (> 7 days)
  let tmpBytes = 0;
  try {
    const tOut = execSync('find /tmp -type f -mtime +7 ! -name "*.sock" ! -name "*.lock" -printf "%s\\n" 2>/dev/null | awk "{s+=\\$1} END {print s+0}"', {
      encoding: 'utf8', timeout: 4000
    }).trim();
    tmpBytes = parseInt(tOut, 10) || 0;
  } catch (_) {}
  targets.push({ id: 'tmp_old', label: 'Stale /tmp Files (>7 days)', sizeBytes: tmpBytes, safeNote: 'Skips sockets & lock files' });

  // 5. NPM cache
  const npmBytes = getDirBytes('/root/.npm/_cacache');
  targets.push({ id: 'npm_cache', label: 'NPM Cache', sizeBytes: npmBytes, safeNote: 'Re-downloaded on demand' });

  // 6. Docker dangling (if docker installed)
  try {
    execSync('which docker 2>/dev/null', { timeout: 1500 });
    targets.push({ id: 'docker_dangling', label: 'Docker Dangling Images & Build Cache', sizeBytes: 0, safeNote: 'Never touches active containers or volumes' });
  } catch (_) {}

  const totalBytes = targets.reduce((acc, t) => acc + t.sizeBytes, 0);
  return { targets, totalBytes, source: 'linux' };
}

function executeDeepClean(targetIds = []) {
  return new Promise((resolve, reject) => {
    const allowed = new Set(['journald', 'apt_cache', 'old_logs', 'tmp_old', 'npm_cache', 'docker_dangling', 'apt_autoremove']);
    const selected = (Array.isArray(targetIds) ? targetIds : []).filter(id => allowed.has(id));
    if (selected.length === 0) {
      return reject(new Error('No valid clean targets selected.'));
    }

    if (!IS_LINUX) {
      return resolve({ success: true, cleaned: selected, output: `[Mock] Safely cleaned: ${selected.join(', ')}` });
    }

    const cmds = [];
    if (selected.includes('journald')) cmds.push('journalctl --vacuum-size=50M');
    if (selected.includes('apt_cache')) cmds.push('apt-get clean');
    if (selected.includes('apt_autoremove')) cmds.push('DEBIAN_FRONTEND=noninteractive apt-get autoremove -y');
    if (selected.includes('old_logs')) cmds.push('find /var/log -type f \\( -name "*.gz" -o -name "*.[0-9]" \\) -delete');
    if (selected.includes('tmp_old')) cmds.push('find /tmp -type f -mtime +7 ! -name "*.sock" ! -name "*.lock" -delete');
    if (selected.includes('npm_cache')) cmds.push('npm cache clean --force');
    if (selected.includes('docker_dangling')) cmds.push('docker image prune -f && docker builder prune -f');

    exec(cmds.join(' && '), { timeout: 60000, maxBuffer: 1024 * 512 }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error((stderr || err.message).trim()));
      }
      resolve({ success: true, cleaned: selected, output: stdout.trim() || 'Clean completed.' });
    });
  });
}

/* ==========================================
   SEGMENT: SYSTEM UPDATE MONITOR & ACTIONS
   ========================================== */

function getSystemUpdates(refresh = false) {
  if (!IS_LINUX) {
    return {
      rebootRequired: false,
      aptBusy: false,
      updates: [
        { name: 'openssl', current: '3.0.11-1', candidate: '3.0.13-1', security: true },
        { name: 'curl', current: '7.88.1-10', candidate: '7.88.1-12', security: false }
      ],
      source: 'mock'
    };
  }

  const aptBusy = isAptBusy();
  const rebootRequired = fs.existsSync('/var/run/reboot-required');

  if (refresh && !aptBusy) {
    try {
      execSync('apt-get update -qq 2>/dev/null', { timeout: 45000 });
    } catch (_) {}
  }

  const updates = [];
  try {
    const out = execSync('apt list --upgradable 2>/dev/null | tail -n +2', { encoding: 'utf8', timeout: 10000 });
    for (const line of out.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // Format: pkg/suite version arch [upgradable from: old_ver]
      const m = trimmed.match(/^([^/\s]+)\/(\S+)\s+(\S+)\s+\S+\s+\[upgradable from:\s+([^\]]+)\]/);
      if (!m) continue;
      updates.push({
        name: m[1],
        suite: m[2],
        candidate: m[3],
        current: m[4],
        security: m[2].toLowerCase().includes('security')
      });
    }
  } catch (_) {}

  return { rebootRequired, aptBusy, updates, source: 'apt' };
}

function runSystemUpgrade() {
  return new Promise((resolve, reject) => {
    if (!IS_LINUX) {
      return resolve({ success: true, output: '[Mock] System packages upgraded successfully.' });
    }
    if (isAptBusy()) {
      return reject(new Error('APT/dpkg lock is currently busy. Try again shortly.'));
    }

    exec(
      'DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y',
      { timeout: 180000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).trim()));
        resolve({ success: true, output: stdout.trim().slice(-2000) });
      }
    );
  });
}

/* ==========================================
   SEGMENT: PACKAGE MANAGER (INSTALL / UNINSTALL)
   ========================================== */

function searchPackages(query) {
  const clean = (query || '').trim().replace(/[^a-zA-Z0-9.+_-]/g, '');
  if (!clean || clean.length < 2) {
    throw new Error('Search query must be at least 2 characters.');
  }

  if (!IS_LINUX) {
    return [
      { name: 'htop', description: 'interactive processes viewer', installed: true, protected: false },
      { name: 'ncdu', description: 'NCurses disk usage', installed: false, protected: false },
      { name: 'nodejs', description: 'evented I/O for V8 javascript', installed: true, protected: true }
    ].filter(p => p.name.includes(clean) || p.description.includes(clean));
  }

  const out = execSync(`apt-cache search --names-only "${clean}" 2>/dev/null | head -n 20`, {
    encoding: 'utf8',
    timeout: 6000
  });

  const results = [];
  for (const line of out.split('\n')) {
    const idx = line.indexOf(' - ');
    if (idx === -1) continue;
    const name = line.slice(0, idx).trim();
    const description = line.slice(idx + 3).trim();
    let installed = false;
    try {
      const st = execSync(`dpkg-query -W -f='\${Status}' ${name} 2>/dev/null`, { encoding: 'utf8', timeout: 1500 });
      installed = st.includes('install ok installed');
    } catch (_) {}
    results.push({ name, description, installed, protected: isProtectedPackage(name) });
  }
  return results;
}

function installPackage(pkgName) {
  return new Promise((resolve, reject) => {
    const pkg = (pkgName || '').trim();
    if (!/^[a-zA-Z0-9.+_-]+$/.test(pkg)) {
      return reject(new Error('Invalid package name.'));
    }
    if (!IS_LINUX) {
      return resolve({ success: true, pkg, output: `[Mock] Installed ${pkg}` });
    }
    if (isAptBusy()) {
      return reject(new Error('APT/dpkg lock is currently busy.'));
    }

    exec(`DEBIAN_FRONTEND=noninteractive apt-get install -y ${pkg}`, { timeout: 180000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve({ success: true, pkg, output: stdout.trim().slice(-1500) });
    });
  });
}

function uninstallPackage(pkgName) {
  return new Promise((resolve, reject) => {
    const pkg = (pkgName || '').trim();
    if (!/^[a-zA-Z0-9.+_-]+$/.test(pkg)) {
      return reject(new Error('Invalid package name.'));
    }
    if (isProtectedPackage(pkg)) {
      return reject(new Error(`Package "${pkg}" is protected and cannot be uninstalled from UI.`));
    }
    if (!IS_LINUX) {
      return resolve({ success: true, pkg, output: `[Mock] Removed ${pkg}` });
    }
    if (isAptBusy()) {
      return reject(new Error('APT/dpkg lock is currently busy.'));
    }

    exec(`DEBIAN_FRONTEND=noninteractive apt-get remove -y ${pkg}`, { timeout: 120000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve({ success: true, pkg, output: stdout.trim().slice(-1500) });
    });
  });
}

/* ==========================================
   SEGMENT: SYSTEM DIAGNOSE & FIX TIPS
   ========================================== */

function runDiagnostics() {
  const findings = [];
  const metrics = sysInfo.getAllMetrics();

  // 1. CPU Temp & Throttling
  if (metrics.cpuUsage?.throttled) {
    findings.push({
      id: 'cpu_throttle',
      severity: 'critical',
      title: 'CPU Thermal/Power Throttling Active',
      detail: `CPU temp is ${metrics.cpu.temp}°C and kernel cooling throttle is engaged.`,
      fixTip: 'Check heatsink/fan airflow, clean dust, or verify SBC power adapter (5V/3A+).',
      quickFix: null
    });
  } else if (metrics.cpu.temp >= 75) {
    findings.push({
      id: 'cpu_temp',
      severity: 'warning',
      title: 'Elevated CPU Temperature',
      detail: `CPU temp is ${metrics.cpu.temp}°C.`,
      fixTip: 'Consider improving ventilation or lowering background CPU load.',
      quickFix: null
    });
  }

  // 2. OOM Killer
  if (metrics.oomEvents && metrics.oomEvents.length > 0) {
    findings.push({
      id: 'oom_killer',
      severity: 'critical',
      title: 'Kernel OOM Killer Triggered Recently',
      detail: metrics.oomEvents[metrics.oomEvents.length - 1],
      fixTip: 'Add/increase swap space (zram or swapfile) or limit memory-heavy services/containers.',
      quickFix: null
    });
  }

  // 3. Disk Space
  const rootPct = metrics.disk.root?.percent ?? 0;
  if (rootPct >= 90) {
    findings.push({
      id: 'disk_full',
      severity: 'critical',
      title: 'Root Filesystem Nearly Full',
      detail: `Root disk usage is at ${rootPct}%.`,
      fixTip: 'Run Safe Deep Storage Cleaner (journald, APT cache, rotated logs) to reclaim space.',
      quickFix: 'apt_clean'
    });
  }

  if (IS_LINUX) {
    // 4. Inode usage
    try {
      const iOut = execSync("df -i / 2>/dev/null | tail -n 1 | awk '{print $5}'", { encoding: 'utf8', timeout: 2000 }).trim();
      const iPct = parseInt(iOut.replace('%', ''), 10) || 0;
      if (iPct >= 85) {
        findings.push({
          id: 'inode_high',
          severity: 'warning',
          title: 'High Inode Usage on /',
          detail: `Inode usage is ${iPct}%. Many small temp/session/log files may exist.`,
          fixTip: 'Clean stale /tmp files and old rotated logs.',
          quickFix: 'vacuum_journal'
        });
      }
    } catch (_) {}

    // 5. Failed systemd units
    try {
      const failedOut = execSync('systemctl --failed --no-legend --plain 2>/dev/null', { encoding: 'utf8', timeout: 3000 }).trim();
      if (failedOut) {
        const units = failedOut.split('\n').map(l => l.split(/\s+/)[0]).filter(Boolean);
        findings.push({
          id: 'systemd_failed',
          severity: 'critical',
          title: `${units.length} Failed Systemd Unit(s)`,
          detail: `Failed units: ${units.join(', ')}`,
          fixTip: `Inspect logs with: journalctl -u ${units[0]} -n 50 --no-pager`,
          quickFix: null
        });
      }
    } catch (_) {}

    // 6. Broken dpkg packages
    try {
      const dpkgAudit = execSync('dpkg --audit 2>/dev/null', { encoding: 'utf8', timeout: 3000 }).trim();
      if (dpkgAudit) {
        findings.push({
          id: 'dpkg_broken',
          severity: 'critical',
          title: 'Interrupted or Broken APT/DPKG Packages',
          detail: dpkgAudit.slice(0, 200),
          fixTip: 'Run dpkg --configure -a to complete interrupted package configuration.',
          quickFix: 'dpkg_configure'
        });
      }
    } catch (_) {}

    // 7. Reboot required
    if (fs.existsSync('/var/run/reboot-required')) {
      findings.push({
        id: 'reboot_required',
        severity: 'warning',
        title: 'System Reboot Required',
        detail: 'Kernel or core system libraries were updated.',
        fixTip: 'Schedule a reboot via Settings -> Power Control when safe.',
        quickFix: null
      });
    }
  }

  if (findings.length === 0) {
    findings.push({
      id: 'all_good',
      severity: 'ok',
      title: 'All System Checks Passed',
      detail: 'No throttling, OOM events, failed units, or disk/dpkg anomalies detected.',
      fixTip: 'System is operating normally.',
      quickFix: null
    });
  }

  return { timestamp: Date.now(), findings };
}

function runQuickFix(fixId) {
  return new Promise((resolve, reject) => {
    const map = {
      vacuum_journal: 'journalctl --vacuum-size=50M',
      apt_clean: 'apt-get clean',
      dpkg_configure: 'DEBIAN_FRONTEND=noninteractive dpkg --configure -a'
    };

    if (!map[fixId]) {
      return reject(new Error(`Unknown quick fix: ${fixId}`));
    }
    if (!IS_LINUX) {
      return resolve({ success: true, fixId, output: `[Mock] Quick fix ${fixId} executed.` });
    }

    exec(map[fixId], { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve({ success: true, fixId, output: stdout.trim() || 'Fix applied.' });
    });
  });
}

/* ==========================================
   SEGMENT: MODULE EXPORT
   ========================================== */

module.exports = {
  scanCleanableStorage,
  executeDeepClean,
  getSystemUpdates,
  runSystemUpgrade,
  searchPackages,
  installPackage,
  uninstallPackage,
  runDiagnostics,
  runQuickFix
};


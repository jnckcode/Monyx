/**
 * @file: securityAudit.js
 * @description: Audit keamanan & jaringan Armbian — listening ports (ss), koneksi aktif,
 *               riwayat login SSH & failed attempts, serta status Fail2ban.
 * @dependencies: child_process, os, fs
 * @state: Stable
 * @last_updated: 2026-12-04 v1.2.0
 */

const { execSync } = require('child_process');
const os = require('os');
const fs = require('fs');

const IS_LINUX = os.platform() === 'linux';

/* ==========================================
   SEGMENT: LISTENING PORTS & CONNECTIONS
   ========================================== */

/**
 * Ambil daftar port yang sedang listening beserta proses pemiliknya (ss -tulnp).
 */
function getListeningPorts() {
  if (!IS_LINUX) {
    return [
      { proto: 'tcp', address: '0.0.0.0', port: '22', process: 'sshd', pid: '842', exposure: 'public' },
      { proto: 'tcp', address: '0.0.0.0', port: '80', process: 'nginx', pid: '1104', exposure: 'public' },
      { proto: 'tcp', address: '0.0.0.0', port: '3000', process: 'node', pid: '13334', exposure: 'public' },
      { proto: 'tcp', address: '127.0.0.1', port: '3306', process: 'mariadbd', pid: '980', exposure: 'local' }
    ];
  }

  try {
    const output = execSync('ss -tulnp 2>/dev/null | tail -n +2', { encoding: 'utf8', timeout: 4000 });
    const ports = [];
    const seen = new Set();

    for (const line of output.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 5) continue;

      const proto = parts[0].toLowerCase();
      const localAddrPort = parts[4];
      const lastColon = localAddrPort.lastIndexOf(':');
      if (lastColon === -1) continue;

      const address = localAddrPort.slice(0, lastColon).replace(/^\[|\]$/g, '');
      const port = localAddrPort.slice(lastColon + 1);
      const procRaw = parts.slice(6).join(' ');
      const procMatch = procRaw.match(/\("([^"]+)",pid=(\d+)/);
      const process = procMatch ? procMatch[1] : '—';
      const pid = procMatch ? procMatch[2] : '—';

      const isLocal = address === '127.0.0.1' || address === '::1' || address.startsWith('127.');
      const exposure = isLocal ? 'local' : 'public';

      const key = `${proto}:${address}:${port}`;
      if (seen.has(key)) continue;
      seen.add(key);

      ports.push({ proto, address, port, process, pid, exposure });
    }

    return ports.sort((a, b) => Number(a.port) - Number(b.port));
  } catch (_) {
    return [];
  }
}

/**
 * Ambil daftar koneksi TCP/UDP established (maks 25).
 */
function getActiveConnections() {
  if (!IS_LINUX) {
    return [
      { proto: 'tcp', local: '192.168.1.100:22', remote: '192.168.1.50:54120' },
      { proto: 'tcp', local: '192.168.1.100:3000', remote: '192.168.1.50:54208' }
    ];
  }

  try {
    const output = execSync('ss -tun state established 2>/dev/null | tail -n +2 | head -n 25', {
      encoding: 'utf8',
      timeout: 3000
    });
    const conns = [];
    for (const line of output.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 5) continue;
      conns.push({
        proto: parts[0].toLowerCase(),
        local: parts[3],
        remote: parts[4]
      });
    }
    return conns;
  } catch (_) {
    return [];
  }
}

/* ==========================================
   SEGMENT: SSH LOGIN & FAILED ATTEMPTS
   ========================================== */

/**
 * Ambil riwayat login SSH terakhir dan percobaan login gagal terbaru.
 */
function getSshAudit() {
  if (!IS_LINUX) {
    return {
      recentLogins: [
        { user: 'root', tty: 'pts/0', ip: '192.168.1.50', when: 'Fri Dec 04 01:40 - still logged in' }
      ],
      failedCount: 3,
      recentFailed: [
        { ip: '203.0.113.45', user: 'admin', raw: 'Failed password for invalid user admin from 203.0.113.45' },
        { ip: '198.51.100.12', user: 'root', raw: 'Failed password for root from 198.51.100.12' }
      ]
    };
  }

  const recentLogins = [];
  try {
    const lastOut = execSync('last -n 8 -w 2>/dev/null', { encoding: 'utf8', timeout: 3000 });
    for (const line of lastOut.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('wtmp') || trimmed.startsWith('reboot')) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 4) continue;
      recentLogins.push({
        user: parts[0],
        tty: parts[1],
        ip: parts[2],
        when: parts.slice(3).join(' ')
      });
    }
  } catch (_) {}

  const recentFailed = [];
  let failedRaw = '';
  try {
    failedRaw = execSync(
      'journalctl -u ssh -u sshd -n 200 --no-pager 2>/dev/null | grep -iE "Failed password|Invalid user|authentication failure" | tail -n 15',
      { encoding: 'utf8', timeout: 3500 }
    );
  } catch (_) {
    try {
      if (fs.existsSync('/var/log/auth.log')) {
        failedRaw = execSync(
          'grep -iE "Failed password|Invalid user" /var/log/auth.log 2>/dev/null | tail -n 15',
          { encoding: 'utf8', timeout: 3000 }
        );
      }
    } catch (_) {}
  }

  for (const line of failedRaw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const ipMatch = trimmed.match(/from\s+([\d.a-fA-F:]+)/);
    const userMatch = trimmed.match(/(?:invalid user|for)\s+(\S+)/i);
    recentFailed.push({
      ip: ipMatch ? ipMatch[1] : 'unknown',
      user: userMatch ? userMatch[1] : 'unknown',
      raw: trimmed.slice(-120)
    });
  }

  return {
    recentLogins,
    failedCount: recentFailed.length,
    recentFailed: recentFailed.reverse()
  };
}

/* ==========================================
   SEGMENT: FAIL2BAN STATUS
   ========================================== */

/**
 * Cek status Fail2ban dan daftar IP yang sedang diblokir.
 */
function getFail2banStatus() {
  if (!IS_LINUX) {
    return { installed: false, active: false, jails: [], bannedIps: [] };
  }

  try {
    execSync('which fail2ban-client 2>/dev/null', { encoding: 'utf8', timeout: 2000 });
  } catch (_) {
    return { installed: false, active: false, jails: [], bannedIps: [] };
  }

  try {
    const statusOut = execSync('fail2ban-client status 2>/dev/null', { encoding: 'utf8', timeout: 3000 });
    const jailMatch = statusOut.match(/Jail list:\s*(.+)/);
    const jails = jailMatch
      ? jailMatch[1].split(',').map(j => j.trim()).filter(Boolean)
      : [];

    const bannedIps = [];
    for (const jail of jails.slice(0, 5)) {
      try {
        const jOut = execSync(`fail2ban-client status ${jail} 2>/dev/null`, { encoding: 'utf8', timeout: 2000 });
        const banMatch = jOut.match(/Banned IP list:\s*(.+)/);
        if (banMatch && banMatch[1].trim()) {
          for (const ip of banMatch[1].trim().split(/\s+/)) {
            bannedIps.push({ jail, ip });
          }
        }
      } catch (_) {}
    }

    return { installed: true, active: true, jails, bannedIps };
  } catch (_) {
    return { installed: true, active: false, jails: [], bannedIps: [] };
  }
}

/* ==========================================
   SEGMENT: AGGREGATED AUDIT & EXPORTS
   ========================================== */

function getSecurityAudit() {
  return {
    timestamp: Date.now(),
    ports: getListeningPorts(),
    connections: getActiveConnections(),
    ssh: getSshAudit(),
    fail2ban: getFail2banStatus()
  };
}

module.exports = {
  getListeningPorts,
  getActiveConnections,
  getSshAudit,
  getFail2banStatus,
  getSecurityAudit
};


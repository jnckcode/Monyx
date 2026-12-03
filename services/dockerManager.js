/**
 * @file: dockerManager.js
 * @description: Lightweight Docker container monitor & control (ps, stats, start/stop/restart, logs)
 * @dependencies: child_process, os
 * @state: Stable
 * @last_updated: 2026-12-04 v1.4.0
 */

const { execSync, exec } = require('child_process');
const os = require('os');

const IS_LINUX = os.platform() === 'linux';
const VALID_ACTIONS = ['start', 'stop', 'restart'];

/* ==========================================
   SEGMENT: DOCKER AVAILABILITY & LISTING
   ========================================== */

function listContainers() {
  if (!IS_LINUX) {
    return {
      installed: true,
      available: true,
      containers: [
        { id: 'a1b2c3d4e5f6', name: 'nginx-proxy', image: 'nginx:alpine', state: 'running', status: 'Up 3 days', ports: '0.0.0.0:80->80/tcp', cpu: '0.45%', mem: '18.2MiB / 1.9GiB' },
        { id: 'f6e5d4c3b2a1', name: 'redis-cache', image: 'redis:7-alpine', state: 'exited', status: 'Exited (0) 2 hours ago', ports: '', cpu: '—', mem: '—' }
      ],
      source: 'mock'
    };
  }

  try {
    execSync('which docker 2>/dev/null', { encoding: 'utf8', timeout: 2000 });
  } catch (_) {
    return { installed: false, available: false, containers: [] };
  }

  try {
    const psOut = execSync('docker ps -a --no-trunc --format "{{json .}}" 2>/dev/null', {
      encoding: 'utf8',
      timeout: 5000
    }).trim();

    if (!psOut) {
      return { installed: true, available: true, containers: [] };
    }

    const containers = psOut.split('\n').filter(Boolean).map(line => {
      const c = JSON.parse(line);
      return {
        id: (c.ID || '').slice(0, 12),
        name: (c.Names || '').replace(/^\//, ''),
        image: c.Image || '',
        state: (c.State || '').toLowerCase(),
        status: c.Status || '',
        ports: c.Ports || '',
        cpu: '—',
        mem: '—'
      };
    });

    // Ambil stats hanya jika ada container yang running
    if (containers.some(c => c.state === 'running')) {
      try {
        const statsOut = execSync('docker stats --no-stream --format "{{json .}}" 2>/dev/null', {
          encoding: 'utf8',
          timeout: 6000
        }).trim();
        const statsMap = {};
        for (const line of statsOut.split('\n').filter(Boolean)) {
          const s = JSON.parse(line);
          statsMap[s.Name] = { cpu: s.CPUPerc || '—', mem: s.MemUsage || '—' };
        }
        for (const c of containers) {
          if (statsMap[c.name]) {
            c.cpu = statsMap[c.name].cpu;
            c.mem = statsMap[c.name].mem;
          }
        }
      } catch (_) {}
    }

    return { installed: true, available: true, containers };
  } catch (err) {
    return { installed: true, available: false, containers: [], error: err.message };
  }
}

/* ==========================================
   SEGMENT: CONTAINER CONTROL & LOGS
   ========================================== */

function controlContainer(id, action) {
  return new Promise((resolve, reject) => {
    if (!/^[a-zA-Z0-9_.-]+$/.test(id)) {
      return reject(new Error('Invalid container ID or name.'));
    }
    if (!VALID_ACTIONS.includes(action)) {
      return reject(new Error(`Invalid action: ${action}`));
    }
    if (!IS_LINUX) {
      return resolve({ success: true, id, action, message: `[Mock] Container ${id} ${action}ed.` });
    }

    exec(`docker ${action} ${id}`, { timeout: 15000 }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error((stderr || err.message).trim()));
      }
      resolve({ success: true, id, action, output: stdout.trim() });
    });
  });
}

function getContainerLogs(id, lines = 80) {
  return new Promise((resolve, reject) => {
    if (!/^[a-zA-Z0-9_.-]+$/.test(id)) {
      return reject(new Error('Invalid container ID or name.'));
    }
    const safeLines = Math.min(Math.max(parseInt(lines) || 80, 10), 300);
    if (!IS_LINUX) {
      return resolve({
        id,
        logs: `[Mock] ${new Date().toISOString()} Container ${id} is healthy.\n[Mock] Listening on port 80.`
      });
    }

    exec(`docker logs --tail ${safeLines} ${id} 2>&1`, { timeout: 8000, maxBuffer: 1024 * 512 }, (err, stdout) => {
      if (err && !stdout) {
        return reject(new Error(err.message));
      }
      resolve({ id, logs: stdout });
    });
  });
}

/* ==========================================
   SEGMENT: MODULE EXPORT
   ========================================== */

module.exports = {
  listContainers,
  controlContainer,
  getContainerLogs
};


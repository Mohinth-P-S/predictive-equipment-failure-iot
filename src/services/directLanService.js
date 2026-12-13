import { parseDirectLanStatus } from '../utils/telemetryParser';

export function normalizeEspBaseUrl(rawInput) {
  const trimmed = String(rawInput || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Enter your ESP32 local IP address (e.g. 192.168.1.42).');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      cache: 'no-store',
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export async function pollDirectLanStatus(ipOrUrl, deviceId) {
  const baseUrl = normalizeEspBaseUrl(ipOrUrl);
  const res = await fetchWithTimeout(`${baseUrl}/api/status`, { method: 'GET' }, 2500);
  if (!res.ok) {
    throw new Error(`ESP32 HTTP ${res.status} from ${baseUrl}/api/status`);
  }
  const json = await res.json();
  return parseDirectLanStatus(json, { deviceId });
}

export async function sendDirectLanCommand(ipOrUrl, command, deviceId) {
  const baseUrl = normalizeEspBaseUrl(ipOrUrl);

  if (command === 'RESET_LATCH') {
    const res = await fetchWithTimeout(`${baseUrl}/api/reset`, { method: 'POST' }, 3000);
    if (!res.ok) {
      throw new Error(`ESP32 /api/reset returned HTTP ${res.status}`);
    }
    const json = await res.json();
    return parseDirectLanStatus(json, { deviceId });
  }

  if (command === 'RELAY_OFF' || command === 'RELAY_ON') {
    const desired = command === 'RELAY_ON' ? 'ON' : 'OFF';
    const res = await fetchWithTimeout(
      `${baseUrl}/api/relay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: desired }),
      },
      3000
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.error || `ESP32 /api/relay returned HTTP ${res.status}`);
    }
    return parseDirectLanStatus(json, { deviceId });
  }

  // PING
  return pollDirectLanStatus(baseUrl, deviceId);
}

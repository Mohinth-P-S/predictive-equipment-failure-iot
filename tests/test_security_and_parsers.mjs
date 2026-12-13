import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  parseSerialLine,
  parseDirectLanStatus,
  toTelemetryInsertRow,
  computeHealthScore,
  VALID_TELEMETRY_STATUSES,
} from '../src/utils/telemetryParser.js';
import {
  buildUnifiedTimeline,
  buildChartSeriesWithGaps,
  computeZoneStats,
} from '../src/utils/formatters.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function walkFiles(dir, exts = null) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '__pycache__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (!exts || exts.some((e) => entry.name.endsWith(e))) {
      results.push(full);
    }
  }
  return results;
}

function decodeJwtPayload(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

const results = {
  securityScan: { passed: true, findings: [] },
  parserTests: { passed: true, cases: [] },
  formatterChecks: { passed: true, findings: [] },
};

// 1. Security scan across src/, dist/, .env.local, .env.example, index.html, esp32/, bridge/
const targets = [
  ...walkFiles(path.join(rootDir, 'src')),
  ...walkFiles(path.join(rootDir, 'dist')),
  ...walkFiles(path.join(rootDir, 'esp32')),
  ...walkFiles(path.join(rootDir, 'bridge')),
  path.join(rootDir, '.env.local'),
  path.join(rootDir, '.env.example'),
  path.join(rootDir, 'index.html'),
].filter((p) => fs.existsSync(p));

const jwtRe = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
for (const file of targets) {
  const content = fs.readFileSync(file, 'utf8');
  const rel = path.relative(rootDir, file);
  // Ignore explanatory comments in .env.example or .ino that say "NEVER embed service_role"
  const lines = content.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const hasServiceRole = /service_role/i.test(line);
    const hasRealSbSecret = /sb_secret_[A-Za-z0-9_-]{8,}/.test(line);
    if (hasServiceRole || hasRealSbSecret) {
      const isSafeDocComment =
        (rel === '.env.example' || rel.endsWith('.ino') || rel === 'BACKEND_CONTRACT.md') &&
        /NEVER/i.test(line);
      if (!isSafeDocComment) {
        results.securityScan.passed = false;
        results.securityScan.findings.push(`${rel}:${idx + 1}: matched secret pattern -> ${line.trim().slice(0, 120)}`);
      }
    }
  });

  const jwts = content.match(jwtRe) || [];
  for (const tok of jwts) {
    const payload = decodeJwtPayload(tok);
    if (payload && payload.role && payload.role !== 'anon') {
      results.securityScan.passed = false;
      results.securityScan.findings.push(`${rel}: JWT with non-anon role=${payload.role}`);
    }
  }
}

// 2. Serial & Direct LAN parser tests
function checkCase(name, fn) {
  try {
    fn();
    results.parserTests.cases.push({ name, status: 'PASS' });
  } catch (err) {
    results.parserTests.passed = false;
    results.parserTests.cases.push({ name, status: 'FAIL', error: err.message });
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

checkCase('JSON telemetry normal line', () => {
  const line =
    '{"device_id":"esp32-motor-node-01","temp_c":30.12,"current_a":0.42,"adc_mv":1663,"zero_mv":2570.1,"relay_on":true,"buzzer_active":false,"latch_tripped":false,"status":"NORMAL","health_score":96,"wifi_rssi":-58,"connection_source":"USB_WEB_SERIAL"}';
  const parsed = parseSerialLine(line);
  assert(parsed !== null, 'Expected non-null parse');
  assert(parsed.temp_c === 30.12, `Expected temp 30.12, got ${parsed.temp_c}`);
  assert(parsed.current_a === 0.42, `Expected curr 0.42, got ${parsed.current_a}`);
  assert(parsed.adc_mv === 1663, `Expected adc 1663, got ${parsed.adc_mv}`);
  assert(parsed.relay_on === true, 'Expected relay_on true');
  assert(parsed.status === 'NORMAL', `Expected NORMAL, got ${parsed.status}`);
  const dbRow = toTelemetryInsertRow(parsed);
  assert(VALID_TELEMETRY_STATUSES.includes(dbRow.status), 'Invalid DB enum status');
});

checkCase('Legacy FAULT (CUTOFF) line from brief', () => {
  const line = 'Temp: 30.62 C  |  Current: 11.88 A (ADC: 1663 mV)  |  Relay: OFF  |  Status: FAULT (CUTOFF)';
  const parsed = parseSerialLine(line);
  assert(parsed !== null, 'Expected non-null parse');
  assert(parsed.temp_c === 30.62, `Expected 30.62, got ${parsed.temp_c}`);
  assert(parsed.current_a === 11.88, `Expected 11.88, got ${parsed.current_a}`);
  assert(parsed.adc_mv === 1663, `Expected 1663, got ${parsed.adc_mv}`);
  assert(parsed.relay_on === false, 'Expected relay_on false');
  assert(parsed.latch_tripped === true, 'Expected latch_tripped true');
  assert(parsed.status === 'FAULT_CURR', `Expected FAULT_CURR, got ${parsed.status}`);
  assert(parsed.health_score <= 25, `Expected latched health <= 25, got ${parsed.health_score}`);
});

checkCase('Legacy dual fault line (41.2C / 2.45A)', () => {
  const line = 'Temp: 41.20 C  |  Current: 2.45 A (ADC: 1995 mV)  |  Relay: OFF  |  Status: FAULT (CUTOFF)';
  const parsed = parseSerialLine(line);
  assert(parsed.status === 'FAULT_BOTH', `Expected FAULT_BOTH, got ${parsed.status}`);
  assert(parsed.latch_tripped === true, 'Expected latch_tripped true');
  assert(parsed.buzzer_active === true, 'Expected buzzer_active true');
});

checkCase('Legacy ERR(-127) sensor error line', () => {
  const line = 'Temp: ERR(-127) |  Current: 0.00 A (ADC: 1663 mV)  |  Relay: ON   |  Status: NORMAL';
  const parsed = parseSerialLine(line);
  assert(parsed !== null, 'Expected non-null parse');
  assert(parsed.temp_c === null, `Expected null temp_c, got ${parsed.temp_c}`);
  assert(parsed.status === 'SENSOR_ERR', `Expected SENSOR_ERR, got ${parsed.status}`);
  assert(parsed.relay_on === true, 'Expected relay_on true');
});

checkCase('Diagnostic boot/log lines return null', () => {
  assert(parseSerialLine('[CAL] Zero baseline = 2570.1 mV') === null, 'CAL line should be null');
  assert(parseSerialLine('[WIFI] Connected! IP=192.168.1.42') === null, 'WIFI line should be null');
  assert(parseSerialLine('{"hello":"world"}') === null, 'Non-telemetry JSON should be null');
  assert(parseSerialLine('{bad json') === null, 'Malformed JSON should be null');
  assert(parseSerialLine('') === null, 'Empty line should be null');
});

checkCase('JSON with -127 temp_c normalizes to null + SENSOR_ERR', () => {
  const line = '{"device_id":"esp32-motor-node-01","temp_c":-127,"current_a":0.2,"adc_mv":1663,"relay_on":true,"status":"NORMAL"}';
  const parsed = parseSerialLine(line);
  assert(parsed.temp_c === null, `Expected null temp_c, got ${parsed.temp_c}`);
  assert(parsed.status === 'SENSOR_ERR', `Expected SENSOR_ERR, got ${parsed.status}`);
});

checkCase('Direct LAN status JSON with MANUAL status normalizes to valid DB enum', () => {
  const parsed = parseDirectLanStatus({
    device_id: 'esp32-motor-node-01',
    temp_c: 29.5,
    current_a: 0.3,
    adc_mv: 1670,
    relay_on: false,
    latch_tripped: false,
    status: 'MANUAL',
  });
  assert(VALID_TELEMETRY_STATUSES.includes(parsed.status), `Invalid DB enum: ${parsed.status}`);
  assert(parsed.manual_override === true, 'Expected manual_override=true');
});

// 3. Chart gap band geometry verification
const t0 = new Date('2026-12-13T10:00:00.000Z').getTime();
const t1 = t0 + 2000;
const tDisc = t0 + 18000;
const t2 = t0 + 45000; // 43s gap + DISCONNECTED event in between
const series = buildChartSeriesWithGaps({
  telemetryReadings: [
    { id: 1, recorded_at: new Date(t0).toISOString(), temp_c: 29.0, current_a: 0.4, status: 'NORMAL', relay_on: true, health_score: 98 },
    { id: 2, recorded_at: new Date(t1).toISOString(), temp_c: 30.0, current_a: 0.5, status: 'NORMAL', relay_on: true, health_score: 97 },
    { id: 3, recorded_at: new Date(t2).toISOString(), temp_c: 31.0, current_a: 0.6, status: 'NORMAL', relay_on: true, health_score: 96 },
  ],
  connectionEvents: [
    { id: 10, state: 'DISCONNECTED', event_timestamp: new Date(tDisc).toISOString() },
  ],
  connectionState: 'CONNECTED',
  heartbeatTimeoutSec: 15,
  windowKey: 'all',
  nowMs: t2 + 1000,
});

const midGapBand = series.gapBands[0];
if (!midGapBand) {
  results.formatterChecks.passed = false;
  results.formatterChecks.findings.push('Expected a gap band between t1 and t2');
} else {
  const bandWidthMs = midGapBand.x2 - midGapBand.x1;
  results.formatterChecks.findings.push({
    midGapBand,
    expectedMinWidthMs: t2 - tDisc,
    actualWidthMs: bandWidthMs,
  });
  if (bandWidthMs < 5000) {
    results.formatterChecks.passed = false;
    results.formatterChecks.findings.push(
      `BUG DETECTED: gapBand width is only ${bandWidthMs}ms (x1=${midGapBand.x1}, x2=${midGapBand.x2}) instead of spanning the offline interval (~${t2 - t1}ms / ${t2 - tDisc}ms)!`
    );
  }
}

// Check window filtering mismatch between chart and zoneStats
const oldReadingMs = t0 - 3 * 3600 * 1000;
const windowCheck = buildChartSeriesWithGaps({
  telemetryReadings: [
    { id: 99, recorded_at: new Date(oldReadingMs).toISOString(), temp_c: 30.0, current_a: 0.5, status: 'NORMAL', relay_on: true },
  ],
  connectionEvents: [],
  connectionState: 'DISCONNECTED',
  windowKey: '15m',
  nowMs: t0,
});
const zone = computeZoneStats(
  [{ id: 99, recorded_at: new Date(oldReadingMs).toISOString(), temp_c: 30.0, current_a: 0.5, status: 'NORMAL', relay_on: true }],
  'DISCONNECTED'
);
results.formatterChecks.windowVsZoneCheck = {
  chartPointsIn15m: windowCheck.points.length,
  zoneTotalSamples: zone.totalSamples,
};

console.log(JSON.stringify(results, null, 2));
if (!results.securityScan.passed || !results.parserTests.passed) {
  process.exitCode = 1;
}

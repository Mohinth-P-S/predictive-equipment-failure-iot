import { THRESHOLDS } from './telemetryParser.js';

export function formatTimestamp(value, withMs = true) {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;

  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');

  const yyyy = d.getFullYear();
  const mm = pad2(d.getMonth() + 1);
  const dd = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const min = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());

  if (!withMs) {
    return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
  }
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}.${pad3(d.getMilliseconds())}`;
}

export function formatShortTime(value) {
  if (!value) return '--:--:--';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatRelativeAge(value, nowMs = Date.now()) {
  if (!value) return null;
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  const remSec = diffSec % 60;
  if (mins < 60) return `${mins}m ${remSec}s ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

export function connectionStateLabel(state) {
  if (state === 'CONNECTED') return 'CONNECTED';
  if (state === 'DISCONNECTED') return 'DISCONNECTED';
  return 'NOT CONNECTED';
}

export function connectionBadgeClass(state) {
  if (state === 'CONNECTED') return 'sb-conn';
  if (state === 'DISCONNECTED') return 'sb-disc';
  return 'sb-not';
}

export function statusColorClass(status) {
  if (!status) return 'status-text-offline';
  if (status === 'NORMAL') return 'status-text-normal';
  if (status === 'WARNING' || status === 'SENSOR_ERR') return 'status-text-warn';
  if (status.startsWith('FAULT')) return 'status-text-fault';
  return 'status-text-offline';
}

export function getStatusPillClass(status) {
  if (!status) return 'offline';
  if (status === 'NORMAL') return 'mint';
  if (status === 'WARNING' || status === 'SENSOR_ERR') return 'amber';
  if (status.startsWith('FAULT')) return 'coral';
  return 'offline';
}

/**
 * Merges pef_connection_events and pef_telemetry_readings into a unified
 * clickable timestamp console list (newest first).
 * Offline states (NOT_CONNECTED / DISCONNECTED) explicitly preserve null metrics.
 */
export function buildUnifiedTimeline(connectionEvents = [], telemetryReadings = []) {
  const rows = [];

  for (const evt of connectionEvents) {
    const ts = evt.event_timestamp || evt.created_at;
    const ms = ts ? new Date(ts).getTime() : 0;
    const isOfflineState = evt.state === 'NOT_CONNECTED' || evt.state === 'DISCONNECTED';

    rows.push({
      uid: `evt-${evt.id}`,
      kind: 'CONNECTION_EVENT',
      timestamp: ts,
      timestampMs: ms,
      connectionState: evt.state,
      temp_c: isOfflineState ? null : (evt.temp_c ?? null),
      current_a: isOfflineState ? null : (evt.current_a ?? null),
      adc_mv: isOfflineState ? null : (evt.adc_mv ?? null),
      zero_mv: null,
      relay_on: isOfflineState ? null : (evt.relay_on ?? null),
      buzzer_active: null,
      latch_tripped: null,
      status: isOfflineState ? null : (evt.status ?? null),
      health_score: null,
      source: evt.source || 'SYSTEM',
      reason: evt.reason || (isOfflineState ? 'Signal offline' : 'Connection established'),
      notes: evt.notes || evt.reason || '',
    });
  }

  for (const r of telemetryReadings) {
    const ts = r.recorded_at;
    const ms = ts ? new Date(ts).getTime() : 0;
    const status = r.status || 'NORMAL';
    let detail = 'Healthy motor & cooling fan telemetry sample.';
    if (status === 'WARNING') {
      detail = 'Thermal or load warning threshold crossed (>=34.0°C or >=1.50A). Yellow LED D19 active.';
    } else if (status.startsWith('FAULT')) {
      detail = 'Hardware safety latch tripped (>=40.0°C or >=2.20A). Relay D26 cut off and Red LED D21 + Buzzer D22 latched.';
    } else if (status === 'SENSOR_ERR') {
      detail = 'DS18B20 probe returned ERR(-127). Check GPIO D4 pull-up and probe wiring.';
    }

    rows.push({
      uid: `tel-${r.id}`,
      kind: 'TELEMETRY',
      timestamp: ts,
      timestampMs: ms,
      connectionState: 'CONNECTED',
      temp_c: r.temp_c ?? null,
      current_a: r.current_a ?? null,
      adc_mv: r.adc_mv ?? null,
      zero_mv: r.zero_mv ?? null,
      relay_on: typeof r.relay_on === 'boolean' ? r.relay_on : null,
      buzzer_active: typeof r.buzzer_active === 'boolean' ? r.buzzer_active : null,
      latch_tripped: typeof r.latch_tripped === 'boolean' ? r.latch_tripped : null,
      status,
      health_score: r.health_score ?? null,
      source: r.connection_source || 'WIFI_CLOUD',
      reason: status,
      notes: detail,
    });
  }

  // Sort descending by timestampMs; put CONNECTION_EVENT before TELEMETRY when identical ms
  rows.sort((a, b) => {
    if (b.timestampMs !== a.timestampMs) return b.timestampMs - a.timestampMs;
    if (a.kind !== b.kind) return a.kind === 'CONNECTION_EVENT' ? -1 : 1;
    return String(b.uid).localeCompare(String(a.uid));
  });

  return rows;
}

const WINDOW_MS_MAP = {
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  all: Infinity,
};

/**
 * Filters telemetry readings by a relative time window ('15m' | '1h' | '24h' | 'all').
 */
export function filterReadingsByWindow(
  telemetryReadings = [],
  windowKey = '15m',
  nowMs = Date.now()
) {
  const windowDuration = WINDOW_MS_MAP[windowKey] ?? Infinity;
  const cutoffMs = windowDuration === Infinity ? -Infinity : nowMs - windowDuration;
  return telemetryReadings.filter((r) => {
    if (!r?.recorded_at) return false;
    const ms = new Date(r.recorded_at).getTime();
    return Number.isFinite(ms) && ms >= cutoffMs;
  });
}

/**
 * Builds chronological chart data with explicit null breaks and hatched gap regions
 * whenever a DISCONNECTED / NOT_CONNECTED transition or telemetry silence gap exists.
 */
export function buildChartSeriesWithGaps({
  telemetryReadings = [],
  connectionEvents = [],
  connectionState = 'NOT_CONNECTED',
  heartbeatTimeoutSec = 15,
  windowKey = '15m',
  nowMs = Date.now(),
}) {
  const windowDuration = WINDOW_MS_MAP[windowKey] ?? Infinity;
  const cutoffMs = windowDuration === Infinity ? -Infinity : nowMs - windowDuration;

  const readingsAsc = filterReadingsByWindow(telemetryReadings, windowKey, nowMs)
    .slice()
    .sort((a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime());

  if (readingsAsc.length === 0) {
    return { points: [], gapBands: [] };
  }

  const offlineEvents = connectionEvents
    .filter((e) => {
      if (e.state !== 'DISCONNECTED' && e.state !== 'NOT_CONNECTED') return false;
      if (!e.event_timestamp) return false;
      const ms = new Date(e.event_timestamp).getTime();
      return Number.isFinite(ms) && ms >= cutoffMs;
    })
    .slice()
    .sort((a, b) => new Date(a.event_timestamp).getTime() - new Date(b.event_timestamp).getTime());

  const silenceThresholdMs = Math.max((heartbeatTimeoutSec || 15) * 1000, 15000);
  const points = [];
  const gapBands = [];

  let prevChartMs = -Infinity;
  const ensureMonotonicMs = (ms) => {
    const next = ms <= prevChartMs ? prevChartMs + 1 : ms;
    prevChartMs = next;
    return next;
  };

  for (let i = 0; i < readingsAsc.length; i += 1) {
    const r = readingsAsc[i];
    const rMs = new Date(r.recorded_at).getTime();

    if (i > 0) {
      const prev = readingsAsc[i - 1];
      const prevMs = new Date(prev.recorded_at).getTime();
      const evtBetween = offlineEvents.find((e) => {
        const eMs = new Date(e.event_timestamp).getTime();
        return eMs > prevMs && eMs < rMs;
      });

      if (evtBetween || rMs - prevMs > silenceThresholdMs) {
        const rawGapStartMs = evtBetween
          ? new Date(evtBetween.event_timestamp).getTime()
          : prevMs + Math.min(silenceThresholdMs, Math.floor((rMs - prevMs) / 3));
        const gapStartMs = ensureMonotonicMs(rawGapStartMs);
        const pointMs = ensureMonotonicMs(rMs);
        const startLabel = formatShortTime(gapStartMs);

        points.push({
          key: `gap-start-${i}`,
          timeLabel: startLabel,
          timestampMs: gapStartMs,
          temp_c: null,
          current_a: null,
          status: 'OFFLINE_GAP',
          isGap: true,
        });

        gapBands.push({
          x1: gapStartMs,
          x2: pointMs,
          label: evtBetween?.state === 'DISCONNECTED' ? 'SIGNAL OFFLINE' : 'OFFLINE GAP',
        });

        points.push({
          key: `pt-${r.id ?? i}`,
          timeLabel: formatShortTime(rMs),
          fullTime: formatTimestamp(rMs, true),
          timestampMs: pointMs,
          temp_c: r.temp_c,
          current_a: r.current_a,
          adc_mv: r.adc_mv,
          relay_on: r.relay_on,
          status: r.status,
          health_score: r.health_score,
          isGap: false,
        });
        continue;
      }
    }

    const pointMs = ensureMonotonicMs(rMs);
    points.push({
      key: `pt-${r.id ?? i}`,
      timeLabel: formatShortTime(rMs),
      fullTime: formatTimestamp(rMs, true),
      timestampMs: pointMs,
      temp_c: r.temp_c,
      current_a: r.current_a,
      adc_mv: r.adc_mv,
      relay_on: r.relay_on,
      status: r.status,
      health_score: r.health_score,
      isGap: false,
    });
  }

  // If currently DISCONNECTED or NOT_CONNECTED after historical readings, append honest trailing gap
  if (connectionState === 'DISCONNECTED' || connectionState === 'NOT_CONNECTED') {
    const lastPoint = points[points.length - 1];
    const tailGapMs = ensureMonotonicMs(Math.max(nowMs, prevChartMs + 1000));
    const tailGapLabel = `${formatShortTime(tailGapMs)} (OFFLINE)`;
    points.push({
      key: 'gap-tail-now',
      timeLabel: tailGapLabel,
      timestampMs: tailGapMs,
      temp_c: null,
      current_a: null,
      status: connectionState,
      isGap: true,
    });
    if (lastPoint) {
      gapBands.push({
        x1: lastPoint.timestampMs,
        x2: tailGapMs,
        label: 'SIGNAL OFFLINE GAP',
      });
    }
  }

  return { points, gapBands };
}

export function computeZoneStats(telemetryReadings = [], connectionState = 'NOT_CONNECTED') {
  const total = telemetryReadings.length;
  if (total === 0) {
    return {
      totalSamples: 0,
      normalCount: 0,
      warnCount: 0,
      cutoffCount: 0,
      normalPct: 0,
      warnPct: 0,
      cutoffPct: 0,
      offlinePct: 100,
      thermalTrips: 0,
      overcurrentTrips: 0,
      sensorErrCount: 0,
      isCurrentlyOffline: connectionState !== 'CONNECTED',
    };
  }

  let normalCount = 0;
  let warnCount = 0;
  let cutoffCount = 0;
  let thermalTrips = 0;
  let overcurrentTrips = 0;
  let sensorErrCount = 0;

  for (const r of telemetryReadings) {
    const st = String(r.status || '').toUpperCase();
    if (st === 'NORMAL') normalCount += 1;
    else if (st === 'WARNING') warnCount += 1;
    else if (st.startsWith('FAULT')) cutoffCount += 1;
    else if (st === 'SENSOR_ERR') sensorErrCount += 1;

    if (st === 'FAULT_TEMP' || st === 'FAULT_BOTH' || (r.temp_c !== null && r.temp_c >= THRESHOLDS.TEMP_FAULT_C)) {
      thermalTrips += 1;
    }
    if (st === 'FAULT_CURR' || st === 'FAULT_BOTH' || (r.current_a !== null && Math.abs(r.current_a) >= THRESHOLDS.CURR_FAULT_A)) {
      overcurrentTrips += 1;
    }
  }

  // Cutoff combines FAULT_* and SENSOR_ERR counts in zone bar if any
  const totalFaultAndErr = cutoffCount + sensorErrCount;
  const normalPct = Math.round((normalCount / total) * 100);
  const warnPct = Math.round((warnCount / total) * 100);
  const cutoffPct = Math.max(0, 100 - normalPct - warnPct);

  return {
    totalSamples: total,
    normalCount,
    warnCount,
    cutoffCount: totalFaultAndErr,
    normalPct,
    warnPct,
    cutoffPct,
    offlinePct: connectionState === 'CONNECTED' ? 0 : 100,
    thermalTrips,
    overcurrentTrips,
    sensorErrCount,
    isCurrentlyOffline: connectionState !== 'CONNECTED',
  };
}

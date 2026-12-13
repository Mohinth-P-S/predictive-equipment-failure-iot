export const DEFAULT_DEVICE_ID = 'esp32-motor-node-01';

export const THRESHOLDS = {
  TEMP_WARN_C: 34.0,
  TEMP_FAULT_C: 40.0,
  CURR_WARN_A: 1.50,
  CURR_FAULT_A: 2.20,
  ADC_MAX_MV: 3300,
  ADC_ZERO_DEFAULT_MV: 1663,
  DIVIDER_SCALE: 1.54545,
};

export const VALID_TELEMETRY_STATUSES = [
  'NORMAL',
  'WARNING',
  'FAULT_TEMP',
  'FAULT_CURR',
  'FAULT_BOTH',
  'SENSOR_ERR',
];

export function computeHealthScore(tempOk, tempC, currentA, latchTripped = false) {
  let penalty = 0;
  const absCurr = Math.abs(Number.isFinite(Number(currentA)) ? Number(currentA) : 0);

  if (!tempOk || tempC === null || tempC === undefined || !Number.isFinite(Number(tempC))) {
    penalty += 45.0;
  } else if (tempC >= THRESHOLDS.TEMP_FAULT_C) {
    penalty += 65.0;
  } else if (tempC >= THRESHOLDS.TEMP_WARN_C) {
    const frac = (tempC - THRESHOLDS.TEMP_WARN_C) / (THRESHOLDS.TEMP_FAULT_C - THRESHOLDS.TEMP_WARN_C);
    penalty += 20.0 + frac * 35.0;
  } else if (tempC > 28.0) {
    const frac = (tempC - 28.0) / (THRESHOLDS.TEMP_WARN_C - 28.0);
    penalty += frac * 20.0;
  }

  if (absCurr >= THRESHOLDS.CURR_FAULT_A) {
    penalty += 65.0;
  } else if (absCurr >= THRESHOLDS.CURR_WARN_A) {
    const frac = (absCurr - THRESHOLDS.CURR_WARN_A) / (THRESHOLDS.CURR_FAULT_A - THRESHOLDS.CURR_WARN_A);
    penalty += 15.0 + frac * 30.0;
  } else if (absCurr > 0.5) {
    const frac = (absCurr - 0.5) / (THRESHOLDS.CURR_WARN_A - 0.5);
    penalty += frac * 15.0;
  }

  let score = Math.round(100 - penalty);
  if (latchTripped && score > 25) {
    score = 25;
  }
  return Math.max(0, Math.min(100, score));
}

export function isValidTempC(tempC) {
  if (tempC === null || tempC === undefined || tempC === '') return false;
  const num = Number(tempC);
  return Number.isFinite(num) && num > -50.0 && num < 125.0;
}

export function normalizeStatus(rawStatus, tempC, currentA, latchTripped = false) {
  const upper = String(rawStatus || '').trim().toUpperCase();
  const tempOk = isValidTempC(tempC);

  if (VALID_TELEMETRY_STATUSES.includes(upper)) {
    if (upper === 'NORMAL' && !tempOk) {
      return 'SENSOR_ERR';
    }
    return upper;
  }

  const absCurr = Math.abs(Number.isFinite(Number(currentA)) ? Number(currentA) : 0);
  const tempFaultNow = tempOk && Number(tempC) >= THRESHOLDS.TEMP_FAULT_C;
  const currFaultNow = absCurr >= THRESHOLDS.CURR_FAULT_A;
  const tempWarnNow = tempOk && Number(tempC) >= THRESHOLDS.TEMP_WARN_C;
  const currWarnNow = absCurr >= THRESHOLDS.CURR_WARN_A;

  if (upper.includes('FAULT') || upper.includes('CUTOFF') || latchTripped) {
    if (tempFaultNow && currFaultNow) return 'FAULT_BOTH';
    if (tempFaultNow) return 'FAULT_TEMP';
    if (currFaultNow) return 'FAULT_CURR';
    return 'FAULT_BOTH';
  }

  if (!tempOk || upper.includes('ERR')) {
    return 'SENSOR_ERR';
  }

  if (upper.includes('WARN') || tempWarnNow || currWarnNow) {
    return 'WARNING';
  }

  if (tempFaultNow && currFaultNow) return 'FAULT_BOTH';
  if (tempFaultNow) return 'FAULT_TEMP';
  if (currFaultNow) return 'FAULT_CURR';
  return 'NORMAL';
}

export function deriveLedsFromTelemetry(reading) {
  if (!reading) {
    return { green: false, yellow: false, red: false };
  }
  if (reading.leds && typeof reading.leds === 'object') {
    return {
      green: Boolean(reading.leds.green),
      yellow: Boolean(reading.leds.yellow),
      red: Boolean(reading.leds.red),
    };
  }
  const status = String(reading.status || '').toUpperCase();
  const isFault = Boolean(reading.latch_tripped) || status.startsWith('FAULT');
  const isWarn = status === 'WARNING' || status === 'SENSOR_ERR';
  const isNormal = status === 'NORMAL';
  return {
    green: !isFault && !isWarn && isNormal,
    yellow: !isFault && isWarn,
    red: isFault,
  };
}

export function normalizeTelemetryPayload(raw, defaults = {}) {
  if (!raw || typeof raw !== 'object') return null;

  const hasNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

  const tempOk = isValidTempC(raw.temp_c);
  const tempC = tempOk ? Math.round(Number(raw.temp_c) * 100) / 100 : null;
  const currentA = hasNum(raw.current_a)
    ? Math.round(Number(raw.current_a) * 100) / 100
    : 0;

  const adcMv = hasNum(raw.adc_mv)
    ? Math.round(Number(raw.adc_mv))
    : null;
  const zeroMv = hasNum(raw.zero_mv)
    ? Math.round(Number(raw.zero_mv) * 10) / 10
    : null;

  const relayOn =
    typeof raw.relay_on === 'boolean'
      ? raw.relay_on
      : String(raw.relay_on ?? '').toUpperCase() === 'ON';

  const rawStatusStr = String(raw.status || '');
  const latchTripped =
    typeof raw.latch_tripped === 'boolean'
      ? raw.latch_tripped
      : /FAULT|CUTOFF/i.test(rawStatusStr) ||
        (!relayOn && (
          (tempOk && tempC >= THRESHOLDS.TEMP_FAULT_C) ||
          Math.abs(currentA) >= THRESHOLDS.CURR_FAULT_A
        ));

  const status = normalizeStatus(raw.status, tempC, currentA, latchTripped);

  const buzzerActive =
    typeof raw.buzzer_active === 'boolean'
      ? raw.buzzer_active
      : latchTripped || status === 'WARNING';

  const healthScore =
    hasNum(raw.health_score) &&
    Number(raw.health_score) >= 0 &&
    Number(raw.health_score) <= 100
      ? Math.round(Number(raw.health_score))
      : computeHealthScore(tempOk, tempC, currentA, latchTripped);

  const normalized = {
    device_id: String(raw.device_id || defaults.deviceId || DEFAULT_DEVICE_ID),
    recorded_at: raw.recorded_at || defaults.recordedAt || new Date().toISOString(),
    temp_c: tempC,
    current_a: currentA,
    adc_mv: adcMv,
    zero_mv: zeroMv,
    relay_on: relayOn,
    buzzer_active: buzzerActive,
    latch_tripped: latchTripped,
    status,
    health_score: healthScore,
    wifi_rssi: hasNum(raw.wifi_rssi) && Number(raw.wifi_rssi) !== 0
      ? Math.round(Number(raw.wifi_rssi))
      : null,
    connection_source: String(raw.connection_source || defaults.connectionSource || 'WIFI_CLOUD'),
    manual_override: Boolean(raw.manual_override || rawStatusStr.toUpperCase() === 'MANUAL'),
    ip_address: raw.ip_address || null,
    firmware_version: raw.firmware_version || null,
    device_name: raw.device_name || null,
    leds: deriveLedsFromTelemetry({ ...raw, status, latch_tripped: latchTripped }),
  };

  return normalized;
}

/**
 * Parses either a JSON telemetry line emitted by predictive_equipment_failure_cloud.ino
 * or a legacy formatted serial line emitted by predictive_equipment_failure.ino:
 *   Temp: 30.62 C  |  Current: 11.88 A (ADC: 1663 mV)  |  Relay: OFF  |  Status: FAULT (CUTOFF)
 *   Temp: ERR(-127) |  Current: 0.00 A (ADC: 1663 mV)  |  Relay: ON   |  Status: NORMAL
 *
 * Returns null for non-telemetry diagnostic/boot lines (e.g. [CAL], [TEST], [WIFI]).
 */
export function parseSerialLine(rawLine, options = {}) {
  if (typeof rawLine !== 'string') return null;
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  const defaults = {
    deviceId: options.deviceId || DEFAULT_DEVICE_ID,
    connectionSource: options.connectionSource || 'USB_WEB_SERIAL',
    recordedAt: options.recordedAt || new Date().toISOString(),
  };

  // 1. Machine-readable JSON telemetry line
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed);
      if (
        obj &&
        typeof obj === 'object' &&
        ('temp_c' in obj || 'current_a' in obj || 'status' in obj || 'relay_on' in obj)
      ) {
        return normalizeTelemetryPayload(obj, {
          ...defaults,
          connectionSource: options.connectionSource || obj.connection_source || 'USB_WEB_SERIAL',
        });
      }
      return null;
    } catch {
      return null;
    }
  }

  // 2. Legacy formatted serial line
  const tempMatch = trimmed.match(/Temp\s*:\s*(ERR\s*\([^)]*\)|-?\d+(?:\.\d+)?)\s*(?:°?\s*C)?/i);
  const currMatch = trimmed.match(/Current\s*:\s*(-?\d+(?:\.\d+)?)\s*A/i);
  const adcMatch = trimmed.match(/ADC\s*:\s*(-?\d+(?:\.\d+)?)\s*mV/i);
  const relayMatch = trimmed.match(/Relay\s*:\s*(ON|OFF)/i);
  const statusMatch = trimmed.match(/Status\s*:\s*(.+)$/i);

  if (!tempMatch && !currMatch) {
    return null;
  }
  if (!relayMatch && !statusMatch) {
    return null;
  }

  let tempC = null;
  if (tempMatch && !/^ERR/i.test(tempMatch[1])) {
    const parsedTemp = Number.parseFloat(tempMatch[1]);
    if (isValidTempC(parsedTemp)) {
      tempC = Math.round(parsedTemp * 100) / 100;
    }
  }

  const currentA = currMatch ? Math.round(Number.parseFloat(currMatch[1]) * 100) / 100 : 0;
  const adcMv = adcMatch ? Math.round(Number.parseFloat(adcMatch[1])) : null;
  const relayOn = relayMatch ? relayMatch[1].toUpperCase() === 'ON' : true;
  const rawStatus = statusMatch ? statusMatch[1].trim() : 'NORMAL';

  return normalizeTelemetryPayload(
    {
      device_id: defaults.deviceId,
      temp_c: tempC,
      current_a: currentA,
      adc_mv: adcMv,
      zero_mv: null,
      relay_on: relayOn,
      status: rawStatus,
      connection_source: defaults.connectionSource,
    },
    defaults
  );
}

export function parseDirectLanStatus(json, options = {}) {
  return normalizeTelemetryPayload(json, {
    deviceId: options.deviceId || DEFAULT_DEVICE_ID,
    connectionSource: 'DIRECT_LAN',
    recordedAt: new Date().toISOString(),
  });
}

/**
 * Strips client-only UI metadata before inserting into Supabase pef_telemetry_readings.
 */
export function toTelemetryInsertRow(reading) {
  return {
    device_id: reading.device_id || DEFAULT_DEVICE_ID,
    temp_c: reading.temp_c,
    current_a: reading.current_a,
    adc_mv: reading.adc_mv,
    zero_mv: reading.zero_mv,
    relay_on: Boolean(reading.relay_on),
    buzzer_active: Boolean(reading.buzzer_active),
    latch_tripped: Boolean(reading.latch_tripped),
    status: reading.status,
    health_score: reading.health_score,
    wifi_rssi: reading.wifi_rssi ?? null,
    connection_source: reading.connection_source || 'WIFI_CLOUD',
  };
}

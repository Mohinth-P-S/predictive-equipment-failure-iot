import React from 'react';
import { Fan, Flame, Zap, ShieldCheck, ShieldAlert } from 'lucide-react';
import { THRESHOLDS } from '../utils/telemetryParser';

const GAUGE_CX = 130;
const GAUGE_CY = 140;
const GAUGE_R = 102;
const GAUGE_START_DEG = 164;
const GAUGE_END_DEG = 376;
const GAUGE_SWEEP_DEG = GAUGE_END_DEG - GAUGE_START_DEG;

function polarPoint(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return {
    x: Math.round((cx + r * Math.cos(rad)) * 100) / 100,
    y: Math.round((cy + r * Math.sin(rad)) * 100) / 100,
  };
}

function describeArc(cx, cy, r, startDeg, endDeg) {
  const start = polarPoint(cx, cy, r, startDeg);
  const end = polarPoint(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 1 ${end.x} ${end.y}`;
}

function valueToDeg(fraction) {
  const clamped = Math.max(0, Math.min(1, fraction));
  return GAUGE_START_DEG + clamped * GAUGE_SWEEP_DEG;
}

const ARC_PATH = describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, GAUGE_START_DEG, GAUGE_END_DEG);
const TEMP_WARN_DEG = valueToDeg(THRESHOLDS.TEMP_WARN_C / 60);
const TEMP_FAULT_DEG = valueToDeg(THRESHOLDS.TEMP_FAULT_C / 60);
const CURR_WARN_DEG = valueToDeg(THRESHOLDS.CURR_WARN_A / 3.5);
const CURR_FAULT_DEG = valueToDeg(THRESHOLDS.CURR_FAULT_A / 3.5);

const TEMP_WARN_TICK_IN = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R + 10, TEMP_WARN_DEG);
const TEMP_WARN_TICK_OUT = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R + 17, TEMP_WARN_DEG);
const TEMP_FAULT_TICK_IN = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R + 10, TEMP_FAULT_DEG);
const TEMP_FAULT_TICK_OUT = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R + 17, TEMP_FAULT_DEG);

const CURR_WARN_TICK_IN = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R + 10, CURR_WARN_DEG);
const CURR_WARN_TICK_OUT = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R + 17, CURR_WARN_DEG);
const CURR_FAULT_TICK_IN = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R + 10, CURR_FAULT_DEG);
const CURR_FAULT_TICK_OUT = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R + 17, CURR_FAULT_DEG);

export default function HeroGaugesRow({ connectionState, liveReading }) {
  const isLive = connectionState === 'CONNECTED' && Boolean(liveReading);

  // 1. Temperature Gauge (0 - 60 C)
  const hasValidTemp = isLive && liveReading.temp_c !== null && liveReading.temp_c !== undefined;
  const tempVal = hasValidTemp ? Number(liveReading.temp_c) : null;
  const tempPct = hasValidTemp ? Math.max(0, Math.min(100, (tempVal / 60) * 100)) : 0;

  let tempText = '-- °C';
  let tempSub = 'OFFLINE';
  let tempPill = 'OFFLINE';
  let tempPillClass = 'offline';
  let tempStroke = '#E2A856';
  let tempValueFill = '#9D9282';

  if (isLive && !hasValidTemp) {
    tempText = 'ERR';
    tempSub = 'SENSOR ERR';
    tempPill = 'SENSOR_ERR';
    tempPillClass = 'amber';
    tempStroke = '#E59A49';
    tempValueFill = '#E59A49';
  } else if (hasValidTemp) {
    tempText = `${tempVal.toFixed(1)}°C`;
    if (tempVal >= THRESHOLDS.TEMP_FAULT_C || liveReading.status === 'FAULT_TEMP' || liveReading.status === 'FAULT_BOTH') {
      tempSub = 'CUTOFF';
      tempPill = 'FAULT';
      tempPillClass = 'coral';
      tempStroke = '#DE7364';
      tempValueFill = '#DE7364';
    } else if (tempVal >= THRESHOLDS.TEMP_WARN_C) {
      tempSub = 'WARN';
      tempPill = 'WARNING';
      tempPillClass = 'amber';
      tempStroke = '#E59A49';
      tempValueFill = '#E59A49';
    } else {
      tempSub = 'COOL';
      tempPill = 'NORMAL';
      tempPillClass = 'mint';
      tempStroke = '#72B685';
      tempValueFill = '#72B685';
    }
  }

  // 2. Current Gauge (0 - 3.50 A)
  const currVal = isLive && Number.isFinite(Number(liveReading.current_a)) ? Number(liveReading.current_a) : null;
  const absCurr = currVal !== null ? Math.abs(currVal) : 0;
  const currPct = currVal !== null ? Math.max(0, Math.min(100, (absCurr / 3.5) * 100)) : 0;

  let currText = '-- A';
  let currSub = 'OFFLINE';
  let currPill = 'OFFLINE';
  let currPillClass = 'offline';
  let currStroke = '#E2A856';
  let currValueFill = '#9D9282';

  if (currVal !== null) {
    currText = `${currVal.toFixed(2)} A`;
    if (absCurr >= THRESHOLDS.CURR_FAULT_A || liveReading.status === 'FAULT_CURR' || liveReading.status === 'FAULT_BOTH') {
      currSub = 'OVERCURRENT';
      currPill = 'FAULT';
      currPillClass = 'coral';
      currStroke = '#DE7364';
      currValueFill = '#DE7364';
    } else if (absCurr >= THRESHOLDS.CURR_WARN_A) {
      currSub = 'HIGH LOAD';
      currPill = 'WARNING';
      currPillClass = 'amber';
      currStroke = '#E59A49';
      currValueFill = '#E59A49';
    } else {
      currSub = 'SAFE LOAD';
      currPill = 'NORMAL';
      currPillClass = 'mint';
      currStroke = '#E2A856';
      currValueFill = '#E2A856';
    }
  }

  const adcMv = isLive && Number.isFinite(Number(liveReading.adc_mv)) ? Number(liveReading.adc_mv) : null;
  const adcFillPct = adcMv !== null ? Math.max(0, Math.min(100, (adcMv / THRESHOLDS.ADC_MAX_MV) * 100)) : 0;
  const baselineAdcMv =
    isLive && Number.isFinite(Number(liveReading.zero_mv)) && liveReading.zero_mv > 0
      ? Math.round(Number(liveReading.zero_mv) / THRESHOLDS.DIVIDER_SCALE)
      : THRESHOLDS.ADC_ZERO_DEFAULT_MV;
  const baselinePinPct = Math.max(5, Math.min(95, (baselineAdcMv / THRESHOLDS.ADC_MAX_MV) * 100));

  // 3. Health Index & Fan Visual
  const healthVal =
    isLive && Number.isFinite(Number(liveReading.health_score))
      ? Math.max(0, Math.min(100, Math.round(Number(liveReading.health_score))))
      : null;

  let healthText = '-- %';
  let healthSub = 'OFFLINE';
  let healthPill = 'STANDBY';
  let healthPillClass = 'offline';
  let healthStroke = '#72B685';
  let healthValueFill = '#9D9282';

  if (healthVal !== null) {
    healthText = `${healthVal}%`;
    if (healthVal < 50 || liveReading.latch_tripped) {
      healthSub = 'CRITICAL';
      healthPill = 'CRITICAL';
      healthPillClass = 'coral';
      healthStroke = '#DE7364';
      healthValueFill = '#DE7364';
    } else if (healthVal < 80) {
      healthSub = 'WARNING';
      healthPill = 'WARNING';
      healthPillClass = 'amber';
      healthStroke = '#E59A49';
      healthValueFill = '#E59A49';
    } else {
      healthSub = 'HEALTHY';
      healthPill = 'HEALTHY';
      healthPillClass = 'mint';
      healthStroke = '#72B685';
      healthValueFill = '#72B685';
    }
  }

  let relayBadgeText = 'OFFLINE';
  let relayBadgeClass = 'offline';
  const fanRunning = isLive && Boolean(liveReading?.relay_on);

  if (isLive) {
    if (liveReading.relay_on) {
      relayBadgeText = 'ON';
      relayBadgeClass = liveReading.status === 'WARNING' ? 'amber' : 'mint';
    } else {
      relayBadgeText = liveReading.latch_tripped ? 'CUTOFF' : 'OFF';
      relayBadgeClass = 'coral';
    }
  }

  return (
    <section className="gauges-row" aria-label="Visual Telemetry Gauges">
      {/* Gauge 1: Temperature */}
      <article className="card">
        <div className="card-header">
          <div className="card-title-icon">
            <span className={`icon-pill ${tempPillClass}`}>
              <Flame size={16} />
            </span>
            <div>
              <h2 className="card-title">Temperature</h2>
            </div>
          </div>
          <span className={`pill-tag ${tempPillClass}`}>{tempPill}</span>
        </div>

        <div className="gauge-stage">
          <svg className="gauge-svg" viewBox="0 0 260 206" role="img" aria-label={`Temperature: ${tempText}`}>
            <path d={ARC_PATH} fill="none" stroke="#3E352E" strokeWidth="18" strokeLinecap="round" />
            <path
              d={describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, GAUGE_START_DEG, TEMP_WARN_DEG - 1.5)}
              fill="none"
              stroke="rgba(114, 182, 133, 0.35)"
              strokeWidth="6"
              strokeLinecap="round"
            />
            <path
              d={describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, TEMP_WARN_DEG + 1.5, TEMP_FAULT_DEG - 1.5)}
              fill="none"
              stroke="rgba(229, 154, 73, 0.48)"
              strokeWidth="6"
            />
            <path
              d={describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, TEMP_FAULT_DEG + 1.5, GAUGE_END_DEG)}
              fill="none"
              stroke="rgba(222, 115, 100, 0.48)"
              strokeWidth="6"
              strokeLinecap="round"
            />

            <path
              d={ARC_PATH}
              pathLength="100"
              fill="none"
              stroke={tempStroke}
              strokeWidth="18"
              strokeLinecap="round"
              strokeDasharray="100"
              strokeDashoffset={100 - tempPct}
              opacity={hasValidTemp ? 1 : 0.18}
              style={{ transition: 'stroke-dashoffset 0.35s ease, stroke 0.25s ease' }}
            />

            <line
              x1={TEMP_WARN_TICK_IN.x}
              y1={TEMP_WARN_TICK_IN.y}
              x2={TEMP_WARN_TICK_OUT.x}
              y2={TEMP_WARN_TICK_OUT.y}
              stroke="#E59A49"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <text x="154" y="15" fill="#E59A49" fontFamily="JetBrains Mono" fontSize="10" fontWeight="700" textAnchor="middle">
              34° WARN
            </text>

            <line
              x1={TEMP_FAULT_TICK_IN.x}
              y1={TEMP_FAULT_TICK_IN.y}
              x2={TEMP_FAULT_TICK_OUT.x}
              y2={TEMP_FAULT_TICK_OUT.y}
              stroke="#DE7364"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <text x="203" y="39" fill="#DE7364" fontFamily="JetBrains Mono" fontSize="10" fontWeight="700" textAnchor="start">
              40° CUT
            </text>

            <text x="130" y="134" fill={tempValueFill} fontFamily="JetBrains Mono" fontSize="36" fontWeight="700" textAnchor="middle">
              {tempText}
            </text>
            <text x="130" y="158" fill="#9D9282" fontFamily="JetBrains Mono" fontSize="10.5" fontWeight="600" textAnchor="middle">
              {tempSub}
            </text>

            <text x="26" y="192" fill="#9D9282" fontFamily="JetBrains Mono" fontSize="10">0°C</text>
            <text x="234" y="192" fill="#9D9282" fontFamily="JetBrains Mono" fontSize="10" textAnchor="end">60°C</text>
          </svg>
        </div>
      </article>

      {/* Gauge 2: Current & ADC */}
      <article className="card">
        <div className="card-header">
          <div className="card-title-icon">
            <span className={`icon-pill ${currPillClass}`}>
              <Zap size={16} />
            </span>
            <div>
              <h2 className="card-title">Load Current</h2>
            </div>
          </div>
          <span className={`pill-tag ${currPillClass}`}>{currPill}</span>
        </div>

        <div className="gauge-stage">
          <svg className="gauge-svg" viewBox="0 0 260 206" role="img" aria-label={`Load Current: ${currText}`}>
            <path d={ARC_PATH} fill="none" stroke="#3E352E" strokeWidth="18" strokeLinecap="round" />
            <path
              d={describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, GAUGE_START_DEG, CURR_WARN_DEG - 1.5)}
              fill="none"
              stroke="rgba(226, 168, 86, 0.35)"
              strokeWidth="6"
              strokeLinecap="round"
            />
            <path
              d={describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, CURR_WARN_DEG + 1.5, CURR_FAULT_DEG - 1.5)}
              fill="none"
              stroke="rgba(229, 154, 73, 0.48)"
              strokeWidth="6"
            />
            <path
              d={describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, CURR_FAULT_DEG + 1.5, GAUGE_END_DEG)}
              fill="none"
              stroke="rgba(222, 115, 100, 0.48)"
              strokeWidth="6"
              strokeLinecap="round"
            />

            <path
              d={ARC_PATH}
              pathLength="100"
              fill="none"
              stroke={currStroke}
              strokeWidth="18"
              strokeLinecap="round"
              strokeDasharray="100"
              strokeDashoffset={100 - currPct}
              opacity={currVal !== null ? 1 : 0.18}
              style={{ transition: 'stroke-dashoffset 0.35s ease, stroke 0.25s ease' }}
            />

            <line
              x1={CURR_WARN_TICK_IN.x}
              y1={CURR_WARN_TICK_IN.y}
              x2={CURR_WARN_TICK_OUT.x}
              y2={CURR_WARN_TICK_OUT.y}
              stroke="#E59A49"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <text x="95" y="18" fill="#E59A49" fontFamily="JetBrains Mono" fontSize="10" fontWeight="700" textAnchor="end">
              1.50A WARN
            </text>

            <line
              x1={CURR_FAULT_TICK_IN.x}
              y1={CURR_FAULT_TICK_IN.y}
              x2={CURR_FAULT_TICK_OUT.x}
              y2={CURR_FAULT_TICK_OUT.y}
              stroke="#DE7364"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <text x="189" y="30" fill="#DE7364" fontFamily="JetBrains Mono" fontSize="10" fontWeight="700" textAnchor="start">
              2.20A CUT
            </text>

            <text x="130" y="134" fill={currValueFill} fontFamily="JetBrains Mono" fontSize="36" fontWeight="700" textAnchor="middle">
              {currText}
            </text>
            <text x="130" y="158" fill="#9D9282" fontFamily="JetBrains Mono" fontSize="10.5" fontWeight="600" textAnchor="middle">
              {currSub}
            </text>

            <text x="26" y="192" fill="#9D9282" fontFamily="JetBrains Mono" fontSize="10">0.0A</text>
            <text x="234" y="192" fill="#9D9282" fontFamily="JetBrains Mono" fontSize="10" textAnchor="end">3.5A</text>
          </svg>

          <div className="adc-meter">
            <div className="adc-meter-head">
              <span>ADC Voltage (D34)</span>
              <strong style={{ color: 'var(--text-primary)' }}>
                {adcMv !== null ? `${adcMv} mV` : '-- mV'}
              </strong>
            </div>
            <div className="adc-track">
              <div className="adc-fill" style={{ width: `${adcFillPct}%` }} />
              <div className="adc-baseline-pin" style={{ left: `${baselinePinPct}%` }} title={`0A ~${baselineAdcMv} mV`} />
            </div>
          </div>
        </div>
      </article>

      {/* Gauge 3: Pictorial Motor Health & Fan State */}
      <article className="card">
        <div className="card-header">
          <div className="card-title-icon">
            <span className={`icon-pill ${healthPillClass}`}>
              {healthVal !== null && healthVal < 50 ? <ShieldAlert size={16} /> : <ShieldCheck size={16} />}
            </span>
            <div>
              <h2 className="card-title">Motor Health</h2>
            </div>
          </div>
          <span className={`pill-tag ${healthPillClass}`}>{healthPill}</span>
        </div>

        <div className="gauge-stage">
          <svg
            className="gauge-svg"
            viewBox="0 0 260 175"
            style={{ maxWidth: '215px' }}
            role="img"
            aria-label={`Motor Health: ${healthText}`}
          >
            <circle cx="130" cy="88" r="68" fill="none" stroke="#3E352E" strokeWidth="15" />
            <circle
              cx="130"
              cy="88"
              r="68"
              pathLength="100"
              fill="none"
              stroke={healthStroke}
              strokeWidth="15"
              strokeLinecap="round"
              strokeDasharray="100"
              strokeDashoffset={100 - (healthVal ?? 0)}
              transform="rotate(-90 130 88)"
              opacity={healthVal !== null ? 1 : 0.22}
              style={{ transition: 'stroke-dashoffset 0.35s ease, stroke 0.25s ease' }}
            />
            <circle cx="130" cy="88" r="51" fill="rgba(24, 21, 18, 0.55)" stroke="rgba(166, 150, 128, 0.2)" strokeWidth="1" />
            <text x="130" y="90" fill={healthValueFill} fontFamily="JetBrains Mono" fontSize="33" fontWeight="700" textAnchor="middle">
              {healthText}
            </text>
            <text x="130" y="111" fill="#9D9282" fontFamily="JetBrains Mono" fontSize="10" fontWeight="600" textAnchor="middle">
              {healthSub}
            </text>
          </svg>

          <div className="relay-safety-box">
            <div className="pictorial-fan-row">
              <div className={`fan-glyph ${fanRunning ? 'spinning' : isLive ? 'stopped' : 'offline'}`}>
                <Fan size={22} />
              </div>
              <div className="relay-safety-label">
                <strong>12V Cooling Fan &amp; Relay D26</strong>
                <span>{fanRunning ? 'Running' : isLive ? 'Stopped' : 'No Signal'}</span>
              </div>
            </div>
            <span className={`pill-tag ${relayBadgeClass}`}>{relayBadgeText}</span>
          </div>
        </div>
      </article>
    </section>
  );
}

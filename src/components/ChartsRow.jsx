import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ReferenceArea,
} from 'recharts';
import {
  buildChartSeriesWithGaps,
  computeZoneStats,
  filterReadingsByWindow,
  formatShortTime,
} from '../utils/formatters';
import { THRESHOLDS } from '../utils/telemetryParser';

const WINDOWS = [
  { key: '15m', label: '15m' },
  { key: '1h', label: '1h' },
  { key: '24h', label: '24h' },
  { key: 'all', label: 'All' },
];

function GapBandLabel({ viewBox, text = 'OFFLINE' }) {
  if (!viewBox || !Number.isFinite(viewBox.width)) return null;
  const w = Math.abs(viewBox.width);
  if (w < 30) return null;
  const x0 = Math.min(viewBox.x, viewBox.x + viewBox.width);

  let labelText = '';
  if (w >= 132) {
    labelText = text;
  } else if (w >= 96) {
    labelText = 'OFFLINE GAP';
  } else if (w >= 58) {
    labelText = 'OFFLINE';
  } else {
    labelText = 'GAP';
  }

  return (
    <text
      x={x0 + w / 2}
      y={viewBox.y + 13}
      fill="#DE7364"
      fontSize={9.5}
      fontFamily="JetBrains Mono, monospace"
      fontWeight={700}
      textAnchor="middle"
      pointerEvents="none"
    >
      {labelText}
    </text>
  );
}

function CustomTelemetryTooltip({ active, payload }) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  if (row.isGap) {
    return (
      <div
        style={{
          background: 'rgba(32, 28, 24, 0.96)',
          border: '1px solid rgba(222, 115, 100, 0.5)',
          borderRadius: 10,
          padding: '10px 12px',
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 11,
          color: '#EFE9DF',
        }}
      >
        <div style={{ color: '#DE7364', fontWeight: 700, marginBottom: 4 }}>SIGNAL OFFLINE GAP</div>
        <div style={{ color: '#C7BCAB' }}>Time: {row.timeLabel}</div>
        <div style={{ color: '#9D9282' }}>Offline break</div>
      </div>
    );
  }

  return (
    <div
      style={{
        background: 'rgba(32, 28, 24, 0.96)',
        border: '1px solid rgba(226, 168, 86, 0.45)',
        borderRadius: 10,
        padding: '10px 12px',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 11,
        color: '#EFE9DF',
        boxShadow: '0 10px 25px rgba(0,0,0,0.45)',
      }}
    >
      <div style={{ color: '#E2A856', fontWeight: 700, marginBottom: 5 }}>
        {row.fullTime || row.timeLabel}
      </div>
      <div>
        Temp: <strong style={{ color: '#F0BE73' }}>{row.temp_c !== null ? `${row.temp_c.toFixed(2)} °C` : 'ERR (-127)'}</strong>
      </div>
      <div>
        Current: <strong style={{ color: '#72B685' }}>{row.current_a !== null ? `${Number(row.current_a).toFixed(2)} A` : '--'}</strong>
      </div>
      <div>ADC: <strong>{row.adc_mv !== null && row.adc_mv !== undefined ? `${row.adc_mv} mV` : '--'}</strong></div>
      <div>Relay: <strong>{row.relay_on === true ? 'ON (LOW)' : row.relay_on === false ? 'OFF (CUTOFF)' : '--'}</strong></div>
      <div>Status: <strong style={{ color: '#E59A49' }}>{row.status}</strong></div>
    </div>
  );
}

export default function ChartsRow({
  telemetryReadings,
  connectionEvents,
  connectionState,
  heartbeatTimeoutSec,
  liveReading,
}) {
  const [windowKey, setWindowKey] = useState('15m');

  const windowedReadings = useMemo(
    () => filterReadingsByWindow(telemetryReadings, windowKey),
    [telemetryReadings, windowKey]
  );

  const { points, gapBands } = useMemo(
    () =>
      buildChartSeriesWithGaps({
        telemetryReadings: windowedReadings,
        connectionEvents,
        connectionState,
        heartbeatTimeoutSec,
        windowKey,
      }),
    [windowedReadings, connectionEvents, connectionState, heartbeatTimeoutSec, windowKey]
  );

  const zoneStats = useMemo(
    () => computeZoneStats(windowedReadings, connectionState),
    [windowedReadings, connectionState]
  );

  const { tempDomainMax, currDomainMax } = useMemo(() => {
    let maxTemp = 0;
    let maxCurr = 0;
    for (const p of points) {
      if (p.temp_c !== null && p.temp_c !== undefined) {
        const t = Number(p.temp_c);
        if (Number.isFinite(t) && t > maxTemp) maxTemp = t;
      }
      if (p.current_a !== null && p.current_a !== undefined) {
        const c = Math.abs(Number(p.current_a));
        if (Number.isFinite(c) && c > maxCurr) maxCurr = c;
      }
    }
    return {
      tempDomainMax: maxTemp > 55 ? Math.ceil((maxTemp + 5) / 5) * 5 : 55,
      currDomainMax: maxCurr > 3.5 ? Math.ceil(maxCurr * 1.1) : 3.5,
    };
  }, [points]);

  const hasChartData = points.length > 0;
  const chartData = useMemo(() => {
    if (hasChartData) return points;
    const now = Date.now();
    return [
      { timestampMs: now - 15 * 60 * 1000, timeLabel: formatShortTime(now - 15 * 60 * 1000), temp_c: null, current_a: null },
      { timestampMs: now, timeLabel: formatShortTime(now), temp_c: null, current_a: null },
    ];
  }, [hasChartData, points]);
  const maxSamples = Math.max(1, zoneStats.totalSamples);

  const thermalPct = zoneStats.totalSamples > 0 ? Math.round((zoneStats.thermalTrips / maxSamples) * 100) : 0;
  const currPct = zoneStats.totalSamples > 0 ? Math.round((zoneStats.overcurrentTrips / maxSamples) * 100) : 0;
  const sensorErrPct = zoneStats.totalSamples > 0 ? Math.round((zoneStats.sensorErrCount / maxSamples) * 100) : 0;

  const isLive = connectionState === 'CONNECTED' && Boolean(liveReading);
  const adcMv = isLive && Number.isFinite(Number(liveReading.adc_mv)) ? Number(liveReading.adc_mv) : null;
  const adcPct = adcMv !== null ? Math.max(0, Math.min(100, Math.round((adcMv / THRESHOLDS.ADC_MAX_MV) * 100))) : 0;

  const leftSamplePillText =
    windowedReadings.length > 0
      ? `${windowedReadings.length} REAL SAMPLES`
      : telemetryReadings.length > 0
        ? `0 IN ${windowKey.toUpperCase()}`
        : '0 LIVE SAMPLES';

  const rightSamplePillText =
    windowedReadings.length > 0
      ? `${windowedReadings.length} LIVE SAMPLES`
      : telemetryReadings.length > 0
        ? `0 IN ${windowKey.toUpperCase()}`
        : '0 LIVE SAMPLES';

  return (
    <section className="charts-row" aria-label="Time Series and Bar Breakdown Charts">
      {/* Left: Dual-Axis Temp & Current Time-Series Chart */}
      <article className="card">
        <div className="card-header">
          <h2 className="card-title">Temperature &amp; Current Trend</h2>
          <span className={`pill-tag ${hasChartData ? 'cyan' : 'offline'}`}>
            {leftSamplePillText}
          </span>
        </div>

        <div className="chart-toolbar">
          <div className="chart-legend">
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: 'var(--cyan)' }} />
              Temp (°C)
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: 'var(--mint)' }} />
              Current (A)
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: 'var(--amber)' }} />
              Warn (34°C / 1.50A)
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: 'var(--coral)' }} />
              Cutoff (40°C / 2.20A)
            </span>
            <span className="legend-item">
              <span className="legend-swatch dashed" />
              Offline Gap
            </span>
          </div>
          <div className="filter-pills" role="group" aria-label="Time window filter">
            {WINDOWS.map((w) => (
              <button
                key={w.key}
                type="button"
                className={`filter-pill ${windowKey === w.key ? 'active' : ''}`}
                onClick={() => setWindowKey(w.key)}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>

        <div className="chart-frame">
          <ResponsiveContainer width="100%" height={275} minWidth={200}>
            <ComposedChart data={chartData} margin={{ top: 20, right: 16, left: -4, bottom: 8 }}>
              <defs>
                <linearGradient id="sgTempFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#E2A856" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="#E2A856" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#3E352E" strokeDasharray="3 3" />
              <XAxis
                dataKey="timestampMs"
                type="number"
                scale="time"
                domain={['dataMin', 'dataMax']}
                padding={{ left: 18, right: 18 }}
                tickMargin={6}
                minTickGap={24}
                stroke="#847A6C"
                tick={{ fill: '#9D9282', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                tickFormatter={(ms) => formatShortTime(ms)}
              />
              <YAxis
                yAxisId="temp"
                domain={[0, tempDomainMax]}
                stroke="#E2A856"
                tick={{ fill: '#E2A856', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                tickFormatter={(v) => `${v}°C`}
              />
              <YAxis
                yAxisId="curr"
                orientation="right"
                domain={[0, currDomainMax]}
                stroke="#72B685"
                tick={{ fill: '#72B685', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                tickFormatter={(v) => `${v}A`}
              />
              <Tooltip content={<CustomTelemetryTooltip />} />

              <ReferenceLine
                yAxisId="temp"
                y={THRESHOLDS.TEMP_WARN_C}
                stroke="#E59A49"
                strokeDasharray="4 4"
                strokeWidth={1.5}
              />
              <ReferenceLine
                yAxisId="temp"
                y={THRESHOLDS.TEMP_FAULT_C}
                stroke="#DE7364"
                strokeDasharray="6 4"
                strokeWidth={1.5}
              />

              {gapBands.map((band, idx) => (
                <ReferenceArea
                  key={`${band.x1}-${idx}`}
                  yAxisId="temp"
                  x1={band.x1}
                  x2={band.x2}
                  fill="rgba(222, 115, 100, 0.14)"
                  stroke="rgba(222, 115, 100, 0.4)"
                  strokeDasharray="4 4"
                  label={<GapBandLabel text={band.label || 'OFFLINE'} />}
                />
              ))}

              <Area
                yAxisId="temp"
                type="monotone"
                dataKey="temp_c"
                name="Temp (°C)"
                stroke="#E2A856"
                strokeWidth={2.5}
                fill="url(#sgTempFill)"
                connectNulls={false}
                isAnimationActive={false}
                dot={{ r: 3, fill: '#E2A856', stroke: '#181512', strokeWidth: 1.5 }}
                activeDot={{ r: 5 }}
              />
              <Line
                yAxisId="curr"
                type="monotone"
                dataKey="current_a"
                name="Current (A)"
                stroke="#72B685"
                strokeWidth={2.2}
                connectNulls={false}
                isAnimationActive={false}
                dot={{ r: 2.5, fill: '#72B685', stroke: '#181512', strokeWidth: 1 }}
              />
            </ComposedChart>
          </ResponsiveContainer>

          {!hasChartData && (
            <div className="chart-empty-overlay">
              <div className="chart-empty-box">
                <div className="chart-empty-title">
                  {telemetryReadings.length > 0
                    ? `NO SAMPLES IN ${windowKey.toUpperCase()} WINDOW`
                    : connectionState === 'DISCONNECTED'
                      ? 'DISCONNECTED'
                      : 'NO LIVE DATA'}
                </div>
                <div className="chart-empty-sub">
                  {telemetryReadings.length > 0
                    ? `Switch window to All (${telemetryReadings.length} older)`
                    : 'Waiting for ESP32 hardware signal'}
                </div>
              </div>
            </div>
          )}
        </div>
      </article>

      {/* Right: Operating Zone % + Fault Trigger Breakdown Bar Graphs */}
      <article className="card">
        <div className="card-header">
          <h2 className="card-title">Operating Zones &amp; Fault Bars</h2>
          <span className={`pill-tag ${zoneStats.totalSamples > 0 ? 'mint' : 'offline'}`}>
            {rightSamplePillText}
          </span>
        </div>

        <div className="bar-panels">
          {/* Stacked Operating Zone % Bar */}
          <div className="bar-block">
            <div className="bar-block-title">
              <span>Operating Zone (%)</span>
              <span style={{ color: zoneStats.totalSamples > 0 ? 'var(--cyan)' : 'var(--text-muted)' }}>
                {zoneStats.totalSamples > 0 ? 'Live Shares' : 'Offline'}
              </span>
            </div>

            <div className="stacked-bar" aria-label="Operating zone stacked bar chart">
              {zoneStats.totalSamples === 0 ? (
                <div className="seg" style={{ width: '100%', background: '#493F37', color: 'var(--text-primary)' }}>
                  100% OFFLINE
                </div>
              ) : (
                <>
                  {zoneStats.normalPct > 0 && (
                    <div className="seg" style={{ width: `${zoneStats.normalPct}%`, background: 'var(--mint)' }}>
                      {zoneStats.normalPct >= 10 ? `${zoneStats.normalPct}%` : ''}
                    </div>
                  )}
                  {zoneStats.warnPct > 0 && (
                    <div className="seg" style={{ width: `${zoneStats.warnPct}%`, background: 'var(--amber)' }}>
                      {zoneStats.warnPct >= 10 ? `${zoneStats.warnPct}%` : ''}
                    </div>
                  )}
                  {zoneStats.cutoffPct > 0 && (
                    <div className="seg" style={{ width: `${zoneStats.cutoffPct}%`, background: 'var(--coral)' }}>
                      {zoneStats.cutoffPct >= 10 ? `${zoneStats.cutoffPct}%` : ''}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="zone-rows">
              <div className="zone-stat-row">
                <span style={{ color: 'var(--mint)' }}>● NORMAL</span>
                <strong style={{ color: 'var(--text-primary)' }}>
                  {zoneStats.normalPct}% ({zoneStats.normalCount})
                </strong>
              </div>
              <div className="zone-stat-row">
                <span style={{ color: 'var(--amber)' }}>● WARNING</span>
                <strong style={{ color: 'var(--text-primary)' }}>
                  {zoneStats.warnPct}% ({zoneStats.warnCount})
                </strong>
              </div>
              <div className="zone-stat-row">
                <span style={{ color: 'var(--coral)' }}>● CUTOFF / ERR</span>
                <strong style={{ color: 'var(--text-primary)' }}>
                  {zoneStats.cutoffPct}% ({zoneStats.cutoffCount})
                </strong>
              </div>
              <div className="zone-stat-row">
                <span style={{ color: 'var(--text-muted)' }}>● OFFLINE NOW</span>
                <strong style={{ color: 'var(--text-primary)' }}>
                  {zoneStats.isCurrentlyOffline ? 'YES (100%)' : 'NO (LIVE)'}
                </strong>
              </div>
            </div>
          </div>

          {/* Horizontal Fault & Signal Breakdown Bars */}
          <div className="bar-block">
            <div className="bar-block-title">
              <span>Fault &amp; Signal Bars</span>
              <span>Share</span>
            </div>
            <div className="fault-bars">
              <div className="fbar-row">
                <span className="fbar-label">Thermal Trips ≥40°C</span>
                <div className="fbar-track">
                  <div
                    className="fbar-fill"
                    style={{
                      width: `${thermalPct}%`,
                      background: 'linear-gradient(90deg, var(--amber), var(--coral))',
                    }}
                  />
                </div>
                <span className="fbar-val">
                  {thermalPct}% ({zoneStats.thermalTrips})
                </span>
              </div>

              <div className="fbar-row">
                <span className="fbar-label">Overcurrent ≥2.20A</span>
                <div className="fbar-track">
                  <div className="fbar-fill" style={{ width: `${currPct}%`, background: 'var(--coral)' }} />
                </div>
                <span className="fbar-val">
                  {currPct}% ({zoneStats.overcurrentTrips})
                </span>
              </div>

              <div className="fbar-row">
                <span className="fbar-label">Sensor ERR (-127°C)</span>
                <div className="fbar-track">
                  <div className="fbar-fill" style={{ width: `${sensorErrPct}%`, background: 'var(--amber)' }} />
                </div>
                <span className="fbar-val">
                  {sensorErrPct}% ({zoneStats.sensorErrCount})
                </span>
              </div>

              <div className="fbar-row">
                <span className="fbar-label">ADC Baseline Health</span>
                <div className="fbar-track">
                  <div className="fbar-fill" style={{ width: `${adcPct}%`, background: 'var(--cyan)' }} />
                </div>
                <span className="fbar-val">{adcMv !== null ? `${adcMv} mV` : '-- mV'}</span>
              </div>
            </div>
          </div>
        </div>
      </article>
    </section>
  );
}

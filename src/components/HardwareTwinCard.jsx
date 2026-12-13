import React from 'react';
import { Lightbulb, Volume2, VolumeX, Power, RotateCcw, Thermometer, Activity } from 'lucide-react';
import { deriveLedsFromTelemetry } from '../utils/telemetryParser';

export default function HardwareTwinCard({
  connectionState,
  liveReading,
  onSendCommand,
  commandBusy,
  latestCommand,
}) {
  const isLive = connectionState === 'CONNECTED' && Boolean(liveReading);
  const leds = isLive ? deriveLedsFromTelemetry(liveReading) : { green: false, yellow: false, red: false };

  let modePillText = 'OFFLINE';
  let modePillClass = 'offline';

  let d18State = '--';
  let d19State = '--';
  let d21State = '--';
  let d22State = '--';
  let d26State = '--';

  let d18Tone = 'idle';
  let d19Tone = 'idle';
  let d21Tone = 'idle';
  let d22Tone = 'idle';
  let d26Tone = 'idle';

  if (isLive) {
    d18State = leds.green ? 'ON' : 'OFF';
    d19State = leds.yellow ? 'ON' : 'OFF';
    d21State = leds.red ? 'FAULT' : 'OFF';

    if (leds.green) d18Tone = 'mint';
    if (leds.yellow) d19Tone = 'amber';
    if (leds.red) d21Tone = 'coral';

    if (liveReading.buzzer_active) {
      const fault = liveReading.latch_tripped || String(liveReading.status || '').startsWith('FAULT');
      d22State = fault ? 'ALARM' : 'CHIRP';
      d22Tone = fault ? 'coral' : 'amber';
    } else {
      d22State = 'MUTED';
    }

    if (liveReading.relay_on) {
      d26State = 'ON';
      d26Tone = 'mint';
    } else {
      d26State = liveReading.latch_tripped ? 'CUTOFF' : 'OFF';
      d26Tone = 'coral';
    }

    if (liveReading.latch_tripped || String(liveReading.status || '').startsWith('FAULT')) {
      modePillText = 'LATCH TRIPPED';
      modePillClass = 'coral';
    } else if (liveReading.status === 'WARNING' || liveReading.status === 'SENSOR_ERR') {
      modePillText = liveReading.status;
      modePillClass = 'amber';
    } else {
      modePillText = 'ACTIVE';
      modePillClass = 'mint';
    }
  }

  return (
    <section className="card" aria-label="ESP32 Hardware Twin and Pin Mimic">
      <div className="card-header">
        <div className="hw-header-meta">
          <h2 className="card-title">Hardware Indicators &amp; Controls</h2>
          <div className="sensor-chips-inline">
            <span className="pill-tag">
              <Thermometer size={12} /> D4: {isLive && liveReading.temp_c !== null ? `${Number(liveReading.temp_c).toFixed(1)}°C` : '--'}
            </span>
            <span className="pill-tag">
              <Activity size={12} /> D34: {isLive && Number.isFinite(Number(liveReading.current_a)) ? `${Number(liveReading.current_a).toFixed(2)}A` : '--'}
            </span>
          </div>
        </div>
        <span className={`pill-tag ${modePillClass}`}>{modePillText}</span>
      </div>

      <div className="hw-grid">
        {/* D18 Green LED */}
        <div className={`pin-card tone-${d18Tone}`}>
          <span className="gpio-badge">D18</span>
          <div className={`pictorial-circle ${d18Tone !== 'idle' ? `on-${d18Tone}` : ''}`}>
            <Lightbulb size={22} />
          </div>
          <div className="pin-name">Green LED</div>
          <div className="pin-state">{d18State}</div>
        </div>

        {/* D19 Yellow LED */}
        <div className={`pin-card tone-${d19Tone}`}>
          <span className="gpio-badge">D19</span>
          <div className={`pictorial-circle ${d19Tone !== 'idle' ? `on-${d19Tone}` : ''}`}>
            <Lightbulb size={22} />
          </div>
          <div className="pin-name">Yellow LED</div>
          <div className="pin-state">{d19State}</div>
        </div>

        {/* D21 Red LED */}
        <div className={`pin-card tone-${d21Tone}`}>
          <span className="gpio-badge">D21</span>
          <div className={`pictorial-circle ${d21Tone !== 'idle' ? `on-${d21Tone}` : ''}`}>
            <Lightbulb size={22} />
          </div>
          <div className="pin-name">Red LED</div>
          <div className="pin-state">{d21State}</div>
        </div>

        {/* D22 Active Buzzer */}
        <div className={`pin-card tone-${d22Tone}`}>
          <span className="gpio-badge">D22</span>
          <div className={`pictorial-circle ${d22Tone !== 'idle' ? `on-${d22Tone}` : ''}`}>
            {d22Tone !== 'idle' ? <Volume2 size={22} /> : <VolumeX size={22} />}
          </div>
          <div className="pin-name">Buzzer</div>
          <div className="pin-state">{d22State}</div>
        </div>

        {/* D26 Active-LOW Relay */}
        <div className={`pin-card tone-${d26Tone}`}>
          <span className="gpio-badge">D26</span>
          <div className={`pictorial-circle ${d26Tone !== 'idle' ? `on-${d26Tone}` : ''}`}>
            <Power size={22} />
          </div>
          <div className="pin-name">Relay ({d26State})</div>
          <div className="relay-mini-actions">
            <button
              type="button"
              className="mini-cmd-btn"
              disabled={!isLive || commandBusy}
              onClick={() => onSendCommand('RELAY_ON')}
            >
              RELAY ON
            </button>
            <button
              type="button"
              className="mini-cmd-btn"
              disabled={!isLive || commandBusy}
              onClick={() => onSendCommand('RELAY_OFF')}
            >
              RELAY OFF
            </button>
          </div>
        </div>

        {/* D27 Manual Latch Reset */}
        <div className="pin-card reset-tile">
          <span className="gpio-badge">D27</span>
          <div className="pictorial-circle reset-icon">
            <RotateCcw size={22} />
          </div>
          <div className="pin-name">Safety Reset</div>
          <button
            type="button"
            className="reset-btn"
            disabled={!isLive || commandBusy}
            onClick={() => onSendCommand('RESET_LATCH')}
          >
            {commandBusy ? 'SENDING...' : 'RESET LATCH (D27)'}
          </button>
        </div>
      </div>

      {latestCommand && (
        <div className="sensor-bus-strip">
          <span>
            Last Command: <strong style={{ color: 'var(--cyan)' }}>{latestCommand.command}</strong> ({latestCommand.status})
          </span>
        </div>
      )}
    </section>
  );
}

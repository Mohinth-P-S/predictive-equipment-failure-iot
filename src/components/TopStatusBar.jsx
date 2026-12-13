import React from 'react';
import { Cloud, Wifi, Usb, RefreshCw, Unplug, ShieldAlert, Radio } from 'lucide-react';
import { formatTimestamp } from '../utils/formatters';

export default function TopStatusBar({
  devices,
  selectedDeviceId,
  onSelectDevice,
  device,
  connectionState,
  activeSourceTab,
  onChangeSourceTab,
  realtimeStatus,
  lanIp,
  onChangeLanIp,
  lanActive,
  lanError,
  onConnectLan,
  onDisconnectLan,
  serialSupported,
  serialActive,
  serialError,
  lastSerialRaw,
  onConnectSerial,
  onDisconnectSerial,
  onRefreshCloud,
  onMarkDisconnected,
  latestLiveReading,
  stateCheckedAt,
}) {
  const timeoutSec = device?.heartbeat_timeout_sec ?? 15;
  const lastConnectedStr = formatTimestamp(device?.last_connected_at, false) || '--';
  const lastDisconnectedStr = formatTimestamp(device?.last_disconnected_at, false) || '--';
  const checkedStr = formatTimestamp(stateCheckedAt, false) || '--';

  const isConnected = connectionState === 'CONNECTED';
  const isDisconnected = connectionState === 'DISCONNECTED';
  const isNotConnected = !isConnected && !isDisconnected;

  let bannerClass = 'honest-banner';
  let bannerBadge = 'NO LIVE SIGNAL';
  let bannerText = 'Gauges locked to -- until ESP32 connects';

  if (isDisconnected) {
    bannerClass = 'honest-banner state-disconnected';
    bannerBadge = `DISCONNECTED (>${timeoutSec}s)`;
    bannerText = `Signal lost at ${lastDisconnectedStr} — live data cleared`;
  } else if (isConnected) {
    if (latestLiveReading?.latch_tripped || String(latestLiveReading?.status || '').startsWith('FAULT')) {
      bannerClass = 'honest-banner state-fault';
      bannerBadge = 'FAULT CUTOFF';
      const tVal = latestLiveReading?.temp_c !== null && latestLiveReading?.temp_c !== undefined
        ? `${latestLiveReading.temp_c.toFixed(1)}°C`
        : 'ERR';
      const cVal = `${Number(latestLiveReading?.current_a ?? 0).toFixed(2)}A`;
      bannerText = `${latestLiveReading?.status} (${tVal} / ${cVal}) — Relay OFF • Press D27 or Reset`;
    } else if (latestLiveReading?.status === 'WARNING' || latestLiveReading?.status === 'SENSOR_ERR') {
      bannerClass = 'honest-banner state-warning';
      bannerBadge = latestLiveReading.status === 'SENSOR_ERR' ? 'SENSOR ERR' : 'WARNING';
      bannerText = latestLiveReading.status === 'SENSOR_ERR'
        ? 'Check DS18B20 probe (D4)'
        : 'Temperature >= 34°C or Current >= 1.50A';
    } else {
      bannerClass = 'honest-banner state-connected';
      bannerBadge = 'LIVE';
      bannerText = `Streaming from ${selectedDeviceId}`;
    }
  }

  return (
    <header className="top-bar">
      <div className="top-bar-main">
        {/* Project Title & Team */}
        <div className="brand-block">
          <div>
            <h1 className="brand-title">
              Predictive Equipment Failure System Based on Internet of Things
            </h1>
            <div className="brand-sub">
              <span className="team-chip">Team: Logic Lab</span>
              <span className="node-chip">
                {devices.length > 1 ? (
                  <select
                    aria-label="Select ESP32 device"
                    className="node-select"
                    value={selectedDeviceId}
                    onChange={(e) => onSelectDevice(e.target.value)}
                  >
                    {devices.map((d) => (
                      <option key={d.device_id} value={d.device_id}>
                        {d.device_id}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span>{selectedDeviceId}</span>
                )}
              </span>
            </div>
          </div>
        </div>

        {/* Tri-State Connection Pill + Timestamps */}
        <div className="state-cluster">
          <div className="tristate-row">
            <div className="tristate-pills" role="status" aria-label="Device connection state">
              <div className={`conn-pill state-connected ${isConnected ? 'is-active' : ''}`}>
                <span className="dot" /> CONNECTED
              </div>
              <div className={`conn-pill state-not-connected ${isNotConnected ? 'is-active' : ''}`}>
                <span className="dot" /> NOT CONNECTED
              </div>
              <div className={`conn-pill state-disconnected ${isDisconnected ? 'is-active' : ''}`}>
                <span className="dot" /> DISCONNECTED
              </div>
            </div>
          </div>
          <div className="state-timestamps">
            <div className="ts-mini" title={lastConnectedStr}>
              <span>Connected</span>
              <strong>{lastConnectedStr}</strong>
            </div>
            <div className="ts-mini" title={lastDisconnectedStr}>
              <span>Disconnected</span>
              <strong>{lastDisconnectedStr}</strong>
            </div>
            <div className="ts-mini" title={checkedStr}>
              <span>Checked</span>
              <strong>{checkedStr}</strong>
            </div>
          </div>
        </div>

        {/* Compact Connection Source Controls */}
        <div className="source-controls">
          <div className="source-label">
            <span>Connection</span>
            <span style={{ color: 'var(--cyan)' }}>{timeoutSec}s Watchdog</span>
          </div>
          <div className="source-buttons">
            <button
              type="button"
              className={`src-btn ${activeSourceTab === 'CLOUD' ? 'active' : ''}`}
              onClick={() => onChangeSourceTab('CLOUD')}
              aria-label="Cloud Supabase"
            >
              <span className="src-btn-title">
                <Cloud size={15} color="#E2A856" />
                Cloud
              </span>
            </button>
            <button
              type="button"
              className={`src-btn ${activeSourceTab === 'DIRECT_LAN' ? 'active' : ''}`}
              onClick={() => onChangeSourceTab('DIRECT_LAN')}
              aria-label="Direct Wi-Fi IP"
            >
              <span className="src-btn-title">
                <Wifi size={15} color="#72B685" />
                Wi-Fi IP
              </span>
            </button>
            <button
              type="button"
              className={`src-btn ${activeSourceTab === 'USB_WEB_SERIAL' ? 'active' : ''}`}
              onClick={() => onChangeSourceTab('USB_WEB_SERIAL')}
              aria-label="USB Web Serial"
            >
              <span className="src-btn-title">
                <Usb size={15} color="#E59A49" />
                USB Serial
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Minimal Source Strip + Concise State Line */}
      <div className="source-config-bar">
        {activeSourceTab === 'CLOUD' && (
          <>
            <div className="source-config-left">
              <span className={`pill-tag ${realtimeStatus === 'SUBSCRIBED' ? 'mint' : 'amber'}`}>
                <Radio size={12} /> REALTIME: {realtimeStatus}
              </span>
              <div className={bannerClass} style={{ padding: '5px 12px', borderRadius: 8 }}>
                <span className="banner-badge">{bannerBadge}</span>
                <span className="banner-text">{bannerText}</span>
              </div>
            </div>
            <div className="source-config-right">
              <button type="button" className="action-btn ghost" onClick={onRefreshCloud}>
                <RefreshCw size={13} /> Sync
              </button>
              {isConnected && !lanActive && !serialActive && (
                <button type="button" className="action-btn danger" onClick={onMarkDisconnected}>
                  <Unplug size={13} /> Mark Disconnected
                </button>
              )}
            </div>
          </>
        )}

        {activeSourceTab === 'DIRECT_LAN' && (
          <>
            <div className="source-config-left">
              <label htmlFor="esp-ip-input" className="mono" style={{ fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                ESP32 IP:
              </label>
              <input
                id="esp-ip-input"
                type="text"
                className="ip-input"
                value={lanIp}
                onChange={(e) => onChangeLanIp(e.target.value)}
                placeholder="192.168.1.42"
                disabled={lanActive}
              />
              {lanError && (
                <span className="mono" style={{ fontSize: '11px', color: 'var(--coral)' }}>
                  <ShieldAlert size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  {lanError}
                </span>
              )}
            </div>
            <div className="source-config-right">
              {!lanActive ? (
                <button type="button" className="action-btn" onClick={onConnectLan}>
                  <Wifi size={13} /> Connect IP
                </button>
              ) : (
                <button type="button" className="action-btn danger" onClick={onDisconnectLan}>
                  <Unplug size={13} /> Disconnect
                </button>
              )}
            </div>
          </>
        )}

        {activeSourceTab === 'USB_WEB_SERIAL' && (
          <>
            <div className="source-config-left">
              <span className={`pill-tag ${serialActive ? 'mint' : serialSupported ? 'cyan' : 'coral'}`}>
                {serialActive ? 'USB ACTIVE (115200)' : serialSupported ? 'USB READY' : 'UNSUPPORTED'}
              </span>
              {serialActive && lastSerialRaw && (
                <span className="mono" style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                  {lastSerialRaw.slice(0, 56)}
                </span>
              )}
              {serialError && (
                <span className="mono" style={{ fontSize: '11px', color: 'var(--coral)' }}>
                  {serialError}
                </span>
              )}
            </div>
            <div className="source-config-right">
              {!serialActive ? (
                <button
                  type="button"
                  className="action-btn"
                  disabled={!serialSupported}
                  onClick={onConnectSerial}
                >
                  <Usb size={13} /> Connect USB Port
                </button>
              ) : (
                <button type="button" className="action-btn danger" onClick={onDisconnectSerial}>
                  <Unplug size={13} /> Disconnect USB
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </header>
  );
}

import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TopStatusBar from './components/TopStatusBar';
import HeroGaugesRow from './components/HeroGaugesRow';
import HardwareTwinCard from './components/HardwareTwinCard';
import TimestampConsole from './components/TimestampConsole';

const ChartsRow = lazy(() => import('./components/ChartsRow'));
import {
  DEFAULT_DEVICE_ID,
  normalizeTelemetryPayload,
} from './utils/telemetryParser';
import { buildUnifiedTimeline } from './utils/formatters';
import {
  fetchDashboardSnapshot,
  isSupabaseConfigured,
  pushTelemetryToSupabase,
  queueRemoteCommand,
  runStaleHeartbeatWatchdog,
  subscribeToDeviceRealtime,
  transitionDeviceConnectionState,
  updateDeviceMetadata,
} from './services/supabaseClient';
import {
  createWebSerialController,
  isWebSerialSupported,
} from './services/webSerialService';
import {
  normalizeEspBaseUrl,
  pollDirectLanStatus,
  sendDirectLanCommand,
} from './services/directLanService';

function upsertByIdDesc(list, item, maxLen = 300) {
  if (!item || item.id === undefined || item.id === null) return list;
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx >= 0) {
    const copy = list.slice();
    copy[idx] = item;
    return copy;
  }
  return [item, ...list].slice(0, maxLen);
}

export default function App() {
  const [selectedDeviceId, setSelectedDeviceId] = useState(DEFAULT_DEVICE_ID);
  const [devices, setDevices] = useState([]);
  const [device, setDevice] = useState(null);
  const [connectionEvents, setConnectionEvents] = useState([]);
  const [telemetryReadings, setTelemetryReadings] = useState([]);
  const [commands, setCommands] = useState([]);
  const [realtimeStatus, setRealtimeStatus] = useState(
    isSupabaseConfigured ? 'CONNECTING' : 'UNCONFIGURED'
  );
  const [stateCheckedAt, setStateCheckedAt] = useState(() => new Date().toISOString());

  const [activeSourceTab, setActiveSourceTab] = useState('CLOUD');
  const [localLiveReading, setLocalLiveReading] = useState(null);
  const [commandBusy, setCommandBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState(null);

  // Direct LAN state
  const [lanIp, setLanIp] = useState('192.168.1.42');
  const [lanActive, setLanActive] = useState(false);
  const [lanError, setLanError] = useState(null);
  const lanTimerRef = useRef(null);
  const lanFailureCountRef = useRef(0);
  const lanActiveRef = useRef(false);
  const lanInFlightRef = useRef(false);

  // USB Web Serial state
  const [serialActive, setSerialActive] = useState(false);
  const [serialError, setSerialError] = useState(null);
  const [lastSerialRaw, setLastSerialRaw] = useState('');
  const lastSerialPushMsRef = useRef(0);
  const lastSerialSignatureRef = useRef(null);
  const serialCtrlRef = useRef(null);
  const selectedDeviceRef = useRef(selectedDeviceId);
  selectedDeviceRef.current = selectedDeviceId;
  const deviceStateRef = useRef('NOT_CONNECTED');
  deviceStateRef.current = device?.connection_state || 'NOT_CONNECTED';

  const serialSupported = useMemo(() => isWebSerialSupported(), []);

  const refreshSnapshot = useCallback(async (targetId = selectedDeviceRef.current) => {
    const snap = await fetchDashboardSnapshot(targetId);
    setStateCheckedAt(new Date().toISOString());
    if (!snap.error) {
      setDevices(snap.devices);
      setDevice(snap.device);
      setConnectionEvents(snap.connectionEvents);
      setTelemetryReadings(snap.telemetryReadings);
      setCommands(snap.commands);
      if (snap.device && snap.device.connection_state !== 'CONNECTED') {
        setLocalLiveReading(null);
      }
    } else {
      setActionNotice({ type: 'error', text: `Supabase sync error: ${snap.error}` });
    }
    return snap;
  }, []);

  // Initial load + Watchdog check + Realtime subscription
  useEffect(() => {
    let active = true;

    async function init() {
      await runStaleHeartbeatWatchdog(selectedDeviceId);
      if (!active) return;
      await refreshSnapshot(selectedDeviceId);
    }
    init();

    const unsubscribe = subscribeToDeviceRealtime(selectedDeviceId, {
      onStatusChange: (status) => {
        if (active) setRealtimeStatus(status);
      },
      onDeviceChange: (updated) => {
        if (!active) return;
        setStateCheckedAt(new Date().toISOString());
        setDevice(updated);
        setDevices((prev) => {
          const idx = prev.findIndex((d) => d.device_id === updated.device_id);
          if (idx === -1) return [...prev, updated];
          const next = prev.slice();
          next[idx] = updated;
          return next;
        });
        if (updated.connection_state !== 'CONNECTED') {
          setLocalLiveReading(null);
        }
      },
      onTelemetryInsert: (row) => {
        if (!active) return;
        setStateCheckedAt(new Date().toISOString());
        setTelemetryReadings((prev) => upsertByIdDesc(prev, row, 300));
      },
      onConnectionEventInsert: (evt) => {
        if (!active) return;
        setConnectionEvents((prev) => upsertByIdDesc(prev, evt, 200));
      },
      onCommandChange: (cmdRow) => {
        if (!active) return;
        setCommands((prev) => upsertByIdDesc(prev, cmdRow, 25));
      },
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [selectedDeviceId, refreshSnapshot]);

  // Watchdog interval every 3 seconds when CONNECTED (plus gentle 12s sync fallback)
  useEffect(() => {
    const interval = setInterval(async () => {
      setStateCheckedAt(new Date().toISOString());
      if (device?.connection_state === 'CONNECTED') {
        const { transitioned } = await runStaleHeartbeatWatchdog(selectedDeviceId);
        if (transitioned.length > 0) {
          setLocalLiveReading(null);
          await refreshSnapshot(selectedDeviceId);
        }
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [device?.connection_state, selectedDeviceId, refreshSnapshot]);

  // Initialize Web Serial Controller once
  useEffect(() => {
    serialCtrlRef.current = createWebSerialController({
      onRawLine: (line) => {
        setLastSerialRaw(line);
      },
      onConnected: () => {
        setSerialActive(true);
        setSerialError(null);
        lastSerialSignatureRef.current = null;
        setActionNotice({
          type: 'info',
          text: 'USB Web Serial connected at 115200 baud. Waiting for first ESP32 telemetry line...',
          clearOnDisconnect: true,
        });
      },
      onTelemetry: async (parsed) => {
        setLocalLiveReading(parsed);
        const sig = `${parsed.status}|${parsed.relay_on}|${parsed.latch_tripped}`;
        const stateChanged =
          lastSerialSignatureRef.current === null ||
          lastSerialSignatureRef.current !== sig;
        const now = Date.now();
        if (stateChanged || now - lastSerialPushMsRef.current >= 900) {
          lastSerialPushMsRef.current = now;
          lastSerialSignatureRef.current = sig;
          const { row, error } = await pushTelemetryToSupabase(parsed);
          if (error) {
            setSerialError(`Cloud push failed: ${error}`);
          } else {
            setSerialError(null);
            if (row) {
              setTelemetryReadings((prev) => upsertByIdDesc(prev, row, 300));
            }
            if (deviceStateRef.current !== 'CONNECTED') {
              await refreshSnapshot(selectedDeviceRef.current);
            }
          }
        }
      },
      onDisconnected: async (reason) => {
        setSerialActive(false);
        setLocalLiveReading(null);
        lastSerialSignatureRef.current = null;
        await transitionDeviceConnectionState({
          deviceId: selectedDeviceRef.current,
          newState: 'DISCONNECTED',
          source: 'USB_WEB_SERIAL',
          reason: reason || 'USB Web Serial disconnected',
        });
        await refreshSnapshot(selectedDeviceRef.current);
      },
      onError: (msg) => {
        setSerialError(msg);
      },
    });

    return () => {
      serialCtrlRef.current?.disconnect('Dashboard closed').catch(() => {});
    };
  }, [refreshSnapshot]);

  // Cleanup LAN polling timer on unmount
  useEffect(() => {
    return () => {
      if (lanTimerRef.current) {
        clearInterval(lanTimerRef.current);
        lanTimerRef.current = null;
      }
    };
  }, []);

  const stopLanPolling = useCallback(
    async (reason = 'User disconnected Direct Wi-Fi LAN polling', logTransition = true) => {
      if (lanTimerRef.current) {
        clearInterval(lanTimerRef.current);
        lanTimerRef.current = null;
      }
      const wasActive = lanActiveRef.current;
      lanActiveRef.current = false;
      lanInFlightRef.current = false;
      setLocalLiveReading(null);
      try {
        if (logTransition && wasActive) {
          const { error } = await transitionDeviceConnectionState({
            deviceId: selectedDeviceRef.current,
            newState: 'DISCONNECTED',
            source: 'DIRECT_LAN',
            reason,
          });
          if (error) {
            setLanError(`Disconnect sync error: ${error}`);
          }
          await refreshSnapshot(selectedDeviceRef.current);
        }
      } finally {
        setLanActive(false);
      }
    },
    [refreshSnapshot]
  );

  const handleConnectLan = async () => {
    setLanError(null);
    let baseUrl;
    try {
      baseUrl = normalizeEspBaseUrl(lanIp);
    } catch (err) {
      setLanError(err.message);
      return;
    }

    try {
      const firstReading = await pollDirectLanStatus(baseUrl, selectedDeviceId);
      lanFailureCountRef.current = 0;
      lanInFlightRef.current = false;
      lanActiveRef.current = true;
      setLanActive(true);
      setLocalLiveReading(firstReading);
      await updateDeviceMetadata(selectedDeviceId, {
        ip_address: baseUrl.replace(/^https?:\/\//i, ''),
        firmware_version: firstReading.firmware_version || undefined,
      });
      await pushTelemetryToSupabase(firstReading);
      await refreshSnapshot(selectedDeviceId);

      if (lanTimerRef.current) clearInterval(lanTimerRef.current);
      lanTimerRef.current = setInterval(async () => {
        if (!lanActiveRef.current || lanInFlightRef.current) return;
        lanInFlightRef.current = true;
        try {
          const reading = await pollDirectLanStatus(baseUrl, selectedDeviceRef.current);
          lanFailureCountRef.current = 0;
          setLanError(null);
          setLocalLiveReading(reading);
          await pushTelemetryToSupabase(reading);
        } catch (err) {
          lanFailureCountRef.current += 1;
          setLanError(err.message);
          if (lanFailureCountRef.current >= 3) {
            await stopLanPolling(`LAN poll timeout after 3 retries (${err.message})`, true);
          }
        } finally {
          lanInFlightRef.current = false;
        }
      }, 2000);
    } catch (err) {
      lanActiveRef.current = false;
      lanInFlightRef.current = false;
      setLanActive(false);
      setLanError(
        `${err.message}. Check ESP32 IP, same Wi-Fi network, and CORS/HTTP access.`
      );
    }
  };

  const handleConnectSerial = async () => {
    setSerialError(null);
    try {
      await serialCtrlRef.current?.connect(selectedDeviceId);
    } catch (err) {
      if (err?.name !== 'NotFoundError') {
        setSerialError(err?.message || 'Unable to open USB Serial port.');
      }
    }
  };

  const handleDisconnectSerial = async () => {
    await serialCtrlRef.current?.disconnect('User closed USB Web Serial connection');
  };

  const handleManualDisconnect = async () => {
    setLocalLiveReading(null);
    await transitionDeviceConnectionState({
      deviceId: selectedDeviceId,
      newState: 'DISCONNECTED',
      source: 'DASHBOARD',
      reason: 'Operator manually marked device DISCONNECTED',
    });
    await refreshSnapshot(selectedDeviceId);
  };

  const connectionState = device?.connection_state || 'NOT_CONNECTED';

  // Auto-clear command / transient connection banners when command ACKs or device disconnects
  useEffect(() => {
    if (!actionNotice) return;
    if (actionNotice.clearOnDisconnect && connectionState !== 'CONNECTED') {
      setActionNotice(null);
      return;
    }
    if (actionNotice.commandId !== undefined && actionNotice.commandId !== null) {
      const tracked = commands.find((c) => c.id === actionNotice.commandId);
      if (tracked && tracked.status === 'ACKED') {
        setActionNotice(null);
      } else if (tracked && tracked.status === 'FAILED') {
        setActionNotice({
          type: 'error',
          text: `${tracked.command} (#${tracked.id}) failed on ESP32.`,
          clearOnDisconnect: true,
        });
      }
    }
  }, [actionNotice, commands, connectionState]);

  // CRITICAL ZERO-FAKE-DATA RULE:
  // When NOT_CONNECTED or DISCONNECTED, live gauges/mimic MUST receive null (never stale readings!)
  // Also reject prior-session DB rows whose recorded_at precedes the current session's last_connected_at.
  const liveReading = useMemo(() => {
    if (connectionState !== 'CONNECTED') {
      return null;
    }

    const connectedAtMs = device?.last_connected_at
      ? new Date(device.last_connected_at).getTime()
      : NaN;

    let latestDb = telemetryReadings[0]
      ? normalizeTelemetryPayload(telemetryReadings[0], {
          deviceId: selectedDeviceId,
        })
      : null;

    if (latestDb && Number.isFinite(connectedAtMs)) {
      const dbMs = new Date(latestDb.recorded_at).getTime();
      if (!Number.isFinite(dbMs) || dbMs < connectedAtMs) {
        latestDb = null;
      }
    }

    if (localLiveReading && latestDb) {
      const localMs = new Date(localLiveReading.recorded_at).getTime();
      const dbMs = new Date(latestDb.recorded_at).getTime();
      return localMs >= dbMs ? localLiveReading : latestDb;
    }
    return localLiveReading || latestDb;
  }, [connectionState, device?.last_connected_at, localLiveReading, telemetryReadings, selectedDeviceId]);

  const handleSendCommand = async (command) => {
    if (connectionState !== 'CONNECTED') return;
    setCommandBusy(true);
    setActionNotice(null);
    try {
      if (serialActive && serialCtrlRef.current?.isConnected()) {
        await serialCtrlRef.current.sendCommand(command);
        await queueRemoteCommand(selectedDeviceId, command);
        setActionNotice({
          type: 'info',
          text: `Sent ${command} over USB Web Serial & logged command.`,
          clearOnDisconnect: true,
        });
      } else if (lanActive) {
        const updated = await sendDirectLanCommand(lanIp, command, selectedDeviceId);
        setLocalLiveReading(updated);
        await pushTelemetryToSupabase(updated);
        setActionNotice({
          type: 'info',
          text: `Executed ${command} directly on ESP32 LAN HTTP.`,
          clearOnDisconnect: true,
        });
      } else {
        const { commandRow, error } = await queueRemoteCommand(selectedDeviceId, command);
        if (error) throw new Error(error);
        if (commandRow) {
          setCommands((prev) => upsertByIdDesc(prev, commandRow, 25));
        }
        setActionNotice({
          type: 'info',
          text: `Queued ${command} (#${commandRow?.id ?? ''}) in Supabase for ESP32 execution.`,
          commandId: commandRow?.id ?? null,
          clearOnDisconnect: true,
        });
      }
    } catch (err) {
      setActionNotice({ type: 'error', text: err.message || `Command ${command} failed.` });
    } finally {
      setCommandBusy(false);
    }
  };

  const timelineRows = useMemo(
    () => buildUnifiedTimeline(connectionEvents, telemetryReadings),
    [connectionEvents, telemetryReadings]
  );

  return (
    <div className="app-shell">
      <TopStatusBar
        devices={devices}
        selectedDeviceId={selectedDeviceId}
        onSelectDevice={(id) => {
          setLocalLiveReading(null);
          setActionNotice(null);
          lastSerialSignatureRef.current = null;
          setSelectedDeviceId(id);
        }}
        device={device}
        connectionState={connectionState}
        activeSourceTab={activeSourceTab}
        onChangeSourceTab={setActiveSourceTab}
        realtimeStatus={realtimeStatus}
        lanIp={lanIp}
        onChangeLanIp={setLanIp}
        lanActive={lanActive}
        lanError={lanError}
        onConnectLan={handleConnectLan}
        onDisconnectLan={() => {
          setLanError(null);
          return stopLanPolling('User disconnected Direct Wi-Fi LAN polling', true);
        }}
        serialSupported={serialSupported}
        serialActive={serialActive}
        serialError={serialError}
        lastSerialRaw={lastSerialRaw}
        onConnectSerial={handleConnectSerial}
        onDisconnectSerial={handleDisconnectSerial}
        onRefreshCloud={() => refreshSnapshot(selectedDeviceId)}
        onMarkDisconnected={handleManualDisconnect}
        latestLiveReading={liveReading}
        stateCheckedAt={stateCheckedAt}
      />

      {actionNotice && (
        <div
          role="status"
          className={`honest-banner ${actionNotice.type === 'error' ? 'state-disconnected' : 'state-connected'}`}
          style={{ padding: '9px 14px' }}
        >
          <span className="mono" style={{ fontSize: '12px', color: 'var(--text-primary)' }}>
            {actionNotice.text}
          </span>
          <button
            type="button"
            className="mini-cmd-btn"
            onClick={() => setActionNotice(null)}
          >
            DISMISS
          </button>
        </div>
      )}

      <HeroGaugesRow connectionState={connectionState} liveReading={liveReading} />

      <Suspense
        fallback={
          <section className="charts-row" aria-label="Loading telemetry charts">
            <div className="card" style={{ minHeight: 340, justifyContent: 'center', alignItems: 'center' }}>
              <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                Loading telemetry charts...
              </span>
            </div>
            <div className="card" style={{ minHeight: 340, justifyContent: 'center', alignItems: 'center' }}>
              <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                Loading zone breakdown...
              </span>
            </div>
          </section>
        }
      >
        <ChartsRow
          telemetryReadings={telemetryReadings}
          connectionEvents={connectionEvents}
          connectionState={connectionState}
          heartbeatTimeoutSec={device?.heartbeat_timeout_sec ?? 15}
          liveReading={liveReading}
        />
      </Suspense>

      <HardwareTwinCard
        connectionState={connectionState}
        liveReading={liveReading}
        onSendCommand={handleSendCommand}
        commandBusy={commandBusy}
        latestCommand={commands[0] || null}
      />

      <TimestampConsole timelineRows={timelineRows} />

      <footer className="tokens-footer">
        <span>
          Predictive Equipment Failure System Based on Internet of Things • Team: Logic Lab
        </span>
        <span>
          Warn 34.0°C / 1.50A • Cutoff 40.0°C / 2.20A • Relay D26
        </span>
      </footer>
    </div>
  );
}

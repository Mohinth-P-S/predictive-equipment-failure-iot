import React, { useMemo, useState } from 'react';
import {
  formatTimestamp,
  formatShortTime,
  connectionStateLabel,
  connectionBadgeClass,
  statusColorClass,
} from '../utils/formatters';

function getTimelineSegStyle(row) {
  if (row.connectionState === 'DISCONNECTED') return { cls: 'tl-disc', label: 'DISCONNECTED' };
  if (row.connectionState === 'NOT_CONNECTED') return { cls: 'tl-not', label: 'NOT_CONN' };
  if (row.kind === 'CONNECTION_EVENT') return { cls: 'tl-link', label: 'LINK UP' };
  const st = String(row.status || '').toUpperCase();
  if (st.startsWith('FAULT')) return { cls: 'tl-fault', label: st };
  if (st === 'WARNING' || st === 'SENSOR_ERR') return { cls: 'tl-warn', label: st };
  return { cls: 'tl-conn', label: 'CONNECTED' };
}

export default function TimestampConsole({ timelineRows = [] }) {
  const [filterMode, setFilterMode] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedUid, setSelectedUid] = useState(null);

  const stateChangesCount = useMemo(
    () => timelineRows.filter((r) => r.kind === 'CONNECTION_EVENT').length,
    [timelineRows]
  );

  const faultWarnCount = useMemo(
    () =>
      timelineRows.filter(
        (r) => r.status === 'WARNING' || r.status === 'SENSOR_ERR' || String(r.status || '').startsWith('FAULT')
      ).length,
    [timelineRows]
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return timelineRows.filter((row) => {
      if (filterMode === 'STATE_CHANGES' && row.kind !== 'CONNECTION_EVENT') return false;
      if (
        filterMode === 'FAULTS_WARN' &&
        row.status !== 'WARNING' &&
        row.status !== 'SENSOR_ERR' &&
        !String(row.status || '').startsWith('FAULT')
      ) {
        return false;
      }
      if (!q) return true;
      const tsStr = (formatTimestamp(row.timestamp, true) || '').toLowerCase();
      const stateStr = connectionStateLabel(row.connectionState).toLowerCase();
      const statusStr = String(row.status || row.reason || '').toLowerCase();
      const srcStr = String(row.source || '').toLowerCase();
      return tsStr.includes(q) || stateStr.includes(q) || statusStr.includes(q) || srcStr.includes(q);
    });
  }, [timelineRows, filterMode, searchQuery]);

  const selectedRow = useMemo(() => {
    if (selectedUid) {
      const match = timelineRows.find((r) => r.uid === selectedUid);
      if (match) return match;
    }
    return filteredRows[0] || timelineRows[0] || null;
  }, [timelineRows, filteredRows, selectedUid]);

  const timelineSegments = useMemo(() => {
    const chrono = timelineRows.slice(0, 18).slice().reverse();
    if (chrono.length === 0) {
      return [
        {
          uid: 'empty-not-connected',
          cls: 'tl-not',
          label: 'NOT CONNECTED',
          flex: 1,
          tsLabel: '--:--:--',
        },
      ];
    }

    const grouped = [];
    for (const row of chrono) {
      const meta = getTimelineSegStyle(row);
      const prev = grouped[grouped.length - 1];
      if (prev && prev.cls === meta.cls && prev.label === meta.label && row.kind === 'TELEMETRY' && prev.kind === 'TELEMETRY') {
        prev.count += 1;
        prev.uid = row.uid;
        prev.tsLabel = formatShortTime(row.timestamp);
      } else {
        grouped.push({
          uid: row.uid,
          kind: row.kind,
          cls: meta.cls,
          label: meta.label,
          count: 1,
          tsLabel: formatShortTime(row.timestamp),
        });
      }
    }
    return grouped;
  }, [timelineRows]);

  const isSelectedOffline =
    !selectedRow ||
    selectedRow.connectionState === 'NOT_CONNECTED' ||
    selectedRow.connectionState === 'DISCONNECTED';

  return (
    <section className="card" aria-label="Connection State Timeline and Telemetry Console">
      <div className="card-header">
        <h2 className="card-title">Connection Timeline &amp; Timestamp Data</h2>
        <span className="pill-tag">{timelineRows.length} EVENTS</span>
      </div>

      {/* Visual State Timeline Bar */}
      <div className="timeline-bar-wrap">
        <div className="timeline-track">
          {timelineSegments.map((seg, idx) => (
            <button
              key={`${seg.uid}-${idx}`}
              type="button"
              className={`tl-seg ${seg.cls}`}
              style={{ flex: seg.count || 1 }}
              title={`${seg.label} @ ${seg.tsLabel}`}
              onClick={() => {
                if (seg.uid !== 'empty-not-connected') setSelectedUid(seg.uid);
              }}
            >
              {seg.label}
              {seg.count > 1 ? ` (×${seg.count})` : ''}
            </button>
          ))}
        </div>
        <div className="tl-ticks">
          <span>{timelineSegments[0]?.tsLabel || '--:--:--'}</span>
          <span>{timelineSegments.length > 2 ? timelineSegments[Math.floor(timelineSegments.length / 2)]?.tsLabel : ''}</span>
          <span style={{ color: 'var(--text-primary)', fontWeight: 700 }}>
            {timelineSegments[timelineSegments.length - 1]?.tsLabel || 'NOW'}
          </span>
        </div>
      </div>

      {/* Master-Detail Log Table + Inspector */}
      <div className="log-console-grid">
        <div>
          <div className="log-controls">
            <div className="filter-pills">
              <button
                type="button"
                className={`filter-pill ${filterMode === 'ALL' ? 'active' : ''}`}
                onClick={() => setFilterMode('ALL')}
              >
                All ({timelineRows.length})
              </button>
              <button
                type="button"
                className={`filter-pill ${filterMode === 'STATE_CHANGES' ? 'active' : ''}`}
                onClick={() => setFilterMode('STATE_CHANGES')}
              >
                States ({stateChangesCount})
              </button>
              <button
                type="button"
                className={`filter-pill ${filterMode === 'FAULTS_WARN' ? 'active' : ''}`}
                onClick={() => setFilterMode('FAULTS_WARN')}
              >
                Faults ({faultWarnCount})
              </button>
            </div>
            <input
              className="search-box"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search timestamp or state..."
              aria-label="Filter timestamp log"
            />
          </div>

          <div className="log-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>State</th>
                  <th>Temp</th>
                  <th>Current</th>
                  <th>ADC</th>
                  <th>Relay</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="status-text-offline" style={{ textAlign: 'center', padding: '18px' }}>
                      No events recorded
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => {
                    const isEvent = row.kind === 'CONNECTION_EVENT';
                    const isOfflineRow =
                      row.connectionState === 'NOT_CONNECTED' || row.connectionState === 'DISCONNECTED';
                    const isSelected = selectedRow?.uid === row.uid;
                    const tsDisplay = formatTimestamp(row.timestamp, true) || '--';
                    const tempDisplay = isOfflineRow
                      ? '--'
                      : row.temp_c !== null && row.temp_c !== undefined
                        ? `${Number(row.temp_c).toFixed(2)}°C`
                        : row.kind === 'TELEMETRY'
                          ? 'ERR'
                          : '--';
                    const currDisplay = isOfflineRow
                      ? '--'
                      : row.current_a !== null && row.current_a !== undefined
                        ? `${Number(row.current_a).toFixed(2)} A`
                        : '--';
                    const adcDisplay = isOfflineRow
                      ? '--'
                      : row.adc_mv !== null && row.adc_mv !== undefined
                        ? `${row.adc_mv} mV`
                        : '--';
                    const relayDisplay = isOfflineRow
                      ? '--'
                      : row.relay_on === true
                        ? 'ON'
                        : row.relay_on === false
                          ? 'OFF'
                          : '--';
                    const statusText = isOfflineRow
                      ? '--'
                      : isEvent
                        ? 'Link Up'
                        : row.status || '--';

                    return (
                      <tr
                        key={row.uid}
                        className={isSelected ? 'selected' : ''}
                        onClick={() => setSelectedUid(row.uid)}
                      >
                        <td className="log-ts-cell">{tsDisplay}</td>
                        <td>
                          <div className="state-cell-wrap">
                            <span className={`state-badge ${connectionBadgeClass(row.connectionState)}`}>
                              {connectionStateLabel(row.connectionState)}
                            </span>
                            <span className={`row-kind-tag ${isEvent ? 'kind-event' : 'kind-sample'}`}>
                              {isEvent ? 'EVENT' : 'DATA'}
                            </span>
                          </div>
                        </td>
                        <td className={isOfflineRow ? 'status-text-offline' : ''}>{tempDisplay}</td>
                        <td className={isOfflineRow ? 'status-text-offline' : ''}>{currDisplay}</td>
                        <td className={isOfflineRow ? 'status-text-offline' : ''}>{adcDisplay}</td>
                        <td className={isOfflineRow ? 'status-text-offline' : ''}>{relayDisplay}</td>
                        <td className={`log-status-cell ${isOfflineRow ? 'status-text-offline' : statusColorClass(row.status)}`}>
                          {statusText}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Snapshot Inspector */}
        <aside className="inspector-card" aria-label="Selected Timestamp Snapshot Inspector">
          <div className="inspector-head">
            <div>
              <strong className="mono" style={{ fontSize: '12.5px', color: 'var(--text-primary)' }}>
                {selectedRow ? formatTimestamp(selectedRow.timestamp, true) : '--'}
              </strong>
            </div>
            {selectedRow && (
              <span className={`state-badge ${connectionBadgeClass(selectedRow.connectionState)}`}>
                {connectionStateLabel(selectedRow.connectionState)}
              </span>
            )}
          </div>

          <div className="inspector-grid">
            <div className="insp-kv">
              <span>Temperature</span>
              <strong>
                {isSelectedOffline
                  ? '-- / Offline'
                  : selectedRow.temp_c !== null && selectedRow.temp_c !== undefined
                    ? `${Number(selectedRow.temp_c).toFixed(2)} °C`
                    : 'ERR'}
              </strong>
            </div>
            <div className="insp-kv">
              <span>Current</span>
              <strong>
                {isSelectedOffline
                  ? '-- / Offline'
                  : selectedRow.current_a !== null && selectedRow.current_a !== undefined
                    ? `${Number(selectedRow.current_a).toFixed(2)} A`
                    : '--'}
              </strong>
            </div>
            <div className="insp-kv">
              <span>ADC Voltage</span>
              <strong>
                {isSelectedOffline
                  ? '-- mV'
                  : selectedRow.adc_mv !== null && selectedRow.adc_mv !== undefined
                    ? `${selectedRow.adc_mv} mV`
                    : '-- mV'}
              </strong>
            </div>
            <div className="insp-kv">
              <span>Relay (D26)</span>
              <strong>
                {isSelectedOffline
                  ? '-- / Offline'
                  : selectedRow.relay_on === true
                    ? 'ON'
                    : selectedRow.relay_on === false
                      ? 'OFF'
                      : '--'}
              </strong>
            </div>
            <div className="insp-kv">
              <span>Status</span>
              <strong>
                {isSelectedOffline
                  ? selectedRow?.connectionState === 'DISCONNECTED'
                    ? 'DISCONNECTED'
                    : 'NOT CONNECTED'
                  : selectedRow.status || 'CONNECTED'}
              </strong>
            </div>
            <div className="insp-kv">
              <span>Source</span>
              <strong>{selectedRow?.source || 'SUPABASE'}</strong>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}

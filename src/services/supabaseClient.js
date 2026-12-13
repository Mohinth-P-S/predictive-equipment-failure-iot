import { createClient } from '@supabase/supabase-js';
import { DEFAULT_DEVICE_ID, toTelemetryInsertRow } from '../utils/telemetryParser';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
const supabaseAnonKey =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  '';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    })
  : null;

export async function fetchDashboardSnapshot(deviceId = DEFAULT_DEVICE_ID) {
  if (!supabase) {
    return {
      devices: [],
      device: null,
      connectionEvents: [],
      telemetryReadings: [],
      commands: [],
      error: 'Supabase environment variables are not configured.',
    };
  }

  const [devicesRes, eventsRes, telemetryRes, commandsRes] = await Promise.all([
    supabase
      .from('pef_devices')
      .select('*')
      .order('device_id', { ascending: true }),
    supabase
      .from('pef_connection_events')
      .select('*')
      .eq('device_id', deviceId)
      .order('event_timestamp', { ascending: false })
      .order('id', { ascending: false })
      .limit(200),
    supabase
      .from('pef_telemetry_readings')
      .select('*')
      .eq('device_id', deviceId)
      .order('recorded_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(300),
    supabase
      .from('pef_device_commands')
      .select('*')
      .eq('device_id', deviceId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(25),
  ]);

  const firstError =
    devicesRes.error || eventsRes.error || telemetryRes.error || commandsRes.error;

  const devices = devicesRes.data || [];
  const activeDevice =
    devices.find((d) => d.device_id === deviceId) || devices[0] || null;

  return {
    devices,
    device: activeDevice,
    connectionEvents: eventsRes.data || [],
    telemetryReadings: telemetryRes.data || [],
    commands: commandsRes.data || [],
    error: firstError ? firstError.message : null,
  };
}

export async function runStaleHeartbeatWatchdog(deviceId = DEFAULT_DEVICE_ID) {
  if (!supabase) return { transitioned: [], error: null };
  const { data, error } = await supabase.rpc('mark_stale_devices_disconnected', {
    p_device_id: deviceId,
  });
  return {
    transitioned: Array.isArray(data) ? data : [],
    error: error ? error.message : null,
  };
}

export async function transitionDeviceConnectionState({
  deviceId = DEFAULT_DEVICE_ID,
  newState,
  source = 'DASHBOARD',
  reason = null,
  ipAddress = null,
  firmwareVersion = null,
}) {
  if (!supabase) return { data: null, error: 'Supabase not configured' };
  const { data, error } = await supabase.rpc('transition_device_connection_state', {
    p_device_id: deviceId,
    p_new_state: newState,
    p_source: source,
    p_reason: reason,
    p_ip_address: ipAddress,
    p_firmware_version: firmwareVersion,
  });
  return { data, error: error ? error.message : null };
}

export async function pushTelemetryToSupabase(reading) {
  if (!supabase) return { row: null, error: 'Supabase not configured' };
  const payload = toTelemetryInsertRow(reading);
  const { data, error } = await supabase
    .from('pef_telemetry_readings')
    .insert(payload)
    .select()
    .single();
  return { row: data || null, error: error ? error.message : null };
}

export async function updateDeviceMetadata(deviceId, fields) {
  if (!supabase) return { error: 'Supabase not configured' };
  const { error } = await supabase
    .from('pef_devices')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('device_id', deviceId);
  return { error: error ? error.message : null };
}

export async function queueRemoteCommand(deviceId = DEFAULT_DEVICE_ID, command = 'RESET_LATCH') {
  if (!supabase) return { commandRow: null, error: 'Supabase not configured' };
  const { data, error } = await supabase
    .from('pef_device_commands')
    .insert({
      device_id: deviceId,
      command,
      status: 'PENDING',
    })
    .select()
    .single();
  return { commandRow: data || null, error: error ? error.message : null };
}

export function subscribeToDeviceRealtime(deviceId, callbacks) {
  if (!supabase) {
    callbacks.onStatusChange?.('UNCONFIGURED');
    return () => {};
  }

  const channelName = `pef-${deviceId}-${Date.now()}`;
  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'pef_devices',
        filter: `device_id=eq.${deviceId}`,
      },
      (payload) => {
        if (payload.new) {
          callbacks.onDeviceChange?.(payload.new);
        }
      }
    )
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'pef_telemetry_readings',
        filter: `device_id=eq.${deviceId}`,
      },
      (payload) => {
        if (payload.new) {
          callbacks.onTelemetryInsert?.(payload.new);
        }
      }
    )
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'pef_connection_events',
        filter: `device_id=eq.${deviceId}`,
      },
      (payload) => {
        if (payload.new) {
          callbacks.onConnectionEventInsert?.(payload.new);
        }
      }
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'pef_device_commands',
        filter: `device_id=eq.${deviceId}`,
      },
      (payload) => {
        if (payload.new) {
          callbacks.onCommandChange?.(payload.new, payload.eventType);
        }
      }
    )
    .subscribe((status) => {
      callbacks.onStatusChange?.(status);
    });

  return () => {
    supabase.removeChannel(channel);
  };
}

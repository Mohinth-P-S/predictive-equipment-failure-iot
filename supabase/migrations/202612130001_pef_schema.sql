-- ============================================================================
-- Predictive Equipment Failure Monitoring System ("Sense. Predict. Prevent.")
-- Project: SentinelGrid ESP32 Motor Monitor
-- Supabase Project ID: trnlmokcpwbcassdggly (ap-south-1)
-- Migration: 202612130001_pef_schema.sql
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. DEVICES REGISTRY TABLE (pef_devices)
-- Seeded with 'esp32-motor-node-01' strictly in 'NOT_CONNECTED' with NULL timestamps.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pef_devices (
    device_id TEXT PRIMARY KEY,
    device_name TEXT,
    equipment_type TEXT,
    connection_state TEXT NOT NULL DEFAULT 'NOT_CONNECTED'
        CHECK (connection_state IN ('NOT_CONNECTED', 'CONNECTED', 'DISCONNECTED')),
    connection_mode TEXT,
    firmware_version TEXT,
    ip_address TEXT,
    heartbeat_timeout_sec INTEGER NOT NULL DEFAULT 15
        CHECK (heartbeat_timeout_sec >= 3 AND heartbeat_timeout_sec <= 3600),
    last_seen_at TIMESTAMPTZ,
    last_connected_at TIMESTAMPTZ,
    last_disconnected_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 2. CONNECTION STATE TRANSITION EVENTS TABLE (pef_connection_events)
-- Records every NOT_CONNECTED / CONNECTED / DISCONNECTED transition with exact timestamp.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pef_connection_events (
    id BIGSERIAL PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES public.pef_devices(device_id) ON DELETE CASCADE,
    state TEXT NOT NULL
        CHECK (state IN ('NOT_CONNECTED', 'CONNECTED', 'DISCONNECTED')),
    event_timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
    source TEXT,
    reason TEXT,
    temp_c DOUBLE PRECISION,
    current_a DOUBLE PRECISION,
    adc_mv INTEGER,
    relay_on BOOLEAN,
    status TEXT,
    notes TEXT
);

-- ----------------------------------------------------------------------------
-- 3. TELEMETRY READINGS TIME-SERIES TABLE (pef_telemetry_readings)
-- Every real sensor reading from ESP32 Cloud, USB Web Serial, Direct LAN, or USB Python Bridge.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pef_telemetry_readings (
    id BIGSERIAL PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES public.pef_devices(device_id) ON DELETE CASCADE,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    temp_c DOUBLE PRECISION,
    current_a DOUBLE PRECISION,
    adc_mv INTEGER,
    zero_mv DOUBLE PRECISION,
    relay_on BOOLEAN NOT NULL,
    buzzer_active BOOLEAN NOT NULL,
    latch_tripped BOOLEAN NOT NULL,
    status TEXT NOT NULL
        CHECK (status IN ('NORMAL', 'WARNING', 'FAULT_TEMP', 'FAULT_CURR', 'FAULT_BOTH', 'SENSOR_ERR')),
    health_score INTEGER
        CHECK (health_score IS NULL OR (health_score >= 0 AND health_score <= 100)),
    wifi_rssi INTEGER,
    connection_source TEXT
);

-- ----------------------------------------------------------------------------
-- 4. REMOTE DEVICE COMMAND QUEUE TABLE (pef_device_commands)
-- Commands issued by dashboard (RESET_LATCH, RELAY_OFF, RELAY_ON, PING) and ACKed by ESP32.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pef_device_commands (
    id BIGSERIAL PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES public.pef_devices(device_id) ON DELETE CASCADE,
    command TEXT NOT NULL
        CHECK (command IN ('RESET_LATCH', 'RELAY_OFF', 'RELAY_ON', 'PING')),
    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'ACKED', 'FAILED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    acked_at TIMESTAMPTZ
);

-- ----------------------------------------------------------------------------
-- 5. INDEXES FOR TIME-SERIES, COMMAND POLLING & FOREIGN KEYS
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_pef_devices_state_seen
    ON public.pef_devices (connection_state, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_pef_connection_events_device_time
    ON public.pef_connection_events (device_id, event_timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_pef_connection_events_time
    ON public.pef_connection_events (event_timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_pef_telemetry_readings_device_time
    ON public.pef_telemetry_readings (device_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_pef_telemetry_readings_time
    ON public.pef_telemetry_readings (recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_pef_device_commands_device_status
    ON public.pef_device_commands (device_id, status, created_at ASC);

-- ----------------------------------------------------------------------------
-- 6. TELEMETRY INGEST TRIGGER: UPDATE DEVICE HEARTBEAT & LOG CONNECT TRANSITION
-- Automatically marks device CONNECTED on fresh telemetry and inserts a CONNECTED
-- connection event ONLY when transitioning from NOT_CONNECTED or DISCONNECTED.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pef_on_telemetry_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_prev_state TEXT;
    v_now TIMESTAMPTZ := COALESCE(NEW.recorded_at, now());
BEGIN
    SELECT d.connection_state
    INTO v_prev_state
    FROM public.pef_devices AS d
    WHERE d.device_id = NEW.device_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    UPDATE public.pef_devices
    SET
        connection_state = 'CONNECTED',
        connection_mode = COALESCE(NULLIF(btrim(NEW.connection_source), ''), connection_mode),
        last_seen_at = CASE
            WHEN last_seen_at IS NULL OR v_now > last_seen_at THEN v_now
            ELSE last_seen_at
        END,
        last_connected_at = CASE
            WHEN v_prev_state IS DISTINCT FROM 'CONNECTED' THEN v_now
            ELSE COALESCE(last_connected_at, v_now)
        END,
        updated_at = now()
    WHERE device_id = NEW.device_id;

    IF v_prev_state IS DISTINCT FROM 'CONNECTED' THEN
        INSERT INTO public.pef_connection_events (
            device_id,
            state,
            event_timestamp,
            source,
            reason,
            temp_c,
            current_a,
            adc_mv,
            relay_on,
            status,
            notes
        ) VALUES (
            NEW.device_id,
            'CONNECTED',
            v_now,
            COALESCE(NULLIF(btrim(NEW.connection_source), ''), 'TELEMETRY_STREAM'),
            'Live hardware telemetry signal received',
            NEW.temp_c,
            NEW.current_a,
            NEW.adc_mv,
            NEW.relay_on,
            NEW.status,
            'Auto-transitioned from ' || COALESCE(v_prev_state, 'UNKNOWN') || ' to CONNECTED'
        );
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pef_on_telemetry_insert ON public.pef_telemetry_readings;
CREATE TRIGGER trg_pef_on_telemetry_insert
    AFTER INSERT ON public.pef_telemetry_readings
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pef_on_telemetry_insert();

-- ----------------------------------------------------------------------------
-- 6b. COMMAND ACK TIMESTAMP TRIGGER
-- Automatically stamps acked_at on server clock when status transitions to ACKED/FAILED.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pef_on_command_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.status IN ('ACKED', 'FAILED') AND OLD.status = 'PENDING' AND NEW.acked_at IS NULL THEN
        NEW.acked_at := now();
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pef_on_command_update ON public.pef_device_commands;
CREATE TRIGGER trg_pef_on_command_update
    BEFORE UPDATE ON public.pef_device_commands
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pef_on_command_update();

-- ----------------------------------------------------------------------------
-- 7. STALE HEARTBEAT WATCHDOG RPC
-- Atomically transitions CONNECTED devices whose last_seen_at exceeded
-- heartbeat_timeout_sec to DISCONNECTED and logs one DISCONNECTED event each.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_stale_devices_disconnected(p_device_id TEXT DEFAULT NULL)
RETURNS TABLE (
    device_id TEXT,
    previous_state TEXT,
    new_state TEXT,
    last_seen_at TIMESTAMPTZ,
    disconnected_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_now TIMESTAMPTZ := now();
BEGIN
    RETURN QUERY
    WITH stale AS (
        UPDATE public.pef_devices AS d
        SET
            connection_state = 'DISCONNECTED',
            last_disconnected_at = v_now,
            updated_at = v_now
        WHERE
            d.connection_state = 'CONNECTED'
            AND d.last_seen_at IS NOT NULL
            AND d.last_seen_at < (v_now - make_interval(secs => COALESCE(d.heartbeat_timeout_sec, 15)))
            AND (p_device_id IS NULL OR d.device_id = p_device_id)
        RETURNING
            d.device_id,
            'CONNECTED'::TEXT AS prev_state,
            d.connection_state AS cur_state,
            d.last_seen_at AS seen_at,
            d.last_disconnected_at AS disc_at,
            COALESCE(d.heartbeat_timeout_sec, 15) AS timeout_sec,
            d.connection_mode AS mode
    ),
    logged AS (
        INSERT INTO public.pef_connection_events (
            device_id,
            state,
            event_timestamp,
            source,
            reason,
            temp_c,
            current_a,
            adc_mv,
            relay_on,
            status,
            notes
        )
        SELECT
            s.device_id,
            'DISCONNECTED',
            s.disc_at,
            COALESCE(NULLIF(btrim(s.mode), ''), 'HEARTBEAT_WATCHDOG'),
            'Heartbeat timeout exceeded (' || s.timeout_sec || 's without live telemetry)',
            NULL,
            NULL,
            NULL,
            NULL,
            NULL,
            'Watchdog transition; last_seen_at=' || to_char(s.seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
        FROM stale AS s
        RETURNING device_id, event_timestamp
    )
    SELECT
        s.device_id,
        s.prev_state,
        s.cur_state,
        s.seen_at,
        l.event_timestamp
    FROM stale AS s
    JOIN logged AS l ON l.device_id = s.device_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. EXPLICIT CONNECTION TRANSITION RPC (for manual/USB/LAN disconnect & connect)
-- Atomically changes connection_state if different and logs one connection event.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.transition_device_connection_state(
    p_device_id TEXT,
    p_new_state TEXT,
    p_source TEXT DEFAULT 'DASHBOARD',
    p_reason TEXT DEFAULT NULL,
    p_ip_address TEXT DEFAULT NULL,
    p_firmware_version TEXT DEFAULT NULL
)
RETURNS TABLE (
    device_id TEXT,
    connection_state TEXT,
    changed BOOLEAN,
    event_timestamp TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_now TIMESTAMPTZ := now();
    v_prev_state TEXT;
BEGIN
    IF p_new_state NOT IN ('NOT_CONNECTED', 'CONNECTED', 'DISCONNECTED') THEN
        RAISE EXCEPTION 'Invalid connection_state: %', p_new_state;
    END IF;

    SELECT d.connection_state
    INTO v_prev_state
    FROM public.pef_devices AS d
    WHERE d.device_id = p_device_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown device_id: %', p_device_id;
    END IF;

    IF v_prev_state IS DISTINCT FROM p_new_state THEN
        UPDATE public.pef_devices AS d
        SET
            connection_state = p_new_state,
            connection_mode = COALESCE(NULLIF(btrim(p_source), ''), d.connection_mode),
            ip_address = COALESCE(NULLIF(btrim(p_ip_address), ''), d.ip_address),
            firmware_version = COALESCE(NULLIF(btrim(p_firmware_version), ''), d.firmware_version),
            last_connected_at = CASE WHEN p_new_state = 'CONNECTED' THEN v_now ELSE d.last_connected_at END,
            last_seen_at = CASE WHEN p_new_state = 'CONNECTED' THEN v_now ELSE d.last_seen_at END,
            last_disconnected_at = CASE WHEN p_new_state = 'DISCONNECTED' THEN v_now ELSE d.last_disconnected_at END,
            updated_at = v_now
        WHERE d.device_id = p_device_id;

        INSERT INTO public.pef_connection_events (
            device_id,
            state,
            event_timestamp,
            source,
            reason,
            temp_c,
            current_a,
            adc_mv,
            relay_on,
            status,
            notes
        ) VALUES (
            p_device_id,
            p_new_state,
            v_now,
            COALESCE(NULLIF(btrim(p_source), ''), 'DASHBOARD'),
            COALESCE(NULLIF(btrim(p_reason), ''), 'Connection state transitioned from ' || v_prev_state || ' to ' || p_new_state),
            NULL,
            NULL,
            NULL,
            NULL,
            NULL,
            'Explicit state transition'
        );

        RETURN QUERY SELECT p_device_id, p_new_state, TRUE, v_now;
    ELSE
        RETURN QUERY SELECT p_device_id, v_prev_state, FALSE, v_now;
    END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. PRIVILEGES & ROW LEVEL SECURITY (RLS)
-- Grants explicit access for Data API (anon + authenticated) with RLS enabled
-- and non-trivial domain checks on every write policy.
-- ----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.pef_devices,
             public.pef_connection_events,
             public.pef_telemetry_readings,
             public.pef_device_commands
    TO anon, authenticated;

GRANT USAGE, SELECT
    ON SEQUENCE public.pef_connection_events_id_seq,
                public.pef_telemetry_readings_id_seq,
                public.pef_device_commands_id_seq
    TO anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mark_stale_devices_disconnected(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_device_connection_state(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

ALTER TABLE public.pef_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pef_connection_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pef_telemetry_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pef_device_commands ENABLE ROW LEVEL SECURITY;

-- pef_devices policies
DROP POLICY IF EXISTS pef_devices_select ON public.pef_devices;
CREATE POLICY pef_devices_select
    ON public.pef_devices FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS pef_devices_insert ON public.pef_devices;
CREATE POLICY pef_devices_insert
    ON public.pef_devices FOR INSERT
    TO anon, authenticated
    WITH CHECK (
        device_id IS NOT NULL
        AND length(btrim(device_id)) BETWEEN 3 AND 64
        AND connection_state IN ('NOT_CONNECTED', 'CONNECTED', 'DISCONNECTED')
    );

DROP POLICY IF EXISTS pef_devices_update ON public.pef_devices;
CREATE POLICY pef_devices_update
    ON public.pef_devices FOR UPDATE
    TO anon, authenticated
    USING (device_id IS NOT NULL AND length(btrim(device_id)) > 0)
    WITH CHECK (
        device_id IS NOT NULL
        AND length(btrim(device_id)) BETWEEN 3 AND 64
        AND connection_state IN ('NOT_CONNECTED', 'CONNECTED', 'DISCONNECTED')
    );

DROP POLICY IF EXISTS pef_devices_delete ON public.pef_devices;
CREATE POLICY pef_devices_delete
    ON public.pef_devices FOR DELETE
    TO anon, authenticated
    USING (device_id <> 'esp32-motor-node-01');

-- pef_connection_events policies
DROP POLICY IF EXISTS pef_connection_events_select ON public.pef_connection_events;
CREATE POLICY pef_connection_events_select
    ON public.pef_connection_events FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS pef_connection_events_insert ON public.pef_connection_events;
CREATE POLICY pef_connection_events_insert
    ON public.pef_connection_events FOR INSERT
    TO anon, authenticated
    WITH CHECK (
        device_id IS NOT NULL
        AND length(btrim(device_id)) BETWEEN 3 AND 64
        AND state IN ('NOT_CONNECTED', 'CONNECTED', 'DISCONNECTED')
    );

DROP POLICY IF EXISTS pef_connection_events_update ON public.pef_connection_events;
CREATE POLICY pef_connection_events_update
    ON public.pef_connection_events FOR UPDATE
    TO anon, authenticated
    USING (id > 0 AND device_id IS NOT NULL)
    WITH CHECK (
        device_id IS NOT NULL
        AND length(btrim(device_id)) BETWEEN 3 AND 64
        AND state IN ('NOT_CONNECTED', 'CONNECTED', 'DISCONNECTED')
    );

DROP POLICY IF EXISTS pef_connection_events_delete ON public.pef_connection_events;
CREATE POLICY pef_connection_events_delete
    ON public.pef_connection_events FOR DELETE
    TO anon, authenticated
    USING (id > 0 AND device_id IS NOT NULL);

-- pef_telemetry_readings policies
DROP POLICY IF EXISTS pef_telemetry_readings_select ON public.pef_telemetry_readings;
CREATE POLICY pef_telemetry_readings_select
    ON public.pef_telemetry_readings FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS pef_telemetry_readings_insert ON public.pef_telemetry_readings;
CREATE POLICY pef_telemetry_readings_insert
    ON public.pef_telemetry_readings FOR INSERT
    TO anon, authenticated
    WITH CHECK (
        device_id IS NOT NULL
        AND length(btrim(device_id)) BETWEEN 3 AND 64
        AND status IN ('NORMAL', 'WARNING', 'FAULT_TEMP', 'FAULT_CURR', 'FAULT_BOTH', 'SENSOR_ERR')
    );

DROP POLICY IF EXISTS pef_telemetry_readings_update ON public.pef_telemetry_readings;
CREATE POLICY pef_telemetry_readings_update
    ON public.pef_telemetry_readings FOR UPDATE
    TO anon, authenticated
    USING (id > 0 AND device_id IS NOT NULL)
    WITH CHECK (
        device_id IS NOT NULL
        AND length(btrim(device_id)) BETWEEN 3 AND 64
        AND status IN ('NORMAL', 'WARNING', 'FAULT_TEMP', 'FAULT_CURR', 'FAULT_BOTH', 'SENSOR_ERR')
    );

DROP POLICY IF EXISTS pef_telemetry_readings_delete ON public.pef_telemetry_readings;
CREATE POLICY pef_telemetry_readings_delete
    ON public.pef_telemetry_readings FOR DELETE
    TO anon, authenticated
    USING (id > 0 AND device_id IS NOT NULL);

-- pef_device_commands policies
DROP POLICY IF EXISTS pef_device_commands_select ON public.pef_device_commands;
CREATE POLICY pef_device_commands_select
    ON public.pef_device_commands FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS pef_device_commands_insert ON public.pef_device_commands;
CREATE POLICY pef_device_commands_insert
    ON public.pef_device_commands FOR INSERT
    TO anon, authenticated
    WITH CHECK (
        device_id IS NOT NULL
        AND length(btrim(device_id)) BETWEEN 3 AND 64
        AND command IN ('RESET_LATCH', 'RELAY_OFF', 'RELAY_ON', 'PING')
        AND status IN ('PENDING', 'ACKED', 'FAILED')
    );

DROP POLICY IF EXISTS pef_device_commands_update ON public.pef_device_commands;
CREATE POLICY pef_device_commands_update
    ON public.pef_device_commands FOR UPDATE
    TO anon, authenticated
    USING (id > 0 AND device_id IS NOT NULL)
    WITH CHECK (
        device_id IS NOT NULL
        AND length(btrim(device_id)) BETWEEN 3 AND 64
        AND command IN ('RESET_LATCH', 'RELAY_OFF', 'RELAY_ON', 'PING')
        AND status IN ('PENDING', 'ACKED', 'FAILED')
    );

DROP POLICY IF EXISTS pef_device_commands_delete ON public.pef_device_commands;
CREATE POLICY pef_device_commands_delete
    ON public.pef_device_commands FOR DELETE
    TO anon, authenticated
    USING (id > 0 AND device_id IS NOT NULL);

-- ----------------------------------------------------------------------------
-- 10. ENABLE SUPABASE REALTIME PUBLICATION
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['pef_devices', 'pef_telemetry_readings', 'pef_connection_events', 'pef_device_commands']
    LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = tbl
        ) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
        END IF;
    END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 11. HONEST INITIAL SEED (ZERO FAKE DATA)
-- Seed 'esp32-motor-node-01' strictly in 'NOT_CONNECTED' with NULL timestamps.
-- ----------------------------------------------------------------------------
INSERT INTO public.pef_devices (
    device_id,
    device_name,
    equipment_type,
    connection_state,
    connection_mode,
    firmware_version,
    ip_address,
    heartbeat_timeout_sec,
    last_seen_at,
    last_connected_at,
    last_disconnected_at
) VALUES (
    'esp32-motor-node-01',
    'ESP32 Motor Node 01',
    '12V DC Cooling Fan / Motor Rig',
    'NOT_CONNECTED',
    NULL,
    NULL,
    NULL,
    15,
    NULL,
    NULL,
    NULL
) ON CONFLICT (device_id) DO NOTHING;

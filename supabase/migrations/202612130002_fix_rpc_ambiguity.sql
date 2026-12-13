-- ============================================================================
-- Migration: 202612130002_fix_rpc_ambiguity.sql
-- Fixes PL/pgSQL 42702 ambiguous column reference in mark_stale_devices_disconnected
-- and hardens transition_device_connection_state with #variable_conflict use_column.
-- ============================================================================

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
#variable_conflict use_column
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
            d.device_id AS stale_device_id,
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
            s.stale_device_id,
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
        RETURNING
            public.pef_connection_events.device_id AS evt_device_id,
            public.pef_connection_events.event_timestamp AS evt_timestamp
    )
    SELECT
        s.stale_device_id,
        s.prev_state,
        s.cur_state,
        s.seen_at,
        l.evt_timestamp
    FROM stale AS s
    JOIN logged AS l ON l.evt_device_id = s.stale_device_id;
END;
$$;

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
#variable_conflict use_column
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

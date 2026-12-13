import { parseSerialLine } from '../utils/telemetryParser';

export function isWebSerialSupported() {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export function createWebSerialController({
  onTelemetry,
  onRawLine,
  onConnected,
  onDisconnected,
  onError,
}) {
  let port = null;
  let reader = null;
  let readableStreamClosed = null;
  let keepReading = false;
  let isDisconnecting = false;
  let isCleaningUp = false;

  const handlePhysicalDisconnect = (event) => {
    if (port && event?.target === port && !isDisconnecting) {
      cleanupAfterLoss('USB Web Serial cable unplugged or port lost');
    }
  };

  async function cleanupAfterLoss(reason) {
    if (isCleaningUp) return;
    isCleaningUp = true;
    keepReading = false;
    try {
      if (reader) {
        await reader.cancel().catch(() => {});
        reader = null;
      }
      if (readableStreamClosed) {
        await readableStreamClosed.catch(() => {});
        readableStreamClosed = null;
      }
      if (port) {
        await port.close().catch(() => {});
        port = null;
      }
    } finally {
      if (isWebSerialSupported()) {
        navigator.serial.removeEventListener('disconnect', handlePhysicalDisconnect);
      }
      isCleaningUp = false;
      onDisconnected?.(reason);
    }
  }

  async function connect(deviceId) {
    if (!isWebSerialSupported()) {
      const msg = 'Web Serial API requires Chrome or Edge desktop over HTTPS or localhost.';
      onError?.(msg);
      throw new Error(msg);
    }

    if (port) {
      await disconnect('Reconnecting USB Web Serial port');
    }

    const selectedPort = await navigator.serial.requestPort();
    await selectedPort.open({ baudRate: 115200 });
    if (!selectedPort.readable) {
      await selectedPort.close().catch(() => {});
      const msg = 'USB Web Serial port opened without a readable stream.';
      onError?.(msg);
      throw new Error(msg);
    }

    port = selectedPort;
    keepReading = true;
    isDisconnecting = false;
    isCleaningUp = false;

    navigator.serial.addEventListener('disconnect', handlePhysicalDisconnect);
    onConnected?.({ portInfo: port.getInfo?.() || {} });

    const decoder = new TextDecoderStream();
    readableStreamClosed = port.readable.pipeTo(decoder.writable);
    reader = decoder.readable.getReader();

    let buffer = '';

    // Background read loop
    (async () => {
      try {
        while (keepReading) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;

          buffer += value;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            onRawLine?.(trimmed);
            const parsed = parseSerialLine(trimmed, {
              deviceId,
              connectionSource: 'USB_WEB_SERIAL',
            });
            if (parsed) {
              onTelemetry?.(parsed, trimmed);
            }
          }
        }
      } catch (err) {
        if (!isDisconnecting) {
          const message = err?.message || 'USB Web Serial read interrupted';
          onError?.(message);
          await cleanupAfterLoss(message);
        }
      } finally {
        if (!isDisconnecting && keepReading) {
          await cleanupAfterLoss('USB Web Serial stream closed');
        }
      }
    })();
  }

  async function disconnect(reason = 'User closed USB Web Serial connection') {
    if (!port && !reader) return;
    isDisconnecting = true;
    keepReading = false;
    try {
      if (reader) {
        await reader.cancel().catch(() => {});
        reader = null;
      }
      if (readableStreamClosed) {
        await readableStreamClosed.catch(() => {});
        readableStreamClosed = null;
      }
      if (port) {
        await port.close().catch(() => {});
        port = null;
      }
    } finally {
      if (isWebSerialSupported()) {
        navigator.serial.removeEventListener('disconnect', handlePhysicalDisconnect);
      }
      isDisconnecting = false;
      onDisconnected?.(reason);
    }
  }

  async function sendCommand(command) {
    if (!port || !port.writable) {
      throw new Error('USB Web Serial port is not connected.');
    }
    const writer = port.writable.getWriter();
    try {
      const encoder = new TextEncoder();
      const line = `${String(command).trim()}\n`;
      await writer.write(encoder.encode(line));
    } finally {
      writer.releaseLock();
    }
  }

  return {
    connect,
    disconnect,
    sendCommand,
    isConnected: () => Boolean(port),
  };
}

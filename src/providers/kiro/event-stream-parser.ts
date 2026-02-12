/**
 * Minimal parser for AWS Event Stream (application/vnd.amazon.eventstream) binary format.
 *
 * Message layout:
 *   [total_length:  4 bytes, BE uint32]
 *   [headers_length: 4 bytes, BE uint32]
 *   [prelude_crc:    4 bytes]
 *   [headers:        <headers_length> bytes]
 *   [payload:        <total_length - headers_length - 16> bytes]
 *   [message_crc:    4 bytes]
 *
 * Header layout (repeated):
 *   [name_length: 1 byte]
 *   [name:        <name_length> bytes, UTF-8]
 *   [value_type:  1 byte]   — 7 = string
 *   [value_length: 2 bytes, BE uint16]  (for type 7)
 *   [value:       <value_length> bytes, UTF-8]
 */

export interface EventStreamMessage {
  headers: Record<string, string>;
  payload: string;
}

export async function* parseEventStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<EventStreamMessage, void, unknown> {
  const reader = body.getReader();
  let buf = new Uint8Array(0);

  const append = (chunk: Uint8Array): void => {
    const next = new Uint8Array(buf.length + chunk.length);
    next.set(buf, 0);
    next.set(chunk, buf.length);
    buf = next;
  };

  try {
    while (true) {
      // Ensure we have at least 12 bytes for the prelude
      while (buf.length < 12) {
        const { done, value } = await reader.read();
        if (done) return;
        append(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      }

      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const totalLength = view.getUint32(0);
      const headersLength = view.getUint32(4);

      // Wait until we have the full message
      while (buf.length < totalLength) {
        const { done, value } = await reader.read();
        if (done) return;
        append(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      }

      // Parse headers
      const headers: Record<string, string> = {};
      let offset = 12; // after prelude (total_length + headers_length + prelude_crc)
      const headersEnd = 12 + headersLength;

      while (offset < headersEnd) {
        const nameLen = buf[offset];
        offset += 1;
        const name = new TextDecoder().decode(buf.slice(offset, offset + nameLen));
        offset += nameLen;

        const valueType = buf[offset];
        offset += 1;

        if (valueType === 7) {
          // String type
          const valView = new DataView(buf.buffer, buf.byteOffset + offset, 2);
          const valueLen = valView.getUint16(0);
          offset += 2;
          const value = new TextDecoder().decode(buf.slice(offset, offset + valueLen));
          offset += valueLen;
          headers[name] = value;
        } else {
          // Skip unsupported header types — we only need strings for our use case.
          // For robustness, break out rather than corrupt state.
          break;
        }
      }

      // Parse payload (between headers end and message CRC)
      const payloadStart = 12 + headersLength;
      const payloadEnd = totalLength - 4; // exclude message_crc
      const payload = new TextDecoder().decode(buf.slice(payloadStart, payloadEnd));

      yield { headers, payload };

      // Advance buffer past this message
      buf = buf.slice(totalLength);
    }
  } finally {
    reader.releaseLock();
  }
}

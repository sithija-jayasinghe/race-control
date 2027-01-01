import { z } from 'zod';

/**
 * A hook event whose JSON is base64 encoded, so the request body is a small, harmless-looking object. Render's
 * edge (Cloudflare) refuses some requests whose body holds shell commands, before they reach Race Control,
 * and Claude Code's HTTP hooks can't encode anything, so the command hooks do it (SPEC section 4).
 * Plain JSON events are still accepted.
 */
export const ENVELOPE_ENCODING = 'base64';

/** What a hook event may weigh once decoded. Tool results can be large; they are discarded, but accepted. */
export const MAX_EVENT_BYTES = 5 * 1024 * 1024;

/** Base64 is a third larger, plus the envelope around it. */
export const MAX_ENVELOPE_BYTES = Math.ceil((MAX_EVENT_BYTES * 4) / 3) + 1024;

export const envelopeSchema = z.strictObject({
  encoding: z.literal(ENVELOPE_ENCODING),
  data: z.string().max(MAX_ENVELOPE_BYTES),
});

/** Whether a parsed body claims to be an envelope. A hook event never has an `encoding` field at its top. */
export function looksEncoded(body: unknown): boolean {
  return typeof body === 'object' && body !== null && !Array.isArray(body) && 'encoding' in body && !('hook_event_name' in body);
}

export type DecodedEnvelope =
  | { ok: true; body: unknown }
  | { ok: false; error: 'invalid_envelope' | 'invalid_payload' | 'payload_too_large' };

/** Unwraps an envelope. Strict about the alphabet, so nothing odd is decoded quietly. */
export function decodeEnvelope(body: unknown): DecodedEnvelope {
  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) return { ok: false, error: 'invalid_envelope' };
  const { data } = envelope.data;
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return { ok: false, error: 'invalid_envelope' };
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_EVENT_BYTES) return { ok: false, error: 'payload_too_large' };
  try {
    return { ok: true, body: JSON.parse(bytes.toString('utf8')) };
  } catch {
    return { ok: false, error: 'invalid_payload' };
  }
}

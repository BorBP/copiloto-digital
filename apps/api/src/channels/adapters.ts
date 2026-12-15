import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { normalizedInboundSchema, type NormalizedInbound } from '@copiloto/contracts';

export class ChannelAdapterError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const invalidPayload = () =>
  new ChannelAdapterError(
    'INVALID_CHANNEL_PAYLOAD',
    'El evento del canal no tiene un formato válido.',
  );
const providerIdentifier = z.string().trim().min(1).max(200);
const providerValueSchema = z
  .object({
    metadata: z.object({ phone_number_id: providerIdentifier }).passthrough(),
    messages: z
      .array(
        z
          .object({
            id: providerIdentifier,
            from: providerIdentifier,
            timestamp: z.string().regex(/^\d{1,12}$/),
            type: z.string().trim().min(1).max(50),
            text: z
              .object({ body: z.string().max(10000) })
              .passthrough()
              .optional(),
          })
          .passthrough(),
      )
      .max(100)
      .optional(),
    statuses: z
      .array(
        z
          .object({
            id: providerIdentifier,
            status: z.string().trim().min(1).max(50),
          })
          .passthrough(),
      )
      .max(100)
      .optional(),
  })
  .passthrough();
const providerEnvelopeSchema = z
  .object({
    object: z.literal('whatsapp_business_account'),
    entry: z
      .array(
        z
          .object({
            changes: z
              .array(z.object({ field: z.string(), value: z.unknown() }).passthrough())
              .max(100),
          })
          .passthrough(),
      )
      .max(100),
  })
  .passthrough();
export type WhatsAppStatus = {
  providerMessageId: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
};

export function normalizeSimulation(input: unknown): NormalizedInbound {
  const result = normalizedInboundSchema.safeParse(input);
  if (!result.success) throw invalidPayload();
  if (result.data.mode === 'live') {
    throw new ChannelAdapterError(
      'SIMULATION_LIVE_NOT_ALLOWED',
      'La entrada de prueba no puede declarar una conexión real.',
    );
  }
  return result.data;
}

export function normalizeWhatsApp(
  payload: unknown,
  expectedPhoneNumberId: string,
): {
  events: NormalizedInbound[];
  statuses: WhatsAppStatus[];
} {
  if (!/^\d{1,100}$/.test(expectedPhoneNumberId)) {
    throw new ChannelAdapterError(
      'CHANNEL_NOT_CONFIGURED',
      'Configura el identificador de teléfono de WhatsApp.',
    );
  }
  const envelope = providerEnvelopeSchema.safeParse(payload);
  if (!envelope.success) throw invalidPayload();
  const events: NormalizedInbound[] = [];
  const statuses: WhatsAppStatus[] = [];
  for (const entry of envelope.data.entry)
    for (const change of entry.changes) {
      if (change.field !== 'messages') continue;
      const value = providerValueSchema.safeParse(change.value);
      if (!value.success) throw invalidPayload();
      if (value.data.metadata.phone_number_id !== expectedPhoneNumberId) {
        throw new ChannelAdapterError(
          'WHATSAPP_PHONE_MISMATCH',
          'El evento corresponde a otro identificador de teléfono.',
        );
      }
      for (const input of value.data.messages ?? []) {
        const seconds = Number(input.timestamp);
        if (!Number.isSafeInteger(seconds) || seconds > 253402300799) throw invalidPayload();
        const text =
          input.type === 'text'
            ? input.text?.body
            : `[Contenido no textual: ${input.type}. Requiere atención humana.]`;
        const normalized = normalizedInboundSchema.safeParse({
          channel: 'whatsapp',
          mode: 'live',
          externalEventId: input.id,
          externalCustomerId: input.from,
          occurredAt: new Date(seconds * 1000).toISOString(),
          text,
        });
        if (!normalized.success) throw invalidPayload();
        events.push(normalized.data);
      }
      for (const status of value.data.statuses ?? []) {
        if (['sent', 'delivered', 'read', 'failed'].includes(status.status)) {
          statuses.push({
            providerMessageId: status.id,
            status: status.status as WhatsAppStatus['status'],
          });
        }
      }
    }
  return { events, statuses };
}

// Verify the exact bytes received, before parsing JSON. Never reserialize JSON
// to calculate a provider signature, since whitespace is part of the signature.
export function verifyWhatsAppSignature(
  rawBody: Buffer,
  signature: string | undefined,
  appSecret: string,
): boolean {
  if (
    !Buffer.isBuffer(rawBody) ||
    typeof appSecret !== 'string' ||
    !appSecret ||
    typeof signature !== 'string'
  )
    return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signature);
  if (!match) return false;
  const supplied = Buffer.from(match[1]!, 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export interface ChannelDelivery {
  id: string;
  channel: NormalizedInbound['channel'];
  mode: NormalizedInbound['mode'];
  recipient: string;
  body: string;
  operationKey: string;
}
export interface ChannelTransport {
  send(
    delivery: ChannelDelivery,
    signal: AbortSignal,
  ): Promise<{ state: 'simulated' | 'sent'; providerMessageId: string | null }>;
}
export interface TransportConfig {
  whatsappSendEnabled: boolean;
  whatsappAccessToken?: string;
  whatsappPhoneNumberId?: string;
  whatsappGraphVersion?: string;
}

const deliverySchema = z
  .object({
    id: providerIdentifier,
    channel: z.enum(['whatsapp', 'pedidosya', 'uber_eats', 'manual']),
    mode: z.enum(['simulated', 'manual', 'live']),
    recipient: providerIdentifier,
    body: z.string().trim().min(1).max(4000),
    operationKey: providerIdentifier,
  })
  .strict();
const sendResponseSchema = z
  .object({
    messages: z.array(z.object({ id: providerIdentifier }).passthrough()).length(1),
  })
  .passthrough();

async function boundedResponseJson(response: Response): Promise<unknown> {
  const limit = 64 * 1024;
  const length = response.headers.get('content-length');
  if (length && /^\d+$/.test(length) && Number(length) > limit) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Response limit exceeded');
  }
  if (!response.body) throw new Error('Empty response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        void reader.cancel().catch(() => {});
        throw new Error('Response limit exceeded');
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    reader.releaseLock();
  }
}

// This implements the documented Cloud API text request shape as an optional
// adapter. Meta documentation returned 429 during planning; current account
// access, Graph version and end-to-end delivery still require provider testing.
// operationKey is local correlation only: it does not promise Meta deduplication.
// No internal retry: an aborted request may already have been accepted by Meta.
export function createTransport(
  config: TransportConfig,
  fetchImpl: typeof fetch = globalThis.fetch,
): ChannelTransport {
  return {
    async send(delivery, signal) {
      const parsed = deliverySchema.safeParse(delivery);
      if (!parsed.success)
        throw new ChannelAdapterError(
          'INVALID_DELIVERY',
          'La salida del canal no tiene un formato válido.',
        );
      const output = parsed.data;
      if (signal.aborted)
        throw new ChannelAdapterError(
          'DELIVERY_ABORTED',
          'Se canceló la operación antes del envío.',
        );
      if (output.mode === 'simulated') return { state: 'simulated', providerMessageId: null };
      if (output.mode === 'manual') {
        throw new ChannelAdapterError(
          'CHANNEL_MANUAL_ONLY',
          'Este canal requiere entrega manual por una persona.',
        );
      }
      if (
        output.channel !== 'whatsapp' ||
        config.whatsappSendEnabled !== true ||
        !config.whatsappAccessToken ||
        !/^\S{1,4096}$/.test(config.whatsappAccessToken) ||
        !config.whatsappPhoneNumberId ||
        !/^\d{1,100}$/.test(config.whatsappPhoneNumberId) ||
        !config.whatsappGraphVersion ||
        !/^v[1-9]\d{0,2}\.\d{1,2}$/.test(config.whatsappGraphVersion)
      ) {
        throw new ChannelAdapterError(
          'CHANNEL_NOT_CONFIGURED',
          'El envío real de WhatsApp no está habilitado y configurado.',
        );
      }
      let response: Response;
      try {
        response = await fetchImpl(
          `https://graph.facebook.com/${config.whatsappGraphVersion}/${config.whatsappPhoneNumberId}/messages`,
          {
            method: 'POST',
            redirect: 'error',
            signal,
            headers: {
              Authorization: `Bearer ${config.whatsappAccessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: output.recipient,
              type: 'text',
              text: { preview_url: false, body: output.body },
            }),
          },
        );
      } catch {
        throw new ChannelAdapterError(
          'DELIVERY_UNCERTAIN',
          'No se pudo comprobar el resultado del envío. Revisa su estado antes de repetirlo.',
        );
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status >= 500 || response.status === 408)
          throw new ChannelAdapterError(
            'DELIVERY_UNCERTAIN',
            'El proveedor no confirmó el resultado. Revisa su estado antes de repetirlo.',
          );
        throw new ChannelAdapterError(
          'DELIVERY_FAILED',
          'El proveedor no aceptó la solicitud de envío.',
        );
      }
      let body: unknown;
      try {
        body = await boundedResponseJson(response);
      } catch {
        throw new ChannelAdapterError(
          'DELIVERY_RESPONSE_INVALID',
          'El proveedor respondió sin un comprobante válido. Revisa su estado antes de repetirlo.',
        );
      }
      const result = sendResponseSchema.safeParse(body);
      if (!result.success)
        throw new ChannelAdapterError(
          'DELIVERY_RESPONSE_INVALID',
          'El proveedor respondió sin un comprobante válido. Revisa su estado antes de repetirlo.',
        );
      return { state: 'sent', providerMessageId: result.data.messages[0]!.id };
    },
  };
}

import { createHmac, timingSafeEqual } from 'node:crypto';

export type VerifySignatureResult =
  | { ok: true; timestampSec: number }
  | { ok: false; code: 'BAD_SIGNATURE' | 'STALE_WEBHOOK'; message: string };

export function verifyWebhookSignature(options: {
  secret: string;
  header: string | undefined;
  rawBody: Buffer | string;
  nowSec?: number;
  toleranceSec?: number;
}): VerifySignatureResult {
  const {
    secret,
    header,
    rawBody,
    nowSec = Math.floor(Date.now() / 1000),
    toleranceSec = 300,
  } = options;

  if (!header) {
    return { ok: false, code: 'BAD_SIGNATURE', message: 'Missing x-cb-signature header' };
  }

  let tsStr = '';
  let sigHex = '';
  for (const part of header.split(',')) {
    const [k, v] = part.trim().split('=');
    if (k === 't' && v) tsStr = v;
    if (k === 'v1' && v) sigHex = v;
  }

  const timestampSec = Number(tsStr);
  if (!Number.isInteger(timestampSec) || !sigHex || !/^[0-9a-f]{64}$/i.test(sigHex)) {
    return { ok: false, code: 'BAD_SIGNATURE', message: 'Malformed x-cb-signature header' };
  }

  if (Math.abs(nowSec - timestampSec) > toleranceSec) {
    return {
      ok: false,
      code: 'STALE_WEBHOOK',
      message: 'Webhook timestamp outside 300s replay window',
    };
  }

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const expectedHex = createHmac('sha256', secret)
    .update(`${timestampSec}.${bodyStr}`)
    .digest('hex');

  const actualBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return { ok: false, code: 'BAD_SIGNATURE', message: 'Invalid webhook HMAC signature' };
  }

  return { ok: true, timestampSec };
}

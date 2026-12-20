import { describe, expect, it } from 'vitest';
import {
  formatIstDateTime,
  formatRupees,
  generateQrPng,
  generateTicketPdf,
  renderTicketEmailHtml,
} from '../src/ticket/render.js';

describe('ticket renderers', () => {
  it('generates a QR PNG, PDF ticket buffer, and dot-style HTML email', async () => {
    const input = {
      bookingId: '01960d8a-7f5b-7000-8000-000000000099',
      movieTitle: 'Monsoon Protocol',
      theaterName: 'Orion Luxe Cinemas',
      screenName: 'Audi 1',
      startsAtIso: '2026-12-25T13:00:00.000Z',
      seats: ['F7', 'F8'],
      totalPaise: 64000,
      userName: 'Asha',
    };

    expect(formatRupees(64000)).toBe('₹640');
    expect(formatIstDateTime(input.startsAtIso)).toMatch(/PM|AM/i);

    const qr = await generateQrPng(input.bookingId);
    expect(qr.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);

    const pdf = await generateTicketPdf(input, qr);
    expect(pdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);

    const html = renderTicketEmailHtml(input);
    expect(html).toContain('cid:ticket-qr');
    expect(html).toContain('Monsoon Protocol');
    expect(html).toContain('F7, F8');
  });
});

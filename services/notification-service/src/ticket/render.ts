import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

export interface TicketRenderInput {
  bookingId: string;
  movieTitle: string;
  theaterName: string;
  screenName: string;
  startsAtIso: string;
  seats: string[];
  totalPaise: number;
  userName: string;
  ticketUrl?: string;
}

export function formatRupees(paise: number): string {
  const rupees = Math.round(paise / 100);
  return `₹${rupees.toLocaleString('en-IN')}`;
}

export function formatIstDateTime(iso: string): string {
  const date = new Date(iso);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export async function generateQrPng(bookingId: string): Promise<Buffer> {
  return QRCode.toBuffer(bookingId, {
    type: 'png',
    width: 240,
    margin: 2,
    color: {
      dark: '#0B0C0E',
      light: '#FFFFFF',
    },
  });
}

export function generateTicketPdf(input: TicketRenderInput, qrPng: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margin: 36 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header bar
    doc.rect(0, 0, doc.page.width, 84).fill('#0B0C0E');
    doc.fillColor('#3DDC84').font('Courier-Bold').fontSize(11).text('CINEBOOK // E-TICKET', 36, 26);
    doc
      .fillColor('#F2F3F5')
      .font('Helvetica-Bold')
      .fontSize(20)
      .text(input.movieTitle, 36, 44, {
        width: doc.page.width - 72,
      });

    doc.moveDown(3);
    const bodyY = 108;
    doc.fillColor('#585D65').font('Helvetica').fontSize(9).text('THEATER', 36, bodyY);
    doc
      .fillColor('#141416')
      .font('Helvetica-Bold')
      .fontSize(13)
      .text(input.theaterName, 36, bodyY + 12);
    doc
      .fillColor('#585D65')
      .font('Helvetica')
      .fontSize(10)
      .text(input.screenName, 36, bodyY + 28);

    doc
      .fillColor('#585D65')
      .font('Helvetica')
      .fontSize(9)
      .text('SHOWTIME (IST)', 36, bodyY + 58);
    doc
      .fillColor('#141416')
      .font('Helvetica-Bold')
      .fontSize(12)
      .text(formatIstDateTime(input.startsAtIso), 36, bodyY + 70);

    doc
      .fillColor('#585D65')
      .font('Helvetica')
      .fontSize(9)
      .text('SEATS', 36, bodyY + 100);
    doc
      .fillColor('#137A3F')
      .font('Courier-Bold')
      .fontSize(15)
      .text(input.seats.join(', '), 36, bodyY + 112);

    doc
      .fillColor('#585D65')
      .font('Helvetica')
      .fontSize(9)
      .text('TOTAL PAID', 36, bodyY + 144);
    doc
      .fillColor('#141416')
      .font('Courier-Bold')
      .fontSize(15)
      .text(`INR ${Math.round(input.totalPaise / 100).toLocaleString('en-IN')}`, 36, bodyY + 156);

    doc
      .fillColor('#585D65')
      .font('Helvetica')
      .fontSize(9)
      .text('GUEST', 36, bodyY + 188);
    doc
      .fillColor('#141416')
      .font('Helvetica')
      .fontSize(11)
      .text(input.userName, 36, bodyY + 200);

    // Dotted tear line
    doc
      .save()
      .strokeColor('#CCCCCC')
      .dash(4, { space: 4 })
      .moveTo(36, 352)
      .lineTo(doc.page.width - 36, 352)
      .stroke()
      .restore();

    // QR Code section
    doc.image(qrPng, (doc.page.width - 140) / 2, 368, { width: 140, height: 140 });
    doc
      .fillColor('#585D65')
      .font('Courier')
      .fontSize(8)
      .text(`BOOKING ID: ${input.bookingId}`, 36, 518, {
        align: 'center',
        width: doc.page.width - 72,
      });
    doc
      .fillColor('#888888')
      .font('Helvetica')
      .fontSize(8)
      .text('Show this QR code at the theater entrance.', 36, 534, {
        align: 'center',
        width: doc.page.width - 72,
      });

    doc.end();
  });
}

export function renderTicketEmailHtml(input: TicketRenderInput): string {
  const showTime = formatIstDateTime(input.startsAtIso);
  const amount = formatRupees(input.totalPaise);
  const seats = input.seats.join(', ');

  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background-color:#0B0C0E;font-family:Inter,Arial,sans-serif;color:#F2F3F5;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background-color:#15171A;border:1px solid #2A2E35;border-radius:24px;overflow:hidden;">
      <tr>
        <td style="padding:28px 32px;border-bottom:1px dashed #2A2E35;background-image:radial-gradient(rgba(255,255,255,0.08) 1px,transparent 1px);background-size:12px 12px;">
          <div style="font-family:'Courier New',monospace;font-size:12px;letter-spacing:2px;color:#3DDC84;font-weight:700;">CINEBOOK // CONFIRMED</div>
          <h1 style="margin:10px 0 0 0;font-family:'Courier New',monospace;font-size:26px;letter-spacing:1px;color:#F2F3F5;text-transform:uppercase;">${escapeHtml(input.movieTitle)}</h1>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 32px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:14px;line-height:1.6;">
            <tr>
              <td style="color:#A1A7AE;padding:4px 0;">Theater</td>
              <td style="text-align:right;font-weight:600;color:#F2F3F5;padding:4px 0;">${escapeHtml(input.theaterName)} · ${escapeHtml(input.screenName)}</td>
            </tr>
            <tr>
              <td style="color:#A1A7AE;padding:4px 0;">Showtime</td>
              <td style="text-align:right;font-weight:600;color:#F2F3F5;padding:4px 0;">${escapeHtml(showTime)} IST</td>
            </tr>
            <tr>
              <td style="color:#A1A7AE;padding:4px 0;">Seats</td>
              <td style="text-align:right;font-family:'Courier New',monospace;font-weight:700;color:#3DDC84;padding:4px 0;">${escapeHtml(seats)}</td>
            </tr>
            <tr>
              <td style="color:#A1A7AE;padding:4px 0;">Amount paid</td>
              <td style="text-align:right;font-family:'Courier New',monospace;font-weight:700;color:#F2F3F5;padding:4px 0;">${escapeHtml(amount)}</td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:20px 32px 28px 32px;text-align:center;border-top:1px dashed #2A2E35;">
          <div style="display:inline-block;padding:12px;background:#FFFFFF;border-radius:14px;">
            <img src="cid:ticket-qr" alt="Ticket QR code" width="160" height="160" style="display:block;" />
          </div>
          <div style="margin-top:12px;font-family:'Courier New',monospace;font-size:11px;color:#A1A7AE;">
            Booking ID: ${escapeHtml(input.bookingId)}
          </div>
          <p style="margin:8px 0 0 0;font-size:12px;color:#A1A7AE;">
            Your PDF ticket is attached to this email.
          </p>
          ${
            input.ticketUrl
              ? `<div style="margin-top:18px;">
            <a href="${escapeHtml(input.ticketUrl)}" style="display:inline-block;padding:11px 22px;border-radius:999px;background-color:#3DDC84;color:#04170B;font-size:13px;font-weight:700;text-decoration:none;">
              View your ticket
            </a>
          </div>`
              : ''
          }
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

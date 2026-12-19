import { render } from '@testing-library/react';
import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { DotQR } from './DotQR';

function isInFinder(row: number, col: number, count: number): boolean {
  return (row < 7 && col < 7) || (row < 7 && col >= count - 7) || (row >= count - 7 && col < 7);
}

describe('DotQR', () => {
  it('renders one SVG dot element per dark non-finder module from qrcode', () => {
    const value = 'CB-7F3K-29QX';
    const modules = QRCode.create(value, { errorCorrectionLevel: 'M' }).modules;
    let expected = 0;
    for (let r = 0; r < modules.size; r++) {
      for (let c = 0; c < modules.size; c++) {
        if (!isInFinder(r, c, modules.size) && modules.get(r, c)) {
          expected += 1;
        }
      }
    }

    const { container } = render(<DotQR value={value} />);
    const dots = container.querySelectorAll('circle[data-qr-dot="true"]');
    expect(dots).toHaveLength(expected);
  });
});

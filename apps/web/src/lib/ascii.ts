const RAMP = ' .:-=+*#%@';

function shadeChar(value: number): string {
  const clamped = Math.max(0, Math.min(1, value));
  const idx = Math.floor(clamped * (RAMP.length - 1));
  return RAMP[idx] ?? ' ';
}

/**
 * Generates a shaded ASCII film reel matching the CineBook Home hero art.
 */
export function generateFilmReelAscii(width = 43, height = 23): string {
  const lines: string[] = [];
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const aspect = 0.5; // Monospace characters are roughly twice as tall as wide.
  const outerR = Math.min(width * aspect, height) * 0.49;
  const innerRimR = outerR * 0.86;
  const hubR = outerR * 0.24;
  const centerHoleR = outerR * 0.08;
  const sprocketDist = outerR * 0.54;
  const sprocketR = outerR * 0.2;
  const sprocketCount = 5;

  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) {
      const dx = (x - cx) * aspect;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);

      if (r > outerR) {
        row += ' ';
        continue;
      }

      const angle = Math.atan2(dy, dx);
      // Subtle diagonal directional lighting + bevel texture.
      const light =
        0.58 + 0.34 * ((dx * -0.5 + dy * -0.7) / outerR) + 0.1 * Math.sin(angle * 7 + r);

      if (r < centerHoleR) {
        row += ' ';
        continue;
      }

      if (r < hubR) {
        row += shadeChar(light + (Math.abs(r - hubR) < 0.45 ? 0.25 : -0.1));
        continue;
      }

      let inHole = false;
      let holeEdge = false;
      for (let i = 0; i < sprocketCount; i++) {
        const a = (i * 2 * Math.PI) / sprocketCount - Math.PI / 2;
        const hx = Math.cos(a) * sprocketDist;
        const hy = Math.sin(a) * sprocketDist;
        const hd = Math.hypot(dx - hx, dy - hy);
        if (hd < sprocketR * 0.86) {
          inHole = true;
          break;
        }
        if (hd < sprocketR * 1.08) {
          holeEdge = true;
        }
      }

      if (inHole) {
        row += ' ';
      } else if (holeEdge || r > innerRimR) {
        row += shadeChar(light + 0.32);
      } else {
        // Subtle radial film texture.
        const grain = 0.18 * Math.cos(r * 2.2) + 0.12 * Math.sin(dx * 2 + dy * 2);
        row += shadeChar(light * 0.72 + grain);
      }
    }
    lines.push(row);
  }

  return lines.join('\n');
}

/**
 * Generates a shaded ASCII cinema seat matching the CineBook Sign in screen.
 */
export function generateCinemaSeatAscii(width = 40, height = 22): string {
  const lines: string[] = [];

  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) {
      const nx = x / (width - 1);
      const ny = y / (height - 1);

      const inBack = nx >= 0.2 && nx <= 0.8 && ny >= 0.04 && ny <= 0.62;
      const inBackCrease = inBack && (Math.abs(ny - 0.18) < 0.035 || Math.abs(ny - 0.34) < 0.035);
      const inLeftArm = nx >= 0.07 && nx <= 0.19 && ny >= 0.42 && ny <= 0.74;
      const inRightArm = nx >= 0.81 && nx <= 0.93 && ny >= 0.42 && ny <= 0.74;
      const inSeat = nx >= 0.16 && nx <= 0.84 && ny >= 0.56 && ny <= 0.77;
      const inLeftLeg = nx >= 0.18 && nx <= 0.27 && ny > 0.77 && ny <= 0.96;
      const inRightLeg = nx >= 0.73 && nx <= 0.82 && ny > 0.77 && ny <= 0.96;

      if (inLeftArm || inRightArm) {
        const edge = Math.min(Math.abs(nx - 0.13), Math.abs(nx - 0.87));
        row += shadeChar(0.92 - edge * 3 + 0.1 * Math.sin(y * 1.4));
      } else if (inSeat) {
        const curve = 1 - Math.abs(ny - 0.65) * 3.8;
        const rib = 0.08 * Math.sin(x * 1.5 + y * 0.8);
        row += shadeChar(0.55 + curve * 0.38 + rib);
      } else if (inBack) {
        if (inBackCrease) {
          row += shadeChar(0.28 + 0.08 * Math.sin(x * 1.3));
        } else {
          const bevel = 1 - Math.abs(nx - 0.5) * 0.7;
          const sheen = 0.14 * Math.sin(x * 0.9 + y * 1.1);
          row += shadeChar(0.58 * bevel + sheen + 0.2);
        }
      } else if (inLeftLeg || inRightLeg) {
        row += shadeChar(0.45 + 0.25 * Math.sin(y * 2 + x));
      } else {
        row += ' ';
      }
    }
    lines.push(row);
  }

  return lines.join('\n');
}

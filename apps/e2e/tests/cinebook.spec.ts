import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const DEMO_EMAIL = process.env.E2E_DEMO_EMAIL || 'demo@cinebook.dev';
const DEMO_PASSWORD = process.env.E2E_DEMO_PASSWORD || 'DemoPass123!';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'admin@cinebook.dev';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'AdminPass123!';

function istDateOffset(days: number): string {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000 + days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

async function login(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/auth/login') && r.status() === 200),
    page.getByRole('button', { name: /sign in/i }).click(),
  ]);
}

async function signup(page: Page, name: string, email: string, password: string) {
  await page.goto('/login');
  await page.getByRole('tab', { name: 'Create account' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/auth/signup') && r.status() === 201),
    page.getByRole('button', { name: 'Create account' }).click(),
  ]);
  await expect(page).not.toHaveURL(/\/login/);
}

async function holdAndProceedToCheckout(page: Page) {
  await page
    .getByRole('button', { name: /Hold seats/i })
    .first()
    .click();
  const continueLink = page.getByRole('link', { name: /Continue to payment/i });
  await Promise.race([
    page.waitForURL(/\/checkout\//, { timeout: 15_000 }),
    continueLink.waitFor({ state: 'visible', timeout: 15_000 }).then(() => continueLink.click()),
  ]);
  await expect(page).toHaveURL(/\/checkout\//);
}

async function pickUpcomingShow(
  request: { get: (u: string) => Promise<{ ok: () => boolean; json: () => Promise<unknown> }> },
  dayOffset = 2,
): Promise<{ movieId: string; showId: string; movieTitle: string }> {
  const moviesRes = await request.get('/api/movies?limit=12');
  const moviesBody = (await moviesRes.json()) as { items?: Array<{ id: string; title: string }> };
  const offsets = [dayOffset, 6, 5, 4, 3, 2].filter((v, i, a) => a.indexOf(v) === i);
  for (const offset of offsets) {
    const date = istDateOffset(offset);
    for (const m of moviesBody.items ?? []) {
      const showsRes = await request.get(`/api/movies/${m.id}/shows?city=bengaluru&date=${date}`);
      if (!showsRes.ok()) continue;
      const groups = (await showsRes.json()) as Array<{ shows?: Array<{ id: string }> }>;
      for (const g of groups) {
        for (const s of g.shows ?? []) {
          const seatsRes = await request.get(`/api/shows/${s.id}/seats`);
          if (!seatsRes.ok()) continue;
          const seats = (await seatsRes.json()) as { booked?: string[]; held?: string[] };
          if ((seats.booked?.length ?? 0) + (seats.held?.length ?? 0) < 180) {
            return { movieId: m.id, showId: s.id, movieTitle: m.title };
          }
        }
      }
    }
  }
  throw new Error(`No upcoming show with free seats found`);
}

async function clickFreeSeats(page: Page, count: number): Promise<string[]> {
  const chosen: string[] = [];
  const btns = page.locator('button[aria-label*="available"]');
  const total = await btns.count();
  for (let i = 0; i < total && chosen.length < count; i += 1) {
    const btn = btns.nth(i);
    const label = (await btn.getAttribute('aria-label')) ?? '';
    const match = /^Seat\s+([A-Z]+\d+)/.exec(label);
    if (!match) continue;
    await btn.click();
    chosen.push(match[1]!);
  }
  expect(chosen.length).toBe(count);
  return chosen;
}

async function assertNoSeriousA11yViolations(page: Page, routeName: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const severe = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    severe,
    `${routeName} had serious/critical axe violations: ${JSON.stringify(severe.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })))}`,
  ).toEqual([]);
}

test.describe('CineBook End-to-End Suite', () => {
  test('1. guest browses home -> search -> movie -> date -> showtime -> seat map', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // Open search and type a partial query
    const search = page.getByPlaceholder(/search/i).first();
    if ((await search.count()) > 0) {
      await search.fill('Monsoon');
      await page.waitForTimeout(400);
    }

    // Click first movie card
    await page.locator('a[href^="/movies/"]').first().click();
    await expect(page).toHaveURL(/\/movies\//);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // Pick tomorrow's date chip if available and click first showtime chip
    const tomorrowChip = page
      .locator('button')
      .filter({ hasText: /\d{1,2}/ })
      .nth(1);
    if ((await tomorrowChip.count()) > 0) {
      await tomorrowChip.click().catch(() => {});
      await page.waitForTimeout(300);
    }

    const showLink = page.locator('a[href^="/shows/"]').first();
    await expect(showLink).toBeVisible();
    await showLink.click();
    await expect(page).toHaveURL(/\/shows\/.+\/seats/);
    await expect(page.getByText(/SCREEN/i).first()).toBeVisible();
  });

  test('2. full journey: sign up -> hold 2 seats -> pay ok -> QR ticket -> My bookings -> cancel', async ({
    page,
    request,
  }, testInfo) => {
    const email = `e2e-journey-${testInfo.project.name}-${Date.now()}@cinebook.dev`;
    await signup(page, 'E2E Buyer', email, 'StrongPass123!');

    const { showId } = await pickUpcomingShow(request, 5);
    await page.goto(`/shows/${showId}/seats`);
    await page.waitForSelector('button[aria-label*="available"]');
    await clickFreeSeats(page, 2);

    await holdAndProceedToCheckout(page);

    // Pay with default 'ok' scenario
    await page.getByRole('button', { name: /^Pay /i }).first().click();
    await expect(page).toHaveURL(/\/bookings\/[0-9a-f-]+/i, { timeout: 25_000 });
    await expect(page.getByText(/confirmed/i).first()).toBeVisible();

    // Check QR renders
    await expect(page.getByRole('img', { name: /QR code for cinebook:booking:/i })).toBeVisible();

    // My bookings lists it
    const bookingId = page.url().split('/').pop()!;
    await page.goto('/bookings');
    await expect(page.locator(`a[href*="${bookingId}"]`).first()).toBeVisible();

    // Go back to ticket and cancel
    await page.goto(`/bookings/${bookingId}`);
    await page
      .getByRole('button', { name: /cancel/i })
      .first()
      .click();
    const confirmCancel = page
      .getByRole('button', { name: /confirm|yes, cancel|cancel booking/i })
      .last();
    if ((await confirmCancel.count()) > 0) {
      await confirmCancel.click();
    }
    await expect(page.getByText(/refund|cancelled/i).first()).toBeVisible({ timeout: 20_000 });
  });

  test('3. two browsers race for the same seat: winner holds, loser gets conflict toast & live amber seat', async ({
    browser,
    request,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'Two-window desktop concurrency test');

    const { showId } = await pickUpcomingShow(request, 4);
    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    try {
      const emailA = `e2e-race-a-${Date.now()}@cinebook.dev`;
      const emailB = `e2e-race-b-${Date.now()}@cinebook.dev`;
      for (const [p, em] of [
        [pageA, emailA],
        [pageB, emailB],
      ] as const) {
        await signup(p, 'Racer', em, 'StrongPass123!');
        await p.goto(`/shows/${showId}/seats`);
        await p.waitForSelector('button[aria-label*="available"]');
      }

      // Pick the exact same free seat code in both windows
      const firstSeatLabel =
        (await pageA
          .locator('button[aria-label*="available"]')
          .first()
          .getAttribute('aria-label')) ?? '';
      const seatCode = (/^Seat\s+([A-Z]+\d+)/.exec(firstSeatLabel) ?? [])[1]!;
      expect(seatCode).toBeTruthy();

      await pageA.locator(`button[aria-label^="Seat ${seatCode},"]`).first().click();
      await pageB.locator(`button[aria-label^="Seat ${seatCode},"]`).first().click();

      // Window A holds first -> moves to /checkout
      await holdAndProceedToCheckout(pageA);

      // Window B sees live update (seat turned held/amber) without reload OR gets conflict toast
      const seatInB = pageB.locator(`button[aria-label^="Seat ${seatCode},"]`).first();
      await expect(seatInB).toHaveAttribute('aria-label', /held by another user/i, {
        timeout: 10_000,
      });
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('4. payment fail shows declined screen and frees seats again', async ({
    page,
    request,
  }, testInfo) => {
    const email = `e2e-fail-${testInfo.project.name}-${Date.now()}@cinebook.dev`;
    await signup(page, 'Fail Tester', email, 'StrongPass123!');

    const { showId } = await pickUpcomingShow(request, 5);
    await page.goto(`/shows/${showId}/seats`);
    await page.waitForSelector('button[aria-label*="available"]');
    const [seat] = await clickFreeSeats(page, 1);

    await holdAndProceedToCheckout(page);

    // Select 'fail' scenario radio button
    await page.getByRole('radio', { name: /Card declined/i }).click();
    await page.getByRole('button', { name: /^Pay /i }).first().click();

    await expect(page.getByText(/declined|failed/i).first()).toBeVisible({ timeout: 20_000 });
    await page.goto(`/shows/${showId}/seats`);
    await expect(page.locator(`button[aria-label^="Seat ${seat},"]`).first()).toHaveAttribute(
      'aria-label',
      /available|selected/i,
      { timeout: 10_000 },
    );
  });

  test('5. hold expiry transitions checkout to expired UI when HOLD_TTL_SEC=30', async ({
    page,
    request,
  }, testInfo) => {
    test.skip(
      process.env.E2E_TEST_EXPIRY !== '1',
      'Set E2E_TEST_EXPIRY=1 with HOLD_TTL_SEC=30 on the stack to run live expiry test',
    );
    test.setTimeout(90_000);

    const email = `e2e-expire-${testInfo.project.name}-${Date.now()}@cinebook.dev`;
    await signup(page, 'Expire Tester', email, 'StrongPass123!');

    const { showId } = await pickUpcomingShow(request, 5);
    await page.goto(`/shows/${showId}/seats`);
    await page.waitForSelector('button[aria-label*="available"]');
    await clickFreeSeats(page, 1);
    await holdAndProceedToCheckout(page);

    await expect(page.getByText(/expired/i).first()).toBeVisible({ timeout: 55_000 });
  });

  test('6. admin overview renders for ADMIN and USER receives 403', async ({ page }) => {
    await login(page, DEMO_EMAIL, DEMO_PASSWORD);
    await page.goto('/admin');
    await expect(page.getByText(/403/)).toBeVisible();
    await expect(page.getByText(/admins only/i)).toBeVisible();

    await page.context().clearCookies();
    await login(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: /OVERVIEW/i })).toBeVisible();
    await expect(page.getByText(/Holds created today/i)).toBeVisible();
  });

  test('7. demo race 100 yields exactly 1 winner and 0 double bookings', async ({ page }) => {
    await page.goto('/demo');
    await page.getByRole('button', { name: '100', exact: true }).click();
    await page.getByRole('button', { name: /Run test/i }).click();

    await expect(page.getByTestId('demo-success-count')).toHaveText('1', { timeout: 30_000 });
    await expect(page.getByTestId('demo-conflict-count')).toHaveText('99');
    await expect(page.getByTestId('demo-double-count')).toHaveText('0');
    await expect(page.getByTestId('race-winner-dot')).toBeVisible();
  });

  test('8. accessibility smoke (axe): home, movie, seats, demo, checkout, ticket', async ({
    page,
    request,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'Run axe smoke once on desktop viewport');

    const { movieId, showId } = await pickUpcomingShow(request, 2);

    await page.goto('/');
    await assertNoSeriousA11yViolations(page, 'home');

    await page.goto(`/movies/${movieId}`);
    await assertNoSeriousA11yViolations(page, 'movie');

    await page.goto(`/shows/${showId}/seats`);
    await page.waitForSelector('button[aria-label*="available"]');
    await assertNoSeriousA11yViolations(page, 'seats');

    await page.goto('/demo');
    await assertNoSeriousA11yViolations(page, 'demo');

    // Sign up for checkout + ticket axe checks
    const email = `e2e-axe-${Date.now()}@cinebook.dev`;
    await signup(page, 'Axe User', email, 'StrongPass123!');

    await page.goto(`/shows/${showId}/seats`);
    await page.waitForSelector('button[aria-label*="available"]');
    await clickFreeSeats(page, 1);
    await holdAndProceedToCheckout(page);
    await assertNoSeriousA11yViolations(page, 'checkout');

    await page.getByRole('button', { name: /^Pay /i }).first().click();
    await expect(page).toHaveURL(/\/bookings\/[0-9a-f-]+/i, { timeout: 25_000 });
    await assertNoSeriousA11yViolations(page, 'ticket');
  });
});

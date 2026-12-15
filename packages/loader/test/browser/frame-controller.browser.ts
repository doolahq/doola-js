import type { Doola } from '@doola/js';
import { MIN_SUPPORTED_VERSION, PROTOCOL_VERSION } from '@doola/sdk-protocol';
import { expect, test, type Frame, type Page, type Route } from '@playwright/test';

import {
  LOAD_BACKSTOP_MS,
  PLACEHOLDER_FRAME_HEIGHT_PX,
  READY_AFTER_LOAD_MS,
  SCOPE_NOT_ENTITLED_MESSAGE,
  VALIDATION_FAILED_MESSAGE,
} from '../../src/policy';
import type { LoaderOptions } from '../../src/unreleased';
import { APP_PAGE, navigatedFrame, startHarness, type Harness } from './harness';

let harness: Harness;

test.beforeAll(async () => {
  harness = await startHarness();
});

test.afterAll(async () => {
  await harness.close();
});

const WIDE = { width: 1000, height: 800 };
/** Under the loader's 640px `auto` breakpoint, so `auto` resolves to full screen. */
const NARROW = { width: 400, height: 800 };

type Wire = { origin: string; data: { v?: unknown; type?: unknown; payload?: unknown } };
type PartnerEvent = { handler: string; event?: unknown; error?: unknown };

/**
 * The harness pages' globals. These name what the harness installs; they are
 * not a claim that the compiler is checking the page, which it cannot do from
 * inside `page.evaluate`.
 */
interface PartnerWindow extends Window {
  __events: PartnerEvent[];
  __instance: Doola;
  __element: HTMLElement;
  __mintFails: boolean;
  __mints: number;
}

interface AppWindow extends Window {
  __received: Wire[];
  __send: (message: unknown, targetOrigin?: string) => void;
}

const ready = { v: PROTOCOL_VERSION, type: 'ready', payload: { protocolMax: PROTOCOL_VERSION } };

/**
 * Frozen, not merely faked. `clock.install()` alone keeps ticking with real
 * time, so a test that fast-forwards to just inside a deadline can cross it on
 * the wall clock while it waits for the browser — which is how the ceiling test
 * below first passed against the bug it exists to catch.
 */
async function freezeClock(page: Page): Promise<void> {
  const epoch = new Date('2026-01-01T00:00:00Z');

  await page.clock.install({ time: epoch });
  await page.clock.pauseAt(epoch);
}

/** Past whichever deadline is armed, driven through the clock so the suite stays in seconds. */
const PAST_GRACE_MS = READY_AFTER_LOAD_MS + 1_000;
const PAST_BACKSTOP_MS = LOAD_BACKSTOP_MS + 1_000;

async function mount(
  page: Page,
  options: {
    viewport?: { width: number; height: number };
    mintFails?: boolean;
    mintDelayMs?: number;
    /** What the partner's route rejects with, in place of the 503 `mintFails` sends. */
    mintRejection?: { status: number; code?: string };
    /** onAuthError records the event, then throws, as a partner's buggy handler would. */
    onAuthErrorThrows?: boolean;
    product?: string;
    withoutOnFormed?: boolean;
    /** Registers the partner's onServiceOrder, which records its events like the others. */
    withOnServiceOrder?: boolean;
    /** Registers the partner's onImported, which records its events like the others. */
    withOnImported?: boolean;
  } = {},
): Promise<void> {
  await page.setViewportSize(options.viewport ?? WIDE);
  await page.goto(harness.partnerOrigin);

  await page.evaluate(
    ({
      sdkOrigin,
      mintFails,
      mintDelayMs,
      mintRejection,
      onAuthErrorThrows,
      product,
      withoutOnFormed,
      withOnServiceOrder,
      withOnImported,
    }) => {
      const w = window as unknown as PartnerWindow;
      w.__events = [];
      w.__mintFails = mintFails;
      w.__mints = 0;

      const options: LoaderOptions = {
        publishableKey: 'pk_test_harness',
        origin: sdkOrigin,
        fetchAccessToken: () => {
          w.__mints += 1;

          // A 5xx from the partner's route, which the loader reports as mint_failed.
          if (w.__mintFails) {
            return Promise.reject(
              Object.assign(new Error('mint failed'), mintRejection ?? { status: 503 }),
            );
          }

          const session = { accessToken: 'cs_harness', expiresIn: 3600 };

          // No timer unless asked for: several tests freeze the clock.
          return mintDelayMs > 0
            ? new Promise((resolve) => setTimeout(() => resolve(session), mintDelayMs))
            : Promise.resolve(session);
        },
        onAuthError: (error) => {
          w.__events.push({ handler: 'onAuthError', error });
          if (onAuthErrorThrows) throw new TypeError('the partner handler broke');
        },
        ...(withoutOnFormed
          ? {}
          : { onFormed: (event) => w.__events.push({ handler: 'onFormed', event }) }),
        ...(withOnServiceOrder
          ? {
              onServiceOrder: (event) => w.__events.push({ handler: 'onServiceOrder', event }),
            }
          : {}),
        ...(withOnImported
          ? { onImported: (event) => w.__events.push({ handler: 'onImported', event }) }
          : {}),
        onLoadError: (error) => w.__events.push({ handler: 'onLoadError', error }),
        onLoaderStart: () => w.__events.push({ handler: 'onLoaderStart' }),
      };

      w.__instance = w.Doola!.init(options);
      w.__element = w.__instance.create(
        product === undefined ? undefined : { product: product as 'formation' | 'tax' },
      );
      document.getElementById('mount')?.appendChild(w.__element);
    },
    {
      sdkOrigin: harness.sdkOrigin,
      mintFails: options.mintFails ?? options.mintRejection !== undefined,
      mintDelayMs: options.mintDelayMs ?? 0,
      mintRejection: options.mintRejection,
      onAuthErrorThrows: options.onAuthErrorThrows ?? false,
      product: options.product,
      withoutOnFormed: options.withoutOnFormed ?? false,
      withOnServiceOrder: options.withOnServiceOrder ?? false,
      withOnImported: options.withOnImported ?? false,
    },
  );
}

/** Intercepts the frame document, so a test states its own failure mode. */
async function interceptFrame(page: Page, handler: (route: Route) => unknown): Promise<void> {
  await page.route(`${harness.sdkOrigin}/**`, handler);
}

/**
 * The app half, once it exists. The `src` attribute is set the moment the
 * element is created, so it proves nothing — only the frame's own URL says the
 * navigation has happened, which is the about:blank window the `post()` gate
 * is about.
 */
async function appFrame(page: Page): Promise<Frame> {
  const frame = await navigatedFrame(page, harness.sdkOrigin);
  await frame.waitForFunction(() => Array.isArray((window as unknown as AppWindow).__received));

  return frame;
}

/**
 * Waits for the frame's `load`, which is what arms the grace. Fast-forwarding
 * before it has fired arms nothing, leaves the 20s backstop standing, and the
 * test reports nothing — a race that showed up as a one-in-five flake.
 *
 * The real-time wait is free: these tests run on a frozen clock, so no virtual
 * deadline moves while the driver waits for the element's handler to run.
 */
async function loadedFrame(page: Page): Promise<Frame> {
  const frame = await navigatedFrame(page, harness.sdkOrigin);

  await frame.waitForLoadState('load');
  await page.waitForTimeout(50);

  return frame;
}

function received(frame: Frame): Promise<Wire[]> {
  return frame.evaluate(() => (window as unknown as AppWindow).__received);
}

function sendFromApp(frame: Frame, message: unknown, targetOrigin = '*'): Promise<void> {
  return frame.evaluate(
    ({ m, o }) => {
      (window as unknown as AppWindow).__send(m, o);
    },
    { m: message, o: targetOrigin },
  );
}

function countOfType(frame: Frame, type: string): Promise<number> {
  return frame.evaluate(
    (t) => (window as unknown as AppWindow).__received.filter((m) => m.data?.type === t).length,
    type,
  );
}

async function eventsOf(page: Page, handler: string): Promise<PartnerEvent[]> {
  const events = await page.evaluate(() => (window as unknown as PartnerWindow).__events);

  return events.filter((event) => event.handler === handler);
}

/** Every frame the loader has mounted that has navigated to the SDK origin. */
function sdkFrames(page: Page): Frame[] {
  return page.frames().filter((frame) => frame.url().startsWith(harness.sdkOrigin + '/'));
}

/** How many times the loader has called the partner's `fetchAccessToken`. */
function mints(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as PartnerWindow).__mints);
}

async function handshake(page: Page): Promise<Frame> {
  const frame = await appFrame(page);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'init')).toBe(1);

  return frame;
}

/** The whole of what a fresh frame should have been told, and nothing carried over. */
async function expectFreshHandshake(frame: Frame): Promise<void> {
  const types = (await received(frame)).map((m) => m.data.type);

  expect(types[0], 'init is the first thing the app ever receives').toBe('init');
  expect(types).not.toContain('update');
}

function updateLocale(page: Page, locale: string): Promise<void> {
  return page.evaluate((l) => {
    (window as unknown as PartnerWindow).__instance.update({ locale: l });
  }, locale);
}

/** What a founder is actually looking at, and whether they can scroll off it. */
function overlayState(page: Page): Promise<{ fixed: boolean; scrollLocked: boolean }> {
  return page.evaluate(() => ({
    fixed: (document.querySelector('iframe')?.style.position ?? '') === 'fixed',
    scrollLocked: document.documentElement.style.overflow === 'hidden',
  }));
}

/**
 * The harness app page plus an in-parse announcement, which is how the real app
 * speaks: from a script in the document head, before `load`.
 */
function announcesReadyDuringParse(message: unknown): string {
  return `${APP_PAGE}<script>parent.postMessage(${JSON.stringify(message)}, '*')</script>`;
}

/** One report, and optionally which sentence it carried. */
async function expectLoadError(page: Page, message?: string): Promise<void> {
  await expect.poll(async () => (await eventsOf(page, 'onLoadError')).length).toBe(1);

  const [error] = await eventsOf(page, 'onLoadError');
  expect(error?.error).toMatchObject({ type: 'render_error' });
  if (message !== undefined) expect(await loadErrorMessage(page)).toBe(message);
}

async function loadErrorMessage(page: Page): Promise<string> {
  const [error] = await eventsOf(page, 'onLoadError');

  return (error?.error as { message?: string } | undefined)?.message ?? '';
}

function frameHeight(page: Page): Promise<string> {
  return page.evaluate(() => document.querySelector('iframe')?.style.height ?? '');
}

test('posts nothing before ready, even once the frame could receive it', async ({ page }) => {
  await mount(page);

  // The window that matters, and the only one that can prove the gate: the
  // frame has navigated and is listening, so the browser would deliver a post
  // — but `ready` has not arrived, so there is no negotiated version to stamp.
  // On about:blank the browser refuses the send whether the gate is there or
  // not, so that window proves nothing.
  const frame = await appFrame(page);
  await updateLocale(page, 'fr');
  await page.waitForTimeout(250);

  expect(await received(frame), 'nothing reaches the app before it says ready').toHaveLength(0);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'init')).toBe(1);
  await expectFreshHandshake(frame);
});

test('init carries the negotiated protocol and the presentation mode', async ({ page }) => {
  await mount(page);
  const frame = await handshake(page);

  const init = (await received(frame)).find((m) => m.data.type === 'init');
  const payload = init?.data.payload as Record<string, unknown>;

  expect(init?.data.v).toBe(PROTOCOL_VERSION);
  expect(payload.protocol).toBe(PROTOCOL_VERSION);
  expect(payload.presentation).toBe('inline');
  expect((payload.session as Record<string, unknown>).accessToken).toBe('cs_harness');
});

test('without onServiceOrder or onImported, init is the one every earlier loader sent', async ({
  page,
}) => {
  await mount(page);
  const frame = await handshake(page);

  const init = (await received(frame)).find((m) => m.data.type === 'init');

  // The exact keys: `serviceOrders: false` or `imports: false` would also read
  // as "not registered", but it would be a change to the init of every partner
  // who did nothing.
  expect(Object.keys(init?.data.payload as object).sort()).toStrictEqual([
    'presentation',
    'protocol',
    'session',
  ]);
});

test('with onServiceOrder, init says the partner registered it', async ({ page }) => {
  await mount(page, { withOnServiceOrder: true });
  const frame = await handshake(page);

  const init = (await received(frame)).find((m) => m.data.type === 'init');
  expect((init?.data.payload as Record<string, unknown>).serviceOrders).toBe(true);
});

test('with onImported, init says the partner registered it, and only it', async ({ page }) => {
  await mount(page, { withOnImported: true });
  const frame = await handshake(page);

  const init = (await received(frame)).find((m) => m.data.type === 'init');
  const payload = init?.data.payload as Record<string, unknown>;

  expect(payload.imports).toBe(true);
  // One flag per handler: registering onImported must not turn the dashboard's services on.
  expect(Object.keys(payload)).not.toContain('serviceOrders');
});

test('a ready sent again after a failed first mint mints afresh and gets init', async ({
  page,
}) => {
  await mount(page, { mintFails: true });
  const frame = await appFrame(page);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'token-error')).toBe(1);

  const tokenError = (await received(frame)).find((m) => m.data.type === 'token-error');
  expect(tokenError?.data.payload).toEqual({
    reason: 'mint_failed',
    message: 'mint failed',
    retryable: true,
  });
  expect(tokenError?.origin).toBe(harness.partnerOrigin);
  expect(await countOfType(frame, 'init')).toBe(0);

  const mintsBefore = await mints(page);
  await page.evaluate(() => {
    (window as unknown as PartnerWindow).__mintFails = false;
  });

  // To the origin the token-error came from, where docs/protocol.md sends a second ready.
  await sendFromApp(frame, ready, harness.partnerOrigin);

  await expect.poll(() => countOfType(frame, 'init')).toBe(1);
  expect(await mints(page), 'the retry is a fresh mint, not the failed one replayed').toBe(
    mintsBefore + 1,
  );
  expect(await countOfType(frame, 'token-error')).toBe(1);
});

test('a frame mounted after the session went stale retries a failed renewal with ready', async ({
  page,
}) => {
  await freezeClock(page);
  await mount(page);
  await handshake(page);

  // Unmounted, the manager is paused, so nothing renews while the session goes stale.
  await page.evaluate(() => (window as unknown as PartnerWindow).__element.remove());
  await page.clock.fastForward(60 * 60_000);
  await page.evaluate(() => {
    const w = window as unknown as PartnerWindow;
    w.__mintFails = true;
    document.getElementById('mount')?.appendChild(w.__element);
  });

  const frame = await appFrame(page);
  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'token-error')).toBe(1);

  const tokenError = (await received(frame)).find((m) => m.data.type === 'token-error');
  expect(tokenError?.data.payload).toMatchObject({ reason: 'renewal_failed', retryable: true });
  expect(await countOfType(frame, 'init')).toBe(0);

  await page.evaluate(() => {
    (window as unknown as PartnerWindow).__mintFails = false;
  });
  await sendFromApp(frame, ready, harness.partnerOrigin);

  await expect.poll(() => countOfType(frame, 'init')).toBe(1);
});

test('a frame still waiting for its first session gets init when a sibling retry mints', async ({
  page,
}) => {
  await mount(page, { mintFails: true });
  await page.evaluate(() => {
    const w = window as unknown as PartnerWindow;
    document.getElementById('mount')?.appendChild(w.__instance.create());
  });
  await expect.poll(() => sdkFrames(page).length).toBe(2);

  const [first, second] = sdkFrames(page) as [Frame, Frame];
  for (const frame of [first, second]) {
    await frame.waitForFunction(() => Array.isArray((window as unknown as AppWindow).__received));
    await sendFromApp(frame, ready);
    await expect.poll(() => countOfType(frame, 'token-error')).toBeGreaterThan(0);
  }

  await page.evaluate(() => {
    (window as unknown as PartnerWindow).__mintFails = false;
  });
  await sendFromApp(first, ready, harness.partnerOrigin);

  await expect.poll(() => countOfType(first, 'init')).toBe(1);
  await expect.poll(() => countOfType(second, 'init')).toBe(1);
  expect(await countOfType(second, 'token'), 'a session before init is init').toBe(0);
  expect(await countOfType(first, 'token'), 'the retry that minted is answered once').toBe(0);
});

test('a ready that lands while the first mint is in flight gets init and no token', async ({
  page,
}) => {
  await freezeClock(page);
  await mount(page, { mintDelayMs: 1_000 });
  const frame = await appFrame(page);

  // Posted after ready on the same channel, so once its height lands the loader
  // has handled ready, and the frozen clock still holds the mint.
  await sendFromApp(frame, ready);
  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'resize', payload: { height: 321 } });
  await expect.poll(() => frameHeight(page)).toBe('321px');
  expect(await countOfType(frame, 'init'), 'the mint is still in flight').toBe(0);

  await page.clock.fastForward(1_000);

  await expect.poll(() => countOfType(frame, 'init')).toBe(1);
  await expectFreshHandshake(frame);
  expect(await countOfType(frame, 'token')).toBe(0);
});

test('a frame that has had init gets a renewal as token, not another init', async ({ page }) => {
  await mount(page);
  const frame = await handshake(page);

  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'token-request', payload: {} });

  await expect.poll(() => countOfType(frame, 'token')).toBe(1);
  expect(await countOfType(frame, 'init')).toBe(1);
});

test('a document reloaded inside the frame gets init for its ready', async ({ page }) => {
  await mount(page);
  const frame = await handshake(page);

  const reloaded = page.waitForEvent('framenavigated', (navigated) => navigated === frame);
  await frame.evaluate(() => {
    // Deferred, so the evaluate returns before its context goes away.
    setTimeout(() => location.reload(), 0);
  });
  await reloaded;
  await frame.waitForFunction(() => Array.isArray((window as unknown as AppWindow).__received));
  expect(await countOfType(frame, 'init'), 'the reloaded document starts from nothing').toBe(0);

  await sendFromApp(frame, ready);

  await expect.poll(() => countOfType(frame, 'init')).toBe(1);
});

test('a viewport crossing the breakpoint sends the presentation transition', async ({ page }) => {
  await mount(page, { viewport: WIDE });
  const frame = await handshake(page);

  await page.setViewportSize(NARROW);
  await expect.poll(() => countOfType(frame, 'presentation')).toBe(1);

  await page.setViewportSize(WIDE);
  await expect.poll(() => countOfType(frame, 'presentation')).toBe(2);

  const modes = (await received(frame))
    .filter((m) => m.data.type === 'presentation')
    .map((m) => (m.data.payload as { mode: string }).mode);
  expect(modes).toEqual(['fullScreen', 'inline']);
});

test('a height negotiated inline survives a full-screen round trip', async ({ page }) => {
  await mount(page, { viewport: WIDE });
  const frame = await handshake(page);

  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'resize', payload: { height: 512 } });
  await expect.poll(() => frameHeight(page)).toBe('512px');

  await page.setViewportSize(NARROW);
  await expect.poll(() => frameHeight(page)).toBe('100%');

  await page.setViewportSize(WIDE);
  await expect
    .poll(() => frameHeight(page), { message: 'the inline height is restored, not rebuilt' })
    .toBe('512px');
});

test('a height of 0 is ignored, so a frame shown again keeps its height', async ({ page }) => {
  await mount(page);
  const frame = await handshake(page);

  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'resize', payload: { height: 512 } });
  await expect.poll(() => frameHeight(page)).toBe('512px');

  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'resize', payload: { height: 0 } });
  await page.waitForTimeout(250);

  expect(await frameHeight(page)).toBe('512px');
});

test('a frame mounted under the breakpoint returns to the placeholder, not to zero', async ({
  page,
}) => {
  // It goes full screen before the app has negotiated anything, so the height
  // it captures is the placeholder. Asserted rather than left to be "fixed":
  // the last full-screen height was measured against the wrong viewport, and
  // the loader never knew an inline one. See applyPresentation.
  await mount(page, { viewport: NARROW });
  await handshake(page);
  await expect.poll(() => frameHeight(page)).toBe('100%');

  await page.setViewportSize(WIDE);
  await expect.poll(() => frameHeight(page)).toBe(`${PLACEHOLDER_FRAME_HEIGHT_PX}px`);
});

test('a remount handshakes from scratch and posts nothing to the fresh frame', async ({ page }) => {
  await mount(page);
  await handshake(page);

  await page.evaluate(() => {
    (window as unknown as PartnerWindow).__element.remove();
  });
  await updateLocale(page, 'de');
  await page.evaluate(() => {
    document.getElementById('mount')?.appendChild((window as unknown as PartnerWindow).__element);
  });

  await expectFreshHandshake(await handshake(page));
});

test('a version outside the supported window is dropped, and is not fatal', async ({ page }) => {
  await mount(page);
  const frame = await appFrame(page);

  for (const v of [PROTOCOL_VERSION + 1, MIN_SUPPORTED_VERSION - 1]) {
    await sendFromApp(frame, { v, type: 'ready', payload: { protocolMax: PROTOCOL_VERSION } });
  }
  await page.waitForTimeout(250);
  expect(await received(frame)).toHaveLength(0);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'init')).toBe(1);
});

for (const product of [undefined, 'formation'] as const) {
  test(`a formation frame (product ${product}) keeps the URL and title every earlier loader built`, async ({
    page,
  }) => {
    await mount(page, product === undefined ? {} : { product });

    const iframe = page.locator('#mount doola-embed iframe');
    await expect(iframe).toHaveAttribute('src', `${harness.sdkOrigin}/?pk=pk_test_harness`);
    await expect(iframe).toHaveAccessibleName('Company formation');
  });
}

test('a tax frame carries the product on its URL and is named for it', async ({ page }) => {
  await mount(page, { product: 'tax', withoutOnFormed: true });

  const iframe = page.locator('#mount doola-embed iframe');
  await expect(iframe).toHaveAttribute(
    'src',
    `${harness.sdkOrigin}/?pk=pk_test_harness&product=tax`,
  );
  await expect(iframe).toHaveAccessibleName('Tax filing');
  await handshake(page);
});

test('an unknown product throws at create(), naming the accepted values', async ({ page }) => {
  await expect(mount(page, { product: 'Tax' })).rejects.toThrow(
    /product must be 'formation' or 'tax', received "Tax"/,
  );
  expect(sdkFrames(page)).toHaveLength(0);
});

test('without onFormed, init succeeds and only a formation create() throws', async ({ page }) => {
  await expect(mount(page, { withoutOnFormed: true })).rejects.toThrow(
    'doola: onFormed is required.',
  );

  const created = await page.evaluate(() => {
    const w = window as unknown as PartnerWindow;
    return w.__instance.create({ product: 'tax' }).tagName;
  });
  expect(created).toBe('DOOLA-EMBED');
});

test('an onServiceOrder that is not a function throws at init, rather than hiding the services', async ({
  page,
}) => {
  await page.goto(harness.partnerOrigin);

  const thrown = await page.evaluate((sdkOrigin) => {
    const w = window as unknown as PartnerWindow;
    try {
      w.Doola!.init({
        publishableKey: 'pk_test_harness',
        origin: sdkOrigin,
        fetchAccessToken: () => Promise.resolve({ accessToken: 'cs_harness', expiresIn: 3600 }),
        onAuthError: () => {},
        onFormed: () => {},
        // A JavaScript partner's mistake, which the types would have caught.
        onServiceOrder: 'startServiceCheckout' as unknown as () => void,
      });
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }, harness.sdkOrigin);

  expect(thrown).toBe('doola: onServiceOrder must be a function.');
});

test('an onImported that is not a function throws at init, rather than hiding the import option', async ({
  page,
}) => {
  await page.goto(harness.partnerOrigin);

  const thrown = await page.evaluate((sdkOrigin) => {
    const w = window as unknown as PartnerWindow;
    // Typed by the loader, not by `DoolaOptions`: the option is not in the public contract yet.
    const options: LoaderOptions = {
      publishableKey: 'pk_test_harness',
      origin: sdkOrigin,
      fetchAccessToken: () => Promise.resolve({ accessToken: 'cs_harness', expiresIn: 3600 }),
      onAuthError: () => {},
      onFormed: () => {},
      // A JavaScript partner's mistake, which the types would have caught.
      onImported: 'startImportCheckout' as unknown as () => void,
    };
    try {
      w.Doola!.init(options);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }, harness.sdkOrigin);

  expect(thrown).toBe('doola: onImported must be a function.');
});

test('a mint refused for its scope is terminal, and reported as a load error too', async ({
  page,
}) => {
  await mount(page, { mintRejection: { status: 403, code: 'E_SCOPE_NOT_ENTITLED' } });
  const frame = await appFrame(page);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'token-error')).toBeGreaterThan(0);

  const tokenErrors = (await received(frame)).filter((m) => m.data.type === 'token-error');
  expect(tokenErrors[0]?.data.payload).toMatchObject({ reason: 'mint_failed', retryable: false });
  expect((await eventsOf(page, 'onAuthError'))[0]?.error).toMatchObject({ type: 'mint_failed' });
  expect((await eventsOf(page, 'onLoadError'))[0]?.error).toMatchObject({
    type: 'invalid_request_error',
    message: SCOPE_NOT_ENTITLED_MESSAGE,
  });
  // The mount's mint is refused before ready, and ready mints again: each
  // handler hears the incident twice, which errors.md allows.
  await expect.poll(async () => (await eventsOf(page, 'onAuthError')).length).toBe(2);
  await expect.poll(async () => (await eventsOf(page, 'onLoadError')).length).toBe(2);
});

test('a mint doola refused for a field is terminal, and reported as a load error too', async ({
  page,
}) => {
  await mount(page, { mintRejection: { status: 400, code: 'E_VALIDATION_FAILED' } });
  const frame = await appFrame(page);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'token-error')).toBeGreaterThan(0);

  const tokenErrors = (await received(frame)).filter((m) => m.data.type === 'token-error');
  expect(tokenErrors[0]?.data.payload).toMatchObject({ reason: 'mint_failed', retryable: false });
  expect((await eventsOf(page, 'onAuthError'))[0]?.error).toMatchObject({ type: 'mint_failed' });
  expect((await eventsOf(page, 'onLoadError'))[0]?.error).toMatchObject({
    type: 'invalid_request_error',
    message: VALIDATION_FAILED_MESSAGE,
  });
});

test('on a phone, a mint doola refused for a field is terminal too, and the frame keeps the screen', async ({
  page,
}) => {
  await mount(page, {
    viewport: NARROW,
    mintRejection: { status: 400, code: 'E_VALIDATION_FAILED' },
  });
  const frame = await appFrame(page);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'token-error')).toBeGreaterThan(0);

  const [tokenError] = (await received(frame)).filter((m) => m.data.type === 'token-error');
  expect(tokenError?.data.payload).toMatchObject({ reason: 'mint_failed', retryable: false });
  expect((await eventsOf(page, 'onLoadError'))[0]?.error).toMatchObject({
    type: 'invalid_request_error',
    message: VALIDATION_FAILED_MESSAGE,
  });
  // The frame spoke, so it is alive and renders the refusal itself, in the
  // full screen `auto` gave it: a token-error is not a failed load, and the
  // loader releases the overlay only for a frame that never started. Same as
  // the scope 403.
  await expect.poll(() => overlayState(page)).toEqual({ fixed: true, scrollLocked: true });
});

for (const [label, rejection, message] of [
  ['scope 403', { status: 403, code: 'E_SCOPE_NOT_ENTITLED' }, SCOPE_NOT_ENTITLED_MESSAGE],
  ['validation 400', { status: 400, code: 'E_VALIDATION_FAILED' }, VALIDATION_FAILED_MESSAGE],
] as const) {
  test(`a throwing onAuthError does not skip onLoadError for the ${label}`, async ({ page }) => {
    await mount(page, { mintRejection: rejection, onAuthErrorThrows: true });
    const frame = await appFrame(page);

    await sendFromApp(frame, ready);
    await expect.poll(() => countOfType(frame, 'token-error')).toBeGreaterThan(0);

    expect((await eventsOf(page, 'onAuthError'))[0]?.error).toMatchObject({ type: 'mint_failed' });
    await expect
      .poll(async () => (await eventsOf(page, 'onLoadError'))[0]?.error)
      .toMatchObject({ type: 'invalid_request_error', message });
  });
}

test('a 400 without a code, from a route on an older @doola/js, stays a retryable mint_failed', async ({
  page,
}) => {
  await mount(page, { mintRejection: { status: 400 } });
  const frame = await appFrame(page);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'token-error')).toBeGreaterThan(0);

  const [tokenError] = (await received(frame)).filter((m) => m.data.type === 'token-error');
  expect(tokenError?.data.payload).toMatchObject({ reason: 'mint_failed', retryable: true });
  expect(await eventsOf(page, 'onLoadError')).toHaveLength(0);
});

test('any other 403 stays a retryable mint_failed with no load error', async ({ page }) => {
  await mount(page, { mintRejection: { status: 403, code: 'E_TENANT_SUSPENDED' } });
  const frame = await appFrame(page);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'token-error')).toBeGreaterThan(0);

  const [tokenError] = (await received(frame)).filter((m) => m.data.type === 'token-error');
  expect(tokenError?.data.payload).toMatchObject({ reason: 'mint_failed', retryable: true });
  expect(await eventsOf(page, 'onLoadError')).toHaveLength(0);
});

// One body, both labels: that these two land in the same place with the same
// projection is the whole of PENG-6682, so the loop is the assertion.
for (const type of ['formed', 'checkout-request'] as const) {
  test(`${type} reaches onFormed with the company id and nothing else`, async ({ page }) => {
    await mount(page);
    const frame = await handshake(page);

    await sendFromApp(frame, {
      v: PROTOCOL_VERSION,
      type,
      payload: { companyId: 'cmp_88', amountDue: 4200, internal: 'must not leak' },
    });

    await expect.poll(async () => (await eventsOf(page, 'onFormed')).length).toBe(1);
    expect((await eventsOf(page, 'onFormed'))[0]?.event).toEqual({ companyId: 'cmp_88' });
  });
}

const serviceOrder = {
  v: PROTOCOL_VERSION,
  type: 'service-checkout-request',
  payload: { companyId: 'cmp_88', orderId: 'ord_7' },
};

test('service-checkout-request reaches onServiceOrder with the two ids and nothing else', async ({
  page,
}) => {
  await mount(page, { withOnServiceOrder: true });
  const frame = await handshake(page);

  await sendFromApp(frame, {
    ...serviceOrder,
    payload: {
      ...serviceOrder.payload,
      items: ['EinCreation'],
      amountInCents: 9900,
      internal: 'must not leak',
    },
  });

  await expect.poll(async () => (await eventsOf(page, 'onServiceOrder')).length).toBe(1);
  expect((await eventsOf(page, 'onServiceOrder'))[0]?.event).toEqual({
    companyId: 'cmp_88',
    orderId: 'ord_7',
  });
  expect(await eventsOf(page, 'onFormed'), 'a service order is not a formation').toHaveLength(0);

  // Resume sends the same order again, and it is handed over again.
  await sendFromApp(frame, serviceOrder);
  await expect.poll(async () => (await eventsOf(page, 'onServiceOrder')).length).toBe(2);
});

test('without onServiceOrder, a service-checkout-request is dropped, never sent to onFormed', async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));

  await mount(page);
  const frame = await handshake(page);

  await sendFromApp(frame, serviceOrder);
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onFormed')).toHaveLength(0);
  expect(errors).toHaveLength(0);

  // Still healthy: the frame's next message is handled as before.
  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'formed', payload: { companyId: 'c_1' } });
  await expect.poll(async () => (await eventsOf(page, 'onFormed')).length).toBe(1);
});

test('a malformed service-checkout-request is dropped, not thrown on', async ({ page }) => {
  await mount(page, { withOnServiceOrder: true });
  const frame = await handshake(page);

  await sendFromApp(frame, { ...serviceOrder, payload: { companyId: 'cmp_88' } });
  await sendFromApp(frame, { ...serviceOrder, payload: { companyId: 'cmp_88', orderId: '' } });
  await sendFromApp(frame, { ...serviceOrder, payload: { orderId: 'ord_7' } });
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onServiceOrder')).toHaveLength(0);

  await sendFromApp(frame, serviceOrder);
  await expect.poll(async () => (await eventsOf(page, 'onServiceOrder')).length).toBe(1);
});

test('a service-checkout-request from a frame the loader did not mount is dropped', async ({
  page,
}) => {
  await mount(page, { withOnServiceOrder: true });
  await handshake(page);

  // Same SDK origin, different window: only the source check stops it.
  await page.evaluate((src) => {
    const rogue = document.createElement('iframe');
    rogue.src = src;
    rogue.name = 'rogue';
    document.body.appendChild(rogue);
  }, `${harness.sdkOrigin}/rogue`);
  await expect.poll(() => page.frame({ name: 'rogue' })?.url()).toContain('/rogue');
  const rogue = page.frame({ name: 'rogue' })!;
  await rogue.waitForFunction(() => typeof (window as unknown as AppWindow).__send === 'function');

  await sendFromApp(rogue, serviceOrder);
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onServiceOrder')).toHaveLength(0);
});

test('a service-checkout-request from the mounted frame on another origin is dropped', async ({
  page,
}) => {
  await mount(page, { withOnServiceOrder: true });
  const frame = await handshake(page);

  // The mounted window, navigated off the SDK origin: only the origin check stops it.
  const hijack = `${harness.partnerOrigin}/hijacked`;
  await page.route(hijack, (route) => route.fulfill({ contentType: 'text/html', body: APP_PAGE }));
  await frame.goto(hijack);
  await frame.waitForFunction(() => typeof (window as unknown as AppWindow).__send === 'function');

  await sendFromApp(frame, serviceOrder);
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onServiceOrder')).toHaveLength(0);
});

const imported = { v: PROTOCOL_VERSION, type: 'imported', payload: { companyId: 'cmp_88' } };

test('imported reaches onImported with the company id and nothing else', async ({ page }) => {
  await mount(page, { withOnImported: true });
  const frame = await handshake(page);

  await sendFromApp(frame, {
    ...imported,
    payload: { ...imported.payload, amountDue: 4200, ein: 'must not leak' },
  });

  await expect.poll(async () => (await eventsOf(page, 'onImported')).length).toBe(1);
  expect((await eventsOf(page, 'onImported'))[0]?.event).toEqual({ companyId: 'cmp_88' });
  expect(await eventsOf(page, 'onFormed'), 'an import is not a formation').toHaveLength(0);

  // Continue to payment sends the same company again, and it is handed over again.
  await sendFromApp(frame, imported);
  await expect.poll(async () => (await eventsOf(page, 'onImported')).length).toBe(2);
  expect(await eventsOf(page, 'onFormed')).toHaveLength(0);
});

test('without onImported, an imported message is dropped, never sent to onFormed', async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));

  await mount(page);
  const frame = await handshake(page);

  await sendFromApp(frame, imported);
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onFormed')).toHaveLength(0);
  expect(errors).toHaveLength(0);

  // Still healthy: the frame's next message is handled as before.
  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'formed', payload: { companyId: 'c_1' } });
  await expect.poll(async () => (await eventsOf(page, 'onFormed')).length).toBe(1);
});

test('formed and checkout-request never reach onImported', async ({ page }) => {
  await mount(page, { withOnImported: true });
  const frame = await handshake(page);

  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'formed', payload: { companyId: 'c_1' } });
  await sendFromApp(frame, {
    v: PROTOCOL_VERSION,
    type: 'checkout-request',
    payload: { companyId: 'c_1' },
  });

  await expect.poll(async () => (await eventsOf(page, 'onFormed')).length).toBe(2);
  expect(await eventsOf(page, 'onImported')).toHaveLength(0);
});

test('a malformed imported message is dropped, not thrown on', async ({ page }) => {
  await mount(page, { withOnImported: true });
  const frame = await handshake(page);

  await sendFromApp(frame, { ...imported, payload: {} });
  await sendFromApp(frame, { ...imported, payload: { companyId: '' } });
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onImported')).toHaveLength(0);

  await sendFromApp(frame, imported);
  await expect.poll(async () => (await eventsOf(page, 'onImported')).length).toBe(1);
});

test('a malformed checkout-request is dropped, not thrown on', async ({ page }) => {
  await mount(page);
  const frame = await handshake(page);

  await sendFromApp(frame, {
    v: PROTOCOL_VERSION,
    type: 'checkout-request',
    payload: { companyId: '' },
  });
  await sendFromApp(frame, { v: PROTOCOL_VERSION, type: 'checkout-request', payload: {} });
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onFormed')).toHaveLength(0);

  // Still healthy: a dropped payload is not fatal to the frame.
  await sendFromApp(frame, {
    v: PROTOCOL_VERSION,
    type: 'checkout-request',
    payload: { companyId: 'cmp_9' },
  });
  await expect.poll(async () => (await eventsOf(page, 'onFormed')).length).toBe(1);
});

test('a frame that loads but never says ready is reported after the grace', async ({ page }) => {
  await freezeClock(page);
  await mount(page);
  await loadedFrame(page);

  expect(
    await eventsOf(page, 'onLoadError'),
    'nothing is reported while it may still start',
  ).toHaveLength(0);

  // The short grace, not the backstop: `load` has fired, so the loader knows
  // the document arrived and only the handshake is missing.
  await page.clock.fastForward(PAST_GRACE_MS);
  await expect.poll(async () => (await eventsOf(page, 'onLoadError')).length).toBe(1);
  expect((await eventsOf(page, 'onLoadError'))[0]?.error).toMatchObject({ type: 'render_error' });

  // Asserted, because this string is the only thing that reaches a support
  // ticket and all three causes used to share one sentence.
  expect(await loadErrorMessage(page)).toBe('The doola frame loaded but never started.');
});

test('a document that 404s is reported on the same grace', async ({ page }) => {
  await freezeClock(page);
  await interceptFrame(page, (route) => route.fulfill({ status: 404, body: 'nope' }));
  await mount(page);
  await loadedFrame(page);

  await page.clock.fastForward(PAST_GRACE_MS);
  await expect.poll(async () => (await eventsOf(page, 'onLoadError')).length).toBe(1);
});

test('a document that never arrives is reported by the backstop', async ({ page }) => {
  await freezeClock(page);
  // Never fulfilled, so `load` never fires and the grace is never armed.
  await interceptFrame(page, () => {});
  await mount(page);

  await page.clock.fastForward(PAST_GRACE_MS);
  await page.waitForTimeout(250);
  expect(await eventsOf(page, 'onLoadError'), 'the grace cannot have been armed').toHaveLength(0);

  await page.clock.fastForward(PAST_BACKSTOP_MS);
  await expect.poll(async () => (await eventsOf(page, 'onLoadError')).length).toBe(1);
  expect(await loadErrorMessage(page)).toBe('The doola frame did not load.');
});

test('a refused handshake is reported as a version skew, not a boot failure', async ({ page }) => {
  await freezeClock(page);
  await mount(page);
  const frame = await loadedFrame(page);

  // The frame loaded, booted and spoke — at a version this loader refuses, so
  // `parseAppMessage` drops it and the deadline still expires. Reporting that
  // as "never started" hides exactly the skew the N-1 window exists to surface.
  await sendFromApp(frame, {
    v: PROTOCOL_VERSION + 1,
    type: 'ready',
    payload: { protocolMax: PROTOCOL_VERSION + 1 },
  });

  await page.clock.fastForward(PAST_GRACE_MS);
  await expect.poll(async () => (await eventsOf(page, 'onLoadError')).length).toBe(1);
  expect(await loadErrorMessage(page)).toBe(
    'The doola frame spoke a protocol version this loader does not support.',
  );
});

test('a late load cannot push the report past the backstop', async ({ page }) => {
  await freezeClock(page);

  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await interceptFrame(page, async (route) => {
    await held;
    await route.continue();
  });

  await mount(page);

  // One second of backstop left when the document finally lands. The grace is
  // five, so an unclamped re-arm reports at 24s where the ceiling reports at 20.
  await page.clock.fastForward(LOAD_BACKSTOP_MS - 1_000);
  expect(await eventsOf(page, 'onLoadError')).toHaveLength(0);

  release?.();
  await appFrame(page);

  // 1.5s clears the clamped deadline and not the unclamped one, which is the
  // whole discrimination — the clock is frozen, so this margin is exact.
  await page.clock.fastForward(1_500);
  await expect
    .poll(async () => (await eventsOf(page, 'onLoadError')).length, {
      message: 'the remaining backstop is the ceiling, not the full grace',
    })
    .toBe(1);
});

test('a failed full-screen frame releases the overlay and the page scroll', async ({ page }) => {
  await freezeClock(page);
  await interceptFrame(page, (route) => route.fulfill({ status: 404, body: 'nope' }));
  await mount(page, { viewport: NARROW });
  await loadedFrame(page);

  // `auto` is the default, so every phone mounts like this: the loader promotes
  // the frame before the navigation resolves, and a document that never arrives
  // leaves a blank fixed sheet with the page scroll locked behind it.
  await expect.poll(() => overlayState(page)).toEqual({ fixed: true, scrollLocked: true });

  await page.clock.fastForward(PAST_GRACE_MS);
  await expect.poll(async () => (await eventsOf(page, 'onLoadError')).length).toBe(1);

  await expect
    .poll(() => overlayState(page), {
      message: 'the founder must be able to scroll the partner page again',
    })
    .toEqual({ fixed: false, scrollLocked: false });
  expect(await frameHeight(page)).toBe(`${PLACEHOLDER_FRAME_HEIGHT_PX}px`);
});

test('a malformed ready is not reported as a version skew', async ({ page }) => {
  await freezeClock(page);
  await mount(page);
  const frame = await loadedFrame(page);

  // Correct version, unreadable payload — a stringified protocolMax is what a
  // serializer produces. `parseAppMessage` refuses both this and a real skew;
  // only one of them means the peer is a build we cannot talk to.
  await sendFromApp(frame, {
    v: PROTOCOL_VERSION,
    type: 'ready',
    payload: { protocolMax: String(PROTOCOL_VERSION) },
  });

  await page.clock.fastForward(PAST_GRACE_MS);
  await expectLoadError(page, 'The doola frame loaded but never started.');
});

test('a failed full-screen frame is not re-promoted by a later rotation', async ({ page }) => {
  await freezeClock(page);
  await interceptFrame(page, (route) => route.fulfill({ status: 404, body: 'nope' }));
  await mount(page, { viewport: NARROW });
  await loadedFrame(page);

  await page.clock.fastForward(PAST_GRACE_MS);
  await expectLoadError(page);
  await expect.poll(() => overlayState(page)).toEqual({ fixed: false, scrollLocked: false });

  // Rotate out and back. The media query matches again, and a dead frame must
  // not take the page back — no second report could ever release it.
  await page.setViewportSize(WIDE);
  await page.setViewportSize(NARROW);
  await page.waitForTimeout(250);

  await expect
    .poll(() => overlayState(page), { message: 'a reported frame stays released' })
    .toEqual({ fixed: false, scrollLocked: false });
});

test('a frame that recovers after a report is presented as it should be', async ({ page }) => {
  await freezeClock(page);
  await interceptFrame(page, (route) =>
    route.fulfill({ contentType: 'text/html', body: APP_PAGE }),
  );
  await mount(page, { viewport: NARROW });
  await loadedFrame(page);

  await page.clock.fastForward(PAST_GRACE_MS);
  await expectLoadError(page);

  const frame = await appFrame(page);
  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'init')).toBe(1);

  // The late handshake is supported, so the recovered frame gets the full
  // screen the viewport asks for — and `init` says so rather than "inline".
  await expect.poll(() => overlayState(page)).toEqual({ fixed: true, scrollLocked: true });

  const init = (await received(frame)).find((m) => m.data.type === 'init');
  expect((init?.data.payload as { presentation?: string }).presentation).toBe('fullScreen');
});

test('a frame that hands shake in time is never reported', async ({ page }) => {
  await freezeClock(page);
  await mount(page);
  await handshake(page);

  await page.clock.fastForward(PAST_BACKSTOP_MS);
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onLoadError')).toHaveLength(0);
});

test('a ready that lands before load does not re-arm the deadline', async ({ page }) => {
  await freezeClock(page);

  // Production's ordering, which the harness page deliberately does not have:
  // the real app announces `ready` from a script in the document head, while
  // the document parses, so it lands *before* the frame's `load` event. Without
  // the guard in armReadyDeadline, that `load` re-arms the timer on a frame
  // that has already handshaked and the partner is told a healthy embed failed.
  await interceptFrame(page, (route) =>
    route.fulfill({ contentType: 'text/html', body: announcesReadyDuringParse(ready) }),
  );

  await mount(page);
  const frame = await appFrame(page);
  await expect.poll(() => countOfType(frame, 'init')).toBe(1);

  await page.clock.fastForward(PAST_BACKSTOP_MS);
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onLoadError'), 'a handshaked frame is never reported').toHaveLength(
    0,
  );
});

test('a late ready is not a retraction, and the frame still works', async ({ page }) => {
  await freezeClock(page);
  await mount(page);
  const frame = await appFrame(page);

  await page.clock.fastForward(PAST_GRACE_MS);
  await expect.poll(async () => (await eventsOf(page, 'onLoadError')).length).toBe(1);

  await sendFromApp(frame, ready);
  await expect.poll(() => countOfType(frame, 'init')).toBe(1);
  expect(await eventsOf(page, 'onLoadError'), 'the callback does not un-fire').toHaveLength(1);
});

test('a frame unmounted before the deadline is never reported', async ({ page }) => {
  await freezeClock(page);
  await mount(page);
  await appFrame(page);

  await page.evaluate(() => {
    (window as unknown as PartnerWindow).__element.remove();
  });

  await page.clock.fastForward(PAST_BACKSTOP_MS);
  await page.waitForTimeout(250);

  expect(await eventsOf(page, 'onLoadError')).toHaveLength(0);
});

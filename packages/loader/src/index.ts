import type { Doola, DoolaComponent } from '@doola/js';
import type { LoaderMessage } from '@doola/sdk-protocol';

import {
  defineElementOnce,
  DoolaElement,
  ELEMENT_TAG,
  FrameController,
  type InstanceHandlers,
  type InstanceState,
} from './component';
import { envFromPublishableKey } from './env';
import { presentationModeFrom, productFrom, serializedOrigin } from './options';
import { SessionManager, tokenError } from './session';
import type { LoaderOptions } from './unreleased';

/** `auto` promotes to full screen below this width. Loader policy — see `Presentation` in the contract. */
const FULLSCREEN_BREAKPOINT_PX = 640;

/**
 * The live instance, or null. One live instance per page (the
 * contract's loadDoola doc): liveness is identity, so "this handle was
 * destroyed" and "this handle is not the live one" are the same check.
 * The key rides along because the contract makes a same-key repeat
 * init() return the instance rather than fail.
 */
let live: { instance: Doola; publishableKey: string } | null = null;

function init(options: LoaderOptions): Doola {
  const { publishableKey, fetchAccessToken, onAuthError, onFormed } = options;

  if (live && live.publishableKey !== publishableKey) {
    throw new Error(
      'doola: an instance with a different publishableKey is already live. Call destroy() on it first.',
    );
  }
  // Repeat init with the same key: the live instance, its options
  // untouched (contract, loadDoola).
  if (live) return live.instance;
  if (!publishableKey) throw new Error('doola: publishableKey is required.');
  if (typeof fetchAccessToken !== 'function')
    throw new Error('doola: fetchAccessToken must be a function.');
  if (typeof onAuthError !== 'function') {
    throw new Error(
      'doola: onAuthError is required. When your own user session expires, only your page can send the user back to your login.',
    );
  }
  // Without this, a value that is not a function quietly hides what the handler
  // turns on: the dashboard's services, or adding a company the founder already has.
  for (const name of ['onServiceOrder', 'onImported'] as const) {
    if (options[name] !== undefined && typeof options[name] !== 'function')
      throw new Error(`doola: ${name} must be a function.`);
  }

  // The key always resolves the environment — even for CNAME partners,
  // whose `origin` overrides only where the app is served from — so the
  // env lookup must run (and validate the key) before the override.
  const env = envFromPublishableKey(publishableKey);
  const sdkOrigin = options.origin === undefined ? env.sdkOrigin : serializedOrigin(options.origin);

  const state: InstanceState = { locale: options.locale };
  // Snapshot: the contract fixes options at init, so later mutation of the
  // partner's object must not change what mounted frames observe.
  const handlers: InstanceHandlers = {
    onAuthError,
    onFormed,
    onServiceOrder: options.onServiceOrder,
    onImported: options.onImported,
    onLoaderStart: options.onLoaderStart,
    onLoadError: options.onLoadError,
  };
  const presentationMode = presentationModeFrom(options.presentation);
  const fullScreenQuery =
    presentationMode === 'auto'
      ? window.matchMedia(`(max-width: ${FULLSCREEN_BREAKPOINT_PX}px)`)
      : null;
  const mounted = new Set<FrameController>();
  const broadcast = (message: LoaderMessage): void => {
    for (const frame of mounted) frame.post(message);
  };

  // A failed fetch is answered on both sides: the frame gets token-error so
  // it never hangs on an unanswered token-request, the partner gets onAuthError.
  // onLoadError runs in the finally: it is the only signal that a refusal is
  // the partner's to fix, so a throwing onAuthError must not skip it, and its
  // error still propagates as before.
  const sessions = new SessionManager(
    fetchAccessToken,
    (failure) => {
      broadcast(tokenError(failure));
      try {
        onAuthError(failure.error);
      } finally {
        if (failure.loadError) handlers.onLoadError?.(failure.loadError);
      }
    },
    (session) => {
      for (const frame of mounted) frame.deliver(session);
    },
  );

  defineElementOnce();

  const isLive = (): boolean => live?.instance === instance;
  const assertLive = (method: string): void => {
    if (!isLive())
      throw new Error(`doola: ${method}() called on a destroyed instance. Call loadDoola() again.`);
  };

  const instance: Doola = {
    create(createOptions): DoolaComponent {
      assertLive('create');

      const product = productFrom(createOptions);
      // Checked here, not at init: a partner that mounts only tax has no checkout to hand off to.
      if (product === 'formation' && typeof handlers.onFormed !== 'function')
        throw new Error('doola: onFormed is required.');

      const element = document.createElement(ELEMENT_TAG) as DoolaElement;
      element.controller = new FrameController(element, {
        isDestroyed: () => !isLive(),
        sdkOrigin,
        publishableKey,
        product,
        sessions,
        state,
        handlers,
        fullScreenQuery,
        onConnect: (controller) => {
          // First mount resumes the manager, which also starts the first
          // mint — in parallel with the iframe load it just triggered.
          if (mounted.size === 0) sessions.resume();
          mounted.add(controller);
        },
        onDisconnect: (controller) => {
          mounted.delete(controller);
          if (mounted.size === 0) sessions.pause();
        },
      });

      return element;
    },

    update(next) {
      assertLive('update');

      // Absent key keeps, present-as-undefined clears — types.d.ts (update).
      if (!('locale' in next)) return;

      state.locale = next.locale;
      broadcast({ type: 'update', payload: { locale: state.locale } });
    },

    destroy() {
      if (!isLive()) return;
      live = null;

      sessions.stop();
      // dispose() empties `mounted` itself via each onDisconnect.
      for (const frame of [...mounted]) frame.dispose();
    },
  };

  live = { instance, publishableKey };

  return instance;
}

// First evaluation wins, permanently: @doola/js injects this script
// unconditionally, so every published shim relies on a second evaluation
// keeping the first window.Doola (CONTRIBUTING.md). Never `=`.
window.Doola ??= { init };

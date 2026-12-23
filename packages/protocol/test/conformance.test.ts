import type {
  CustomerSession as ContractSession,
  DoolaAuthError,
  DoolaLoadError,
  DoolaOptions,
} from '@doola/js';
import { describe, expect, it } from 'vitest';

import type {
  AppMessage,
  AuthErrorPayload,
  AuthErrorType,
  CustomerSession,
  LoadErrorPayload,
  LoadErrorType,
} from '../src/messages';

/**
 * This package declares the wire vocabulary itself so it can be published with
 * no runtime dependency. That freedom is only safe while the two declarations
 * agree, and these assertions are what make disagreement a build failure rather
 * than a bug that surfaces in a partner's browser.
 *
 * They are compile-time: if a type stops matching, `tsc` fails and this file
 * never runs.
 */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const authErrorMatches: Exact<AuthErrorType, DoolaAuthError['type']> = true;
const loadErrorMatches: Exact<LoadErrorType, DoolaLoadError['type']> = true;
const sessionMatches: Exact<CustomerSession, ContractSession> = true;

// The tag alone is not the contract. These payloads reach partner code
// unchanged, so renaming `message` on either error has to fail here too.
const authPayloadMatches: Exact<AuthErrorPayload, DoolaAuthError> = true;
const loadPayloadMatches: Exact<LoadErrorPayload, DoolaLoadError> = true;

// The loader hands this payload to the partner's `onServiceOrder` field by
// field, so the wire and the callback must name the same two ids.
type ServiceOrderPayload = Extract<AppMessage, { type: 'service-checkout-request' }>['payload'];
type ServiceOrderEvent = Parameters<NonNullable<DoolaOptions['onServiceOrder']>>[0];
const serviceOrderMatches: Exact<ServiceOrderPayload, ServiceOrderEvent> = true;

// The same for `onImported`, which gets the company id alone.
type ImportedPayload = Extract<AppMessage, { type: 'imported' }>['payload'];
type ImportedEvent = Parameters<NonNullable<DoolaOptions['onImported']>>[0];
const importedMatches: Exact<ImportedPayload, ImportedEvent> = true;

/**
 * `PresentationMode` deliberately has no counterpart. The contract's
 * `Presentation.mode` is the partner's request — `fullScreen` or `auto` — while
 * the wire carries the mode the loader resolved that request to, which is
 * `inline` or `fullScreen`. Two vocabularies that share a word, not one type in
 * two places.
 */

describe('wire vocabulary', () => {
  it('agrees with the public contract', () => {
    expect([
      authErrorMatches,
      loadErrorMatches,
      sessionMatches,
      authPayloadMatches,
      loadPayloadMatches,
      serviceOrderMatches,
      importedMatches,
    ]).not.toContain(false);
  });
});

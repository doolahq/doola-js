# @doola/js

## 0.5.1

### Patch Changes

- 65e89c6: The guide and the `DoolaServicePrices` type docs now say that each amount in `pricesInCents` is a whole number of at least 1. doola refuses a price of 0 on the customer session with a 400 `E_VALIDATION_FAILED`, as it does an unknown name or currency, prices without a currency, or an amount that is not a whole number.

## 0.5.0

### Minor Changes

- 4e301fc: `loadDoola` takes an optional `onServiceOrder({ companyId, orderId })`, for taking payment when a founder adds a service on their company's dashboard after formation, such as an EIN or an Expedited EIN. It hands your page the company id and the order id, and nothing else. Your server reads the order from doola, charges for its items and confirms the payment. README step 2 shows the callback, and step 3 shows the server side: read the order right before charging, keep one payment per order id, and when a charge went through, or might have, confirm it rather than charge again.
  
  It does nothing until you turn a dashboard service on in the Partner Portal (SDK, then Services). Dashboard services start off, and the dashboard offers them only to partners that pass `onServiceOrder`. Without it, the loader behaves exactly as before. A value that is not a function throws at `loadDoola`.

## 0.4.0

### Minor Changes

- f9ac088: `create()` takes an optional `product`, `'formation'` (the default) or `'tax'`, so a partner mounts tax filing with the same package, keys and session route. `create()` with no argument is unchanged, and the formation frame URL is byte-for-byte what it was. An unknown product throws at `create()`.
  
  `onFormed` is now optional in the types. The loader checks it when a formation component is created, with the same message as before, and never for tax.
  
  `createCustomerSession` and `createSessionHandler` take an optional `scopes` (`sdk:formation`, `sdk:tax` or both). Omitted, the field is not sent and the mint body is unchanged. The helpers now forward doola's code on a 403 `E_SCOPE_NOT_ENTITLED`, and on the first mint the loader treats it as terminal: no Try again, and `onLoadError` with `invalid_request_error` alongside `onAuthError`. On a renewal it stays a retryable `renewal_failed`. Every other 403 still answers without a code.
- 438088c: `createCustomerSession` and `createSessionHandler` take an optional `servicePrices` (`currency` and `pricesInCents`) and send it on the customer session, in place of the prices set in the Partner Portal for that session. If you send prices, they are the complete price list for that customer: a service you leave out is not offered. If you send none, the portal's prices apply. A list that prices nothing counts as none, so to offer none of the priced services, turn them off in the Partner Portal. Amounts are whole numbers in the currency's ISO 4217 minor unit. Omitted, the field is not sent and the mint body is unchanged. `createSessionHandler` reads the prices once, when it is created.
  
  The helpers send the prices as they are; doola checks them and refuses a mistake with a 400 `E_VALIDATION_FAILED`. A failure now carries doola's per-field errors as `doolaFields` (each field's `code` and `message`), for your logs only: the session route never sends it to the browser.
  
  New types `DoolaServicePrices` and `DoolaPricedService` (`EinCreation`, `VariantEinExpedited`) name the prices object and the services it prices.
- 5ea434a: `createCustomerSession` and `createSessionHandler` now forward doola's code on a 400 `E_VALIDATION_FAILED`, as they do for the scope 403: the session route answers the 400 with `{ code: 'E_VALIDATION_FAILED' }`. The code only: which field doola refused stays in `failure.doolaFields`, for your server log. Every other 400 still answers without a code.
  
  On the first session the loader treats that 400 as final, like the scope 403: the frame offers no Try again, and `onLoadError` gets `invalid_request_error` alongside `onAuthError`'s `mint_failed`, with a message that names no field. A later `ready` or mount still fetches again, so keep both handlers idempotent. On a renewal it stays a retryable `renewal_failed`: while the frame holds a live token, the app keeps working until it expires. A founder who comes back after the session went stale is minted as a renewal too, so a refusal then is a retryable `renewal_failed` with no token behind it; that is unchanged here.
  
  `onLoadError` now runs even when the partner's `onAuthError` throws, for the scope 403 too; the `onAuthError` error still propagates as before.
  
  The loader is served from js.doola.com, so this reaches every route that forwards doola's code on a 400 as soon as the loader deploys, whatever its `@doola/js` version: a hand-written route that already forwards `error.code` on every error changes too. A route that forwards no code on a 400, such as one built with an older `@doola/js`, keeps the retry.

## 0.3.0

### Minor Changes

- a8ef284: `onAuthError` can now tell doola's three session 409s apart, when your session route forwards doola's error code. A 409 whose `code` is `E_EMAIL_IN_USE` is `email_in_use`, `E_RESOURCE_CONFLICT` is the new `external_id_conflict` (your `externalCustomerId` conflicts with doola's record), and `E_CUSTOMER_REVOKED` is the new `customer_revoked`. A route that forwards only the status keeps getting `email_in_use` for a first-mint 409, but the frame now shows its generic failure for it rather than telling the founder their email is taken. A 409 on renewal is no longer `email_in_use`: without a code, or with `E_EMAIL_IN_USE`, it is `renewal_failed`, as the docs always said.
  
  To get the new types, forward the code. `@doola/js/server` now answers doola's 409 with the JSON body `{ code }` (and `createCustomerSession` returns it as `code`; send it as the body). In `fetchAccessToken`, read it and reject with it:
  
  ```ts
  if (!r.ok) {
    const { code } = await r.json().catch(() => ({}));
    throw Object.assign(new Error('doola session'), { status: r.status, code });
  }
  ```
  
  If you switch on `error.type` exhaustively, add the two new cases.

### Patch Changes

- d2c9faf: `fetchAccessToken` is also called each time the founder presses **Try again** after a session fails to start, up to three times, and each failed try reaches `onAuthError`. The guide and the type docs now say so.
- 6434e35: The guide now says where your publishable key and branding live: the partner portal's **SDK** section, under **Install** and **Branding**.
- 8b345a1: The npm page is now the short version of the guide, and links to the full SDK documentation at docs.doola.com/sdk for sessions in other frameworks, payment edge cases, errors, security and the go-live checklist. It also says to replace the SDK element with a new one after you confirm payment (`element.replaceWith(doola.create())`), which is what shows the founder their company.

## 0.2.0

### Minor Changes

- 19e03a6: New `@doola/js/server` entry with `createSessionHandler` and `createCustomerSession`, which build the session route from step 1 of the guide. They pick the API host from your secret key, rewrite doola's 401 to a 502 so a signed-in customer is never sent to your login, forward only `accessToken` and `expiresIn`, and tell your logs why a session could not be minted through `onFailure`. Server only, with no dependencies, on Node 18 or later and any runtime with the web-standard `fetch`. The browser entry is unchanged.

### Patch Changes

- a582a43: The npm page now carries the full integration guide: keys and environments, the session route, mounting, the payment handoff, options, errors, Content Security Policy, browser support and lifecycle. Every TypeScript example in it is type-checked in CI.
- a3ebcee: `loadDoola()` now works on pages that enforce Trusted Types. The shim creates a `doola-js` policy that accepts only the loader URL, so allow it with `trusted-types doola-js`. Where the name is not allowed, `loadDoola()` rejects with a message naming that directive instead of the browser's `TrustedScriptURL` error. Pages without Trusted Types are unaffected.

## 0.1.2

### Patch Changes

- 61a77cb: Fix the types for CommonJS consumers. On `moduleResolution: node16` or
  `nodenext`, `import { loadDoola } from '@doola/js'` in a CommonJS project failed
  with TS1479 because `require` resolved to the ES module declarations. It now
  resolves to `dist/index.d.cts`. No runtime or API change.

## 0.1.1

### Patch Changes

- ed2d357: Correct the `onFormed` docs. A submitted company reads as
  `formationSubmissionStatus: "AWAITING_PAYMENT"` from
  `GET /v1/partner/companies/{companyId}`, and
  `POST /v1/partner/companies/{companyId}/payment-confirmed` moves it to
  `"PENDING"`. 0.1.0 named the field `status`, gave `"PENDING"` as the value
  right after submit, and described the awaiting-payment state as not shipped
  yet. A partner following it would have checked the wrong field for the wrong
  value. Documentation only: no runtime or type change.

## 0.1.0

### Minor Changes

- 865cc76: First published release of the loader shim: `loadDoola()`, the `<doola-embed>`
  mount, the `fetchAccessToken` session boundary and the `DoolaError` codes, with
  the full public contract in `src/types.d.ts`.

  `0.1.x` rather than `1.0.0` on purpose. The surface is what partners will pin
  forever once it is stable, and nothing has integrated against it yet — the
  minor series says so, and buys room to reshape it before the guarantees in
  CONTRIBUTING.md ("additive is fine, removals effectively never happen") start
  binding.

### Patch Changes

- 16f11f6: Add the `checkout-request` app → loader message: the founder asking to be
  handed back to the partner's checkout, from a waiting screen for a company
  that is still unpaid.

  It routes to the same `onFormed` with the same `{ companyId }`, so a partner
  already integrated against it needs no change. What does change is the
  guarantee: `onFormed` can now fire more than once for one company, and a
  handler that creates a fresh order per call would charge a returning founder
  twice. The contract says so on `onFormed`.

  No protocol bump. A new message type is something the other side may ignore,
  and both sides already drop what they do not recognise.

- 16f11f6: Report a frame that never loads. Until now `onLoadError` could only fire from a
  `load-error` message sent by the app, so the one failure where the app never
  runs — a 404, a `frame-src` CSP that refuses the frame, a browser extension, or
  a crash before the first post — reached the partner as nothing at all: an empty
  box on their page and silence from every handler they registered.

  The loader now raises `render_error` itself. A backstop starts at mount; the
  frame element's `load` event then brings it forward to a few seconds, and
  `ready` clears it. Whichever deadline expires first is the report, and the
  backstop is a ceiling — a late `load` cannot push it out. `load` is the arming
  signal rather than the failure signal because Chromium fires it for a 404, a CSP-refused frame and a
  connection-refused request exactly as it does for a healthy document — and
  fires `error` for none of them — so only the absence of `ready` says what the
  navigation finished as.

  Reported once per mount, and the `message` names which of the three causes it
  was: the document never loaded, it loaded but never started, or it spoke a
  protocol version this loader does not support. A late `ready` does not retract
  the error — the partner has already reacted — but does not prevent the handshake
  either, so a frame that recovers still works.

  A frame promoted to full screen on a narrow viewport is returned to its inline
  placeholder and the page scroll is released, so a failure cannot leave a founder
  on a blank fixed sheet.

- 0d66fba: Inject the loader tag with `crossorigin="anonymous"`, so an uncaught error
  inside the loader reaches a partner's `window.onerror` with a file, line and
  stack instead of the opaque "Script error.". `js.doola.com` already serves
  `Access-Control-Allow-Origin: *`, so nothing else has to change for it.

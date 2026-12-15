/**
 * @doola/js — public contract for the doola embedded SDK.
 *
 * Every exported name here is effectively permanent once partners ship
 * against it — see CONTRIBUTING.md for the contract-surface rules.
 *
 * This package contains no UI and no loader logic: it injects doola's
 * versioned loader, which mounts an iframe against the SDK origin —
 * sdk.doola.com by default — where every screen lives.
 */

/**
 * A short-lived credential for one of the partner's customers, minted by
 * the partner's server via POST /v1/partner/customer-sessions.
 */
export interface CustomerSession {
  /** The `cs_<env>_…` token. Held in memory; never persisted by the loader. */
  accessToken: string;

  /**
   * Remaining lifetime in seconds at mint time — the loader's only
   * expiry input, so its renewal timing never consults the end user's
   * device clock. Renewal mechanics live in docs/protocol.md and are
   * not part of this contract.
   */
  expiresIn: number;

  /**
   * Absolute expiry, for the partner's own server — the loader never
   * reads it, so forwarding it to the browser is optional. If forwarded,
   * it is RFC 3339 with a UTC offset or `Z` (`2026-08-31T10:00:00Z`),
   * straight from the broker response; an offset-less ISO 8601 string is
   * not valid here — JavaScript parses it as local time, a different
   * instant in every timezone.
   */
  expiresAt?: string | undefined;
}

/**
 * Supplied by the partner. Called on mount, on every renewal, and each
 * time the founder presses Try again after a failed session,
 * so it must always fetch a fresh session from the partner's own server
 * — the one place their doola API key lives.
 *
 * A function rather than a token, for the same reason Stripe Connect
 * takes `fetchClientSecret` as a function: renewal re-enters the
 * partner's backend, which re-checks its own user session. A doola
 * session can never outlive the partner login that created it.
 *
 * On failure, reject with an object exposing the HTTP `status` the
 * partner's route observed, and the `code` from its JSON body when it
 * sent one:
 * `throw Object.assign(new Error('doola session'), { status: r.status, code })`.
 * `code` is doola's `error.code`, which the route forwards as `{ code }`
 * (`@doola/js/server` does): doola answers 409 for several reasons, and
 * the code is the only thing that tells them apart. It also marks the
 * 403 `E_SCOPE_NOT_ENTITLED`, a session asking for a scope your account
 * does not hold, and the 400 `E_VALIDATION_FAILED`, a session request
 * with a field doola refused. Retrying never fixes either, so after
 * either on the first fetch the frame offers no Try again, and the
 * loader also calls `onLoadError`. A later `ready` or a new mount still
 * fetches again, so both handlers must stay idempotent. A 400 without
 * the code stays retryable.
 * The route itself must never flatten a failure to 200, and must never
 * forward doola's own 401: that status means the partner's key or
 * tenant, not the customer's session, and the loader reads any 401 as
 * `partner_session_expired` — forwarding it would loop an
 * already-logged-in customer through the partner's login. The route
 * rewrites it to a 5xx (the README route uses 502) so it lands in the
 * transient bucket. Every other status passes through — the route's own
 * 401 and doola's 409 are the customer-addressed ones — so statuses
 * doola adds later reach the loader without partner code changes. The
 * loader maps the status to a {@link DoolaAuthError}; each case's
 * meaning is documented there, and the mapping itself is loader policy
 * (docs/protocol.md).
 */
export type FetchAccessToken = () => Promise<CustomerSession>;

/**
 * Raised when a session cannot be established or renewed.
 *
 * `partner_session_expired` is the case the partner MUST handle: their
 * own user's session died, their token route returned 401, and retrying
 * cannot succeed — doola cannot log a user back in to someone else's
 * product. The expected response is redirecting the user to the
 * partner's own login.
 *
 * The three 409 cases below are terminal too, and retrying them never
 * succeeds. doola answers 409 for each, so they are told apart by the
 * rejection's `code` (see {@link FetchAccessToken}).
 *
 * - `email_in_use`: the email the route sent cannot be this customer's
 *   (`E_EMAIL_IN_USE`): it belongs to a doola account outside the
 *   partner's tenant, to a non-customer login such as a partner-portal
 *   user, or to another account it would be renamed onto. Also any
 *   first-mint 409 whose rejection carries no `code`, from a route that
 *   forwards only the status; the frame then shows its generic failure,
 *   since the email may not be the cause. First mint only: on renewal a
 *   409 with this code or none is `renewal_failed`. The expected response
 *   is a support path or a different email.
 * - `external_id_conflict`: doola could not bind the customer to what the
 *   route sent (`E_RESOURCE_CONFLICT`). Usually the `externalCustomerId`:
 *   the customer is bound to a different one, or this one is bound to
 *   another customer. Also a customer from before doola's accounts were
 *   unified, which cannot take a new email. Not the customer's to fix:
 *   check the mapping, or ask doola support.
 * - `customer_revoked`: doola deactivated this customer
 *   (`E_CUSTOMER_REVOKED`). The expected response is a support path.
 *
 * Everything else is `mint_failed` on the first fetch and
 * `renewal_failed` after a session existed: a network error, a malformed
 * session, a 5xx (including the route's 502 for doola's 401), any other
 * status, and a 409 with a `code` not listed above. After `renewal_failed`
 * the frame keeps working until the current token expires.
 */
export interface DoolaAuthError {
  type:
    | 'partner_session_expired'
    | 'email_in_use'
    | 'external_id_conflict'
    | 'customer_revoked'
    | 'mint_failed'
    | 'renewal_failed';
  message: string;
}

/** Errors surfaced while a component is loading or running. */
export interface DoolaLoadError {
  type:
    | 'api_connection_error'
    | 'authentication_error'
    | 'invalid_request_error'
    | 'render_error'
    | 'api_error';
  message: string;
}

/**
 * How the frame presents on constrained viewports.
 *
 * `fullScreen` promotes the iframe to a fixed full-viewport overlay so
 * the frame owns the whole scroll context — the mitigation for the iOS
 * keyboard covering focused inputs inside a scrolled iframe. `auto`
 * (the default) applies that promotion on narrow viewports on its own;
 * the threshold is loader policy, not a partner option, because the
 * failure it prevents is a property of the device and invisible in the
 * partner's own testing. There is deliberately no way to opt out of
 * the keyboard fix — only to force the overlay for layouts that want
 * it everywhere.
 */
export interface Presentation {
  mode?: 'fullScreen' | 'auto' | undefined;
}

/**
 * Options accepted by {@link loadDoola}. Passed once, at init. A repeat
 * `loadDoola` call with the same `publishableKey` resolves to the live
 * instance, ignoring the options it carries; a different key rejects
 * until `destroy()`.
 */
export interface DoolaOptions {
  /**
   * The partner's publishable key (`pk_test_…` or `pk_live_…`).
   * Public by design: it identifies the partner and selects branding,
   * nothing else. The key prefix also selects the environment — the API
   * host and the SDK origin together: test keys talk to the test stack
   * and load the app from `https://sdk.test.doola.com`, live keys to
   * production and `https://sdk.doola.com`.
   */
  publishableKey: string;

  fetchAccessToken: FetchAccessToken;

  /**
   * MUST be handled — see {@link DoolaAuthError} for each case and the
   * expected response. Fires on every failed fetch, not once per
   * incident — retries, frame-initiated renewals, and later mounts all
   * fetch again. Handlers must be idempotent: a redirect to your login
   * must tolerate being triggered more than once.
   */
  onAuthError: (error: DoolaAuthError) => void;

  /**
   * The payment handoff, for the formation product. Required to create a
   * formation component, and `create()` throws without it; a partner that
   * mounts only tax can leave it out.
   *
   * Fires when the customer completes the wizard
   * and the draft formation is submitted. The company then reads as
   * `formationSubmissionStatus: "AWAITING_PAYMENT"` from
   * GET /v1/partner/companies/{companyId} — nothing is filed and nothing
   * is spent until the partner's server confirms payment with
   * POST /v1/partner/companies/{companyId}/payment-confirmed, which moves
   * it to `"PENDING"` and starts the formation.
   *
   * Carries ONLY the company id. Deliberately no amount, state, or
   * add-on selection: anything delivered into the partner page's
   * JavaScript can be edited in DevTools before checkout reads it. The
   * partner's server derives what is owed from
   * GET /v1/partner/companies/{companyId}.
   *
   * May fire more than once for the same company, and handlers must be
   * idempotent. Besides the submit, the founder can ask to be sent back to
   * checkout from a waiting screen — an unpaid formation they left and came
   * back to — and that arrives here, with the same id. Treat it as "start
   * checkout for this company", not as "a new company exists": creating a
   * fresh order per call would charge a returning founder twice.
   */
  onFormed?: ((event: { companyId: string }) => void) | undefined;

  /**
   * The payment handoff for a service the founder adds on their company's
   * dashboard, such as an EIN. Optional: without it the dashboard offers no
   * services, so no founder is left with an order nobody can take payment
   * for.
   *
   * Fires when the founder clicks Add. doola has then created a service
   * order awaiting payment. Nothing starts until the partner's server
   * confirms payment with
   * POST /v1/partner/companies/{companyId}/service-orders/{orderId}/payment-confirmed.
   *
   * Carries ONLY the two ids, for the reason `onFormed` carries only one.
   * The partner's server reads the order with
   * GET /v1/partner/companies/{companyId}/service-orders/{orderId} right
   * before charging, charges the sum of the prices of its `items`, and
   * never starts a charge on an order that is not `AWAITING_PAYMENT`.
   *
   * May fire more than once for the same order, and handlers must be
   * idempotent: the founder can click Resume on an order awaiting payment,
   * and a second tab can do the same. Charge once per `orderId`: keep one
   * payment record per order id and an idempotency key per charge attempt.
   * A charge that went through, or might have, is looked up at the payment
   * provider and confirmed, never charged again: doola honours a confirmed
   * payment even when the order was cancelled or expired meanwhile.
   */
  onServiceOrder?: ((event: { companyId: string; orderId: string }) => void) | undefined;

  /**
   * The payment handoff for a company the founder already has and adds
   * inside the SDK, in place of forming a new one. Optional: without it the
   * SDK never offers to add an existing company, so no founder is left with
   * one nobody can take payment for.
   *
   * Fires when the founder submits the company's details and documents.
   * doola reviews the company once the partner's server confirms payment
   * with POST /v1/partner/companies/{companyId}/payment-confirmed, the
   * endpoint that confirms a formation's payment.
   *
   * Its own handler, never `onFormed`: the partner prices adding a company
   * apart from forming one.
   *
   * Carries ONLY the company id, for the reason `onFormed` does. The
   * partner's server reads the company with
   * GET /v1/partner/companies/{companyId} and decides what is owed.
   *
   * May fire more than once for the same company, and handlers must be
   * idempotent: the founder can click Continue to payment while the payment
   * is pending, and a second tab can do the same. Treat it as "start checkout
   * for this company" and charge once per `companyId`.
   */
  onImported?: ((event: { companyId: string }) => void) | undefined;

  /** Fired the first time any UI (including a loading state) is visible inside the frame. */
  onLoaderStart?: (() => void) | undefined;

  /**
   * Fired when the component fails to load. May fire more than once;
   * handlers must be idempotent.
   */
  onLoadError?: ((error: DoolaLoadError) => void) | undefined;

  /**
   * Where the embedded app is served from, for partners serving the SDK
   * from their own domain via CNAME. Overrides exactly the SDK-origin
   * half of the environment and nothing else — the API host still
   * follows the key. The loader also uses this value as its postMessage
   * origin check, both directions — it is a trust anchor: the session
   * token is posted to this origin. It MUST be a constant in your code,
   * never derived from a URL parameter, form input, or anything else a
   * user can influence.
   */
  origin?: string | undefined;

  presentation?: Presentation | undefined;

  /**
   * BCP 47 tag. v1 supports `en` only; the option exists so adding locales
   * is not a breaking change. Branding itself is not an option here — it
   * is configured once in the partner portal and served inside the frame,
   * so every page embedding a partner renders that partner the same way.
   */
  locale?: string | undefined;
}

/**
 * The mounted handle. The returned element is a standard custom
 * element: append it to the DOM to mount, remove it to unmount.
 * It behaves as a block element — 100% of the parent's width, height
 * driven by content via the loader's resize negotiation.
 *
 * Deliberately an interface, not a type alias: methods on the handle can
 * be added additively in later minors without renaming the public type.
 */
export interface DoolaComponent extends HTMLElement {}

/**
 * Options for {@link Doola.create}.
 *
 * Deliberately an interface, so options can be added in later minors.
 */
export interface DoolaCreateOptions {
  /**
   * What the component shows. `formation` (the default) is the company
   * formation wizard; `tax` is the tax filing flow, which first collects the
   * company's information when doola does not have it yet. Any other value
   * throws.
   *
   * The customer session must carry the product's scope: `sdk:formation`
   * or `sdk:tax`, which your server lists when it mints the session. A
   * component whose product the session lacks shows an error and reports
   * `onLoadError` with `invalid_request_error`. One session serves every
   * component of an instance, so a page that mounts both products mints
   * both scopes.
   */
  product?: 'formation' | 'tax' | undefined;
}

/** The initialized SDK instance. */
export interface Doola {
  /**
   * Returns the embedded-app element for one product, formation when
   * `options` names none. The partner chooses the product, not the screen:
   * on every mount the app resolves the session's customer and routes.
   * For formation, no company yet lands on the wizard; an existing company
   * lands on that company's view, whose state decides the screen — right
   * after checkout that is the waiting state, until the partner's payment
   * confirmation reaches doola.
   *
   * Throws for a product it does not know, and for a formation component
   * when `loadDoola` was given no `onFormed`.
   */
  create(options?: DoolaCreateOptions): DoolaComponent;

  /**
   * Runtime updates. Only `locale` can change after init. Merge
   * semantics, per key: a key absent from the call keeps its current
   * value; a key present with the value `undefined` clears it back to the
   * default. The `| undefined` on the option is contract-bearing for
   * exactly this reason, not style.
   */
  update(options: Pick<DoolaOptions, 'locale'>): void;

  /**
   * Tears down every component and the session. Call on the partner
   * app's logout, never on ordinary unmount or navigation. The instance
   * is dead afterwards: `create()` and `update()` on it throw. To embed
   * again on the same page (an SPA logout → login), call
   * {@link loadDoola} again — it returns a fresh instance without
   * re-injecting the script.
   */
  destroy(): void;
}

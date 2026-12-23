# @doola/js

[![npm](https://img.shields.io/npm/v/@doola/js)](https://www.npmjs.com/package/@doola/js)
[![CI](https://github.com/doolahq/doola-js/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/doolahq/doola-js/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/doolahq/doola-js/badge)](https://scorecard.dev/viewer/?uri=github.com/doolahq/doola-js)
[![license](https://img.shields.io/npm/l/@doola/js)](https://github.com/doolahq/doola-js/blob/main/LICENSE)

Embed [doola](https://www.doola.com) US company formation in your product. Your customer forms
an LLC or C Corp, with the state filing, EIN, registered agent and documents, inside your app and
under your brand.

This package is small on purpose (under 1 KB gzipped) and contains no UI. It loads doola's
versioned loader from `js.doola.com`, which mounts an iframe served from `sdk.doola.com`. Every
screen, field and validation lives inside that iframe:

- **Sensitive data never touches your code.** SSNs, ITINs and signatures are typed into doola's
  origin and sent to doola's API. They never appear in your JavaScript, your error tracker, your
  session replay or your logs.
- **You never redeploy for our changes.** State requirements, IRS forms and UI improvements ship
  inside the iframe. This package pins the shape of the call, never the behavior behind it.

**Full documentation: [docs.doola.com/sdk](https://docs.doola.com/sdk/overview).** This page is
the short version: install, the three steps, and where to read more.

## How it fits together

1. **Your server** mints a short-lived session for the signed-in customer, using your secret key.
2. **Your page** calls `loadDoola()` and appends the element it creates. The customer completes
   the formation wizard inside the iframe.
3. **On submit** you get `onFormed({ companyId })`. You take payment in your own checkout, and your
   server confirms it to doola. Nothing is filed and nothing is spent until you do.

## Before you start

You need two keys. The publishable key selects the environment for the browser, and the secret
key does the same on your server.

| Key         | Prefix                   | Where it lives                                  | How to get it                                                                                                                      |
| ----------- | ------------------------ | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Publishable | `pk_test_` or `pk_live_` | Your frontend. Public by design.                | [Partner portal](https://partners-portal.doola.com), under **SDK**, then **Install**. It identifies you and selects your branding. |
| Secret      | `dk_test_` or `dk_live_` | Your server only. Never in a browser or bundle. | [Partner portal](https://partners-portal.doola.com), under **Settings**, then **API Keys**.                                        |

Test and live are separate stacks with separate data. Use a matching pair:

| Environment | Keys                   | Partner API                  | Embedded app                 |
| ----------- | ---------------------- | ---------------------------- | ---------------------------- |
| Test        | `pk_test_`, `dk_test_` | `https://api.test.doola.com` | `https://sdk.test.doola.com` |
| Live        | `pk_live_`, `dk_live_` | `https://api.doola.com`      | `https://sdk.doola.com`      |

## Install

```bash
npm install @doola/js
```

TypeScript types are included. The package is ESM and CommonJS, with two entry points: `@doola/js`
runs in the browser only, and `@doola/js/server` runs on your server, on Node 18 or later or any
runtime with the web-standard `fetch`.

## 1. Mint a session on your server

Your server is the only place your secret key lives. Add one authenticated route that
[creates a customer session](https://docs.doola.com/api/api-reference/customer-sessions/create-a-customer-session)
for the signed-in customer. It needs no database. `createSessionHandler` builds the route: it
takes the web-standard `Request` and returns a `Response`. That makes it a Next.js route handler
as written, and a one-line wrapper in Remix (`action`), Hono, Bun, Deno and Cloudflare Workers,
where `process.env` needs the `nodejs_compat` flag.

<!-- example: session-route -->

```ts
// POST /doola-session
import { createSessionHandler } from '@doola/js/server';

export const POST = createSessionHandler({
  // Your dk_ secret key. Its prefix selects the API host. A missing key is refused per
  // request, so `next build` passes without it, and a pk_ key throws here.
  apiKey: process.env.DOOLA_API_KEY,

  // Return null when nobody is signed in. The route answers 401, and the loader reports
  // partner_session_expired.
  getCustomer: async (request) => {
    const user = await getSignedInUser(request); // your own auth
    // externalCustomerId is optional but recommended: it is matched before the email, so a
    // customer who changes their email with you stays the same doola customer.
    return user ? { email: user.email, externalCustomerId: user.id } : null;
  },

  // The browser gets the status, plus doola's error code when doola refused the customer, the
  // session's scopes or a field your server sent.
  // This says why, for your logs: a revoked key, an outage, or a field doola rejected.
  onFailure: (failure) => console.error('doola session failed', failure),
});
```

The token acts as that one customer and expires in minutes. The loader calls your route again to
renew it, so a doola session never outlives your own login. Protect the route like any other
authenticated `POST`, including your CSRF protection.

**Prices, optional.** The SDK shows your prices next to the services it offers, and you charge for
them on your own page. Set them in the Partner Portal, and your code changes nothing. Or send them
from your server with `servicePrices`, in place of the portal's for that session.

> **If you send prices, they are the complete price list for that customer. If you send none, the
> portal's prices apply. A service you leave out of the prices you send is not offered to that
> customer.**

A list that prices nothing counts as none, so the portal's prices apply: there is no way to offer
none of the priced services through `servicePrices`. To offer none, turn them off in the Partner
Portal.

<!-- example: session-prices -->

```ts
import { createSessionHandler } from '@doola/js/server';

export const POST = createSessionHandler({
  apiKey: process.env.DOOLA_API_KEY,
  getCustomer: async (request) => {
    const user = await getSignedInUser(request);
    return user ? { email: user.email, externalCustomerId: user.id } : null;
  },
  // Optional. Read once, when the route is created, and sent for every customer.
  servicePrices: {
    currency: 'MXN', // ISO 4217 code of the prices below
    // Whole amounts in the currency's ISO 4217 minor unit: 99900 is MXN 999.00.
    pricesInCents: { EinCreation: 99900, VariantEinExpedited: 149900 },
  },
});
```

`createSessionHandler` sends the same prices for every customer, which suits one price list kept in
your code. For prices per customer, or prices that change while the route runs, call
`createCustomerSession({ apiKey, customer, servicePrices })` in your own route and choose them per
request. `EinCreation` is an EIN on its own, `VariantEinExpedited` the extra on top of a Standard
EIN, and `RegisteredAgentTransfer` doola becoming the registered agent of a company formed elsewhere,
sold on the dashboard only. `currency` applies to these prices only, and each amount is a whole number in the currency's
ISO 4217 minor unit: 2 decimals for USD, none for CLP, 3 for KWD.

The helpers send the prices as they are, and doola checks them: an unknown name or currency, prices
without a currency, or an amount below 1 or not a whole number, is refused with a 400
`E_VALIDATION_FAILED`. Then every mint of that route fails: `onFailure` gets the 400, with
`doolaFields` naming the refused field, and the founder sees the session error without Try again,
since retrying cannot fix it. `onLoadError` gets `invalid_request_error`. Check your prices in test
mode first.

Express, Fastify and other languages: [Create sessions](https://docs.doola.com/sdk/sessions).

## 2. Mount in the browser

```ts
import { loadDoola } from '@doola/js';

const doola = await loadDoola({
  publishableKey: 'pk_live_…',

  // Called on mount, on every renewal and on Try again. Always fetch a fresh session.
  fetchAccessToken: async () => {
    const r = await fetch('/doola-session', { method: 'POST' });
    if (!r.ok) {
      // Reject with the status and doola's error code: the loader maps them to error types.
      const { code } = await r.json().catch(() => ({}));
      throw Object.assign(new Error('doola session'), { status: r.status, code });
    }
    return r.json();
  },

  // Can fire more than once, so keep it idempotent.
  onAuthError: (error) => {
    if (error.type === 'partner_session_expired') location.assign('/login');
    if (error.type === 'email_in_use' || error.type === 'customer_revoked') showSupportMessage();
    // Your mapping between users and externalCustomerId, not the customer's to fix.
    if (error.type === 'external_id_conflict') console.error('doola session conflict', error);
  },

  // The customer submitted the wizard. Start your checkout for this company.
  // Optional in the types, but required for formation: create() throws without it.
  onFormed: ({ companyId }) => startCheckout(companyId),

  // The customer added a service on their company's dashboard, such as an EIN. Start your
  // checkout for this order. Optional: without it the dashboard offers no services to add.
  // Fires again for the same order on Resume, so keep it idempotent.
  onServiceOrder: ({ companyId, orderId }) => startServiceCheckout(companyId, orderId),

  // The customer added a company they already have, in place of forming one. Start your
  // checkout for it. Optional: without it the SDK never offers to add an existing company.
  // Fires again for the same company on Continue to payment, so keep it idempotent.
  onImported: ({ companyId }) => startImportCheckout(companyId),
});

// Mount into an element on your page: <div id="doola"></div>
const element = doola.create();
document.getElementById('doola')!.append(element);
```

`create()` with no arguments mounts formation. The app decides what to show from the customer's
state: the wizard for a new customer, their company once one exists. When you pass `onImported`,
a customer with no company first chooses between forming one and adding one they already have.
For tax, see [Add tax filing](#add-tax-filing).

Keep one instance per page: options are fixed by the first `loadDoola()` call. Frameworks,
sign-out and the full-screen mode on phones: [Embed the SDK](https://docs.doola.com/sdk/embed).

## 3. Take payment, then confirm it

`onFormed` hands you a company id and nothing else, on purpose. Anything delivered into your
page's JavaScript can be edited in DevTools, so your server works out what is owed. When your
checkout starts:

1. **Look the company up** with your secret key, using
   [Get a company](https://docs.doola.com/api/api-reference/companies/get-a-company). Charge only
   while its `formationSubmissionStatus` is `AWAITING_PAYMENT`.
2. **Check it belongs to the signed-in customer.** Pass the company's `doolaCustomerId` to
   [Get a customer](https://docs.doola.com/api/api-reference/customers/get-a-customer) and compare
   the `email`.
3. **Price it on your server** from the company's `state`, `entityType` and attached `services`,
   plus the state fee from
   [List state filing fees](https://docs.doola.com/api/api-reference/reference-data/list-state-filing-fees).
   Never read a price from the browser. Charge services at the prices the session showed: yours when
   you sent `servicePrices`, otherwise the ones set in the Partner Portal.
4. **Charge, then confirm** with
   [Confirm payment](https://docs.doola.com/api/api-reference/companies/confirm-payment-for-a-draft-formation).
   Nothing is filed until you do:

<!-- example: confirm-payment -->

```ts
// On your server, after the charge succeeds.
const DOOLA_API = 'https://api.doola.com'; // https://api.test.doola.com with a dk_test_ key

function doolaKey(): string {
  const key = process.env.DOOLA_API_KEY; // your dk_ secret key
  if (!key) throw new Error('DOOLA_API_KEY is not set');

  return key;
}

async function confirmPayment(companyId: string, paymentReference: string): Promise<void> {
  const path = `/v1/partner/companies/${encodeURIComponent(companyId)}/payment-confirmed`;

  const r = await fetch(`${DOOLA_API}${path}`, {
    method: 'POST',
    headers: { authorization: doolaKey(), 'content-type': 'application/json' },
    // Your own reference (a payment intent id, an order id). Logged, never verified.
    body: JSON.stringify({ partnerReference: paymentReference }),
  });

  // Idempotent, so a failed call is safe to retry.
  if (!r.ok) throw new Error(`doola payment-confirmed failed with ${r.status}`);
}
```

`onFormed` can fire again for the same company, for example when a founder comes back to an unpaid
formation and asks to pay. Key your orders by `companyId` so you never charge twice.

After you confirm, replace the element you mounted in step 2: `element.replaceWith(doola.create())`.
Its payment screen does not watch for your confirmation, so only a new element shows the founder
their company. Each `create()` is a separate iframe, so never append a second one beside the old.
From then on, the Partner API's [webhooks](https://docs.doola.com/api/webhooks) tell you how the
formation is going.

**A company the founder already has.** `onImported` fires when the founder submits the details
and documents of a company they already have. It hands you the company id and nothing else, for
the same reason. It is its own callback, never `onFormed`, because you price adding a company
apart from forming one. doola reviews the company once your server confirms payment. When your
checkout for it starts:

1. **Look the company up and check it belongs to the signed-in customer**, as for the formation
   above. Charge only while its `importStatus` is `AWAITING_PAYMENT` and its
   `formationSubmissionStatus` is not `CANCELLED`. A company doola removed keeps
   `importStatus: AWAITING_PAYMENT`, and only `formationSubmissionStatus` turns `CANCELLED`. Do
   not use the formation's check either: `formationSubmissionStatus` reads `COMPLETED` on a company
   the founder added.
2. **Charge your own price for adding a company, once per company id.** `onImported` fires again
   for the same company when the founder clicks Continue to payment, and a second tab can reach
   your checkout too. Key your orders by `companyId`, as for a formation.
3. **Confirm after the charge succeeds**, with the same
   [Confirm payment](https://docs.doola.com/api/api-reference/companies/confirm-payment-for-a-draft-formation)
   call as a formation: `confirmPayment(companyId, paymentReference)` above. A repeat changes
   nothing, so a failed call is safe to retry. doola also accepts a confirmation sent before the
   founder submits: the company then goes straight to review once submitted.

After you confirm, replace the element as you do after a formation. The Partner API's
[webhooks](https://docs.doola.com/api/webhooks) then tell you how the review ends.

**Services added on the dashboard.** `onServiceOrder` hands you a company id and an order id and
nothing else, for the same reason. doola has created a service order awaiting payment, and nothing
starts until your server confirms it. When your checkout for it starts:

1. **Read the order on your server, right before you charge.** Never start a charge on an order
   that is not `AWAITING_PAYMENT`. One that reads `CANCELLED` was cancelled by the founder, expired,
   or can no longer be delivered by doola.
2. **Check the company belongs to the signed-in customer**, as for the formation above.
3. **Charge the sum of the prices of its `items`**, at the prices the session showed. `items` is
   `EinCreation` (an EIN), `EinCreation` and `VariantEinExpedited` (an Expedited EIN), or
   `VariantEinExpedited` alone (an upgrade of a Standard EIN), or `RegisteredAgentTransfer` (doola
   becoming the registered agent of a company formed elsewhere). Never read an item or a price from
   the browser.
4. **Charge once per order id.** `onServiceOrder` fires again for the same order when the founder
   clicks Resume, and a second tab can reach your checkout too. Keep one payment record per order
   id in your own store, and give each charge attempt its own idempotency key, as
   [Take payment](https://docs.doola.com/sdk/payments) shows for the formation.
5. **Confirm after the charge succeeds.** If a charge went through, or might have, and the order is
   not `CONFIRMED`, look the charge up at your payment provider and confirm it. Never charge again.
   doola honours a confirmed payment even when the order was cancelled or expired meanwhile. A 400,
   409 or 422 on confirm means doola can no longer deliver the service: refund the founder. Don't
   wait for the founder to come back: check on a schedule, and when `company_service_order_cancelled`
   arrives for an order you charged.
6. **Cancel an order you will not take payment for**, so the founder's dashboard stops showing it
   as awaiting payment.

<!-- example: service-order after confirm-payment -->

```ts
import type { DoolaPricedService } from '@doola/js/server';

type ServiceOrder = {
  orderId: string;
  doolaCompanyId: string;
  items: DoolaPricedService[];
  status: 'AWAITING_PAYMENT' | 'CONFIRMED' | 'CANCELLED';
};

function orderPath(companyId: string, orderId: string): string {
  const company = encodeURIComponent(companyId);
  return `/v1/partner/companies/${company}/service-orders/${encodeURIComponent(orderId)}`;
}

// On your server, after point 2's check, right before you charge. Start a charge only while it
// reads AWAITING_PAYMENT.
async function readServiceOrder(companyId: string, orderId: string): Promise<ServiceOrder> {
  const r = await fetch(`${DOOLA_API}${orderPath(companyId, orderId)}`, {
    headers: { authorization: doolaKey() },
  });
  if (!r.ok) throw new Error(`doola service order read failed with ${r.status}`);

  return (await r.json()).payload;
}

async function doolaPost(path: string, body?: object): Promise<void> {
  const r = await fetch(`${DOOLA_API}${path}`, {
    method: 'POST',
    headers: { authorization: doolaKey(), 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });

  // The caller reads the status: point 5 says what it means on confirm.
  if (!r.ok) throw Object.assign(new Error(`doola ${path} failed`), { status: r.status });
}

// On your server, after the charge succeeds. A repeat changes nothing, so it is safe to retry.
async function confirmServiceOrder(
  companyId: string,
  orderId: string,
  paymentReference: string,
): Promise<void> {
  await doolaPost(`${orderPath(companyId, orderId)}/payment-confirmed`, {
    partnerReference: paymentReference,
  });
}

// On your server, when you will not take payment for the order.
async function cancelServiceOrder(companyId: string, orderId: string): Promise<void> {
  await doolaPost(`${orderPath(companyId, orderId)}/cancel`);
}
```

Confirming also cancels any other order of that company for the same service. A confirmed order
cannot be cancelled.

Edge cases, refunds and reconciliation: [Take payment](https://docs.doola.com/sdk/payments).

## Add tax filing

Tax uses the same package, the same keys and the same session route. Pass the product when you
create the element:

```ts
import { loadDoola } from '@doola/js';

const doola = await loadDoola({
  publishableKey: 'pk_live_…',
  fetchAccessToken: async () => {
    const r = await fetch('/doola-session', { method: 'POST' });
    if (!r.ok) {
      const { code } = await r.json().catch(() => ({}));
      throw Object.assign(new Error('doola session'), { status: r.status, code });
    }
    return r.json();
  },
  onAuthError: (error) => {
    if (error.type === 'partner_session_expired') location.assign('/login');
  },
  // A formation component needs onFormed; create() throws without it. Tax has no checkout.
  onLoadError: (error) => console.error('doola', error),
});

// Collects the company's information first when doola does not have it yet.
document.getElementById('doola')!.append(doola.create({ product: 'tax' }));
```

Each product needs its scope on the session, which your server lists when it mints:
`sdk:formation` for `create()` and `sdk:tax` for `create({ product: 'tax' })`. Without `scopes` the
session is formation only. One session serves every element of a `loadDoola()` instance, so list
every product your page mounts, every time: a session minted with `sdk:tax` alone makes a formation
element refuse to load.

<!-- example: tax-session-route -->

```ts
import { createSessionHandler } from '@doola/js/server';

export const POST = createSessionHandler({
  apiKey: process.env.DOOLA_API_KEY,
  getCustomer: async (request) => {
    const user = await getSignedInUser(request);
    return user ? { email: user.email, externalCustomerId: user.id } : null;
  },
  // Set once, for every request. Mount only tax? Pass ['sdk:tax'].
  scopes: ['sdk:formation', 'sdk:tax'],
});
```

`createSessionHandler` sends the same `scopes` for every customer. If you offer tax to only some of
your customers, call `createCustomerSession({ apiKey, customer, scopes })` in your own route instead
and choose the scopes per request.

Two failures are configuration, never the customer's to fix:

- **Your account does not have tax yet.** doola refuses a mint that asks for `sdk:tax` with a 403
  and the code `E_SCOPE_NOT_ENTITLED`, which the session route forwards. `onAuthError` gets
  `mint_failed`, the element shows an error without Try again, and `onLoadError` gets
  `invalid_request_error`. Ask doola to enable tax, or stop minting `sdk:tax`. The refusal fails
  the whole session, so formation elements on the page stop loading too: add `sdk:tax` only once
  doola confirms tax is enabled for your account.
- **The session lacks the element's scope.** The element shows an error and `onLoadError` gets
  `invalid_request_error`, saying which scope the session needs. Mint every product you mount.

## Documentation

| Read                                                            | For                                                      |
| --------------------------------------------------------------- | -------------------------------------------------------- |
| [Quickstart](https://docs.doola.com/sdk/quickstart)             | A working embed and a test payment in about 15 minutes   |
| [How it works](https://docs.doola.com/sdk/how-it-works)         | Keys, sessions and the formation lifecycle               |
| [Take payment](https://docs.doola.com/sdk/payments)             | Your checkout, the confirmation call and every edge case |
| [Client reference](https://docs.doola.com/sdk/reference/client) | Every option, method and callback                        |
| [Server reference](https://docs.doola.com/sdk/reference/server) | `@doola/js/server` and the Partner API endpoints you use |
| [Errors](https://docs.doola.com/sdk/reference/errors)           | `onAuthError`, `onLoadError` and what to do about each   |
| [Security and data](https://docs.doola.com/sdk/security)        | Content Security Policy, Trusted Types and data flows    |
| [Testing](https://docs.doola.com/sdk/testing)                   | The test environment and the sandbox playground          |
| [Go-live checklist](https://docs.doola.com/sdk/go-live)         | Everything to check before live keys                     |
| [Partner API](https://docs.doola.com/api/introduction)          | Webhooks, documents and required actions after payment   |

## Versioning

`@doola/js` follows semver, and the
[changelog](https://github.com/doolahq/doola-js/blob/main/packages/js/CHANGELOG.md) lists every
release. The loader at `js.doola.com/v1` updates in place and stays compatible with every
`@doola/js` release in that major, so fixes reach your site without an upgrade or a deploy.

## Support and security

- Questions: [engineering@doola.com](mailto:engineering@doola.com), or see
  [SUPPORT.md](https://github.com/doolahq/doola-js/blob/main/SUPPORT.md).
- Report vulnerabilities privately, as described in
  [SECURITY.md](https://github.com/doolahq/doola-js/blob/main/SECURITY.md). Never in a public
  issue.

## License

[MIT](https://github.com/doolahq/doola-js/blob/main/LICENSE)

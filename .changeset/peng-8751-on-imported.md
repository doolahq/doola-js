---
'@doola/js': minor
---

`loadDoola` takes an optional `onImported({ companyId })`, for taking payment when a founder adds a company they already have, in place of forming a new one. It hands your page the company id and nothing else, when the founder submits the company's details and documents. Your server charges your own price for it and confirms the payment on the endpoint that confirms a formation's payment, `POST /v1/partner/companies/{companyId}/payment-confirmed`. doola reviews the company once you confirm. README step 2 shows the callback, and step 3 the server side.

It can fire more than once for the same company, for example when the founder clicks Continue to payment, so charge once per company id. It is never sent to `onFormed`, whose checkout charges for a formation, and `onFormed` stays required for a formation component.

The SDK offers to add an existing company only to partners that pass `onImported`. Without it, the loader behaves exactly as before. A value that is not a function throws at `loadDoola`.

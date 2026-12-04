---
'@doola/js': minor
---

`loadDoola` takes an optional `onServiceOrder({ companyId, orderId })`, for taking payment when a founder adds a service on their company's dashboard after formation, such as an EIN or an Expedited EIN. It hands your page the company id and the order id, and nothing else. Your server reads the order from doola, charges for its items and confirms the payment. README step 2 shows the callback, and step 3 shows the server side: read the order right before charging, keep one payment per order id, and when a charge went through, or might have, confirm it rather than charge again.

It does nothing until you turn a dashboard service on in the Partner Portal (SDK, then Services). Dashboard services start off, and the dashboard offers them only to partners that pass `onServiceOrder`. Without it, the loader behaves exactly as before. A value that is not a function throws at `loadDoola`.

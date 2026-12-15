---
'@doola/sdk-protocol': minor
---

A new app-to-loader message, `imported` (`{ companyId }`), and an optional `imports` boolean on `init`.

The app sends `imported` when a founder submits a company they already have, and again from Continue to payment while the payment is pending. The loader hands the company id, and nothing else, to the partner's optional `onImported`. It never sends it to `onFormed`, and drops it when the partner registered no `onImported`.

`imports` follows the rules of `serviceOrders`: the loader sends it only as `true`, when the partner registered `onImported`, and leaves it out otherwise. The app reads anything but `true` as not registered, which is also what every loader older than the field says, and then never offers to add an existing company. No protocol bump: a peer that does not know the field ignores it, and one that does not know the message drops it.

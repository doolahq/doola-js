---
'@doola/js': patch
---

Docs only. The README and the `DoolaServicePrices` types say what doola refuses on the customer session: an unknown name or currency, prices without a currency, or an amount below 1 or not a whole number. A price of 0 is refused with a 400 `E_VALIDATION_FAILED`, so each amount in `pricesInCents` is a whole number of at least 1. No code changes.

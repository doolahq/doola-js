---
'@doola/js': patch
---

The guide and the `DoolaServicePrices` type docs now say that each amount in `pricesInCents` is a whole number of at least 1. doola refuses a price of 0 on the customer session with a 400 `E_VALIDATION_FAILED`, as it does an unknown name or currency, prices without a currency, or an amount that is not a whole number.

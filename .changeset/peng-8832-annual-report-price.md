---
'@doola/js': minor
---

`DoolaPricedService` gains `AnnualReport`, the price of the state annual report doola files for a company, one price for adding it to the formation and for ordering it on the dashboard. Once the annual report is released, you can send it in `servicePrices`, and a dashboard order's `items` can be `["AnnualReport"]`. Until then doola refuses the name in `servicePrices` with a 400 `E_VALIDATION_FAILED`, like any unknown name. When a founder adds the annual report to a formation, the company's `addOns` is `["AnnualReport"]`, so your server charges it with the formation. README step 1 names the price and step 3 shows where to charge it. The annual report starts off: turn it on in the Partner Portal (SDK, then Services), for the formation flow, the dashboard or both. A price alone does not offer it.

If you send prices without `AnnualReport`, that customer is not offered it, as for any service left out. If you do not price it, your session route does not change, and nothing in the package changes at runtime. TypeScript code that must handle every `DoolaPricedService`, such as an exhaustive `switch` or a `Record<DoolaPricedService, number>`, needs a case or key for it.

---
'@doola/js': minor
---

`DoolaPricedService` gains `AnnualReport`, the price of the state annual report doola files for a company, one price for adding it to the formation and for ordering it on the dashboard. You can now send it in `servicePrices`, and a dashboard order's `items` can be `["AnnualReport"]`. When a founder adds the annual report to a formation, the company's `addOns` is `["AnnualReport"]`, so your server charges it with the formation. README step 1 names the price and step 3 shows where to charge it.

If you send prices without `AnnualReport`, that customer is not offered it, as for any service left out. If you do not price it, nothing changes for you. Nothing changes at runtime, and if your TypeScript code has an exhaustive `switch` over `DoolaPricedService`, it gets a new case to handle.

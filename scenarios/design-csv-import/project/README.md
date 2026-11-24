# catalog-admin

Internal admin tool behind company SSO. Single Node process; two ops staff use it.

- `src/products.js` — `updatePrice(sku, price)` updates one product; throws if the sku does not exist.
- Ops change prices once a week (~300 rows) in their own spreadsheet and export CSV with columns `sku,price`.

If a price ends up wrong, ops just fix it in the sheet and upload again.

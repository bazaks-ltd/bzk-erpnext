# Supplier Items (Bazaks module inside the ERPNext fork)

Links suppliers and items in one obvious place:
- Item: "Main Supplier" on the first tab and in quick entry, "Other suppliers" under it.
- Supplier: tab "Items" (its items, add, unlink, order).
- Page `/app/supplier-items` "Suppliers and Items": their items / no supplier / all, search or scan, bulk link, unlink, undo.
- Purchase Order: Get Items From > Supplier's Items (stock, minimum, last price).

Standard fields only: `Item Default.default_supplier` (main supplier) and `Item.supplier_items` (all suppliers).
Custom fields are records created at migrate (`setup.py`); no core doctype file is edited. The rule that keeps the
three places in line is `sync.py` (Item validate).

## Moving to another ERPNext version
1. Copy this folder to `erpnext/supplier_items/`.
2. Add the line `Supplier Items` to `erpnext/modules.txt`.
3. Add at the very end of `erpnext/hooks.py`:
   ```python
   __import__("erpnext.supplier_items.hooks_ext", fromlist=["extend"]).extend(globals())  # bazaks: supplier_items
   ```
4. `bench --site <site> set-config supplier_items 1` on each site that should have it, then `bench --site <site> migrate`.

Nothing else outside this folder belongs to the module.

## Per-site switch
Off unless `supplier_items: 1` is in the site's `site_config.json`. When off: no custom field is created, the form
scripts do nothing, the API refuses.

## French
`translations/fr.csv` (source, translation), loaded into Translation records at migrate. `erpnext/locale/fr.po` is
upstream's file and is not touched.

## Tests
`tests/test_supplier_items.py`. On a test site: `bench --site <test site> run-tests --module erpnext.supplier_items.tests.test_supplier_items`.

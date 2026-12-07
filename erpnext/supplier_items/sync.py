"""One rule for "which supplier sells this item", applied on every Item save.

Standard fields only:
- Item.supplier_items (child Item Supplier): every supplier that sells the item.
- Item Default.default_supplier (row of the default company): the main supplier.
- Item.custom_main_supplier: the same main supplier, on the first tab / quick entry / list / import.

Rules: the main supplier is always in supplier_items; the first supplier becomes the main one; removing the
main supplier promotes the next one; the Item Default row is created when missing.
"""

import frappe

MAIN = "custom_main_supplier"
SITE_FLAG = "supplier_items"


def is_enabled() -> bool:
	return bool(frappe.conf.get(SITE_FLAG))


def default_company():
	return frappe.defaults.get_global_default("company") or frappe.db.get_value(
		"Company", {}, "name", order_by="creation asc"
	)


def _default_row(doc, company):
	for row in doc.get("item_defaults") or []:
		if row.company == company:
			return row
	return None


def _suppliers(doc):
	return [row.supplier for row in (doc.get("supplier_items") or []) if row.supplier]


def sync_item_suppliers(doc, method=None):
	if not is_enabled() or not doc.meta.has_field(MAIN):
		return

	company = default_company()
	if not company:
		return

	row = _default_row(doc, company)
	main = doc.get(MAIN) or None
	default = (row.default_supplier if row else None) or None

	before = doc.get_doc_before_save()
	old_main = old_default = None
	old_suppliers = []
	if before:
		old_main = before.get(MAIN) or None
		old_row = _default_row(before, company)
		old_default = (old_row.default_supplier if old_row else None) or None
		old_suppliers = _suppliers(before)

	main_changed = main != old_main
	default_changed = default != old_default

	if main_changed:
		target = main
		if not main and old_main:
			# the main supplier was cleared on the form: that supplier no longer sells the item
			doc.set("supplier_items", [r for r in doc.supplier_items if r.supplier != old_main])
	elif default_changed:
		target = default
	else:
		target = main or default

	suppliers = _suppliers(doc)
	if target and not main_changed and not default_changed and target in old_suppliers and target not in suppliers:
		# its row was deleted from the Supplier Items table
		target = None
	if not target and suppliers:
		target = suppliers[0]

	doc.set(MAIN, target)
	if target and target not in suppliers:
		doc.append("supplier_items", {"supplier": target})

	if target or row:
		if not row:
			row = doc.append("item_defaults", {"company": company})
		row.default_supplier = target

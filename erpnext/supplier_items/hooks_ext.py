"""Hooks of the Supplier Items module, kept inside the module folder.

`erpnext/hooks.py` calls `extend(globals())` once, at its very end. That line and the "Supplier Items"
line in `erpnext/modules.txt` are the only two edits outside this folder (see README.md).
No frappe import here: hooks.py is loaded before a site is connected.
"""

FORM_JS = {
	"Item": "supplier_items/public/js/item.js",
	"Supplier": "supplier_items/public/js/supplier.js",
	"Purchase Order": "supplier_items/public/js/purchase_order.js",
}
LIST_JS = {"Item": "supplier_items/public/js/item_list.js"}
ITEM_VALIDATE = "erpnext.supplier_items.sync.sync_item_suppliers"
AFTER_MIGRATE = "erpnext.supplier_items.setup.after_migrate"


def _as_list(value):
	if not value:
		return []
	return list(value) if isinstance(value, list | tuple) else [value]


def extend(hooks):
	for key, mapping in (("doctype_js", FORM_JS), ("doctype_list_js", LIST_JS)):
		target = hooks.setdefault(key, {})
		for doctype, path in mapping.items():
			paths = _as_list(target.get(doctype))
			if path not in paths:
				paths.append(path)
			target[doctype] = paths

	item_events = hooks.setdefault("doc_events", {}).setdefault("Item", {})
	handlers = _as_list(item_events.get("validate"))
	if ITEM_VALIDATE not in handlers:
		handlers.append(ITEM_VALIDATE)
	item_events["validate"] = handlers

	migrate = _as_list(hooks.get("after_migrate"))
	if AFTER_MIGRATE not in migrate:
		migrate.append(AFTER_MIGRATE)
	hooks["after_migrate"] = migrate

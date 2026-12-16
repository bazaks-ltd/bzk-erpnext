"""Server methods of the Supplier Items module: list, link, unlink, restore, scan, order list.

Every write goes through Item.save() with the caller's permissions, so the sync rule (sync.py) and the
standard Item validations apply. Nothing here uses ignore_permissions.
"""

import json

import frappe
from frappe import _
from frappe.utils import cint, flt

from erpnext.supplier_items.sync import MAIN, default_company, is_enabled

PAGE_LENGTH = 50
BASE = "i.disabled = 0 and i.is_purchase_item = 1 and i.has_variants = 0"
HAS_SUPPLIER = f"""(ifnull(i.`{MAIN}`, '') != '' or exists (select 1 from `tabItem Supplier` s
	where s.parent = i.name and s.parenttype = 'Item'))"""
SELLS = f"""(i.`{MAIN}` = %(supplier)s or exists (select 1 from `tabItem Supplier` s
	where s.parent = i.name and s.parenttype = 'Item' and s.supplier = %(supplier)s))"""


def _check(ptype="read"):
	if not is_enabled():
		frappe.throw(_("Supplier Items is not enabled on this site."))
	if not frappe.has_permission("Item", ptype):
		frappe.throw(_("You are not allowed to change items."), frappe.PermissionError)


def _list(value):
	if isinstance(value, str):
		value = json.loads(value)
	return list(dict.fromkeys(value or []))


@frappe.whitelist()
def get_overview(supplier: str | None = None):
	_check()
	total, linked = frappe.db.sql(
		f"select count(*), ifnull(sum({HAS_SUPPLIER}), 0) from `tabItem` i where {BASE}"
	)[0]
	out = {
		"enabled": True,
		"can_write": bool(frappe.has_permission("Item", "write")),
		"total": cint(total),
		"linked": cint(linked),
		"none": cint(total) - cint(linked),
		"mine": 0,
		"low": 0,
	}
	if supplier:
		out["mine"] = cint(
			frappe.db.sql(f"select count(*) from `tabItem` i where {BASE} and {SELLS}", {"supplier": supplier})[
				0
			][0]
		)
		out["low"] = sum(1 for r in get_order_items(supplier) if r["min_qty"] and r["stock"] < r["min_qty"])
	return out


@frappe.whitelist()
def get_items(
	supplier: str | None = None,
	view: str = "mine",
	search: str | None = None,
	item_group: str | None = None,
	start: int = 0,
	page_length: int = PAGE_LENGTH,
):
	"""Rows for the page and the supplier tab. view: mine | none | all."""
	_check()
	conditions = [BASE]
	values = {"supplier": supplier, "start": cint(start), "page_length": min(cint(page_length) or PAGE_LENGTH, 500)}

	if view == "mine":
		if not supplier:
			return {"rows": [], "count": 0}
		conditions.append(SELLS)
	elif view == "none":
		conditions.append(f"not {HAS_SUPPLIER}")

	if search and search.strip():
		values["like"] = f"%{search.strip()}%"
		values["exact"] = search.strip()
		conditions.append(
			"""(i.name like %(like)s or i.item_name like %(like)s or exists (select 1 from `tabItem Barcode` b
				where b.parent = i.name and b.barcode = %(exact)s))"""
		)
	if item_group:
		lft, rgt = frappe.db.get_value("Item Group", item_group, ["lft", "rgt"]) or (0, 0)
		values.update(lft=lft, rgt=rgt)
		conditions.append(
			"i.item_group in (select name from `tabItem Group` where lft >= %(lft)s and rgt <= %(rgt)s)"
		)

	where = " and ".join(conditions)
	count = frappe.db.sql(f"select count(*) from `tabItem` i where {where}", values)[0][0]
	rows = frappe.db.sql(
		f"""select i.name as item_code, i.item_name, i.item_group, i.stock_uom, i.`{MAIN}` as main_supplier,
				(select ifnull(sum(b.actual_qty), 0) from `tabBin` b where b.item_code = i.name) as stock
			from `tabItem` i where {where}
			order by i.item_name asc limit %(start)s, %(page_length)s""",
		values,
		as_dict=True,
	)
	_add_other_suppliers(rows)
	return {"rows": rows, "count": cint(count)}


def _add_other_suppliers(rows):
	if not rows:
		return
	others = {}
	for parent, supplier in frappe.db.sql(
		"""select parent, supplier from `tabItem Supplier`
			where parenttype = 'Item' and parent in %(items)s order by idx""",
		{"items": [r.item_code for r in rows]},
	):
		others.setdefault(parent, []).append(supplier)
	for r in rows:
		r.others = [s for s in others.get(r.item_code, []) if s != r.main_supplier]


def _state(doc):
	return {
		"item_code": doc.name,
		"main": doc.get(MAIN) or None,
		"suppliers": [r.supplier for r in doc.supplier_items],
	}


def _run(items, change, title):
	"""Apply `change(doc)` to each item. Returns counts and the previous state, which `restore` takes back."""
	_check("write")
	items = _list(items)
	previous, failed = [], []
	for n, code in enumerate(items, 1):
		frappe.db.savepoint("supplier_items")
		try:
			doc = frappe.get_doc("Item", code)
			doc.check_permission("write")
			state = _state(doc)
			if change(doc) is False:
				continue
			doc.save()
			previous.append(state)
		except frappe.PermissionError:
			raise
		except Exception as e:
			frappe.db.rollback(save_point="supplier_items")
			failed.append({"item_code": code, "error": str(e)})
			frappe.clear_messages()
		if len(items) > 10:
			frappe.publish_progress(n * 100 / len(items), title=title, description=code)
	return {"done": len(previous), "failed": failed, "previous": previous}


@frappe.whitelist()
def link_items(supplier: str, items: str | list, mode: str = "main"):
	"""mode "main": the supplier becomes the main supplier of each item (the former main one stays as
	another supplier). mode "other": added as another supplier; becomes main only if the item had none."""
	if not frappe.db.exists("Supplier", supplier):
		frappe.throw(_("Supplier {0} not found").format(supplier))

	def change(doc):
		suppliers = [r.supplier for r in doc.supplier_items]
		if mode == "main":
			if doc.get(MAIN) == supplier and supplier in suppliers:
				return False
			doc.set(MAIN, supplier)
		else:
			if supplier in suppliers:
				return False
			doc.append("supplier_items", {"supplier": supplier})

	return _run(items, change, _("Linking items"))


@frappe.whitelist()
def unlink_items(supplier: str, items: str | list):
	def change(doc):
		if doc.get(MAIN) != supplier and supplier not in [r.supplier for r in doc.supplier_items]:
			return False
		doc.set("supplier_items", [r for r in doc.supplier_items if r.supplier != supplier])
		if doc.get(MAIN) == supplier:
			doc.set(MAIN, None)
			company = default_company()
			for row in doc.item_defaults:
				if row.company == company:
					row.default_supplier = None

	return _run(items, change, _("Unlinking items"))


@frappe.whitelist()
def restore(states: str | list):
	"""Undo: put back the main supplier and supplier list returned as `previous` by link/unlink."""
	states = json.loads(states) if isinstance(states, str) else states
	by_item = {s["item_code"]: s for s in states or []}

	def change(doc):
		state = by_item[doc.name]
		keep = {r.supplier: r for r in doc.supplier_items}
		doc.set("supplier_items", [])
		for supplier in state.get("suppliers") or []:
			old = keep.get(supplier)
			doc.append(
				"supplier_items",
				{"supplier": supplier, "supplier_part_no": old.supplier_part_no if old else None},
			)
		main = state.get("main")
		doc.set(MAIN, main)
		company = default_company()
		for row in doc.item_defaults:
			if row.company == company:
				row.default_supplier = main

	return _run(list(by_item), change, _("Undoing"))


@frappe.whitelist()
def scan(code: str):
	"""Barcode or item code -> the item, or nothing."""
	_check()
	code = (code or "").strip()
	if not code:
		return None
	item = frappe.db.get_value("Item Barcode", {"barcode": code, "parenttype": "Item"}, "parent")
	if not item and frappe.db.exists("Item", code):
		item = code
	if not item:
		return None
	return frappe.db.get_value(
		"Item", item, ["name as item_code", "item_name", f"{MAIN} as main_supplier", "disabled"], as_dict=True
	)


PACK, BOX = "Pack", "Box"


@frappe.whitelist()
def get_order_items(supplier: str, warehouse: str | None = None):
	"""The supplier's order list: every item it sells (main or other) with stock, minimum and last price."""
	if not is_enabled():
		frappe.throw(_("Supplier Items is not enabled on this site."))
	if not frappe.has_permission("Purchase Order", "read") and not frappe.has_permission("Item", "read"):
		frappe.throw(_("Not permitted"), frappe.PermissionError)

	rows = frappe.db.sql(
		f"""select i.name as item_code, i.item_name, i.stock_uom, i.last_purchase_rate,
				i.`{MAIN}` as main_supplier
			from `tabItem` i where {BASE} and {SELLS} order by i.item_name asc""",
		{"supplier": supplier},
		as_dict=True,
	)
	if not rows:
		return []
	codes = [r.item_code for r in rows]

	warehouse = warehouse or _usual_warehouse(codes)
	stock = dict(
		frappe.db.sql(
			"""select item_code, sum(actual_qty) from `tabBin`
				where item_code in %(codes)s and (%(wh)s is null or warehouse = %(wh)s) group by item_code""",
			{"codes": codes, "wh": warehouse},
		)
	)
	reorder = {}
	for r in frappe.db.sql(
		"""select parent, warehouse, warehouse_reorder_level, warehouse_reorder_qty from `tabItem Reorder`
			where parenttype = 'Item' and parent in %(codes)s order by idx""",
		{"codes": codes},
		as_dict=True,
	):
		if r.parent not in reorder or r.warehouse == warehouse:
			reorder[r.parent] = r

	# units in one pack / one box, from the item's own unit conversions (0 = not set on the item)
	sizes = {
		(r.parent, r.uom): flt(r.conversion_factor)
		for r in frappe.db.sql(
			"""select parent, uom, conversion_factor from `tabUOM Conversion Detail`
				where parenttype = 'Item' and parent in %(codes)s and uom in %(uoms)s""",
			{"codes": codes, "uoms": [PACK, BOX]},
			as_dict=True,
		)
	}

	for r in rows:
		r.pack_size = sizes.get((r.item_code, PACK), 0)
		r.box_size = sizes.get((r.item_code, BOX), 0)
		level = reorder.get(r.item_code)
		r.warehouse = warehouse
		r.stock = flt(stock.get(r.item_code))
		r.min_qty = flt(level.warehouse_reorder_level) if level else 0
		r.reorder_qty = flt(level.warehouse_reorder_qty) if level else 0
		r.is_main = r.main_supplier == supplier
	return rows


def _usual_warehouse(codes):
	row = frappe.db.sql(
		"""select default_warehouse, count(*) c from `tabItem Default`
			where parenttype = 'Item' and parent in %(codes)s and company = %(company)s
			and ifnull(default_warehouse, '') != '' group by default_warehouse order by c desc limit 1""",
		{"codes": codes, "company": default_company()},
	)
	warehouse = (row[0][0] if row else None) or frappe.db.get_single_value("Stock Settings", "default_warehouse")
	if not warehouse:
		# no default anywhere: the warehouse that holds most of these items
		row = frappe.db.sql(
			"""select warehouse from `tabBin` where item_code in %(codes)s and actual_qty > 0
				group by warehouse order by count(*) desc limit 1""",
			{"codes": codes},
		)
		warehouse = row[0][0] if row else None
	return warehouse or None

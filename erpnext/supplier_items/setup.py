"""Site setup for the Supplier Items module. Idempotent; runs after every migrate.

Does nothing unless the site has `supplier_items: 1` in site_config.json
(`bench --site <site> set-config supplier_items 1`), because one bench serves several clients.
"""

import csv
import os

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from erpnext.supplier_items.sync import MAIN, default_company, is_enabled

CUSTOM_FIELDS = {
	"Item": [
		{
			"fieldname": MAIN,
			"label": "Main Supplier",
			"fieldtype": "Link",
			"options": "Supplier",
			"insert_after": "item_group",
			"allow_in_quick_entry": 1,
			"in_list_view": 1,
			"in_standard_filter": 1,
			"description": "The supplier you usually buy this item from.",
		},
	],
	"Supplier": [
		{"fieldname": "custom_items_tab", "label": "Items", "fieldtype": "Tab Break"},
		{
			"fieldname": "custom_items_html",
			"label": "Items of this supplier",
			"fieldtype": "HTML",
			"insert_after": "custom_items_tab",
		},
	],
}


def custom_fields():
	"""The Supplier tab goes after the last standard field, so it is the last tab of the form."""
	fields = {doctype: [dict(f) for f in rows] for doctype, rows in CUSTOM_FIELDS.items()}
	own = {f["fieldname"] for f in fields["Supplier"]}
	standard = [f.fieldname for f in frappe.get_meta("Supplier").fields if f.fieldname not in own]
	fields["Supplier"][0]["insert_after"] = standard[-1]
	return fields


def pack_uom():
	"""The order list counts packs and boxes through the item's "Pack" and "Box" conversions."""
	for uom in ("Pack", "Box"):
		if not frappe.db.exists("UOM", uom):
			frappe.get_doc({"doctype": "UOM", "uom_name": uom, "must_be_whole_number": 1}).insert(ignore_permissions=True)


# Purchase order lines: the supplier invoice has a discount and a VAT rate per line, so the order shows
# them as columns instead of hiding them in the row details. (fieldname, label, columns)
ORDER_LINE_COLUMNS = (
	("discount_percentage", "Discount %", 2),
	("discount_amount", "Discount Rs", 2),
	("item_tax_template", "VAT", 3),
)
# the required-by date and the warehouse repeat the order's own values on every line and take grid columns
ORDER_LINE_HIDDEN = ("schedule_date", "warehouse")


def order_line_columns():
	"""Property Setters on Purchase Order Item: show discount (% or Rs) and VAT on every line."""
	from frappe.custom.doctype.property_setter.property_setter import make_property_setter

	for fieldname, label, columns in ORDER_LINE_COLUMNS:
		for prop, value, kind in (
			("in_list_view", 1, "Check"),
			("columns", columns, "Int"),
			("label", label, "Data"),
		):
			make_property_setter("Purchase Order Item", fieldname, prop, value, kind, validate_fields_for_doctype=False)
	for fieldname in ORDER_LINE_HIDDEN:
		make_property_setter("Purchase Order Item", fieldname, "in_list_view", 0, "Check", validate_fields_for_doctype=False)


def after_migrate():
	if not is_enabled():
		return
	create_custom_fields(custom_fields(), update=True)
	order_line_columns()
	pack_uom()
	load_translations()
	carry_over_existing_links()


def load_translations():
	"""translations/<lang>.csv (source, translation) -> Translation records.

	erpnext/locale/*.po belongs to upstream and is rewritten on every translation sync, so the module
	carries its own strings."""
	folder = os.path.join(os.path.dirname(__file__), "translations")
	for filename in sorted(os.listdir(folder)):
		if not filename.endswith(".csv"):
			continue
		lang = filename[:-4]
		with open(os.path.join(folder, filename), encoding="utf-8") as f:
			for line in csv.reader(f):
				if len(line) < 2 or not line[0].strip() or line[0].startswith("#"):
					continue
				source, translated = line[0], line[1]
				name = frappe.db.get_value(
					"Translation", {"language": lang, "source_text": source, "context": ("is", "not set")}
				)
				if name:
					if frappe.db.get_value("Translation", name, "translated_text") != translated:
						frappe.db.set_value("Translation", name, "translated_text", translated)
				else:
					frappe.get_doc(
						{
							"doctype": "Translation",
							"language": lang,
							"source_text": source,
							"translated_text": translated,
						}
					).insert(ignore_permissions=True)
	from frappe.translate import clear_cache

	clear_cache()


def carry_over_existing_links():
	"""Items linked the old way (Item Default > Default Supplier, e.g. by the first BCHOCO Client Scripts)
	get the main supplier field and a Supplier Items row. Items that only have Supplier Items rows get their
	first supplier as main. Direct writes: nothing else on the Item changes."""
	company = default_company()
	if not company:
		return 0

	changed = 0
	rows = frappe.db.sql(
		f"""select d.parent, d.default_supplier from `tabItem Default` d
			join `tabItem` i on i.name = d.parent
			where d.parenttype = 'Item' and d.company = %s and ifnull(d.default_supplier, '') != ''
			and ifnull(i.`{MAIN}`, '') = ''""",
		company,
	)
	for item, supplier in rows:
		frappe.db.set_value("Item", item, MAIN, supplier, update_modified=False)
		_ensure_supplier_row(item, supplier)
		changed += 1

	# main supplier set but missing from the Supplier Items table
	for item, supplier in frappe.db.sql(
		f"""select i.name, i.`{MAIN}` from `tabItem` i where ifnull(i.`{MAIN}`, '') != ''
			and not exists (select 1 from `tabItem Supplier` s where s.parent = i.name
				and s.parenttype = 'Item' and s.supplier = i.`{MAIN}`)"""
	):
		_ensure_supplier_row(item, supplier)
		changed += 1

	# only Supplier Items rows (written by Tally on receive, for example): first one becomes main
	for (item,) in frappe.db.sql(
		f"""select distinct s.parent from `tabItem Supplier` s join `tabItem` i on i.name = s.parent
			where s.parenttype = 'Item' and ifnull(i.`{MAIN}`, '') = ''"""
	):
		doc = frappe.get_doc("Item", item)
		doc.flags.ignore_permissions = True
		doc.save()
		changed += 1
	return changed


def _ensure_supplier_row(item, supplier):
	if frappe.db.exists("Item Supplier", {"parent": item, "parenttype": "Item", "supplier": supplier}):
		return
	idx = (frappe.db.sql("select max(idx) from `tabItem Supplier` where parent = %s", item)[0][0] or 0) + 1
	frappe.get_doc(
		{
			"doctype": "Item Supplier",
			"parent": item,
			"parenttype": "Item",
			"parentfield": "supplier_items",
			"idx": idx,
			"supplier": supplier,
		}
	).db_insert()

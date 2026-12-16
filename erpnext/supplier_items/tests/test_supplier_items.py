"""Tests of the Supplier Items module. Each test rolls back what it wrote.

Plain unittest on purpose: it runs under `bench run-tests` on a test site, and also inside a rolled-back
transaction on a development site (no test fixtures are generated).
"""

import subprocess
import unittest
from pathlib import Path

import frappe

from erpnext.supplier_items import api, setup
from erpnext.supplier_items.sync import MAIN, default_company


def make_supplier(name):
	group = frappe.db.get_value("Supplier Group", {"is_group": 0}, "name")
	return frappe.get_doc({"doctype": "Supplier", "supplier_name": name, "supplier_group": group}).insert().name


def make_item(code, **kwargs):
	group = frappe.db.get_value("Item Group", {"is_group": 0}, "name")
	uom = "Unit" if frappe.db.exists("UOM", "Unit") else frappe.db.get_value("UOM", {}, "name")
	doc = frappe.get_doc(
		{"doctype": "Item", "item_code": code, "item_name": code, "item_group": group, "stock_uom": uom, **kwargs}
	)
	return doc.insert()


def default_supplier(item):
	return frappe.db.get_value(
		"Item Default", {"parent": item, "company": default_company()}, "default_supplier"
	)


def suppliers(item):
	return frappe.get_all("Item Supplier", {"parent": item}, pluck="supplier", order_by="idx")


class TestSupplierItems(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self.was_enabled = frappe.conf.get("supplier_items")
		frappe.local.conf["supplier_items"] = 1
		frappe.db.savepoint("test_supplier_items")
		self.a = make_supplier("_SI Supplier A")
		self.b = make_supplier("_SI Supplier B")

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.local.conf["supplier_items"] = self.was_enabled
		frappe.db.rollback(save_point="test_supplier_items")

	# --- the sync rule -------------------------------------------------------------------------
	def test_main_supplier_at_creation_fills_default_and_table(self):
		item = make_item("_SI-1", **{MAIN: self.a})
		self.assertEqual(default_supplier(item.name), self.a)
		self.assertEqual(suppliers(item.name), [self.a])

	def test_old_path_item_default_reaches_main_field(self):
		item = make_item("_SI-2")
		doc = frappe.get_doc("Item", item.name)
		rows = [r for r in doc.item_defaults if r.company == default_company()]
		row = rows[0] if rows else doc.append("item_defaults", {"company": default_company()})
		row.default_supplier = self.b
		doc.save()
		self.assertEqual(frappe.db.get_value("Item", item.name, MAIN), self.b)
		self.assertEqual(suppliers(item.name), [self.b])

	def test_first_supplier_in_table_becomes_main(self):
		item = make_item("_SI-3")
		doc = frappe.get_doc("Item", item.name)
		doc.append("supplier_items", {"supplier": self.a})
		doc.save()
		self.assertEqual(doc.get(MAIN), self.a)
		self.assertEqual(default_supplier(item.name), self.a)

	def test_changing_main_keeps_former_as_other(self):
		item = make_item("_SI-4", **{MAIN: self.a})
		doc = frappe.get_doc("Item", item.name)
		doc.set(MAIN, self.b)
		doc.save()
		self.assertEqual(default_supplier(item.name), self.b)
		self.assertEqual(sorted(suppliers(item.name)), sorted([self.a, self.b]))

	def test_removing_main_promotes_next(self):
		item = make_item("_SI-5", **{MAIN: self.a})
		api.link_items(self.b, [item.name], mode="other")
		doc = frappe.get_doc("Item", item.name)
		doc.set(MAIN, None)
		doc.save()
		self.assertEqual(doc.get(MAIN), self.b)
		self.assertEqual(suppliers(item.name), [self.b])
		self.assertEqual(default_supplier(item.name), self.b)

	def test_deleting_main_row_from_table_promotes_next(self):
		item = make_item("_SI-6", **{MAIN: self.a})
		api.link_items(self.b, [item.name], mode="other")
		doc = frappe.get_doc("Item", item.name)
		doc.set("supplier_items", [r for r in doc.supplier_items if r.supplier != self.a])
		doc.save()
		self.assertEqual(doc.get(MAIN), self.b)

	def test_off_switch_leaves_item_alone(self):
		frappe.local.conf["supplier_items"] = 0
		item = make_item("_SI-7", **{MAIN: self.a})
		self.assertFalse(suppliers(item.name))
		self.assertRaises(frappe.ValidationError, api.get_overview)

	# --- bulk methods --------------------------------------------------------------------------
	def test_link_unlink_restore(self):
		codes = [make_item(f"_SI-B{n}").name for n in range(3)]
		r = api.link_items(self.a, codes, mode="main")
		self.assertEqual((r["done"], r["failed"]), (3, []))
		self.assertEqual(api.get_overview(self.a)["mine"], 3)

		# other supplier does not replace the main one
		api.link_items(self.b, codes[:1], mode="other")
		self.assertEqual(frappe.db.get_value("Item", codes[0], MAIN), self.a)
		self.assertEqual(api.get_overview(self.b)["mine"], 1)

		r = api.unlink_items(self.a, codes)
		self.assertEqual(r["done"], 3)
		self.assertEqual(frappe.db.get_value("Item", codes[0], MAIN), self.b)  # promoted
		self.assertFalse(frappe.db.get_value("Item", codes[1], MAIN))
		self.assertFalse(default_supplier(codes[1]))

		api.restore(r["previous"])
		self.assertEqual(frappe.db.get_value("Item", codes[1], MAIN), self.a)
		self.assertEqual(frappe.db.get_value("Item", codes[0], MAIN), self.a)
		self.assertEqual(sorted(suppliers(codes[0])), sorted([self.a, self.b]))

	def test_linking_twice_changes_nothing(self):
		code = make_item("_SI-8").name
		api.link_items(self.a, [code])
		self.assertEqual(api.link_items(self.a, [code])["done"], 0)
		self.assertEqual(suppliers(code), [self.a])

	def test_views_and_search(self):
		linked = make_item("_SI-V1", **{MAIN: self.a}).name
		free = make_item("_SI-V2").name
		doc = frappe.get_doc("Item", free)
		doc.append("barcodes", {"barcode": "SI990011223344"})
		doc.save()

		mine = [r.item_code for r in api.get_items(self.a, "mine", search="_SI-V")["rows"]]
		none = [r.item_code for r in api.get_items(self.a, "none", search="_SI-V")["rows"]]
		self.assertEqual((mine, none), ([linked], [free]))
		by_barcode = api.get_items(None, "all", search="SI990011223344")["rows"]
		self.assertEqual([r.item_code for r in by_barcode], [free])
		self.assertEqual(api.scan("SI990011223344").item_code, free)
		self.assertIsNone(api.scan("no-such-code-xyz"))

	def test_no_write_permission_is_refused(self):
		code = make_item("_SI-9").name
		frappe.set_user("Guest")
		self.assertRaises(frappe.PermissionError, api.link_items, self.a, [code])
		frappe.set_user("Administrator")
		self.assertFalse(suppliers(code))

	# --- purchase order list -------------------------------------------------------------------
	def test_order_items_main_or_other(self):
		main = make_item("_SI-O1", **{MAIN: self.a}).name
		other = make_item("_SI-O2", **{MAIN: self.b}).name
		api.link_items(self.a, [other], mode="other")
		make_item("_SI-O3", **{MAIN: self.b})
		rows = {r.item_code: r for r in api.get_order_items(self.a)}
		self.assertEqual(sorted(rows), [main, other])
		self.assertTrue(rows[main].is_main)
		self.assertFalse(rows[other].is_main)
		self.assertEqual(rows[main].stock, 0)
		self.assertTrue(rows[main].stock_uom)
		self.assertEqual((rows[main].pack_size, rows[main].box_size), (0, 0))

	def test_order_items_pack_and_box_sizes(self):
		setup.pack_uom()
		item = make_item("_SI-PB", **{MAIN: self.a})
		item.append("uoms", {"uom": "Pack", "conversion_factor": 27})
		item.append("uoms", {"uom": "Box", "conversion_factor": 216})
		item.save()
		row = api.get_order_items(self.a)[0]
		self.assertEqual((row.pack_size, row.box_size), (27, 216))

	# --- carry-over from the first version -----------------------------------------------------
	def test_carry_over_is_idempotent(self):
		code = make_item("_SI-M1").name
		company = default_company()
		name = frappe.db.get_value("Item Default", {"parent": code, "company": company})
		if name:
			frappe.db.set_value("Item Default", name, "default_supplier", self.a)
		else:
			frappe.get_doc(
				{
					"doctype": "Item Default",
					"parent": code,
					"parenttype": "Item",
					"parentfield": "item_defaults",
					"company": company,
					"default_supplier": self.a,
					"idx": 1,
				}
			).db_insert()
		self.assertGreaterEqual(setup.carry_over_existing_links(), 1)
		self.assertEqual(frappe.db.get_value("Item", code, MAIN), self.a)
		self.assertEqual(suppliers(code), [self.a])
		self.assertEqual(setup.carry_over_existing_links(), 0)
		self.assertEqual(suppliers(code), [self.a])


class TestPackaging(unittest.TestCase):
	def test_only_two_core_lines(self):
		"""The module may touch exactly one line in modules.txt and one in hooks.py outside its folder."""
		root = Path(__file__).resolve().parents[2]
		hooks = [l for l in (root / "hooks.py").read_text().splitlines() if "supplier_items" in l]
		modules = [l for l in (root / "modules.txt").read_text().splitlines() if l.strip() == "Supplier Items"]
		self.assertEqual((len(hooks), len(modules)), (1, 1))
		for core in ("stock/doctype/item", "buying/doctype/supplier", "buying/doctype/purchase_order", "locale"):
			found = subprocess.run(
				["grep", "-rl", "-e", "supplier_items.api", "-e", "custom_main_supplier", str(root / core)],
				capture_output=True,
				text=True,
			).stdout.strip()
			self.assertEqual(found, "", f"core path {core} refers to the module")

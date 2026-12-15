# Copyright (c) 2026, Frappe Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

"""Equipment on Trial: every serial-numbered unit in a warehouse marked Equipment on Trial, with who has it,
since when, and whether its trial has ended."""

import frappe
from frappe import _
from frappe.utils import date_diff, getdate, nowdate

DUE_SOON_DAYS = 7


def execute(filters=None):
	filters = frappe._dict(filters or {})
	return get_columns(), get_data(filters)


def get_columns():
	return [
		{"fieldname": "serial_no", "label": _("Serial No"), "fieldtype": "Link", "options": "Serial No", "width": 170},
		{"fieldname": "item_code", "label": _("Item"), "fieldtype": "Link", "options": "Item", "width": 160},
		{"fieldname": "item_name", "label": _("Item Name"), "fieldtype": "Data", "width": 230},
		{"fieldname": "customer", "label": _("Customer"), "fieldtype": "Link", "options": "Customer", "width": 170},
		{"fieldname": "placed_on", "label": _("Placed On"), "fieldtype": "Date", "width": 100},
		{"fieldname": "trial_end_date", "label": _("Trial Ends"), "fieldtype": "Date", "width": 100},
		{"fieldname": "days_out", "label": _("Days Out"), "fieldtype": "Int", "width": 80},
		{"fieldname": "days_overdue", "label": _("Days Overdue"), "fieldtype": "Int", "width": 100},
		{"fieldname": "status", "label": _("Status"), "fieldtype": "Data", "width": 140},
		{"fieldname": "warehouse", "label": _("Warehouse"), "fieldtype": "Link", "options": "Warehouse", "width": 170},
		{"fieldname": "stock_entry", "label": _("Stock Entry"), "fieldtype": "Link", "options": "Stock Entry", "width": 150},
	]


def trial_warehouses(company=None):
	filters = {"is_trial_warehouse": 1, "is_group": 0}
	if company:
		filters["company"] = company
	return frappe.get_all("Warehouse", filters=filters, pluck="name")


def get_data(filters):
	warehouses = trial_warehouses(filters.get("company"))
	if not warehouses:
		return []
	units = frappe.get_all(
		"Serial No",
		filters={"warehouse": ["in", warehouses]},
		fields=["name as serial_no", "item_code", "item_name", "warehouse"],
		order_by="item_code, name",
	)
	today = getdate(nowdate())
	rows = []
	for u in units:
		entry = placing_entry(u.serial_no, u.warehouse)
		customer = entry.trial_customer if entry else None
		if filters.get("customer") and customer != filters.customer:
			continue
		end = getdate(entry.trial_end_date) if entry and entry.trial_end_date else None
		placed = getdate(entry.posting_date) if entry else None
		overdue = max(date_diff(today, end), 0) if end else 0
		if filters.get("overdue_only") and not overdue:
			continue
		status_key = trial_status(end, today)
		rows.append(
			{
				**u,
				"customer": customer,
				"placed_on": placed,
				"trial_end_date": end,
				"days_out": date_diff(today, placed) if placed else None,
				"days_overdue": overdue,
				"status": _(status_key),
				"status_key": status_key,
				"stock_entry": entry.name if entry else None,
			}
		)
	return rows


def trial_status(end, today):
	if not end:
		return "No end date"
	if date_diff(today, end) > 0:
		return "Overdue"
	if date_diff(end, today) <= DUE_SOON_DAYS:
		return "Ends within 7 days"
	return "On trial"


def placing_entry(serial_no, warehouse):
	"""The latest submitted Stock Entry that moved this serial number into the trial warehouse."""
	found = frappe.db.sql(
		"""
		select se.name, se.posting_date, se.trial_customer, se.trial_end_date
		from `tabSerial and Batch Entry` sbe
		join `tabSerial and Batch Bundle` sbb on sbb.name = sbe.parent
		join `tabStock Entry` se on se.name = sbb.voucher_no
		where sbe.serial_no = %s and sbb.voucher_type = 'Stock Entry' and sbb.docstatus = 1
			and sbb.is_cancelled = 0 and sbb.warehouse = %s and sbb.type_of_transaction = 'Inward'
		order by sbb.posting_datetime desc, sbb.creation desc
		limit 1
		""",
		(serial_no, warehouse),
		as_dict=True,
	)
	return found[0] if found else None

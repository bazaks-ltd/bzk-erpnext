# Copyright (c) 2026, Frappe Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

from frappe.tests import UnitTestCase
from frappe.utils import add_days, getdate

from erpnext.stock.report.equipment_on_trial.equipment_on_trial import trial_status


class TestEquipmentOnTrial(UnitTestCase):
	def test_trial_status(self):
		today = getdate("2026-12-16")
		self.assertEqual(trial_status(None, today), "No end date")
		self.assertEqual(trial_status(add_days(today, -1), today), "Overdue")
		self.assertEqual(trial_status(today, today), "Ends within 7 days")
		self.assertEqual(trial_status(add_days(today, 7), today), "Ends within 7 days")
		self.assertEqual(trial_status(add_days(today, 8), today), "On trial")

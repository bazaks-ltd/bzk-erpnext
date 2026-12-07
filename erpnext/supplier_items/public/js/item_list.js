// Supplier Items module: "Set Supplier" for ticked items and a shortcut to the page, on the Item list.
(function () {
	const settings = (frappe.listview_settings["Item"] = frappe.listview_settings["Item"] || {});
	const original = settings.onload;
	settings.onload = function (listview) {
		if (original) original.call(this, listview);
		if (!frappe.meta.has_field("Item", "custom_main_supplier")) return;

		listview.page.add_inner_button(__("Suppliers and Items"), () => frappe.set_route("supplier-items"));

		if (!frappe.model.can_write("Item")) return;
		listview.page.add_action_item(__("Set Supplier"), () => {
			const items = listview.get_checked_items(true);
			if (!items.length) return;
			frappe.prompt(
				{ fieldname: "supplier", label: __("Supplier"), fieldtype: "Link", options: "Supplier", reqd: 1 },
				(values) => {
					frappe
						.call({
							method: "erpnext.supplier_items.api.link_items",
							args: { supplier: values.supplier, items, mode: "main" },
							freeze: true,
						})
						.then((r) => {
							frappe.hide_progress();
							frappe.show_alert({
								message: __("{0} item(s) linked to {1}", [r.message.done, values.supplier]),
								indicator: "green",
							});
							listview.refresh();
						});
				},
				__("Set Supplier"),
				__("Link")
			);
		});
	};
})();

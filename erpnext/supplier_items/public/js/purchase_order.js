// Supplier Items module: fill a Purchase Order from the supplier's own item list.
frappe.provide("erpnext.supplier_items");

erpnext.supplier_items.order_dialog = async function (frm) {
	if (!frm.doc.supplier) {
		frappe.msgprint(__("Choose the supplier first."));
		return;
	}
	const rows = await frappe.xcall("erpnext.supplier_items.api.get_order_items", {
		supplier: frm.doc.supplier,
		warehouse: frm.doc.set_warehouse || null,
	});
	if (!rows.length) {
		frappe.msgprint(
			__("No item is linked to {0} yet. Open the supplier, tab Items, and click Add items.", [frm.doc.supplier])
		);
		return;
	}
	const warehouse = rows[0].warehouse;
	const already = new Set((frm.doc.items || []).filter((r) => r.item_code).map((r) => r.item_code));
	const all = rows.map((r) => ({
		item_code: r.item_code,
		item_name: r.item_name,
		uom: r.stock_uom,
		stock: r.stock,
		min_qty: r.min_qty,
		rate: r.last_purchase_rate,
		reorder_qty: r.reorder_qty,
		qty: 0,
	}));
	const is_low = (r) => r.min_qty > 0 && r.stock < r.min_qty;
	const low_count = all.filter(is_low).length;

	const d = new frappe.ui.Dialog({
		title: __("Items of {0}", [frm.doc.supplier]),
		size: "extra-large",
		fields: [
			{
				fieldtype: "HTML",
				fieldname: "help",
				options: `<p class="text-muted">${__(
					"{0} item(s). Stock in {1}. Type the quantity to order; lines left at 0 are ignored.",
					[all.length, warehouse || "-"]
				)}${
					already.size
						? `<br><span class="text-warning">${__("Already in the order: {0}", [[...already].join(", ")])}</span>`
						: ""
				}</p>`,
			},
			{
				fieldtype: "Check",
				fieldname: "only_low",
				label: __("Only items under the minimum ({0})", [low_count]),
				hidden: !low_count,
				onchange() {
					const only = d.get_value("only_low");
					const data = only
						? all.filter(is_low).map((r) => {
								if (!r.qty) r.qty = r.reorder_qty || Math.max(r.min_qty - r.stock, 0);
								return r;
						  })
						: all;
					d.fields_dict.lines.df.data = data;
					d.fields_dict.lines.grid.refresh();
				},
			},
			{
				fieldtype: "Table",
				fieldname: "lines",
				cannot_add_rows: 1,
				cannot_delete_rows: 1,
				in_place_edit: 1,
				data: all,
				fields: [
					{ fieldtype: "Data", fieldname: "item_code", label: __("Code"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Data", fieldname: "item_name", label: __("Item"), read_only: 1, in_list_view: 1, columns: 3 },
					{ fieldtype: "Data", fieldname: "uom", label: __("UOM"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Float", fieldname: "stock", label: __("In stock"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Float", fieldname: "min_qty", label: __("Minimum"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Currency", fieldname: "rate", label: __("Last price"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Float", fieldname: "qty", label: __("To order"), in_list_view: 1, columns: 2 },
				],
			},
		],
		primary_action_label: __("Add to order"),
		async primary_action() {
			const picked = (d.fields_dict.lines.df.data || []).filter((r) => flt(r.qty) > 0);
			if (!picked.length) {
				frappe.msgprint(__("Type at least one quantity."));
				return;
			}
			// drop the empty first row a new order starts with
			frm.doc.items = (frm.doc.items || []).filter((r) => r.item_code);
			for (const r of picked) {
				const row = frm.add_child("items");
				await frappe.model.set_value(row.doctype, row.name, "item_code", r.item_code);
				await frappe.model.set_value(row.doctype, row.name, "qty", flt(r.qty));
				if (frm.doc.schedule_date && !row.schedule_date) {
					await frappe.model.set_value(row.doctype, row.name, "schedule_date", frm.doc.schedule_date);
				}
			}
			frm.refresh_field("items");
			d.hide();
			frappe.show_alert({ message: __("{0} line(s) added", [picked.length]), indicator: "green" });
		},
	});
	d.show();
};

frappe.ui.form.on("Purchase Order", {
	refresh(frm) {
		if (frm.doc.docstatus !== 0 || !frappe.meta.has_field("Item", "custom_main_supplier")) {
			if (frm.doc.docstatus !== 0) return;
			// the Item meta may not be loaded yet on a fresh page: load it, then add the button
			frappe.model.with_doctype("Item", () => {
				if (frappe.meta.has_field("Item", "custom_main_supplier")) erpnext.supplier_items.add_order_button(frm);
			});
			return;
		}
		erpnext.supplier_items.add_order_button(frm);
	},
});

erpnext.supplier_items.add_order_button = function (frm) {
	frm.add_custom_button(
		__("Supplier's Items"),
		() => erpnext.supplier_items.order_dialog(frm),
		__("Get Items From")
	);
	if (erpnext.supplier_items.open_order_list && frm.is_new() && frm.doc.supplier) {
		erpnext.supplier_items.open_order_list = false;
		setTimeout(() => erpnext.supplier_items.order_dialog(frm), 400);
	}
};

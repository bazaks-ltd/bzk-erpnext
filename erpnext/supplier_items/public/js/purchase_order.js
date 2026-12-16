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
	// "3 ×216": the number typed, then the units in one pack or box; a dash when the item has no size yet
	const count_of = (size_field) => (value, df, options, row) => {
		if (!row || !row[size_field]) return '<div class="text-right text-muted">–</div>';
		return `<div class="text-right">${cint(value)} <span class="text-muted">×${row[size_field]}</span></div>`;
	};
	const all = rows.map((r) => ({
		item_code: r.item_code,
		item_name: r.item_name,
		pack_size: r.pack_size,
		box_size: r.box_size,
		qty_pk: 0,
		qty_box: 0,
		uom: r.stock_uom,
		stock: r.stock,
		min_qty: r.min_qty,
		rate: r.last_purchase_rate,
		reorder_qty: r.reorder_qty,
		qty: 0,
	}));
	// packs and boxes are only a way to type the quantity: the order line stays in the stock unit
	function from_packs(control, fieldname) {
		const row = control.doc;
		const size = fieldname === "qty_pk" ? row.pack_size : row.box_size;
		if (flt(row[fieldname]) && !size) {
			row[fieldname] = 0;
			control.grid_row.refresh_field(fieldname);
			frappe.show_alert({
				message: __("{0}: set the {1} size on the item first (Units of Measure).", [
					row.item_code,
					__(fieldname === "qty_pk" ? "Pack" : "Box"),
				]),
				indicator: "orange",
			});
			return;
		}
		row.qty = flt(row.qty_pk) * flt(row.pack_size) + flt(row.qty_box) * flt(row.box_size);
		control.grid_row.refresh_field("qty");
	}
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
					"{0} item(s). Stock in {1}. Type a number of packs (QTYPK) or boxes (QTYBOX), or the quantity to order; lines left at 0 are ignored.",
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
					{ fieldtype: "Data", fieldname: "item_name", label: __("Item"), read_only: 1, in_list_view: 1, columns: 2 },
					{ fieldtype: "Int", fieldname: "qty_pk", label: "QTYPK", formatter: count_of("pack_size"), in_list_view: 1, columns: 1, onchange() { from_packs(this, "qty_pk"); } },
					{ fieldtype: "Int", fieldname: "qty_box", label: "QTYBOX", formatter: count_of("box_size"), in_list_view: 1, columns: 1, onchange() { from_packs(this, "qty_box"); } },
					{ fieldtype: "Data", fieldname: "uom", label: __("UOM"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Float", fieldname: "stock", label: __("In stock"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Float", fieldname: "min_qty", label: __("Minimum"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Currency", fieldname: "rate", label: __("Last price"), read_only: 1, in_list_view: 1, columns: 1 },
					{ fieldtype: "Float", fieldname: "qty", label: __("To order"), in_list_view: 1, columns: 1 },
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
				frm.refresh_field("items"); // the new row must exist on screen before its values change
				await frappe.model.set_value(row.doctype, row.name, "item_code", r.item_code);
				// stock, minimum and the typed quantity are in the stock unit, so the line must be too
				if (row.uom !== r.uom) await frappe.model.set_value(row.doctype, row.name, "uom", r.uom);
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

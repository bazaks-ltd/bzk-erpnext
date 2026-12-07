// Supplier Items module: main supplier + other suppliers on the Item form and in quick entry.
// Loaded through doctype_js (hooks_ext.py). Does nothing on sites where the module is off.
frappe.provide("erpnext.supplier_items");

erpnext.supplier_items.render_item_suppliers = function (frm) {
	const field = frm.fields_dict.custom_main_supplier;
	if (!field) return;
	field.$wrapper.find(".supplier-items-others").remove();
	const main = frm.doc.custom_main_supplier;
	const others = (frm.doc.supplier_items || []).filter((r) => r.supplier && r.supplier !== main);
	const can_edit = frm.perm[0] && frm.perm[0].write && !frm.is_new();

	const $box = $('<div class="supplier-items-others" style="margin: -8px 0 16px"></div>');
	$box.append(`<span class="text-muted small">${__("Other suppliers")} : </span>`);
	if (!others.length) $box.append(`<span class="text-muted small">${__("none")}</span> `);
	others.forEach((row) => {
		const $pill = $(
			`<span class="indicator-pill no-indicator-dot gray" style="margin-right: 6px">${frappe.utils.escape_html(row.supplier)}</span>`
		);
		if (can_edit) {
			$(`<a class="text-muted" style="margin-left: 6px" title="${__("Remove")}">&times;</a>`)
				.on("click", () => {
					frm.doc.supplier_items = frm.doc.supplier_items.filter((r) => r.name !== row.name);
					frm.refresh_field("supplier_items");
					frm.dirty();
					erpnext.supplier_items.render_item_suppliers(frm);
				})
				.appendTo($pill);
		}
		$box.append($pill);
	});
	if (can_edit) {
		$(`<a class="small" style="margin-left: 4px">+ ${__("Add a supplier")}</a>`)
			.on("click", () => {
				frappe.prompt(
					{ fieldname: "supplier", label: __("Supplier"), fieldtype: "Link", options: "Supplier", reqd: 1 },
					(values) => {
						const known = (frm.doc.supplier_items || []).some((r) => r.supplier === values.supplier);
						if (known || values.supplier === frm.doc.custom_main_supplier) return;
						if (!frm.doc.custom_main_supplier) {
							frm.set_value("custom_main_supplier", values.supplier);
						} else {
							frm.add_child("supplier_items", { supplier: values.supplier });
							frm.refresh_field("supplier_items");
							frm.dirty();
						}
						erpnext.supplier_items.render_item_suppliers(frm);
					},
					__("Add a supplier"),
					__("Add")
				);
			})
			.appendTo($box);
	}
	field.$wrapper.append($box);
};

frappe.ui.form.on("Item", {
	refresh(frm) {
		erpnext.supplier_items.render_item_suppliers(frm);
	},
	custom_main_supplier(frm) {
		erpnext.supplier_items.render_item_suppliers(frm);
	},
});

frappe.ui.form.on("Item Supplier", {
	supplier(frm) {
		erpnext.supplier_items.render_item_suppliers(frm);
	},
	supplier_items_remove(frm) {
		erpnext.supplier_items.render_item_suppliers(frm);
	},
});

// Quick entry: remember the supplier of the last item created, so a delivery of ten new items
// from one supplier needs no retyping. Only when no other app defines its own Item quick entry.
if (!frappe.ui.form.ItemQuickEntryForm) {
	frappe.ui.form.ItemQuickEntryForm = class ItemQuickEntryForm extends frappe.ui.form.QuickEntryForm {
		check_quick_entry_doc() {
			super.check_quick_entry_doc();
			const last = erpnext.supplier_items.last_supplier;
			if (last && frappe.meta.has_field("Item", "custom_main_supplier") && !this.doc.custom_main_supplier) {
				this.doc.custom_main_supplier = last;
			}
		}
		insert() {
			const field = this.fields_dict && this.fields_dict.custom_main_supplier;
			if (field) erpnext.supplier_items.last_supplier = field.get_value() || null;
			return super.insert();
		}
	};
}

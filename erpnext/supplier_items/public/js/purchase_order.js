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
		item_name: r.item_name || r.item_code,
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
	const is_low = (r) => r.min_qty > 0 && r.stock < r.min_qty;
	const low_count = all.filter(is_low).length;
	const esc = (value) => frappe.utils.escape_html(String(value ?? ""));
	const number = (value) => format_number(value, null, value % 1 ? 3 : 0);

	// Our own full-width table: the standard form grid cuts long names and shows only a few products.
	const d = new frappe.ui.Dialog({
		title: __("Items of {0}", [frm.doc.supplier]),
		size: "extra-large",
		fields: [{ fieldtype: "HTML", fieldname: "body" }],
		primary_action_label: __("Add to order"),
		async primary_action() {
			const picked = all.filter((r) => flt(r.qty) > 0);
			if (!picked.length) {
				frappe.msgprint(__("Type at least one quantity."));
				return;
			}
			d.get_primary_btn().prop("disabled", true);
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

	// "×216" under the box: the units in one pack or box; a dash when the item has no size yet
	const count_input = (r, i, field, size) =>
		size
			? `<input type="number" min="0" step="1" inputmode="numeric" data-i="${i}" data-field="${field}" value="${r[field] || ""}">
				<small>×${number(size)}</small>`
			: `<span class="text-muted" title="${esc(
					__("{0}: set the {1} size on the item first (Units of Measure).", [
						r.item_code,
						__(field === "qty_pk" ? "Pack" : "Box"),
					])
			  )}">–</span>`;
	const body = d.fields_dict.body.$wrapper;
	body.html(`
		<div class="si-top">
			<input type="search" class="form-control si-search" placeholder="${esc(__("Search or scan an item"))}">
			${
				low_count
					? `<label><input type="checkbox" class="si-low"> ${esc(__("Only items under the minimum ({0})", [low_count]))}</label>`
					: ""
			}
			<span class="text-muted">${esc(__("{0} item(s)", [all.length]))} · ${esc(warehouse || "-")}</span>
		</div>
		${
			already.size
				? `<p class="text-warning">${esc(__("Already in the order: {0}", [[...already].join(", ")]))}</p>`
				: ""
		}
		<div class="si-scroll"><table class="si-table">
			<thead><tr>
				<th class="si-name">${esc(__("Item"))}</th><th>QTYPK</th><th>QTYBOX</th><th>${esc(__("To order"))}</th>
				<th>${esc(__("UOM"))}</th><th>${esc(__("In stock"))}</th><th>${esc(__("Minimum"))}</th><th>${esc(__("Last price"))}</th>
			</tr></thead>
			<tbody>${all
				.map(
					(r, i) => `<tr data-row="${i}">
						<td class="si-name">${esc(r.item_name)}<small>${esc(r.item_code)}</small></td>
						<td>${count_input(r, i, "qty_pk", r.pack_size)}</td>
						<td>${count_input(r, i, "qty_box", r.box_size)}</td>
						<td><input type="number" min="0" step="any" inputmode="decimal" data-i="${i}" data-field="qty"></td>
						<td>${esc(r.uom)}</td>
						<td class="${is_low(r) ? "text-danger" : ""}">${number(r.stock)}</td>
						<td>${number(r.min_qty)}</td>
						<td>${format_currency(r.rate, frm.doc.currency)}</td>
					</tr>`
				)
				.join("")}</tbody>
		</table></div>`);

	const qty_input = (i) => body.find(`input[data-i="${i}"][data-field="qty"]`);
	const mark = (i) => body.find(`tr[data-row="${i}"]`).toggleClass("si-picked", flt(all[i].qty) > 0);
	function filter_rows() {
		const words = (body.find(".si-search").val() || "").toLowerCase().split(/\s+/).filter(Boolean);
		const only = body.find(".si-low").is(":checked");
		all.forEach((r, i) => {
			const text = `${r.item_code} ${r.item_name}`.toLowerCase();
			const show = words.every((w) => text.includes(w)) && (!only || is_low(r));
			body.find(`tr[data-row="${i}"]`).toggle(show);
		});
	}
	body.on("input", ".si-search", filter_rows);
	body.on("change", ".si-low", function () {
		if (this.checked) {
			all.forEach((r, i) => {
				if (!is_low(r) || r.qty) return;
				r.qty = r.reorder_qty || Math.max(r.min_qty - r.stock, 0);
				qty_input(i).val(r.qty || "");
				mark(i);
			});
		}
		filter_rows();
	});
	// packs and boxes are only a way to type the quantity: the order line stays in the stock unit
	body.on("input", "input[data-field]", function () {
		const i = cint(this.dataset.i);
		const r = all[i];
		r[this.dataset.field] = flt(this.value);
		if (this.dataset.field !== "qty") {
			r.qty = r.qty_pk * flt(r.pack_size) + r.qty_box * flt(r.box_size);
			qty_input(i).val(r.qty || "");
		}
		mark(i);
	});
	// Enter goes to the same box on the next product shown
	body.on("keydown", "input[data-field]", function (e) {
		if (e.key !== "Enter") return;
		e.preventDefault();
		e.stopPropagation();
		$(this).closest("tr").nextAll("tr:visible").find(`input[data-field="${this.dataset.field}"]`).first().focus().select();
	});

	d.$wrapper.addClass("supplier-items-dialog");
	d.$wrapper.find(".modal-dialog").css("max-width", "min(1500px, 96vw)");
	d.$wrapper.append(`<style>
		.supplier-items-dialog .modal-body > *, .supplier-items-dialog .form-layout, .supplier-items-dialog .form-page,
		.supplier-items-dialog .form-section, .supplier-items-dialog .section-body, .supplier-items-dialog .form-column {
			max-width: none !important; width: 100%; margin-left: 0; margin-right: 0; padding-left: 0; padding-right: 0;
		}
		.supplier-items-dialog .modal-body { padding: 12px 20px; }
		.supplier-items-dialog .si-table td:not(.si-name) small { display: inline-block; width: 40px; text-align: left; margin-left: 4px; }
		.supplier-items-dialog .si-top { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; margin-bottom: 8px; }
		.supplier-items-dialog .si-top label { margin: 0; }
		.supplier-items-dialog .si-search { max-width: 340px; }
		.supplier-items-dialog .si-scroll { max-height: calc(100vh - 260px); overflow: auto; }
		.supplier-items-dialog .si-table { width: 100%; }
		.supplier-items-dialog .si-table th { position: sticky; top: 0; background: var(--modal-bg, var(--card-bg)); }
		.supplier-items-dialog .si-table th, .supplier-items-dialog .si-table td {
			padding: 4px 8px; text-align: right; white-space: nowrap; border-bottom: 1px solid var(--border-color);
		}
		.supplier-items-dialog .si-table .si-name { text-align: left; white-space: normal; width: 100%; min-width: 220px; }
		.supplier-items-dialog .si-table td.si-name { font-size: var(--text-lg); font-weight: 500; }
		.supplier-items-dialog .si-table small { display: block; color: var(--text-muted); font-size: var(--text-xs); font-weight: 400; }
		.supplier-items-dialog .si-table input {
			width: 80px; text-align: right; padding: 4px 6px; border: 1px solid var(--border-color);
			border-radius: var(--border-radius); background: var(--control-bg); color: var(--text-color);
		}
		.supplier-items-dialog tr.si-picked td { background: var(--highlight-color); }
	</style>`);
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

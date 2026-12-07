// Supplier Items module: the "Items" tab of the Supplier form.
frappe.provide("erpnext.supplier_items");

erpnext.supplier_items.render_supplier_tab = async function (frm) {
	const field = frm.fields_dict.custom_items_html;
	if (!field) return;
	const $w = field.$wrapper.empty();
	if (frm.is_new()) {
		$w.html(`<p class="text-muted">${__("Save the supplier first, then add its items.")}</p>`);
		return;
	}
	const supplier = frm.doc.name;
	const [overview, list] = await Promise.all([
		frappe.xcall("erpnext.supplier_items.api.get_overview", { supplier }),
		frappe.xcall("erpnext.supplier_items.api.get_items", { supplier, view: "mine", page_length: 200 }),
	]);
	if (frm.doc.name !== supplier) return;
	const esc = frappe.utils.escape_html;
	const tab = frm.fields_dict.custom_items_tab;
	if (tab && tab.tab_link) tab.tab_link.find(".nav-link, a").first().text(`${__("Items")} (${overview.mine})`);

	const $head = $(`<div class="flex justify-between align-center" style="margin-bottom: 12px; gap: 8px; flex-wrap: wrap">
		<div><b>${__("{0} item(s)", [overview.mine])}</b>${
			overview.low ? ` · <span class="text-warning">${__("{0} under the minimum", [overview.low])}</span>` : ""
		}</div><div class="si-actions"></div></div>`).appendTo($w);
	const $actions = $head.find(".si-actions");
	if (overview.can_write) {
		$(`<button class="btn btn-default btn-sm" style="margin-right: 8px">${__("Add items")}</button>`)
			.on("click", () => {
				frappe.route_options = { supplier, view: "none" };
				frappe.set_route("supplier-items");
			})
			.appendTo($actions);
	}
	if (frappe.model.can_create("Purchase Order") && overview.mine) {
		$(`<button class="btn btn-primary btn-sm">${__("Order from this supplier")}</button>`)
			.on("click", () => {
				erpnext.supplier_items.open_order_list = true;
				frappe.new_doc("Purchase Order", { supplier });
			})
			.appendTo($actions);
	}

	if (!list.rows.length) {
		$w.append(
			`<p class="text-muted">${__("No item is linked to this supplier yet. Click Add items and tick its items.")}</p>`
		);
		return;
	}
	const $table = $(`<table class="table table-bordered table-hover" style="background: var(--card-bg)"><thead><tr>
		<th>${__("Code")}</th><th>${__("Item")}</th><th>${__("Item Group")}</th>
		<th class="text-right">${__("In stock")}</th><th>${__("Main Supplier")}</th><th></th></tr></thead><tbody></tbody></table>`);
	list.rows.forEach((r) => {
		const is_main = r.main_supplier === supplier;
		const $tr = $(`<tr>
			<td><a href="/app/item/${encodeURIComponent(r.item_code)}">${esc(r.item_code)}</a></td>
			<td>${esc(r.item_name || "")}</td><td>${esc(r.item_group || "")}</td>
			<td class="text-right">${format_number(r.stock, null, 0)}</td>
			<td>${is_main ? "★" : esc(r.main_supplier || "")}</td><td class="text-right"></td></tr>`);
		if (overview.can_write) {
			$(`<a class="small text-muted">${__("Unlink")}</a>`)
				.on("click", () => {
					frappe
						.xcall("erpnext.supplier_items.api.unlink_items", { supplier, items: [r.item_code] })
						.then(() => erpnext.supplier_items.render_supplier_tab(frm));
				})
				.appendTo($tr.find("td").last());
		}
		$table.find("tbody").append($tr);
	});
	$w.append($table);
	if (list.count > list.rows.length) {
		$w.append(
			`<p class="text-muted small">${__("Showing {0} of {1}. Open Add items to see them all.", [
				list.rows.length,
				list.count,
			])}</p>`
		);
	}
};

frappe.ui.form.on("Supplier", {
	refresh(frm) {
		erpnext.supplier_items.render_supplier_tab(frm);
	},
});

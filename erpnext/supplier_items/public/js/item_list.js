// Supplier Items module: "Set Supplier" for ticked items and a shortcut to the page, on the Item list.
(function () {
	// Redraw only the linked rows. listview.refresh() redraws every loaded row, which blocks the browser for
	// seconds when the whole catalogue is on screen ("Page unresponsive").
	function update_rows(listview, names) {
		const request = listview.get_call_args();
		Object.assign(request.args, {
			filters: [...request.args.filters, ["Item", "name", "in", names]],
			start: 0,
			page_length: names.length,
		});
		return frappe.call(request).then(({ message }) => {
			const rows = message && message.keys ? frappe.utils.dict(message.keys, message.values) : [];
			const fresh = new Map(rows.map((d) => [cstr(d.name), d]));
			const wanted = new Set(names);
			const widths = JSON.stringify(listview.column_max_widths);
			const replaced = [];
			let removed = false;

			listview.$result.find(".list-row-checkbox").each((_, box) => {
				const name = cstr(unescape($(box).data().name));
				if (!wanted.has(name)) return;
				const $row = $(box).closest(".list-row-container");
				const index = listview.data.findIndex((d) => cstr(d.name) === name);
				const doc = fresh.get(name);
				if (!doc) {
					// it no longer matches the filters, e.g. "no main supplier"
					$row.remove();
					if (index > -1) listview.data.splice(index, 1);
					removed = true;
					return;
				}
				doc._idx = listview.data[index]._idx;
				listview.data[index] = doc;
				const $new = $(listview.get_list_row_html(doc));
				if ($row.find(".level-right").hasClass("border-0")) $new.find(".level-right").addClass("border-0");
				$row.replaceWith($new);
				replaced.push($new);
			});

			if (JSON.stringify(listview.column_max_widths) !== widths) {
				// a longer value widened a column: realign all rows
				listview.apply_column_widths();
			} else if (!listview.list_view_settings?.disable_scrolling) {
				Object.entries(listview.column_max_widths).forEach(([field, width]) => {
					replaced.forEach(($new) =>
						$new.find(`.level-left .list-row-col.${field}`).css({ width, flex: `1 0 ${width}px` })
					);
				});
			}
			listview.on_row_checked();
			if (removed) {
				listview.render_count();
				if (!listview.data.length) listview.refresh();
			}
		});
	}

	function set_supplier(listview, supplier, items) {
		// our own saves come back as realtime "list_update" events, which redraw the whole list too
		clearTimeout(listview.supplier_items_timer);
		listview.disable_list_update = true;
		frappe.call({
			method: "erpnext.supplier_items.api.link_items",
			args: { supplier, items, mode: "main" },
			freeze: true,
			callback: (r) => {
				frappe.hide_progress();
				frappe.show_alert({
					message: __("{0} item(s) linked to {1}", [r.message.done, supplier]),
					indicator: "green",
				});
				if (listview.view_name === "List") update_rows(listview, items);
				else listview.refresh();
			},
			always: () => {
				listview.supplier_items_timer = setTimeout(() => (listview.disable_list_update = false), 3000);
			},
		});
	}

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
				(values) => set_supplier(listview, values.supplier, items),
				__("Set Supplier"),
				__("Link")
			);
		});
	};
})();

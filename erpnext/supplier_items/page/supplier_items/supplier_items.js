// Page "Suppliers and Items": pick a supplier, search or scan items, tick to link or unlink.
frappe.pages["supplier-items"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({ parent: wrapper, title: __("Suppliers and Items"), single_column: true });
	wrapper.supplier_items = new SupplierItemsPage(page);
};

frappe.pages["supplier-items"].on_page_show = function (wrapper) {
	if (wrapper.supplier_items) wrapper.supplier_items.apply_route_options();
};

const API = "erpnext.supplier_items.api.";
const PAGE_LENGTH = 50;

class SupplierItemsPage {
	constructor(page) {
		this.page = page;
		this.view = "none";
		this.start = 0;
		this.rows = [];
		this.checked = new Set();
		this.overview = {};
		this.undo_states = null;
		this.make();
	}

	make() {
		this.$body = $(`<div class="supplier-items-page">
			<style>
				.supplier-items-page { padding: 16px 20px 0; }
				.supplier-items-page .si-filters { align-items: center; }
				.supplier-items-page .si-filters .frappe-control .form-group { margin-bottom: 0; }
				.supplier-items-page .si-filters .frappe-control .control-label, .supplier-items-page .si-filters .frappe-control .help-box { display: none; }
				.supplier-items-page .si-top .frappe-control .form-group { margin-bottom: 0; }
				.supplier-items-page .si-top .frappe-control .help-box { display: none; }
				.supplier-items-page .si-top { display: flex; gap: 16px; align-items: flex-end; flex-wrap: wrap; margin-bottom: 12px; }
				.supplier-items-page .si-top .frappe-control { margin-bottom: 0; min-width: 260px; }
				.supplier-items-page .si-progress { flex: 1; min-width: 220px; }
				.supplier-items-page .si-bar { height: 8px; border-radius: 4px; background: var(--gray-200, #eee); overflow: hidden; margin-top: 4px; }
				.supplier-items-page .si-bar > div { height: 100%; background: var(--green-500, #28a745); }
				.supplier-items-page .si-tabs .btn { margin-right: 6px; }
				.supplier-items-page .si-filters { display: flex; gap: 12px; flex-wrap: wrap; margin: 12px 0; }
				.supplier-items-page .si-search { flex: 2; min-width: 240px; }
				.supplier-items-page .si-filters .frappe-control { margin-bottom: 0; flex: 1; min-width: 200px; }
				.supplier-items-page table { background: var(--card-bg); }
				.supplier-items-page td.si-check, .supplier-items-page th.si-check { width: 36px; text-align: center; }
				.supplier-items-page tr.si-row { cursor: pointer; }
				.supplier-items-page .si-actionbar { position: sticky; bottom: 0; background: var(--bg-color); padding: 10px 0; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; border-top: 1px solid var(--border-color); }
				.supplier-items-page .si-empty { padding: 32px; text-align: center; color: var(--text-muted); }
			</style>
			<div class="si-top">
				<div class="si-supplier"></div>
				<div class="si-progress"><div class="si-progress-text small text-muted"></div><div class="si-bar"><div style="width:0"></div></div></div>
			</div>
			<div class="si-tabs"></div>
			<div class="si-filters">
				<input type="text" class="form-control si-search" placeholder="${__("Search or scan an item")}">
				<div class="si-group"></div>
			</div>
			<div class="si-hint small text-muted"></div>
			<div class="si-list"></div>
			<div class="si-more text-center" style="margin: 8px 0"></div>
			<div class="si-actionbar"></div>
		</div>`).appendTo(this.page.main);

		this.supplier = frappe.ui.form.make_control({
			parent: this.$body.find(".si-supplier"),
			df: {
				fieldtype: "Link",
				options: "Supplier",
				fieldname: "supplier",
				label: __("Supplier"),
				change: () => {
					const value = this.supplier.get_value() || null;
					if (value === this.current_supplier) return;
					this.current_supplier = value;
					if (value && this.view !== "none") this.view = "mine";
					this.reload();
				},
			},
			render_input: true,
		});
		this.group = frappe.ui.form.make_control({
			parent: this.$body.find(".si-group"),
			df: {
				fieldtype: "Link",
				options: "Item Group",
				fieldname: "item_group",
				placeholder: __("Item Group"),
				change: () => {
					const value = this.group.get_value() || null;
					if (value === this.current_group) return;
					this.current_group = value;
					this.reload();
				},
			},
			render_input: true,
		});

		const $search = this.$body.find(".si-search");
		$search.on(
			"input",
			frappe.utils.debounce(() => this.reload(), 350)
		);
		$search.on("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				this.scan($search.val());
			}
		});

		this.page.set_secondary_action(__("Import from Excel"), () => {
			frappe.new_doc("Data Import", { reference_doctype: "Item", import_type: "Update Existing Records" });
		});
		this.apply_route_options();
	}

	apply_route_options() {
		const options = frappe.route_options;
		frappe.route_options = null;
		if (options && options.supplier) {
			this.view = options.view || "mine";
			this.current_supplier = options.supplier;
			this.supplier.set_value(options.supplier);
		}
		this.reload();
	}

	get search() {
		return this.$body.find(".si-search").val();
	}

	async reload() {
		// the last batch stays undoable while the user changes view or filters
		this.start = 0;
		this.rows = [];
		this.checked.clear();
		await this.load();
	}

	async load() {
		const supplier = this.current_supplier || null;
		const token = (this.token = (this.token || 0) + 1);
		let overview, list;
		try {
			[overview, list] = await Promise.all([
				frappe.xcall(API + "get_overview", { supplier }),
				frappe.xcall(API + "get_items", {
					supplier,
					view: this.view,
					search: this.search,
					item_group: this.current_group || null,
					start: this.start,
					page_length: PAGE_LENGTH,
				}),
			]);
		} catch (e) {
			this.$body.find(".si-list").html(`<div class="si-empty">${__("This page is not available on this site.")}</div>`);
			return;
		}
		if (token !== this.token) return;
		this.overview = overview;
		this.count = list.count;
		this.rows = this.rows.concat(list.rows);
		this.render();
	}

	render() {
		const o = this.overview;
		const esc = frappe.utils.escape_html;
		const supplier = this.current_supplier;

		this.$body
			.find(".si-progress-text")
			.text(__("{0} of {1} items have a supplier", [o.linked, o.total]));
		this.$body.find(".si-bar > div").css("width", (o.total ? (o.linked * 100) / o.total : 0) + "%");

		const tabs = [
			["mine", __("Their items"), supplier ? o.mine : null],
			["none", __("No supplier"), o.none],
			["all", __("All items"), o.total],
		];
		const $tabs = this.$body.find(".si-tabs").empty();
		tabs.forEach(([key, label, n]) => {
			$(`<button class="btn btn-sm ${this.view === key ? "btn-primary" : "btn-default"}">${label}${
				n === null ? "" : ` (${n})`
			}</button>`)
				.prop("disabled", key === "mine" && !supplier)
				.on("click", () => {
					this.view = key;
					this.reload();
				})
				.appendTo($tabs);
		});

		const $hint = this.$body.find(".si-hint").empty();
		if (!supplier) {
			$hint.text(
				o.none
					? __("{0} items have no supplier yet. Choose a supplier, then tick its items.", [o.none])
					: __("Choose a supplier to see its items.")
			);
		} else if (this.view === "mine" && o.low) {
			$hint.html(`<span class="text-warning">${__("{0} under the minimum", [o.low])}</span>`);
		}

		const $list = this.$body.find(".si-list").empty();
		if (!this.rows.length) {
			let message = __("No item found.");
			if (this.view === "mine" && supplier && !this.search && !this.current_group) {
				message = __("No item is linked to {0} yet. Open No supplier and tick its items.", [esc(supplier)]);
			} else if (this.view === "none" && !this.search && !this.current_group) {
				message = __("Every item has a supplier.");
			}
			$list.html(`<div class="si-empty">${message}</div>`);
		} else {
			const $table = $(`<table class="table table-bordered table-hover"><thead><tr>
				<th class="si-check"><input type="checkbox" class="si-all"></th>
				<th>${__("Code")}</th><th>${__("Item")}</th><th>${__("Item Group")}</th>
				<th class="text-right">${__("In stock")}</th><th>${__("Main Supplier")}</th><th>${__("Other suppliers")}</th>
				</tr></thead><tbody></tbody></table>`);
			const $tbody = $table.find("tbody");
			this.rows.forEach((r) => {
				const main =
					r.main_supplier && r.main_supplier === supplier
						? `★ ${esc(r.main_supplier)}`
						: esc(r.main_supplier || "—");
				$(`<tr class="si-row" data-item="${esc(r.item_code)}">
					<td class="si-check"><input type="checkbox" ${this.checked.has(r.item_code) ? "checked" : ""}></td>
					<td><a href="/app/item/${encodeURIComponent(r.item_code)}" class="si-link">${esc(r.item_code)}</a></td>
					<td>${esc(r.item_name || "")}</td><td>${esc(r.item_group || "")}</td>
					<td class="text-right">${format_number(r.stock, null, 0)}</td>
					<td>${main}</td><td>${esc((r.others || []).join(", ") || "—")}</td></tr>`).appendTo($tbody);
			});
			$table.on("click", "tr.si-row", (e) => {
				if ($(e.target).is("a.si-link")) return;
				const $tr = $(e.currentTarget);
				const item = String($tr.data("item"));
				const $box = $tr.find("input[type=checkbox]");
				if (!$(e.target).is("input")) $box.prop("checked", !$box.prop("checked"));
				$box.prop("checked") ? this.checked.add(item) : this.checked.delete(item);
				this.render_actions();
			});
			$table.find(".si-all").on("change", (e) => {
				const on = $(e.target).prop("checked");
				this.rows.forEach((r) => (on ? this.checked.add(r.item_code) : this.checked.delete(r.item_code)));
				$table.find("tbody input[type=checkbox]").prop("checked", on);
				this.render_actions();
			});
			$list.append($table);
		}

		const $more = this.$body.find(".si-more").empty();
		if (this.rows.length < this.count) {
			$more.append(
				`<span class="text-muted small" style="margin-right: 8px">${__("Showing {0} of {1}", [
					this.rows.length,
					this.count,
				])}</span>`
			);
			$(`<button class="btn btn-default btn-xs">${__("Show more")}</button>`)
				.on("click", () => {
					this.start = this.rows.length;
					this.load();
				})
				.appendTo($more);
		}
		this.render_actions();
	}

	render_actions() {
		const $bar = this.$body.find(".si-actionbar").empty();
		const supplier = this.current_supplier;
		const n = this.checked.size;
		const esc = frappe.utils.escape_html;
		if (!this.overview.can_write) {
			$bar.append(`<span class="text-muted small">${__("You can see the links but not change them.")}</span>`);
			return;
		}
		$bar.append(`<span class="text-muted small" style="margin-right: 8px">${__("{0} ticked", [n])}</span>`);
		const button = (label, cls, handler) =>
			$(`<button class="btn btn-sm ${cls}">${label}</button>`)
				.prop("disabled", !n || !supplier)
				.on("click", handler)
				.appendTo($bar);
		button(__("Link to {0}", [esc(supplier || "…")]), "btn-primary", () => this.link());
		button(__("Add as other supplier"), "btn-default", () => this.run("link_items", { mode: "other" }));
		button(__("Unlink"), "btn-default", () => this.run("unlink_items", {}));
		if (this.undo_states && this.undo_states.length) {
			$(`<button class="btn btn-sm btn-default">${__("Undo")} (${this.undo_states.length})</button>`)
				.on("click", () => this.undo())
				.appendTo($bar);
		}
	}

	link() {
		const supplier = this.current_supplier;
		const taken = this.rows.filter(
			(r) => this.checked.has(r.item_code) && r.main_supplier && r.main_supplier !== supplier
		);
		if (!taken.length) return this.run("link_items", { mode: "main" });
		const names = [...new Set(taken.map((r) => r.main_supplier))].join(", ");
		const d = new frappe.ui.Dialog({
			title: __("Already linked"),
			fields: [
				{
					fieldtype: "HTML",
					options: `<p>${__(
						"{0} item(s) already have a main supplier ({1}). Replace it with {2}, or add {2} as another supplier?",
						[taken.length, frappe.utils.escape_html(names), frappe.utils.escape_html(supplier)]
					)}</p>`,
				},
			],
			primary_action_label: __("Add as other supplier"),
			primary_action: () => {
				d.hide();
				const others = taken.map((r) => r.item_code);
				const free = [...this.checked].filter((c) => !others.includes(c));
				this.run("link_items", { mode: "other" }, others).then(() => {
					if (free.length) return this.run("link_items", { mode: "main" }, free, true);
				});
			},
			secondary_action_label: __("Replace the main supplier"),
			secondary_action: () => {
				d.hide();
				this.run("link_items", { mode: "main" });
			},
		});
		d.show();
	}

	async run(method, extra, items, append_undo) {
		const supplier = this.current_supplier;
		items = items || [...this.checked];
		if (!supplier || !items.length) return;
		const r = await frappe.xcall(API + method, Object.assign({ supplier, items }, extra));
		frappe.hide_progress();
		this.undo_states = append_undo ? (this.undo_states || []).concat(r.previous) : r.previous;
		const message =
			method === "unlink_items"
				? __("{0} item(s) unlinked from {1}", [r.done, supplier])
				: __("{0} item(s) linked to {1}", [r.done, supplier]);
		frappe.show_alert({ message, indicator: "green" });
		if (r.failed.length) {
			frappe.msgprint({
				title: __("Not changed"),
				message: r.failed.map((f) => `${frappe.utils.escape_html(f.item_code)} : ${f.error}`).join("<br>"),
			});
		}
		await this.reload();
	}

	async undo() {
		const states = this.undo_states;
		this.undo_states = null;
		const r = await frappe.xcall(API + "restore", { states });
		frappe.hide_progress();
		frappe.show_alert({ message: __("{0} item(s) put back", [r.done]), indicator: "blue" });
		await this.reload();
	}

	async scan(code) {
		code = (code || "").trim();
		if (!code) return;
		const supplier = this.current_supplier;
		const item = await frappe.xcall(API + "scan", { code });
		if (!item) return; // not a barcode or item code: the typed text stays a search
		if (!supplier || !this.overview.can_write) return;
		if (item.main_supplier === supplier) {
			frappe.show_alert({ message: __("{0} is already linked to {1}", [item.item_name, supplier]), indicator: "blue" });
		} else {
			const mode = item.main_supplier ? "other" : "main";
			await this.run("link_items", { mode }, [item.item_code]);
		}
		this.$body.find(".si-search").val("").focus();
		await this.reload();
	}
}

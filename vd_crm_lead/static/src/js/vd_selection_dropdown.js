/** @odoo-module **/
/**
 * Custom Selection widget — render giống Many2one (input + custom dropdown)
 * thay vì native <select>. Mục đích:
 *   - Empty state: input hiển thị placeholder mờ italic native
 *   - Click → dropdown CHỈ hiện options thật, KHÔNG có dòng kịch bản
 *   - Chọn → đóng dropdown, value hiển thị trong input
 *
 * Dùng: <field name="vd_intake_position" widget="vd_selection_dropdown"
 *              placeholder="Vị trí công trình là mặt tiền hay trong hẻm ạ?"/>
 */

import { Component, useState, useRef, useEffect, onMounted, onWillUnmount } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { standardFieldProps } from "@web/views/fields/standard_field_props";
import { useService } from "@web/core/utils/hooks";
import { getFieldDomain } from "@web/model/relational_model/utils";

export class VdSelectionDropdown extends Component {
    static template = "vd_crm_lead.VdSelectionDropdown";
    static props = {
        ...standardFieldProps,
        placeholder: { type: String, optional: true },
        // filterField: tên field khác trên record. Dựa vào value của field đó,
        //              ta lookup filterMap để lấy danh sách option keys cho phép.
        filterField: { type: String, optional: true },
        // filterMap: { kindValue: [allowedSubtypeKey, ...], ... }
        filterMap: { type: Object, optional: true },
        // extensible: cho phép user gõ value mới + bấm "+ Thêm" → tạo record
        //             vd.field.option mới rồi auto-select.
        extensible: { type: Boolean, optional: true },
        // exclude: các key KHÔNG hiện trong danh sách (vd ['mai_ton']).
        exclude: { type: Array, optional: true },
        // clickOnly: chỉ mở khi BẤM (không tự mở khi rê chuột) — dùng ở popup KH.
        clickOnly: { type: Boolean, optional: true },
    };

    setup() {
        this.state = useState({ open: false, search: "", localExtras: [] });
        this.rootRef = useRef("root");
        this.orm = useService("orm");
        this._onDocClick = (ev) => {
            if (this.rootRef.el && !this.rootRef.el.contains(ev.target)) {
                this.state.open = false;
            }
        };
        // Menu là position:fixed neo theo rect input → khi popup CUỘN, input trôi
        // mà menu đứng yên → lệch. Cuộn thì ĐÓNG menu (user 2026-09-05).
        this._onScrollClose = () => { if (this.state.open) this.state.open = false; };
        onMounted(() => {
            document.addEventListener("click", this._onDocClick, true);
            document.addEventListener("scroll", this._onScrollClose, true);
            // KHÔNG auto-open trên mount — sẽ trigger cho TẤT CẢ widgets cùng row
            // khi user add line / chọn row, gây menu stack chồng chéo.
            // Mở dropdown chỉ qua interaction explicit: onWrapperClick (user click).
        });
        onWillUnmount(() => {
            document.removeEventListener("click", this._onDocClick, true);
            document.removeEventListener("scroll", this._onScrollClose, true);
        });
    }

    /** Inline style cho menu — position:fixed neo theo bounding rect của root,
     *  thoát mọi overflow:hidden của parent (table cell / modal body). */
    get menuStyle() {
        if (!this.state.open || !this.rootRef.el) return "";
        const el = this.rootRef.el;
        const rect = el.getBoundingClientRect();
        // ZOOM FIX: menu là position:fixon TRONG container có CSS zoom (popup
        // intake). getBoundingClientRect() trả toạ độ VISUAL (đã nhân zoom),
        // nhưng top/left của fixed lại được diễn giải trong hệ toạ độ ĐÃ zoom
        // → menu nhảy sai chỗ. Chia toạ độ cho zoom (đo bằng rect.width/offsetWidth)
        // để sau khi zoom nhân lại đúng vị trí. Context không zoom → z=1, không đổi.
        const z = el.offsetWidth ? rect.width / el.offsetWidth : 1;
        const zoom = z > 0.1 && z < 10 ? z : 1;
        const spaceBelow = window.innerHeight - rect.bottom;
        const menuMaxH = 320;
        // Nếu không đủ chỗ phía dưới → flip lên trên
        const flipUp = spaceBelow < 200 && rect.top > spaceBelow;
        const topPx = flipUp ? rect.top - Math.min(menuMaxH, rect.top - 8) : rect.bottom + 2;
        const top = `${topPx / zoom}px`;
        const left = `${rect.left / zoom}px`;
        const minWidth = Math.max(rect.width, 200) / zoom;
        return `position: fixed; top: ${top}; left: ${left}; min-width: ${minWidth}px; max-width: calc(${100 / zoom}vw - 32px); max-height: ${menuMaxH / zoom}px; z-index: 10000;`;
    }

    get options() {
        const fieldDef = this.props.record.fields[this.props.name];
        const skip = this.props.exclude || [];
        const cur = this.props.record.data[this.props.name];
        const base = (fieldDef && fieldDef.selection ? fieldDef.selection : [])
            .filter(([k]) => k === cur || !skip.includes(k));
        // Merge local extras (vừa thêm qua "+ Thêm mới" trong session)
        for (const [k, l] of this.state.localExtras) {
            if (!base.find(([kk]) => kk === k)) base.push([k, l]);
        }

        // Lọc options theo filter_field + filter_map
        if (this.props.filterField && this.props.filterMap) {
            const parentVal = this.props.record.data[this.props.filterField];
            const allowed = this.props.filterMap[parentVal];
            if (Array.isArray(allowed)) {
                return base.filter(([key, _]) => allowed.includes(key));
            }
            return [];
        }
        return base;
    }

    get canAddNew() {
        if (!this.props.extensible) return false;
        const q = (this.state.search || "").trim();
        if (q.length < 2) return false;
        const lower = q.toLowerCase();
        // Ẩn nếu label trùng với option đã có
        return !this.options.some(
            ([_, l]) => (l || "").toLowerCase() === lower,
        );
    }

    async onAddNew() {
        const label = (this.state.search || "").trim();
        if (!label) return;
        try {
            const result = await this.orm.call(
                "vd.field.option",
                "quick_add",
                [this.props.record.resModel, this.props.name, label],
            );
            if (result && result.key) {
                this.state.localExtras.push([result.key, result.label]);
                this.selectOption(result.key);
            }
        } catch (e) {
            console.error("vd_selection_dropdown quick_add failed", e);
        }
    }

    get filteredOptions() {
        const q = (this.state.search || "").toLowerCase().trim();
        if (!q) return this.options;
        return this.options.filter(([_, label]) =>
            (label || "").toLowerCase().includes(q)
        );
    }

    get currentValue() {
        return this.props.record.data[this.props.name];
    }

    get currentLabel() {
        const opt = this.options.find((o) => o[0] === this.currentValue);
        return opt ? opt[1] : "";
    }

    get hasValue() {
        return Boolean(this.currentValue);
    }

    toggleOpen() {
        this.state.open = !this.state.open;
        if (this.state.open) this.state.search = "";
    }

    onMouseEnter() {
        if (this._closeTimer) { clearTimeout(this._closeTimer); this._closeTimer = null; }
        if (!this.state.open && !this.props.clickOnly) {
            this.state.open = true;
            this.state.search = "";
        }
    }

    onMouseLeave() {
        if (this._closeTimer) clearTimeout(this._closeTimer);
        this._closeTimer = setTimeout(() => { this.state.open = false; }, 200);
    }

    onWrapperClick(ev) {
        // Click bất kỳ vị trí nào trên wrapper (input, arrow, padding) → mở dropdown.
        // Skip nếu click vào button clear (nó tự xoá value).
        if (ev.target.closest(".o_vd_select_dd_clear")) return;
        if (!this.state.open) {
            this.state.open = true;
            this.state.search = "";
            // Focus input sau khi state update (đợi 1 tick để readonly attr bị remove)
            Promise.resolve().then(() => {
                const inp = this.rootRef.el?.querySelector(".o_vd_select_dd_input");
                inp?.focus();
            });
        }
    }

    onArrowClick(ev) {
        ev.stopPropagation();
        this.toggleOpen();
        if (this.state.open) {
            Promise.resolve().then(() => {
                const inp = this.rootRef.el?.querySelector(".o_vd_select_dd_input");
                inp?.focus();
            });
        }
    }

    onInputFocus() {
        // Khi list editable cell trao focus cho input (Tab key / autoEnter) → mở dropdown.
        if (!this.state.open) {
            this.state.open = true;
            this.state.search = "";
        }
    }

    onSearchInput(ev) {
        this.state.search = ev.target.value || "";
        if (!this.state.open) this.state.open = true;
    }

    onSearchKeydown(ev) {
        if (ev.key === "Escape") {
            this.state.open = false;
            ev.target.blur();
        } else if (ev.key === "Enter") {
            const filtered = this.filteredOptions;
            if (filtered.length > 0) {
                this.selectOption(filtered[0][0]);
                ev.preventDefault();
            } else if (this.canAddNew) {
                ev.preventDefault();
                this.onAddNew();
            }
        } else if (ev.key === "ArrowDown") {
            this.state.open = true;
        }
    }

    // AWAIT update trước khi lên lịch lưu — trước đây không await nên có lúc lưu
    // chạy trước khi giá trị kịp vào record.
    async selectOption(value) {
        this.state.open = false;
        this.state.search = "";
        await this.props.record.update({ [this.props.name]: value });
        try {
            if (window.__vdMarkManualOff) {
                await window.__vdMarkManualOff(this.props.record, this.props.name, false);
            }
        } catch (_) {}
        try { if (window.__vdCommitIntakeChange) window.__vdCommitIntakeChange(this.props.record, "sel-dd"); } catch (_) {}
    }

    async clearValue(ev) {
        ev.stopPropagation();
        await this.props.record.update({ [this.props.name]: false });
        // NV chủ động xoá → cấm onchange server tự điền lại.
        try {
            if (window.__vdMarkManualOff) {
                await window.__vdMarkManualOff(this.props.record, this.props.name, true);
            }
        } catch (_) {}
        try { if (window.__vdCommitIntakeChange) window.__vdCommitIntakeChange(this.props.record, "sel-dd-clear"); } catch (_) {}
    }
}

export const vdSelectionDropdownField = {
    component: VdSelectionDropdown,
    displayName: "Selection (dropdown như Many2one)",
    supportedTypes: ["selection"],
    extractProps: ({ attrs, options }) => ({
        placeholder: attrs.placeholder || "",
        filterField: (options && options.filter_field) || null,
        filterMap: (options && options.filter_map) || null,
        extensible: Boolean(options && options.extensible),
        exclude: (options && options.exclude) || [],
        clickOnly: Boolean(options && options.click_only),
    }),
};

registry.category("fields").add("vd_selection_dropdown", vdSelectionDropdownField);

// "Thái Nguyên" / "thai nguyen" / "THAI NG" → cùng 1 chuỗi so khớp.
const plain = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d").toLowerCase().trim();

/**
 * Many2one cùng giao diện + menu tự bù zoom như trên (popup KH: Tỉnh / Phường-Xã).
 * Mở menu → nạp TOÀN BỘ lựa chọn theo domain của field 1 lần, gõ để lọc tại chỗ
 * (không dấu vẫn khớp).
 */
export class VdM2oSelect extends VdSelectionDropdown {
    static props = {
        ...VdSelectionDropdown.props,
        domain: { optional: true },
        context: { type: Object, optional: true },
    };

    setup() {
        super.setup();
        this.state.items = [];
        useEffect((open) => { if (open) this.load(); }, () => [this.state.open]);
    }

    async load() {
        const field = this.props.record.fields[this.props.name];
        const domain = getFieldDomain(this.props.record, this.props.name, this.props.domain);
        const key = JSON.stringify(domain);
        if (key === this._loadedKey) return;
        this._loadedKey = key;
        this.state.items = await this.orm.call(field.relation, "name_search", [], {
            name: "", args: domain, limit: 2000, context: this.props.context,
        });
    }

    get filteredOptions() {
        const q = plain(this.state.search);
        return q ? this.state.items.filter(([, name]) => plain(name).includes(q)) : this.state.items;
    }

    get currentValue() {
        const v = this.props.record.data[this.props.name];
        return v ? v[0] : false;
    }

    get currentLabel() {
        const v = this.props.record.data[this.props.name];
        return v ? v[1] : "";
    }

    async selectOption(id) {
        const item = this.state.items.find(([i]) => i === id);
        this.state.open = false;
        this.state.search = "";
        await this.props.record.update({ [this.props.name]: item || false });
        window.__vdCommitIntakeChange?.(this.props.record, "m2o-dd");
    }
}

registry.category("fields").add("vd_m2o_select", {
    component: VdM2oSelect,
    displayName: "Many2one (dropdown gọn)",
    supportedTypes: ["many2one"],
    extractProps: ({ attrs, options }, dynamicInfo) => ({
        placeholder: attrs.placeholder || "",
        clickOnly: Boolean(options && options.click_only),
        domain: dynamicInfo.domain,
        context: dynamicInfo.context,
    }),
});

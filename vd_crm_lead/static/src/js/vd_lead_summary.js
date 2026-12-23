/** @odoo-module **/
/**
 * vd_lead_summary — THẺ KHÁCH HÀNG + TÓM TẮT THÔNG TIN TƯ VẤN ở cột trái popup KH
 * (ảnh mẫu user 2026-12-23).
 *
 * - Luôn hiện thẻ "KHÁCH HÀNG": tên · SĐT · địa chỉ.
 * - KH đã đủ thông tin (vd_intake_complete) → hiện tóm tắt gọn: Khởi công, Mẫu nhà,
 *   Kích thước, Loại đất, Loại móng, Quy mô, Công năng từng tầng + thẻ Ngân sách
 *   (so với Tổng báo giá). Lúc đó ẨN bảng nhập 11 bước (class o_vd_lsum_on trên
 *   .o_vd_summary_card); bấm "Sửa" → hiện lại bảng nhập, "Xong" → về tóm tắt.
 * - KH chưa đủ thông tin → chỉ thẻ KH, bảng nhập hiện như cũ.
 */
import { Component, useEffect, useRef, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { standardWidgetProps } from "@web/views/widgets/standard_widget_props";

// Tầng theo thứ tự hiển thị: [hậu tố field, nhãn, số tầng tối thiểu để có tầng đó]
const FLOORS = [
    ["1", "Tầng 1", 0], ["lung", "Lửng", -1], ["2", "Tầng 2", 2], ["3", "Tầng 3", 3],
    ["4", "Tầng 4", 4], ["5", "Tầng 5", 5], ["6", "Tầng 6", 6], ["7", "Tầng 7", 7],
    ["tum", "Tum", -2],
];
// Phụ phí mẫu nhà (vd_house_extra CSV) — khớp _VD_HOUSE_EXTRA bên Python.
const HOUSE_EXTRA = { "2mt": "2 mặt tiền", tcd_nhe: "Tân cổ điển nhẹ", tcd_nang: "Tân cổ điển nặng" };

export class VdLeadSummary extends Component {
    static template = "vd_crm_lead.VdLeadSummary";
    static props = { ...standardWidgetProps };

    setup() {
        this.state = useState({ editing: false });
        this.rootRef = useRef("root");
        useEffect(
            (on) => {
                const card = this.rootRef.el && this.rootRef.el.closest(".o_vd_summary_card");
                if (!card) {
                    return;
                }
                card.classList.toggle("o_vd_lsum_on", on);
                return () => card.classList.remove("o_vd_lsum_on");
            },
            () => [this.showSummary]
        );
    }

    get d() {
        return this.props.record.data;
    }
    get complete() {
        return !!this.d.vd_intake_complete;
    }
    get showSummary() {
        return this.complete && !this.state.editing;
    }
    toggleEdit() {
        this.state.editing = !this.state.editing;
    }

    sel(f) {
        const v = this.d[f];
        if (!v) {
            return "";
        }
        const opt = (this.props.record.fields[f].selection || []).find((o) => o[0] === v);
        return opt ? opt[1] : String(v);
    }
    m2o(f) {
        const v = this.d[f];
        return Array.isArray(v) ? v[1] || "" : (v && v.display_name) || "";
    }
    num(x) {
        return (Number(x) || 0).toLocaleString("vi-VN", { maximumFractionDigits: 1 });
    }
    money(x) {
        return Math.round(Number(x) || 0).toLocaleString("vi-VN");
    }

    get location() {
        return [this.m2o("vd_intake_district"), this.m2o("vd_intake_province_id")]
            .filter(Boolean).join(", ");
    }
    get floorsN() {
        return Number(this.d.vd_intake_floors_count) || parseInt(this.d.vd_intake_floors_select, 10) || 0;
    }
    get rows() {
        const d = this.d;
        const extra = String(d.vd_house_extra || "").split(",")
            .map((k) => HOUSE_EXTRA[k.trim()]).filter(Boolean);
        const w = d.vd_intake_house_width_m || d.vd_intake_width_m;
        const l = d.vd_intake_house_length_m || d.vd_intake_length_m;
        const n = this.floorsN;
        const scale = n
            ? `${n} tầng${d.vd_intake_has_lung ? " + lửng" : ""}${d.vd_intake_has_tum ? " + tum" : ""}`
            : "";
        return [
            { k: "start", icon: "fa-calendar", l: "Khởi công", v: d.vd_intake_timeline || "" },
            { k: "house", icon: "fa-home", l: "Mẫu nhà", v: [this.sel("vd_intake_house_type"), ...extra].filter(Boolean).join(" · ") },
            { k: "size", icon: "fa-expand", l: "Kích thước", v: w && l ? `${this.num(w)} × ${this.num(l)} m` : "" },
            { k: "land", icon: "fa-map-o", l: "Loại đất", v: this.sel("vd_intake_land_type") },
            { k: "found", icon: "fa-cubes", l: "Loại móng", v: this.sel("vd_intake_foundation_type") },
            { k: "scale", icon: "fa-clone", l: "Quy mô", v: scale },
        ];
    }
    get floors() {
        const d = this.d;
        const n = this.floorsN;
        const out = [];
        for (const [key, label, need] of FLOORS) {
            const on = need === -1 ? d.vd_intake_has_lung
                : need === -2 ? d.vd_intake_has_tum
                : need === 0 || n >= need;
            if (!on) {
                continue;
            }
            const tags = d[`vd_intake_floor_${key}_function_ids`];
            const funcs = ((tags && tags.records) || []).map((r) => r.data.name).filter(Boolean).join(", ");
            const m2 = Number(d[`vd_intake_floor_${key}_m2`]) || 0;
            if (m2 || funcs) {
                out.push({ k: key, l: label, m2, funcs });
            }
        }
        return out;
    }
    // Tổng báo giá = các dòng báo giá (kể cả phát sinh); chưa có dòng → số phần mềm tính.
    get quoteTotal() {
        const lines = this.d.vd_quote_line_ids;
        const recs = (lines && lines.records) || [];
        return recs.length
            ? recs.reduce((s, r) => s + (Number(r.data.qty) || 0) * (Number(r.data.unit_price) || 0), 0)
            : Number(this.d.vd_intake_estimate) || 0;
    }
    get budget() {
        const amount = Number(this.d.vd_intake_budget_amount) || 0;
        return { amount, label: this.sel("vd_intake_budget_range"), gap: amount ? this.quoteTotal - amount : 0 };
    }
}

registry.category("view_widgets").add("vd_lead_summary", {
    component: VdLeadSummary,
    fieldDependencies: [
        { name: "vd_intake_budget_amount", type: "monetary" },
    ],
});

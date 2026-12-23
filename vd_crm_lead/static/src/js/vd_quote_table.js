/** @odoo-module **/
/**
 * vd_quote_table — BẢNG BÁO GIÁ CHI TIẾT (thiết kế mới 2026-12-23 theo ảnh mẫu user).
 *
 * 2 nhóm dòng:
 *  - "Theo công thức": dòng có line_key (Móng / Tầng / Mái tự sinh từ thông tin tư
 *    vấn). Vẫn sửa tại chỗ được Hạng mục / Khối lượng (chữ) / Đơn giá — ô trông như
 *    chữ thường, bấm vào mới hiện khung.
 *  - "Phát sinh & chi phí khác": dòng NV tự thêm (không line_key, is_auto=False →
 *    đổi thông tin không bị xoá). Sửa đủ Hạng mục / ĐVT / Khối lượng / Đơn giá, xoá
 *    được; "+ Thêm dòng" hoặc Enter để thêm.
 * Thành tiền = Khối lượng (qty) × Đơn giá, nhảy ngay khi đang gõ. Lưu ngầm qua
 * window.__vdScheduleIntakeSave; nút Lưu / Tải PDF / Dựng lại bấm hộ nút form tương ứng.
 *
 * Gắn: <field name="vd_quote_line_ids" widget="vd_quote_table" nolabel="1">
 *          <list create="0" delete="0"> ...fields... </list>
 *      </field>
 */
import { Component, onPatched, useEffect, useRef, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { pick } from "@web/core/utils/objects";
import { standardFieldProps } from "@web/views/fields/standard_field_props";

const fmtVnd = (x) => Math.round(Number(x) || 0).toLocaleString("vi-VN");
const fmtQty = (x) => (Number(x) || 0).toLocaleString("vi-VN", { maximumFractionDigits: 2 });
const digitsOf = (s) => parseInt(String(s || "").replace(/[^0-9]/g, ""), 10) || 0;
// "1,5" / "1.5" → 1.5 (ô Khối lượng dòng phát sinh)
const numOf = (s) => {
    const n = parseFloat(String(s || "").replace(/\s/g, "").replace(",", "."));
    return isNaN(n) ? 0 : n;
};

export class VdQuoteTable extends Component {
    static template = "vd_crm_lead.VdQuoteTable";
    static props = { ...standardFieldProps };

    setup() {
        // live[line.id] = { qty, unit_price } ĐANG GÕ (chưa chốt) → Thành tiền + Tổng
        // nhảy ngay, không re-render ô đang gõ (con trỏ không nhảy).
        this.state = useState({ live: {} });
        this.rootRef = useRef("root");
        this.orm = useService("orm");
        // Vừa đủ thông tin → server dựng dòng công thức lúc LƯU, nhưng lưu ngầm không
        // đọc lại (vd_num_input.js) → đã lưu xong (không còn gì dở) thì nạp lại 1 lần.
        useEffect((need) => {
            if (need) {
                this._loadAutoLines();
            }
        }, () => [this.complete && !this.formulaLines.length && !this.props.record.dirty && !!this.props.record.resId]);
        // Vừa thêm dòng → đặt con trỏ vào ô Hạng mục của dòng đó, bôi đen để gõ đè.
        onPatched(() => {
            if (!this._focusNew || !this.rootRef.el) {
                return;
            }
            this._focusNew = false;
            const inputs = this.rootRef.el.querySelectorAll(".o_vd_qt_x .o_vd_qt_nm");
            const el = inputs[inputs.length - 1];
            if (el) {
                el.focus();
                el.select();
            }
        });
    }

    get list() {
        return this.props.record.data[this.props.name];
    }
    get lines() {
        return (this.list && this.list.records) || [];
    }
    get formulaLines() {
        return this.lines.filter((l) => l.data.line_key);
    }
    get extraLines() {
        return this.lines.filter((l) => !l.data.line_key);
    }
    get readonly() {
        return this.props.readonly;
    }
    // Đủ thông tin tư vấn → có báo giá công thức; chưa đủ thì bảng chỉ để trống.
    get complete() {
        return !!this.props.record.data.vd_intake_complete;
    }
    _val(line, f) {
        const lv = this.state.live[line.id];
        return lv && f in lv ? lv[f] : Number(line.data[f]) || 0;
    }
    lineAmount(line) {
        return this._val(line, "qty") * this._val(line, "unit_price");
    }
    sumOf(lines) {
        return lines.reduce((s, l) => s + this.lineAmount(l), 0);
    }
    get total() {
        return this.sumOf(this.lines);
    }
    fmt(x) {
        return fmtVnd(x);
    }
    fmtQty(x) {
        return fmtQty(x);
    }
    // Khối lượng dòng công thức = chữ diện tích: "65 M2 x 35%" → "65 × 35%".
    qtyLabel(line) {
        const s = String(line.data.area_label || "")
            .replace(/\s*M2\b/gi, "")
            .replace(/\s*x\s*/gi, " × ")
            .trim();
        return s || fmtQty(line.data.qty);
    }
    // Chữ diện tích của dòng phát sinh (in ra PDF): "20 m²", "1 Gói".
    _extraLabel(qty, uom) {
        return `${fmtQty(qty)}${uom ? " " + uom : ""}`;
    }

    onLive(line, f, ev) {
        const v = f === "qty" ? numOf(ev.target.value) : digitsOf(ev.target.value);
        this.state.live[line.id] = { ...(this.state.live[line.id] || {}), [f]: v };
    }
    async _commit(line, vals) {
        delete this.state.live[line.id];
        await line.update(vals);
        this._save();
    }
    async onEditName(line, ev) {
        const val = ev.target.value.trim();
        if (!val) {
            ev.target.value = line.data.name || "";   // Hạng mục bắt buộc có tên
            return;
        }
        if (val !== line.data.name) {
            await this._commit(line, { name: val });
        }
    }
    async onEditLabel(line, ev) {
        const val = ev.target.value.trim();
        if (val !== this.qtyLabel(line)) {
            await this._commit(line, { area_label: val });
        }
    }
    async onEditUom(line, ev) {
        const u = ev.target.value.trim();
        if (u !== (line.data.uom || "")) {
            await this._commit(line, { uom: u, area_label: this._extraLabel(line.data.qty, u) });
        }
    }
    async onEditQty(line, ev) {
        const q = numOf(ev.target.value);
        if (q !== (Number(line.data.qty) || 0)) {
            await this._commit(line, { qty: q, area_label: this._extraLabel(q, line.data.uom) });
        } else {
            delete this.state.live[line.id];
        }
        ev.target.value = fmtQty(q);
    }
    // Bỏ mọi ký tự không phải số (kể cả dấu chấm ngăn nghìn "6.500.000").
    async onEditPrice(line, ev) {
        const val = digitsOf(ev.target.value);
        if (val !== (Number(line.data.unit_price) || 0)) {
            await this._commit(line, { unit_price: val });
        } else {
            delete this.state.live[line.id];
        }
        ev.target.value = fmtVnd(val);
    }
    // Enter: dòng công thức = chốt ô; dòng phát sinh = chốt ô + thêm dòng mới.
    onKeydown(ev, addRow) {
        if (ev.key !== "Enter") {
            return;
        }
        ev.preventDefault();
        ev.target.blur();
        if (addRow) {
            this.addLine();
        }
    }
    async addLine() {
        const seq = this.lines.reduce((m, l) => Math.max(m, l.data.sequence || 0), 0) + 10;
        const rec = await this.list.addNewRecord({ position: "bottom" });
        this._focusNew = true;
        await rec.update({
            name: "Hạng mục mới", uom: "m²", qty: 1, unit_price: 0, sequence: seq,
            area_label: "1 m²", is_auto: false, line_key: false,
        });
        this._save();
    }
    async removeLine(line) {
        delete this.state.live[line.id];
        await this.list.delete(line);
        this._save();
    }
    // Bấm hộ nút form (Lưu / Tải PDF) — form tự lưu trước khi chạy như nút thường.
    runButton(name) {
        this.env.onClickViewButton({
            clickParams: { name, type: "object" },
            getResParams: () =>
                pick(this.props.record, "context", "evalContext", "resModel", "resId", "resIds"),
        });
    }
    async _loadAutoLines() {
        const rec = this.props.record;
        const n = await this.orm.searchCount("vd.quote.line", [
            ["lead_id", "=", rec.resId], ["line_key", "!=", false],
        ]);
        if (n && !rec.dirty) {
            await rec.load();
        }
    }
    // Lưu ngầm KHÔNG reload (đường lưu chung của form — xem vd_num_input.js).
    _save() {
        try {
            if (window.__vdScheduleIntakeSave) {
                window.__vdScheduleIntakeSave(this.props.record, "quote-table");
            }
        } catch {
            /* im lặng — nút Lưu vẫn hoạt động */
        }
    }
}

export const vdQuoteTable = {
    component: VdQuoteTable,
    displayName: "Bảng báo giá chi tiết (công thức + phát sinh)",
    supportedTypes: ["one2many"],
    relatedFields: () => [
        { name: "name", type: "char" },
        { name: "uom", type: "char" },
        { name: "area_label", type: "char" },
        { name: "qty", type: "float" },
        { name: "unit_price", type: "float" },
        { name: "amount", type: "float" },
        { name: "sequence", type: "integer" },
        { name: "is_auto", type: "boolean" },
        { name: "line_key", type: "char" },
    ],
};

registry.category("fields").add("vd_quote_table", vdQuoteTable);

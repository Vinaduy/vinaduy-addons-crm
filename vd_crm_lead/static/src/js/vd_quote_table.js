/** @odoo-module **/
/**
 * vd_quote_table — BẢNG BÁO GIÁ CHI TIẾT (ảnh mẫu user 2026-12-23), widget của form KH.
 *
 * Dòng đọc / ghi THẲNG vd.quote.line qua ORM, KHÔNG qua lệnh x2many của form: form lưu
 * ngầm không reload (vd_num_input.js) nên dòng tạo trên form giữ id ảo → lần sửa sau gửi
 * UPDATE id ảo, lưu hỏng cả form (lỗi thật 24/12/2026). Form vừa lưu / nạp lại (đổi m²,
 * móng… → server tính lại dòng công thức, giữ id) → bảng đọc lại dòng.
 *
 *  - "Theo công thức" (có line_key: Móng / Tầng / Mái): Khối lượng gõ "75 × 40%" hoặc "75"
 *    là ra số lượng; Đơn giá KHOÁ — bấm 🔒 ở cột Đơn giá mới sửa giá cho khách. Dòng đã
 *    sửa tay có chấm cam + Thành tiền màu cam (đổi thông tin không bị ghi đè).
 *  - "Phát sinh & chi phí khác": NV thêm (+ Thêm dòng / Enter) / xoá, sửa đủ ô.
 * Thành tiền + Tổng nhảy ngay khi gõ; ô tiền tự chấm nghìn lúc gõ. Tổng gửi sang thẻ Ngân
 * sách (vdQuoteTotals). Nút Xem trước / Lưu (= chốt báo giá) / Tải PDF bấm hộ nút form.
 */
import { Component, onPatched, onWillStart, reactive, useEffect, useRef, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { pick } from "@web/core/utils/objects";
import { standardWidgetProps } from "@web/views/widgets/standard_widget_props";

const FIELDS = ["name", "uom", "area_label", "qty", "unit_price", "sequence", "is_auto", "line_key"];
const fmtVnd = (x) => Math.round(Number(x) || 0).toLocaleString("vi-VN");
const fmtQty = (x) => (Number(x) || 0).toLocaleString("vi-VN", { maximumFractionDigits: 2 });
const digitsOf = (s) => parseInt(String(s || "").replace(/[^0-9]/g, ""), 10) || 0;
// "1,5" / "1.5" → 1.5 (ô Khối lượng dòng phát sinh)
const numOf = (s) => {
    const n = parseFloat(String(s || "").replace(/\s/g, "").replace(",", "."));
    return isNaN(n) ? 0 : n;
};
// Khối lượng dòng công thức: "75 × 40%" → [75, 40]; "75" → [75, null]; chữ khác → null.
const parseLabel = (s) => {
    const t = String(s || "").replace(/\s*(m2|m²)\b/gi, "").replace(/,/g, ".").trim();
    const m = t.match(/^(\d+(?:\.\d+)?)(?:\s*[x×*]\s*(\d+(?:\.\d+)?)\s*%)?$/i);
    return m ? [parseFloat(m[1]), m[2] === undefined ? null : parseFloat(m[2])] : null;
};
const qtyOfLabel = (p) => (p[1] === null ? p[0] : Math.round(p[0] * p[1]) / 100);

// Tổng báo giá theo lead — thẻ Ngân sách (vd_budget_gap) đọc để báo vượt / dư.
export const vdQuoteTotals = reactive({});

export class VdQuoteTable extends Component {
    static template = "vd_crm_lead.VdQuoteTable";
    static props = { ...standardWidgetProps };

    setup() {
        this.orm = useService("orm");
        // lines = bản sao dòng trên server; live[id] = { qty, unit_price } đang gõ;
        // edit = { id, f, text } ô đang gõ.
        this.state = useState({ lines: [], live: {}, edit: null, priceOpen: false });
        this.rootRef = useRef("root");
        this._queue = Promise.resolve();
        this._pending = {};   // id → giá trị đã đổi trên màn hình, chưa ghi xong xuống server
        this._seen = this.props.record.data;
        onWillStart(() => this._fetch());
        // Form vừa lưu / nạp lại → đọc lại dòng (server có thể vừa tính lại dòng công thức).
        useEffect((data, dirty) => {
            if (!dirty && data !== this._seen) {
                this._seen = data;
                this._run(() => this._fetch());
            }
        }, () => [this.props.record.data, this.props.record.dirty]);
        useEffect((resId, total) => {
            vdQuoteTotals[resId] = total;
        }, () => [this.props.record.resId, this.total]);
        // Vừa thêm dòng → con trỏ vào ô Hạng mục của dòng đó, bôi đen để gõ đè.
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

    get formulaLines() {
        return this.state.lines.filter((l) => l.line_key);
    }
    get extraLines() {
        return this.state.lines.filter((l) => !l.line_key);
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
        return lv && f in lv ? lv[f] : Number(line[f]) || 0;
    }
    lineAmount(line) {
        return this._val(line, "qty") * this._val(line, "unit_price");
    }
    sumOf(lines) {
        return lines.reduce((s, l) => s + this.lineAmount(l), 0);
    }
    get total() {
        return this.sumOf(this.state.lines);
    }
    rowClass(line) {
        return {
            o_vd_qt_live: line.id in this.state.live,
            o_vd_qt_edited: !!line.line_key && !line.is_auto,
        };
    }
    fmt(x) {
        return fmtVnd(x);
    }
    // Khối lượng dòng công thức = chữ diện tích: "65 M2 x 35%" → "65 × 35%".
    qtyLabel(line) {
        const s = String(line.area_label || "")
            .replace(/\s*M2\b/gi, "")
            .replace(/\s*x\s*/gi, " × ")
            .trim();
        return s || fmtQty(line.qty);
    }

    // ----- ô nhập (mỗi ô có data-f; handler gắn ở <tr>) -----
    // OWL đặt lại value của <input> MỖI lần render → ô ĐANG GÕ phải hiện đúng chữ đang
    // gõ (state.edit), không thì xoá 1 số là ô nhảy về số cũ mà Tổng vẫn đổi.
    disp(line, f) {
        const e = this.state.edit;
        if (e && e.id === line.id && e.f === f) {
            return e.text;
        }
        switch (f) {
            case "label":
                return this.qtyLabel(line);
            case "qty":
                return fmtQty(line.qty);
            case "unit_price":
                return fmtVnd(line.unit_price);
            default:
                return line[f] || "";
        }
    }
    onFocus(line, ev) {
        const f = ev.target.dataset.f;
        if (f) {
            this.state.edit = { id: line.id, f, text: ev.target.value };
        }
    }
    onBlur() {
        this.state.edit = null;
    }
    // Gõ: Thành tiền + Tổng nhảy ngay; ô tiền tự chấm nghìn (giữ chỗ con trỏ).
    onInput(line, ev) {
        const el = ev.target;
        const f = el.dataset.f;
        if (!f) {
            return;
        }
        if (f === "unit_price") {
            const right = el.value.slice(el.selectionStart ?? el.value.length).replace(/\D/g, "").length;
            const txt = /\d/.test(el.value) ? fmtVnd(digitsOf(el.value)) : "";
            let pos = txt.length;
            for (let n = 0; pos > 0 && n < right; ) {
                pos--;
                if (/\d/.test(txt[pos])) {
                    n++;
                }
            }
            el.value = txt;
            el.setSelectionRange(pos, pos);
            this._setLive(line, { unit_price: digitsOf(txt) });
        } else if (f === "qty") {
            this._setLive(line, { qty: numOf(el.value) });
        } else if (f === "label") {
            const p = parseLabel(el.value);
            if (p) {
                this._setLive(line, { qty: qtyOfLabel(p) });
            }
        }
        this.state.edit = { id: line.id, f, text: el.value };
    }
    _setLive(line, vals) {
        this.state.live[line.id] = { ...(this.state.live[line.id] || {}), ...vals };
    }
    // Rời ô / Enter → ghi. Dòng công thức sửa tay → is_auto=False (đổi thông tin không
    // ghi đè). Khối lượng "75 × 40%" → số lượng 30, chữ in PDF "75 M2 x 40%"; chữ tự do
    // thì giữ số lượng. Hạng mục bắt buộc có tên.
    onCommit(line, ev) {
        const f = ev.target.dataset.f;
        const text = ev.target.value.trim();
        delete this.state.live[line.id];
        this.state.edit = null;
        const manual = line.line_key ? { is_auto: false } : {};
        let vals = null;
        if (f === "name") {
            vals = text && text !== line.name && { name: text, ...manual };
        } else if (f === "uom") {
            vals = text !== (line.uom || "") && { uom: text, area_label: this._extraLabel(line.qty, text) };
        } else if (f === "qty") {
            const q = numOf(text);
            vals = q !== (Number(line.qty) || 0) && { qty: q, area_label: this._extraLabel(q, line.uom) };
        } else if (f === "unit_price") {
            const v = digitsOf(text);
            vals = v !== (Number(line.unit_price) || 0) && { unit_price: v, ...manual };
        } else if (f === "label" && text !== this.qtyLabel(line)) {
            const p = parseLabel(text);
            vals = p
                ? { qty: qtyOfLabel(p), area_label: p[0] + " M2" + (p[1] === null ? "" : " x " + p[1] + "%"), ...manual }
                : { area_label: text, ...manual };
        }
        if (vals) {
            this._write(line, vals);
        }
    }
    // Enter: dòng công thức = chốt ô; dòng phát sinh = chốt ô + thêm dòng mới.
    onKeydown(ev, addRow) {
        if (ev.key !== "Enter" || ev.target.tagName !== "INPUT") {
            return;
        }
        ev.preventDefault();
        ev.target.blur();
        if (addRow) {
            this.addLine();
        }
    }
    togglePrice() {
        this.state.priceOpen = !this.state.priceOpen;
    }

    // ----- ghi server -----
    // Chữ diện tích của dòng phát sinh (in ra PDF): "20 m²", "1 Gói".
    _extraLabel(qty, uom) {
        return fmtQty(qty) + (uom ? " " + uom : "");
    }
    _run(fn) {
        const p = this._queue.then(fn);
        this._queue = p.catch(() => {});
        return p;
    }
    async _fetch() {
        const resId = this.props.record.resId;
        const rows = resId
            ? await this.orm.searchRead("vd.quote.line", [["lead_id", "=", resId]], FIELDS, {
                  order: "sequence, id",
              })
            : [];
        this.state.lines = rows.map((r) => Object.assign(r, this._pending[r.id]));
    }
    // Đổi trên màn hình NGAY; ghi xuống server theo hàng đợi (lần đọc lại xen giữa vẫn
    // giữ số mới nhờ _pending).
    _write(line, vals) {
        Object.assign(line, vals);
        this._pending[line.id] = { ...this._pending[line.id], ...vals };
        return this._run(async () => {
            const v = this._pending[line.id];
            delete this._pending[line.id];
            if (v) {
                await this.orm.write("vd.quote.line", [line.id], v);
            }
        });
    }
    async addLine() {
        const sequence = this.state.lines.reduce((m, l) => Math.max(m, l.sequence || 0), 0) + 10;
        const vals = {
            name: "Hạng mục mới", uom: "m²", qty: 1, unit_price: 0, sequence,
            area_label: "1 m²", is_auto: false, line_key: false,
        };
        await this._run(async () => {
            const [id] = await this.orm.create("vd.quote.line", [
                { ...vals, lead_id: this.props.record.resId },
            ]);
            this._focusNew = true;
            this.state.lines.push({ id, ...vals });
        });
    }
    removeLine(line) {
        delete this.state.live[line.id];
        delete this._pending[line.id];
        this.state.lines = this.state.lines.filter((l) => l.id !== line.id);
        this._run(() => this.orm.unlink("vd.quote.line", [line.id]));
    }
    // Bấm hộ nút form (Xem trước / Lưu / Tải PDF / Dựng lại) — ghi xong dòng đang dở
    // trước, form tự lưu rồi chạy như nút thường.
    async runButton(name) {
        await this._queue;
        this.env.onClickViewButton({
            clickParams: { name, type: "object" },
            getResParams: () =>
                pick(this.props.record, "context", "evalContext", "resModel", "resId", "resIds"),
        });
    }
}

registry.category("view_widgets").add("vd_quote_table", {
    component: VdQuoteTable,
    fieldDependencies: [{ name: "vd_intake_complete", type: "boolean" }],
});

/** @odoo-module **/
/**
 * Popup KH theo ảnh mẫu user (2026-12-23) — cột trái là các ô field Odoo xếp trong
 * view crm_lead_view_form_vd_popup; file này chỉ có 2 mảnh cần JS:
 *  - vd_lead_head: đầu thẻ KHÁCH HÀNG — tên (sửa tại chỗ, lưu ngầm), SĐT (bấm là copy)
 *    + Nghe máy / Không nghe / tỉ lệ nghe trên tổng số cuộc, tự nạp lại khi cuộc gọi xong.
 *  - vd_budget_gap: "Vượt ngân sách … đ" / "Trong ngân sách · còn dư … đ" — so ngân sách
 *    khách với Tổng báo giá (kể cả dòng phát sinh).
 */
import { Component, onWillUnmount, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { standardWidgetProps } from "@web/views/widgets/standard_widget_props";
import { vdQuoteTotals } from "./vd_quote_table";

const CALL_END = new Set(["ended", "no_answer", "busy", "declined", "cancelled", "failed"]);

export class VdLeadHead extends Component {
    static template = "vd_crm_lead.VdLeadHead";
    static props = { ...standardWidgetProps };

    setup() {
        this.notification = useService("notification");
        this.orm = useService("orm");
        // Số cuộc đọc lại khi 1 cuộc gọi của KH kết thúc: popup KHÔNG nạp lại record lúc
        // NV đang nhập dở → chip từng đứng yên tới khi mở lại (user 24/12/2026).
        this.live = useState({});
        const bus = useService("bus_service");
        const onCall = (p) => {
            if (p && p.lead_id === this.props.record.resId && CALL_END.has(p.state)) {
                this.refreshCalls();
                // file ghi âm (= bằng chứng nghe máy) về ~1s sau sự kiện kết thúc → đọc lại lần nữa
                clearTimeout(this._again);
                this._again = setTimeout(() => this.refreshCalls(), 3000);
            }
        };
        bus.subscribe("vd_stringee_call_state", onCall);
        onWillUnmount(() => {
            clearTimeout(this._again);
            bus.unsubscribe("vd_stringee_call_state", onCall);
        });
    }
    get calls() {
        const [ok, no] = this.live[this.props.record.resId]
            || [this.d.vd_call_answered_count || 0, this.d.vd_call_not_answered_count || 0];
        const total = ok + no;
        return { ok, no, total, pct: total ? Math.round((ok * 100) / total) : 0 };
    }
    async refreshCalls() {
        const id = this.props.record.resId;
        const [r] = await this.orm.read(
            "crm.lead", [id], ["vd_call_answered_count", "vd_call_not_answered_count"]);
        if (r) {
            this.live[id] = [r.vd_call_answered_count, r.vd_call_not_answered_count];
        }
    }
    get d() {
        return this.props.record.data;
    }
    // "0912345678" → "0912 345 678" (số khác độ dài giữ nguyên)
    get phoneFmt() {
        const p = (this.d.phone || "").replace(/\s+/g, "");
        return /^\d{10}$/.test(p) ? `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}` : this.d.phone;
    }
    async onName(ev) {
        const name = ev.target.value.trim();
        if (!name) {
            ev.target.value = this.d.name || "";
            this.notification.add("Tên khách hàng không được để trống.", { type: "warning" });
            return;
        }
        if (name !== this.d.name) {
            await this.props.record.update({ name });
            window.__vdScheduleIntakeSave?.(this.props.record, "lead-name");
        }
    }
    onNameKey(ev) {
        if (ev.key === "Enter") {
            ev.target.blur();
        } else if (ev.key === "Escape") {
            ev.target.value = this.d.name || "";
            ev.target.blur();
        }
    }
    async copyPhone() {
        try {
            await navigator.clipboard.writeText(this.d.phone);
            this.notification.add(`Đã copy SĐT: ${this.d.phone}`, { type: "success" });
        } catch {
            this.notification.add("Trình duyệt chặn copy — bôi đen số để copy tay.", { type: "danger" });
        }
    }
}

export class VdBudgetGap extends Component {
    static template = "vd_crm_lead.VdBudgetGap";
    static props = { ...standardWidgetProps };

    setup() {
        this.totals = useState(vdQuoteTotals);
    }
    // Tổng báo giá (bảng báo giá gửi sang, đang gõ cũng nhảy) − ngân sách; null khi thiếu 1 trong 2.
    get gap() {
        const budget = Number(this.props.record.data.vd_intake_budget_amount) || 0;
        const total = this.totals[this.props.record.resId] || 0;
        return budget && total ? total - budget : null;
    }
    money(x) {
        return Math.round(Math.abs(x)).toLocaleString("vi-VN");
    }
}

registry.category("view_widgets").add("vd_lead_head", {
    component: VdLeadHead,
    fieldDependencies: [
        { name: "vd_call_answered_count", type: "integer" },
        { name: "vd_call_not_answered_count", type: "integer" },
    ],
});
registry.category("view_widgets").add("vd_budget_gap", {
    component: VdBudgetGap,
    fieldDependencies: [{ name: "vd_intake_budget_amount", type: "monetary" }],
});

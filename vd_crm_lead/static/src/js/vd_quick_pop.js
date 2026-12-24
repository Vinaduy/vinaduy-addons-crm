/** @odoo-module **/
/**
 * Popover NHỎ của popup KH (user 24/12/2026: "đơn giản, hiệu quả, không to đùng"):
 *  - vd_callback_pick: nút Hẹn gọi lại → lịch nhỏ chọn ngày giờ → Hẹn (vd_quick_callback).
 *  - vd_cancel_pick: nút Hủy → ô lý do → Gửi hủy (vd_quick_cancel).
 *  - vd_no_quote_pick: Khách tham khảo → lý do + ghi chú + gọi lại sau → Gửi (vd_quick_no_quote).
 * Bấm ra ngoài / Esc là đóng. Xác nhận chạy như nút form: lưu trước, nạp lại sau.
 */
import { Component, useEffect, useExternalListener, useRef, useState } from "@odoo/owl";
import { DateTimePicker } from "@web/core/datetime/datetime_picker";
import { serializeDateTime } from "@web/core/l10n/dates";
import { registry } from "@web/core/registry";
import { pick } from "@web/core/utils/objects";
import { standardWidgetProps } from "@web/views/widgets/standard_widget_props";

const { DateTime } = luxon;

class VdQuickPop extends Component {
    static props = { ...standardWidgetProps };

    setup() {
        this.state = useState({ open: false });
        this.rootRef = useRef("root");
        // ô có t-ref="focus" (nếu có) được focus khi mở
        this.focusRef = useRef("focus");
        useEffect((open) => {
            if (open) {
                this.focusRef.el?.focus();
            }
        }, () => [this.state.open]);
        useExternalListener(window, "mousedown", (ev) => {
            if (this.state.open && !this.rootRef.el?.contains(ev.target)) {
                this.state.open = false;
            }
        }, { capture: true });
        useExternalListener(window, "keydown", (ev) => {
            if (this.state.open && ev.key === "Escape") {
                ev.stopPropagation();
                this.state.open = false;
            }
        }, { capture: true });
    }
    toggle() {
        if (!this.state.open) {
            this.onOpen();
        }
        this.state.open = !this.state.open;
    }
    onOpen() {}
    run(name, context) {
        this.state.open = false;
        return this.env.onClickViewButton({
            clickParams: { name, type: "object", context },
            getResParams: () =>
                pick(this.props.record, "context", "evalContext", "resModel", "resId", "resIds"),
        });
    }
}

export class VdCallbackPick extends VdQuickPop {
    static template = "vd_crm_lead.VdCallbackPick";
    static components = { DateTimePicker };

    // Đang có lịch hẹn → mở đúng lịch đó (làm tròn lên bội 5 phút cho khớp ô chọn phút);
    // chưa có → mai 9:00.
    onOpen() {
        const cur = this.current;
        this.state.when = cur
            ? cur.startOf("minute").plus({ minutes: (5 - (cur.minute % 5)) % 5 })
            : DateTime.local().plus({ days: 1 }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
    }
    get current() {
        return this.props.record.data.callback_date || null;
    }
    fmt(d) {
        return d ? d.toFormat("HH:mm dd/MM") : "";
    }
    onSelect(value) {
        this.state.when = value;
    }
    confirm() {
        return this.run("vd_quick_callback", { vd_when: serializeDateTime(this.state.when) });
    }
}

export class VdCancelPick extends VdQuickPop {
    static template = "vd_crm_lead.VdCancelPick";

    setup() {
        super.setup();
        this.state.note = "";
    }
    confirm() {
        const note = this.state.note.trim();
        return note && this.run("vd_quick_cancel", { vd_note: note });
    }
}

export class VdNoQuotePick extends VdQuickPop {
    static template = "vd_crm_lead.VdNoQuotePick";

    setup() {
        super.setup();
        this.reasons = [["financial", "Tài chính"], ["land", "Đất đai"], ["legal", "Pháp lý"], ["timing", "Thời gian xây"]];
        this.afters = [[7, "1 tuần"], [14, "2 tuần"], [30, "1 tháng"]];
        Object.assign(this.state, { cat: "financial", note: "", days: 14 });
    }
    get pending() {
        return this.props.record.data.vd_no_quote_state === "pending";
    }
    onOpen() {
        this.state.cat = this.props.record.data.vd_no_quote_category || "financial";
    }
    confirm() {
        const note = this.state.note.trim();
        return note && this.run("vd_quick_no_quote", {
            vd_cat: this.state.cat, vd_note: note, vd_days: this.state.days,
        });
    }
}

registry.category("view_widgets").add("vd_callback_pick", {
    component: VdCallbackPick,
    fieldDependencies: [{ name: "callback_date", type: "datetime" }],
});
registry.category("view_widgets").add("vd_cancel_pick", { component: VdCancelPick });
registry.category("view_widgets").add("vd_no_quote_pick", {
    component: VdNoQuotePick,
    fieldDependencies: [
        { name: "vd_no_quote_state", type: "selection" },
        { name: "vd_no_quote_category", type: "selection" },
    ],
});

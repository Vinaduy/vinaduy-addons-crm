/** @odoo-module **/
/**
 * Nút nổi "THƯ VIỆN - Câu hỏi khó" trên TRANG THÔNG TIN KHÁCH HÀNG (form crm.lead).
 * (user spec 2026-06-24)
 *  - Vị trí giữa-phải màn hình (dùng chung class o_vd_lib_filter của vd_elearning)
 *    để KHÔNG che nút gọi điện ở góc dưới.
 *  - ẨN sau khi CHỐT báo giá (stage_is_won = true).
 *  - Mở dialog THƯ VIỆN câu hỏi khó của vd_elearning qua registry chung
 *    (vd_dialogs) — không cần phụ thuộc cứng module học.
 */
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { standardFieldProps } from "@web/views/fields/standard_field_props";
import { Component } from "@odoo/owl";

export class VdHardLibButton extends Component {
    static template = "vd_crm_lead.HardLibButton";
    static props = { ...standardFieldProps };

    setup() {
        this.dialog = useService("dialog");
        this.notification = useService("notification");
    }

    get available() {
        // hard_library_loader = module ĐÃ cài nhưng dialog nạp theo yêu cầu (lazy).
        const c = registry.category("vd_dialogs");
        return c.contains("hard_library") || c.contains("hard_library_loader");
    }
    get hidden() {
        // Chốt báo giá (stage won) -> ẩn. Không có module học -> ẩn.
        const d = this.props.record.data;
        if (d.stage_is_won) return true;
        return !this.available;
    }
    async open() {
        const c = registry.category("vd_dialogs");
        let Comp = c.get("hard_library", null);
        if (!Comp) {
            const loader = c.get("hard_library_loader", null);
            if (loader) Comp = await loader();
        }
        if (Comp) {
            this.dialog.add(Comp, {});
        } else {
            this.notification.add("Chưa cài module học (THƯ VIỆN câu hỏi).", { type: "warning" });
        }
    }
}

registry.category("fields").add("vd_hard_lib_btn", {
    component: VdHardLibButton,
    supportedTypes: ["boolean"],
});

/** @odoo-module **/
/**
 * Loader "mỏng" (eager) cho vd_elearning.
 *
 * MỤC ĐÍCH: KHÔNG kéo ~268KB (overview.js + overview.xml + overview.scss) vào
 * bundle nền web.assets_backend cho MỌI user. Chỉ tải bundle
 * 'vd_elearning.overview_assets' KHI thực sự mở Trang học hoặc THƯ VIỆN câu hỏi khó.
 */
import { registry } from "@web/core/registry";
import { loadBundle, LazyComponent } from "@web/core/assets";
import { Component, xml } from "@odoo/owl";

const OVERVIEW_BUNDLE = "vd_elearning.overview_assets";

// Client action: bọc LazyComponent của Odoo — tải bundle rồi mới dựng board thật.
class VdElearningOverviewLazy extends Component {
    static components = { LazyComponent };
    static template = xml`<LazyComponent Component="'VdElearningOverview'" bundle="'${OVERVIEW_BUNDLE}'" props="props"/>`;
    static props = ["*"];
}
registry.category("actions").add("vd_elearning_overview", VdElearningOverviewLazy);

// Shim cho THƯ VIỆN câu hỏi khó (vd_crm_lead gọi qua category chung 'vd_dialogs').
// Có shim này => nút THƯ VIỆN vẫn HIỆN (module đã cài); bấm mới tải dialog thật.
registry.category("vd_dialogs").add("hard_library_loader", async () => {
    await loadBundle(OVERVIEW_BUNDLE);
    return registry.category("lazy_components").get("VdHardLibraryDialog");
});

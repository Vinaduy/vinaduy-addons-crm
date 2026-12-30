/** @odoo-module **/
// Cài đặt ▸ nhóm "Hệ thống": thiết lập riêng của VINADUY (khoá bảng, hạn xử lý vấn đề, tổng đài Stringee,
// Google Ads landing) — thay trang Settings Odoo gốc. Phần cài đặt Odoo còn lại (ngôn ngữ, công ty,
// kỹ thuật...) vẫn mở màn Odoo qua thẻ "Cài đặt Odoo đầy đủ".
import { browser } from "@web/core/browser/browser";
import { VdSetCrud, vdSetPages } from "../vd_set";

const MENU = "crm.crm_config_settings_menu";
const url = (path) => () => browser.location.origin + path;

vdSetPages.add("settings", {
    menu: MENU,
    group: "system", title: "Cài đặt chung", icon: "sliders",
    desc: "Khoá bảng, hạn xử lý vấn đề, tổng đài, Google Ads",
    component: VdSetCrud,
    props: {
        model: "res.config.settings",
        transient: true,
        columns: [],
        create: false,
        del: false,
        formTitle: "Thiết lập VINADUY",
        form: [
            { t: "Khoá bảng Khách mới", fields: [
                { f: "vd_callwatch_enabled", l: "Bật khoá \"Khách mới chưa gọi đủ\"",
                  help: "NV không gọi khách mới đủ số ngày yêu cầu → khoá bảng KHÁCH MỚI." },
                { f: "vd_callwatch_required_days", l: "Số ngày phải gọi mỗi khách mới" },
                { f: "vd_callwatch_window_workdays", l: "Trong vòng (ngày làm việc)" },
                { f: "vd_uncalled_new_lock_threshold", l: "Khoá TOÀN BỘ khi khách mới CHƯA GỌI vượt",
                  help: "NV tồn hơn N khách mới chưa gọi → khoá mọi bảng tới khi gọi bớt. 0 = tắt." },
                { f: "vd_distribute_block_uncalled", l: "Không chia thêm số khi khách mới CHƯA GỌI vượt",
                  help: "Chỉ chia tới khi NV đủ N khách mới chưa gọi. 0 = tắt." },
            ] },
            { t: "Khoá Thi công gấp / Xử lý vấn đề", fields: [
                { f: "vd_problem_find_enabled", l: "Bật khoá \"Yêu cầu tìm vấn đề\"", wide: true },
                { f: "vd_pf_urgent_pct", l: "Thi công gấp — ngưỡng % chưa có vấn đề" },
                { f: "vd_pf_urgent_grace", l: "Thi công gấp — gia hạn (ngày) rồi khoá" },
                { f: "vd_pf_xlvd_pct", l: "Xử lý vấn đề — ngưỡng % chưa có vấn đề" },
                { f: "vd_pf_xlvd_grace", l: "Xử lý vấn đề — gia hạn (ngày) rồi khoá" },
            ] },
            { t: "Hạn xử lý vấn đề", fields: [
                { f: "vd_problem_deadline_days", l: "Hạn xử lý mỗi vấn đề (ngày)" },
                { f: "vd_problem_extension_days", l: "Mỗi lần gia hạn thêm (ngày)" },
                { f: "vd_problem_extension_max", l: "Số lần tự gia hạn không cần duyệt" },
            ] },
            { t: "Tổng đài Stringee", fields: [
                { f: "stringee_api_key_sid", l: "API Key SID" },
                { f: "stringee_api_key_secret", l: "API Key Secret", secret: true },
                { f: "stringee_project_id", l: "Project ID", help: "Chỉ cần khi tài khoản có nhiều project." },
                { f: "stringee_from_number", l: "Số gọi dự phòng",
                  help: "Dùng khi NV chưa được gán số tổng đài riêng (Kho số tổng đài)." },
                { f: "stringee_record_calls", l: "Ghi âm cuộc gọi" },
                { f: "stringee_answer_url", l: "Answer URL", ro: true, copy: true, wide: true, show: url("/stringee/answer") },
                { f: "stringee_event_url", l: "Event URL", ro: true, copy: true, wide: true, show: url("/stringee/event") },
                { f: "stringee_recording_url", l: "Recording Event URL", ro: true, copy: true, wide: true,
                  show: url("/stringee/recording_event") },
            ] },
            { t: "Google Ads (trang landing)", fields: [
                { f: "vd_gads_enabled", l: "Bật đo chuyển đổi Google Ads", wide: true },
                { f: "vd_gads_conversion_id", l: "Conversion ID", ph: "AW-XXXXXXXXXX" },
                { f: "vd_gads_call_label", l: "Nhãn chuyển đổi \"Nhấp để gọi\"",
                  help: "Phần sau dấu '/' trong send_to của Code 2." },
            ] },
        ],
    },
}, { sequence: 10 });

vdSetPages.add("odoo_settings", {
    menu: MENU,
    group: "system", title: "Cài đặt Odoo đầy đủ", icon: "gear",
    desc: "Ngôn ngữ, công ty, email, kỹ thuật (màn Odoo)",
    run: (env) => env.services.action.doAction("crm.crm_config_settings_action"),
}, { sequence: 90 });

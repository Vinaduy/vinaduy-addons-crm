/** @odoo-module **/
// Cài đặt ▸ nhóm "Nhân viên & tổng đài":
//  - Quản lý nhân viên / Kho số tổng đài: trang OWL tự viết sẵn → nhúng thẳng vào khung.
//  - Cuộc gọi đến (trang NV; admin đã có trang riêng trong khung nên bị bỏ qua): thay list Odoo gốc.
import { serializeDateTime } from "@web/core/l10n/dates";
import { VdSetClient, VdSetCrud, vdSetPages } from "../vd_set";

const { DateTime } = luxon;
const since = (days) => () => [["start_time", ">=", serializeDateTime(DateTime.now().minus({ days }).startOf("day"))]];

vdSetPages.add("users", {
    menu: "vd_crm_lead.menu_vd_users_settings",
    group: "staff", title: "Quản lý nhân viên", icon: "users",
    desc: "Thêm / sửa NV, mật khẩu, phòng ban, cho nghỉ",
    component: VdSetClient,
    props: { tag: "vd_user_board" },
}, { sequence: 10 });

vdSetPages.add("numbers", {
    menu: "vd_crm_lead.menu_vd_assign_numbers",
    group: "staff", title: "Kho số tổng đài", icon: "phone",
    desc: "Gán số tổng đài cho từng NV",
    component: VdSetClient,
    props: { tag: "vd_stringee_assignment_board", cls: "o_vd_set_fill" },
}, { sequence: 30 });

vdSetPages.add("inbound", {
    menu: "vd_crm_lead.menu_vd_stringee_inbound",
    group: "staff", title: "Cuộc gọi đến", icon: "phoneclock",
    desc: "Khách gọi vào: ai nghe, đã gọi lại chưa",
    component: VdSetCrud,
    props: {
        model: "stringee.call",
        domain: [["direction", "=", "inbound"]],
        order: "start_time desc, id desc",
        limit: 80,
        create: false,
        del: false,
        unit: "cuộc gọi",
        search: ["caller_number"],
        // Số lưu dạng 84… hoặc 0…, bảng hiện 0… → tìm theo phần số sau đầu 84/0 cho khớp cả hai.
        searchMap: (q) => { const d = q.replace(/\D/g, ""); return d.length >= 3 ? d.replace(/^(84|0)/, "") : q; },
        searchPh: "Tìm số khách...",
        filters: [
            { k: "7d", l: "7 ngày", domain: since(7) },
            { k: "today", l: "Hôm nay", domain: since(0) },
            { k: "missed", l: "Nhỡ chưa xử lý", domain: () => [["vd_answered", "=", false], ["vd_handled", "=", false]] },
            { k: "all", l: "Tất cả", domain: () => [] },
        ],
        empty: "Không có cuộc gọi đến nào.",
        columns: [
            { f: "start_time", l: "Lúc gọi đến" },
            { f: "caller_number", l: "Số khách", show: (v) => (v && /^84\d{9,10}$/.test(v) ? "0" + v.slice(2) : v || "") },
            { f: "lead_id", l: "Khách hàng" },
            { f: "user_id", l: "NV phụ trách" },
            { f: "vd_answered", l: "Nghe máy", show: (v) => (v ? "Đã nghe" : "Nhỡ"), badge: (v) => (v ? "o_signed" : "o_lost") },
            { f: "duration", l: "Giây", r: true },
            { f: "vd_callback_note", l: "Đã gọi lại (NV · lúc)", none: "—" },
            { f: "vd_handled", l: "Đã xử lý", edit: true },
        ],
    },
}, { sequence: 40 });

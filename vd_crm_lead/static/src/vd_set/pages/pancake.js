/** @odoo-module **/
// Cài đặt ▸ Kết nối Pancake (trang FB / TikTok / Zalo cá nhân đổ số khách vào CRM) — thay list/form Odoo gốc.
// KHÔNG cho xoá: xoá = mất lịch sử hội thoại + thống kê xin số, tạo lại thì cron đẩy trùng số cũ → dùng "Đang dùng".
import { VdSetCrud, vdSetPages } from "../vd_set";

const PLATFORM_CLS = { facebook: "o_conn", tiktok: "o_new", zalo: "o_survey", instagram: "o_lost", other: "o_new" };

vdSetPages.add("pancake", {
    menu: "vd_crm_lead.menu_vd_pancake_pages",
    group: "channel", title: "Kết nối Pancake", icon: "share",
    desc: "Trang Pancake đổ số khách vào CRM (FB, TikTok, Zalo)",
    component: VdSetCrud,
    props: {
        model: "vd.pancake.page",
        order: "sequence, id",
        unit: "trang",
        del: false,
        hint: "Mỗi 2 phút hệ thống kéo số khách từ Pancake (bằng Page Access Token) và chia đều cho NV đang bật. " +
              "Tắt \"Đang dùng\" để dừng 1 kênh.",
        empty: "Chưa có trang Pancake nào — bấm Thêm trang.",
        addLabel: "Thêm trang",
        columns: [
            { f: "name", l: "Trang" },
            { f: "platform", l: "Nền tảng", badge: (v) => PLATFORM_CLS[v] || "o_new" },
            { f: "page_id", l: "Page ID" },
            { f: "auto_create_lead", l: "Tự đẩy số", edit: true },
            { f: "active", l: "Đang dùng", edit: true },
            { f: "lead_count", l: "KH đã nhận", r: true },
            { f: "last_event_at", l: "Webhook cuối", none: "—" },
        ],
        rowActions: [{
            l: "Sinh lại secret", method: "action_rotate_secret", show: (r) => r.platform !== "zalo",
            confirm: "Sau khi sinh lại, URL webhook MỚI phải được cập nhật bên Pancake. Tiếp tục?",
        }],
        form: [
            { t: "Trang Pancake", fields: [
                { f: "name", l: "Tên trang", req: true, help: "Đặt đúng tên trang trên Pancake." },
                { f: "platform", l: "Nền tảng", req: true,
                  help: "Đổi nền tảng của trang đang chạy sẽ đổi cả thống kê cũ theo kênh — chỉ đổi khi chọn nhầm." },
                { f: "page_id", l: "Pancake Page ID", req: true },
                { f: "page_access_token", l: "Page Access Token", secret: true, wide: true,
                  help: "Token API của trang trên Pancake. Thiếu token thì hệ thống không kéo được số." },
                { f: "auto_create_lead", l: "Tự đẩy số vào CRM" },
                { f: "active", l: "Đang dùng" },
            ] },
            { t: "Webhook",
              hint: "Facebook / TikTok: dán URL này vào Pancake → Webhook. Zalo cá nhân không có webhook — " +
                    "hệ thống tự kéo số mỗi 2 phút.",
              fields: [
                { f: "webhook_url", l: "Webhook URL", ro: true, copy: true, wide: true, show_if: (d) => d.platform !== "zalo" },
            ] },
        ],
    },
}, { sequence: 30 });

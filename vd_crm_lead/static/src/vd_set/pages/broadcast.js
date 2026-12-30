/** @odoo-module **/
// Cài đặt ▸ Chiến dịch Spam Zalo — thay list/form Odoo gốc.
//  - Bật / dừng CHỈ qua 2 nút "Bắt đầu ngay" / "Kết thúc" (không tick "Đang bật" tay).
//  - Chiến dịch MỚI mặc định hẹn 8:00 sáng mai: mặc định gốc = bây giờ → NV bị khoá ngay khi vừa lưu lần đầu,
//    lúc chưa kịp tải ảnh/video.
import { deserializeDateTime, serializeDateTime } from "@web/core/l10n/dates";
import { VdMediaField } from "../../js/vd_media_field";
import { VdSetCrud, vdSetPages } from "../vd_set";

const { DateTime } = luxon;

function status(r) {
    if (!r.active) return { l: "Đã dừng", c: "o_new" };
    const start = r.start_datetime && deserializeDateTime(r.start_datetime);
    const now = DateTime.now();
    if (!start || start > now) return { l: "Đang chờ", c: "o_quote" };
    if (now < start.plus({ minutes: r.window_minutes || 0 })) return { l: "Đang chạy", c: "o_signed" };
    return { l: "Quá khung giờ", c: "o_lost" };
}

vdSetPages.add("broadcast", {
    menu: "vd_crm_lead.menu_vd_broadcast_campaign",
    group: "staff", title: "Chiến dịch Spam Zalo", icon: "megaphone",
    desc: "Ảnh/video + nội dung NV bắt buộc đăng Zalo",
    component: VdSetCrud,
    props: {
        model: "vd.broadcast.campaign",
        order: "start_datetime desc, id desc",
        unit: "chiến dịch",
        hint: "Đến giờ bắt đầu, NV áp dụng bị khoá màn hình cho tới khi tải ảnh/video, gửi nhóm, đăng cá nhân và báo cáo. " +
              "Chiến dịch tự dừng cuối ngày bắt đầu.",
        empty: "Chưa có chiến dịch nào.",
        filters: [
            { k: "all", l: "Tất cả", domain: () => [] },
            { k: "on", l: "Đang bật", domain: () => [["active", "=", true]] },
            { k: "off", l: "Đã dừng", domain: () => [["active", "=", false]] },
        ],
        also: ["window_minutes", "target_count"],
        columns: [
            { f: "name", l: "Chiến dịch" },
            { f: "start_datetime", l: "Bắt đầu" },
            { f: "active", l: "Trạng thái", show: (v, r) => status(r).l, badge: (v, r) => status(r).c },
            { f: "done_count", l: "Hoàn thành", r: true, show: (v, r) => `${v || 0}/${r.target_count || 0}` },
            { f: "vd_missing_count", l: "Chưa làm", r: true },
            { f: "attachment_ids", l: "Ảnh/Video", r: true, show: (v) => String((v || []).length) },
            { f: "user_ids", l: "Áp dụng", show: (v) => (v && v.length ? v.length + " NV" : "Tất cả NV") },
        ],
        rowActions: [
            { l: "Bắt đầu ngay", method: "action_start_now", show: (r) => status(r).l !== "Đang chạy",
              done: "Đã bắt đầu — NV áp dụng bị khoá trong ≤ 1 phút.",
              confirm: "Đặt giờ bắt đầu = bây giờ và bắt toàn bộ nhân viên spam chiến dịch này NGAY? " +
                       "Báo cáo cũ sẽ bị xoá, mọi NV phải làm lại." },
            { l: "Kết thúc", method: "action_end_campaign", cls: "o_del", show: (r) => r.active, done: "Đã kết thúc chiến dịch.",
              confirm: "KẾT THÚC chiến dịch? Mọi ràng buộc (chờ giờ / bắt tải / bắt báo cáo) được HUỶ — " +
                       "NV đang làm dở được thả, tự vào CRM mà không cần làm nữa." },
        ],
        addLabel: "Chiến dịch mới",
        recName: (r) => r.name,
        delMsg: (r) => `Xoá chiến dịch "${r.name}"? Xoá luôn báo cáo và ảnh/video của chiến dịch.`,
        defaults: () => ({
            start_datetime: serializeDateTime(DateTime.now().plus({ days: 1 }).set({ hour: 8, minute: 0, second: 0, millisecond: 0 })),
        }),
        form: [
            { t: "Thông tin", fields: [
                { f: "name", l: "Tên chiến dịch", req: true },
                { f: "start_datetime", l: "Giờ bắt đầu (khoá NV)", req: true,
                  help: "Đến giờ này NV bị khoá màn hình tới khi làm xong. Giờ đã qua = khoá ngay khi lưu." },
                { f: "window_minutes", l: "Khung khuyến nghị (phút)" },
                { f: "active", l: "Đang bật", ro: true },
                { f: "done_count", l: "Đã hoàn thành", ro: true },
                { f: "target_count", l: "Tổng phải làm", ro: true },
                { f: "user_ids", l: "Nhân viên áp dụng", dom: [["share", "=", false]],
                  help: "Để trống = tất cả nhân viên (trừ admin)." },
            ] },
            { t: "Ảnh / Video", comp: VdMediaField, compProps: (rec) => ({ campaignId: rec.id }) },
            { t: "Tin nhắn gửi NHÓM Zalo", fields: [{ f: "body_html", l: "Nội dung", rows: 8, wide: true }] },
            { t: "Bài đăng trang CÁ NHÂN", fields: [
                { f: "personal_html", l: "Nội dung", rows: 6, wide: true, ph: "Để trống = dùng chung nội dung nhóm" },
            ] },
            { t: "Báo cáo nhân viên",
              hint: "Đỏ = không thực hiện (ghi nhận khi chiến dịch kết thúc / hết ngày).",
              o2m: {
                f: "report_ids", model: "vd.broadcast.report", inv: "campaign_id", ro: true,
                order: "done_at desc, id desc", empty: "Chưa có báo cáo.",
                rowCls: (ln) => (ln.done ? "o_good" : "o_bad"),
                columns: [
                    { f: "user_id", l: "Nhân viên" },
                    { f: "sent_count", l: "Số nhóm đã gửi" },
                    { f: "committed", l: "Cam kết đăng bài" },
                    { f: "done", l: "Hoàn thành" },
                    { f: "done_at", l: "Lúc" },
                    { f: "note", l: "Ghi chú" },
                ],
            } },
        ],
    },
}, { sequence: 50 });

/** @odoo-module **/
// Cài đặt ▸ Hộp thư Facebook/TikTok (gộp 3 màn gốc Chat + Hội thoại (bảng) + Bình luận vào trang chat 3 cột)
// và Kết nối Facebook (App Meta + Webhook + Fanpage) — thay form/list Odoo gốc.
import { Component, onWillStart, useState } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";
import { VdSetClient, VdSetCrud, vdSetPages, vdErr } from "../vd_set";

vdSetPages.add("fb_inbox", {
    menu: ["vd_crm_lead.menu_vd_fb_chat", "vd_crm_lead.menu_vd_fb_inbox", "vd_crm_lead.menu_vd_fb_comments"],
    group: "channel", title: "Hộp thư Facebook / TikTok", icon: "chat",
    desc: "Tin nhắn + bình luận của khách, trả lời ngay",
    component: VdSetClient,
    props: { tag: "vd_crm_lead.fb_chat", cls: "o_vd_set_fill" },
}, { sequence: 10 });

class VdSetFbConnect extends Component {
    static template = "vd_crm_lead.VdSetFbConnect";
    static components = { VdSetCrud };
    static props = ["*"];

    setup() {
        this.orm = useService("orm");
        this.notify = useService("notification");
        this.state = useState({ appId: null });   // null = đang tải, false = chưa có app
        onWillStart(async () => {
            const [app] = await this.orm.searchRead("vd.fb.app", [["active", "in", [true, false]]], ["id"], { order: "id", limit: 1 });
            this.state.appId = app ? app.id : false;
        });
    }
    async createApp() {
        try {
            [this.state.appId] = await this.orm.create("vd.fb.app", [{ name: "VINADUY Facebook App" }]);
        } catch (e) {
            this.notify.add(vdErr(e), { type: "danger" });
        }
    }
    get appCrud() {
        return {
            model: "vd.fb.app", resId: this.state.appId, columns: [], create: false, del: false,
            rowActions: [{ l: "Sinh lại Verify Token", method: "action_rotate_verify_token",
                           confirm: "Token cũ hết hiệu lực khi Meta xác minh lại — phải dán token mới vào Meta → Webhooks." }],
            form: [
                { t: "App Meta", fields: [
                    { f: "name", l: "Tên App", req: true },
                    { f: "app_id", l: "App ID", help: "developers.facebook.com → App → Settings → Basic." },
                    { f: "app_secret", l: "App Secret", secret: true },
                    { f: "graph_version", l: "Graph API version", req: true, ph: "v21.0" },
                    { f: "active", l: "Đang dùng" },
                ] },
                { t: "Webhook (dán vào Meta)",
                  hint: "Meta → Webhooks: dán URL + Verify Token, tick messages, messaging_postbacks, feed. " +
                        "Rồi thêm fanpage bên dưới → Đăng ký webhook → Kiểm tra token.",
                  fields: [
                    { f: "webhook_url", l: "Webhook URL", ro: true, copy: true, wide: true },
                    { f: "verify_token", l: "Verify Token", ro: true, copy: true, wide: true },
                ] },
            ],
        };
    }
    get pageCrud() {
        return {
            model: "vd.fb.page", domain: [["app_id", "=", this.state.appId]], defaults: { app_id: this.state.appId },
            order: "sequence, id", unit: "fanpage", addLabel: "Thêm fanpage", del: false,
            empty: "Chưa có fanpage nào — bấm Thêm fanpage.",
            columns: [
                { f: "name", l: "Fanpage" },
                { f: "fb_page_id", l: "Page ID" },
                { f: "platform", l: "Nền tảng" },
                { f: "auto_create_lead", l: "Tự tạo KH khi có SĐT", edit: true },
                { f: "team_id", l: "Team mặc định" },
                { f: "last_event_at", l: "Sự kiện lần cuối" },
                { f: "conversation_count", l: "Hội thoại", r: true },
                { f: "active", l: "Đang dùng", edit: true },
            ],
            rowActions: [
                { l: "Đăng ký webhook", method: "action_subscribe_page" },
                { l: "Kiểm tra token", method: "action_check_token" },
                { l: "Tải bình luận", method: "action_pull_comments" },
            ],
            form: [{ fields: [
                { f: "name", l: "Tên page", req: true },
                { f: "fb_page_id", l: "Facebook Page ID", req: true },
                { f: "platform", l: "Nền tảng", req: true },
                { f: "team_id", l: "Team mặc định" },
                { f: "page_access_token", l: "Page Access Token", secret: true, req: true, wide: true,
                  help: "PAGE token (lấy qua /me/accounts), đủ quyền pages_messaging, pages_read_engagement, " +
                        "pages_manage_engagement, pages_manage_metadata, pages_show_list." },
                { f: "auto_create_lead", l: "Tự tạo KH khi có SĐT" },
                { f: "active", l: "Đang dùng" },
            ] }],
        };
    }
}

vdSetPages.add("fb_app", {
    menu: "vd_crm_lead.menu_vd_fb_app",
    group: "channel", title: "Kết nối Facebook", icon: "link",
    desc: "App Meta, webhook, fanpage + token",
    component: VdSetFbConnect,
}, { sequence: 20 });

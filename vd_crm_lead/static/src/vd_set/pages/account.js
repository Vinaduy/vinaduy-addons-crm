/** @odoo-module **/
// Cài đặt ▸ Tài khoản của tôi (thay hộp thoại "Tuỳ chọn" của Odoo) + Đăng xuất.
import { Component, useState } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";
import { user } from "@web/core/user";
import { browser } from "@web/core/browser/browser";
import { VdSetCrud, vdSetPages, vdErr } from "../vd_set";

class VdSetAccount extends Component {
    static template = "vd_crm_lead.VdSetAccount";
    static components = { VdSetCrud };
    static props = ["*"];

    setup() {
        this.orm = useService("orm");
        this.notify = useService("notification");
        this.action = useService("action");
        this.pw = useState({ old: "", n1: "", n2: "", busy: false });
        this.crud = {
            model: "res.users",
            resId: user.userId,
            columns: [],
            del: false,
            create: false,
            // Ngôn ngữ / múi giờ nằm trong phiên đăng nhập → nạp lại phiên thì mới có tác dụng.
            onSaved: (vals) => { if ("lang" in vals || "tz" in vals) this.action.doAction("reload_context"); },
            form: [
                { t: "Thông tin", fields: [
                    { f: "image_1920", l: "Ảnh đại diện", img: true, img_field: "avatar_128", accept: "image/*", wide: true },
                    { f: "name", l: "Họ tên" },
                    { f: "login", l: "Tên đăng nhập", ro: true },
                    { f: "email", l: "Email" },
                ] },
                { t: "Tuỳ chọn", fields: [
                    { f: "lang", l: "Ngôn ngữ", req: true },
                    { f: "tz", l: "Múi giờ" },
                    { f: "notification_type", l: "Nhận thông báo",
                      sel: [["email", "Qua email"], ["inbox", "Trong hộp thư Odoo"]] },
                ] },
            ],
        };
    }
    async changePw() {
        const p = this.pw;
        if (!p.old || !p.n1) return this.notify.add("Nhập mật khẩu cũ và mật khẩu mới.", { type: "warning" });
        if (p.n1 !== p.n2) return this.notify.add("Hai lần nhập mật khẩu mới không giống nhau.", { type: "warning" });
        p.busy = true;
        try {
            await this.orm.call("res.users", "vd_change_my_password", [p.old, p.n1]);   // ≥ 6 ký tự như mọi nơi
        } catch (e) {
            p.busy = false;
            const msg = vdErr(e);
            this.notify.add(/access denied|accessdenied/i.test(msg) ? "Mật khẩu cũ không đúng." : msg, { type: "danger" });
            return;
        }
        // Đổi mật khẩu → phiên cũ hết hiệu lực: đăng nhập lại bằng mật khẩu mới.
        this.notify.add("Đã đổi mật khẩu. Đăng nhập lại bằng mật khẩu mới.", { type: "success" });
        browser.setTimeout(() => browser.location.reload(), 1500);
    }
}

vdSetPages.add("account", {
    group: "account", title: "Tài khoản của tôi", icon: "user",
    desc: "Tên, ảnh, email, ngôn ngữ, đổi mật khẩu",
    component: VdSetAccount,
}, { sequence: 10 });

vdSetPages.add("logout", {
    group: "account", title: "Đăng xuất", icon: "logout", danger: true,
    desc: "Thoát khỏi tài khoản trên máy này",
    run: () => { browser.location.href = "/web/session/logout"; },
}, { sequence: 20 });

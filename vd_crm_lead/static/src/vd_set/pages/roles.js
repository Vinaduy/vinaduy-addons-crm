/** @odoo-module **/
// Cài đặt ▸ Phân quyền (thay list gốc vd.crm.role.config). 4 vị trí cố định; chỉ "Chuyển KH" có tác
// dụng ngay khi bật/tắt (can_user_reassign). Thành viên = NV có vị trí CAO NHẤT là vị trí đó; đổi vị trí
// qua res.users.vd_board_save_user (đồng bộ đủ nhóm quyền + trang chủ, giống trang Quản lý nhân viên).
import { Component, onWillStart, useState } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";
import { user } from "@web/core/user";
import { ConfirmationDialog } from "@web/core/confirmation_dialog/confirmation_dialog";
import { vdSetPages, vdErr } from "../vd_set";

// role_code của bảng → res.users.vd_crm_role
const ROLE_OF = { employee: "employee", team_leader: "team_leader", deputy: "director", admin: "admin" };
const FLAGS = [["can_read", "Xem"], ["can_create", "Thêm"], ["can_write", "Sửa"], ["can_unlink", "Xoá"]];
const SCOPES = [["own", "Của mình"], ["team", "Cả team"], ["all", "Tất cả"]];

class VdSetRoles extends Component {
    static template = "vd_crm_lead.VdSetRoles";
    static props = ["*"];

    setup() {
        this.orm = useService("orm");
        this.notify = useService("notification");
        this.dialog = useService("dialog");
        this.FLAGS = FLAGS;
        this.SCOPES = SCOPES;
        this.state = useState({ roles: null, users: [], roleSel: [], open: {}, busy: false });
        onWillStart(() => this.load());
    }
    async load() {
        const [roles, users, meta] = await Promise.all([
            this.orm.searchRead("vd.crm.role.config", [], ["name", "sequence", "role_code", "group_id", "scope",
                "can_read", "can_create", "can_write", "can_unlink", "can_reassign_lead", "note"], { order: "sequence, id" }),
            this.orm.searchRead("res.users", [["share", "=", false]], ["name", "login", "vd_team", "vd_crm_role"], { order: "name" }),
            this.orm.call("res.users", "fields_get", [["vd_crm_role"]], { attributes: ["selection"] }),
        ]);
        this.state.roles = roles;
        this.state.users = users;
        this.state.roleSel = meta.vd_crm_role.selection;
    }
    members(r) { return this.state.users.filter((u) => u.vd_crm_role === ROLE_OF[r.role_code]); }
    others(r) { return this.state.users.filter((u) => u.vd_crm_role !== ROLE_OF[r.role_code] && !this.locked(u)); }
    get outside() { return this.state.users.filter((u) => !Object.values(ROLE_OF).includes(u.vd_crm_role)); }
    locked(u) { return u.id === user.userId || u.login === "admin"; }
    isAdminRow(r) { return r.role_code === "admin"; }
    toggleOpen(r) { this.state.open[r.id] = !this.state.open[r.id]; }
    async setField(r, f, v) {
        const old = r[f];
        r[f] = v;
        try {
            await this.orm.write("vd.crm.role.config", [r.id], { [f]: v });
        } catch (e) {
            r[f] = old;
            this.notify.add(vdErr(e), { type: "danger" });
        }
    }
    onText(r, f, ev) {
        const v = ev.target.value.trim();
        if (f === "name" && !v) {
            ev.target.value = r.name;
            return;
        }
        if (v !== (r[f] || "")) this.setField(r, f, v || false);
    }
    // Đổi vị trí = đổi nhóm quyền NGAY → hỏi lại (chọn nhầm 1 dòng là cấp quyền nhầm).
    setRole(u, role, ev) {
        if (!role || role === u.vd_crm_role) return;
        const label = (this.state.roleSel.find((o) => o[0] === role) || [])[1] || role;
        this.dialog.add(ConfirmationDialog, {
            title: "Đổi vị trí",
            body: `Chuyển ${u.name} sang "${label}"?` + (role === "admin" ? " Admin có TOÀN QUYỀN hệ thống." : ""),
            confirmLabel: "Chuyển",
            confirm: () => this._saveRole(u, role),
            cancel: () => { if (ev) ev.target.value = u.vd_crm_role || ""; },
        });
    }
    async _saveRole(u, role) {
        this.state.busy = true;
        try {
            await this.orm.call("res.users", "vd_board_save_user", [u.id, { role }]);
            this.notify.add(`Đã chuyển ${u.name} sang vị trí mới.`, { type: "success" });
            await this.load();
        } catch (e) {
            this.notify.add(vdErr(e), { type: "danger" });
        } finally {
            this.state.busy = false;
        }
    }
    onAdd(r, ev) {
        const uid = parseInt(ev.target.value, 10);
        ev.target.value = "";
        const u = this.state.users.find((x) => x.id === uid);
        if (u) this.setRole(u, ROLE_OF[r.role_code]);
    }
}

vdSetPages.add("roles", {
    menu: "vd_crm_lead.menu_vd_crm_role_config",
    group: "staff", title: "Phân quyền", icon: "lock",
    desc: "Vị trí, ai được chuyển khách, ai giữ vị trí nào",
    component: VdSetRoles,
}, { sequence: 20 });

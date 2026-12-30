/** @odoo-module **/
/**
 * TRANG "CÀI ĐẶT" KIỂU MỚI (user 30/12/2026): bấm bánh răng → ra trang luôn (trong khung admin,
 * hoặc trang phủ ở trang NV), thay MỌI màn Odoo gốc của bánh răng cũ.
 *  - Mỗi trang con đăng ký vào registry "vd_set_pages" (pages/*.js) kèm menu Odoo tương ứng
 *    → chỉ hiện khi user THẤY menu đó (giữ nguyên phân quyền Odoo).
 *  - Menu CRM nào chưa có trang mới vẫn hiện ở nhóm "Khác" và mở màn Odoo như cũ.
 *  - VdSetCrud: bảng + trang sửa dùng chung cho các model cấu hình; ghi thẳng qua ORM.
 */
import { Component, onWillStart, onWillUnmount, useState, useSubEnv } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { browser } from "@web/core/browser/browser";
import { ConfirmationDialog } from "@web/core/confirmation_dialog/confirmation_dialog";
import { deserializeDate, deserializeDateTime, serializeDateTime } from "@web/core/l10n/dates";

const { DateTime } = luxon;

export const vdSetPages = registry.category("vd_set_pages");

export const VD_SET_GROUPS = [
    { k: "quote", l: "Báo giá" },
    { k: "staff", l: "Nhân viên & tổng đài" },
    { k: "channel", l: "Kênh khách hàng" },
    { k: "system", l: "Hệ thống" },
    { k: "other", l: "Khác" },
    { k: "account", l: "Tài khoản" },
];
const VD_SET_PAGE_KEY = "vd_set_page";
const CRM_ROOT = "crm.crm_menu_root";
// Bản thân trang CRM (dashboard) không phải 1 mục cài đặt.
const VD_SET_SKIP = ["vd_crm_lead.menu_vd_crm_dashboard"];

export const vdErr = (e) => (e && e.data && e.data.message) || (e && e.message) || String(e);
export const vdMoney = (v) => (v || v === 0 ? Math.round(v).toLocaleString("vi-VN") : "");
const vdDec = (v) => (v || v === 0 ? Number(v).toLocaleString("vi-VN", { maximumFractionDigits: 6 }) : "");
const NUM_TYPES = new Set(["integer", "float", "monetary"]);
// Trường html sửa dạng CHỮ THƯỜNG (người dùng không thấy thẻ <p>): html → chữ khi hiện, chữ → html khi ghi.
const htmlToText = (html) => {
    if (!html) return "";
    // khoảng trắng / xuống dòng trong mã HTML không có nghĩa → gộp trước; </p> = dòng trống (đoạn mới).
    const src = String(html).replace(/\s+/g, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<li[^>]*>/gi, "\n• ")
        .replace(/<\/p>/gi, "\n\n").replace(/<\/(div|h\d|tr|ul|ol)>/gi, "\n");
    const txt = new DOMParser().parseFromString(src, "text/html").body.textContent || "";
    return txt.split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
};
const textToHtml = (text) => {
    const t = String(text || "").trim();
    if (!t) return false;
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return t.split(/\n{2,}/).map((p) => `<p>${p.split("\n").map(esc).join("<br/>")}</p>`).join("");
};

// Mở trang Cài đặt ở 1 trang con định trước (vd "account") — gọi TRƯỚC khi gắn VdSettings.
export function vdSetPreselect(key) {
    try {
        if (key) browser.sessionStorage.setItem(VD_SET_PAGE_KEY, key);
        else browser.sessionStorage.removeItem(VD_SET_PAGE_KEY);
    } catch (_e) { /* sessionStorage bị chặn */ }
}

// ---------------------------------------------------------------------------------------------
// Trang "Cài đặt": lưới thẻ theo nhóm → bấm thẻ = mở trang con ngay tại chỗ.
// props: skip = [xmlid menu không hiện] (admin đã có trang riêng trong khung).
// ---------------------------------------------------------------------------------------------
export class VdSettings extends Component {
    static template = "vd_crm_lead.VdSettings";
    static props = { skip: { type: Array, optional: true } };

    setup() {
        this.menuSvc = useService("menu");
        this.action = useService("action");
        this.dialog = useService("dialog");
        this.cruds = new Set();   // VdSetCrud đang mở bên trong (để biết còn thay đổi chưa lưu)
        useSubEnv({ vdSetCruds: this.cruds });
        let key = "";
        try { key = browser.sessionStorage.getItem(VD_SET_PAGE_KEY) || ""; } catch (_e) { /* bị chặn */ }
        this.state = useState({ key: this.items.some((i) => i.key === key && !i.native && !i.run) ? key : "" });
    }
    // Menu lá của app CRM user nhìn thấy (menu service đã lọc theo nhóm quyền).
    get visibleMenus() {
        const out = new Map();
        const app = this.menuSvc.getApps().find((a) => a.xmlid === CRM_ROOT);
        const walk = (m) => {
            for (const c of m.childrenTree) {
                if (c.childrenTree.length) walk(c);
                else if (c.actionID) out.set(c.xmlid, c);
            }
        };
        if (app) walk(this.menuSvc.getMenuAsTree(app.id));
        return out;
    }
    get items() {
        const vis = this.visibleMenus;
        const skip = new Set([...VD_SET_SKIP, ...(this.props.skip || [])]);
        const claimed = new Set();
        const items = [];
        for (const [key, p] of vdSetPages.getEntries()) {
            const menus = [].concat(p.menu || []);
            for (const m of menus) claimed.add(m);
            if (menus.length && !menus.some((m) => vis.has(m) && !skip.has(m))) continue;
            items.push({ key, ...p });
        }
        for (const [xmlid, m] of vis) {
            if (!claimed.has(xmlid) && !skip.has(xmlid)) {
                items.push({ key: "menu:" + m.id, title: m.name, icon: "doc", group: "other", native: m,
                             desc: "Mở màn hình Odoo" });
            }
        }
        return items;
    }
    get groups() {
        const items = this.items;
        return VD_SET_GROUPS.map((g) => ({ ...g, items: items.filter((i) => (i.group || "other") === g.k) }))
            .filter((g) => g.items.length);
    }
    get page() {
        return this.state.key ? this.items.find((i) => i.key === this.state.key) : null;
    }
    open(item) {
        if (![...this.cruds].some((c) => c.state.rec && c.state.dirty)) return this._open(item);
        this.dialog.add(ConfirmationDialog, {
            title: "Bỏ thay đổi?", body: "Bạn có thay đổi chưa lưu. Bỏ và rời trang này?",
            confirmLabel: "Bỏ thay đổi", confirm: () => this._open(item), cancel: () => {},
        });
    }
    _open(item) {
        if (item && item.native) {
            this.action.doAction(item.native.actionID);
            return;
        }
        if (item && item.run) {
            item.run(this.env);
            return;
        }
        this.state.key = item ? item.key : "";
        vdSetPreselect(this.state.key);
    }
}

// ---------------------------------------------------------------------------------------------
// Nhúng 1 client action Odoo có sẵn (trang tự viết) vào trong khung.
// ---------------------------------------------------------------------------------------------
export class VdSetClient extends Component {
    static template = "vd_crm_lead.VdSetClient";
    static props = { tag: String, cls: { type: String, optional: true }, params: { type: Object, optional: true } };
    setup() {
        this.Comp = registry.category("actions").get(this.props.tag, null);
        this.fakeAction = { type: "ir.actions.client", tag: this.props.tag, params: this.props.params || {}, context: {} };
    }
}

// ---------------------------------------------------------------------------------------------
// VdSetMatrix — vài bản ghi CỐ ĐỊNH (vd 3 vùng Bắc/Trung/Nam) × nhiều ô số: dòng = hạng mục,
// cột = bản ghi. Sửa ô → tô vàng; "Lưu thay đổi" chỉ ghi các ô ĐÃ ĐỔI (có model kích hoạt
// thông báo theo TÊN trường được ghi, không theo giá trị).
// props: model, order?, colLabel?(rec), hint?, foot?,
//   sections: [{ t, hint?, rows: [{ f, f2? (ô "đến" của khoảng), l, fmt: money|dec|int|text, unit?, min? }] }]
//   confirm?(keys) → chữ hỏi lại trước khi lưu (null = không hỏi)
// ---------------------------------------------------------------------------------------------
export class VdSetMatrix extends Component {
    static template = "vd_crm_lead.VdSetMatrix";
    static props = ["*"];

    setup() {
        this.orm = useService("orm");
        this.notify = useService("notification");
        this.dialog = useService("dialog");
        this.state = useState({ recs: null, draft: {}, busy: false, canWrite: false });
        onWillStart(() => this.load());
    }
    get rows() { return this.props.sections.flatMap((s) => s.rows); }
    get fieldNames() {
        const out = new Set(["display_name"]);
        for (const r of this.rows) {
            out.add(r.f);
            if (r.f2) out.add(r.f2);
        }
        return [...out];
    }
    async load() {
        const [recs, canWrite] = await Promise.all([
            this.orm.searchRead(this.props.model, this.props.domain || [], this.fieldNames, { order: this.props.order || "id" }),
            this.orm.call(this.props.model, "has_access", [[], "write"]),
        ]);
        this.state.recs = recs;
        this.state.canWrite = canWrite;
        this.state.draft = {};
    }
    colLabel(rec) { return (this.props.colLabel && this.props.colLabel(rec)) || rec.display_name; }
    val(rec, f) {
        const d = this.state.draft[rec.id];
        return d && f in d ? d[f] : rec[f];
    }
    shown(rec, row, f) {
        const v = this.val(rec, f);
        if (row.fmt === "text") return v || "";
        if (v === false || v === null || v === undefined) return "";
        return row.fmt === "money" || row.fmt === "int" ? vdMoney(v) : vdDec(v);
    }
    changed(rec, f) {
        const d = this.state.draft[rec.id];
        return !!(d && f in d);
    }
    onCell(rec, row, f, ev) {
        const raw = ev.target.value;
        let v;
        if (row.fmt === "text") v = raw.trim() ? raw : false;
        else if (row.fmt === "money" || row.fmt === "int") {
            const n = parseInt(String(raw).replace(/[^\d-]/g, ""), 10);
            v = Number.isFinite(n) ? n : 0;
        } else {
            const n = parseFloat(String(raw).replace(/\s/g, "").replace(",", "."));
            v = Number.isFinite(n) ? n : 0;
        }
        const d = { ...(this.state.draft[rec.id] || {}) };
        if ((v || false) === (rec[f] || false)) delete d[f];
        else d[f] = v;
        if (Object.keys(d).length) this.state.draft[rec.id] = d;
        else delete this.state.draft[rec.id];
        ev.target.value = this.shown(rec, row, f);
    }
    get nChanged() { return Object.values(this.state.draft).reduce((n, d) => n + Object.keys(d).length, 0); }
    reset() { this.state.draft = {}; }
    _invalid() {
        for (const rec of this.state.recs) {
            for (const row of this.rows) {
                if (row.fmt === "text") continue;
                const v = this.val(rec, row.f);
                if (row.min !== undefined && (v || 0) < row.min) return `${row.l} (${this.colLabel(rec)}) phải ≥ ${row.min}.`;
                if (row.f2 && (v || 0) > (this.val(rec, row.f2) || 0)) return `${row.l} (${this.colLabel(rec)}): "từ" lớn hơn "đến".`;
            }
        }
        return "";
    }
    async save() {
        const bad = this._invalid();
        if (bad) return this.notify.add(bad, { type: "warning" });
        const keys = [...new Set(Object.values(this.state.draft).flatMap((d) => Object.keys(d)))];
        if (!keys.length) return;
        const go = async () => {
            this.state.busy = true;
            try {
                for (const [id, vals] of Object.entries(this.state.draft)) {
                    await this.orm.write(this.props.model, [parseInt(id, 10)], vals);
                }
                this.notify.add(this.props.savedMsg || "Đã lưu.", { type: "success" });
                await this.load();
            } catch (e) {
                this.notify.add(vdErr(e), { type: "danger" });
            } finally {
                this.state.busy = false;
            }
        };
        const ask = this.props.confirm && this.props.confirm(keys);
        if (ask) this.dialog.add(ConfirmationDialog, { title: "Lưu thay đổi?", body: ask, confirmLabel: "Lưu", confirm: go, cancel: () => {} });
        else await go();
    }
}

// ---------------------------------------------------------------------------------------------
// VdSetCrud — bảng + trang sửa cho 1 model cấu hình.
// props:
//   model, domain?, order?, context?, limit? (phân trang phía server khi bảng lớn)
//   columns: [{ f, l?, fmt?, edit?, w?, show?(value,row) }]   (edit = sửa thẳng trong bảng)
//   form?: [{ t?, hint?, fields: [f | { f, l?, fmt?, ro?, req?, fn?, help?, wide?, rows?, ph? }] ,
//             o2m?: { f, model, inv, columns, order?, add? } }]
//   search?: [f]  ô tìm (lọc phía client; khi có limit → lọc ilike phía server)
//   filters?: [{ k, l, domain: () => [] }]  nút lọc nhanh
//   create?, del? (mặc định true), defaults?: {}, rowActions?/headActions?: [{ l, method, cls?, confirm?, show?(r) }]
//   hint?: chữ giải thích trên bảng; recName?(r) tên bản ghi trên trang sửa
// ---------------------------------------------------------------------------------------------
export class VdSetCrud extends Component {
    static template = "vd_crm_lead.VdSetCrud";
    static props = ["*"];

    setup() {
        this.orm = useService("orm");
        this.notify = useService("notification");
        this.dialog = useService("dialog");
        this.action = useService("action");
        const f0 = (this.props.filters || [])[0];
        this.state = useState({
            rows: null, total: 0, q: "", filter: f0 ? f0.k : "", page: 0,
            rec: null,        // bản ghi đang sửa ({} = thêm mới)
            draft: {}, dirty: false, busy: false,
            lines: {},        // { o2m field: [dòng] }
            opts: {},         // { model quan hệ: [[id, tên]] }
        });
        this.meta = {};
        this.lineMeta = {};
        const reg = this.env.vdSetCruds;
        if (reg) {
            reg.add(this);
            onWillUnmount(() => reg.delete(this));
        }
        onWillStart(() => this._init());
    }

    // ----- cấu hình -----
    _fd(model, spec, metaMap) {
        const s = typeof spec === "string" ? { f: spec } : spec;
        const m = metaMap[s.f] || {};
        return {
            ...s,
            l: s.l || m.string || s.f,
            type: s.type || m.type || "char",
            sel: s.sel || m.selection || [],
            rel: m.relation,
            req: s.req ?? !!m.required,
            ro: s.ro ?? !!m.readonly,
            help: s.help || "",   // chỉ chữ giải thích viết riêng (help gốc Odoo dài, tiếng Anh)
            model,
        };
    }
    get cols() { return this.props.columns.map((c) => this._fd(this.props.model, c, this.meta)); }
    // Trường không có trên server (module chưa cài) tự ẩn; mục rỗng ẩn luôn.
    get sections() {
        return (this.props.form || []).map((s, i) => ({
            ...s,
            key: i,
            fds: (s.fields || []).map((f) => this._fd(this.props.model, f, this.meta)).filter((fd) => fd.f in this.meta),
            o2m: s.o2m && {
                ...s.o2m,
                cols: s.o2m.columns.map((c) => this._fd(s.o2m.model, c, this.lineMeta[s.o2m.model] || {})),
            },
        })).filter((s) => s.fds.length || s.o2m || s.comp);
    }
    get formFds() { return this.sections.flatMap((s) => s.fds); }
    get canCreate() { return this.props.create !== false && !!this.props.form; }
    get canDelete() { return this.props.del !== false; }

    async _init() {
        const names = new Set(["display_name", ...(this.props.also || [])]);
        for (const c of this.props.columns) names.add(c.f || c);
        for (const s of this.props.form || []) {
            for (const f of s.fields || []) {
                const fs = typeof f === "string" ? { f } : f;
                names.add(fs.f);
                if (fs.fn) names.add(fs.fn);
            }
        }
        const attrs = ["type", "string", "selection", "relation", "required", "readonly", "help"];
        this.meta = await this.orm.call(this.props.model, "fields_get", [[...names]], { attributes: attrs });
        for (const s of this.props.form || []) {
            if (!s.o2m) continue;
            const ln = new Set(s.o2m.columns.map((c) => c.f || c));
            this.lineMeta[s.o2m.model] = await this.orm.call(s.o2m.model, "fields_get", [[...ln]], { attributes: attrs });
        }
        // resId = chỉ 1 bản ghi (vd tài khoản của tôi); transient = res.config.settings: vào thẳng trang sửa.
        if (this.props.resId || this.props.transient) {
            await this.openRec(this.props.resId ? { id: this.props.resId } : null);
            return;
        }
        // Quan hệ hiện trong bảng (many2many) cần sẵn tên.
        await Promise.all(this.cols.filter((c) => c.type === "many2many" && !c.show).map((c) => this._loadOpts(c.rel, c.dom)));
        await this.load();
    }
    // also = trường đọc thêm cho dòng bảng (dùng trong show/badge/sub) dù không thành cột.
    get readFields() {
        const out = new Set(["display_name", ...this.cols.map((c) => c.f), ...(this.props.also || [])]);
        for (const c of this.props.columns) if (c.fn) out.add(c.fn);
        return [...out].filter((f) => f === "display_name" || f in this.meta);
    }
    _domain() {
        const dom = [...(this.props.domain || [])];
        const flt = (this.props.filters || []).find((x) => x.k === this.state.filter);
        if (flt && flt.domain) dom.push(...flt.domain());
        const q = this.state.q.trim();
        if (this.props.limit && q && (this.props.search || []).length) {
            const s = this.props.search;
            const term = this.props.searchMap ? this.props.searchMap(q) : q;
            for (let i = 1; i < s.length; i++) dom.push("|");
            for (const f of s) dom.push([f, "ilike", term]);
        }
        return dom;
    }
    get ctx() { return { active_test: false, bin_size: true, ...(this.props.context || {}) }; }
    async load() {
        const req = (this._loadReq = (this._loadReq || 0) + 1);
        const dom = this._domain();
        const kw = { order: this.props.order || "id desc", context: this.ctx };
        if (this.props.limit) {
            kw.limit = this.props.limit;
            kw.offset = this.state.page * this.props.limit;
        }
        try {
            const [rows, total] = await Promise.all([
                this.orm.searchRead(this.props.model, dom, this.readFields, kw),
                this.props.limit ? this.orm.searchCount(this.props.model, dom, { context: this.ctx }) : null,
            ]);
            if (req !== this._loadReq) return;
            this.state.rows = rows;
            this.state.total = total ?? rows.length;
        } catch (e) {
            if (req !== this._loadReq) return;
            this.state.rows = [];
            this.notify.add(vdErr(e), { type: "danger" });
        }
    }
    // Lựa chọn của 1 quan hệ (fd.dom = lọc thêm, vd chỉ user nội bộ) — 1 lần cho mỗi model quan hệ.
    async _loadOpts(rel, dom) {
        if (!rel || this.state.opts[rel]) return;
        this.state.opts[rel] = await this.orm.call(rel, "name_search", [], { name: "", args: dom || [], limit: 1000 });
    }

    // ----- bảng -----
    get shownRows() {
        const rows = this.state.rows || [];
        const q = this.state.q.trim().toLowerCase();
        if (!q || this.props.limit) return rows;
        const fs = this.props.search || this.cols.map((c) => c.f);
        return rows.filter((r) => fs.some((f) => this.txt(r, this._fd(this.props.model, f, this.meta)).toLowerCase().includes(q)));
    }
    get pages() { return this.props.limit ? Math.ceil(this.state.total / this.props.limit) : 1; }
    rowActs(r) { return (this.props.rowActions || []).filter((a) => !a.show || a.show(r)); }
    get hasRowBtns() { return !!(this.props.rowActions || []).length || (this.canDelete && !!this.props.delInList); }
    isNum(fd) { return NUM_TYPES.has(fd.type) || fd.fmt === "money"; }
    roTxt(fd, row, line) { return this.txt(row || (line && line.row) || this.state.rec || {}, fd); }
    onQ(ev) {
        this.state.q = ev.target.value;
        if (this.props.limit) {
            clearTimeout(this._qt);
            this._qt = setTimeout(() => { this.state.page = 0; this.load(); }, 350);
        }
    }
    setFilter(k) {
        this.state.filter = k;
        this.state.page = 0;
        this.load();
    }
    go(d) {
        this.state.page = Math.max(0, Math.min(this.pages - 1, this.state.page + d));
        this.load();
    }
    // Chữ hiển thị 1 ô (fd.none = chữ khi rỗng, vd "Mọi vùng").
    txt(r, fd) {
        const s = this._txt(r[fd.f], r, fd);
        return s === "" && fd.none ? fd.none : s;
    }
    _txt(v, r, fd) {
        if (fd.show) return fd.show(v, r) ?? "";
        switch (fd.fmt || fd.type) {
            case "many2one": return v ? v[1] : "";
            case "many2many": case "one2many": {
                const names = new Map((this.state.opts[fd.rel] || []).map((o) => [o[0], o[1]]));
                return (v || []).map((id) => names.get(id) || "#" + id).join(", ");
            }
            case "selection": return v ? ((fd.sel.find((s) => s[0] === v) || [])[1] ?? v) : "";
            case "boolean": return v ? "Có" : "Không";
            case "money": case "monetary": case "integer": return vdMoney(v);
            case "float": return vdDec(v);
            case "pct": return v || v === 0 ? vdDec(v) + "%" : "";
            case "date": return v ? deserializeDate(v).toFormat("dd/MM/yyyy") : "";
            case "datetime": return v ? deserializeDateTime(v).toFormat("HH:mm dd/MM/yyyy") : "";
            case "binary": return v ? (fd.fn && r[fd.fn]) || "Có file" : "";
            default: return v === false || v === null || v === undefined ? "" : String(v);
        }
    }
    async copy(text) {
        try {
            await browser.navigator.clipboard.writeText(text || "");
            this.notify.add("Đã chép.", { type: "success" });
        } catch (_e) {
            this.notify.add("Trình duyệt chặn chép — bôi đen rồi Ctrl+C.", { type: "warning" });
        }
    }
    async cellSave(r, fd, val) {
        try {
            await this.orm.write(this.props.model, [r.id], { [fd.f]: this._toServer(fd, val) });
            const [fresh] = await this.orm.read(this.props.model, [r.id], this.readFields, { context: this.ctx });
            Object.assign(r, fresh);
        } catch (e) {
            this.notify.add(vdErr(e), { type: "danger" });
            await this.load();
        }
    }
    async runAction(a, r) {
        const go = async () => {
            this.state.busy = true;
            try {
                const res = await this.orm.call(this.props.model, a.method, r ? [[r.id]] : [], {});
                if (res && typeof res === "object" && res.type) await this.action.doAction(res);
                else if (a.done) this.notify.add(a.done, { type: "success" });
            } catch (e) {
                this.notify.add(vdErr(e), { type: "danger" });
            } finally {
                this.state.busy = false;
            }
            if (this.props.resId) return this.openRec({ id: this.props.resId });
            await this.load();
            if (r && this.state.rec && this.state.rec.id === r.id) await this.openRec(this.state.rows.find((x) => x.id === r.id) || r);
        };
        if (a.confirm) this.dialog.add(ConfirmationDialog, { title: a.l, body: a.confirm, confirm: go, cancel: () => {} });
        else await go();
    }
    del(r) {
        this.dialog.add(ConfirmationDialog, {
            title: "Xoá",
            body: this.props.delMsg ? this.props.delMsg(r) : `Xoá "${r.display_name || ""}"? Không khôi phục được.`,
            confirmLabel: "Xoá",
            confirm: async () => {
                try {
                    await this.orm.unlink(this.props.model, [r.id]);
                    this.state.rec = null;
                    this.notify.add("Đã xoá.", { type: "success" });
                } catch (e) {
                    this.notify.add(vdErr(e), { type: "danger" });
                }
                await this.load();
            },
            cancel: () => {},
        });
    }

    // ----- trang sửa -----
    get recTitle() {
        const r = this.state.rec;
        if (!r) return "";
        if (!r.id) return this.props.transient ? this.props.formTitle || "" : "Thêm mới";
        return (this.props.recName && this.props.recName(r)) || r.display_name || "#" + r.id;
    }
    async openRec(r) {
        if (!this.props.form) return;
        const req = (this._openReq = (this._openReq || 0) + 1);
        const fds = this.formFds;
        await Promise.all(fds.filter((f) => f.rel && ["many2one", "many2many"].includes(f.type)).map((f) => this._loadOpts(f.rel, f.dom)));
        // fd.secret (token, mật khẩu app): KHÔNG đọc giá trị về trình duyệt — chỉ biết đã có hay chưa.
        const names = [...new Set(["display_name", ...fds.filter((f) => !f.secret).map((f) => f.f),
                                   ...fds.filter((f) => f.fn).map((f) => f.fn)])];
        let rec;
        if (r && r.id) {
            [rec] = await this.orm.read(this.props.model, [r.id], names, { context: this.ctx });
            for (const fd of fds.filter((f) => f.secret)) {
                rec["__has_" + fd.f] = !!(await this.orm.searchCount(this.props.model,
                    [["id", "=", rec.id], [fd.f, "!=", false]], { context: this.ctx }));
            }
        } else {
            rec = await this.orm.call(this.props.model, "default_get", [names], { context: this.props.context || {} });
            const dft = this.props.defaults;
            this._dft = (typeof dft === "function" ? dft() : dft) || {};   // gửi kèm khi tạo (kể cả trường ngoài form, vd app_id)
            Object.assign(rec, this._dft);
            const secrets = fds.filter((f) => f.secret).map((f) => f.f);
            if (this.props.transient && secrets.length) {
                const cur = await this.orm.call(this.props.model, "default_get", [secrets]);
                for (const f of secrets) rec["__has_" + f] = !!cur[f];
            }
        }
        if (req !== this._openReq) return;
        const draft = {};
        for (const fd of fds) {
            if (fd.secret) {
                draft[fd.f] = "";
                continue;
            }
            const v = rec[fd.f];
            draft[fd.f] = fd.type === "many2one" ? (Array.isArray(v) ? v[0] : v || false) : v ?? false;
            if (fd.fn) draft[fd.fn] = rec[fd.fn] || false;
        }
        this._imgV = (this._imgV || 0) + 1;
        this.state.rec = rec;
        this.state.draft = draft;
        this.state.dirty = false;
        this.state.lines = {};
        if (rec.id) await this.loadLines();
    }
    back() {
        const leave = () => { this.state.rec = null; };
        if (!this.state.dirty) return leave();
        this.dialog.add(ConfirmationDialog, {
            title: "Bỏ thay đổi?", body: "Bạn có thay đổi chưa lưu. Bỏ và quay lại danh sách?",
            confirmLabel: "Bỏ thay đổi", confirm: leave, cancel: () => {},
        });
    }
    setDraft(fd, val) {
        this.state.draft[fd.f] = val;
        this.state.dirty = true;
    }
    async save() {
        const rec = this.state.rec;
        const fds = this.formFds.filter((f) => !f.ro);
        const miss = fds.filter((f) => f.req && f.type !== "boolean" && !(f.secret && rec["__has_" + f.f])
                                     && !this._filled(this.state.draft[f.f]));
        if (miss.length) {
            this.notify.add("Chưa nhập: " + miss.map((f) => f.l).join(", "), { type: "warning" });
            return;
        }
        const vals = {};
        for (const fd of fds) {
            const v = this.state.draft[fd.f];
            if (fd.secret) {
                const t = String(v || "").trim();
                if (t) vals[fd.f] = t;   // để trống = giữ giá trị cũ
                continue;
            }
            if (!rec.id || this._changed(fd, v, rec[fd.f])) {
                if (fd.type === "binary" && v === rec[fd.f]) continue;   // file cũ (bin_size) giữ nguyên
                vals[fd.f] = this._toServer(fd, v);
                if (fd.fn) vals[fd.fn] = this.state.draft[fd.fn] || false;
            }
        }
        this.state.busy = true;
        try {
            if (this.props.transient) {
                // Như trang Cài đặt Odoo: tạo bản ghi tạm (trường khác lấy giá trị hiện tại) rồi execute.
                const [tid] = await this.orm.create(this.props.model, [vals]);
                await this.orm.call(this.props.model, "execute", [[tid]]);
                this.notify.add("Đã lưu.", { type: "success" });
                await this.openRec(null);
                return;
            }
            let id = rec.id;
            if (!id) [id] = await this.orm.create(this.props.model, [{ ...this._dft, ...vals }], { context: this.props.context || {} });
            else if (Object.keys(vals).length) await this.orm.write(this.props.model, [id], vals);
            this.notify.add("Đã lưu.", { type: "success" });
            if (this.props.resId) {
                await this.openRec({ id });
                this.props.onSaved?.(vals);
                return;
            }
            await this.load();
            const fresh = this.state.rows.find((x) => x.id === id) || { id };
            if (!rec.id && this.sections.some((s) => s.o2m)) await this.openRec(fresh);   // thêm mới có bảng dòng → ở lại để nhập dòng
            else this.state.rec = null;
        } catch (e) {
            this.notify.add(vdErr(e), { type: "danger" });
        } finally {
            this.state.busy = false;
        }
    }
    _filled(v) { return !(v === false || v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)); }
    _changed(fd, v, old) {
        if (fd.type === "many2one") return (v || false) !== (Array.isArray(old) ? old[0] : old || false);
        if (fd.type === "many2many") return JSON.stringify([...(v || [])].sort()) !== JSON.stringify([...(old || [])].sort());
        return (v ?? false) !== (old ?? false);
    }
    _toServer(fd, v) {
        if (fd.type === "many2many") return [[6, 0, v || []]];
        if (fd.type === "many2one") return v || false;
        if (NUM_TYPES.has(fd.type)) return v || 0;
        if (fd.type === "boolean") return !!v;
        return v === "" ? false : v ?? false;
    }

    // ----- ô nhập (dùng chung trang sửa + sửa trong bảng + bảng dòng) -----
    inVal(fd, v) {
        if (v === false || v === null || v === undefined) return "";
        if (fd.type === "html") return htmlToText(v);
        if (fd.type === "datetime") return deserializeDateTime(v).toFormat("yyyy-MM-dd'T'HH:mm");
        if (fd.type === "integer" || fd.type === "monetary" || fd.fmt === "money") return vdMoney(v);
        if (fd.type === "float") return vdDec(v);
        return String(v);
    }
    _parse(fd, raw) {
        if (fd.type === "boolean") return !!raw;
        if (fd.type === "many2one") return raw ? parseInt(raw, 10) : false;
        if (fd.type === "integer" || fd.type === "monetary" || fd.fmt === "money") {
            const n = parseInt(String(raw).replace(/[^\d-]/g, ""), 10);
            return Number.isFinite(n) ? n : 0;
        }
        if (fd.type === "float") {
            const n = parseFloat(String(raw).replace(/\s/g, "").replace(",", "."));
            return Number.isFinite(n) ? n : 0;
        }
        if (fd.type === "datetime") return raw ? serializeDateTime(DateTime.fromISO(raw)) : false;
        if (fd.type === "selection") return raw || false;
        if (fd.type === "html") return textToHtml(raw);
        return raw;
    }
    // r = dòng bảng (sửa trong bảng), line = { o2m, row } (bảng dòng), không có = trang sửa.
    onIn(fd, ev, r, line) {
        const raw = fd.type === "boolean" ? ev.target.checked : ev.target.value;
        const val = this._parse(fd, raw);
        if (line) return this.lineSave(line.o2m, line.row, fd, val);
        if (r) return this.cellSave(r, fd, val);
        this.setDraft(fd, val);
        if (NUM_TYPES.has(fd.type) || fd.fmt === "money") ev.target.value = this.inVal(fd, val);
    }
    tagOn(fd, v, id) { return (v || []).includes(id); }
    onTag(fd, id) {
        const cur = new Set(this.state.draft[fd.f] || []);
        if (cur.has(id)) cur.delete(id);
        else cur.add(id);
        this.setDraft(fd, [...cur]);
    }
    onFile(fd, ev) {
        const file = ev.target.files && ev.target.files[0];
        if (!file) return;
        const rd = new FileReader();
        rd.onload = () => {
            this.state.draft[fd.f] = String(rd.result).split(",")[1] || false;
            if (fd.fn) this.state.draft[fd.fn] = file.name;
            this.state.dirty = true;
            this.state.busy = false;
        };
        rd.onerror = rd.onabort = () => {
            this.state.busy = false;
            this.notify.add("Không đọc được file.", { type: "danger" });
        };
        this.state.busy = true;   // Lưu khi file chưa đọc xong = lưu file cũ
        rd.readAsDataURL(file);
    }
    clearFile(fd) {
        this.setDraft(fd, false);
        if (fd.fn) this.state.draft[fd.fn] = false;
    }
    fileUrl(fd) {
        const rec = this.state.rec;
        if (!rec || !rec.id || !rec[fd.f] || this.state.draft[fd.f] !== rec[fd.f]) return "";
        const fn = fd.fn ? `&filename_field=${fd.fn}` : "";
        return `/web/content/${this.props.model}/${rec.id}/${fd.f}?download=true${fn}`;
    }
    imgSrc(fd, v) {
        const rec = this.state.rec;
        if (v && rec && v !== rec[fd.f]) return `data:image/png;base64,${v}`;   // ảnh vừa chọn, chưa lưu
        return rec && rec.id ? `/web/image/${this.props.model}/${rec.id}/${fd.img_field || fd.f}?unique=${this._imgV || 0}` : "";
    }
    m2oOpts(fd, v) {
        const opts = this.state.opts[fd.rel] || [];
        return v && !opts.some((o) => o[0] === v) ? [[v, this.state.rec?.[fd.f]?.[1] || "#" + v], ...opts] : opts;
    }

    // ----- bảng dòng (one2many) — mỗi ô ghi ngay qua ORM -----
    async loadLines() {
        const rec = this.state.rec;
        for (const s of this.sections) {
            if (!s.o2m) continue;
            const o = s.o2m;
            const fs = ["display_name", ...o.cols.map((c) => c.f)].filter((f) => f === "display_name" || f in (this.lineMeta[o.model] || {}));
            if (!o.ro) await Promise.all(o.cols.filter((c) => c.rel && c.type === "many2one").map((c) => this._loadOpts(c.rel, c.dom)));
            this.state.lines[o.f] = await this.orm.searchRead(o.model, [[o.inv, "=", rec.id]], fs, {
                order: o.order || "id", context: { active_test: false },
            });
        }
    }
    async lineSave(o, row, fd, val) {
        try {
            await this.orm.write(o.model, [row.id], { [fd.f]: this._toServer(fd, val) });
            row[fd.f] = fd.type === "many2one" ? (val ? [val, (this.state.opts[fd.rel].find((x) => x[0] === val) || [])[1]] : false) : val;
        } catch (e) {
            this.notify.add(vdErr(e), { type: "danger" });
            await this.loadLines();
        }
    }
    async lineAdd(o) {
        try {
            await this.orm.create(o.model, [{ [o.inv]: this.state.rec.id, ...(o.defaults || {}) }]);
        } catch (e) {
            this.notify.add(vdErr(e), { type: "danger" });
        }
        await this.loadLines();
    }
    lineDel(o, row) {
        this.dialog.add(ConfirmationDialog, {
            title: "Xoá dòng", body: "Xoá dòng này?", confirmLabel: "Xoá",
            confirm: async () => {
                try { await this.orm.unlink(o.model, [row.id]); } catch (e) { this.notify.add(vdErr(e), { type: "danger" }); }
                await this.loadLines();
            },
            cancel: () => {},
        });
    }
    lineVal(row, fd) {
        const v = row[fd.f];
        return fd.type === "many2one" ? (Array.isArray(v) ? v[0] : v || false) : v;
    }
}

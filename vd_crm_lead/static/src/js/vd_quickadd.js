/** @odoo-module **/
/**
 * THÊM KHÁCH HÀNG MỚI — popup 1 màn hình (giao diện mới 28/12/2026).
 *
 * Luồng: chọn Nguồn → gõ SĐT · Tên · Ghi chú → Enter/"Thêm" vào danh sách (hoặc
 *   tải / kéo thả Excel) → chọn chia cho tất cả NV đang nhận số hoặc NV tự chọn →
 *   "Chia N khách". Số ĐÃ CÓ trong hệ thống: kèm ghi chú → giữ dòng "Khách cũ", bấm
 *   Chia thì ghi chú được thêm vào khách cũ (không tạo, không chia lại); không ghi chú
 *   → bỏ. Ghi chú tự trỏ về trường khai thác (diện tích / số tầng / mẫu nhà / ngân sách).
 *
 * Backend sạch, độc lập: crm.lead.vd_quickadd_meta / _parse_excel / _submit.
 */
import { Component, onWillStart, useState, useRef } from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { useAutofocus, useService } from "@web/core/utils/hooks";

export class VdQuickAddDialog extends Component {
    static template = "vd_crm_lead.QuickAddDialog";
    static components = { Dialog };
    static props = {
        onDone: { type: Function, optional: true },
        close: { type: Function, optional: true },
    };

    setup() {
        this.orm = useService("orm");
        this.notification = useService("notification");
        this.fileInput = useRef("fileInput");
        this.phoneInput = useAutofocus({ refName: "phone" });
        this.state = useState({
            sources: [],
            nvs: [],
            rows: [],                       // {phone,name,source,info,old} — old = nhãn khách cũ
            form: { phone: "", name: "", source: "quet", info: "" },
            pickMode: false,                // false = chia đều mọi NV đang nhận số
            selected: {},                   // {nvId: true} khi tự chọn NV
            summary: "",                    // kết quả nạp Excel
            summaryErr: false,
            drag: false,                    // đang kéo file vào ô Excel
            busy: false,
        });
        onWillStart(async () => {
            try {
                const meta = await this.orm.call("crm.lead", "vd_quickadd_meta", []);
                this.state.sources = meta.sources || [];
                this.state.nvs = meta.nvs || [];
                // Tự chọn → mặc định tích sẵn hết NV đang nhận số, ai không chia thì bỏ.
                for (const n of this.state.nvs) {
                    if (n.on) this.state.selected[n.id] = true;
                }
                if (this.state.sources[0]) {
                    this.state.form.source = this.state.sources[0].key;
                }
            } catch (e) {
                this.notification.add("Không tải được dữ liệu popup.", { type: "danger" });
            }
        });
    }

    // NV đang NHẬN số (đích chia).
    get nvList() {
        return this.state.nvs.filter((n) => n.on);
    }
    get selectedCount() {
        return this.nvList.filter((n) => this.state.selected[n.id]).length;
    }
    get newCount() {
        return this.state.rows.filter((r) => !r.old).length;
    }
    get oldCount() {
        return this.state.rows.length - this.newCount;
    }
    // Chỉ có dòng khách cũ (thêm ghi chú) thì không cần chọn NV.
    get canSubmit() {
        return !this.state.busy && this.state.rows.length &&
            (!this.newCount || !this.state.pickMode || this.selectedCount);
    }
    sourceLabel(key) {
        const s = this.state.sources.find((x) => x.key === key);
        return s ? s.label : key;
    }
    pickSource(key) {
        this.state.form.source = key;
    }

    // "Core" SĐT để so trùng trong danh sách (bỏ đầu số 0 / 84).
    _core(p) {
        let d = (p || "").replace(/\D/g, "");
        if (d.startsWith("84")) d = d.slice(2);
        else if (d.startsWith("0")) d = d.slice(1);
        return d;
    }

    // ---- Thêm 1 khách gõ tay vào danh sách (số đã có: kèm ghi chú → dòng "Khách cũ") ----
    async addRow() {
        const f = this.state.form;
        const core = this._core(f.phone);
        const info = (f.info || "").trim();
        if (core.length < 9) {
            this.notification.add("SĐT chưa hợp lệ.", { type: "warning" });
            return;
        }
        if (this.state.rows.some((r) => this._core(r.phone) === core)) {
            this.notification.add("Số này đã có trong danh sách bên dưới.", { type: "warning" });
            return;
        }
        let old = "";
        try {
            const r = await this.orm.call("crm.lead", "vd_quickadd_check_phone", [f.phone]);
            if (r.exists && !info) {
                this.notification.add("Số này đã có trong hệ thống — nhập ghi chú để thêm cho khách cũ.", { type: "warning" });
                return;
            }
            old = r.old || "";
        } catch (e) {
            // Không check được thì vẫn cho thêm; bước Chia số sẽ tự lọc trùng.
        }
        this.state.rows.push({
            phone: (f.phone || "").trim(),
            name: (f.name || "").trim(),
            source: f.source || "quet",
            info,
            old,
        });
        this.state.form = { phone: "", name: "", source: f.source, info: "" };
        if (this.phoneInput.el) this.phoneInput.el.focus();
    }
    onFormKey(ev) {
        if (ev.key === "Enter") {
            ev.preventDefault();
            this.addRow();
        }
    }
    removeRow(i) {
        this.state.rows.splice(i, 1);
    }
    clearRows() {
        this.state.rows = [];
        this.state.summary = "";
    }
    onDragLeave(ev) {
        // bỏ qua dragleave nổi lên từ phần tử con trong ô (đỡ nháy viền)
        if (!ev.currentTarget.contains(ev.relatedTarget)) this.state.drag = false;
    }

    // ---- Nạp Excel (bấm chọn hoặc kéo thả): số mới + số đã có kèm ghi chú ----
    triggerFile() {
        if (this.fileInput.el && !this.state.busy) this.fileInput.el.click();
    }
    async onFile(ev) {
        const file = ev.target.files && ev.target.files[0];
        ev.target.value = "";
        if (file) await this._loadFile(file);
    }
    async onDrop(ev) {
        this.state.drag = false;
        const file = ev.dataTransfer && ev.dataTransfer.files[0];
        if (file && !this.state.busy) await this._loadFile(file);
    }
    async _loadFile(file) {
        this.state.busy = true;
        try {
            const b64 = await this._readB64(file);
            const r = await this.orm.call("crm.lead", "vd_quickadd_parse_excel", [b64, file.name]);
            const rows = r.rows || [];
            for (const row of rows) this.state.rows.push(row);
            const parts = [`Nạp ${rows.length - r.old} số mới`];
            if (r.old) parts.push(`${r.old} khách cũ sẽ được thêm ghi chú`);
            if (r.dup) parts.push(`bỏ ${r.dup} số trùng không có ghi chú`);
            if (r.bad) parts.push(`bỏ ${r.bad} số sai`);
            this.state.summary = parts.join(" · ");
            this.state.summaryErr = false;
            this.notification.add(this.state.summary, { type: rows.length ? "success" : "warning" });
        } catch (e) {
            const msg = (e && e.data && e.data.message) || "Đọc file lỗi.";
            this.state.summary = msg;
            this.state.summaryErr = true;
            this.notification.add(msg, { type: "danger" });
        } finally {
            this.state.busy = false;
        }
    }
    _readB64(file) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result).split(",")[1] || "");
            fr.onerror = reject;
            fr.readAsDataURL(file);
        });
    }

    // ---- Chia số ----
    toggleNv(id) {
        this.state.selected[id] = !this.state.selected[id];
    }
    // Chia đều cho tất cả NV đang nhận số → gửi danh sách rỗng (backend tự lấy).
    async submit() {
        if (!this.canSubmit) return;
        const ids = this.state.pickMode ? this.nvList.filter((n) => this.state.selected[n.id]).map((n) => n.id) : [];
        this.state.busy = true;
        try {
            const r = await this.orm.call("crm.lead", "vd_quickadd_submit", [this.state.rows, ids]);
            const msg = [
                r.created && `Đã tạo & chia ${r.created} khách` + (r.detail ? ` → ${r.detail}` : ""),
                r.noted && `Đã thêm ghi chú cho ${r.noted} khách cũ`,
                r.dup && `bỏ ${r.dup} trùng`,
            ].filter(Boolean).join(" · ");
            this.notification.add(msg, { type: "success" });
            if (this.props.onDone) this.props.onDone(r);
            this.props.close();
        } catch (e) {
            this.notification.add((e && e.data && e.data.message) || "Chia số lỗi.", { type: "danger" });
        } finally {
            this.state.busy = false;
        }
    }
}

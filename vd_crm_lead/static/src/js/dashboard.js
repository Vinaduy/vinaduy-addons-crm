/** @odoo-module **/
/**
 * VD CRM Dashboard — single-screen view of: who needs attention, today's work,
 * error reports, and a stage-by-stage queue.
 *
 * Data flow:
 *   onWillStart → dashboard_data() → renders 4 panels + stage tabs
 *   selectStage → dashboard_leads(stage_id) → fills right pane
 *
 * Click a lead row to open it (form view), click "Gọi" to dial via vd_stringee.
 */
import { Component, markup, onMounted, onPatched, onWillPatch, onWillStart, onWillUnmount, useRef, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { browser } from "@web/core/browser/browser";
import { View } from "@web/views/view";
import { ConfirmationDialog } from "@web/core/confirmation_dialog/confirmation_dialog";
import { VdHouseLibDialog } from "./vd_house_lib";
import { VdDriveLibDialog } from "./vd_nghiem_thu_lib";
import { VdQuickAddDialog } from "./vd_quickadd";
import { Dialog } from "@web/core/dialog/dialog";
import { Dropdown } from "@web/core/dropdown/dropdown";
import { DropdownItem } from "@web/core/dropdown/dropdown_item";
import { user } from "@web/core/user";

// ============ SỐ OMI — popup thẻ khách OMI + nút gọi (user 2026-07-21) ============
// Khách OMI KHÔNG tính vào số KH quản lý; gọi kết nối thành công thì server tự
// chuyển số về NV gọi (stringee_call._vd_omi_convert_on_answer). Thẻ (không cột),
// ưu tiên khách nhiều thông tin lên đầu (backend vd_omi_list order info_score).
// Popup CHỌN LÝ DO HỦY (bảng lựa chọn khi hủy — như hủy KH ở lead).
export class VdOmiCancelDialog extends Component {
    static template = "vd_crm_lead.OmiCancelDialog";
    static components = { Dialog };
    static props = {
        customer: Object, cats: Array, onConfirm: Function,
        close: { type: Function, optional: true },
    };
    setup() {
        this.state = useState({
            category: (this.props.cats[0] || {}).key || "", note: "",
        });
    }
    confirm() {
        this.props.onConfirm(this.state.category, this.state.note);
        this.props.close();
    }
}

export class VdOmiDialog extends Component {
    static template = "vd_crm_lead.OmiDialog";
    static components = { Dialog };
    static props = { onCall: Function, close: { type: Function, optional: true } };
    setup() {
        this.orm = useService("orm");
        this.notification = useService("notification");
        this.dialog = useService("dialog");
        this.state = useState({ loading: true, items: [], q: "", cats: [] });
        onWillStart(async () => {
            try {
                this.state.items = await this.orm.call(
                    "vd.imported.customer", "vd_omi_list", []);
                this.state.cats = await this.orm.call(
                    "vd.imported.customer", "vd_omi_cancel_categories", []);
            } catch (e) {
                this.state.items = [];
            }
            this.state.loading = false;
        });
    }
    get filtered() {
        let items = this.state.items;
        const q = (this.state.q || "").toLowerCase().trim();
        if (q) {
            items = items.filter(
                (i) => ((i.name || "") + " " + (i.phone || "")).toLowerCase().includes(q));
        }
        // Khách HỦY xuống CUỐI (giữ thứ tự còn lại).
        return [...items].sort((a, b) => (a.cancelled ? 1 : 0) - (b.cancelled ? 1 : 0));
    }
    call(item) {
        this.props.onCall(item.phone, item.name);
    }
    // HỦY khách OMI → mở bảng chọn lý do → đánh dấu hủy + xuống CUỐI (không xoá).
    cancelCustomer(c) {
        this.dialog.add(VdOmiCancelDialog, {
            customer: c,
            cats: this.state.cats,
            onConfirm: async (category, note) => {
                try {
                    await this.orm.call("vd.imported.customer", "vd_omi_cancel",
                        [c.id, category, note]);
                    const it = this.state.items.find((i) => i.id === c.id);
                    if (it) { it.cancelled = true; it.cancel_category = category; }
                    this.notification.add("Đã hủy khách — chuyển xuống cuối danh sách.",
                        { type: "success" });
                } catch (e) {
                    this.notification.add("Hủy khách lỗi.", { type: "danger" });
                }
            },
        });
    }
    // LẤY KHÁCH VỀ → tạo lead của NV (hiện ở bảng Khách mới) + bỏ khỏi SỐ OMI.
    async takeCustomer(c) {
        try {
            const r = await this.orm.call("vd.imported.customer", "vd_omi_take", [c.id]);
            if (r && r.ok) {
                this.state.items = this.state.items.filter((i) => i.id !== c.id);
                this.notification.add(
                    "Đã lấy khách về — xem ở bảng KHÁCH MỚI (tải lại trang nếu chưa thấy).",
                    { type: "success" });
            } else {
                this.notification.add("Không lấy được khách này.", { type: "warning" });
            }
        } catch (e) {
            this.notification.add("Lấy khách về lỗi.", { type: "danger" });
        }
    }
    // Gộp thông tin phụ thành 1 dòng gọn (khách = 1 dòng, sát nhau).
    infoLine(c) {
        // Bỏ "Thời gian" (trên 5 tháng...) và "Công năng" theo yêu cầu.
        const p = [];
        if (c.address) p.push(c.address);
        if (c.area) p.push("📐 " + c.area);
        if (c.house_type) p.push(c.house_type);
        if (c.floors) p.push(c.floors);
        if (c.budget) p.push("💰 " + c.budget);
        if (c.land_type) p.push(c.land_type);
        if (c.tags) p.push("🏷 " + c.tags);
        return p.join("  ·  ");
    }
}

// User spec 2026-05-31: nhớ NV manager đang xem qua F5 (sessionStorage, theo tab).
const VD_DASH_NV_KEY = "vd_dash_selected_nv";
// Popup ô phải hiện tối đa ngần này KH; nhiều hơn → "Xem thêm" mở bảng giữa màn hình.
const TILE_POP_MAX = 10;
const TILE_REST_MS = 180;   // popup đang mở: chuột phải ĐỨNG YÊN trên ô khác chừng này mới đổi
// Nhớ trang admin đang xem qua F5 (Chia số mở lại LUÔN ở trang báo cáo, không giữ
// ⚙️/Chi phí — user 2026-12-23). Vào lại qua menu → về Tổng quan.
const VD_DASH_SUB_KEY = "vd_dash_subview";
const VD_OV_PAGES = ["overview", "customers", "nv", "dist", "inbound", "conv", "source", "calls", "contracts", "trash"];
const VD_OV_TITLES = {
    overview: "Tổng quan kinh doanh", customers: "Khách hàng", nv: "Nhân viên", dist: "Chia số",
    inbound: "Cuộc gọi đến", conv: "Chuyển đổi", source: "Nguồn khách", calls: "Hiệu suất gọi",
    contracts: "Hợp đồng", trash: "Thùng rác",
};
// Trang Cuộc gọi đến: kỳ xem (mặc định 7 ngày = cùng kỳ chip "Gọi đến / nhỡ") + lọc trạng thái.
const VD_OV_IN_PERIODS = [{ k: "today", l: "Hôm nay" }, { k: "7d", l: "7 ngày" }, { k: "month", l: "Cả tháng" }];
const VD_OV_IN_STATUS = [
    { k: "", l: "Tất cả" }, { k: "callback", l: "Nhỡ, chưa gọi lại" },
    { k: "called", l: "Đã gọi lại" }, { k: "answered", l: "Nghe máy" },
];
const VD_OV_TRASH_PAGE = 100;
// Bánh răng trang admin: bỏ menu Odoo đã có trang riêng trong khung (Cuộc gọi đến).
const VD_GEAR_SKIP_ADMIN = new Set(["vd_crm_lead.menu_vd_stringee_inbound"]);
// Giai đoạn xa nhất khách đã tới (vd_overview_leads.stage).
const VD_OV_STAGES = [
    { k: "", l: "Tất cả" }, { k: "new", l: "Mới nhận" }, { k: "conn", l: "Kết nối" },
    { k: "quote", l: "Báo giá" }, { k: "survey", l: "Khảo sát" }, { k: "signed", l: "Ký HĐ" },
];
// Màu chủ đạo NV tự chọn ở ⚙️ (user 2026-12-23). c = màu chính, s = nền nhạt cùng tông.
// Server chỉ lưu mã k (res.users.vd_ui_color); mã lạ → màu đầu.
const VD_ACCENTS = [
    { k: "indigo", l: "Chàm", c: "#5b4fe0", s: "#eef0ff" },
    { k: "blue", l: "Xanh dương", c: "#1c7ed6", s: "#e7f5ff" },
    { k: "teal", l: "Xanh ngọc", c: "#0c8599", s: "#e3fafc" },
    { k: "green", l: "Xanh lá", c: "#2f9e44", s: "#ebfbee" },
    { k: "gold", l: "Vàng", c: "#e67700", s: "#fff9db" },
    { k: "orange", l: "Cam", c: "#e8590c", s: "#fff4e6" },
    { k: "red", l: "Đỏ", c: "#e03131", s: "#fff5f5" },
    { k: "pink", l: "Hồng", c: "#d6336c", s: "#fff0f6" },
    { k: "grape", l: "Tím", c: "#ae3ec9", s: "#f8f0fc" },
    { k: "slate", l: "Xám", c: "#495057", s: "#f1f3f5" },
];

// Phân biệt "F5 / page reload" vs "click menu Dashboard NV trong SPA".
// Module-scope flag chỉ reset khi bundle JS chạy lại = full page reload (F5).
// Click menu = SPA soft-nav → flag đã false → KHÔNG restore, về danh sách NV.
// (User spec 2026-05-31 round 2: menu Dashboard NV phải ra danh sách NV, không
//  kẹt ở NV cũ; "Quay lại" cũng phải về danh sách NV — xem _vdBackToEmployeeList.)
let VD_DASH_FIRST_MOUNT = true;

export class VdCrmDashboard extends Component {
    static template = "vd_crm_lead.Dashboard";
    static components = { View, Dropdown, DropdownItem };
    static props = ["*"];
    // Trang CRM chiếm trọn màn hình: Odoo tự ẩn thanh menu gốc khi action đang hiện
    // là "fullscreen" (user 30/12/2026). Ứng dụng → bấm logo; Cấu hình → bánh răng.
    static target = "fullscreen";

    setup() {
        this.orm = useService("orm");
        this.action = useService("action");
        this.menuSvc = useService("menu");
        this.notification = useService("notification");
        this.stringee = useService("stringee");
        this.dialog = useService("dialog");
        // 🔔 Bus: nhận thông báo "có số đẩy lên" → kêu chuông to + thông báo.
        this.bus = useService("bus_service");

        // === Default date range: 90 ngày gần nhất → hôm nay ===
        const today = new Date();
        const past = new Date();
        past.setDate(past.getDate() - 90);
        const isoDate = (d) => d.toISOString().slice(0, 10);

        // Focus: 'customers' | 'employees' — chuyển qua nút toggle ở sidebar dọc.
        // Default = 'customers' (workflow KH-care thường mở trước).
        this.state = useState({
            loading: true,
            // 📢 Banner đỏ THÔNG BÁO ĐIỀU CHỈNH ĐƠN GIÁ (tự hiện 24h khi admin sửa giá).
            pricingNotice: { active: false },
            // Lịch sử gọi NV đang xem (cột trái): {uid, stats, recs, total} | null.
            nvCalls: null,
            // SỬA TAY số liệu 1 cột biểu đồ tỷ lệ — {iso,label,khach,xin} | null.
            // Bảng THƯỞNG treo (admin cấu hình) hiện trên trang cá nhân.
            bonusBoard: { personal: [], team: [], team_label: "" },
            // BẢO MẬT: buộc đổi mật khẩu (hết chu kỳ) — chặn dashboard tới khi đổi.
            must_change_password: false,
            pwForm: { old: "", new1: "", new2: "" },
            pwSaving: false,
            // 📢 CHIẾN DỊCH SPAM ZALO: chiến dịch đang khoá NV (chưa báo cáo) | null.
            // Khoá toàn bộ dashboard, hiện popup 3 bước tới khi NV nộp báo cáo.
            broadcast: null,
            broadcastStep: 1,
            broadcastShownAt: 0,
            broadcastDownloaded: false,
            broadcastForm: { sent: "", committed: false, note: "" },
            broadcastSubmitting: false,
            // Popover NHẮC NHỞ (hover TỔNG KH) — fixed, ghim sát phải; {nv, top} | null.
            reminderHover: null,
            // Popover GHI ÂM (hover TÊN NV) — fixed, hiện bên trái; {user_id, name,
            // top, left, loading, recordings} | null.
            recHover: null,
            // Popover GHI ÂM THAM KHẢO (hover filter to nhấp nháy dưới Báo cáo
            // cuộc gọi) — bảng ghi âm >5' của 3 NV mẫu; {rect, loading, people,
            // min_minutes} | null. Toàn công ty đều xem được.
            refRecHover: null,
            // Cache dữ liệu GHI ÂM THAM KHẢO — nạp SẴN lúc mở dashboard để hover
            // hiện NGAY, không trễ 1-2s. {people, min_minutes} | null.
            refRecData: null,
            // Bảng CUỘC GỌI HÔM NAY (hover nút "Cuộc gọi") — {user_id, name,
            // cx, cy, loading, summary, customers} | null.
            todayCallsHover: null,
            // Popover KHÁCH MỚI HÔM NAY (hover nút "KH mới") — fixed, hiện tại vị
            // trí chuột; {nv, cx, cy} | null.
            newTodayHover: null,
            // Popover 🗑️ KH HỦY CHỜ DUYỆT (hover thùng rác dòng NV) — render ở gốc
            // (fixed) để không bị che ở cuối bảng; {user_id, name, leads, rect} | null.
            cancelHover: null,
            cancelSel: {},   // id KH hủy được tick chọn (duyệt hàng loạt)
            user: { id: 0, name: "", is_all: false },
            is_manager: false,
            // Giám đốc (không phải admin) → mặc định mở chế độ CÁ NHÂN.
            is_director: false,
            // Trưởng nhóm (không phải manager): xem dashboard của CHÍNH MÌNH +
            // bảng NV dưới quyền (cùng phòng ban) để bấm xem từng người.
            is_team_leader: false,
            team_label: "",
            current_user_id: 0,
            selected_user_id: 0,   // 0 = "all"
            viewAsNV: false,       // quản lý bấm "Xem như nhân viên" → ẩn chrome admin, hiện đúng màn hình NV
            reportMenuOpen: false, // dropdown "Báo cáo" (copy gửi Zalo) trên header
            nvsPrefsOpen: false,   // ⚙️ cài đặt cá nhân đang mở
            // Ảnh đại diện (avatar = mã đổi-ảnh, '' = chưa có) + màu chủ đạo của
            // người đang đăng nhập — server trả trong dashboard_data.
            my_prefs: { color: "", avatar: "" },
            users: [],             // [{id, name, login}] — NV để manager chọn
            kpi: {},
            stages: [],
            selectedStageId: null,
            leads: [],
            leadsLoading: false,
            // KH có vấn đề mở (mọi stage active) — section "ĐANG XỬ LÝ VẤN ĐỀ"
            leadsWithProblemsAll: [],
            // KH có thời gian thi công GẤP (≤3 tháng / càng sớm) — section "THI CÔNG GẤP"
            leadsUrgentConstructionAll: [],
            // Filter/sort hover cho 2 bảng TCG + XLVD (null = thứ tự gốc)
            problemSort: null,
            // LỌC NHANH theo SỐ NGÀY CHƯA GỌI (0 = tất cả; 3/5/8/15/25/40 = khoảng
            // riêng). dayFilter = cho 2 bảng TCG+XLVĐ; newDayFilter = cho bảng KHÁCH
            // MỚI (độc lập). (user 2026-08-06)
            dayFilter: 0,
            newDayFilter: 0,
            // KH đã hủy (stage_is_lost) — render thùng rác cuối cùng (count only)
            leadsLostAll: [],
            // Báo cáo KH mới vs Hủy (6 kỳ) cho popover thùng rác màn NV — đồng bộ
            // với bảng thống kê ở popover trưởng phòng.
            cancelReport: [],
            // KH "tham khảo": đã liên lạc được (answered ≥ 1) nhưng chưa báo giá
            leadsReferenceAll: [],
            // KH chưa gọi được (call_count=0, active) — render nửa phải bảng KHÁCH MỚI
            leadsNotCalledAll: [],
            // KH "BÁO GIÁ XONG MẤT TÍCH": đã sang stage Báo giá/Đàm phán nhưng
            // không liên lạc được — box cuối bảng THI CÔNG GẤP + XỬ LÝ VẤN ĐỀ
            leadsQuotedLostAll: [],
            // KH "GỬI HỢP ĐỒNG": đã đặt lịch ký HĐ (Làm hợp đồng - Hẹn gặp) chưa
            // ký xong — box cuối bảng THI CÔNG GẤP + XỬ LÝ VẤN ĐỀ (2026-06-12)
            leadsPlannedSignAll: [],
            // KH "ĐÃ HẸN GẶP": NV bấm nút "Đã hẹn gặp" sau báo giá
            // (vd_has_appointment) — ô đếm panel icon phải (2026-09-14)
            leadsAppointmentAll: [],
            leadsContractSignedAll: [],
            // ===== ADMIN "TỔNG QUAN KINH DOANH" (Manager + "Tất cả NV", user 28/12/2026) =====
            adminPage: "overview",  // VD_OV_PAGES
            ov: null,               // vd_overview_report
            ovMonth: "",            // 'YYYY-MM' ('' = tháng này)
            ovTeam: "",             // phòng ban ('' = toàn công ty)
            ovNvTeam: "",           // chip lọc các bảng nhân viên
            ovCustomers: null,      // vd_overview_leads (trang Khách hàng)
            ovCustQ: "",
            ovCustStage: "",
            ovBellOpen: false,
            ovInbound: null,        // vd_overview_inbound (trang Cuộc gọi đến)
            ovInPeriod: "7d",
            ovInStatus: "",
            ovInQ: "",
            ovTrash: null,          // vd_overview_trash (trang Thùng rác)
            ovTrashQ: "",
            ovTrashPage: 0,
            ovTrashBusy: false,
            // GIÁM ĐỐC: 2 filter to "CÁ NHÂN" / "NHÂN VIÊN" (user spec 2026-06-20).
            // dirTeamMode=true → GĐ xem dashboard CỦA MÌNH + bảng NV phòng mình.
            dirTeamMode: false,
            // empExpanded=true → bảng NV đang GIÃN hiện TOÀN BỘ NV (hover nút NHÂN
            // VIÊN); false → thu về NV phòng GĐ quản lý (user spec 2026-06-20 r2).
            empExpanded: false,
            // GĐ: NV TOÀN CÔNG TY (mọi phòng) cho lúc GIÃN — prefetch nền. Lúc THU
            // bảng vẫn chỉ hiện NV phòng GĐ (analytics.kh_by_team). Tách 2 nguồn để
            // KHÔNG nháy khi tải trang (user spec 2026-06-20 r11).
            allTeamGroups: [],
            allTeamLoading: false,
            // ===== TAB CHIA SỐ "Quảng cáo & chia số" (user 2026-12-23) =====
            distRep: null,          // vd_dist_report: {period, date_from, date_to, dates, nvs, toggles, alert}
            distPeriod: "week",     // kỳ xem: 'week' | 'month' | 'custom'
            distFrom: "",           // ô lọc từ ngày (YYYY-MM-DD)
            distTo: "",             // ô lọc đến ngày
            distDay: null,          // index ngày xem riêng trên biểu đồ (null = cả kỳ)
            distSrc: "all",         // chip nguồn của bảng "theo nguồn"
            distPanel: null,        // trang con đang mở: 'toggles' | 'cost' | null (nhớ qua F5)
            adspend: null,          // vd_adspend_daily: {summary_text, topup_today, cost_per_fb...}
            adspendDate: "",        // iso ngày đang xem (mặc định hôm nay)
            adspendInput: "",       // ô nhập tiền QC FB
            periods: null,          // {periods[], total_spend, total_data, avg_cost} - phân bổ chi phí data theo kỳ
            periodsLoading: false,
            // ===== ANALYTICS (bảng NV) =====
            analytics: null,           // payload từ dashboard_analytics
            analyticsFrom: isoDate(past),
            analyticsTo: isoDate(today),
            // ===== SEARCH KH (live search dropdown) =====
            searchQuery: "",
            searchResults: [],
            searchLoading: false,
            searchOpen: false,
            // ===== PREVIEW LEAD POPUP (fullscreen iframe + prev/next) =====
            previewLead: { open: false, ids: [], index: 0 },
            // ===== LIVE CALL STATUS — user spec 2026-05-29 =====
            // {user_id: {is_calling, since_min, state}} — poll mỗi 5s
            activeCalls: {},
            // ===== CHỌN NHIỀU KH BẰNG KÉO CHUỘT PHẢI → CHIA SỐ (admin/GĐ/người chia số) =====
            // can_reassign: payload dashboard_data cho phép chia số hay không.
            // selectedLeadIds: {leadId:true} — KH đang bôi xanh bằng kéo chuột phải.
            can_reassign: false,
            is_loc_so: false,   // Lọc số (Quỳnh Anh) — chỉ nhóm này xem phần COPY gửi Zalo
            selectedLeadIds: {},
            // Thanh chia số KH đã chọn: NV nhận số · NV đang bấm chọn · ô tìm · đang gửi.
            dselNvs: [],
            dselPick: {},
            dselSearch: "",
            dselBusy: false,
            // Chỉ DỰNG tooltip của pill đang hover (lazy) — trước đây MỖI pill (có
            // thể ~200) dựng sẵn 1 tooltip nặng trong DOM → ~5000 node vô hình +
            // hàng nghìn lời gọi getter mỗi lần render = "đơ". Giờ chỉ 1 tooltip.
            hoverPillId: 0,
            // Ô mở bằng CLICK-ghim (KH HỦY): bấm mở, bấm lại / bấm ra ngoài đóng.
            pinnedTile: "",
            rowGearOpen: 0,
            // Thùng rác CÔNG TY — tổng KH ĐÃ DUYỆT hủy (chỉ Admin + Giám đốc).
            company_trash_count: 0,
            can_see_company_trash: false,
            // ===== KHOÁ "CHỐT BÁO GIÁ" — > 3 KH báo giá chưa chốt =====
            // Coachmark hướng dẫn ẩn trong phiên khi NV bấm "Đã hiểu" (reset
            // mỗi lần loadDashboard → hiện lại nếu vẫn đang khoá).
            quoteGuideDismissed: false,
            // ===== BẢNG KHÁCH MỚI — thu gọn tối đa ~10 dòng + nút mở rộng =====
            // newPillsOverflow: đo bằng JS, chỉ hiện nút khi nội dung thực sự tràn.
            newTableExpanded: false,
            newPillsOverflow: false,
            // Bảng THI CÔNG GẤP + XỬ LÝ VẤN ĐỀ: thu gọn 15 dòng, nút mở rộng
            // (giống bảng Khách mới) — user spec 2026-07-07.
            urgentExpanded: false,
            xlvdExpanded: false,
            // Bảng gộp "ĐÃ BÁO GIÁ" (TCG + XLVD) — thu gọn 15 dòng (user 2026-08-15)
            quotedExpanded: false,
            // Báo cáo tỷ lệ xin số: xem theo Ngày / Tuần / Tháng (user 2026-06-26).
            // ===== LỊCH HỌC BẮT BUỘC (banner + đếm ngược trên đầu danh sách KH) =====
            // Mảng session áp dụng cho NV đang nhập (vd.training.session.vd_my_banner).
            // trainingNow = mốc thời gian hiện tại (ms) cập nhật mỗi giây để đếm ngược.
            trainingBanner: [],
            trainingNow: 0,
        });
        // Ref vùng pill KHÁCH MỚI để đếm số dòng (quyết định hiện nút mở rộng).
        this.newPillsRef = useRef("newPillsWrap");
        // Ref panel bảng NV (GĐ) — để timer thu RE-VERIFY :hover thật, miễn nhiễm
        // mouseleave nhiễu lúc bảng giãn (user spec r6).
        this.tlPanelRef = useRef("tlPanel");
        this._searchDebounce = null;

        // User spec 2026-05-31: khôi phục NV đang xem sau khi F5 (trước đây luôn
        // reset về "Tất cả NV" = trang đầu). Lưu trong sessionStorage theo tab.
        // Backend _dashboard_resolve_scope đã ép NV thường về chính họ nếu truyền
        // id NV khác → khôi phục giá trị này an toàn (không lộ dữ liệu).
        // CHỈ restore khi đây là lần mount đầu của bundle (= F5 / page reload).
        // Click menu "Dashboard NV" trong SPA = mount lại nhưng flag đã false →
        // bỏ qua restore + xoá key → manager về thẳng danh sách NV (admin view).
        const isPageReload = VD_DASH_FIRST_MOUNT;
        VD_DASH_FIRST_MOUNT = false;
        try {
            if (isPageReload) {
                const savedNv = parseInt(browser.sessionStorage.getItem(VD_DASH_NV_KEY) || "0", 10);
                if (savedNv) {
                    this.state.selected_user_id = savedNv;
                }
                const page = browser.sessionStorage.getItem(VD_DASH_SUB_KEY);
                this._restorePage = VD_OV_PAGES.includes(page) ? page : "";
            } else {
                // Vào lại qua menu → reset về danh sách NV cho đồng bộ với F5 sau đó.
                browser.sessionStorage.removeItem(VD_DASH_NV_KEY);
                browser.sessionStorage.removeItem(VD_DASH_SUB_KEY);
            }
        } catch (_e) { /* sessionStorage bị chặn → bỏ qua, dùng mặc định */ }

        // GĐ vào dashboard lần đầu mà CHƯA chọn NV nào (selected_user_id=0) →
        // mặc định mở chế độ "CÁ NHÂN" (dashboard của GĐ + bảng NV phòng mình)
        // thay vì "Tất cả NV". Quyết định sau loadDashboard (mới biết role).
        this._dirDefaultPersonal = !this.state.selected_user_id;

        // Keyboard handler cho preview popup: ESC đóng, ←/→ chuyển KH.
        this._onKeydown = (ev) => {
            // Esc = bỏ chọn KH đang bôi (thanh chia số) khi không mở thẻ KH.
            if (!this.state.previewLead.open) {
                if (ev.key === 'Escape' && this.selectedCount) this.clearSelection();
                return;
            }
            // FIX 2026-10-07 ("đang gọi/ghi chú bị NHẢY sang KH khác"): form KH là
            // <View> OWL thật (không iframe) nên keydown từ ô nhập liệu NỔI lên
            // window. NV gõ ghi chú rồi bấm ←/→ để di chuyển con trỏ => trước đây
            // kích prevPreview/nextPreview => nhảy sang KH kế bên; ESC đóng popup
            // giữa chừng. CHẶN: bỏ qua khi phím phát từ ô nhập liệu / widget field.
            const t = ev.target;
            if (t && t.closest && t.closest(
                'input, textarea, select, [contenteditable="true"], ' +
                '.note-editable, .o_field_widget')) {
                return;
            }
            if (ev.key === 'Escape')          { ev.preventDefault(); this.closePreview(); }
            else if (ev.key === 'ArrowLeft')  { ev.preventDefault(); this.prevPreview(); }
            else if (ev.key === 'ArrowRight') { ev.preventDefault(); this.nextPreview(); }
        };
        onMounted(() => {
            window.addEventListener('keydown', this._onKeydown);
            // KÉO CHUỘT PHẢI chọn KH để chia số (user 2026-10-07). Bôi qua thẻ KH
            // → sáng xanh. Chỉ người được chia số (canBulkReassign) mới chọn được.
            this._onSelMouseDown = (ev) => this._dragSelStart(ev);
            this._onSelMouseMove = (ev) => this._dragSelMove(ev);
            this._onSelMouseUp = () => this._dragSelEnd();
            this._onSelContextMenu = (ev) => {
                if (this.canBulkReassign && ev.target.closest('[data-vd-lead-id]')) {
                    ev.preventDefault();
                }
            };
            document.addEventListener('mousedown', this._onSelMouseDown, true);
            document.addEventListener('mousemove', this._onSelMouseMove, true);
            document.addEventListener('mouseup', this._onSelMouseUp, true);
            document.addEventListener('contextmenu', this._onSelContextMenu, true);
            // User spec 2026-05-29: poll trạng thái cuộc gọi LIVE mỗi 5s
            this._refreshActiveCalls();
            // Tối ưu tải cho nhiều NV (2026-06-03): 5s -> 8s, và bỏ poll khi
            // tab ẩn (_refreshActiveCalls tự skip nếu document.hidden) → 20+ NV
            // mở tab nền không còn spam request.
            this._callPollEvery = 8000;
            this._callPollInterval = setInterval(() => this._refreshActiveCalls(), 8000);
            // LỊCH HỌC BẮT BUỘC: nạp banner + ticker đếm ngược 1s. Cứ 60s nạp lại
            // danh sách (lịch mới / đã hoàn thành rớt ra). Bỏ qua khi tab ẩn.
            this.state.trainingNow = Date.now();
            this._loadTrainingBanner();
            this._loadBroadcast();
            this._loadCourseStats();
            this._loadPricingNotice();
            this._trainingTick = setInterval(() => {
                // 2026-08-05: Mỗi lần ghi trainingNow là 1 lần re-render TOÀN dashboard
                // (template RẤT lớn) + kích MutationObserver intake_select_fix →
                // main-thread giật. TRƯỚC ĐÂY tick 1s LIÊN TỤC kể cả khi KHÔNG có gì
                // đếm ngược → cả trang "đơ" cả ngày. Nay CHỈ bump trainingNow khi thật
                // sự cần đồng hồ chạy: (a) popup KH đóng, (b) tab đang xem, (c) có
                // buổi học đang trong cửa sổ đếm ngược HOẶC popup broadcast đang chờ
                // giờ. Ngoài ra để yên → 0 re-render → hết đơ.
                const previewOpen = !!(this.state.previewLead && this.state.previewLead.open);
                if (!previewOpen && !document.hidden && this._needsLiveTick()) {
                    this.state.trainingNow = Date.now();
                }
                this._trainingRefreshN = (this._trainingRefreshN || 0) + 1;
                if (this._trainingRefreshN % 60 === 0 && !document.hidden && !previewOpen) {
                    this._loadTrainingBanner();
                    this._loadBroadcast();
                }
            }, 1000);
            // Nút "Quay lại" trên navbar (vd_back_button.js) sẽ gọi handler này
            // TRƯỚC khi history.back(). Khi manager đang xem 1 NV cụ thể → pop về
            // danh sách NV thay vì rời khỏi dashboard (user spec 2026-05-31 r2).
            window.__vdDashBackHandler = () => this._vdBackToEmployeeList();
            // Predicate THUẦN (không side-effect) cho syncVisibility navbar:
            // còn back được = manager đang xem 1 NV cụ thể.
            // GĐ ở chính trang CÁ NHÂN (selected === current) thì KHÔNG có gì để
            // back → loại trừ để navbar không hiện nút thừa.
            window.__vdDashCanBack = () =>
                !!(this.isTeamManager && this.state.selected_user_id
                   && this.state.selected_user_id !== this.state.current_user_id);
            this._measureNewPills();
            // FIX (user 2026-06-21): popover "CUỘC GỌI THÁNG NÀY" (recHover) bị kẹt khi
            // BẤM mở 1 khách (preview phủ lên -> mouseleave trên tag KHÔNG kích hoạt).
            // Đóng NGAY khi pointerdown ra ngoài popover; cũng đóng khi cuộn / ẩn tab.
            this._onDocPointerDown = (ev) => {
                if (!this.state.recHover) return;
                const t = ev.target;
                if (t && t.closest && t.closest('.o_vd_rec_pop')) return; // bấm trong popover -> giữ
                this._closeRecNow();
            };
            this._onDocScrollClose = (ev) => {
                if (!this.state.recHover) return;
                // FIX (user 2026-07-08): CUỘN BÊN TRONG popover (danh sách ghi âm)
                // KHÔNG được đóng popup — trước đây scroll capture=true bắt cả cuộn
                // nội bộ nên popup biến mất khi kéo xem cuộc gọi dưới. Chỉ đóng khi
                // cuộn NỀN trang (target không thuộc popover).
                const t = ev && ev.target;
                if (t && t.closest && t.nodeType === 1 && t.closest('.o_vd_rec_pop')) return;
                this._closeRecNow();
            };
            window.addEventListener('pointerdown', this._onDocPointerDown, true);
            window.addEventListener('scroll', this._onDocScrollClose, true);
            document.addEventListener('visibilitychange', this._onDocScrollClose);
            // Đo độ trễ BẤM→cập nhật: ghi mốc ở capture-phase (trước handler OWL).
            this._onDocClickTimer = (ev) => {
                const t = ev.target;
                if (t && t.closest && t.closest('.o_vd_crm_dashboard')) {
                    this._clickT0 = performance.now();
                }
            };
            document.addEventListener('click', this._onDocClickTimer, true);
            // Đóng các popover CLICK khi bấm RA NGOÀI.
            this._onDocClickPin = (ev) => {
                const t = ev.target;
                const closest = t && t.closest ? (s) => t.closest(s) : () => null;
                // 5 ô filter (click-ghim) → đóng nếu bấm ngoài ô.
                if (this.state.pinnedTile && !closest('.o_vd_tile_clickable')) {
                    this.state.pinnedTile = "";
                }
                // GHI ÂM THAM KHẢO → đóng nếu bấm ngoài NÚT + popover. Nút đã đổi
                // class thành .o_vd_refrec_libfilter khi chuyển ra icon phải
                // (2026-09-05) nhưng guard vẫn dùng tên cũ .o_vd_refrec_filter →
                // click MỞ rồi bị chính handler này ĐÓNG ngay = không hiện gì. Fix:
                // nhận cả 2 tên class (user báo "k có file ghi âm nào" 2026-09-16).
                if (this.state.refRecHover
                    && !closest('.o_vd_refrec_filter')
                    && !closest('.o_vd_refrec_libfilter')
                    && !closest('.o_vd_refrec_pop')) {
                    this.state.refRecHover = null;
                }
                // Menu bánh răng trên dòng → đóng nếu bấm ngoài.
                if (this.state.rowGearOpen && !closest('.o_vd_rowgear')) {
                    this.state.rowGearOpen = 0;
                }
            };
            document.addEventListener('click', this._onDocClickPin, false);
        });
        // Sau mỗi lần render lại (đổi NV / load data) → đo lại vùng pill KHÁCH MỚI.
        // + ĐO ĐỘ TRỄ THỰC: từ lúc BẤM (capture-phase, trước handler) → tới khi DOM
        //   cập nhật xong (onPatched) = handler + render(dựng vDOM+getter) + patch.
        //   Log MỌI lần bấm để thấy đúng con số "đơ" (kể cả khi pha render mới là thủ
        //   phạm — onWillPatch/onPatched cũ chỉ đo patch nên bỏ sót).
        onWillPatch(() => { this._patchT0 = performance.now(); });
        onPatched(() => {
            this._measureNewPills();
            const nowp = performance.now();
            if (this._patchT0) window.__vdLastPatchMs = Math.round(nowp - this._patchT0);
            if (this._clickT0) {
                const ms = Math.round(nowp - this._clickT0);
                window.__vdClickToPatchMs = ms;
                this._clickT0 = 0;
                try { console.warn("[VD dashboard] BẤM→cập nhật", ms, "ms (patch " + (window.__vdLastPatchMs||0) + "ms)"); } catch (_e) {}
            }
        });
        onWillUnmount(() => {
            window.removeEventListener('keydown', this._onKeydown);
            document.removeEventListener('mousedown', this._onSelMouseDown, true);
            document.removeEventListener('mousemove', this._onSelMouseMove, true);
            document.removeEventListener('mouseup', this._onSelMouseUp, true);
            document.removeEventListener('contextmenu', this._onSelContextMenu, true);
            if (this._pillHoverTimer) { clearTimeout(this._pillHoverTimer); this._pillHoverTimer = null; }
            if (this._pillTipEl) { try { this._pillTipEl.remove(); } catch (_e) {} this._pillTipEl = null; }
            clearTimeout(this._ovTrashDeb);
            if (this._khShowTimer) { clearTimeout(this._khShowTimer); this._khShowTimer = null; }
            if (this._khHideTimer) { clearTimeout(this._khHideTimer); this._khHideTimer = null; }
            if (this._khInfoEl) { try { this._khInfoEl.remove(); } catch (_e) {} this._khInfoEl = null; }
            this._clearTileTimers();
            if (this._tilePopEl) { try { this._tilePopEl.remove(); } catch (_e) {} this._tilePopEl = null; }
            this._closeTileModal();
            if (this._tileModalEl) { try { this._tileModalEl.remove(); } catch (_e) {} this._tileModalEl = null; }
            if (this._onDocClickPin) { document.removeEventListener('click', this._onDocClickPin, false); this._onDocClickPin = null; }
            if (window.__vdDashBackHandler) {
                delete window.__vdDashBackHandler;
            }
            if (window.__vdDashCanBack) {
                delete window.__vdDashCanBack;
            }
            if (this._callPollInterval) {
                clearInterval(this._callPollInterval);
                this._callPollInterval = null;
            }
            if (this._trainingTick) {
                clearInterval(this._trainingTick);
                this._trainingTick = null;
            }
            if (this._onDocPointerDown) {
                window.removeEventListener('pointerdown', this._onDocPointerDown, true);
                this._onDocPointerDown = null;
            }
            if (this._onDocScrollClose) {
                window.removeEventListener('scroll', this._onDocScrollClose, true);
                document.removeEventListener('visibilitychange', this._onDocScrollClose);
                this._onDocScrollClose = null;
            }
            // Đảm bảo scroll lock + body class được dọn nếu navigate đi
            document.body.classList.remove('o_vd_preview_active');
            document.documentElement.style.overflow = '';
            document.body.style.overflow = '';
        });

        onWillStart(async () => {
            // PERF r3 (user spec 2026-06-20): bootstrap NHẸ TRƯỚC → biết role + uid
            // để GĐ vào THẲNG chế độ cá nhân, KHÔNG load 'all' thừa (~750ms) rồi mới
            // load 'self'. Quyết định phạm vi xong mới gọi loadDashboard 1 LẦN.
            try {
                const sel0 = this.state.selected_user_id;
                if ((this._dirDefaultPersonal && !sel0) || sel0) {
                    const b = await this.orm.call("crm.lead", "dashboard_bootstrap", []);
                    if (b) {
                        const cur = b.current_user_id || 0;
                        if (b.is_manager
                            && ((b.is_director && this._dirDefaultPersonal && !sel0)
                                || (sel0 && sel0 === cur))) {
                            this.state.dirTeamMode = true;
                            this.state.selected_user_id = cur;
                        }
                    }
                }
            } catch (_e) { /* bootstrap lỗi → loadDashboard mặc định bên dưới */ }
            this._dirDefaultPersonal = false;

            await this.loadDashboard();
            if (this._restorePage && this.isAdminView) this.setAdminPage(this._restorePage);
            // (Đã bỏ tải bảng THƯỞNG treo — menu cấu hình tiền thưởng đã gỡ; bonusTier
            //  dùng mốc mặc định. Bớt 1 RPC mỗi lần mở dashboard — 2026-09-18.)
            // Nạp SẴN ghi âm tham khảo (global) → hover ra NGAY. Chạy nền.
            this.orm.call("crm.lead", "vd_reference_recordings", []).then((d) => {
                this.state.refRecData = {
                    people: (d && d.people) || [],
                    min_minutes: (d && d.min_minutes) || 5,
                };
            }).catch(() => {});
            if (this.isTeamManager) {
                // Danh sách NV cho picker (chạy NỀN — không chặn render).
                this._reloadDashUsers();
                // Trang admin tự nạp Tổng quan (loadDashboard); bảng NV nạp khi mở trang NV.
                if (!this.isAdminView && this.state.is_team_leader) {
                    // Trưởng nhóm / GĐ cá nhân: AWAIT analytics (scope phòng, nhẹ) để
                    // bảng NV hiện CÙNG LÚC với các bảng khác, không trễ sau (user spec
                    // 2026-06-20 r9). Bảng THU chỉ hiện NV phòng mình.
                    await this.loadAnalytics();
                    // Nền: nạp sẵn NV toàn công ty để hover GIÃN hiện ngay (r11).
                    if (this.state.is_manager && this.state.dirTeamMode) {
                        this._prefetchAllEmployees();
                    }
                }
            } else {
                // NV thường: nạp analytics CHÍNH MÌNH (backend tự bó 1 dòng) để hiện
                // THANH TỔNG QUAN cá nhân trên cùng — DÙNG CHUNG template VdKhTeamList
                // với bảng danh sách NV (sửa 1 chỗ tự đồng bộ). Chạy nền.
                this.loadAnalytics();
                // LỌC SỐ (up số / chia số): tuy "như NV thường" nhưng có nút CHUYỂN
                // NV / CHIA SỐ → phải nạp ĐỦ danh sách NV bán hàng cho dropdown giao
                // KH (dashboard_data KHÔNG trả 'users') — user spec 2026-09-16.
                if (this.state.can_reassign) {
                    this.orm.call("crm.lead", "dashboard_users", [])
                        .then((us) => { this.state.users = us || []; })
                        .catch(() => {});
                }
            }
        });
    }

    // ===== BẢO MẬT: NV tự đổi mật khẩu khi bị buộc đổi (gate dashboard) =====
    async changeOwnPassword() {
        const f = this.state.pwForm;
        if (!f.old || !f.new1 || !f.new2) {
            this.notification.add("Vui lòng nhập đủ 3 ô mật khẩu.", { type: "warning" });
            return;
        }
        if (f.new1 !== f.new2) {
            this.notification.add("Mật khẩu mới nhập lại không khớp.", { type: "warning" });
            return;
        }
        if (f.new1.length < 6) {
            this.notification.add("Mật khẩu mới phải từ 6 ký tự.", { type: "warning" });
            return;
        }
        if (this.state.pwSaving) return;
        this.state.pwSaving = true;
        try {
            await this.orm.call("res.users", "vd_change_my_password", [f.old, f.new1]);
            this.notification.add("Đổi mật khẩu thành công! Vui lòng đăng nhập lại.",
                { type: "success" });
            this.state.must_change_password = false;
            this.state.pwForm = { old: "", new1: "", new2: "" };
            // Đổi mật khẩu của chính mình -> Odoo vô hiệu phiên cũ; tải lại để
            // về màn đăng nhập sạch (tránh lỗi 401 lửng lơ).
            browser.setTimeout(() => browser.location.reload(), 1200);
        } catch (e) {
            this.notification.add(
                "Đổi mật khẩu thất bại — kiểm tra lại mật khẩu cũ.", { type: "danger" });
        } finally {
            this.state.pwSaving = false;
        }
    }

    async loadDashboard() {
        this.state.loading = true;
        this.state.recHover = null;   // đóng popover ghi âm khi đổi NV / load lại
        // Mỗi lần tải (đổi NV) → bảng KHÁCH MỚI về dạng thu gọn mặc định.
        this.state.newTableExpanded = false;
        // Reset coachmark CHỐT BÁO GIÁ → hiện lại nếu NV này vẫn đang bị khoá.
        this.state.quoteGuideDismissed = false;
        // arg2 team_scope: GĐ chế độ CÁ NHÂN → backend giữ is_team_leader (bảng NV
        // phòng mình) kể cả khi drill vào 1 NV trong phòng.
        const scope = this.state.selected_user_id || 0;
        const args = [scope, !!this.state.dirTeamMode];
        // CACHE theo scope (user spec 2026-08-28): về dashboard / vào lại 1 NV đã
        // xem → hiện NGAY từ cache (khung + số), KHÔNG chờ RPC; refresh chạy nền.
        this._dashCache = this._dashCache || {};
        const cacheKey = scope + "|" + (this.state.dirTeamMode ? "t" : "");
        const cached = this._dashCache[cacheKey];
        if (cached) {
            Object.assign(this.state, cached);
            this.state.loading = false;   // ra trang tức thì từ cache
        }
        let data;
        try {
            data = await this.orm.call("crm.lead", "dashboard_data", args);
        } finally {
            // HIỆN KHUNG + SỐ NGAY: thả full-page spinner ngay sau dashboard_data (danh sách
            // KH nạp NỀN). RPC lỗi cũng thả: trang không còn thanh menu Odoo → phải còn
            // logo / bánh răng để thoát.
            this.state.loading = false;
        }
        this._dashCache[cacheKey] = data;
        Object.assign(this.state, data);
        if (!this.isAdminView) {
            this._loadNvCalls();
            this._ensureNvRow();
        } else {
            this.loadOverview();
        }
        const firstActive = data.stages.find((s) => !s.is_lost && s.count > 0)
            || data.stages.find((s) => !s.is_lost)
            || data.stages[0];
        if (firstActive) {
            await this.selectStage(firstActive.id);
        } else {
            this.state.leads = [];
            this.state.selectedStageId = null;
        }
    }

    // ===== TAB CHIA SỐ "Quảng cáo & chia số" (user 2026-12-23) =====
    // Kỳ xem: 'week' (7 ngày) | 'month' (tháng này) | 'custom' (lọc từ–đến). Nạp khi
    // mở tab / đổi kỳ; vào lại tab trong 60s với cùng kỳ thì dùng số đang có.
    async loadDistReport(period = this.state.distPeriod) {
        const args = period === "custom" ? [period, this.state.distFrom, this.state.distTo] : [period];
        const key = args.join("|");
        if (this._distRepKey === key && Date.now() - this._distRepAt < 60000) return;
        this._distRepKey = key;
        this._distRepAt = Date.now();
        const req = (this._distReq = (this._distReq || 0) + 1);
        try {
            const rep = await this.orm.call("crm.lead", "vd_dist_report", args);
            if (req !== this._distReq) return;   // đã bấm kỳ khác trong lúc chờ
            Object.assign(this.state, {
                distRep: rep, distPeriod: rep.period, distFrom: rep.date_from,
                distTo: rep.date_to, distDay: null,
            });
        } catch (e) {
            this._distRepKey = null;
            this.notification.add((e.data && e.data.message) || e.message || "Lỗi tải báo cáo chia số",
                                  { type: "danger" });
        }
    }

    applyDistRange() {
        const { distFrom: f, distTo: t } = this.state;
        if (!f || !t) {
            this.notification.add("Chọn đủ Từ ngày và Đến ngày.", { type: "warning" });
            return;
        }
        if (Math.abs(Date.parse(t) - Date.parse(f)) / 86400000 >= 93) {
            this.notification.add("Chỉ xem tối đa 93 ngày một lần.", { type: "warning" });
            return;
        }
        this.loadDistReport("custom");
    }

    // View model: ô tổng + tròn tỷ lệ nguồn (cả kỳ | 1 ngày đang chọn), cột/ngày,
    // bảng FB tự đẩy, bảng theo nguồn (chip). Tên NV đã bỏ tiền tố phòng ban.
    distView() {
        const rep = this.state.distRep;
        if (!rep) return null;
        const n = rep.dates.length;
        const sum = (a) => a.reduce((x, y) => x + y, 0);
        const SRC = [
            { key: "zalo", label: "Zalo", color: "#0ea5e9" },
            { key: "tiktok", label: "TikTok", color: "#e64980" },
            { key: "facebook", label: "Facebook", color: "#3b5bdb" },
            { key: "quet", label: "Quét", color: "#2f9e44" },
        ];
        const table = (pick) => {
            const rows = rep.nvs.map((nv) => {
                const cells = pick(nv);
                return { uid: nv.uid, name: nv.name, off: !nv.can_receive, cells, total: sum(cells) };
            });
            const col = rep.dates.map((_, i) => sum(rows.map((r) => r.cells[i])));
            return { rows, col, total: sum(col) };
        };
        const all = table((nv) => rep.dates.map((_, i) => sum(SRC.map((s) => nv.cells[s.key][i]))));
        const sel = this.state.distDay;
        const whole = sel === null;
        const max = Math.max(1, ...all.col);
        const step = n <= 16 ? 1 : Math.ceil(n / 12);
        const bars = rep.dates.map((d, i) => ({
            iso: d.iso, day: d.day, total: all.col[i], today: d.is_today, weekend: d.is_weekend,
            sel: i === sel, pct: Math.round((all.col[i] * 100) / max),
            label: step === 1 ? d.day : (i % step === 0 || d.is_today ? d.day.split("/")[0] : ""),
        }));
        // Tròn tỷ lệ theo nguồn — cùng phạm vi với ô tổng (cả kỳ hoặc ngày đang chọn).
        const srcN = (key) => sum(rep.nvs.map((nv) => (whole ? sum(nv.cells[key]) : nv.cells[key][sel])));
        const items = SRC.map((s) => ({ ...s, n: srcN(s.key) }));
        const heroTotal = sum(items.map((s) => s.n));
        const C = 2 * Math.PI * 46;
        let acc = 0;
        const segs = [];
        for (const s of items) {
            s.pct = heroTotal ? Math.round((s.n * 100) / heroTotal) : 0;
            if (!s.n) continue;
            const len = (s.n / heroTotal) * C;
            segs.push({ key: s.key, color: s.color, dash: `${len} ${C}`, offset: -acc });
            acc += len;
        }
        const src = this.state.distSrc;
        const chips = [{ key: "all", label: "Tất cả" }, ...SRC].map((c) => ({
            key: c.key, label: c.label, on: c.key === src,
            total: c.key === "all" ? all.total : sum(rep.nvs.map((nv) => sum(nv.cells[c.key]))),
        }));
        const [fy, fm, fd] = rep.dates[0].iso.split("-");
        const [ly, lm, ld] = rep.dates[n - 1].iso.split("-");
        const range = fy !== ly ? `${fd}/${fm}/${fy} – ${ld}/${lm}/${ly}`
            : fm !== lm ? `${fd}/${fm} – ${ld}/${lm}/${ly}` : `${fd} – ${ld}/${lm}/${ly}`;
        const wholeLabel = { week: "Cả tuần", month: "Cả tháng" }[rep.period] || "Cả kỳ lọc";
        return {
            days: n, range, bars, chips, wholeLabel,
            density: n <= 10 ? "" : n <= 31 ? " o_dense" : " o_xdense",
            showVal: n <= 16,
            hero: {
                whole,
                label: whole ? wholeLabel : (bars[sel].today ? "Hôm nay " : "Ngày ") + bars[sel].day,
                total: heroTotal,
                nv: all.rows.filter((r) => (whole ? r.total : r.cells[sel]) > 0).length,
            },
            donut: { items, segs },
            fb: table((nv) => nv.cells.facebook),
            src: src === "all" ? all : table((nv) => nv.cells[src]),
        };
    }

    // Màu ô theo MỨC số trong ngày (quy định cũ, user 2026-10-01): 0 đỏ đậm ·
    // 1–2 đỏ nhạt · 3–4 xanh nhạt · ≥5 xanh đậm. Chỉ áp cho bảng FB theo ngày.
    distTone(n) {
        if (!n) return "o_t0";
        if (n <= 2) return "o_t12";
        return n <= 4 ? "o_t34" : "o_t5";
    }

    setDistDay(i) {
        this.state.distDay = i === null || this.state.distDay === i ? null : i;
    }

    setDistSrc(key) {
        this.state.distSrc = key;
    }

    // ⚙️ công tắc | Chi phí quảng cáo: mở RIÊNG 1 nội dung (ẩn báo cáo); bấm lại nút
    // đó hoặc "← Báo cáo" để quay về. F5 / bấm tab Chia số → luôn về báo cáo.
    toggleDistPanel(which) {
        this.state.distPanel = this.state.distPanel === which ? null : which;
        if (this.state.distPanel !== "cost") return;
        if (!this.state.adspend) this.loadAdspend(this.state.adspendDate);
        this.loadPeriods();
    }

    // Cột công tắc theo nguồn trong danh sách ⚙️.
    get distSrcFlags() {
        return [
            { key: "can_receive_zalo", src: "zalo", label: "Zalo" },
            { key: "can_receive_tiktok", src: "tiktok", label: "TikTok" },
            { key: "can_receive_facebook", src: "facebook", label: "Facebook" },
        ];
    }

    // Bật/tắt nhận số 1 NV (cả kênh hoặc 1 nguồn): đổi NGAY trên màn hình, server
    // trả trạng thái thật; lỗi (vd không đủ quyền) → trả lại như cũ + báo lỗi.
    async toggleDistFlag(uid, field) {
        const rep = this.state.distRep;
        const row = rep && rep.toggles.find((r) => r.uid === uid);
        if (!row) return;
        const method = {
            can_receive: "vd_toggle_pancake_receive",
            can_receive_zalo: "vd_toggle_zalo_receive",
            can_receive_tiktok: "vd_toggle_tiktok_receive",
            can_receive_facebook: "vd_toggle_facebook_receive",
        }[field];
        const set = (v) => {
            row[field] = v;
            if (field === "can_receive") {
                for (const nv of rep.nvs) if (nv.uid === uid) nv.can_receive = v;
            }
        };
        const old = row[field];
        set(!old);
        try {
            set(await this.orm.call("res.users", method, [uid]));
        } catch (e) {
            set(old);
            this.notification.add((e.data && e.data.message) || e.message || "Không đổi được trạng thái nhận số",
                                  { type: "danger" });
        }
    }

    // ===== BÁO CÁO DATA NGÀY (nút "Báo cáo" header Lọc số) + TIỀN QC FB ("Chi phí quảng cáo") =====
    async loadAdspend(dateIso) {
        try {
            const r = await this.orm.call("crm.lead", "vd_adspend_daily", [dateIso || null]);
            this.state.adspend = r;
            this.state.adspendDate = r.date;
            this.state.adspendInput = r.topup_today ? Number(r.topup_today).toLocaleString("vi-VN") : "";
        } catch (e) {
            this.state.adspend = null;
        }
    }
    onAdspendDate(ev) {
        this.loadAdspend(ev.target.value || "");
    }
    // Nhập tiền: tự chèn dấu phân cách hàng nghìn cho dễ đọc (10.000.000).
    onAdspendInput(ev) {
        const digits = (ev.target.value || "").replace(/\D/g, "");
        this.state.adspendInput = digits ? parseInt(digits, 10).toLocaleString("vi-VN") : "";
    }
    // ===== PHÂN BỔ CHI PHÍ DATA THEO KỲ NẠP (user 2026-10-12) =====
    async loadPeriods() {
        this.state.periodsLoading = true;
        try {
            this.state.periods = await this.orm.call("crm.lead", "vd_adspend_periods", []);
        } catch (e) {
            this.state.periods = null;
        }
        this.state.periodsLoading = false;
    }
    async saveAdspend() {
        const amt = parseInt((this.state.adspendInput || "0").replace(/\D/g, ""), 10) || 0;
        try {
            await this.orm.call("vd.ad.spend", "vd_adspend_set", [this.state.adspendDate, amt]);
            await Promise.all([this.loadAdspend(this.state.adspendDate), this.loadPeriods()]);
            this.notification.add("Đã lưu tiền quảng cáo FB.", { type: "success" });
        } catch (e) {
            this.notification.add("Lưu tiền QC lỗi.", { type: "danger" });
        }
    }
    // Điền / xoá NGÀY HẾT TIỀN của 1 kỳ nạp (user 2026-12-23) → tính lại các kỳ.
    async setAdspendEnd(p, ev) {
        try {
            await this.orm.call("vd.ad.spend", "vd_adspend_set_end", [p.start_iso, ev.target.value || false]);
            await Promise.all([this.loadAdspend(this.state.adspendDate), this.loadPeriods()]);
        } catch (e) {
            ev.target.value = p.end_iso || "";
            this.notification.add((e.data && e.data.message) || e.message || "Lưu ngày hết tiền lỗi.",
                                  { type: "danger" });
        }
    }
    // Biểu đồ "Chi phí quảng cáo" (user 2026-12-23): cột = số data FB mỗi kỳ nạp,
    // đường = chi phí/1 data, nét đứt = trung bình. Cũ → mới, tối đa 12 kỳ gần nhất,
    // bỏ dòng "Không chạy QC"; kỳ chưa có data thì không chấm điểm chi phí.
    costChart() {
        const P = this.state.periods;
        const all = P ? P.periods.filter((p) => !p.gap).reverse() : [];
        if (!all.length) return null;
        const list = all.slice(-12);
        const W = 1200, H = 300, x0 = 60, x1 = W - 86, top = 34, base = H - 52;
        const band = (x1 - x0) / list.length;
        const bw = Math.min(64, band * 0.56);
        const maxN = Math.max(1, ...list.map((p) => p.fb_data));
        const maxC = Math.max(1, P.avg_cost, ...list.map((p) => p.cost_per));
        const yN = (v) => base - (v / maxN) * (base - top);
        const yC = (v) => base - (v / maxC) * (base - top);
        const short = (v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));
        const pts = list.map((p, i) => {
            const x = x0 + band * (i + 0.5);
            return {
                key: p.key, x, label: p.start_short, cur: p.current, n: p.fb_data,
                bx: x - bw / 2, by: yN(p.fb_data), bw, bh: base - yN(p.fb_data),
                cost: p.cost_per, cy: yC(p.cost_per), costLbl: short(p.cost_per),
                tip: `${p.start_short} → ${p.end_short}: nạp ${this.formatVnd(p.topup)}đ · ${p.fb_data} data · `
                    + (p.cost_per ? `${this.formatVnd(p.cost_per)}đ/data` : "chưa có data"),
            };
        });
        const ticks = (max, y, fmt) => [0, 0.5, 1].map((f) => ({ y: y(max * f), v: fmt(Math.round(max * f)) }));
        return {
            W, H, x0, x1, base, pts, more: all.length - list.length,
            line: pts.filter((p) => p.cost).map((p) => `${p.x.toFixed(1)},${p.cy.toFixed(1)}`).join(" "),
            avgY: yC(P.avg_cost),
            ticksN: ticks(maxN, yN, String),
            ticksC: ticks(maxC, yC, short),
        };
    }
    async copyAdspend() {
        const txt = (this.state.adspend && this.state.adspend.summary_text) || "";
        if (!txt) return;
        try {
            await browser.navigator.clipboard.writeText(txt);
            this.notification.add("Đã copy — dán vào Zalo được rồi.", { type: "success" });
        } catch (e) {
            this.notification.add("Không copy được, bạn bôi đen chép tay nhé.", { type: "warning" });
        }
    }
    // ===== 📢 CHIẾN DỊCH SPAM ZALO (gate khoá dashboard) =====
    // Render HTML thô (nội dung admin soạn) an toàn qua markup.
    mk(s) {
        return markup(s || "");
    }
    async _loadBroadcast() {
        try {
            const c = await this.orm.call("vd.broadcast.campaign", "vd_my_broadcast", []);
            // Chỉ reset bước/form khi chuyển sang chiến dịch KHÁC (tránh xoá dữ liệu
            // NV đang gõ mỗi lần refresh 60s).
            const prevId = this.state.broadcast && this.state.broadcast.id;
            this.state.broadcast = c || null;
            if (c && c.id !== prevId) {
                this.state.broadcastStep = 1;
                this.state.broadcastForm = { sent: "", committed: false, note: "" };
            }
            // MỐC đếm 15 phút = lúc NV đã tải ≥1 file và bấm sang Bước 2 (KHÔNG phải
            // lúc popup hiện). Lưu sessionStorage theo chiến dịch → reload giữ nguyên.
            if (c) {
                let anchor = 0, dl = 0;
                try {
                    anchor = parseInt(browser.sessionStorage.getItem("vd_bc_anchor_" + c.id) || "0", 10);
                    dl = parseInt(browser.sessionStorage.getItem("vd_bc_dl_" + c.id) || "0", 10);
                } catch (_e) { /* ignore */ }
                this.state.broadcastShownAt = anchor || 0;   // 0 = chưa bắt đầu đếm
                this.state.broadcastDownloaded = !!dl;
            } else {
                this.state.broadcastShownAt = 0;
                this.state.broadcastDownloaded = false;
            }
        } catch (_e) {
            // Model chưa cài / lỗi → không chặn dashboard.
            this.state.broadcast = null;
        }
    }
    // Đang có chiến dịch chưa báo cáo → khoá toàn bộ trang.
    get broadcastLockActive() {
        return !!this.state.broadcast;
    }
    goBroadcastStep(n) {
        this.state.broadcastStep = n;
    }
    // NV bấm "Tải xuống" 1 file → đánh dấu đã tải (điều kiện để bắt đầu đếm giờ).
    markBroadcastDownloaded() {
        const c = this.state.broadcast;
        if (!c) return;
        this.state.broadcastDownloaded = true;
        try { browser.sessionStorage.setItem("vd_bc_dl_" + c.id, "1"); } catch (_e) {}
    }
    // Bấm "Đã tải video — Tiếp theo": phải tải ≥1 file trước; khi đó MỚI bắt đầu
    // đếm 15 phút (đặt mốc anchor = bây giờ, lưu sessionStorage).
    proceedFromDownloadStep() {
        const c = this.state.broadcast;
        if (!c) return;
        if (!this.state.broadcastDownloaded) {
            this.notification.add(
                "Bạn phải tải ít nhất 1 video/hình ảnh về máy trước khi sang bước tiếp theo.",
                { type: "warning" });
            return;
        }
        if (!this.state.broadcastShownAt) {
            const now = Date.now();
            this.state.broadcastShownAt = now;
            try { browser.sessionStorage.setItem("vd_bc_anchor_" + c.id, String(now)); } catch (_e) {}
        }
        this.goBroadcastStep(2);
    }
    // Số mili-giây còn phải chờ trước khi được bấm HOÀN THÀNH. Đếm từ mốc anchor
    // (lúc tải xong + sang bước 2). Chưa có anchor → coi như còn đủ full (chưa đếm).
    get broadcastWaitMs() {
        const c = this.state.broadcast;
        if (!c) return 0;
        const delayMin = c.finish_delay_minutes != null ? c.finish_delay_minutes : 15;
        if (!this.state.broadcastShownAt) return delayMin * 60000;
        const now = this.state.trainingNow || Date.now();
        return Math.max(0, this.state.broadcastShownAt + delayMin * 60000 - now);
    }
    get broadcastCanFinish() {
        return this.broadcastWaitMs <= 0;
    }
    get broadcastWaitLabel() {
        let sec = Math.ceil(this.broadcastWaitMs / 1000);
        const m = Math.floor(sec / 60);
        const s = sec - m * 60;
        return m + ":" + (s < 10 ? "0" : "") + s;
    }
    async submitBroadcast() {
        const c = this.state.broadcast;
        if (!c || this.state.broadcastSubmitting) return;
        const f = this.state.broadcastForm;
        const sent = parseInt(f.sent, 10);
        if (!sent || sent <= 0) {
            this.notification.add("Vui lòng nhập số nhóm Zalo đã gửi (lớn hơn 0).",
                { type: "warning" });
            return;
        }
        if (!f.committed) {
            this.notification.add("Bạn phải cam kết đã đăng bài lên trang Zalo cá nhân.",
                { type: "warning" });
            return;
        }
        this.state.broadcastSubmitting = true;
        try {
            await this.orm.call("vd.broadcast.campaign", "vd_submit_report",
                [c.id, sent, true, f.note || ""]);
            this.notification.add("Đã ghi nhận báo cáo. Chúc bạn một tuần bán hàng bùng nổ!",
                { type: "success" });
            this.state.broadcast = null;
            this.state.broadcastStep = 1;
            this.state.broadcastForm = { sent: "", committed: false, note: "" };
        } catch (e) {
            this.notification.add(
                "Gửi báo cáo thất bại. Vui lòng kiểm tra lại thông tin.", { type: "danger" });
        } finally {
            this.state.broadcastSubmitting = false;
        }
    }

    // ===== LỊCH HỌC BẮT BUỘC (banner + đếm ngược) =====
    async _loadTrainingBanner() {
        try {
            const list = await this.orm.call("vd.training.session", "vd_my_banner", []);
            this.state.trainingBanner = list || [];
        } catch (_e) {
            // Module eLearning chưa cài / lỗi → không hiện banner, không chặn dashboard.
            this.state.trainingBanner = [];
        }
    }
    // Các session ĐÃ ĐẾN GIỜ học (chưa hoàn thành) → dùng để KHOÁ dashboard.
    get openTrainingSessions() {
        return (this.state.trainingBanner || []).filter((s) => this.trainingState(s) === "open");
    }
    // Đến giờ học bắt buộc → khoá toàn bộ trang, chỉ để lại thông báo VÀO HỌC.
    // Hoàn thành (đạt) thì vd_my_banner không trả session đó nữa → tự mở khoá.
    get trainingLockActive() {
        return this.openTrainingSessions.length > 0;
    }
    // 'upcoming' (chưa tới giờ đếm ngược) | 'countdown' (còn ≤ lead phút) | 'open' (đã tới giờ)
    trainingState(s) {
        const now = this.state.trainingNow || Date.now();
        const start = s.start_ts || 0;
        const leadMs = (s.lead_minutes || 15) * 60000;
        if (now >= start) return "open";
        if (now >= start - leadMs) return "countdown";
        return "upcoming";
    }
    trainingCountdown(s) {
        const now = this.state.trainingNow || Date.now();
        let sec = Math.max(0, Math.round((s.start_ts - now) / 1000));
        const h = Math.floor(sec / 3600); sec -= h * 3600;
        const m = Math.floor(sec / 60); const ss = sec - m * 60;
        const p = (n) => (n < 10 ? "0" : "") + n;
        return h > 0 ? `${h}:${p(m)}:${p(ss)}` : `${m}:${p(ss)}`;
    }
    trainingWhen(s) {
        const d = new Date(s.start_ts);
        const p = (n) => (n < 10 ? "0" : "") + n;
        return `${p(d.getHours())}:${p(d.getMinutes())} ${p(d.getDate())}/${p(d.getMonth() + 1)}`;
    }
    // Có cần đồng hồ chạy 1s (bump trainingNow → re-render) không? DÙNG Date.now()
    // THẬT (không phải trainingNow đã đóng băng) để không bỏ lỡ lúc buổi học vừa
    // bước vào cửa sổ đếm ngược. Trả true khi:
    //  - 1 buổi học đang trong cửa sổ đếm ngược (đã tới mốc "lead", chưa tới giờ), HOẶC
    //  - popup broadcast (Spam Zalo) đang chờ đủ thời gian (mm:ss còn > 0).
    // Ngoài các trường hợp đó KHÔNG đụng state → 0 re-render mỗi giây → hết đơ.
    _needsLiveTick() {
        const now = Date.now();
        const tnow = this.state.trainingNow || 0;
        for (const s of (this.state.trainingBanner || [])) {
            const start = s.start_ts || 0;
            const leadMs = (s.lead_minutes || 15) * 60000;
            // đang trong cửa sổ đếm ngược → chạy giây
            if (now >= start - leadMs && now < start) return true;
            // vừa tới giờ nhưng đồng hồ chưa vượt mốc → tick 1 nhịp để KHOÁ dashboard
            if (now >= start && tnow < start) return true;
        }
        const c = this.state.broadcast;
        if (c && this.state.broadcastShownAt) {
            const delayMin = c.finish_delay_minutes != null ? c.finish_delay_minutes : 15;
            if (this.state.broadcastShownAt + delayMin * 60000 - now > 0) return true;
        }
        return false;
    }
    // HỌC CÙNG VINADUY: mở trang khóa học (lộ trình học online của NV).
    openElearning() {
        this.action.doAction({
            type: "ir.actions.client",
            tag: "vd_elearning_overview",
            name: "Học cùng VINADUY",
        });
    }
    // 📢 Nạp thông báo điều chỉnh đơn giá (đỏ, 24h). An toàn nếu lỗi.
    async _loadPricingNotice() {
        try {
            const n = await this.orm.call("crm.lead", "vd_get_pricing_notice", []);
            this.state.pricingNotice = n || { active: false };
        } catch (_e) {
            this.state.pricingNotice = { active: false };
        }
    }

    // Báo cáo khóa học: tổng / đã học / chưa học (an toàn nếu eLearning chưa cài).
    async _loadCourseStats() {
        try {
            const s = await this.orm.call("crm.lead", "vd_my_course_stats", []);
            this.state.courseStats = s || null;
        } catch (_e) {
            this.state.courseStats = null;
        }
    }

    // VÀO HỌC: mở thẳng khóa học được chỉ định (không qua lộ trình / module học online).
    enterTraining(s) {
        this.action.doAction({
            type: "ir.actions.client",
            tag: "vd_elearning_overview",
            name: "Vào học",
            params: { vd_open_course_id: s.course_id, vd_open_course_name: s.course_name },
        });
    }

    async onChangeUser(ev) {
        const val = ev.target.value;
        await this.switchNv(val === "all" ? 0 : parseInt(val, 10));
    }
    // Đổi NV đang xem (0 = bảng tổng: quản lý → toàn công ty; trưởng nhóm → của mình).
    async switchNv(userId) {
        this.state.selected_user_id = userId;
        this.state.viewAsNV = false;   // đổi NV → thoát chế độ xem-như-NV
        this._persistSelectedNv();
        // Đóng NV detail panel nếu đang mở
        this.state.nvDetail = null;
        await this.loadDashboard();
    }

    // Lưu NV đang xem để giữ nguyên màn hình sau F5 (user spec 2026-05-31).
    _persistSelectedNv() {
        try {
            const id = this.state.selected_user_id || 0;
            if (id) {
                browser.sessionStorage.setItem(VD_DASH_NV_KEY, String(id));
            } else {
                browser.sessionStorage.removeItem(VD_DASH_NV_KEY);
            }
        } catch (_e) { /* sessionStorage bị chặn → bỏ qua */ }
    }

    // ===== ADMIN VIEW HELPERS =====
    // "Quản lý" theo nghĩa rộng: manager (toàn công ty) HOẶC trưởng nhóm (cùng
    // nhóm) → đều được mở picker chọn NV + xem dashboard từng NV.
    get isTeamManager() {
        return this.vmIsManager || this.vmTeamLeader;
    }
    // NV dưới quyền trưởng nhóm (loại chính mình ra khỏi bảng "nhân viên dưới quyền").
    get teamMembers() {
        return (this.state.users || []).filter(
            (u) => u.id !== this.state.current_user_id);
    }
    // True khi trưởng nhóm đang xem dashboard của 1 NV trong nhóm (không phải của mình).
    get viewingTeamMember() {
        return !!(this.state.is_team_leader
            && this.state.selected_user_id
            && this.state.selected_user_id !== this.state.current_user_id);
    }

    // True khi MANAGER đang xem "Tất cả NV" → render layout admin (menu dọc +
    // tab overview/team toàn công ty). Trưởng nhóm KHÔNG vào layout này (chỉ
    // xem dashboard từng NV trong nhóm qua picker).
    get isAdminView() {
        return this.vmIsManager && !this.state.selected_user_id;
    }
    // ===== "XEM NHƯ NHÂN VIÊN" (user 2026-10-12): quản lý drill vào 1 NV rồi bấm
    // nút này → ẩn toàn bộ chrome quản lý, hiện ĐÚNG giao diện NV đó đang thấy.
    // Các getter vm* = cờ quyền THẬT nhưng bị TẮT khi đang xem-như-NV.
    get vmIsManager() { return this.state.is_manager && !this.state.viewAsNV; }
    get vmTeamLeader() { return this.state.is_team_leader && !this.state.viewAsNV; }
    get vmCanReassign() { return this.state.can_reassign && !this.state.viewAsNV; }
    // Nút "Nhân viên | Quản lý/Trưởng nhóm" trên thanh đầu (user 2026-12-23).
    get canViewAsNV() {
        return !!((this.state.is_manager && this.state.selected_user_id) || this.state.is_team_leader);
    }
    setViewAsNV(on) { this.state.viewAsNV = on; }
    // Nút "Báo cáo" trên header → dropdown copy gửi Zalo (Lọc số/Quỳnh Anh + QL).
    // Nút Báo cáo trên header: CHỈ Lọc số (Quỳnh Anh) — user 2026-10-12.
    // Admin/GĐ copy qua tab "Chia số" riêng, KHÔNG dùng nút header này (tránh hiện
    // trên mọi màn hình NV khi admin drill/xem-như-NV → trông như "ai cũng có").
    get canSeeReportBtn() { return !!this.state.is_loc_so; }
    toggleReportMenu() {
        this.state.reportMenuOpen = !this.state.reportMenuOpen;
        if (this.state.reportMenuOpen && !this.state.adspend) {
            this.loadAdspend(this.state.adspendDate || "");
        }
    }

    /**
     * Handler cho nút "Quay lại" navbar (vd_back_button.js gọi qua
     * window.__vdDashBackHandler). Khi manager đang drill-in 1 NV cụ thể →
     * trả về danh sách NV (admin view) và báo "đã xử lý" (return true) để
     * navbar KHÔNG history.back() rời khỏi dashboard. Ngược lại trả false →
     * navbar dùng hành vi back mặc định.
     */
    _vdBackToEmployeeList() {
        if (this.isTeamManager && this.state.selected_user_id) {
            // GĐ ở chế độ CÁ NHÂN → về bảng NV phòng mình (self), không phải all.
            if (this.state.is_manager && this.state.dirTeamMode) {
                this.goPersonal();
                return true;
            }
            this.state.selected_user_id = 0;
            this.state.viewAsNV = false;
            this._persistSelectedNv();
            this.state.nvDetail = null;
            this.loadDashboard();
            return true;
        }
        return false;
    }

    // ===== TRANG ADMIN "TỔNG QUAN KINH DOANH" (ảnh mẫu user 28/12/2026) =====
    // Menu trái: mỗi mục = 1 trang con (state.adminPage).
    get ovNav() {
        const s = this.state;
        const nav = [
            { items: [
                { key: "overview", icon: "home", label: "Tổng quan" },
                { key: "customers", icon: "users", label: "Khách hàng" },
                { key: "nv", icon: "user", label: "Nhân viên" },
                { key: "dist", icon: "share", label: "Chia số" },
                { key: "inbound", icon: "phone", label: "Cuộc gọi đến" },
            ] },
            { title: "Báo cáo", items: [
                { key: "conv", icon: "bars", label: "Chuyển đổi" },
                { key: "source", icon: "layers", label: "Nguồn khách" },
                { key: "calls", icon: "chart", label: "Hiệu suất gọi" },
                { key: "contracts", icon: "doc", label: "Hợp đồng" },
            ] },
        ];
        if (s.can_see_company_trash) {
            nav.push({ items: [{ key: "trash", icon: "trash", label: "Thùng rác", badge: s.company_trash_count }] });
        }
        return nav;
    }
    get ovTitle() { return VD_OV_TITLES[this.state.adminPage]; }
    get meName() { return user.name || ""; }
    setAdminPage(key) {
        if (key === "trash" && !this.state.can_see_company_trash) key = "overview";
        this.state.adminPage = key;
        try {
            if (key === "overview") browser.sessionStorage.removeItem(VD_DASH_SUB_KEY);
            else browser.sessionStorage.setItem(VD_DASH_SUB_KEY, key);
        } catch (_e) { /* sessionStorage bị chặn → bỏ qua */ }
        if (key === "dist") {
            this.state.distPanel = null;
            this.loadDistReport();
        } else if (key === "nv") {
            this.loadAnalytics();
        } else if (key === "customers") {
            this.state.ovCustQ = "";   // ô lọc vẽ lại rỗng
            this.loadOvCustomers();
        } else if (key === "inbound") {
            this.state.ovInQ = "";
            this.loadOvInbound();
        } else if (key === "trash") {
            this.state.ovTrashQ = "";
            this.state.ovTrashPage = 0;
            this.loadOvTrash();
        }
    }
    async loadOverview() {
        const s = this.state;
        const req = (this._ovReq = (this._ovReq || 0) + 1);
        try {
            const r = await this.orm.call("crm.lead", "vd_overview_report", [s.ovMonth || null, s.ovTeam || null]);
            if (req === this._ovReq) s.ov = r;
        } catch (e) {
            this.notification.add(e.message || "Lỗi tải số liệu tổng quan", { type: "danger" });
        }
    }
    async loadOvCustomers() {
        const s = this.state;
        const req = (this._ovCustReq = (this._ovCustReq || 0) + 1);
        s.ovCustomers = null;
        try {
            const r = await this.orm.call("crm.lead", "vd_overview_leads", [s.ovMonth || null, s.ovTeam || null]);
            if (req === this._ovCustReq) s.ovCustomers = r;
        } catch (e) {
            this.notification.add(e.message || "Lỗi tải danh sách khách", { type: "danger" });
        }
    }
    async loadOvInbound() {
        const s = this.state;
        const req = (this._ovInReq = (this._ovInReq || 0) + 1);
        s.ovInbound = null;
        try {
            const r = await this.orm.call("crm.lead", "vd_overview_inbound", [s.ovInPeriod, s.ovMonth || null, s.ovTeam || null]);
            if (req === this._ovInReq) s.ovInbound = r;
        } catch (e) {
            this.notification.add(e.message || "Lỗi tải cuộc gọi đến", { type: "danger" });
        }
    }
    async loadOvTrash() {
        const s = this.state;
        const req = (this._ovTrashReq = (this._ovTrashReq || 0) + 1);
        s.ovTrash = null;
        try {
            const r = await this.orm.call("crm.lead", "vd_overview_trash",
                [s.ovTrashQ, s.ovTrashPage * VD_OV_TRASH_PAGE, VD_OV_TRASH_PAGE]);
            if (req === this._ovTrashReq) s.ovTrash = r;
        } catch (e) {
            this.notification.add(e.message || "Lỗi tải thùng rác", { type: "danger" });
        }
    }
    _reloadOv() {
        this.loadOverview();
        if (this.state.adminPage === "customers") this.loadOvCustomers();
        if (this.state.adminPage === "inbound") this.loadOvInbound();
    }
    // Ô phạm vi: '' = toàn công ty · mã phòng · 'nv:<id>' = mở trang NV đó.
    onOvScope(ev) {
        const v = ev.target.value;
        if (v.startsWith("nv:")) {
            ev.target.value = this.state.ovTeam;
            return this.switchNv(parseInt(v.slice(3), 10));
        }
        this.state.ovTeam = v;
        this.state.ovNvTeam = "";
        this._reloadOv();
    }
    onOvMonth(ev) {
        this.state.ovMonth = ev.target.value;
        if (this.state.adminPage === "inbound") this.state.ovInPeriod = "month";
        this._reloadOv();
    }
    get ovMonths() {
        const d = new Date();
        d.setDate(1);
        const out = [];
        for (let i = 0; i < 12; i++) {
            const m = d.getMonth() + 1;
            out.push({ v: d.getFullYear() + "-" + String(m).padStart(2, "0"), l: "Tháng " + m + "/" + d.getFullYear() });
            d.setMonth(d.getMonth() - 1);
        }
        return out;
    }
    get ovMonth() { return this.state.ovMonth || this.ovMonths[0].v; }
    get ovTotalLabel() {
        return this.state.ovTeam ? "Tổng khách " + this.teamFullName(this.state.ovTeam) : "Tổng khách công ty";
    }
    get ovFunnel() {
        const f = (this.state.ov && this.state.ov.funnel) || {};
        const steps = [["recv", "Khách nhận"], ["conn", "Kết nối"], ["quote", "Báo giá"], ["survey", "Khảo sát"], ["signed", "Ký HĐ"]];
        return steps.map(([k, l], i) => ({ key: k, label: l, n: f[k] || 0, prev: i ? f[steps[i - 1][0]] || 0 : 0 }));
    }
    // Thanh tỷ lệ: dòng cao nhất = 88% bề ngang (như ảnh mẫu).
    _ovBars(rows) {
        const max = Math.max(0, ...rows.map((r) => r.rate));
        return rows.map((r) => ({ ...r, bar: max ? Math.round((r.rate / max) * 88) : 0 }));
    }
    get ovNvTeams() {
        const ov = this.state.ov;
        if (!ov) return [];
        const have = new Set(ov.nvs.map((n) => n.team));
        return ov.teams.filter((t) => have.has(t));
    }
    get _ovNvs() {
        const ov = this.state.ov, t = this.state.ovNvTeam;
        if (!ov) return [];
        return (t ? ov.nvs.filter((n) => n.team === t) : ov.nvs).map((n) => ({ ...n, key: "u" + n.id }));
    }
    get ovNvRows() { return this._ovBars(this._ovNvs); }
    get ovSrcRows() {
        const ov = this.state.ov;
        return ov ? this._ovBars(ov.sources.map((r) => ({ ...r, name: r.label, id: 0 }))) : [];
    }
    get ovCallRows() {
        return this._ovNvs.filter((n) => n.calls_month)
            .map((n) => ({ ...n, ans: this.pctOf(n.calls_month_ok, n.calls_month) }))
            .sort((a, b) => b.calls_month - a.calls_month);
    }
    get ovHelps() { return (this.state.ov && this.state.ov.helps) || []; }
    get ovHelpWaiting() { return this.ovHelps.some((h) => h.waiting); }
    get ovTodoAll() {
        const td = (this.state.ov && this.state.ov.todo) || {};
        const tag = (rows, grp) => (rows || []).map((r) => ({ ...r, grp }));
        return [...tag(td.quote48, "Báo giá > 48h"), ...tag(td.not_called, "Chưa gọi"),
            ...tag(td.survey_today, "Khảo sát hôm nay")];
    }
    get ovStages() { return VD_OV_STAGES; }
    ovStageLabel(k) { return (VD_OV_STAGES.find((s) => s.k === k) || {}).l || ""; }
    get ovCustRows() {
        const q = this.state.ovCustQ.trim().toLowerCase(), st = this.state.ovCustStage;
        return (this.state.ovCustomers || []).filter((c) => (!st || c.stage === st)
            && (!q || (c.name + " " + c.phone + " " + c.nv).toLowerCase().includes(q)));
    }
    // ----- trang Cuộc gọi đến -----
    get ovInPeriods() {
        const m = this.ovMonths.find((x) => x.v === this.ovMonth);
        return VD_OV_IN_PERIODS.map((p) => (p.k === "month" && m ? { k: p.k, l: m.l } : p));
    }
    get ovInStatuses() {
        const rows = (this.state.ovInbound && this.state.ovInbound.rows) || [];
        return VD_OV_IN_STATUS.map((st) => ({ ...st, n: rows.filter((r) => this._ovInMatch(r, st.k)).length }));
    }
    get ovInCounts() {
        const rows = (this.state.ovInbound && this.state.ovInbound.rows) || [];
        const ans = rows.filter((r) => r.answered).length;
        return {
            total: rows.length, answered: ans,
            missed: rows.filter((r) => !r.answered && !r.live).length,
            callback: rows.filter((r) => this._ovInMatch(r, "callback")).length,
        };
    }
    _ovInMatch(r, k) {
        if (k === "callback") return !r.answered && !r.live && !r.cb && !r.handled;
        if (k === "called") return r.cb || r.handled;
        if (k === "answered") return r.answered;
        return true;
    }
    get ovInRows() {
        const q = this.state.ovInQ.trim().toLowerCase(), k = this.state.ovInStatus;
        return ((this.state.ovInbound && this.state.ovInbound.rows) || []).filter((r) => this._ovInMatch(r, k)
            && (!q || (r.phone + " " + r.lead + " " + r.nv).toLowerCase().includes(q)));
    }
    setOvInPeriod(k) {
        this.state.ovInPeriod = k;
        this.loadOvInbound();
    }
    setOvInStatus(k) { this.state.ovInStatus = k; }
    onOvInQ(ev) { this.state.ovInQ = ev.target.value; }
    async toggleOvInHandled(row) {
        if (row.busy) return;
        row.busy = true;
        try {
            Object.assign(row, await this.orm.call("crm.lead", "vd_overview_inbound_handled", [row.id, !row.handled]));
        } catch (e) {
            this.notification.add(e.message || "Không cập nhật được cuộc gọi", { type: "danger" });
        } finally {
            row.busy = false;
        }
    }
    // ----- trang Thùng rác -----
    onOvTrashQ(ev) {
        this.state.ovTrashQ = ev.target.value;
        clearTimeout(this._ovTrashDeb);
        this._ovTrashDeb = setTimeout(() => {
            this.state.ovTrashPage = 0;
            this.loadOvTrash();
        }, 300);
    }
    get ovTrashPages() { return Math.max(1, Math.ceil(((this.state.ovTrash && this.state.ovTrash.total) || 0) / VD_OV_TRASH_PAGE)); }
    get ovTrashFrom() { return this.state.ovTrashPage * VD_OV_TRASH_PAGE; }
    ovTrashGo(step) {
        const p = this.state.ovTrashPage + step;
        if (p < 0 || p >= this.ovTrashPages) return;
        this.state.ovTrashPage = p;
        this.loadOvTrash();
    }
    async _ovTrashAct(method, lead) {
        const s = this.state;
        if (s.ovTrashBusy) return;
        s.ovTrashBusy = true;
        try {
            const res = await this.orm.call("crm.lead", method, [[lead.id]]);
            this.notification.add(res.message, { type: res.ok ? "success" : "warning" });
            if (res.ok) {
                s.company_trash_count = Math.max(0, s.company_trash_count - 1);
                // trang cuối chỉ còn 1 dòng → lùi 1 trang
                if (s.ovTrash.rows.length === 1 && s.ovTrashPage) s.ovTrashPage -= 1;
                await this.loadOvTrash();
            }
        } catch (e) {
            this.notification.add(e.message || "Không thao tác được", { type: "danger" });
        } finally {
            s.ovTrashBusy = false;
        }
    }
    trashRestore(lead) { return this._ovTrashAct("dashboard_trash_restore", lead); }
    trashDelete(lead) {
        if (window.confirm(`Xoá VĨNH VIỄN khách "${lead.name}"? Không khôi phục được.`)) {
            return this._ovTrashAct("dashboard_trash_delete", lead);
        }
    }
    setOvNvTeam(t) { this.state.ovNvTeam = t; }
    setOvCustStage(k) { this.state.ovCustStage = k; }
    onOvCustQ(ev) { this.state.ovCustQ = ev.target.value; }
    toggleOvBell() { this.state.ovBellOpen = !this.state.ovBellOpen; }
    closeOvBell() { this.state.ovBellOpen = false; }
    // Số kiểu VN: 3.707 · 12,5 · "27,0 tỷ" / "850 tr".
    fmtInt(n) { return Math.round(n || 0).toLocaleString("vi-VN"); }
    fmtNum(n, d) { return (n || 0).toLocaleString("vi-VN", { minimumFractionDigits: d, maximumFractionDigits: d }); }
    fmtTy(v) {
        v = v || 0;
        if (v >= 1e9) return this.fmtNum(v / 1e9, 1) + " tỷ";
        if (v >= 1e6) return this.fmtInt(v / 1e6) + " tr";
        return v ? this.fmtInt(v) + " đ" : "0 tỷ";
    }
    pctOf(a, b) { return b ? Math.round((a * 100) / b) : 0; }

    /**
     * User spec 2026-05-29: poll backend mỗi 5s lấy trạng thái call LIVE
     * → update badge "Đang gọi / Không gọi" cuối row NV không cần reload.
     */
    async _refreshActiveCalls() {
        // Bỏ qua khi tab ẩn (NV để dashboard ở tab nền) → giảm tải server.
        if (typeof document !== "undefined" && document.hidden) return;
        try {
            const data = await this.orm.call(
                "crm.lead", "vd_dashboard_active_calls", []
            ) || {};
            // CHỈ gán lại khi DỮ LIỆU ĐỔI THẬT. Trước đây gán mỗi 8s dù không đổi →
            // re-render TOÀN dashboard (DOM rất lớn) mỗi 8s = "lác màn hình". Đa số
            // thời điểm không ai đang gọi → data không đổi → bỏ qua → 0 re-render.
            const sig = JSON.stringify(data);
            if (sig !== this._activeCallsSig) {
                this._activeCallsSig = sig;
                this.state.activeCalls = data;
            }
            // GIÃN NHỊP THÍCH ỨNG (2026-08-14): đo trên log 24 ngày, cái này chạy
            // 176.416 lượt — NHIỀU HƠN cả số lần mở khách — trong khi tuyệt đại đa
            // số lượt trả về RỖNG (không ai đang gọi). Mỗi lượt vẫn chiếm 1 worker
            // trong 4 worker. Nay: đang có cuộc gọi -> 5s (nhạy như cũ, thậm chí
            // hơn); rỗng liên tiếp -> nới dần tới 30s. Có cuộc gọi mới là về 5s
            // ngay ở lượt kế. Giảm ~70% request mà NV không thấy khác biệt.
            const busy = Object.keys(data).length > 0;
            this._callPollIdle = busy ? 0 : (this._callPollIdle || 0) + 1;
            const next = busy ? 5000 : Math.min(30000, 8000 + this._callPollIdle * 4000);
            if (next !== this._callPollEvery) {
                this._callPollEvery = next;
                clearInterval(this._callPollInterval);
                this._callPollInterval = setInterval(() => this._refreshActiveCalls(), next);
            }
        } catch (err) {
            // Silent fail — không spam console khi WS đứt / restart server
        }
    }

    // ===== GIÁM ĐỐC: nút NHÂN VIÊN giãn/thu bảng NV (user spec 2026-06-20 r2) =====
    // Hiện nút khi là manager (Giám đốc / Admin). Mặc định bảng = NV PHÒNG GĐ;
    // hover nút → giãn ra TOÀN BỘ NV; rời chuột khỏi bảng / bấm lại → thu về phòng.
    get showDirFilters() { return !!this.vmIsManager; }
    // Reload danh sách NV theo scope hiện tại (team_scope khi GĐ ở chế độ CÁ NHÂN).
    async _reloadDashUsers() {
        if (!this.isTeamManager) return;
        const ts = this.state.is_manager && this.state.dirTeamMode;
        this.state.users = await this.orm.call(
            "crm.lead", "dashboard_users", [ts]);
    }
    // GĐ: dashboard của chính mình + bảng NV phòng mình (mặc định khi vào).
    async goPersonal() {
        if (this.state.dirTeamMode
            && this.state.selected_user_id === this.state.current_user_id
            && !this.state.empExpanded) return;
        this.state.dirTeamMode = true;
        this.state.empExpanded = false;
        this.state.selected_user_id = this.state.current_user_id;
        this._persistSelectedNv();
        this.state.nvDetail = null;
        this.state.analytics = null;
        await this.loadDashboard();
        this._reloadDashUsers();   // nền — không chặn
        // Analytics bó về phòng ban (scope='team') → bảng THU chỉ hiện NV phòng GĐ.
        await this.loadAnalytics('team');
        // Nền: nạp sẵn NV toàn công ty để hover GIÃN hiện ngay.
        if (this.state.is_manager && this.state.dirTeamMode) this._prefetchAllEmployees();
    }

    // Quản lý xem trang NV ngoài phòng mình: analytics chỉ có phòng mình → không có dòng
    // NV đó (mất Báo cáo + số KH ở cột trái) → nạp NV toàn công ty (nền, 1 lần).
    _ensureNvRow() {
        const uid = this.state.selected_user_id;
        if (uid && uid !== this.state.current_user_id && this.isTeamManager && !this.currentNvRow) {
            this._prefetchAllEmployees();
        }
    }
    // Lịch sử gọi cột trái: số liệu tháng + 6 ghi âm ≥3 phút gần nhất của NV đang xem.
    async _loadNvCalls() {
        const uid = this.state.selected_user_id || this.state.current_user_id;
        if (!uid) return;
        try {
            const d = await this.orm.call("res.users", "vd_recent_recordings", [uid, 6]);
            if ((this.state.selected_user_id || this.state.current_user_id) === uid) {
                this.state.nvCalls = {
                    uid, stats: d.stats || {}, recs: d.recordings || [], total: d.total || 0,
                };
            }
        } catch (_e) {
            this.state.nvCalls = null;
        }
    }

    // Prefetch NV TOÀN CÔNG TY (scope=null) ở NỀN → state.allTeamGroups, để khi GĐ
    // hover GIÃN là hiện ngay toàn bộ NV mọi phòng (không chờ). Dedup bằng promise.
    _prefetchAllEmployees() {
        if (this.state.allTeamGroups.length || this._anaAllPromise) return this._anaAllPromise;
        this.state.allTeamLoading = true;
        this._anaAllPromise = this.orm.call("crm.lead", "dashboard_analytics",
            [this.state.analyticsFrom, this.state.analyticsTo, null])
            .then((d) => {
                if (d && d.kh_by_team) this.state.allTeamGroups = d.kh_by_team;
            })
            .catch(() => { this._anaAllPromise = null; })  // lỗi → cho thử lại
            .then(() => { this.state.allTeamLoading = false; });
        return this._anaAllPromise;
    }

    // Nguồn NV cho bảng team:
    //  - GĐ cá nhân + ĐANG GIÃN (hover) → TOÀN CÔNG TY (allTeamGroups), fallback
    //    phòng trong lúc tải.
    //  - còn lại (thu gọn / admin) → analytics.kh_by_team (phòng GĐ / toàn bộ admin).
    // Lúc THU luôn là phòng → KHÔNG nháy khi tải trang (user spec 2026-06-20 r11).
    // Thanh tổng quan cá nhân (trên cùng trang NV) = ĐÚNG 1 dòng của user đang
    // xem (NV đăng nhập, hoặc NV được quản lý chọn) — lọc từ khTeamGroups để DÙNG
    // CHUNG template VdKhTeamList (tự đồng bộ khi sửa giao diện danh sách NV).
    get selfTeamGroups() {
        const uid = this.state.selected_user_id || this.state.current_user_id;
        for (const grp of [...(this.khTeamGroups || []), ...this.state.allTeamGroups]) {
            const nv = (grp.nvs || []).find((n) => n.user_id === uid);
            if (nv) return [{ ...grp, nvs: [nv] }];
        }
        return [];
    }
    // Số của NV đang xem — cho cột BÁO CÁO bên phải header (user 2026-10-06).
    get currentNvRow() {
        const g = this.selfTeamGroups;
        return (g && g[0] && g[0].nvs && g[0].nvs[0]) || null;
    }
    // ===== KHUNG 3 CỘT NV (user 2026-12-23) — hồ sơ + nhóm ở cột trái =====
    get nvsProfile() {
        const nv = this.currentNvRow;
        const grp = this.selfTeamGroups[0];
        const uid = this.state.selected_user_id || this.state.current_user_id;
        const self = uid === this.state.current_user_id;
        let role = "Nhân viên";
        if (self && this.state.is_director) role = "Giám đốc";
        else if (nv && nv.is_team_leader) role = "Trưởng nhóm";
        else if (self && this.state.is_manager) role = "Quản lý";
        return {
            uid,
            name: (nv && (nv.full_name || nv.name)) || this.state.user.name || "",
            role,
            city: grp ? this.teamFullName(grp.team) : this.state.team_label,
            total: nv ? nv.total_leads || 0 : null,
            self,
            avatar: self ? this.state.my_prefs.avatar
                : ((this.state.users || []).find((u) => u.id === uid) || {}).avatar,
        };
    }
    avatarUrl(uid, token) { return `/web/image/res.users/${uid}/avatar_256?unique=${token}`; }
    // ===== ⚙️ CÀI ĐẶT CÁ NHÂN (user 2026-12-23): màu chủ đạo + ảnh đại diện =====
    get accentOptions() { return VD_ACCENTS; }
    get nvsAccent() {
        return VD_ACCENTS.find((a) => a.k === this.state.my_prefs.color) || VD_ACCENTS[0];
    }
    get nvsAccentStyle() { return `--vd-acc:${this.nvsAccent.c};--vd-acc-soft:${this.nvsAccent.s}`; }
    // Lưu cài đặt cho người đang hiện ở hồ sơ: chính mình, hoặc NV khác (chỉ admin, chỉ ảnh).
    async savePrefs(vals) {
        const uid = this.nvsProfile.uid;
        const self = uid === this.state.current_user_id;
        try {
            const p = await this.orm.call("res.users", "vd_set_my_prefs", [],
                                          self ? vals : { ...vals, user_id: uid });
            const caches = Object.values(this._dashCache || {});
            // Cache dashboard theo NV giữ bản cũ → vá luôn để đổi NV không nháy về màu/ảnh cũ.
            if (self) {
                this.state.my_prefs = p;
                for (const d of caches) d.my_prefs = p;
            }
            for (const list of [this.state.users, ...caches.map((d) => d.users)]) {
                const u = (list || []).find((x) => x.id === uid);
                if (u) u.avatar = p.avatar;
            }
        } catch (e) {
            this.notification.add((e.data && e.data.message) || e.message || "Không lưu được cài đặt",
                                  { type: "danger" });
        }
    }
    async onPickAvatar(ev) {
        const file = ev.target.files && ev.target.files[0];
        ev.target.value = "";
        if (!file) return;
        let b64;
        try {
            b64 = await this._avatarJpegB64(file);
        } catch (_e) {
            this.notification.add("Không đọc được ảnh này — chọn ảnh JPG hoặc PNG.", { type: "warning" });
            return;
        }
        await this.savePrefs({ avatar: b64 });
    }
    // Thu ảnh về ≤512px, JPEG nền trắng → gửi nhẹ (server chỉ nhận JPG/PNG).
    async _avatarJpegB64(file) {
        const url = URL.createObjectURL(file);
        try {
            const img = new Image();
            img.src = url;
            await img.decode();
            const k = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
            const cv = document.createElement("canvas");
            cv.width = Math.max(1, Math.round(img.naturalWidth * k));
            cv.height = Math.max(1, Math.round(img.naturalHeight * k));
            const ctx = cv.getContext("2d");
            ctx.fillStyle = "#fff";
            ctx.fillRect(0, 0, cv.width, cv.height);
            ctx.drawImage(img, 0, 0, cv.width, cv.height);
            return cv.toDataURL("image/jpeg", 0.9).split(",")[1];
        } finally {
            URL.revokeObjectURL(url);
        }
    }
    // Quản lý: mọi NV; trưởng nhóm: NV trong nhóm (trừ mình).
    get nvsMembers() {
        return this.vmIsManager ? this.state.users || [] : this.teamMembers;
    }
    nvsInitials(name) {
        const w = String(name || "").trim().split(/\s+/).filter(Boolean);
        if (!w.length) return "?";
        return (w.length > 1 ? w[w.length - 2][0] + w[w.length - 1][0] : w[0].slice(0, 2)).toUpperCase();
    }
    // Chip tỉnh ở bảng Đã báo giá: "Bắc Ninh" → BN, "TP. Hồ Chí Minh" → HCM.
    provinceAbbr(name) {
        return String(name || "").replace(/^\s*(tỉnh|thành phố|tp\.?)\s+/i, "")
            .split(/[\s-]+/).filter(Boolean).map((w) => w[0]).join("").toUpperCase().slice(0, 4) || "—";
    }
    // Nút "Tài khoản" = Tuỳ chọn người dùng của Odoo (đổi mật khẩu, ngôn ngữ…).
    async openMyAccount() {
        const action = await this.orm.call("res.users", "action_get");
        this.action.doAction({ ...action, res_id: this.state.current_user_id });
    }

    // ===== THAY THANH MENU ODOO (user 30/12/2026) =====
    // Bấm logo / VINADUY = danh sách ứng dụng (thay nút 9 ô vuông).
    get vdApps() {
        return this.menuSvc.getApps();
    }
    vdOpenApp(app) {
        this.menuSvc.selectMenu(app);
    }
    // Bánh răng = các menu của app CRM (Cấu hình đầu tiên, Hộp thư FB/TikTok…), lấy
    // ĐỘNG từ cây menu Odoo (đã lọc theo quyền) → thêm/bớt menu không phải sửa code.
    // Mỗi menu có con = 1 nhóm (tiêu đề = tên menu); bản thân "Dashboard NV" (trang này) bỏ.
    get vdGearGroups() {
        const app = this.menuSvc.getApps().find((a) => a.xmlid === "crm.crm_menu_root");
        if (!app) return [];
        const skip = new Set(this.isAdminView ? VD_GEAR_SKIP_ADMIN : []);
        skip.add("vd_crm_lead.menu_vd_crm_dashboard");
        const cfg = [];
        const rest = [];
        const walk = (m, out) => {
            const g = { id: m.id, title: m.name, items: [] };
            out.push(g);
            for (const c of m.childrenTree) {
                if (c.childrenTree.length) walk(c, out);
                else if (c.actionID && !skip.has(c.xmlid)) g.items.push(c);
            }
        };
        const loose = { id: app.id, title: "Khác", items: [] };
        for (const sec of this.menuSvc.getMenuAsTree(app.id).childrenTree) {
            if (sec.childrenTree.length) walk(sec, sec.xmlid === "crm.crm_menu_config" ? cfg : rest);
            else if (sec.actionID && !skip.has(sec.xmlid)) loose.items.push(sec);
        }
        return [...cfg, ...rest, loose].filter((g) => g.items.length);
    }
    vdOpenMenu(menu) {
        // Giữ breadcrumb về trang CRM; trang Odoo mở ra vẫn có thanh menu gốc để quay lại.
        this.action.doAction(menu.actionID);
    }
    vdLogout() {
        browser.location.href = "/web/session/logout";
    }
    // Ngày hiện tại (dd/mm/yyyy) hiện trên header báo cáo.
    get todayLabel() {
        const d = new Date();
        const p = (n) => String(n).padStart(2, "0");
        return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
    }

    get khTeamGroups() {
        const a = this.state.analytics;
        const dept = (a && a.kh_by_team) || [];
        if (this.state.is_manager && this.state.dirTeamMode && this.state.empExpanded
            && this.state.allTeamGroups.length) {
            return this.state.allTeamGroups;
        }
        return dept;
    }

    // ===== GIÃN / THU bảng NV (GĐ) — chỉ đổi CHIỀU CAO (mép dưới trượt), KHÔNG
    // đổi dữ liệu (bảng đã luôn hiện đủ NV phòng).
    //  - HOVER nút NHÂN VIÊN → giãn xem nhanh; rời chuột → thu (nếu chưa ghim).
    //  - BẤM nút → GHIM mở (luôn xổ hết NV); bấm lần nữa → bỏ ghim + thu.
    // Tách "ghim" khỏi "giãn do hover" để bấm KHÔNG bị toggle-đóng sau khi hover
    // đã mở sẵn (lỗi 2026-06-20 r8). =====
    expandEmployees() {
        if (!this.state.is_manager || this.state.empExpanded) return;
        this.cancelCollapse();
        this.state.empExpanded = true;
        // Chưa có dữ liệu toàn công ty → nạp ngay (hiện spinner ở hint).
        if (!this.state.allTeamGroups.length) this._prefetchAllEmployees();
    }
    collapseEmployees() {
        if (!this.state.empExpanded) return;
        this.state.empExpanded = false;
    }
    // ===== GRACE-DELAY collapse (r6): mouseleave panel → hẹn 350ms; khi timer
    // chạy, RE-VERIFY bằng :hover THẬT của DOM — nếu chuột VẪN trong panel (vd
    // rê xuống danh sách NV, mouseleave là nhiễu do reflow) thì KHÔNG thu. Đây
    // là cách miễn nhiễm với mouseleave nhiễu (không phụ thuộc mouseenter bù). =====
    scheduleCollapse() {
        if (!this.state.empExpanded) return;
        browser.clearTimeout(this._empCollapseTimer);
        this._empCollapseTimer = browser.setTimeout(() => {
            const el = this.tlPanelRef.el;
            const stillInside = el && el.matches && el.matches(":hover");
            // Đang mở popover của bảng NV (hover tên NV / tổng KH / cuộc gọi) →
            // popover render NGOÀI panel (gốc dashboard) nên con trỏ "rời" panel =
            // mouseleave nhiễu. KHÔNG thu khi còn popover (user đang xem bảng).
            const popoverOpen = !!(this.state.recHover || this.state.reminderHover
                || this.state.newTodayHover || this.state.todayCallsHover
                || this.state.refRecHover || this.state.cancelHover);
            console.log("[VD emp] timer thu — trong panel?", !!stillInside,
                        "| popover mở?", popoverOpen);
            if (stillInside) return;            // chuột vẫn trong panel → giữ
            if (popoverOpen) {                  // đang xem popover → chờ, poll lại
                this.scheduleCollapse();
                return;
            }
            this.collapseEmployees();
        }, 350);
    }
    cancelCollapse() {
        browser.clearTimeout(this._empCollapseTimer);
    }

    // Chỉ MANAGER/ADMIN được mở dashboard cá nhân của NV. Trưởng nhóm CHỈ xem
    // bảng tổng, KHÔNG bao giờ vào trang cá nhân NV (user spec 2026-06-14).
    get canDrillNv() {
        // Manager: mọi NV. Trưởng nhóm: NV trong nhóm mình (backend
        // _dashboard_resolve_scope đã giới hạn theo team_ids). User 2026-09-07.
        return !!(this.state.is_manager || this.state.is_team_leader);
    }

    // Click tên NV trong bảng → switch dashboard sang NV cụ thể đó
    async selectNvFromDashboard(userId) {
        if (!userId || !this.canDrillNv) return;
        await this.switchNv(userId);
    }

    // Map code team → tên đầy đủ để hiện ở thanh dọc bên trái nhóm
    teamFullName(code) {
        const m = {
            'HN': 'Hà Nội',
            'HCM1': 'HCM 1',
            'HCM2': 'HCM 2',
            'HCM3': 'HCM 3',
            'QN': 'QN',
            'KHÁC': 'Khác',
        };
        return m[code] || code;
    }

    async selectStage(stageId) {
        this.state.selectedStageId = stageId;
        // CACHE leads theo scope+stage (user spec 2026-08-28): về/vào lại → hiện
        // leads NGAY từ cache (không spinner), refresh chạy nền.
        const _scope = this.state.selected_user_id || 0;
        const _leadKey = _scope + "|" + stageId;
        this._leadCache = this._leadCache || {};
        const _lc = this._leadCache[_leadKey];
        if (_lc && !this._silentStageLoad) {
            for (const k in _lc) this.state[k] = _lc[k];
            this.state.leadsLoading = false;
        } else if (!this._silentStageLoad) {
            this.state.leadsLoading = true;
        }
        const args = [stageId];
        if (this.state.selected_user_id) {
            args.push(this.state.selected_user_id);
        }
        const stage = this.state.stages.find(s => s.id === stageId);

        // PERF 2026-08-14: TRƯỚC ĐÂY 9 RPC bắn SONG SONG bằng Promise.all. Song
        // song ở client nhưng server chỉ có 4 worker → 1 người vào dashboard là
        // chiếm sạch, người thứ hai/ba phải xếp hàng => "đơ/lác" giờ cao điểm.
        // GIỜ gọi 1 endpoint dashboard_page gộp cả 9 (xem crm_lead.py) → 1 worker,
        // 1 round-trip, và 9 bảng dùng chung ORM cache thay vì đọc DB 9 lượt.
        const call = (method, a) => this.orm.call("crm.lead", method, a).catch(() => []);

        if (stage?.code === 'new') {
            // Khi vào stage "Khách mới" → render thêm các bảng THI CÔNG GẤP /
            // XỬ LÝ VẤN ĐỀ / tham khảo / mất tích... → gộp tất cả query 1 lần.
            const p = await this.orm
                .call("crm.lead", "dashboard_page", args)
                .catch(() => ({}));
            this.state.leads = p.leads || [];
            this.state.leadsWithProblemsAll = this._markupBreakdown(p.withProblems || []);
            this.state.leadsUrgentConstructionAll = this._markupBreakdown(p.urgent || []);
            this.state.leadsNotCalledAll = p.notCalled || [];
            this.state.inbound_today = p.inbound || [];
            // Reset các bảng ĐẾM (nạp nền ngay sau) → không hiện số scope cũ.
            this.state.leadsLostAll = [];
            this.state.cancelReport = [];
            this.state.leadsReferenceAll = [];
            this.state.leadsQuotedLostAll = [];
            this.state.leadsPlannedSignAll = [];
            this.state.leadsAppointmentAll = [];
            this.state.leadsContractSignedAll = [];
            // PERF (2026-09-19): các bảng ĐẾM panel icon phải nạp NỀN sau, KHÔNG
            // chặn hiển thị bảng chính → trang ra nhanh hơn ~0.7s.
            this._loadCounters(args, _leadKey);
        } else {
            this.state.leads = await call("dashboard_leads", args);
            this.state.leadsWithProblemsAll = [];
            this.state.leadsUrgentConstructionAll = [];
            this.state.leadsLostAll = [];
            this.state.leadsNotCalledAll = [];
            this.state.leadsReferenceAll = [];
            this.state.leadsQuotedLostAll = [];
            this.state.leadsPlannedSignAll = [];
            this.state.leadsAppointmentAll = [];
            this.state.leadsContractSignedAll = [];
            this.state.cancelReport = [];
        }
        this.state.leadsLoading = false;
        // Lưu cache lead-state (đã markup) cho scope+stage này → lần sau ra tức thì.
        this._leadCache[_leadKey] = {
            leads: this.state.leads,
            leadsWithProblemsAll: this.state.leadsWithProblemsAll,
            leadsUrgentConstructionAll: this.state.leadsUrgentConstructionAll,
            leadsLostAll: this.state.leadsLostAll,
            cancelReport: this.state.cancelReport,
            leadsNotCalledAll: this.state.leadsNotCalledAll,
            leadsReferenceAll: this.state.leadsReferenceAll,
            leadsQuotedLostAll: this.state.leadsQuotedLostAll,
            leadsPlannedSignAll: this.state.leadsPlannedSignAll,
            leadsAppointmentAll: this.state.leadsAppointmentAll,
            leadsContractSignedAll: this.state.leadsContractSignedAll,
            inbound_today: this.state.inbound_today,
        };
    }

    // Nạp NỀN các bảng ĐẾM panel icon phải (tách khỏi dashboard_page cho nhanh).
    async _loadCounters(args, leadKey) {
        try {
            const c = await this.orm.call("crm.lead", "dashboard_page_counters", args);
            if (!c || typeof c !== "object") return;
            this.state.leadsLostAll = c.lost || [];
            this.state.cancelReport = Array.isArray(c.cancelReport) ? c.cancelReport : [];
            this.state.leadsReferenceAll = c.reference || [];
            this.state.leadsQuotedLostAll = c.quotedLost || [];
            this.state.leadsPlannedSignAll = c.plannedSign || [];
            this.state.leadsAppointmentAll = c.appointment || [];
            this.state.leadsContractSignedAll = c.contractSigned || [];
            // Cập nhật cache để lần sau ra ngay đủ số.
            const cache = this._leadCache && this._leadCache[leadKey];
            if (cache) {
                cache.leadsLostAll = this.state.leadsLostAll;
                cache.cancelReport = this.state.cancelReport;
                cache.leadsReferenceAll = this.state.leadsReferenceAll;
                cache.leadsQuotedLostAll = this.state.leadsQuotedLostAll;
                cache.leadsPlannedSignAll = this.state.leadsPlannedSignAll;
                cache.leadsAppointmentAll = this.state.leadsAppointmentAll;
                cache.leadsContractSignedAll = this.state.leadsContractSignedAll;
            }
        } catch (e) {
            /* lỗi đếm không chặn trang */
        }
    }

    get selectedStage() {
        return this.state.stages.find((s) => s.id === this.state.selectedStageId);
    }

    get isWonStage() {
        const s = this.selectedStage;
        return !!s && s.code === 'won';
    }

    pillSourceClass(lead) {
        // Khách mới — màu hoàn toàn theo call status (white/green/blue/red).
        const code = this.selectedStage?.code;
        if (code === 'won') {
            return 'o_vd_won_urg_' + (lead.planned_sign_urgency || 'none')
                + (lead.contract_signed ? ' o_vd_won_signed' : '');
        }
        if (code === 'new') {
            // User spec 2026-06-11: BỎ 8 màu theo trạng thái gọi — thẻ TRƠN,
            // phân loại bằng 3 VÙNG (chưa gọi / cần Zalo / đã Zalo) thay cho màu.
            return 'o_vd_pill_plain';
        }
        return 'o_vd_pill_neutral';
    }

    /**
     * Trả CSS class màu cho pill KH MỚI — quy định mới theo user 2026-05-27:
     *   1. ⚪ trắng (no class): chưa gọi cuộc nào (total=0)
     *   2. 🔵 xanh dương (o_vd_pill_call_blue): có phát sinh cuộc gọi
     *      (sort theo số cuộc ASC trong cùng tier)
     *   3. 🟢 xanh lá (o_vd_pill_call_answered): có ≥1 cuộc thành công >2 phút
     *   4. 🔴 đỏ xẫm (o_vd_pill_call_darkred): 3 ngày khác nhau gọi không nghe máy
     *      (≥4 ngày sẽ bị auto-archive backend → không hiện ở đây nữa)
     */
    pillCallClass(lead) {
        // User spec 2026-05-27: KH có báo giá (complete=True) nhưng chưa CHỐT
        // → pill xanh lá ĐẬM (o_vd_pill_has_quote), ưu tiên hơn các màu khác.
        // 2026-06-03: KH bấm HUỶ BÁO GIÁ (quote_cancelled) → coi như chưa báo giá.
        if (lead.intake_complete && !lead.intake_locked && !lead.quote_cancelled) {
            return 'o_vd_pill_has_quote';
        }
        const s = lead.call_stats || {};
        const total = s.total || 0;
        if (total === 0) return '';
        if ((s.days_no_answer || 0) >= 3 && (s.answered || 0) === 0) {
            return 'o_vd_pill_call_darkred';
        }
        // ANY answered call → green
        if ((s.answered || 0) > 0) return 'o_vd_pill_call_answered';
        return 'o_vd_pill_call_blue';
    }

    // Split leads cho UI "Khách mới" — sort priority (user 2026-05-27):
    //   1. ⚪ Chưa gọi (total=0)                                 — đầu
    //   2. 🔵 Có cuộc gọi — sort theo total ASC (ít → nhiều)
    //   3. 🟢 Có cuộc gọi thành công ≥ 120s                       — kế
    //   4. 🔴 Đỏ xẫm: 3 ngày khác nhau không nghe máy (answered=0) — cuối
    // Bản ĐÃ LỌC theo newDayFilter (dùng render pill KHÁCH MỚI). Bản gốc =
    // MEMO: cache kết quả getter nặng theo tham chiếu deps → mỗi lần render lại
    // (vd tick chọn khách) KHÔNG lọc/sắp lại hàng trăm KH nữa (user spec 2026-09-18
    // — chống lag khi chọn khách chia số). deps đổi (data nạp lại / đổi filter) mới
    // tính lại.
    _memo(key, deps, fn) {
        const m = this.__memo || (this.__memo = {});
        const prev = m[key];
        if (prev && prev.deps.length === deps.length
            && prev.deps.every((d, i) => d === deps[i])) {
            return prev.val;
        }
        const val = fn();
        m[key] = { deps, val };
        return val;
    }

    // _leadsNoProblemsRaw (để ĐẾM số khách mỗi khoảng, không phụ thuộc lọc).
    get leadsNoProblems() {
        const n = this.state.newDayFilter || 0;
        return this._memo(
            "leadsNoProblems",
            [this._leadsNoProblemsRaw, n],
            () => {
                // MẶC ĐỊNH (chưa chọn lọc) = DANH SÁCH GỌI HÔM NAY: ẩn KH đã gọi +
                // hẹn ngày sau (user spec 2026-09-22). Chọn 1 mốc LỊCH HẸN GỌI (cb_*)
                // thì hiện đúng KH của ngày đó (kể cả KH đã "gác lại").
                if (!n) {
                    return (this._leadsNoProblemsRaw || []).filter(l => !this._isParkedForLater(l));
                }
                return this._dayBucketFilter(this._leadsNoProblemsRaw, n);
            });
    }
    get _leadsNoProblemsRaw() {
        return this._memo(
            "npRaw",
            [this.state.leads, this.state.leadsNotCalledAll],
            () => this._computeNoProblemsRaw());
    }
    _computeNoProblemsRaw() {
        // User spec 2026-05-28 (round 2 — revert): chỉ loại lead trong
        // "CHƯA GỌI ĐƯỢC" bucket. KH có báo giá (complete=True) chưa CHỐT
        // VẪN ở KH MỚI (pill xanh lá + 💰) — KHÔNG loại trừ.
        const notCalledIds = new Set(
            (this.state.leadsNotCalledAll || []).map(l => l.id)
        );
        const base = (this.state.leads || []).filter(l => !notCalledIds.has(l.id));
        // User spec 2026-06-09 (r2): sắp theo SỐ NGÀY GỌI ÍT → NHIỀU. Chưa gọi (0
        // ngày) lên ĐẦU; gọi nhiều ngày (đỏ must_zalo, ~3 ngày) xuống CUỐI cùng.
        // 💰 đã báo giá pin đầu. Cùng số ngày: đỏ must_zalo xếp sau (đỏ gom cuối
        // nhóm, không lẫn xanh). Sort ỔN ĐỊNH (JS stable) → giữ thứ tự backend.
        const _hasQuote = (l) => l.intake_complete && !l.intake_locked && !l.quote_cancelled;
        const _key = (l) => {
            if (_hasQuote(l)) return -1;
            const days = (l.call_stats || {}).distinct_days || 0;
            return days * 2 + (l.must_zalo ? 1 : 0);
        };
        return [...base].sort((a, b) => _key(a) - _key(b));
    }

    // ===== 3 VÙNG cột KHÁCH MỚI (user spec 2026-06-11) — phễu rõ ràng, thay
    // cho tô sáng + 8 màu. Vùng 1: chưa gọi cuộc nào · Vùng 2: đã gọi nhưng
    // CHƯA kết bạn Zalo · Vùng 3: ĐÃ kết bạn Zalo (hoặc đã đánh dấu không tìm
    // thấy Zalo → coi như xong bước Zalo). KH điền đủ báo giá nằm YÊN trong
    // vùng của nó (chỉ gắn badge 💰), KHÔNG tách vùng riêng. =====
    get newPillsZones() {
        return this._memo("npZones", [this.leadsNoProblems], () => this._computeNewPillsZones());
    }
    _computeNewPillsZones() {
        const z1 = [], z2 = [], z3 = [];
        for (const l of (this.leadsNoProblems || [])) {
            const total = (l.call_stats || {}).total || 0;
            if (total === 0) { z1.push(l); continue; }   // chưa gọi
            if (l.zalo_consulted || l.zalo_not_found) z3.push(l);  // đã xong bước Zalo
            else z2.push(l);                              // đã gọi, chưa Zalo
        }
        return [
            { key: 'z1', icon: 'fa-phone', label: 'Chưa gọi', hint: 'Gọi ngay', leads: z1 },
            { key: 'z2', icon: 'fa-user-plus', label: 'Cần kết bạn Zalo', hint: 'Đã gọi — kết bạn Zalo để chăm', leads: z2 },
            { key: 'z3', icon: 'fa-check-circle-o', label: 'Đã kết bạn Zalo', hint: 'Đang chăm → đẩy lên Báo giá', leads: z3 },
        ];
    }
    // KHI THU GỌN: mỗi vùng chỉ DỰNG 25 pill đầu (thay vì cả 300+ rồi cắt bằng CSS)
    // → DOM nhẹ hẳn, render nhanh; vẫn giữ cả 3 vùng + SỐ THẬT ở header. Bấm "XEM
    // TẤT CẢ" → dựng đủ. `count` = số thật của vùng (dùng cho header, không phải số
    // pill đã cắt).
    get newPillsZonesCapped() {
        const expanded = this.state.newTableExpanded;
        return this.newPillsZones.map((z) => ({
            ...z,
            count: z.leads.length,
            leads: expanded ? z.leads : z.leads.slice(0, 25),
        }));
    }
    get newPillsHasMore() {
        if (this.state.newTableExpanded) return false;
        return this.newPillsZones.some((z) => z.leads.length > 25);
    }

    // KH "có thể tư vấn Zalo" (user spec 2026-06-07): trong KHÁCH MỚI, đã tạo
    // ≥2 ngày, đã có ≥1 cuộc gọi THẬT, và CHƯA kết bạn Zalo → nên kết bạn để
    // gọi + tư vấn qua Zalo.
    _hasRealCall(lead) {
        const s = lead.call_stats || {};
        return ((s.answered || 0) + (s.no_answer || 0)
                + (s.busy_like || 0) + (s.subscriber || 0)) > 0;
    }
    get zaloFriendCandidates() {
        return (this.leadsNoProblems || []).filter(
            l => (l.create_days || 0) >= 2
                && this._hasRealCall(l)
                && !l.zalo_consulted
                && !l.intake_complete
        );
    }

    // KH ở bảng Khách mới CHƯA GỌI cuộc nào VÀ đã SANG NGÀY MỚI (tạo từ hôm qua
    // trở về trước) → hover chỉ hiện 1 dòng chữ TO "X NGÀY RỒI CHƯA GỌI".
    isUncalledStale(lead) {
        const s = this.selectedStage;
        if (!s || s.code !== 'new') return false;
        const uncalled = !lead.call_stats || (lead.call_stats.total || 0) === 0;
        return uncalled && (lead.create_calendar_days || 0) >= 1;
    }
    // "ngày thứ N" = số ngày lịch đã trải qua kể cả hôm tạo: hôm qua tạo = 2 ngày.
    uncalledDaysLabel(lead) {
        return (lead.create_calendar_days || 0) + 1;
    }
    // Section 2 dùng list riêng (mọi stage, không chỉ stage 'new').
    get leadsWithProblems() {
        return this._memo("lwp",
            [this.state.leadsWithProblemsAll, this.state.dayFilter || 0],
            () => this._applyDayFilter(this.state.leadsWithProblemsAll || []));
    }

    get leadsUrgentConstruction() {
        return this._memo("luc",
            [this.state.leadsUrgentConstructionAll, this.state.dayFilter || 0],
            () => this._applyDayFilter(this.state.leadsUrgentConstructionAll || []));
    }
    // GỘP "ĐÃ BÁO GIÁ" (user spec 2026-08-15): TCG + XLVD thành 1 danh sách.
    // 2 nguồn vốn loại trừ nhau (TCG exclude khỏi XLVD) nhưng vẫn dedupe theo id
    // cho chắc. Thứ tự: thi công gấp lên trước, rồi tới xử lý vấn đề.
    get leadsQuoted() {
        return this._memo("leadsQuoted",
            [this.leadsUrgentConstruction, this.leadsWithProblems],
            () => {
                const seen = new Set();
                const out = [];
                for (const l of [...this.leadsUrgentConstruction, ...this.leadsWithProblems]) {
                    if (l && !seen.has(l.id)) { seen.add(l.id); out.push(l); }
                }
                return out;
            });
    }
    // LỌC theo số ngày chưa gọi — MỖI khách chỉ thuộc 1 KHOẢNG (loại trừ nhau):
    // 3=[3,5) · 5=[5,8) · 8=[8,15) · 15=[15,25) · 25=[25,40) · 40=[40,∞). KH gọi
    // trong 3 ngày gần đây KHÔNG thuộc khoảng nào (đã gọi gần đây).
    get dayFilterOptions() { return [3, 5, 8, 15, 25, 40, 45, 60]; }
    // Nhãn các mốc "CHƯA GỌI X ngày" (days_since_call) — mốc cuối = "trên N ngày".
    get ncBucketOptions() {
        return this.dayFilterOptions.map((n) => {
            const up = this._dayUpper(n);
            return { k: n, l: up === Infinity ? ("trên " + n + " ngày") : (n + "–" + up + " ngày") };
        });
    }
    _dayUpper(n) {
        const opts = this.dayFilterOptions;
        const i = opts.indexOf(n);
        return (i >= 0 && i < opts.length - 1) ? opts[i + 1] : Infinity;
    }
    _todayKey() { const d = new Date(); return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate(); }
    // Số NGÀY LỊCH từ HÔM NAY tới ngày hẹn gọi lại (âm = quá hạn, 0 = hôm nay,
    // 1 = ngày mai...). null = KH chưa đặt hẹn. TỰ XOAY theo ngày hiện tại: hẹn
    // "ngày mai" hôm nay = 1; sang hôm sau = 0 (hôm nay).
    // CACHE theo (id, ngày, callback_date) — tránh parse Date lặp lại mỗi render
    // (nguyên nhân đơ khi bấm lọc). Lưu ở Map ngoài object lead (không đụng reactive).
    _cbDaysFromNow(l) {
        if (!l || !l.callback_date) return null;
        const today = this._todayKey();
        if (this.__cbCacheDay !== today) { this.__cbCache = new Map(); this.__cbCacheDay = today; }
        const hit = this.__cbCache.get(l.id);
        if (hit && hit.cd === l.callback_date) return hit.v;
        const t = new Date(String(l.callback_date).replace(" ", "T") + "Z");
        let v = null;
        if (!isNaN(t.getTime())) {
            const now = new Date(); now.setHours(0, 0, 0, 0);
            const cbd = new Date(t); cbd.setHours(0, 0, 0, 0);
            v = Math.round((cbd.getTime() - now.getTime()) / 86400000);
        }
        this.__cbCache.set(l.id, { cd: l.callback_date, v });
        return v;
    }
    // KH "gác lại cho ngày sau": ĐÃ gọi ít nhất 1 cuộc VÀ có hẹn gọi lại ở TƯƠNG
    // LAI (d > 0) → BIẾN MẤT khỏi danh sách gọi HÔM NAY, tự hiện lại đúng ngày hẹn
    // ở dropdown LỊCH HẸN GỌI (user spec 2026-09-22). KH CHƯA gọi cuộc nào LUÔN
    // hiện (dù lead mới auto hẹn +2 ngày); KH đến hạn/quá hạn (d <= 0) cũng hiện.
    _isParkedForLater(l) {
        if (!l) return false;
        const d = this._cbDaysFromNow(l);
        if (d === null || d <= 0) return false;
        // "Gác lại" (ẩn khỏi hôm nay, hiện ở ngày hẹn) khi có hẹn TƯƠNG LAI và:
        // NV đã ĐẶT HẸN TAY (callback_manual) HOẶC đã gọi ít nhất 1 cuộc. Loại
        // trừ hẹn auto +2 ngày của KH mới chưa gọi (user 2026-09-28).
        const called = (((l.call_stats || {}).total || 0) > 0) || !!l.last_call_date;
        return !!l.callback_manual || called;
    }

    // KH CẦN GỌI LẠI HÔM NAY = có hẹn NV ĐẶT TAY, đến hạn (hôm nay/quá hạn).
    // Dùng để nhắc NV (banner) — KHÔNG tính hẹn auto +2 ngày.
    get callbackDueList() {
        return this._memo("cbDue",
            [this.state.leads, this.state.leadsNotCalledAll],
            () => {
                const src = [...(this.state.leads || []),
                             ...(this.state.leadsNotCalledAll || [])];
                const seen = new Set();
                const out = [];
                for (const l of src) {
                    if (!l || seen.has(l.id)) continue;
                    seen.add(l.id);
                    if (!l.callback_manual) continue;
                    const d = this._cbDaysFromNow(l);
                    if (d !== null && d <= 0) out.push(l);
                }
                return out;
            });
    }
    get callbackDueCount() { return this.callbackDueList.length; }
    // Bấm banner nhắc → lọc về "Lịch hẹn gọi — Hôm nay".
    goCallbackToday() { this.setNewDayFilter("cb_today"); }
    // Token ổn định theo THAM CHIẾU mảng (WeakMap) — mảng bị gán lại (reload data) →
    // token mới → memo đếm tính lại; bấm lọc (không đụng data) → giữ token → memo trúng.
    _refToken(obj) {
        if (!obj) return "0";
        if (!this.__refTokens) { this.__refTokens = new WeakMap(); this.__refSeq = 0; }
        let t = this.__refTokens.get(obj);
        if (t === undefined) { t = ++this.__refSeq; this.__refTokens.set(obj, t); }
        return String(t);
    }
    // ĐẾM 1 LƯỢT tất cả nhóm (thay vì mỗi thẻ 1 lượt × 26 thẻ). Memoize theo scope.
    _dayStats(pool) {
        const opts = this.dayFilterOptions;
        const uppers = opts.map((n) => this._dayUpper(n));
        const cb = { cb_today: 0, cb_tomorrow: 0, cb_2d: 0, cb_3d: 0, cb_week: 0, cb_nextweek: 0,
            cb_month: 0, cb_nextmonth: 0, cb_3month: 0, cb_4month: 0, cb_6month: 0, cb_1year: 0 };
        const days = {}; for (const n of opts) days[n] = 0;
        let none = 0, moigoi = 0;
        for (const l of (pool || [])) {
            // DÒNG "CHƯA GỌI" — phân theo SỐ NGÀY kể từ cuộc gọi gần nhất cho MỌI
            // khách (kể cả khách ĐÃ có hẹn: vẫn tính "bao lâu chưa gọi").
            const dd = l.days_since_call || 0;
            if (dd < opts[0]) moigoi++;  // [0,3) = VỪA GỌI
            else { for (let i = 0; i < opts.length; i++) { if (dd >= opts[i] && dd < uppers[i]) { days[opts[i]]++; break; } } }
            // DÒNG "LỊCH HẸN GỌI" — CHỈ hẹn NV ĐẶT TAY (callback_manual), KHỚP
            // _cbMatch/filter (bỏ hẹn auto +2 ngày). Trước đây đếm theo callback_date
            // (mọi hẹn) → số trên nút NHIỀU HƠN số thực khi bấm (fix 2026-10-12).
            if (!l.callback_manual) { none++; continue; }
            const d = this._cbDaysFromNow(l);
            if (d === null) continue;
            if (d <= 0) cb.cb_today++;
            else if (d === 1) cb.cb_tomorrow++;
            else if (d === 2) cb.cb_2d++;
            else if (d === 3) cb.cb_3d++;
            else if (d <= 7) cb.cb_week++;
            else if (d <= 14) cb.cb_nextweek++;
            else if (d <= 30) cb.cb_month++;
            else if (d <= 60) cb.cb_nextmonth++;
            else if (d <= 90) cb.cb_3month++;
            else if (d <= 120) cb.cb_4month++;
            else if (d <= 180) cb.cb_6month++;
            else cb.cb_1year++;
        }
        return { all: (pool || []).length, cb, none, moigoi, days };
    }
    _dayStatsCached(scope) {
        // Chữ ký RẺ trước (chỉ token tham chiếu + ngày) — KHÔNG đụng pool nặng.
        const sig = scope === "new"
            ? "new|" + this._todayKey() + "|" + this._refToken(this.state.leads) + "|" + this._refToken(this.state.leadsNotCalledAll)
            : "prob|" + this._todayKey() + "|" + this._refToken(this.state.leadsWithProblemsAll) + "|" + this._refToken(this.state.leadsUrgentConstructionAll);
        const cache = this.__dsCache || (this.__dsCache = {});
        if (cache[scope] && cache[scope].sig === sig) return cache[scope].stats;
        // Cache TRƯỢT (đổi data / sang ngày) → mới lọc+sort pool + đếm 1 lượt.
        const pool = scope === "new" ? this._leadsNoProblemsRaw : this._dayFilterPool;
        const stats = this._dayStats(pool);
        cache[scope] = { sig, stats };
        return stats;
    }
    // Nhóm lọc LỊCH HẸN GỌI — CỬA SỔ TRƯỢT theo số ngày tới ngày hẹn (tự xoay mỗi
    // ngày). Hôm nay gồm cả quá hạn (d<=0 = cần gọi hôm nay).
    get cbBucketOptions() {
        // Gọn còn 4 mốc (user spec 2026-09-11): Hôm nay / Ngày mai / Tuần / Tháng.
        return [
            { k: "cb_today", l: "Hôm nay" },
            { k: "cb_tomorrow", l: "Ngày mai" },
            { k: "cb_week", l: "Tuần này" },
            { k: "cb_month", l: "Tháng này" },
        ];
    }
    // Các mốc XA — ẩn trong menu xổ xuống.
    get cbMoreOptions() {
        return [
            { k: "cb_nextmonth", l: "Tháng sau gọi" },
            { k: "cb_3month", l: "3 Tháng sau gọi" },
            { k: "cb_4month", l: "4 Tháng sau gọi" },
            { k: "cb_6month", l: "6 Tháng sau gọi" },
            { k: "cb_1year", l: "1 Năm sau gọi" },
        ];
    }
    _cbMatch(l, key) {
        // CHỈ tính hẹn NV ĐẶT TAY (callback_manual) — bỏ hẹn auto +2 ngày của KH
        // mới chưa gọi (user 2026-09-28), để "Lịch hẹn gọi" phản ánh đúng lịch NV.
        const manual = !!(l && l.callback_manual);
        if (key === "cb_none") return !manual;
        if (!manual) return false;
        const d = this._cbDaysFromNow(l);
        if (d === null) return false;
        switch (key) {
            case "cb_today": return d <= 0;
            case "cb_tomorrow": return d === 1;
            case "cb_2d": return d === 2;
            case "cb_3d": return d === 3;
            case "cb_week": return d >= 4 && d <= 7;
            case "cb_nextweek": return d >= 8 && d <= 14;
            case "cb_month": return d >= 15 && d <= 30;
            case "cb_nextmonth": return d >= 31 && d <= 60;
            case "cb_3month": return d >= 61 && d <= 90;
            case "cb_4month": return d >= 91 && d <= 120;
            case "cb_6month": return d >= 121 && d <= 180;
            case "cb_1year": return d >= 181;
            default: return false;
        }
    }
    // ===== Helper dùng CHUNG cho 2 thanh lọc (scope: 'new' = KHÁCH MỚI · 'prob' = TCG/XLVĐ)
    setFilter(scope, n) { scope === "new" ? this.setNewDayFilter(n) : this.setDayFilter(n); }
    // Dropdown bộ lọc: value "0" = Tất cả, còn lại là mã bucket (cb_today…).
    setFilterFromSelect(scope, ev) {
        const v = ev.target.value;
        this.setFilter(scope, v === "0" ? 0 : v);
    }
    filterVal(scope) { return scope === "new" ? this.state.newDayFilter : this.state.dayFilter; }
    filterCount(scope, k) {
        const s = this._dayStatsCached(scope);
        if (k === "cb_none") return s.none;
        if (k === "moigoi") return s.moigoi;
        if (typeof k === "string") return s.cb[k] || 0;
        return s.days[k] || 0;
    }
    // Lọc list. n=0 → tất cả; n='cb_*' → nhóm theo ngày hẹn; n số → "chưa gọi X ngày"
    // (CHỈ KH CHƯA đặt hẹn — KH có hẹn nằm ở nhóm cb_* tương ứng).
    _dayBucketFilter(list, n) {
        if (!n) return list || [];
        // Nhóm số ngày CHƯA GỌI — TẤT CẢ khách (kể cả có hẹn). Nhóm cb_* = theo lịch hẹn.
        if (n === "moigoi") return (list || []).filter((l) => (l.days_since_call || 0) < this.dayFilterOptions[0]);
        if (typeof n === "string") return (list || []).filter((l) => this._cbMatch(l, n));
        const upper = this._dayUpper(n);
        return (list || []).filter((l) => {
            const d = l.days_since_call || 0; return d >= n && d < upper;
        });
    }
    _dayBucketCount(list, n) {
        if (typeof n === "string") {
            let c = 0; for (const l of (list || [])) if (this._cbMatch(l, n)) c++; return c;
        }
        const upper = this._dayUpper(n);
        let c = 0;
        for (const l of (list || [])) {
            const dd = l.days_since_call || 0; if (dd >= n && dd < upper) c++;
        }
        return c;
    }
    // ===== BỘ LỌC 2 bảng THI CÔNG GẤP + XỬ LÝ VẤN ĐỀ =====
    _applyDayFilter(list) { return this._dayBucketFilter(list, this.state.dayFilter || 0); }
    setDayFilter(n) { this.state.dayFilter = this.state.dayFilter === n ? 0 : n; }
    get _dayFilterPool() {
        const seen = new Set();
        const out = [];
        for (const l of [...(this.state.leadsWithProblemsAll || []),
                         ...(this.state.leadsUrgentConstructionAll || [])]) {
            if (l && l.id != null && !seen.has(l.id)) { seen.add(l.id); out.push(l); }
        }
        return out;
    }
    get dayFilterAllCount() { return this._dayFilterPool.length; }
    // ===== BỘ LỌC bảng KHÁCH MỚI — DÙNG CHUNG cho cả mục ĐÃ BÁO GIÁ =====
    // (user spec 2026-09-05): bỏ bộ lọc dưới → đồng bộ state.dayFilter theo
    // newDayFilter để 1 bộ lọc điều khiển cả 2 mục.
    setNewDayFilter(n) {
        this.state.newDayFilter = this.state.newDayFilter === n ? 0 : n;
        this.state.dayFilter = this.state.newDayFilter;
    }
    get newDayFilterAllCount() { return this._leadsNoProblemsRaw.length; }

    // Box cuối 2 bảng — KH đã báo giá rồi mất tích (không liên lạc được).
    get leadsQuotedLost() {
        return this.state.leadsQuotedLostAll || [];
    }
    // Box "KHÁCH GỬI HỢP ĐỒNG" — đã đặt lịch ký HĐ (Làm hợp đồng - Hẹn gặp).
    get leadsPlannedSign() {
        return this.state.leadsPlannedSignAll || [];
    }
    // Ô "ĐÃ HẸN GẶP" — NV đã bấm nút hẹn gặp sau báo giá (vd_has_appointment).
    get leadsAppointment() {
        return this.state.leadsAppointmentAll || [];
    }
    // Ô "ĐÃ CHỐT" — đã ký hợp đồng (vd_contract_signed).
    get leadsContractSigned() {
        return this.state.leadsContractSignedAll || [];
    }
    // Thùng rác cuối cùng — count KH đã hủy (mọi stage lost). Không hiện chips.
    get leadsLost() {
        return this.state.leadsLostAll || [];
    }
    // Nửa PHẢI bảng KHÁCH MỚI — KH chưa gọi được (call_count=0)
    get leadsNotCalled() {
        return this.state.leadsNotCalledAll || [];
    }
    // KH tham khảo: đã liên lạc, chưa báo giá
    get leadsReference() {
        return this.state.leadsReferenceAll || [];
    }
    get isNewStageSplit() {
        // Chỉ split khi đang ở stage "Khách mới".
        return this.selectedStage?.code === 'new';
    }

    get leadGroups() {
        // Trả về [{key, label, icon, color, leads}] để render columns.
        // Stage 'new' → group theo nguồn Pancake.
        // Stage 'won' → group theo urgency.
        // Stage khác → return null (caller dùng flex wrap).
        const code = this.selectedStage?.code;
        // Khi stage='new', section top chỉ render KH chưa có vấn đề.
        const leads = this.isNewStageSplit
            ? this.leadsNoProblems
            : (this.state.leads || []);

        if (code === 'new') {
            // Group theo NV (user_name) — mỗi NV 1 column liệt kê toàn bộ KH mới
            // của họ. Header label = "Team | NV name", color theo team.
            const TEAM_COLORS = {
                'HCM1': '#228be6', 'HCM2': '#15aabf', 'HCM3': '#0ca678', 'HCM': '#228be6',
                'HN': '#fa5252', 'QN': '#f59f00', 'ĐN': '#e64980', 'DN': '#e64980',
                'KHÁC': '#868e96',
            };
            const TEAM_ORDER = ['HCM1', 'HCM2', 'HCM3', 'HCM', 'HN', 'QN', 'ĐN', 'DN', 'KHÁC'];
            const groupMap = {};
            for (const ld of leads) {
                const team = ld.team_label || 'KHÁC';
                const nv = ld.user_name || 'Chưa gán';
                const k = `${team}::${nv}`;
                if (!groupMap[k]) {
                    groupMap[k] = {
                        key: k,
                        label: nv,
                        sublabel: team,
                        team: team,
                        cssColor: TEAM_COLORS[team] || '#495057',
                        leads: [],
                    };
                }
                groupMap[k].leads.push(ld);
            }
            // Sort: team theo preset order, trong team sort theo NV name
            return Object.values(groupMap).sort((a, b) => {
                const ai = TEAM_ORDER.indexOf(a.team);
                const bi = TEAM_ORDER.indexOf(b.team);
                if (ai !== bi) {
                    if (ai === -1) return 1;
                    if (bi === -1) return -1;
                    return ai - bi;
                }
                return (a.label || '').localeCompare(b.label || '');
            });
        }

        if (code === 'won') {
            const groups = {
                past:   { key: 'past',   label: '🚨 Quá hạn',  cssColor: '#c92a2a', leads: [] },
                today:  { key: 'today',  label: '🔥 Hôm nay',  cssColor: '#d9480f', leads: [] },
                soon:   { key: 'soon',   label: '⏰ Sắp đến',  cssColor: '#f59f00', leads: [] },
                far:    { key: 'far',    label: '📅 Đã hẹn',   cssColor: '#2b8a3e', leads: [] },
                signed: { key: 'signed', label: '🏆 Đã ký',    cssColor: '#2b8a3e', leads: [] },
                none:   { key: 'none',   label: '⚠️ Chưa hẹn', cssColor: '#868e96', leads: [] },
            };
            for (const ld of leads) {
                if (ld.contract_signed) {
                    groups.signed.leads.push(ld);
                    continue;
                }
                const k = ld.planned_sign_urgency || 'none';
                if (groups[k]) groups[k].leads.push(ld);
                else groups.none.leads.push(ld);
            }
            // Filter empty groups so UI gọn
            return Object.values(groups).filter(g => g.leads.length > 0);
        }

        return null;
    }

    pillTitle(lead) {
        // Pill title (đậm, lớn) — won = ngày ký, khác = tên KH (strip prefix + VINADUY pattern)
        const code = this.selectedStage?.code;
        if (code === 'won') {
            return lead.planned_sign_date ? this.formatSignDate(lead.planned_sign_date) : 'Chưa hẹn';
        }
        // Stage 'new' & KH chưa báo giá → BẮT BUỘC strip pattern VINADUY/team-code
        // và chỉ hiện tên ngắn ('Anh Hải', 'Chị Minh', họ tên đầy đủ).
        // Stage khác hoặc đã có quote → vẫn strip để pill gọn (popup hiện tên đầy đủ).
        return this.shortLeadName(lead);
    }

    /**
     * Chuẩn hoá tên KH cho pill: chỉ giữ "Anh Hải" / "Chị Minh" / tên đầy đủ.
     * Strip:
     *   - Prefix nguồn: (Fanpage), [Pancake], [FB], [TT]...
     *   - Pattern 'VINADUY - <X> - <code>'
     *   - Prefix số-gạch: "21-", "6-", "8-"
     *   - Suffix date pair dính liền: "Phúc12/5" → "Phúc"
     *   - Suffix gạch + code: " - HCM2", " - T5/26"
     *   - Token cuối toàn caps Việt: "HT", "LĐ", "ĐNA", "AG", "HCM", "HCM2", "BN"...
     *   - Token cuối là cặp số: "19/3", "30-12", "1-11", "8/5", "T5/26"
     */
    shortLeadName(lead) {
        let name = (lead.name || '').trim();
        if (!name) return 'KH';
        // 1. Prefix nguồn
        name = name.replace(/^\((Fanpage|Tiktok|Instagram|Pancake)\)\s*/i, '');
        name = name.replace(/^\[(Pancake|FB|TT|IG|Zalo|Hotline|GT)\]\s*/i, '');
        // 2. Pattern VINADUY - <X> - <code> → giữ <X>
        const m = name.match(/^VINADUY\s*[-–—]\s*(.+?)\s*[-–—]\s*[^-–—]+\s*$/i);
        if (m) name = m[1].trim();
        // 3. Prefix số-gạch: "21-Nguyễn..." → "Nguyễn..."
        name = name.replace(/^\d+\s*[-–—]\s*/, '');
        // 4. Date pair dính liền cuối: "Phúc12/5" → "Phúc"
        name = name.replace(/(\D)\d+[-/]\d+\s*$/, '$1');
        // 5. Gạch + code cuối: " - HCM2", " - T5/26"
        name = name.replace(/\s*[-–—]\s*[A-ZĐ][A-ZĐ\d]{0,4}\s*$/, '');
        // 6. Lặp: strip token cuối nếu là caps-code hoặc cặp số
        const UPPER = /^[A-ZĐ][A-ZĐ\d]{1,4}$/;        // 2-5 chars caps Việt (Đ + A-Z + số)
        const NUM_PAIR = /^T?\d{1,2}[-/]\d{1,4}$/;
        let parts = name.split(/\s+/).filter(Boolean);
        while (parts.length > 1) {
            const last = parts[parts.length - 1];
            if (UPPER.test(last) || NUM_PAIR.test(last)) parts.pop();
            else break;
        }
        return parts.join(' ').trim() || 'KH';
    }

    formatSignDate(s) {
        // Format datetime string → "HH:MM dd/mm/yyyy" cho card title
        if (!s) return "Chưa đặt lịch";
        try {
            const dt = new Date(s.replace(' ', 'T') + 'Z');
            // Convert to local tz
            const d = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000);
            const pad = (n) => String(n).padStart(2, '0');
            return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth()+1)}/${d.getFullYear()}`;
        } catch (_e) {
            return s.slice(0, 16).replace('T', ' ');
        }
    }

    // ========================================================================
    // CHỌN NHIỀU KH → CHUYỂN SANG NV KHÁC (admin / người chia số / giám đốc)
    // ========================================================================
    // Quyền hiển thị nút: manager đang xem dashboard + backend cho phép reassign.
    get canBulkReassign() {
        // Quyền CHIA SỐ (chuột phải chọn KH) = quyền CHUYỂN KH (can_reassign) — giống
        // nút "Chuyển NV" từng lead. Admin + đội "Lọc số" + vị trí có quyền chuyển
        // đều chia được, KHÔNG bắt buộc là quản lý (fix 2026-10-07: trưởng nhóm /
        // Lọc số như Quỳnh Anh có can_reassign nhưng is_manager=False bị chặn nhầm).
        // Dùng được cả khi đang xem chế độ "Nhân viên" (user 2026-12-23).
        return !!this.state.can_reassign;
    }
    // Click TRÁI 1 pill KH → mở thẻ. Chọn để chia số dùng KÉO CHUỘT PHẢI (_dragSel).
    onPillClick(leadId) {
        this.openLead(leadId);
    }
    // Hover pill: hiện tooltip qua 1 ô DÙNG CHUNG cấp trang, điều khiển TRỰC TIẾP
    // bằng DOM (KHÔNG đổi state OWL) → dashboard KHÔNG vẽ lại → hover cực nhẹ. Delay
    // 90ms để rê chuột lướt qua nhiều pill không bật liên tục.
    onPillEnter(lead, ev) {
        const el = ev && ev.currentTarget;
        if (this._pillHoverTimer) clearTimeout(this._pillHoverTimer);
        this._pillHoverTimer = setTimeout(() => {
            this._pillHoverTimer = null;
            this._showPillTip(lead, el);
        }, 90);
    }
    onPillLeave() {
        if (this._pillHoverTimer) { clearTimeout(this._pillHoverTimer); this._pillHoverTimer = null; }
        this._hidePillTip();
    }
    _ensurePillTip() {
        if (this._pillTipEl && document.body.contains(this._pillTipEl)) return this._pillTipEl;
        const d = document.createElement("div");
        d.className = "o_vd_ptip";
        d.style.display = "none";
        document.body.appendChild(d);
        this._pillTipEl = d;
        return d;
    }
    _escHtml(s) {
        return String(s == null ? "" : s).replace(/[&<>"]/g,
            (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    }
    _pillTipHtml(lead) {
        const e = (s) => this._escHtml(s);
        if (this.isUncalledStale(lead)) {
            return `<div class="o_vd_ptip_big">${this.uncalledDaysLabel(lead)} NGÀY RỒI CHƯA GỌI</div>`;
        }
        const isNew = this.selectedStage && this.selectedStage.code === "new";
        const cs = lead.call_stats || {};
        // Số ngày từ ngày tạo → hôm nay (create_calendar_days = số ngày lịch đã qua).
        const createdDays = (lead.create_calendar_days != null ? lead.create_calendar_days
            : (lead.create_days != null ? lead.create_days : 0));
        if (isNew) {
            const p = [];
            // 1) DÒNG THỐNG KÊ CUỘC GỌI (dòng cuối cũ — GIỮ).
            if ((cs.total || 0) > 0) {
                let line = `📊 ${cs.total} cuộc · ${cs.distinct_days || 0} ngày`;
                if (cs.answered > 0) line += ` · 🟢 ${cs.answered} nghe`;
                p.push(`<div class="o_vd_ptip_row">${line}</div>`);
            } else {
                p.push(`<div class="o_vd_ptip_row">📊 Chưa gọi cuộc nào</div>`);
            }
            // 2) SỐ NGÀY TỪ LÚC TẠO ĐẾN HÔM NAY.
            p.push(`<div class="o_vd_ptip_row">📅 Khách đã tạo <b>${createdDays}</b> ngày</div>`);
            // 3) TỶ LỆ GỌI THÀNH CÔNG (nghe máy) = answered / tổng cuộc.
            const rate = (cs.total || 0) > 0 ? Math.round((cs.answered || 0) / cs.total * 100) : 0;
            p.push(`<div class="o_vd_ptip_row">✅ Tỷ lệ nghe máy: <b>${rate}%</b> (${cs.answered || 0}/${cs.total || 0})</div>`);
            return p.join("");
        }
        // Stage khác (won...) — giữ Tên / SĐT / NV + thông tin ký HĐ.
        const p = [];
        p.push(`<div class="o_vd_ptip_row"><b>👤</b> ${e(lead.name)}</div>`);
        p.push(`<div class="o_vd_ptip_row"><b>📞</b> ${e(lead.phone || "—")}</div>`);
        if (this.state.is_manager && lead.user_name) {
            p.push(`<div class="o_vd_ptip_row"><b>👔</b> ${e(lead.user_name)}</div>`);
        }
        if (this.selectedStage && this.selectedStage.code === "won") {
            if (lead.planned_sign_location) p.push(`<div class="o_vd_ptip_row"><b>📍</b> ${e(lead.planned_sign_location)}</div>`);
            if (lead.quote_price) p.push(`<div class="o_vd_ptip_row"><b>💰</b> ${e(this.formatVnd(lead.quote_price))}đ</div>`);
        }
        return p.join("");
    }
    _showPillTip(lead, el) {
        if (!lead || !el || !document.body.contains(el)) return;
        const d = this._ensurePillTip();
        d.innerHTML = this._pillTipHtml(lead);
        d.style.display = "block";
        const r = el.getBoundingClientRect();
        const tw = d.offsetWidth, th = d.offsetHeight;
        const vw = window.innerWidth, vh = window.innerHeight;
        let left = r.left + r.width / 2 - tw / 2;
        if (left < 6) left = 6;
        if (left + tw > vw - 6) left = vw - 6 - tw;
        let top = r.bottom + 8;
        if (top + th > vh - 6) top = r.top - th - 8;   // không đủ chỗ dưới → lật lên
        d.style.left = Math.max(6, left) + "px";
        d.style.top = Math.max(6, top) + "px";
    }
    _hidePillTip() {
        if (this._pillTipEl) this._pillTipEl.style.display = "none";
    }
    // ===== BẢNG THÔNG TIN KHÁCH HÀNG dùng CHUNG (append body — hover KHÔNG vẽ lại
    // trang). Thay panel inline o_vd_kh_info_panel ở mỗi dòng THI CÔNG GẤP / XLVĐ. =====
    onNameEnter(lead, ev) {
        const el = ev && ev.currentTarget;
        if (this._khHideTimer) { clearTimeout(this._khHideTimer); this._khHideTimer = null; }
        if (this._khShowTimer) clearTimeout(this._khShowTimer);
        this._khShowTimer = setTimeout(() => { this._khShowTimer = null; this._showKhInfo(lead, el); }, 90);
    }
    onNameLeave() {
        if (this._khShowTimer) { clearTimeout(this._khShowTimer); this._khShowTimer = null; }
        this._khHideTimer = setTimeout(() => { this._khHideTimer = null; this._hideKhInfo(); }, 140);
    }
    _ensureKhInfo() {
        if (this._khInfoEl && document.body.contains(this._khInfoEl)) return this._khInfoEl;
        const d = document.createElement("div");
        d.className = "o_vd_khs";
        d.style.display = "none";
        // Vào bảng → giữ mở (đọc/kéo bảng báo giá); rời bảng → ẩn.
        d.addEventListener("mouseenter", () => { if (this._khHideTimer) { clearTimeout(this._khHideTimer); this._khHideTimer = null; } });
        d.addEventListener("mouseleave", () => this._hideKhInfo());
        document.body.appendChild(d);
        this._khInfoEl = d;
        return d;
    }
    _khInfoHtml(lead) {
        const e = (s) => this._escHtml(s);
        // Chênh lệch báo giá vs tài chính → ĐƯA LÊN TIÊU ĐỀ (user 2026-08-08).
        let diffBadge = "";
        if (lead.quote_vs_budget_diff_fmt) {
            const over = lead.quote_over_budget;
            diffBadge = `<span class="o_vd_khs_hdiff ${over ? "o_vd_khs_hover" : "o_vd_khs_hunder"}">`
                + `${over ? "⚠️ VƯỢT tài chính " : "✅ CÒN DƯ "}`
                + `${over ? "+" : "−"}${e(lead.quote_vs_budget_diff_fmt)} đ</span>`;
        }
        let h = "";
        h += `<div class="o_vd_khs_head">`
            + `<span class="o_vd_khs_head_ttl">👤 ${e(lead.name)}</span>${diffBadge}</div>`;
        const bd = String(lead.quote_breakdown_html || "");
        if (bd) {
            h += `<div class="o_vd_khs_breakdown">${bd}</div>`;
        } else {
            h += `<div class="o_vd_khs_nobd">Khách chưa có bảng báo giá chi tiết.</div>`;
        }
        h += `<div class="o_vd_khs_foot">📋 Click vào tên để copy</div>`;
        return h;
    }
    _showKhInfo(lead, el) {
        if (!lead || !el || !document.body.contains(el)) return;
        const d = this._ensureKhInfo();
        d.innerHTML = this._khInfoHtml(lead);
        d.style.display = "block";
        const r = el.getBoundingClientRect();
        // Bảng scale(0.7) → kích thước THẬT (nhìn thấy) = offset × 0.7. Dùng cỡ này
        // để canh viewport cho đúng.
        const tw = d.offsetWidth * 0.7, th = d.offsetHeight * 0.7;
        const vw = window.innerWidth, vh = window.innerHeight;
        let left = r.left;
        if (left + tw > vw - 8) left = vw - 8 - tw;
        if (left < 8) left = 8;
        let top = r.bottom + 6;
        if (top + th > vh - 8) top = r.top - th - 6;   // không đủ chỗ dưới → lật lên
        d.style.left = Math.max(8, left) + "px";
        d.style.top = Math.max(8, top) + "px";
    }
    _hideKhInfo() {
        if (this._khInfoEl) this._khInfoEl.style.display = "none";
    }
    // 6 ô icon phải: hover = popup dùng chung (DOM thuần cấp body, nút bấm qua
    // event-delegation); BẤM ô = bảng đủ danh sách giữa màn hình (openTileModal).
    // Popup đang mở thì lướt chuột qua ô khác KHÔNG đổi (chỉ đổi khi chuột ĐỨNG YÊN
    // trên ô đó TILE_REST_MS) và chỉ ẩn khi rời cả cột lẫn popup → kéo chuột dọc cột
    // xuống nút "Xem thêm" ở đáy popup không bị mất popup (user 24/12/2026).
    onTileEnter(key, ev) {
        this._clearTileTimers();
        const open = this._tilePopEl && this._tilePopEl.style.display !== "none";
        if (open && this._tilePopKey === key) return;
        this._tileNext = [key, ev.currentTarget, open ? TILE_REST_MS : 70];
        this._armTileShow();
    }
    onTileMove() {
        if (this._tileShowTimer && this._tileNext[2] === TILE_REST_MS) this._armTileShow();
    }
    _armTileShow() {
        clearTimeout(this._tileShowTimer);
        const [key, el, ms] = this._tileNext;
        this._tileShowTimer = setTimeout(() => this._showTilePop(key, el), ms);
    }
    onTileLeave() {
        if (this._tileShowTimer) { clearTimeout(this._tileShowTimer); this._tileShowTimer = null; }
    }
    onTilePanelEnter() {
        if (this._tileHideTimer) { clearTimeout(this._tileHideTimer); this._tileHideTimer = null; }
    }
    onTilePanelLeave() {
        this.onTileLeave();
        this._hideTilePopSoon();
    }
    _clearTileTimers() {
        if (this._tileShowTimer) { clearTimeout(this._tileShowTimer); this._tileShowTimer = null; }
        if (this._tileHideTimer) { clearTimeout(this._tileHideTimer); this._tileHideTimer = null; }
    }
    // KH HỦY mở bằng CLICK-ghim: bấm ô mở/đóng; bấm ra ngoài đóng (xử lý ở
    // _onDocClickPin gắn lúc onMounted).
    togglePinTile(key) {
        this._hideTilePop();
        const open = this.state.pinnedTile !== key;
        this.state.pinnedTile = open ? key : "";
        if (open) {
            // Định vị popover SAU khi render (giống onTrashPopoverMove — có xử lý
            // zoom:0.7 — nhưng neo theo Ô thay vì con trỏ).
            requestAnimationFrame(() => this._positionPinnedPopover());
        }
    }
    _positionPinnedPopover() {
        const box = document.querySelector(".o_vd_tile_pinned");
        if (!box) return;
        const pop = box.querySelector(".o_vd_trash_popover");
        if (!pop) return;
        const rect = box.getBoundingClientRect();
        const z = box.offsetWidth ? (rect.width / box.offsetWidth) : 1;
        const edge = 10;
        const vw = window.innerWidth / z, vh = window.innerHeight / z;
        const pw = pop.offsetWidth || 560, ph = pop.offsetHeight || 320;
        const bx = rect.left / z, by = rect.top / z, bw = rect.width / z;
        let x = bx - pw - 10;                       // bên TRÁI ô (panel ở mép phải)
        if (x < edge) x = bx + bw + 10;             // không đủ → bên phải
        if (x + pw > vw - edge) x = Math.max(edge, vw - pw - edge);
        let y = by;
        if (y + ph > vh - edge) y = vh - ph - edge; // tràn dưới → đẩy lên
        if (y < edge) y = edge;
        pop.style.position = "fixed";
        pop.style.left = x + "px";
        pop.style.top = y + "px";
        pop.style.right = "auto";
        pop.style.bottom = "auto";
        pop.style.margin = "0";
        pop.style.transform = "none";
    }
    noop() {}
    // ===== Ô DÙNG CHUNG cho popover ô icon (hover KHÔNG vẽ lại trang) =====
    _ensureTilePop() {
        if (this._tilePopEl && document.body.contains(this._tilePopEl)) return this._tilePopEl;
        const d = document.createElement("div");
        d.className = "o_vd_tilepop";
        d.style.display = "none";
        // Giữ mở khi chuột di vào popover (để bấm nút); rời popover → ẩn.
        d.addEventListener("mouseenter", () => {
            if (this._tileHideTimer) { clearTimeout(this._tileHideTimer); this._tileHideTimer = null; }
        });
        d.addEventListener("mouseleave", () => this._hideTilePopSoon());
        // EVENT DELEGATION: nút/hàng bên trong vẫn bấm được dù popover là DOM thuần.
        d.addEventListener("click", (ev) => this._onTileClick(ev));
        document.body.appendChild(d);
        this._tilePopEl = d;
        return d;
    }
    // Nút / hàng trong popup ô phải và bảng "Xem thêm" (cùng event delegation).
    _onTileClick(ev) {
        const t = ev.target.closest("[data-act]");
        if (!t) return;
        const act = t.getAttribute("data-act");
        if (act === "close") return this._closeTileModal();
        if (act === "more") return this.openTileModal(t.getAttribute("data-key"));
        const id = parseInt(t.getAttribute("data-id"), 10);
        if (!id) return;
        if (act === "call") { ev.stopPropagation(); this.callLeadDirect(ev, id); }
        else if (act === "contacted") {
            ev.stopPropagation();
            this.markContactedQuotedLost(ev, id).then(() => this._refreshTileModal());
        }
        else if (act === "open") { this._hideTilePop(); this._closeTileModal(); this.openLead(id); }
    }
    // Popup ô phải (thiết kế lại 2026-12-23): khung trắng; đầu = vòng icon màu của ô +
    // tên in hoa + mô tả + số; mỗi KH 1 dòng: số thứ tự · tên / SĐT · trạng thái · nút.
    // Khoá ov_* = danh sách trang Tổng quan admin (cột phải = NV phụ trách, không nút Gọi).
    _tileCfg(key) {
        const ov = this.state.ov, td = (ov && ov.todo) || {};
        const c = {
            appointment: ["fa-calendar-check-o", "Đã hẹn gặp", "Đã báo giá · đã hẹn lịch đi gặp khách", this.leadsAppointment],
            planned_sign: ["fa-pencil-square-o", "Gửi hợp đồng", "Đã đặt lịch ký HĐ · chưa ký xong", this.leadsPlannedSign],
            contract: ["fa-trophy", "Đã chốt (ký HĐ)", "Khách đã ký được hợp đồng", this.leadsContractSigned],
            reference: ["fa-eye", "Tham khảo", "Chưa báo giá · đang nuôi dưỡng", this.leadsReference],
            notcalled: ["fa-phone", "Chưa gọi được", "Gọi nhiều lần, nhiều ngày chưa ai nghe máy", this.leadsNotCalled],
            quoted_lost: ["fa-comment-o", "Báo giá mất liên lạc", "Đã báo giá rồi không liên lạc được", this.leadsQuotedLost],
            ov_quote48: ["fa-phone", "Báo giá chưa gọi lại > 48h", "Đã báo giá từ 48 giờ trước · chưa gọi lại khách", td.quote48, td.quote48_n],
            ov_not_called: ["fa-clock-o", "Khách chưa gọi", "Khách mới nhận · chưa có cuộc gọi nào", td.not_called, td.not_called_n],
            ov_survey: ["fa-calendar", "Lịch khảo sát hôm nay", "Khách hẹn gặp / khảo sát hôm nay", td.survey_today, td.survey_today_n],
            ov_no_survey: ["fa-crosshairs", "Báo giá chưa khảo sát", "Khách nhận trong tháng · đã báo giá · chưa hẹn gặp", td.no_survey, ov && ov.funnel.no_survey],
            ov_todo: ["fa-list-ul", "Cần xử lý hôm nay", "Báo giá chưa gọi lại > 48h · khách chưa gọi · khảo sát hôm nay", this.ovTodoAll,
                (td.quote48_n || 0) + (td.not_called_n || 0) + (td.survey_today_n || 0)],
        }[key];
        return c && { icon: c[0], title: c[1], hint: c[2], list: c[3] || [], total: c[4] };
    }
    _tileStatus(key, ld) {
        const chip = (txt, hot) => '<span class="o_vd_tilepop_st' + (hot ? " o_hot" : "") + '">' + txt + "</span>";
        if (key.startsWith("ov_")) {
            return (ld.grp ? chip(ld.grp, true) : "") + chip(this._escHtml(ld.nv || "Chưa giao"));
        }
        if (key === "notcalled") {
            const cs = ld.call_stats || {};
            return chip((cs.total || 0) + " cuộc · " + (cs.distinct_days || 0) + " ngày");
        }
        if (key === "reference") {
            if (ld.no_quote_callback_due) return chip("Gọi lại hôm nay", true);
            if (ld.no_quote_callback_days != null) return chip("Còn " + ld.no_quote_callback_days + " ngày gọi lại");
        }
        if (key === "quoted_lost" && ld.quote_days != null) return chip(ld.quote_days + " ngày từ báo giá");
        return "";
    }
    _tileHeadHtml(key, cfg, extra = "") {
        return '<div class="o_vd_tilepop_head">'
            + '<span class="o_vd_tilepop_ico' + (key === "notcalled" || key === "quoted_lost" ? " o_off" : "")
            + '"><i class="fa ' + cfg.icon + '"></i></span>'
            + '<span class="o_vd_tilepop_tt"><b>' + cfg.title + "</b><small>" + cfg.hint + "</small></span>"
            + '<span class="o_vd_tilepop_cnt">' + (cfg.total || cfg.list.length) + "</span>" + extra + "</div>";
    }
    _tileBtnsHtml(key, ld) {
        if (key.startsWith("ov_")) return "";
        return (key === "quoted_lost"
            ? '<button class="o_vd_tilepop_btn o_vd_tilepop_btn_ok" data-act="contacted" data-id="' + ld.id
              + '" title="Đã liên lạc được — đưa KH ra khỏi ô này"><i class="fa fa-check"></i>Đã LL</button>' : "")
            + (ld.phone ? '<button class="o_vd_tilepop_btn" data-act="call" data-id="' + ld.id
              + '" title="Gọi khách"><i class="fa fa-phone"></i>Gọi</button>' : "");
    }
    _tileEmptyHtml() {
        return '<div class="o_vd_tilepop_empty"><i class="fa fa-check-circle"></i> Không có khách nào</div>';
    }
    // Popup hover: tối đa TILE_POP_MAX dòng; nhiều hơn → nút "Xem thêm" (user 24/12/2026).
    _tilePopHtml(key) {
        const cfg = this._tileCfg(key);
        if (!cfg) return "";
        const e = (s) => this._escHtml(s);
        const rows = cfg.list.slice(0, TILE_POP_MAX).map((ld, i) => '<div class="o_vd_tilepop_row" data-act="open" data-id="' + ld.id + '">'
            + '<span class="o_vd_tilepop_no">' + (i + 1) + "</span>"
            + '<span class="o_vd_tilepop_main"><span class="o_vd_tilepop_nm">' + e(ld.name) + "</span>"
            + '<span class="o_vd_tilepop_sub"><i class="fa fa-phone"></i>' + e(ld.phone || "—") + this._tileStatus(key, ld) + "</span></span>"
            + this._tileBtnsHtml(key, ld) + "</div>").join("");
        const more = cfg.list.length - TILE_POP_MAX;
        return this._tileHeadHtml(key, cfg)
            + (cfg.list.length ? '<div class="o_vd_tilepop_body">' + rows + "</div>" : this._tileEmptyHtml())
            + (more > 0 ? '<button class="o_vd_tilepop_more" data-act="more" data-key="' + key + '">Xem thêm '
                + more + ' khách<i class="fa fa-expand"></i></button>' : "");
    }
    // Bảng ĐỦ danh sách GIỮA MÀN HÌNH (bấm "Xem thêm"): # · Khách hàng · SĐT · Trạng thái · nút.
    _tileModalHtml(key) {
        const cfg = this._tileCfg(key);
        if (!cfg) return "";
        const e = (s) => this._escHtml(s);
        const rows = cfg.list.map((ld, i) => '<tr data-act="open" data-id="' + ld.id + '">'
            + '<td><span class="o_vd_tilepop_no">' + (i + 1) + "</span></td>"
            + '<td class="o_vd_tm_nm">' + e(ld.name) + "</td>"
            + '<td class="o_vd_tm_ph">' + e(ld.phone || "—") + "</td>"
            + "<td>" + this._tileStatus(key, ld) + "</td>"
            + '<td class="o_vd_tm_act">' + this._tileBtnsHtml(key, ld) + "</td></tr>").join("");
        return '<div class="o_vd_tilemodal_box o_vd_tilepop_' + key + '">'
            + this._tileHeadHtml(key, cfg, '<button class="o_vd_tm_x" data-act="close" title="Đóng (Esc)"><i class="fa fa-times"></i></button>')
            + (cfg.list.length
                ? '<div class="o_vd_tilepop_body"><table class="o_vd_tm_tbl"><thead><tr><th>#</th><th>Khách hàng</th>'
                  + "<th>SĐT</th><th>" + (key.startsWith("ov_") ? "Nhân viên" : "Trạng thái") + "</th><th></th></tr></thead><tbody>"
                  + rows + "</tbody></table></div>"
                : this._tileEmptyHtml())
            + "</div>";
    }
    openTileModal(key) {
        this._hideTilePop();
        let m = this._tileModalEl;
        if (!m || !document.body.contains(m)) {
            m = document.createElement("div");
            m.className = "o_vd_tilemodal";
            // bấm nền tối = đóng; bấm trong bảng = như popup
            m.addEventListener("click", (ev) => (ev.target === m ? this._closeTileModal() : this._onTileClick(ev)));
            document.body.appendChild(m);
            this._tileModalEl = m;
        }
        this._tileModalKey = key;
        m.innerHTML = this._tileModalHtml(key);
        m.style.display = "flex";
        if (!this._tileModalEsc) {
            this._tileModalEsc = (ev) => ev.key === "Escape" && this._closeTileModal();
            window.addEventListener("keydown", this._tileModalEsc);
        }
    }
    _refreshTileModal() {
        if (this._tileModalKey) this._tileModalEl.innerHTML = this._tileModalHtml(this._tileModalKey);
    }
    _closeTileModal() {
        if (this._tileModalEl) this._tileModalEl.style.display = "none";
        this._tileModalKey = "";
        if (this._tileModalEsc) {
            window.removeEventListener("keydown", this._tileModalEsc);
            this._tileModalEsc = null;
        }
    }
    _showTilePop(key, tileEl) {
        this._tileShowTimer = null;
        if (!tileEl || !document.body.contains(tileEl)) return;
        const html = this._tilePopHtml(key);
        if (!html) return;
        const d = this._ensureTilePop();
        d.className = "o_vd_tilepop o_vd_tilepop_" + key;
        d.innerHTML = html;
        this._tilePopKey = key;
        d.style.display = "flex";
        // Cho popover cao gần HẾT màn hình → danh sách dài hiện nhiều + body tự
        // cuộn (o_vd_tilepop_body: overflow-y auto). Đè max-height 78vh của CSS.
        const vh = window.innerHeight;
        d.style.maxHeight = (vh - 16) + "px";
        // Neo BÊN TRÁI ô (panel nằm mép phải màn hình).
        const r = tileEl.getBoundingClientRect();
        const tw = d.offsetWidth, th = d.offsetHeight;
        let left = r.left - tw - 10;
        if (left < 6) left = 6;
        let top = r.top;
        if (top + th > vh - 8) top = vh - 8 - th;   // tràn đáy → đẩy lên
        if (top < 8) top = 8;
        d.style.left = Math.max(6, left) + "px";
        d.style.top = top + "px";
    }
    _hideTilePopSoon() {
        if (this._tileHideTimer) clearTimeout(this._tileHideTimer);
        this._tileHideTimer = setTimeout(() => this._hideTilePop(), 200);
    }
    _hideTilePop() {
        this._clearTileTimers();
        this._tilePopKey = "";
        if (this._tilePopEl) this._tilePopEl.style.display = "none";
    }
    isLeadSelected(leadId) {
        return !!this.state.selectedLeadIds[leadId];
    }
    clearSelection() {
        this.state.selectedLeadIds = {};
        this.state.dselPick = {};
        this.state.dselSearch = "";
    }
    // ===== CHUỘT PHẢI CHỌN KH (bôi xanh) → CHIA SỐ (thanh nổi, user 2026-12-23) =====
    // Bấm chuột phải lên thẻ CHƯA chọn → chọn (kéo tiếp = chọn thêm); lên thẻ ĐÃ chọn
    // → bỏ chọn (kéo tiếp = bỏ thêm).
    _dragSelStart(ev) {
        if (ev.button !== 2 || !this.canBulkReassign) return;
        const card = ev.target.closest('[data-vd-lead-id]');
        if (!card) return;
        ev.preventDefault();
        this._dragSelAdd = !this.isLeadSelected(parseInt(card.getAttribute('data-vd-lead-id'), 10));
        this._dragSelActive = true;
        document.body.classList.add('o_vd_dragselecting');
        this._dragSelPaint(card);
    }
    _dragSelMove(ev) {
        if (!this._dragSelActive) return;
        const el = document.elementFromPoint(ev.clientX, ev.clientY);
        const card = el && el.closest && el.closest('[data-vd-lead-id]');
        if (card) this._dragSelPaint(card);
    }
    _dragSelEnd() {
        if (!this._dragSelActive) return;
        this._dragSelActive = false;
        document.body.classList.remove('o_vd_dragselecting');
    }
    _dragSelPaint(card) {
        const id = parseInt(card.getAttribute('data-vd-lead-id'), 10);
        if (!id || this.isLeadSelected(id) === this._dragSelAdd) return;
        // Gán object mới để OWL reactive bắt được thay đổi.
        const next = Object.assign({}, this.state.selectedLeadIds);
        if (this._dragSelAdd) next[id] = true;
        else delete next[id];
        this.state.selectedLeadIds = next;
        if (this._dragSelAdd) this._loadDselNvs();
    }
    // NV nhận số (đang bật nhận) cho thanh chia — nạp 1 lần khi chọn KH đầu tiên.
    _loadDselNvs() {
        if (this._dselNvsReq) return;
        this._dselNvsReq = this.orm.call("crm.lead", "vd_quickadd_meta", []).then((m) => {
            this.state.dselNvs = ((m && m.nvs) || []).filter((n) => n.on).map((n) => ({
                id: n.id, name: n.name, team: n.team,
                short: String(n.name || "").replace(/^[A-ZĐ]+\d*\s*[-–—]\s*/, ""),
            }));
        }).catch(() => {
            this._dselNvsReq = null;
            this.notification.add("Không tải được danh sách nhân viên.", { type: "danger" });
        });
    }
    get dselNvList() {
        const q = (this.state.dselSearch || "").toLowerCase().trim();
        return this.state.dselNvs.filter((n) => !q || n.name.toLowerCase().includes(q));
    }
    get dselPickedNvs() {
        return this.state.dselNvs.filter((n) => this.state.dselPick[n.id]);
    }
    get dselGoLabel() {
        const n = this.selectedCount;
        const p = this.dselPickedNvs;
        if (!p.length) return "Chia đều";
        if (p.length === 1) return `Chia cho ${p[0].short.split(" ").pop()}`;
        return `Chia đều ${p.length} NV`;
    }
    toggleDselNv(id) {
        this.state.dselPick = { ...this.state.dselPick, [id]: !this.state.dselPick[id] };
    }
    async submitDsel() {
        const ids = this.selectedLeadIdList;
        if (!ids.length || this.state.dselBusy) return;
        this.state.dselBusy = true;
        try {
            const r = await this.orm.call("crm.lead", "vd_quickadd_distribute",
                                          [ids, this.dselPickedNvs.map((n) => n.id)]);
            this.notification.add(`✅ Đã chia ${r.moved} khách` + (r.detail ? ` → ${r.detail}` : ""),
                                  { type: "success" });
            this.clearSelection();
            this.loadDashboard();
        } catch (e) {
            this.notification.add((e.data && e.data.message) || e.message || "Chia số lỗi.",
                                  { type: "danger" });
        } finally {
            this.state.dselBusy = false;
        }
    }
    // ===== BẢNG KHÁCH MỚI — thu gọn ĐÚNG 10 dòng + nút mở rộng =====
    // Đếm SỐ DÒNG pill thực tế qua offsetTop (pill cùng dòng có cùng top).
    // Chỉ hiện nút "Mở rộng" khi > 10 dòng; cắt chính xác sau dòng thứ 10.
    _measureNewPills() {
        const el = this.newPillsRef.el;
        if (!el) {
            if (this.state.newPillsOverflow) this.state.newPillsOverflow = false;
            return;
        }
        // CHẶN ÉP-LAYOUT THỪA: đọc offsetTop/scrollHeight = ép browser layout ĐỒNG
        // BỘ. Hàm này chạy trong onPatched = MỖI lần render (bấm kebab, mở KH, poll,
        // chọn KH...) dù danh sách pill KHÔNG đổi → thrash layout, làm mọi thao tác
        // "đơ". Chỉ đo lại khi số pill / mở-rộng / stage ĐỔI (chỉ đếm phần tử — KHÔNG
        // ép layout).
        // Đếm dòng qua tiêu đề vùng + từng thẻ (thẻ nằm trong khung màu của vùng).
        const items = el.querySelectorAll(".o_vd_pill_zone_head, .o_vd_pill_zone_pills > *");
        const sig = items.length + '|' +
            (this.state.newTableExpanded ? 1 : 0) + '|' +
            (this.state.selectedStageId || 0);
        if (sig === this._measSig) return;
        this._measSig = sig;
        const rowTops = [];
        for (const p of items) {
            const t = p.offsetTop;
            if (rowTops.every(x => Math.abs(x - t) > 4)) rowTops.push(t);
        }
        rowTops.sort((a, b) => a - b);
        const over = rowTops.length > 10;   // chỉ "tràn" khi QUÁ 10 dòng
        if (over !== this.state.newPillsOverflow) {
            this.state.newPillsOverflow = over;
        }
        // Điều khiển max-height bằng inline (chính xác theo dòng), KHÔNG dựa CSS:
        //  - thu gọn + tràn → cắt tại đầu dòng 11 (hiện đúng 10 dòng)
        //  - còn lại → full chiều cao nội dung.
        if (!this.state.newTableExpanded && over) {
            el.style.maxHeight = rowTops[10] + 'px';
        } else {
            el.style.maxHeight = el.scrollHeight + 'px';
        }
    }
    toggleNewTable() {
        this.state.newTableExpanded = !this.state.newTableExpanded;
    }
    toggleQuotedTable() {
        this.state.quotedExpanded = !this.state.quotedExpanded;
    }

    // ===== BÁO GIÁ XONG MẤT TÍCH — chuyển KH thủ công (nút + kéo-thả) =====
    _leadById(leadId) {
        return [...(this.leadsUrgentConstruction || []),
                ...(this.leadsWithProblems || [])].find(l => l.id === leadId);
    }
    async _doMoveToQuotedLost(leadId) {
        try {
            await this.orm.call("crm.lead", "dashboard_move_to_quoted_lost", [leadId]);
            this.notification.add("Đã chuyển KH vào BÁO GIÁ XONG MẤT TÍCH", { type: "success" });
            await this.selectStage(this.state.selectedStageId);
        } catch (e) {
            this.notification.add("Không chuyển được KH này", { type: "danger" });
        }
    }
    // Nút "Đã liên lạc được" trong box → LÔI KH ra khỏi BÁO GIÁ XONG MẤT TÍCH,
    // trả về luồng 2 bảng bình thường.
    async markContactedQuotedLost(ev, leadId) {
        if (ev) { ev.stopPropagation(); }
        try {
            await this.orm.call("crm.lead", "dashboard_unmark_quoted_lost", [leadId]);
            this.notification.add("Đã lôi KH ra khỏi Báo giá xong mất tích", { type: "success" });
            await this.selectStage(this.state.selectedStageId);
        } catch (e) {
            this.notification.add("Không thao tác được", { type: "danger" });
        }
    }

    get selectedLeadIdList() {
        return Object.keys(this.state.selectedLeadIds)
            .filter((k) => this.state.selectedLeadIds[k])
            .map((k) => parseInt(k, 10));
    }
    get selectedCount() {
        return this.selectedLeadIdList.length;
    }

    // ========================================================================
    // KHOÁ "CHỐT BÁO GIÁ" — ép NV chốt khi có > 3 KH đã báo giá mà chưa CHỐT
    // ========================================================================
    // KH đã có báo giá chi tiết (intake_complete) nhưng CHƯA CHỐT (intake_locked
    // = false) → pill xanh lá + 💰.
    get quoteUnchotLeads() {
        return (this.leadsNoProblems || []).filter(
            l => l.intake_complete && !l.intake_locked && !l.quote_cancelled);
    }
    // Khoá khi xem 1 NV cụ thể có > 3 KH báo giá chưa chốt (user spec 2026-06-05:
    // ADMIN cũng THẤY ổ khoá + chịu khoá; KHÔNG có nút gỡ — chỉ CHỐT BÁO GIÁ
    // để bớt khách xuống <= 3 mới tự gỡ). Màn "Tất cả NV" (selected=0) không khoá.
    get quoteChotLockActive() {
        // Admin có thể MIỄN khoá riêng 1 NV (vd_quote_chot_lock_exempt).
        return !!(this.state.selected_user_id
            && !this.state.quote_chot_lock_exempt
            && this.quoteUnchotLeads.length > 3);
    }
    // Chỉ các KH báo giá chưa chốt mới được phép mở khi đang khoá.
    get quoteChotAllowedIds() {
        return new Set(this.quoteUnchotLeads.map(l => l.id));
    }
    // ===== KHOÁ "KẾT BẠN ZALO" (user spec 2026-06-09) =====
    // > 10 KH CHƯA KẾT BẠN ZALO (must_zalo = đã gọi nhiều lần không nghe) → khoá
    // cả bảng KHÁCH MỚI, CHỈ cho mở các KH chưa kết bạn để ép NV kết bạn + tư vấn
    // Zalo. Khi còn ≤ 10 thì tự gỡ. Chỉ khi xem 1 NV cụ thể.
    get zaloUnfriendedLeads() {
        return (this.leadsNoProblems || []).filter(l => l.must_zalo);
    }
    get zaloFriendLockActive() {
        // Công tắc cấu hình (user spec 2026-06-10): khoá cứng "chưa nhắn Zalo"
        // hay gây phản tác dụng (backlog lớn → khoá sạch) → mặc định TẮT, giữ pill
        // đỏ hướng dẫn thôi. Bật lại qua System Parameter zalo_lock_enabled=1.
        return !!(this.state.zalo_lock_enabled
            && this.state.selected_user_id
            && this.zaloUnfriendedLeads.length > 10);
    }
    get zaloFriendAllowedIds() {
        return new Set(this.zaloUnfriendedLeads.map(l => l.id));
    }
    // Set id các KH thuộc BẢNG KHÁCH MỚI (để khoá chỉ áp đúng bảng này).
    get _newTableLeadIds() {
        return new Set((this.leadsNoProblems || []).map(l => l.id));
    }
    // KH bị NHẮC (chưa gọi đủ) — vẫn được mở khi khoá "chưa gọi đủ" để NV gọi.
    get callWatchAllowedIds() {
        return new Set(this.state.call_watch?.allowed_ids || []);
    }
    // KH CẦN GỌI hôm nay (chưa gọi đủ) — để TÔ SÁNG việc cần làm (user spec
    // 2026-06-11). Tập này CO LẠI khi NV gọi → gọi xong là tắt tô sáng (KHÔNG
    // khoá khách đó). Gọi hết là khoá tự gỡ.
    get callWatchUncalledIds() {
        return new Set((this.state.call_watch?.uncalled_leads || []).map((l) => l.id));
    }
    // True nếu lead đang bị khoá mở (làm mờ pill + chặn click). CẢ 3 khoá Khách
    // mới CHỈ áp cho lead THUỘC bảng Khách mới — KHÔNG lan sang Thi công gấp /
    // Xử lý vấn đề (user spec 2026-06-10). Mỗi khoá chừa loại KH cần xử lý:
    //   - chưa gọi đủ → chừa KH bị nhắc (gọi để gỡ)
    //   - chốt báo giá → chừa KH đã báo giá (chốt để gỡ)
    //   - nhắn Zalo → chừa KH chưa nhắn (nhắn để gỡ)
    isLeadLocked(leadId) {
        if (!this._newTableLeadIds.has(leadId)) return false;
        // User spec 2026-06-12: BỎ khoá "chưa gọi đủ" — 3 vùng + badge ⏰ đã thay
        // vai trò nhắc, không làm mờ/chặn nữa. CHỈ giữ khoá chốt báo giá (+ Zalo).
        if (this.quoteChotLockActive && !this.quoteChotAllowedIds.has(leadId)) return true;
        if (this.zaloFriendLockActive && !this.zaloFriendAllowedIds.has(leadId)) return true;
        return false;
    }
    // KHOÁ TOÀN BỘ (user spec 2026-06-12): NV tồn > ngưỡng KH mới CHƯA GỌI →
    // khoá MỌI bảng, chỉ cho mở chính các KH mới chưa gọi (vùng CHƯA GỌI) để ép
    // gọi. Admin xem NV đó cũng thấy khoá. Gọi cho ≤ ngưỡng → tự mở.
    get uncalledNewLockActive() {
        return false;
    }
    // KH "mới chưa gọi" = đang ở bảng KHÁCH MỚI và chưa có cuộc gọi nào (total=0).
    _isUncalledNewLead(leadId) {
        if (this.selectedStage?.code !== "new") return false;
        const lead = (this.state.leads || []).find((l) => l.id === leadId);
        return !!lead && (((lead.call_stats || {}).total || 0) === 0);
    }

    openLead(leadId) {
        // KHOÁ TOÀN BỘ — chặn mở MỌI KH trừ KH mới chưa gọi (vùng CHƯA GỌI).
        // FIX (user spec 2026-07-15): khi KHOÁ TOÀN BỘ + KHOÁ CHỐT BÁO GIÁ cùng
        // bật, 4 KH 💰 chưa chốt (ĐÃ gọi rồi nên KHÔNG thuộc vùng CHƯA GỌI) bị
        // KHOÁ TOÀN BỘ chặn → NV không vào chốt được để gỡ khoá kia = DEADLOCK.
        // Cho KHOÁ TOÀN BỘ chừa LỐI THOÁT của khoá khác: vẫn mở KH cần CHỐT báo
        // giá / cần NHẮN Zalo (các KH này không tính vào số "chưa gọi" nên không
        // phá mục đích khoá).
        const isOtherLockEscape =
            (this.quoteChotLockActive && this.quoteChotAllowedIds.has(leadId))
            || (this.zaloFriendLockActive && this.zaloFriendAllowedIds.has(leadId));
        if (this.uncalledNewLockActive && !this._isUncalledNewLead(leadId)
                && !isOtherLockEscape) {
            const u = this.state.uncalled_new_lock;
            this.notification.add(
                "🔒 KHOÁ TOÀN BỘ: còn " + (u.count || 0) + " khách MỚI CHƯA GỌI "
                + "(cần ≤ " + (u.threshold || 0) + "). Vào bảng KHÁCH MỚI → mở các "
                + "khách ở vùng CHƯA GỌI và GỌI cho đủ — gọi bớt xuống là TỰ MỞ.",
                { type: "warning", title: "Khoá toàn bộ — khách mới chưa gọi quá nhiều" },
            );
            return;
        }
        // KHOÁ "KẾT BẠN ZALO" (user spec 2026-06-09): > 10 KH chưa kết bạn Zalo
        // → chỉ cho mở các KH CHƯA KẾT BẠN (viền đỏ) để ép NV kết bạn + tư vấn Zalo.
        // CHỈ áp cho lead thuộc bảng Khách mới (user spec 2026-06-10).
        if (this.zaloFriendLockActive && this._newTableLeadIds.has(leadId)
                && !this.zaloFriendAllowedIds.has(leadId)) {
            this.notification.add(
                "🔒 Bạn có HƠN 10 khách CHƯA NHẮN ZALO. Hãy mở từng khách VIỀN ĐỎ "
                + "→ NHẮN tin Zalo (kết bạn khi khách trả lời). Khi còn ≤ 10 khách "
                + "chưa nhắn, các khách khác sẽ mở lại bình thường.",
                { type: "warning", title: "Khoá — chưa NHẮN ZALO" },
            );
            return;
        }
        // KHOÁ "CHỐT BÁO GIÁ" (user spec 2026-06-03): > 3 KH báo giá chưa CHỐT
        // → chỉ cho mở các KH báo giá (để vào CHỐT), khoá mở mọi KH khác.
        // CHỈ áp cho lead thuộc bảng Khách mới (user spec 2026-06-10).
        if (this.quoteChotLockActive && this._newTableLeadIds.has(leadId)
                && !this.quoteChotAllowedIds.has(leadId)) {
            this.notification.add(
                "🔒 Bạn có hơn 3 khách đã BÁO GIÁ nhưng CHƯA CHỐT. Hãy mở từng "
                + "khách MÀU XANH LÁ (💰) → bấm "
                + "💾 Lưu ở bảng báo giá (= chốt báo giá). Khi còn ≤ 3 khách chưa chốt, các khách khác "
                + "sẽ mở lại bình thường.",
                { type: "warning", title: "Khoá — chưa CHỐT báo giá" },
            );
            return;
        }
        // KHOÁ "CHƯA GỌI ĐỦ" đã BỎ (user spec 2026-06-12) — không chặn mở KH nữa;
        // 3 vùng + badge ⏰ thay vai trò nhắc. Khoá theo bảng còn lại: TCG/XLVĐ.
        if (this.isTableLockedForSelf('urgent')
                && (this.leadsUrgentConstruction || []).some(l => l.id === leadId)) {
            this.notification.add(
                "🔒 Bảng THI CÔNG GẤP đang bị KHOÁ do quá hạn tìm vấn đề. "
                + "Liên hệ quản lý để được mở khoá.",
                { type: "warning", title: "Khoá bảng Thi công gấp" },
            );
            return;
        }
        if (this.isTableLockedForSelf('xlvd')
                && (this.leadsWithProblems || []).some(l => l.id === leadId)) {
            this.notification.add(
                "🔒 Bảng XỬ LÝ VẤN ĐỀ đang bị KHOÁ do quá hạn tìm vấn đề. "
                + "Liên hệ quản lý để được mở khoá.",
                { type: "warning", title: "Khoá bảng Xử lý vấn đề" },
            );
            return;
        }
        // Mở preview INLINE — render từ data đã cache → 0 RPC, mở instantly.
        let ids;
        if (this.isNewStageSplit) {
            if (this.leadsNoProblems.some(l => l.id === leadId)) {
                ids = this.leadsNoProblems.map(l => l.id);
            } else if (this.leadsQuoted.some(l => l.id === leadId)) {
                // GỘP TCG + XLVD → duyệt ← → trên cả danh sách "ĐÃ BÁO GIÁ"
                ids = this.leadsQuoted.map(l => l.id);
            } else if ((this.state.leadsReferenceAll || []).some(l => l.id === leadId)) {
                ids = this.state.leadsReferenceAll.map(l => l.id);
            } else {
                ids = [leadId];
            }
        } else {
            const list = this.state.leads || [];
            ids = list.length ? list.map(l => l.id) : [leadId];
        }
        const idx = ids.indexOf(leadId);
        this.state.previewLead = {
            open: true,
            ids,
            index: idx >= 0 ? idx : 0,
        };
        this._lockScroll();
    }

    /**
     * Mở preview popup với danh sách KH explicit (dùng cho click icon thùng rác /
     * tham khảo / chưa gọi). Cho phép user ← → duyệt qua tất cả KH trong nhóm.
     */
    // Popover 3 nút (Tham khảo / Chưa gọi được / Hủy) BÁM theo con trỏ chuột
    // (user spec 2026-06-12) — position:fixed theo clientX/Y, kẹp trong màn hình
    // để KHÔNG bị che mép. Khi chuột vào trong popover thì NGỪNG bám để bấm được.
    onTrashPopoverMove(ev) {
        const box = ev.currentTarget;
        const pop = box.querySelector(".o_vd_trash_popover");
        if (!pop) return;
        if (pop.contains(ev.target)) return;   // đang rê trong popover → giữ yên
        // FIX (user spec 2026-06-12): dashboard có zoom:0.7 → position:fixed nằm
        // trong hệ toạ độ ĐÃ ZOOM, còn clientX/Y là toạ độ THẬT của màn hình →
        // popover lệch. Quy đổi: chia cho hệ số zoom (= rect.width / offsetWidth).
        const rect = box.getBoundingClientRect();
        const z = box.offsetWidth ? (rect.width / box.offsetWidth) : 1;
        const pad = 14, edge = 10;
        const cx = ev.clientX / z, cy = ev.clientY / z;          // con trỏ (hệ zoom)
        const vw = window.innerWidth / z, vh = window.innerHeight / z;
        const pw = pop.offsetWidth || 520;
        const ph = pop.offsetHeight || 300;
        let x = cx + pad;
        let y = cy + pad;
        if (x + pw > vw - edge) x = cx - pw - pad;            // lật trái nếu tràn phải
        if (x < edge) x = edge;
        if (y + ph > vh - edge) y = vh - ph - edge;          // đẩy lên nếu tràn dưới
        if (y < edge) y = edge;
        pop.style.position = "fixed";
        pop.style.left = x + "px";
        pop.style.top = y + "px";
        pop.style.right = "auto";
        pop.style.bottom = "auto";
        pop.style.margin = "0";
        pop.style.transform = "none";
    }

    // ===== KHOÁ THEO BẢNG (user spec 2026-06-05) =====
    // which: 'new' (Khách mới ← chưa gọi) | 'urgent' (Thi công gấp) | 'xlvd'
    // (Xử lý vấn đề ← quá hạn tìm vấn đề). isTableLocked = có khoá (hiện icon ổ
    // khoá + chặn). isTableLockedForSelf = khoá VÀ NV đang xem chính mình (chặn
    // bấm; admin xem hộ vẫn mở + có nút gỡ).
    isTableLocked(which) {
        if (which === 'new') return !!this.state.call_watch?.locked;
        if (which === 'urgent') return !!this.state.problem_find?.urgent?.locked;
        if (which === 'xlvd') return !!this.state.problem_find?.xlvd?.locked;
        // Bảng gộp "ĐÃ BÁO GIÁ": khoá nếu 1 trong 2 bảng con bị khoá.
        if (which === 'quoted') return this.isTableLocked('urgent') || this.isTableLocked('xlvd');
        return false;
    }
    isTableLockedForSelf(which) {
        return this.isTableLocked(which)
            && !!this.state.selected_user_id
            && this.state.current_user_id === this.state.selected_user_id;
    }
    // Quản lý đang drill-in 1 NV → được phép bấm nút gỡ khoá.
    get canAdminUnlock() {
        return !!(this.state.is_manager && this.state.selected_user_id);
    }

    // ===== CẢNH BÁO CUỘC GỌI HÔM NAY (user spec 2026-06-05) =====
    // Người gọi nhiều nhất hôm nay (toàn bộ NV) — mốc so sánh.
    get maxCallsToday() {
        let mx = 0;
        for (const grp of (this.state.analytics?.kh_by_team || [])) {
            for (const nv of (grp.nvs || [])) {
                mx = Math.max(mx, nv.calls_today_total || 0);
            }
        }
        return mx;
    }
    // Tỷ lệ % cuộc gọi có nghe máy (dùng cho cả thẻ Hôm nay + Tháng này).
    answeredPct(total, success) {
        const t = total || 0, s = success || 0;
        return t > 0 ? Math.round(s / t * 100) : 0;
    }

    // Màu theo TỈ LỆ nghe máy (user spec 2026-09-05):
    //   < 30% → đỏ | 30-60% → vàng | > 60% → xanh. 0 cuộc = đỏ.
    pctClass(total, success) {
        const t = total || 0;
        if (t === 0) return "o_vd_pct_low";
        const p = this.answeredPct(t, success);
        if (p < 30) return "o_vd_pct_low";
        if (p <= 60) return "o_vd_pct_mid";
        return "o_vd_pct_high";
    }

    // Mô tả NGUYÊN NHÂN khoá (coachmark cạnh ổ khoá). which: new|urgent|xlvd.
    lockReason(which) {
        if (which === 'quoted') {
            // Bảng gộp: ưu tiên lý do của bảng đang bị khoá.
            if (this.isTableLocked('urgent')) return this.lockReason('urgent');
            if (this.isTableLocked('xlvd')) return this.lockReason('xlvd');
            return "";
        }
        if (which === 'new') {
            return this.state.call_watch?.reason
                || "Chưa gọi đủ số ngày yêu cầu cho khách mới.";
        }
        const pf = this.state.problem_find?.[which];
        const name = which === 'urgent' ? 'THI CÔNG GẤP' : 'XỬ LÝ VẤN ĐỀ';
        const pct = pf ? pf.pct : 0;
        const np = pf ? pf.no_problem : 0;
        const tot = pf ? pf.total : 0;
        return `Bảng ${name}: ${np}/${tot} khách (${pct}%) CHƯA có vấn đề — `
            + `quá hạn xử lý nên bị khoá.`;
    }

    // ADMIN gỡ khoá bảng cho NV đang xem. which: 'new' | 'urgent' | 'xlvd'.
    // Cập nhật state tại chỗ để icon ổ khoá tắt ngay không cần F5.
    async adminClearTableLock(which) {
        const uid = this.state.selected_user_id;
        if (!uid) return;
        // Bảng gộp "ĐÃ BÁO GIÁ" → gỡ khoá cả 2 bảng con.
        if (which === 'quoted') {
            await this.adminClearTableLock('urgent');
            await this.adminClearTableLock('xlvd');
            return;
        }
        try {
            if (which === 'new') {
                await this.orm.call("crm.lead", "vd_admin_clear_call_lock", [uid]);
                if (this.state.call_watch) {
                    this.state.call_watch.locked = false;
                    this.state.call_watch.reason = "";
                }
            } else {
                await this.orm.call(
                    "crm.lead", "vd_admin_clear_problem_lock", [uid, which],
                );
                if (this.state.problem_find?.[which]) {
                    this.state.problem_find[which].locked = false;
                }
            }
            this.notification.add("✅ Đã mở khoá bảng cho NV.", { type: "success" });
        } catch (err) {
            this.notification.add("Không mở khoá được (cần quyền quản lý).",
                { type: "danger" });
        }
    }

    // ADMIN gỡ khoá thẻ ngay trên BẢNG TỔNG (chỉ rõ NV qua nv.user_id).
    // which: 'new' | 'urgent' | 'xlvd'. Cập nhật nv tại chỗ để thẻ mở ngay.
    async adminClearTableLockFor(nv, which) {
        if (!nv || !nv.user_id) return;
        try {
            if (which === 'new') {
                await this.orm.call("crm.lead", "vd_admin_clear_call_lock", [nv.user_id]);
                nv.lock_new = false;
            } else {
                await this.orm.call(
                    "crm.lead", "vd_admin_clear_problem_lock", [nv.user_id, which],
                );
                if (which === 'urgent') nv.lock_urgent = false;
                else nv.lock_xlvd = false;
            }
            this.notification.add("✅ Đã mở khoá bảng cho NV.", { type: "success" });
        } catch (err) {
            this.notification.add("Không mở khoá được (cần quyền quản lý).",
                { type: "danger" });
        }
    }

    // Chỉ các nhóm VƯỢT NGƯỠNG (backend tính over=True khi pct > ngưỡng, mặc
    // định 20%). Nhóm =0 hoặc dưới ngưỡng bị ẩn → popover chỉ nêu số gấp.
    reminderOverItems(nv) {
        const items = (nv && nv.reminder_items) || [];
        return items.filter((it) => it && it.over);
    }

    // Hover ô tên NV → mở popover NHẮC NHỞ (fixed, thoát khung cắt). Chỉ mở khi
    // có nhóm vượt ngưỡng để khỏi nhắc vô nghĩa.
    onReminderEnter(ev, nv) {
        if (this._remTimer) {
            clearTimeout(this._remTimer);
            this._remTimer = null;
        }
        if (!this.reminderOverItems(nv).length) {
            this.state.reminderHover = null;
            return;
        }
        // Neo theo MÉP THẺ NV — quy đổi sang local theo zoom trong reminderPopStyle.
        this.state.reminderHover = { nv, rect: this._rowRect(ev) };
    }
    // Đóng có TRỄ để chuột kịp di từ tên NV xuống popover (bấm nút Lần/Gỡ).
    onReminderLeave() {
        if (this._remTimer) {
            clearTimeout(this._remTimer);
        }
        this._remTimer = setTimeout(() => {
            this.state.reminderHover = null;
            this._remTimer = null;
        }, 280);
    }
    // NHẮC NHỞ hiện NGAY VỊ TRÍ CHUỘT (user spec 2026-06-03).
    get reminderPopStyle() {
        const h = this.state.reminderHover;
        if (!h) {
            return "display:none;";
        }
        return this._popAtRect(h.rect, 720);
    }

    // ===== GHI ÂM (hover tên NV) — hiện BÊN TRÁI, nghe + tải ngay =====
    async onRecEnter(ev, nv) {
        if (this._recTimer) {
            clearTimeout(this._recTimer);
            this._recTimer = null;
        }
        this.state.recHover = {
            user_id: nv.user_id,
            name: nv.full_name,
            rect: this._elRect(ev),   // neo theo THẺ "Tháng này" được hover
            loading: true,
            recordings: [],
            stats: {},
            page: 1,
            total: 0,
            pageSize: 100,
        };
        try {
            const data = await this.orm.call("res.users", "vd_recent_recordings", [nv.user_id]);
            if (this.state.recHover && this.state.recHover.user_id === nv.user_id) {
                this.state.recHover.recordings = (data && data.recordings) || [];
                this.state.recHover.stats = (data && data.stats) || {};
                this.state.recHover.total = (data && data.total) || 0;
                this.state.recHover.pageSize = (data && data.page_size) || 100;
                this.state.recHover.loading = false;
            }
        } catch (e) {
            if (this.state.recHover && this.state.recHover.user_id === nv.user_id) {
                this.state.recHover.loading = false;
            }
        }
    }
    // Gom ghi âm theo NGÀY (đã sort desc từ backend) → header đậm mỗi ngày +
    // đếm số cuộc trong ngày (user spec 2026-07-08).
    get recGroups() {
        const recs = (this.state.recHover && this.state.recHover.recordings) || [];
        const groups = [];
        let cur = null;
        for (const r of recs) {
            const key = r.day_key || '';
            if (!cur || cur.key !== key) {
                cur = { key, days_ago: r.days_ago || 0, dm: r.day_dm || '', recs: [] };
                groups.push(cur);
            }
            cur.recs.push(r);
        }
        return groups;
    }
    recDayLabel(daysAgo) {
        const d = daysAgo || 0;
        if (d <= 0) return 'HÔM NAY';
        if (d === 1) return 'HÔM QUA';
        if (d === 2) return 'HÔM KIA';
        return d + ' NGÀY TRƯỚC';
    }
    // Phân trang ghi âm (mỗi trang 100). Giữ popover mở khi đổi trang.
    async goRecPage(page) {
        const h = this.state.recHover;
        if (!h || h.loading) return;
        const totalPages = Math.max(1, Math.ceil((h.total || 0) / (h.pageSize || 100)));
        if (page < 1 || page > totalPages || page === h.page) return;
        h.loading = true;
        const uid = h.user_id;
        try {
            const data = await this.orm.call("res.users", "vd_recent_recordings",
                [uid, h.pageSize || 100, 180, (page - 1) * (h.pageSize || 100)]);
            if (this.state.recHover && this.state.recHover.user_id === uid) {
                this.state.recHover.recordings = (data && data.recordings) || [];
                this.state.recHover.total = (data && data.total) || 0;
                this.state.recHover.page = page;
                this.state.recHover.loading = false;
            }
        } catch (e) {
            if (this.state.recHover && this.state.recHover.user_id === uid) {
                this.state.recHover.loading = false;
            }
        }
    }
    get recTotalPages() {
        const h = this.state.recHover;
        if (!h) return 1;
        return Math.max(1, Math.ceil((h.total || 0) / (h.pageSize || 100)));
    }
    onRecLeave() {
        if (this._recTimer) {
            clearTimeout(this._recTimer);
        }
        this._recTimer = setTimeout(() => {
            this.state.recHover = null;
            this._recTimer = null;
        }, 320);
    }
    // Đóng NGAY popover ghi âm (bấm ra ngoài / mở khách / cuộn).
    _closeRecNow() {
        if (this._recTimer) {
            clearTimeout(this._recTimer);
            this._recTimer = null;
        }
        this.state.recHover = null;
    }

    // Dashboard có zoom:0.7. Popup position:fixed NẰM TRONG vùng zoom nên toạ
    // độ style của nó ở hệ LOCAL (sẽ được nhân zoom khi render), trong khi
    // getBoundingClientRect() trả VISUAL → phải CHIA cho zoom để ra local.
    // Đo trực tiếp tỷ lệ render (rect/offsetWidth) — chắc chắn, không phụ thuộc
    // getComputedStyle (vốn hay trả rỗng cho `zoom`).
    _dashZoom() {
        const host = document.querySelector(".o_vd_crm_dashboard");
        if (host && host.offsetWidth) {
            const ratio = host.getBoundingClientRect().width / host.offsetWidth;
            if (ratio > 0.2 && ratio <= 1.05) return ratio;
        }
        return 0.7;
    }

    // Lấy rect (VISUAL px) của THẺ NV chứa phần tử hover — để popup dính mép thẻ.
    _rowRect(ev) {
        const el = ev.currentTarget;
        const row = (el.closest && el.closest(".o_vd_kh_nv_row")) || el;
        const r = row.getBoundingClientRect();
        return { left: r.left, top: r.top, bottom: r.bottom };
    }

    // Rect của CHÍNH phần tử hover (không phải cả hàng) — để popup neo đúng vị trí
    // thẻ được rê chuột (vd thẻ "Tháng này"), không nhảy về tên NV.
    _elRect(ev) {
        const r = ev.currentTarget.getBoundingClientRect();
        return { left: r.left, top: r.top, bottom: r.bottom };
    }

    // Định vị popup position:fixed DÍNH MÉP thẻ NV (rect = hệ VISUAL).
    // Dashboard có zoom → popup fixed trong vùng zoom bị nhân zoom khi render →
    // style phải tính ở hệ LOCAL (chia zoom).
    // - Còn chỗ bên dưới ≥ bên trên → bung XUỐNG, mép trên dính ĐÁY thẻ.
    // - Ngược lại → neo bằng `bottom` (dính ĐỈNH thẻ) để bung LÊN. Dùng `bottom`
    //   nên KHÔNG phụ thuộc chiều cao popup → không bao giờ che thẻ → hết nhảy/nháy
    //   ở các NV cuối bảng.
    _popAtRect(rect, W) {
        const z = this._dashZoom();
        const vw = (window.innerWidth || 1280) / z;
        const vh = (window.innerHeight || 800) / z;
        const elTop = rect.top / z;
        const elBottom = rect.bottom / z;
        let left = rect.left / z;
        if (left + W > vw - 8) {
            left = Math.max(8, vw - W - 8);
        }
        if (left < 8) {
            left = 8;
        }
        if ((vh - elBottom) >= elTop) {
            return `top:${Math.round(elBottom + 4)}px; left:${Math.round(left)}px; width:${W}px;`;
        }
        return `bottom:${Math.round(vh - elTop + 4)}px; left:${Math.round(left)}px; width:${W}px;`;
    }

    onTodayCallsLeave() {
        if (this._todayCallsTimer) {
            clearTimeout(this._todayCallsTimer);
        }
        this._todayCallsTimer = setTimeout(() => {
            this.state.todayCallsHover = null;
            this._todayCallsTimer = null;
        }, 320);
    }
    onTodayCallsPopEnter() {
        if (this._todayCallsTimer) {
            clearTimeout(this._todayCallsTimer);
            this._todayCallsTimer = null;
        }
    }
    get todayCallsPopStyle() {
        const h = this.state.todayCallsHover;
        if (!h) return "display:none;";
        return this._popAtRect(h.rect, 760);
    }

    onCancelLeave() {
        if (this._cancelTimer) { clearTimeout(this._cancelTimer); }
        this._cancelTimer = setTimeout(() => {
            this.state.cancelHover = null;
            this._cancelTimer = null;
        }, 320);
    }
    onCancelPopEnter() {
        if (this._cancelTimer) { clearTimeout(this._cancelTimer); this._cancelTimer = null; }
    }
    get cancelPopStyle() {
        const h = this.state.cancelHover;
        if (!h) return "display:none;";
        return this._popAtRect(h.rect, 1280);
    }

    onNewTodayLeave() {
        if (this._newTodayTimer) {
            clearTimeout(this._newTodayTimer);
        }
        this._newTodayTimer = setTimeout(() => {
            this.state.newTodayHover = null;
            this._newTodayTimer = null;
        }, 320);
    }
    onNewTodayPopEnter() {
        if (this._newTodayTimer) {
            clearTimeout(this._newTodayTimer);
            this._newTodayTimer = null;
        }
    }
    get newTodayPopStyle() {
        const h = this.state.newTodayHover;
        if (!h) return "display:none;";
        return this._popAtRect(h.rect, 420);
    }
    // mm:ss từ giây
    fmtMmSs(sec) {
        const s = Math.max(0, parseInt(sec || 0, 10));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${r < 10 ? "0" : ""}${r}`;
    }
    onRecPopEnter() {
        if (this._recTimer) {
            clearTimeout(this._recTimer);
            this._recTimer = null;
        }
    }

    // ===== GHI ÂM THAM KHẢO (hover filter to nhấp nháy) — bảng ghi âm >5'
    // của 3 NV mẫu cho toàn công ty tham khảo. =====
    async onRefRecEnter(ev) {
        if (this._refRecTimer) {
            clearTimeout(this._refRecTimer);
            this._refRecTimer = null;
        }
        // Đã mở rồi → giữ nguyên (tránh nạp lại + nhảy).
        if (this.state.refRecHover) {
            return;
        }
        // Đã nạp sẵn → hiện NGAY, không loading.
        if (this.state.refRecData) {
            this.state.refRecHover = {
                rect: this._elRect(ev),
                loading: false,
                people: this.state.refRecData.people,
                min_minutes: this.state.refRecData.min_minutes,
            };
            return;
        }
        // Chưa kịp nạp xong (hover quá sớm) → hiện spinner rồi nạp.
        this.state.refRecHover = {
            rect: this._elRect(ev),
            loading: true,
            people: [],
            min_minutes: 5,
        };
        try {
            const data = await this.orm.call("crm.lead", "vd_reference_recordings", []);
            this.state.refRecData = {
                people: (data && data.people) || [],
                min_minutes: (data && data.min_minutes) || 5,
            };
            if (this.state.refRecHover) {
                this.state.refRecHover.people = this.state.refRecData.people;
                this.state.refRecHover.min_minutes = this.state.refRecData.min_minutes;
                this.state.refRecHover.loading = false;
            }
        } catch (e) {
            if (this.state.refRecHover) {
                this.state.refRecHover.loading = false;
            }
        }
    }
    onRefRecLeave() {
        if (this._refRecTimer) {
            clearTimeout(this._refRecTimer);
        }
        this._refRecTimer = setTimeout(() => {
            this.state.refRecHover = null;
            this._refRecTimer = null;
        }, 320);
    }
    // GHI ÂM THAM KHẢO mở bằng CLICK (bảng to): bấm mở/đóng; bấm ra ngoài đóng
    // (xử lý ở _onDocClickPin).
    toggleRefRec(ev) {
        if (this.state.refRecHover) { this.state.refRecHover = null; return; }
        this.onRefRecEnter(ev);
    }
    onRefRecPopEnter() {
        if (this._refRecTimer) {
            clearTimeout(this._refRecTimer);
            this._refRecTimer = null;
        }
    }
    get refRecPopStyle() {
        const h = this.state.refRecHover;
        if (!h) {
            return "display:none;";
        }
        return this._popAtRect(h.rect, 560);
    }

    get recPopStyle() {
        const h = this.state.recHover;
        if (!h) {
            return "display:none;";
        }
        return this._popAtRect(h.rect, 720);
    }
    fmtDur(sec) {
        const s = Math.max(0, parseInt(sec || 0, 10));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${r < 10 ? "0" : ""}${r}`;
    }

    /**
     * Duyệt đề xuất hủy KH → archive (active=False). Admin only (server check).
     * User spec round 7 phase 2: NV đề xuất → admin duyệt → KH chính thức hủy.
     */
    async approveCancel(ev, leadId) {
        try { ev.stopPropagation(); ev.preventDefault(); } catch (_) {}
        try {
            await this.orm.call("crm.lead", "action_approve_cancel", [[leadId]]);
            this.notification.add("✓ Đã duyệt hủy KH.", { type: "success" });
            // User spec 2026-06-21: KHÔNG reload trang. Đổi TẠI CHỖ button -> chip
            // "✓ Đã duyệt" (cancel_state='approved'). KH chỉ biến mất (vào thùng
            // rác công ty) khi user F5/tải lại trang.
            this._markCancelState(leadId, "approved");
        } catch (e) {
            console.error("[dashboard] approveCancel failed:", e);
            this.notification.add("Không duyệt được. " + (e.message || ""), {
                type: "danger",
            });
        }
    }

    // ===== CHỌN NHIỀU + DUYỆT HÀNG LOẠT KH hủy (admin/trưởng phòng) =====
    isPendingCancel(ld) {
        return !!ld && ld.cancel_state !== 'approved' && ld.cancel_state !== 'rejected';
    }
    _pendingCancel(leads) {
        return (leads || []).filter((l) => this.isPendingCancel(l));
    }
    // Hiện cột tick + thanh duyệt hàng loạt: có quyền duyệt + còn KH chờ duyệt.
    showCancelBulk(leads) {
        return (this.state.is_manager || this.state.is_team_leader)
            && this._pendingCancel(leads).length > 0;
    }
    isCancelSel(id) { return !!this.state.cancelSel[id]; }
    toggleCancelSel(id) {
        if (this.state.cancelSel[id]) delete this.state.cancelSel[id];
        else this.state.cancelSel[id] = true;
    }
    cancelSelCount(leads) {
        return this._pendingCancel(leads).filter((l) => this.state.cancelSel[l.id]).length;
    }
    allCancelSelected(leads) {
        const p = this._pendingCancel(leads);
        return p.length > 0 && p.every((l) => this.state.cancelSel[l.id]);
    }
    toggleCancelSelectAll(leads) {
        const p = this._pendingCancel(leads);
        if (this.allCancelSelected(leads)) {
            for (const l of p) delete this.state.cancelSel[l.id];
        } else {
            for (const l of p) this.state.cancelSel[l.id] = true;
        }
    }
    // Duyệt hủy TẤT CẢ KH đã chọn trong 1 lần gọi (server lặp for rec in self).
    async approveSelectedCancel(leads) {
        const ids = this._pendingCancel(leads)
            .filter((l) => this.state.cancelSel[l.id]).map((l) => l.id);
        if (!ids.length) return;
        if (!window.confirm(`Duyệt hủy ${ids.length} khách đã chọn?`)) return;
        try {
            await this.orm.call("crm.lead", "action_approve_cancel", [ids]);
            this.notification.add(`✓ Đã duyệt hủy ${ids.length} KH.`, { type: "success" });
            for (const id of ids) {
                this._markCancelState(id, "approved");
                delete this.state.cancelSel[id];
            }
        } catch (e) {
            console.error("[dashboard] approveSelectedCancel failed:", e);
            this.notification.add("Không duyệt được. " + (e.message || ""), { type: "danger" });
        }
    }

    // Duyệt hủy TẤT CẢ KH đang chờ trong danh sách (không cần tick từng cái).
    async approveAllCancel(leads) {
        const ids = this._pendingCancel(leads).map((l) => l.id);
        if (!ids.length) return;
        if (!window.confirm(`Duyệt hủy TẤT CẢ ${ids.length} khách đang chờ?`)) return;
        try {
            await this.orm.call("crm.lead", "action_approve_cancel", [ids]);
            this.notification.add(`✓ Đã duyệt hủy ${ids.length} KH.`, { type: "success" });
            for (const id of ids) {
                this._markCancelState(id, "approved");
                delete this.state.cancelSel[id];
            }
        } catch (e) {
            console.error("[dashboard] approveAllCancel failed:", e);
            this.notification.add("Không duyệt được. " + (e.message || ""), { type: "danger" });
        }
    }

    /**
     * TỪ CHỐI hủy 1 KH → trả về pipeline. KHÔNG reload: đổi tại chỗ sang chip
     * "↩ Đã trả về". KH biến mất khỏi danh sách khi F5.
     */
    async rejectCancel(ev, leadId) {
        try { ev.stopPropagation(); ev.preventDefault(); } catch (_) {}
        try {
            await this.orm.call("crm.lead", "action_reject_cancel", [[leadId]]);
            this.notification.add("↩️ Đã từ chối hủy — KH trả về Khách mới.", { type: "success" });
            this._markCancelState(leadId, "rejected");
        } catch (e) {
            console.error("[dashboard] rejectCancel failed:", e);
            this.notification.add("Không từ chối được. " + (e.message || ""), { type: "danger" });
        }
    }

    /**
     * Đánh dấu 1 KH đã duyệt hủy TẠI CHỖ (không reload) ở mọi nơi đang giữ ref:
     * popover thùng rác (cancelHover), bảng KH hủy màn NV (leadsLostAll), và
     * nv.cancel_leads trong bảng analytics → button đổi sang chip "✓ Đã duyệt".
     */
    _markCancelState(leadId, newState) {
        const mark = (arr) => {
            if (!arr) return;
            for (const l of arr) {
                if (l && l.id === leadId) l.cancel_state = newState;
            }
        };
        if (this.state.cancelHover) mark(this.state.cancelHover.leads);
        mark(this.state.leadsLostAll);
        const groups = (this.state.analytics && this.state.analytics.kh_by_team) || [];
        for (const g of groups) {
            for (const nv of (g.nvs || [])) mark(nv.cancel_leads);
        }
    }

    /**
     * Gọi lại trực tiếp KH từ popover "CHƯA GỌI ĐƯỢC" — không cần mở form lead.
     * Server action_call returns client action vd_stringee_call để trigger SDK.
     */
    async callLeadDirect(ev, leadId) {
        try { ev.stopPropagation(); ev.preventDefault(); } catch (_) {}
        try {
            const action = await this.orm.call(
                "crm.lead", "action_call", [[leadId]],
            );
            if (action) {
                await this.action.doAction(action);
            }
        } catch (e) {
            console.error("[dashboard] callLeadDirect failed:", e);
            this.notification.add("Không gọi được KH. Kiểm tra cấu hình Stringee.", {
                type: "danger",
            });
        }
    }

    // Xác nhận KẾT BẠN Zalo (Ngày 1) thẳng từ dashboard — giống nút Zalo trong
    // form (user spec 2026-06-07). Sau Ngày 1, KH vào quy trình chăm Zalo (Ngày
    // 2/3 xử lý tiếp trong form KH).
    async confirmZaloFriend(ev, leadId) {
        try { ev.stopPropagation(); ev.preventDefault(); } catch (_) {}
        try {
            // vd_dashboard_zalo_friend: kết bạn (Ngày 1) + trả tiến độ hạn mức/ngày
            // (đã chặn nếu vượt hạn mức → ném UserError, bắt ở catch bên dưới).
            const r = await this.orm.call(
                "crm.lead", "vd_dashboard_zalo_friend", [[leadId]],
            );
            const done = (r && r.done) || 0;
            const cap = (r && r.cap) || 0;
            const warn = (r && r.warn) || 0;
            const near = warn && done >= warn;
            this.notification.add(
                `Đã kết bạn Zalo (${done}/${cap} hôm nay).`
                + (near
                    ? ` ⚠️ Gần hạn mức — còn ${Math.max(cap - done, 0)} lượt. Đừng `
                      + `kết bạn dồn dập kẻo Zalo KHOÁ tài khoản; nhắn/gọi tiếp các `
                      + `khách đã kết bạn.`
                    : ""),
                { type: near ? "warning" : "success" },
            );
            await this.loadDashboard();
        } catch (e) {
            console.error("[dashboard] confirmZaloFriend failed:", e);
            const msg = (e && e.data && e.data.message) || e.message
                || "Không xác nhận được kết bạn Zalo.";
            this.notification.add(msg, { type: "danger" });
        }
    }

    // Lưu form intake (nếu dirty) TRƯỚC khi đóng / chuyển KH. Cần vì chip/picker nay
    // KHÔNG save() tức thì (lưu-ngầm debounce) → phải flush + save 1 lần khi rời để
    // không mất thao tác cuối. Flush ô số đang gõ trước để không nuốt số in-flight.
    async _saveIntakeBeforeLeave() {
        let rec = null;
        try { rec = window.__vdGetIntakeRecord && window.__vdGetIntakeRecord(); } catch (_e) {}
        if (!rec) return;
        let dirty = true;
        try {
            if (typeof rec.isDirty === "boolean") dirty = rec.isDirty;
            else if (typeof rec.dirty === "boolean") dirty = rec.dirty;
        } catch (_e) {}
        if (!dirty) return;
        // Lưu KHÔNG RELOAD (form sắp bị gỡ, reload chỉ tổ chậm + nuốt thao tác cuối).
        try {
            if (window.__vdSaveIntakeNow) {
                await window.__vdSaveIntakeNow(rec, "leave-preview");
                return;
            }
        } catch (_e) {}
        try { if (window.__vdFlushIntakeInputs) await window.__vdFlushIntakeInputs("leave-preview"); } catch (_e) {}
        try { await rec.save({ reload: false }); } catch (_e) {}
    }

    async closePreview() {
        // Lưu thao tác intake cuối cùng trước khi gỡ form nhúng (nếu không sẽ mất).
        await this._saveIntakeBeforeLeave();
        // ĐÓNG NGAY → về dashboard tức thì (user spec 2026-08-15: đóng popup KHÔNG
        // được "load trang"). KHÔNG gọi loadDashboard() nặng nữa. Chỉ khi CÓ lưu
        // trong lúc popup mở (chốt/huỷ báo giá... → _vdNeedRefreshAfterPreview) mới
        // refresh NHẸ ĐÚNG 1 stage (selectStage) để pill cập nhật màu — chạy nền,
        // dashboard đã hiện lại ngay từ cache nên không thấy "load".
        this.state.previewLead = { ...this.state.previewLead, open: false };
        this._unlockScroll();
        // LUÔN refresh NHẸ khi đóng popup (user spec 2026-09-11): huỷ khách / chuyển
        // NV qua WIZARD không kích onRecordSaved nên trước đây phải F5 mới thấy KH
        // rớt xuống HỦY. refreshAfterPreview chạy ngầm (silent selectStage + cache)
        // nên không gây "load trang".
        this._vdNeedRefreshAfterPreview = false;
        this.refreshAfterPreview();
    }

    /**
     * Lock document scroll khi popup mở.
     * QUAN TRỌNG cho Popper: Odoo's usePosition tính boundary dựa trên
     * documentElement.scrollTop. Nếu document scroll != 0, math sẽ shift menu
     * sai vị trí khi placement near edge. Lock scroll → scrollTop = 0 stable.
     */
    _lockScroll() {
        document.body.classList.add('o_vd_preview_active');
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
        this._setupPreviewAutoFit();
    }
    _unlockScroll() {
        document.body.classList.remove('o_vd_preview_active');
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
        this._teardownPreviewAutoFit();
    }

    // ===== AUTO-FIT popup KH: khung thiết kế CỐ ĐỊNH 1120 × 800 (CSS) → phóng / thu
    // CẢ khung cho vừa màn hình. Tính theo khung chứ không theo nội dung → mọi khách,
    // mọi trạng thái cùng 1 cỡ (user 24/12/2026). outer = zoom các lớp ngoài
    // (dashboard), offsetWidth/Height = cỡ CSS chưa zoom. =====
    _fitPreviewToViewport() {
        const modal = document.querySelector('.o_vd_preview_modal');
        if (!modal || !modal.offsetWidth) return;
        const z = parseFloat(modal.style.zoom) || 1;
        const outer = modal.getBoundingClientRect().width / (modal.offsetWidth * z);
        const k = Math.min(
            (window.innerWidth - 16) / modal.offsetWidth,
            (window.innerHeight - 16) / modal.offsetHeight,
        ) / outer;
        const nz = Math.min(3, Math.max(0.3, k));
        if (Math.abs(nz - z) > 0.005) modal.style.zoom = String(nz);
    }
    _setupPreviewAutoFit() {
        this._teardownPreviewAutoFit();
        const attach = () => {
            if (!document.querySelector('.o_vd_preview_modal')) {
                this._previewFitRaf = requestAnimationFrame(attach);
                return;
            }
            this._previewFitRaf = null;
            this._fitPreviewToViewport();
            this._previewFitOnResize = () => this._fitPreviewToViewport();
            window.addEventListener('resize', this._previewFitOnResize);
        };
        this._previewFitRaf = requestAnimationFrame(attach);
    }
    _teardownPreviewAutoFit() {
        if (this._previewFitRaf) { cancelAnimationFrame(this._previewFitRaf); this._previewFitRaf = null; }
        if (this._previewFitOnResize) { window.removeEventListener('resize', this._previewFitOnResize); this._previewFitOnResize = null; }
    }

    async prevPreview() {
        const p = this.state.previewLead;
        if (!p.open || p.index <= 0) return;
        // Chuyển sang KH khác = gỡ form nhúng hiện tại → lưu thao tác cuối trước.
        await this._saveIntakeBeforeLeave();
        this.state.previewLead.index = p.index - 1;
        this._setupPreviewAutoFit();   // form remount → tính lại auto-fit cho KH mới
    }

    async nextPreview() {
        const p = this.state.previewLead;
        if (!p.open || p.index >= p.ids.length - 1) return;
        await this._saveIntakeBeforeLeave();
        this.state.previewLead.index = p.index + 1;
        this._setupPreviewAutoFit();
    }

    // Props cho component <View/> embedded trong popup — render full form view
    // của crm.lead nhưng KHÔNG kèm Dialog wrapper / breadcrumb / action overhead
    // → load nhanh hơn so với FormViewDialog hoặc navigate trang.
    get previewViewProps() {
        const p = this.state.previewLead;
        if (!p.open || !p.ids.length) return null;
        const resId = p.ids[p.index];
        // ===== MEMOIZE (fix mất dữ liệu khi đang nhập) =====
        // Dashboard re-render MỖI 1s (training tick trainingNow) + poll 8s. Nếu
        // getter này trả về object props MỚI mỗi render (hàm onRecordSaved cũng
        // mới), OWL coi như props đổi → <View/> willUpdateProps → RELOAD form
        // nhúng → nuốt dữ liệu intake đang gõ dở (bệnh "nhập xong 2-5s tự mất").
        // Cache theo resId: chỉ tạo props mới khi ĐỔI sang KH khác → re-render
        // định kỳ không sinh props mới → form không reload → giữ nguyên chữ đang gõ.
        const cache = this._previewViewPropsCache;
        if (!cache || cache.resId !== resId) {
            this._previewViewPropsCache = {
                resId,
                props: {
                    type: "form",
                    resModel: "crm.lead",
                    resId,
                    mode: "edit",
                    // FORM RÚT GỌN (2026-08-14): ẩn panel VẤN ĐỀ, nhờ đó mỗi lần
                    // đổi khách không phải dựng lại nguyên một kanban con lồng
                    // trong form. Mở khách theo đường thường vẫn là form đầy đủ.
                    // 0/undefined -> bỏ qua, dùng form mặc định như trước.
                    ...(this.state.preview_view_id
                        ? { viewId: this.state.preview_view_id } : {}),
                    // BẬT control panel để có nút Lưu/Huỷ — TRƯỚC đây controlPanel:false
                    // khiến form KHÔNG có nút Save => intake (Tỉnh/Huyện...) KHÔNG bao giờ
                    // lưu xuống DB (log: 0 web_save cả ngày). Đó là gốc của "nó không lưu".
                    // CSS .o_vd_preview_modal sẽ thu gọn breadcrumb, chỉ giữ nút Lưu cho gọn.
                    display: { controlPanel: true },
                    // Sau khi save → refresh cached leads để pill update màu/data.
                    // NHƯNG khi popup CÒN MỞ thì KHÔNG refresh: mỗi lần lưu ngầm
                    // (NV bấm 1 chip là lưu 1 lần) sẽ kéo theo 1 RPC nạp lại toàn
                    // bộ dashboard → treo main-thread → "bấm rất khó bấm". Dồn
                    // lại, refresh 1 lần khi đóng popup.
                    onRecordSaved: () => {
                        if (this.state.previewLead && this.state.previewLead.open) {
                            this._vdNeedRefreshAfterPreview = true;
                            return;
                        }
                        this.refreshAfterPreview();
                    },
                },
            };
        }
        return this._previewViewPropsCache.props;
    }

    // CHUYỂN KH cho NV khác — nút trên topbar preview (chỉ admin/người chia số).
    // Mở wizard vd.lead.reassign.wizard (dialog) cho KH đang xem.
    async openReassignFromPreview() {
        const p = this.state.previewLead;
        if (!p.open || !p.ids.length) return;
        const leadId = p.ids[p.index];
        await this.action.doAction({
            type: "ir.actions.act_window",
            name: "Chuyển khách cho nhân viên khác",
            res_model: "vd.lead.reassign.wizard",
            view_mode: "form",
            views: [[false, "form"]],
            target: "new",
            context: { default_lead_id: leadId },
        }, {
            onClose: () => this.refreshAfterPreview(),
        });
    }

    async refreshAfterPreview() {
        if (this.state.selectedStageId) {
            // Refresh NGẦM (không bật loading) → đóng popup về dashboard tức thì,
            // pill tự cập nhật khi data về, không thấy "load trang".
            this._silentStageLoad = true;
            try {
                await this.selectStage(this.state.selectedStageId);
            } catch (_e) {
            } finally {
                this._silentStageLoad = false;
            }
        }
    }

    // Lấy lead object hiện đang preview — lookup từ data đã cache (instant, 0 RPC).
    // Dòng phụ dưới tên NV phụ trách ở thanh đầu popup KH: "Nhân viên · Hà Nội".
    get previewNvSub() {
        const L = this.previewLeadObj;
        const pf = this.nvsProfile;
        return L && pf.name === L.user_name
            ? [pf.role, pf.city].filter(Boolean).join(" · ") : "Tư vấn viên phụ trách";
    }
    get previewLeadObj() {
        const p = this.state.previewLead;
        if (!p.open || !p.ids.length) return null;
        const id = p.ids[p.index];
        const sources = [
            this.state.leads || [],
            this.state.leadsWithProblemsAll || [],
            this.state.leadsUrgentConstructionAll || [],
            this.state.leadsNotCalledAll || [],
            this.state.leadsLostAll || [],
            this.state.leadsQuotedLostAll || [],
            // Fix 2026-05-30: thiếu list THAM KHẢO → bấm KH tham khảo topbar hiện
            // "(KH)" trống vì không resolve được data cached.
            this.state.leadsReferenceAll || [],
        ];
        for (const list of sources) {
            const found = list.find(l => l.id === id);
            if (found) return found;
        }
        return { id, name: '(KH)', phone: '', user_name: '' };
    }

    callOmiNumber(phone, name) {
        if (!phone) {
            this.notification.add("Khách chưa có SĐT.", { type: "warning" });
            return;
        }
        this.stringee.call(phone, name || "").catch(
            (e) => this.notification.add(e.message || "Gọi thất bại", { type: "danger" }));
    }

    // Bấm 1 khách trong bảng ghi âm (hover THÁNG NÀY) → mở thẳng form khách đó.
    openRecLead(leadId) {
        if (!leadId) return;
        this._closeRecNow();
        this.action.doAction({
            type: 'ir.actions.act_window',
            res_model: 'crm.lead',
            res_id: leadId,
            views: [[false, 'form']],
            target: 'current',
        });
    }

    onPreviewBackdropClick(ev) {
        if (ev.target.classList.contains('o_vd_preview_backdrop')) {
            this.closePreview();
        }
    }

    // ============ COPY tên / SĐT từ topbar preview (click chip → clipboard) ============
    async _copyToClipboard(text, okMsg, emptyMsg) {
        if (!text) {
            this.notification.add(emptyMsg, { type: "warning" });
            return;
        }
        try {
            await navigator.clipboard.writeText(text);
            this.notification.add(okMsg, { type: "success" });
        } catch (_e) {
            // Fallback: dùng textarea ẩn (cho browser cũ / không có permission clipboard API)
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand("copy"); this.notification.add(okMsg, { type: "success" }); }
            catch (_e2) { this.notification.add("Không thể copy — trình duyệt chặn clipboard.", { type: "danger" }); }
            document.body.removeChild(ta);
        }
    }

    // Bọc HTML bảng báo giá chi tiết bằng markup() → t-out render raw (không escape).
    // Panel THÔNG TIN KHÁCH HÀNG (hover tên KH ở THI CÔNG GẤP / XỬ LÝ VẤN ĐỀ).
    _markupBreakdown(rows) {
        for (const r of (rows || [])) {
            if (typeof r.quote_breakdown_html === "string") {
                r.quote_breakdown_html = markup(r.quote_breakdown_html);
            }
            // Ghi âm: chỉ giữ cuộc kết nối > 1 phút (duration > 60s) + có file.
            const cs = r.call_stats;
            if (cs && Array.isArray(cs.recent_calls)) {
                cs.recent_calls_long = cs.recent_calls.filter(
                    (c) => (c.duration || 0) > 60 && c.recording_url
                );
            }
        }
        return rows || [];
    }

    createNewLead() {
        // Popup OWL tự viết: nhập SĐT·Tên·Nguồn·Thông tin → danh sách → chia số.
        this.dialog.add(VdQuickAddDialog, {
            onDone: () => this.loadDashboard(),
        });
    }

    // ============ SEARCH KH LIVE (topbar) ============
    onSearchInput(ev) {
        const q = ev.target.value || "";
        this.state.searchQuery = q;
        this.state.searchOpen = true;
        if (this._searchDebounce) clearTimeout(this._searchDebounce);
        if (!q.trim()) {
            this.state.searchResults = [];
            this.state.searchLoading = false;
            return;
        }
        this.state.searchLoading = true;
        this._searchDebounce = setTimeout(() => this._runSearch(q.trim()), 250);
    }

    async _runSearch(q) {
        try {
            // User spec 2026-05-29: search KHÔNG DẤU theo tên + SĐT.
            // Backend Python normalize NFD strip diacritics + match substring.
            const uid = this.state.selected_user_id || null;
            const rows = await this.orm.call(
                "crm.lead", "vd_dashboard_search_leads",
                [q, uid, 30],
            );
            this.state.searchResults = rows || [];
        } catch (e) {
            console.error("[VD] search lead failed", e);
            this.state.searchResults = [];
        } finally {
            this.state.searchLoading = false;
        }
    }

    onSearchFocus() {
        if (this.state.searchQuery && this.state.searchResults.length) {
            this.state.searchOpen = true;
        }
    }

    onSearchBlur() {
        // Delay để click mousedown bắt được trước khi dropdown ẩn
        setTimeout(() => { this.state.searchOpen = false; }, 200);
    }

    clearSearch() {
        this.state.searchQuery = "";
        this.state.searchResults = [];
        this.state.searchOpen = false;
    }

    selectSearchResult(leadId) {
        this.clearSearch();
        this.openLead(leadId);
    }

    perfBarClass(pct) {
        // Bar color theo % hoàn thành chỉ tiêu
        if (pct >= 100) return "o_vd_perf_bar_success";  // xanh lá
        if (pct >= 50)  return "o_vd_perf_bar_info";     // xanh dương
        if (pct >= 25)  return "o_vd_perf_bar_warn";     // vàng
        return "o_vd_perf_bar_low";                       // đỏ
    }

    // ===== 2 nút THƯ VIỆN nổi trên dashboard (trang khách hàng NV) =====
    // Mở 1 popup THƯ VIỆN — KHÓA chống mở nhiều popup khi bấm liên tục / lúc đang
    // tải chậm (user spec 2026-07-17: bấm nhiều lần rồi bung ra hàng loạt popup).
    _openLibDialog(Comp, props) {
        if (!Comp || this._libDialogOpen) return;
        this._libDialogOpen = true;
        this.dialog.add(Comp, props || {}, {
            onClose: () => { this._libDialogOpen = false; },
        });
    }
    async openHardLibrary() {
        const c = registry.category("vd_dialogs");
        let Comp = c.get("hard_library", null);
        if (!Comp) {
            const loader = c.get("hard_library_loader", null);
            if (loader) Comp = await loader();
        }
        if (Comp) {
            this._openLibDialog(Comp);
        } else {
            this.notification.add("Chưa cài thư viện câu hỏi khó.", { type: "warning" });
        }
    }
    openHouseLibrary() {
        this._openLibDialog(VdHouseLibDialog);
    }
    // 3 THƯ VIỆN tài liệu Drive — hiện trên DANH SÁCH khách (khi không mở preview).
    get driveLibs() {
        return [
            { key: "3d", title: "THƯ VIỆN - 3D", icon: "fa-cube", cls: "o_vd_3d_lib_filter" },
            { key: "nghiem_thu", title: "THƯ VIỆN - Video nghiệm thu", icon: "fa-film", cls: "o_vd_nt_lib_filter" },
            { key: "cong_nang_3d", title: "THƯ VIỆN - Công năng", icon: "fa-th-large", cls: "o_vd_cn3d_lib_filter" },
            { key: "hop_dong", title: "THƯ VIỆN - Hợp đồng", icon: "fa-file-text-o", cls: "o_vd_hd_lib_filter" },
        ];
    }
    openDriveLib(lib) {
        this._openLibDialog(VdDriveLibDialog, { libKey: lib.key, libTitle: lib.title });
    }

    bonusTier(n) {
        // Đọc từ CẤU HÌNH 'Thưởng cá nhân' (bonusBoard.personal) — match Python.
        const cfg = (this.state.bonusBoard && this.state.bonusBoard.personal) || [];
        if (cfg.length) {
            const map = {};
            for (const b of cfg) { map[b.contract_no] = b.amount; }
            const maxNo = Math.max(...cfg.map((b) => b.contract_no));
            return map[n] !== undefined ? map[n] : map[maxNo];
        }
        // Fallback khi chưa cấu hình.
        const TIERS = { 1: 3_500_000, 2: 5_500_000, 3: 7_500_000, 4: 8_500_000, 5: 9_500_000 };
        return TIERS[n] || 9_500_000;
    }

    formatVnd(n) {
        if (n === null || n === undefined) return "0";
        return new Intl.NumberFormat('vi-VN').format(Math.round(n));
    }

    // Tháng thực tế hiện tại (1-12) cho tiêu đề "THƯỞNG THÁNG N".
    get currentMonth() {
        return new Date().getMonth() + 1;
    }

    // ============================================================
    // 📊 ANALYTICS BI — Date filter + 4 Chart.js charts
    // ============================================================
    async loadAnalytics(scope) {
        // scope='team' (GĐ chế độ CÁ NHÂN) → backend bó về NV phòng mình. Mặc
        // định lấy theo dirTeamMode để các chỗ gọi cũ tự đúng scope.
        const sc = scope || (this.state.dirTeamMode ? 'team' : null);
        try {
            const data = await this.orm.call("crm.lead", "dashboard_analytics", [
                this.state.analyticsFrom, this.state.analyticsTo, sc,
            ]);
            this.state.analytics = data;
            // KHÔNG reset empExpanded/empPinned ở đây nữa: analytics có thể tải lại
            // nền và sẽ XOÁ cú bấm NHÂN VIÊN của user (lỗi r9). Việc reset trạng thái
            // giãn khi đổi chế độ do goPersonal() lo.
        } catch (e) {
            // NV thường (self-only) lỗi thì im lặng — chỉ báo cho quản lý.
            if (this.isTeamManager) {
                this.notification.add(e.message || "Lỗi tải insights", { type: "danger" });
            }
        }
    }

    get analyticsNow() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth()+1)}/${d.getFullYear()}`;
    }

}

registry.category("actions").add("vd_crm_lead.dashboard", VdCrmDashboard);

/** @odoo-module **/
/**
 * Call status widget for the lead form.
 *
 * State machine on the UI side:
 *   idle      → "Sẵn sàng gọi"               (no active call)
 *   no_phone  → "Thiếu SĐT"                  (no phone, no active call)
 *   ringing   → "Đang đổ chuông…"            (state ∈ {draft, initiated, ringing})
 *   in_call   → "Đang gọi · M:SS"            (state == answered AND answer_time set)
 *
 * Timer only ticks during in_call. When state moves to a terminal value,
 * fires a toast (decline / no-answer / busy / etc.) using the message that
 * the server-side broadcast included.
 */
import { Component, onMounted, onWillUnmount, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { standardFieldProps } from "@web/views/fields/standard_field_props";
import { useService } from "@web/core/utils/hooks";

const RINGING_STATES = new Set(["draft", "initiated", "ringing"]);
const TERMINAL_STATES = new Set([
    "ended", "no_answer", "busy", "declined", "cancelled", "failed",
]);

export class VdCallStatusWidget extends Component {
    static template = "vd_crm_lead.CallStatusWidget";
    static props = { ...standardFieldProps };

    setup() {
        this.busService = useService("bus_service");
        this.notification = useService("notification");
        this.orm = useService("orm");
        this.action = useService("action");
        this.stringee = useService("stringee");
        // Subscribe reactive state của Stringee service → khi state.inCall đổi
        // (instant từ JS), widget tự re-render — KHÔNG cần đợi server bus
        // / record reload / popup open. Đây chính là single source of truth
        // ở phía client. Server state vẫn dùng làm fallback cho timer.
        this.callClientState = useState(this.stringee.state);
        this.state = useState({ elapsed: 0, busy: false });
        this._lastSeenState = null;
        this._ringStartedAt = null;

        this._busCallback = this._onBusMessage.bind(this);
        this.busService.subscribe("vd_stringee_call_state", this._busCallback);
        this.busService.start();

        onMounted(() => {
            this._lastSeenState = this.callState;
            this._tick();
            this._tickerId = setInterval(() => this._tick(), 1000);
            this._pollerId = setInterval(() => this._maybePoll(), 2000);
        });
        onWillUnmount(() => {
            if (this._tickerId) clearInterval(this._tickerId);
            if (this._pollerId) clearInterval(this._pollerId);
            this.busService.unsubscribe("vd_stringee_call_state", this._busCallback);
        });
    }

    async onCallClick() {
        if (this.state.busy) return;
        const st = this.statusType;
        if (st === "no_phone") {
            this.notification.add("Lead chưa có SĐT", { type: "warning" });
            return;
        }
        this.state.busy = true;
        try {
            if (st === "ringing" || st === "in_call") {
                // HANGUP — luôn gọi client SDK trước (đảm bảo WebRTC peer
                // close ngay, k phụ thuộc server link), rồi gọi server để
                // mark placeholder ended + cleanup recording.
                try { this.stringee.hangup(); } catch (_e) { /* noop */ }
                try {
                    await this.orm.call(
                        "crm.lead", "action_hangup_active",
                        [this.props.record.resId],
                    );
                } catch (_e) {
                    // Server có thể fail nếu lead k có vd_active_call_id
                    // (call từ lead khác) — client hangup đã đủ end call thật.
                }
            } else {
                // IDLE → call qua server action_call (returns client action)
                const result = await this.orm.call(
                    "crm.lead", "action_call", [this.props.record.resId],
                );
                if (result && typeof result === "object" && result.type) {
                    await this.action.doAction(result);
                }
            }
        } catch (e) {
            this.notification.add(
                e?.data?.message || e?.message || "Lỗi gọi điện",
                { type: "danger" },
            );
        } finally {
            this.state.busy = false;
        }
    }

    // TƯ VẤN QUA ZALO (nút dưới nút gọi): mở Zalo KH + ghi nhận đã chuyển kênh.
    // KH có báo giá chi tiết + đã tư vấn Zalo → backend miễn khoá "chưa gọi".
    _tick() {
        // Timer chỉ chạy khi đang in-call. Ưu tiên client `answerStartedAt`
        // (instant, từ Stringee SDK code 3 ANSWERED), fallback server
        // `vd_active_call_answer_time` (cho REST callout / reload page).
        const isInCall = this.statusType === "in_call";
        if (!isInCall) {
            if (this.state.elapsed !== 0) this.state.elapsed = 0;
            return;
        }
        let startTs = this.callClientState?.answerStartedAt || 0;
        if (!startTs) {
            const ans = this.props.record.data.vd_active_call_answer_time;
            if (ans) {
                startTs = ans.ts ? ans.ts : new Date(ans).getTime();
            }
        }
        if (!startTs) {
            // In-call nhưng chưa có start time → để elapsed=0 (vẫn show 0:00)
            this.state.elapsed = 0;
            return;
        }
        this.state.elapsed = Math.max(0, Math.floor((Date.now() - startTs) / 1000));
    }

    // Reload record từ server NHƯNG bỏ qua nếu NV đang nhập dở (dirty) —
    // record.load() vứt mọi thay đổi chưa lưu. NV khai thác thông tin TRONG
    // lúc gọi → poller 2s từng xoá sạch chữ vừa gõ (dài/rộng/tầng...).
    // Trạng thái call vẫn cập nhật tức thì qua callClientState (Stringee SDK),
    // không phụ thuộc lần load() này. (Fallback an toàn nếu isDirty thiếu.)
    async _safeLoad() {
        // 2026-08-05: CHẶN CỨNG khi bảng THÔNG TIN TƯ VẤN đang mở. Cờ dirty KHÔNG
        // đủ: có khoảng trống giữa lúc NV bấm chip / gõ số và lúc giá trị vào
        // record — poller 2s (chạy suốt cuộc gọi, đúng lúc NV đang khai thác)
        // rơi vào khoảng đó là load() vứt sạch. Trạng thái cuộc gọi vẫn cập nhật
        // tức thì qua Stringee SDK + bus nên không cần load ở đây.
        try {
            const panel = document.querySelector(".o_vd_steps_panel, .o_vd_pc");
            const lastTouch = (window.__vdIntake && window.__vdIntake.lastType) || 0;
            if (panel && Date.now() - lastTouch < 30000) return false;
        } catch (_e) {}
        // isDirty() là ASYNC method (Odoo 18) — PHẢI await, không phải getter.
        try {
            if (await this.props.record.isDirty()) {
                return false;   // có thay đổi chưa lưu → KHÔNG clobber
            }
        } catch (_e) {
            // không xác định được dirty → cho load (hành vi cũ, an toàn)
        }
        try {
            await this.props.record.load();
        } catch (e) {
            // record might be unloading
        }
        return true;
    }

    async _maybePoll() {
        // Only poll while there's a transient active call — avoids load on idle records.
        const s = this.callState;
        if (RINGING_STATES.has(s) || s === "answered") {
            await this._safeLoad();
            // SAFETY: nếu kẹt RINGING > 60s (Stringee timeout = 50s + buffer 10s)
            // → call orm để force finalize (chặn UI kẹt "Đang đổ chuông")
            if (RINGING_STATES.has(s)) {
                const ringStart = this._ringStartedAt || Date.now();
                if (!this._ringStartedAt) this._ringStartedAt = ringStart;
                if (Date.now() - ringStart > 60_000) {
                    this._ringStartedAt = null;
                    try {
                        await this.orm.call(
                            "stringee.call", "cron_finalize_stale_calls", [],
                        );
                        await this._safeLoad();
                    } catch (_e) {}
                }
            } else {
                this._ringStartedAt = null;
            }
        } else {
            this._ringStartedAt = null;
        }
    }

    _onBusMessage(payload) {
        if (!payload || payload.lead_id !== this.props.record.resId) {
            return;
        }
        // Show end-reason toast on transition to terminal
        if (TERMINAL_STATES.has(payload.state) && payload.terminal_message) {
            const type = payload.state === "ended" ? "info"
                       : payload.state === "declined" ? "warning"
                       : "warning";
            this.notification.add(payload.terminal_message, { type, sticky: false });
        }
        // Bỏ qua reload nếu NV đang nhập dở — tránh xoá chữ chưa lưu giữa cuộc gọi.
        this._safeLoad();
    }

    get callState() {
        return this.props.record.data.vd_active_call_state || "";
    }

    get hasPhone() {
        const d = this.props.record.data;
        return !!(d.phone || d.mobile);
    }

    // Nút Zalo chỉ hiện khi đã phát sinh ≥1 CUỘC GỌI THẬT (user spec 2026-06-07).
    get hasRealCall() {
        return !!this.props.record.data.vd_has_real_call;
    }

    // Quy trình chăm Zalo 3 NGÀY (đọc từ field ĐÃ LƯU → giữ sau reload).
    get zaloDays() {
        const d = this.props.record.data;
        return {
            d1: !!d.vd_zalo_day1_date,
            d2: !!d.vd_zalo_day2_date,
            d3: !!d.vd_zalo_day3_date,
            // Ngày 2/3 chỉ "có sẵn" khi đã SANG NGÀY mới (backend tính theo lịch).
            d2avail: !!d.vd_zalo_day2_available,
            d3avail: !!d.vd_zalo_day3_available,
        };
    }
    get zaloProgress() {
        const z = this.zaloDays;
        return (z.d1 ? 1 : 0) + (z.d2 ? 1 : 0) + (z.d3 ? 1 : 0);
    }

    async confirmZaloDay(day) {
        try {
            await this.orm.call(
                "crm.lead", "action_vd_zalo_confirm_day",
                [[this.props.record.resId], day],
            );
            try { await this.props.record.load(); } catch (_e) {}
            this.notification.add("Đã xác nhận Zalo NGÀY " + day, { type: "success" });
        } catch (e) {
            this.notification.add(
                e?.data?.message || e?.message || "Không xác nhận được",
                { type: "danger" },
            );
        }
    }

    // User spec 2026-06-10: khách KHÔNG có Zalo / không tìm thấy → đánh dấu để bỏ
    // ép nhắn Zalo + thẻ hiện icon Zalo xám.
    async confirmZaloNotFound() {
        try {
            await this.orm.call(
                "crm.lead", "action_vd_zalo_not_found",
                [[this.props.record.resId]],
            );
            try { await this.props.record.load(); } catch (_e) {}
            this.notification.add("Đã đánh dấu KHÔNG TÌM THẤY Zalo", { type: "success" });
        } catch (e) {
            this.notification.add(
                e?.data?.message || e?.message || "Lỗi", { type: "danger" });
        }
    }

    // SĐT khách dạng digit (cho link zalo.me) — bỏ ký tự lạ.
    get _custPhoneDigits() {
        const d = this.props.record.data;
        return String(d.phone || d.mobile || "").replace(/[^0-9]/g, "");
    }
    // Lời chào mẫu — chèn TÊN NHÂN VIÊN (strip prefix team "HCM1 - ...").
    get zaloGreeting() {
        let nv = (this.props.record.data.user_id && this.props.record.data.user_id[1]) || "";
        nv = nv.replace(/^[A-ZĐ0-9]+\s*[-–—]\s*/, "").trim() || nv;
        return "Em chào anh, em là " + nv + ", em là kiến trúc sư Vinaduy, em nhắn "
            + "cho anh để hỗ trợ mình tư vấn mẫu nhà và hỗ trợ mình trong kế hoạch "
            + "xây nhà ạ";
    }
    // Bấm logo Zalo → mở thẳng Zalo của khách (zalo.me/<SĐT>).
    openCustomerZalo() {
        const phone = this._custPhoneDigits;
        if (!phone) {
            this.notification.add("Khách chưa có SĐT để mở Zalo.", { type: "warning" });
            return;
        }
        window.open("https://zalo.me/" + phone, "_blank", "noopener");
    }
    async copyZaloGreeting() {
        const txt = this.zaloGreeting;
        try {
            await navigator.clipboard.writeText(txt);
            this.notification.add("Đã copy lời chào — dán vào Zalo gửi khách.", { type: "success" });
        } catch (_e) {
            // Fallback cho trình duyệt chặn clipboard API.
            try {
                const ta = document.createElement("textarea");
                ta.value = txt; document.body.appendChild(ta); ta.select();
                document.execCommand("copy"); document.body.removeChild(ta);
                this.notification.add("Đã copy lời chào.", { type: "success" });
            } catch (_e2) {
                this.notification.add("Không copy được — hãy copy thủ công.", { type: "warning" });
            }
        }
    }

    // Trạng thái KH → quyết định nội dung bảng hover Zalo (user spec 2026-06-07):
    //  - consult: chưa CHỐT báo giá        → tư vấn / kết bạn
    //  - problem: đã CHỐT + còn vấn đề mở   → khai thác vấn đề
    //  - meeting: đã CHỐT + hết vấn đề      → chốt lịch gặp
    get zaloMode() {
        const d = this.props.record.data;
        if (!d.vd_intake_locked) return "consult";
        if ((d.vd_lead_problem_open_count || 0) > 0) return "problem";
        return "meeting";
    }

    get zaloPanel() {
        switch (this.zaloMode) {
            case "problem":
                return {
                    title: "KHAI THÁC VẤN ĐỀ QUA ZALO",
                    hint: "Nhắn Zalo để khai thác & xử lý vấn đề của khách.",
                    btn: "XÁC NHẬN TÌM VẤN ĐỀ QUA ZALO",
                };
            case "meeting":
                return {
                    title: "CHỐT LỊCH GẶP QUA ZALO",
                    hint: "Nhắn Zalo để chốt lịch gặp / ký hợp đồng với khách.",
                    btn: "XÁC NHẬN CHỐT LỊCH GẶP QUA ZALO",
                };
            default:
                return {
                    title: "TƯ VẤN KHÁCH QUA ZALO",
                    hint: "Nhắn tin Zalo để tư vấn (kết bạn khi khách trả lời).",
                    btn: "XÁC NHẬN ĐÃ NHẮN ZALO",
                };
        }
    }

    get statusType() {
        // Ưu tiên client reactive state (Stringee service) → đổi NGAY khi
        // user click hoặc Stringee SDK fire event, KHÔNG cần đợi server.
        // Server state chỉ dùng làm fallback (vd: REST callout không có
        // browser session, hoặc reload trang giữa call).
        const clientStatus = this.callClientState?.callStatus || "";
        const clientInCall = !!this.callClientState?.inCall;
        if (clientStatus === "ANSWERED") return "in_call";
        if (clientInCall) return "ringing";

        // Fallback server state
        const s = this.callState;
        if (s === "answered" && this.props.record.data.vd_active_call_answer_time) {
            return "in_call";
        }
        if (RINGING_STATES.has(s)) return "ringing";
        if (!this.hasPhone) return "no_phone";
        return "idle";
    }

    get formatted() {
        const m = Math.floor(this.state.elapsed / 60);
        const s = this.state.elapsed % 60;
        return `${m}:${s.toString().padStart(2, "0")}`;
    }
}

registry.category("fields").add("vd_call_status", {
    component: VdCallStatusWidget,
    supportedTypes: ["char", "boolean", "selection"],
});

/* ============ COMPACT TIMER: chỉ hiện "M:SS" tăng dần khi đã answered ============
   Dùng inline trong banner popup hoặc bất kỳ nơi nào muốn chỉ thấy đếm giây. */
export class VdCallTimerWidget extends Component {
    static template = "vd_crm_lead.CallTimer";
    static props = { ...standardFieldProps };

    setup() {
        this.state = useState({ elapsed: 0 });
        onMounted(() => {
            this._tick();
            this._tickerId = setInterval(() => this._tick(), 1000);
        });
        onWillUnmount(() => {
            if (this._tickerId) clearInterval(this._tickerId);
        });
    }

    _tick() {
        const data = this.props.record.data;
        if (data.vd_active_call_state !== "answered" || !data.vd_active_call_answer_time) {
            if (this.state.elapsed !== 0) this.state.elapsed = 0;
            return;
        }
        const ans = data.vd_active_call_answer_time;
        const start = ans.ts ? ans.ts : new Date(ans).getTime();
        this.state.elapsed = Math.max(0, Math.floor((Date.now() - start) / 1000));
    }

    get formatted() {
        const m = Math.floor(this.state.elapsed / 60);
        const s = this.state.elapsed % 60;
        return `${m}:${s.toString().padStart(2, "0")}`;
    }
}

registry.category("fields").add("vd_call_timer", {
    component: VdCallTimerWidget,
    supportedTypes: ["char", "boolean", "selection"],
});

/** @odoo-module **/
/**
 * Loader "mỏng" (eager) cho Bảng chấm công (chỉ admin xem).
 * Tách attendance_board.js/xml/scss sang bundle 'vd_face_attendance.board_assets'
 * -> không nạp cho mọi user, chỉ tải khi admin mở bảng.
 */
import { registry } from "@web/core/registry";
import { LazyComponent } from "@web/core/assets";
import { Component, xml } from "@odoo/owl";

class VdAttendanceBoardLazy extends Component {
    static components = { LazyComponent };
    static template = xml`<LazyComponent Component="'VdAttendanceBoard'" bundle="'vd_face_attendance.board_assets'" props="props"/>`;
    static props = ["*"];
}
registry.category("actions").add("vd_attendance_board", VdAttendanceBoardLazy);

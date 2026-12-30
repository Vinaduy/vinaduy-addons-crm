# -*- coding: utf-8 -*-
"""Extension res.users — track số KH quá hạn + cờ block nhận lead mới."""
import base64
import binascii
import re
from datetime import date, timedelta

from odoo import SUPERUSER_ID, models, fields, api
from odoo.exceptions import AccessError, UserError


# Mặc định 3 — có thể đổi qua ir.config_parameter 'vd_crm_lead.overdue_block_threshold'
_DEFAULT_OVERDUE_THRESHOLD = 15

# Danh sách phòng ban chọn được trên thẻ (user spec 2026-06-13).
_VD_TEAM_SELECTION = [
    ('HCM1', 'HCM1'), ('HCM2', 'HCM2'), ('HN', 'HN'), ('HN2', 'HN2'),
    ('CTV', 'CTV'), ('VINADUY', 'VINADUY'),
    ('Lọc số', 'Lọc số'),   # bộ phận up số / quét số / gọi OMI (user 2026-09-10)
]

# 5 vai trò CRM — XML id nhóm, xếp từ CAO xuống THẤP (admin → CTV).
_VD_ROLE_GROUPS = [
    ('admin', 'vd_crm_lead.vd_crm_group_admin'),
    ('director', 'vd_crm_lead.vd_crm_group_deputy_director'),
    ('team_leader', 'vd_crm_lead.vd_crm_group_team_leader'),
    ('employee', 'vd_crm_lead.vd_crm_group_employee'),
    ('collaborator', 'vd_crm_lead.vd_crm_group_collaborator'),
    # THẤP NHẤT: chỉ chấm công (không có quyền CRM) — user spec 2026-09-21.
    ('attendance', 'vd_crm_lead.vd_crm_group_attendance'),
]
_VD_ROLE_RANK = {code: len(_VD_ROLE_GROUPS) - i for i, (code, _x) in enumerate(_VD_ROLE_GROUPS)}


class ResUsers(models.Model):
    _inherit = 'res.users'

    # Số KH có callback_date QUÁ HẠN (đã đến hạn gọi lại mà NV chưa xử lý)
    vd_overdue_lead_count = fields.Integer(
        string='KH quá hạn chăm sóc',
        compute='_compute_vd_overdue_count',
        help='Số lead có callback_date < bây giờ + chưa won/lost.',
    )
    # NV có được phân bổ lead MỚI không (block khi quá hạn > threshold)
    vd_can_receive_new_leads = fields.Boolean(
        string='Được nhận KH mới',
        compute='_compute_vd_overdue_count',
        help='False khi vd_overdue_lead_count > threshold (mặc định 15). '
             'Khi False, hệ thống round-robin sẽ skip NV này.',
    )
    vd_overdue_threshold = fields.Integer(
        string='Ngưỡng quá hạn',
        compute='_compute_vd_overdue_count',
        help='Lấy từ ir.config_parameter vd_crm_lead.overdue_block_threshold (default 3).',
    )
    # ẨN NV khỏi DASHBOARD (user 2026-10-12): bật = KHÔNG hiện NV này trong danh
    # sách NV / báo cáo hiệu suất trên dashboard quản lý (vd NV không có số). NV vẫn
    # tồn tại + vẫn nhận số bình thường — chỉ ẩn khỏi bảng dashboard cho gọn.
    vd_hide_from_dashboard = fields.Boolean(
        string='Ẩn khỏi dashboard', default=False)

    # ===== ⚙️ CÀI ĐẶT CÁ NHÂN trên dashboard NV (user 2026-12-23) =====
    # NV tự chọn MÀU CHỦ ĐẠO (mã màu trong bảng màu của dashboard, vd 'teal') + ẢNH
    # ĐẠI DIỆN (image_1920 chuẩn Odoo). Chỉ sửa được của CHÍNH MÌNH (vd_set_my_prefs).
    vd_ui_color = fields.Char(string='Màu giao diện CRM', copy=False)

    def _vd_avatar_tokens(self):
        """{user_id: mã đổi-ảnh} — '' nếu NV chưa đặt ảnh THẬT. Odoo tự tạo ảnh SVG
        chữ cái cho mọi NV mới → chỉ tính ảnh JPG/PNG. Mã = checksum ảnh 128px → đổi
        ảnh là đổi mã (URL ảnh mới, không dính cache trình duyệt)."""
        atts = self.env['ir.attachment'].sudo().search_read([
            ('res_model', '=', 'res.partner'), ('res_field', '=', 'image_128'),
            ('res_id', 'in', self.partner_id.ids),
            ('mimetype', 'in', ['image/jpeg', 'image/png', 'image/gif', 'image/webp'])],
            ['res_id', 'checksum'])
        by_partner = {a['res_id']: (a['checksum'] or '')[:12] for a in atts}
        return {u.id: by_partner.get(u.partner_id.id, '') for u in self}

    def _vd_prefs(self):
        self.ensure_one()
        return {'color': self.vd_ui_color or '', 'avatar': self._vd_avatar_tokens()[self.id]}

    @api.model
    def vd_my_prefs(self):
        return self.env.user._vd_prefs()

    @api.model
    def vd_set_my_prefs(self, color=None, avatar=None, user_id=None):
        """Đổi màu chủ đạo / ảnh đại diện CỦA CHÍNH MÌNH. Admin được đổi ẢNH cho NV
        khác (user_id). avatar: base64 JPG/PNG, '' = bỏ ảnh. Trả lại cài đặt mới."""
        target = self.env.user
        if user_id and user_id != target.id:
            if not (target._is_superuser() or target.has_group('vd_crm_lead.vd_crm_group_admin')):
                raise UserError('Chỉ admin được đổi ảnh cho nhân viên khác.')
            if color is not None:
                raise UserError('Màu chủ đạo do nhân viên tự chọn.')
            target = self.browse(user_id).exists()
            if not target:
                raise UserError('Không tìm thấy nhân viên.')
        vals = {}
        if color is not None:
            if color and not re.fullmatch(r'[a-z]{2,12}', color):
                raise UserError('Màu không hợp lệ.')
            vals['vd_ui_color'] = color or False
        if avatar is not None:
            if avatar:
                try:
                    raw = base64.b64decode(avatar, validate=True)
                except (binascii.Error, ValueError):
                    raise UserError('Ảnh không hợp lệ.')
                if not raw.startswith((b'\xff\xd8\xff', b'\x89PNG\r\n\x1a\n')):
                    raise UserError('Chỉ nhận ảnh JPG hoặc PNG.')
                if len(raw) > 5 * 1024 * 1024:
                    raise UserError('Ảnh quá lớn (tối đa 5MB).')
            vals['image_1920'] = avatar or False
        if vals:
            target.sudo().write(vals)
            self.env.flush_all()   # ảnh 128px (trường tính) ghi xong mới lấy được mã mới
        return target._vd_prefs()

    # ===== TEAM/PHÒNG BAN suy từ TÊN (user spec 2026-06-13) =====
    # Hệ thống lấy team theo TIỀN TỐ TÊN ("HCM1 - Tên" → HCM1), KHÔNG dùng
    # crm.team. Field này hiện rõ team để admin biết NV thuộc HN/HCM1/HCM2...
    # Phòng ban CHỌN ĐƯỢC (thẻ) — admin đổi thẻ = chuyển NV sang phòng ban khác.
    # Bỏ trống → tự suy từ tiền tố TÊN (tương thích NV cũ).
    vd_team = fields.Selection(
        _VD_TEAM_SELECTION, string='Phòng ban',
        help='Phòng ban của nhân viên. Đổi thẻ để chuyển NV sang phòng ban khác '
             '(KH + dashboard nhóm theo trường này). Bỏ trống = tự suy từ tiền tố TÊN.')
    # Mật khẩu GẦN NHẤT do admin/quản lý ĐẶT qua bảng Quản lý nhân viên
    # (user spec 2026-09-05). CHỈ admin/quản lý xem (groups). LƯU Ý: NV tự đổi
    # mật khẩu thì trường này KHÔNG cập nhật (không đọc được MK NV tự đổi).
    vd_admin_set_password = fields.Char(
        string='Mật khẩu admin cấp', copy=False,
        groups='sales_team.group_sale_manager,vd_crm_lead.vd_crm_group_team_leader,base.group_system',
        help='Mật khẩu gần nhất do admin/quản lý đặt cho NV. Chỉ admin/quản lý xem.')
    vd_team_label = fields.Char(
        string='Team', compute='_compute_vd_team_label',
        help='Phòng ban hiệu lực: ưu tiên thẻ "Phòng ban", nếu trống thì suy từ '
             'tiền tố TÊN ("HCM1 - Tên" → HCM1).')

    def _vd_autoset_team(self):
        """Gán vd_team từ tiền tố TÊN nếu CHƯA set (để record rule theo phòng ban
        luôn đúng cho NV mới / đổi tên). KHÔNG đè khi admin đã chọn thẻ thủ công."""
        import re
        valid = dict(_VD_TEAM_SELECTION)
        for u in self:
            if u.vd_team:
                continue
            m = re.match(r'^([A-ZĐ]+\d*)\s*[-–—]\s*', u.name or '')
            prefix = m.group(1) if m else ''
            if prefix in valid:
                u.sudo().vd_team = prefix

    def write(self, vals):
        res = super().write(vals)
        # Đổi TÊN mà chưa set thẻ phòng ban → tự suy lại từ tiền tố.
        if 'name' in vals and 'vd_team' not in vals:
            self._vd_autoset_team()
        return res

    @api.depends('name', 'vd_team', 'sale_team_id')
    def _compute_vd_team_label(self):
        import re
        for u in self:
            if u.vd_team:
                u.vd_team_label = u.vd_team
                continue
            m = re.match(r'^([A-ZĐ]+\d*)\s*[-–—]\s*', u.name or '')
            u.vd_team_label = (m.group(1) if m
                               else (u.sale_team_id.name if u.sale_team_id else 'KHÁC'))

    # ===== PHÂN QUYỀN CRM — chọn nhanh 1 trong 5 vai trò (đồng bộ nhóm) =====
    vd_crm_role = fields.Selection(
        [('attendance', '0. Chấm công (chỉ chấm công)'),
         ('collaborator', '1. Cộng tác viên'), ('employee', '2. Nhân viên'),
         ('team_leader', '3. Trưởng nhóm'), ('director', '4. Giám đốc'),
         ('admin', '5. Admin')],
        string='Phân quyền', compute='_compute_vd_crm_role',
        inverse='_inverse_vd_crm_role',
        help='Vai trò trong hệ thống CRM của VINADUY. Đổi để cấp/thu quyền — '
             'hệ thống tự đồng bộ nhóm bảo mật tương ứng.')

    @api.depends('groups_id')
    def _compute_vd_crm_role(self):
        refs = {code: self.env.ref(xid, raise_if_not_found=False)
                for code, xid in _VD_ROLE_GROUPS}
        for u in self:
            role = False
            for code, _xid in _VD_ROLE_GROUPS:  # CAO → THẤP, lấy vai trò cao nhất
                g = refs.get(code)
                if g and g in u.groups_id:
                    role = code
                    break
            u.vd_crm_role = role

    def _inverse_vd_crm_role(self):
        all_groups = self.env['res.groups']
        refs = {}
        for code, xid in _VD_ROLE_GROUPS:
            g = self.env.ref(xid, raise_if_not_found=False)
            refs[code] = g
            if g:
                all_groups |= g
        # Home action = Dashboard CRM cho mọi vai trò TRỪ Admin → đăng nhập vào
        # thẳng module CRM (user spec 2026-06-19). Admin giữ home mặc định (toàn
        # quyền, tự chọn app). Menu các app khác đã bị khoá về admin trong
        # menu_overrides.xml → NV/TN/GĐ chỉ còn CRM.
        dash = self.env.ref('vd_crm_lead.action_vd_crm_dashboard',
                            raise_if_not_found=False)
        # Tài khoản CHỈ CHẤM CÔNG → home = màn chấm công (không vào CRM).
        att_act = self.env.ref('vd_face_attendance.action_face_checkin',
                               raise_if_not_found=False)
        # Nhóm QUẢN LÝ chuẩn Odoo (group_sale_manager) = "thấy tất cả KH". CHỈ
        # Admin + Giám đốc mới có; Trưởng nhóm/NV/CTV KHÔNG (trưởng nhóm dùng
        # record rule theo phòng ban). Trước đây đổi GĐ→NV không gỡ nhóm này →
        # NV vẫn thấy tất cả + bị loại khỏi bảng hiệu suất (user 2026-09-07).
        mgr_g = self.env.ref('sales_team.group_sale_manager', raise_if_not_found=False)
        salesman_g = self.env.ref('sales_team.group_sale_salesman', raise_if_not_found=False)
        # Nhóm KÉO THEO (implied) được Odoo ghi thành liên kết thật, KHÔNG tự gỡ khi bỏ vai trò → hạ Admin
        # vẫn còn quyền hệ thống, hạ Giám đốc vẫn "thấy tất cả KH". Gỡ tường minh; nhóm nào vai trò mới vẫn
        # kéo theo thì Odoo tự gắn lại. Admin gốc không bao giờ bị gỡ quyền hệ thống.
        sys_gs = self.env.ref('base.group_system') | self.env.ref('base.group_erp_manager')
        all_leads_g = self.env.ref('sales_team.group_sale_salesman_all_leads', raise_if_not_found=False)
        root_ids = {SUPERUSER_ID, self.env.ref('base.user_admin').id}
        for u in self:
            if not u.vd_crm_role:
                continue
            target = refs.get(u.vd_crm_role)
            cmds = [(3, g.id) for g in all_groups]  # gỡ cả 5 vai trò trước
            if target:
                cmds.append((4, target.id))  # gán vai trò mới (tự kéo theo cấp dưới)
            if mgr_g:
                if u.vd_crm_role in ('admin', 'director'):
                    cmds.append((4, mgr_g.id))
                else:
                    cmds.append((3, mgr_g.id))  # gỡ manager cho TN/NV/CTV
            # CHẤM CÔNG: gỡ HẲN quyền sales (implied không tự gỡ khi bỏ vai trò)
            # → chỉ còn app Chấm công, KHÔNG thấy CRM.
            if salesman_g and u.vd_crm_role == 'attendance':
                cmds.append((3, salesman_g.id))
            if u.vd_crm_role != 'admin' and u.id not in root_ids:
                cmds += [(3, g.id) for g in sys_gs]
            if all_leads_g and u.vd_crm_role not in ('admin', 'director'):
                cmds.append((3, all_leads_g.id))
            vals = {'groups_id': cmds}
            if u.vd_crm_role == 'admin':
                vals['action_id'] = False
            elif u.vd_crm_role == 'attendance':
                vals['action_id'] = att_act.id if att_act else False
            elif dash:
                vals['action_id'] = dash.id
            u.sudo().write(vals)

    @api.model_create_multi
    def create(self, vals_list):
        """User spec 2026-06-13: NV tạo MỚI thường bị 'trần' (0 nhóm) → thành user
        portal (share=True) → KHÔNG đăng nhập backend được. Tự gán 5 nhóm NV chuẩn
        cho user mới KHÔNG có nhóm loại (internal/portal/public) → mặc định = NV
        nội bộ, đăng nhập được ngay. User portal/public CÓ CHỦ ĐÍCH (đã set nhóm)
        thì giữ nguyên."""
        users = super().create(vals_list)
        try:
            internal = self.env.ref('base.group_user', raise_if_not_found=False)
            portal = self.env.ref('base.group_portal', raise_if_not_found=False)
            public = self.env.ref('base.group_public', raise_if_not_found=False)
            # User spec 2026-06-14: KHÔNG cấp 'group_sale_salesman_all_leads' nữa
            # (vốn cho NV xem mọi lead). NV mới chỉ thấy KH của mình.
            nv_gids = []
            for x in ('base.group_user', 'sales_team.group_sale_salesman',
                      'vd_crm_lead.vd_crm_group_collaborator',
                      'vd_crm_lead.vd_crm_group_employee'):
                g = self.env.ref(x, raise_if_not_found=False)
                if g:
                    nv_gids.append(g.id)
            for u in users:
                has_type = ((internal and internal in u.groups_id)
                            or (portal and portal in u.groups_id)
                            or (public and public in u.groups_id))
                if not has_type and nv_gids:
                    u.sudo().write({'groups_id': [(4, gid) for gid in nv_gids]})
        except Exception:
            pass
        # Tự gán thẻ phòng ban từ tiền tố tên (record rule theo nhóm cần vd_team).
        users._vd_autoset_team()
        return users

    # ===== KHOÁ DO CHƯA TÌM VẤN ĐỀ (user spec 2026-06-01) =====
    # Khi > ngưỡng % KH (trong bảng THI CÔNG GẤP / XỬ LÝ VẤN ĐỀ) chưa có vấn đề
    # liên tục quá số ngày gia hạn → cron bật vd_problem_lock=True. Dashboard
    # chặn mở thẻ KHÁCH MỚI cho tới khi NV xử lý xong (cả 2 bảng <= ngưỡng).
    vd_problem_lock = fields.Boolean(
        string='Khoá do chưa tìm vấn đề', default=False, copy=False,
        help='True khi NV quá hạn xử lý "tìm vấn đề". Khi True dashboard chặn '
             'bấm mở KHÁCH MỚI. Tự gỡ khi NV xử lý xong (cả 2 bảng <= ngưỡng).',
    )
    vd_problem_find_since = fields.Datetime(
        string='Vi phạm tìm vấn đề từ', copy=False,
        help='Mốc NV bắt đầu vượt ngưỡng % KH chưa có vấn đề. Cron đếm từ đây '
             'để áp khoá sau số ngày gia hạn. Reset khi NV xử lý xong.',
    )
    # KHOÁ THEO TỪNG BẢNG (user spec 2026-06-05): "bảng nào vi phạm khoá bảng đó".
    # Quá hạn gia hạn mà bảng còn vượt ngưỡng -> khoá đúng bảng đó. CHỈ ADMIN GỠ
    # (NV không tự gỡ vì bảng bị khoá không bấm được). vd_problem_lock cũ giữ làm
    # cờ tổng (= urgent OR xlvd) cho tương thích chỗ khác.
    vd_pf_lock_urgent = fields.Boolean(
        string='Khoá bảng THI CÔNG GẤP', default=False, copy=False,
        help='True khi bảng THI CÔNG GẤP quá hạn tìm vấn đề. Chặn bấm cả bảng. '
             'Chỉ admin gỡ.',
    )
    vd_pf_lock_xlvd = fields.Boolean(
        string='Khoá bảng XỬ LÝ VẤN ĐỀ', default=False, copy=False,
        help='True khi bảng XỬ LÝ VẤN ĐỀ quá hạn tìm vấn đề. Chặn bấm cả bảng. '
             'Chỉ admin gỡ.',
    )
    # Mốc gia hạn RIÊNG từng bảng (đếm ngày để áp khoá). Admin gỡ khoá -> đặt
    # mốc sao cho CÒN ĐÚNG 1 NGÀY (user spec 2026-06-05: mở 1 ngày, không xử lý
    # thì tự khoá lại). Tách riêng để gỡ bảng này không ảnh hưởng bảng kia.
    vd_pf_since_urgent = fields.Datetime(string='Vi phạm THI CÔNG GẤP từ', copy=False)
    vd_pf_since_xlvd = fields.Datetime(string='Vi phạm XỬ LÝ VẤN ĐỀ từ', copy=False)

    # ===== MIỄN KHOÁ "CHỐT BÁO GIÁ" (admin cấp riêng cho 1 NV) =====
    # Khoá "chốt báo giá" (>3 KH báo giá chưa chốt) vốn KHÔNG có nút gỡ. Cờ này
    # cho admin mở khoá RIÊNG 1 NV mà KHÔNG đụng dữ liệu KH, không ảnh hưởng NV
    # khác (user spec 2026-08-08). Bỏ tick = khoá lại như thường.
    vd_quote_chot_lock_exempt = fields.Boolean(
        string='Miễn khoá chốt báo giá', default=True, copy=False,
        help='True = NV này KHÔNG bị khoá bảng Khách mới dù có >3 KH báo giá '
             'chưa chốt. Admin cấp riêng, không ảnh hưởng NV khác.',
    )

    # ===== NHẮC NHỞ NHÂN VIÊN — admin tick Lần 1..5 (user spec 2026-06-01) =====
    # Mỗi lần admin nhắc 1 NV thì tick lên 1 mức. Hiển thị ✓ cho mức 1..N + câu
    # nhắc tương ứng (admin chụp màn hình gửi NV). 0 = chưa nhắc lần nào.
    vd_reminder_level = fields.Integer(
        string='Mức nhắc nhở (0-5)', default=0, copy=False,
        help='Số lần admin đã nhắc NV xử lý KH tồn đọng (0..5). Set qua popover '
             'NHẮC NHỞ trên dashboard.',
    )

    # ===== HƯỚNG DẪN NÚT SOS — coachmark tự hiện cho NV (user spec 2026-06-03) =====
    # Bảng nhỏ hướng dẫn cách dùng nút SOS, neo vào 1 nút SOS. NV bấm "Đã đọc"
    # = 1 lần (chỉ tính 1 lần/ngày). Đủ 3 lần trên 3 NGÀY KHÁC NHAU → ẩn vĩnh
    # viễn. Default 0 → mọi NV (kể cả NV tạo mới) đều thấy lúc đầu.
    vd_sos_guide_ack_count = fields.Integer(
        string='Số ngày đã đọc hướng dẫn SOS', default=0, copy=False,
        help='Số NGÀY KHÁC NHAU NV đã bấm "Đã đọc" bảng hướng dẫn SOS. '
             '>= 3 thì ẩn hướng dẫn vĩnh viễn.',
    )
    vd_sos_guide_last_ack = fields.Date(
        string='Ngày đọc hướng dẫn SOS gần nhất', copy=False,
        help='Chỉ tính 1 lần/ngày — bấm "Đã đọc" lại trong cùng ngày không cộng thêm.',
    )

    @api.model
    def vd_sos_guide_should_show(self, user=None):
        """True nếu user còn phải xem hướng dẫn SOS: chưa đủ 3 ngày VÀ hôm nay
        chưa bấm 'Đã đọc'."""
        user = user or self.env.user
        today = fields.Date.context_today(self)
        return (user.vd_sos_guide_ack_count or 0) < 3 and user.vd_sos_guide_last_ack != today

    @api.model
    def vd_set_reminder_level(self, user_id, level):
        """Admin set mức nhắc nhở cho 1 NV (0..5). Trả mức mới."""
        try:
            level = max(0, min(5, int(level)))
        except (TypeError, ValueError):
            level = 0
        user = self.browse(int(user_id))
        if user.exists():
            user.sudo().vd_reminder_level = level
        return level

    @api.model
    def vd_recent_recordings(self, user_id, limit=100, min_seconds=180, offset=0):
        """Hover thẻ "Cuộc gọi tháng này" + mục Lịch sử gọi cột trái trang NV → trả:
          - stats: thống kê cuộc gọi THÁNG (tổng, % nghe máy, % >3', % >5').
          - recordings: ghi âm >= 3 phút (mỗi trang 100), kèm TÊN KH + TRẠNG THÁI.
          - total / page_size / offset: phục vụ phân trang (>100 thì trang 2,3...).
        """
        Call = self.env['stringee.call'].sudo()
        uid = int(user_id)
        # CHỈ 30 NGÀY GẦN NHẤT (user spec 2026-09-05).
        cutoff_30d = fields.Datetime.now() - timedelta(days=30)
        rec_dom = [
            ('user_id', '=', uid),
            ('duration', '>=', int(min_seconds)),
            ('recording_attachment_id', '!=', False),
            ('create_date', '>=', cutoff_30d),
        ]
        total_rec = Call.search_count(rec_dom)
        calls = Call.search(rec_dom, order='create_date desc',
                            limit=int(limit), offset=int(offset))
        today_local = fields.Date.context_today(self)
        res = []
        for c in calls:
            att = c.recording_attachment_id
            if not att:
                continue
            local_dt = fields.Datetime.context_timestamp(c, c.create_date) if c.create_date else None
            rec_day = local_dt.date() if local_dt else None
            days_ago = (today_local - rec_day).days if rec_day else 0
            lead = c.lead_id
            if lead:
                st = lead._vd_status_label_short()
                lead_name = lead.partner_name or lead.name or (c.callee_number or '—')
            else:
                st = {'label': '—', 'cls': 'none'}
                lead_name = c.callee_number or c.caller_number or '—'
            res.append({
                'id': c.id,
                'lead_id': lead.id if lead else False,
                'lead_name': lead_name,
                'status': st['label'],
                'status_cls': st['cls'],
                # gọi xong khách đã đủ thông tin báo giá chưa (cột trái trang NV)
                'info': bool(lead and lead.vd_intake_complete),
                'duration': c.duration or 0,
                'date': local_dt.strftime('%d/%m %H:%M') if local_dt else '',
                # Nhóm theo NGÀY + số ngày trước (user spec 2026-07-08).
                'time': local_dt.strftime('%H:%M') if local_dt else '',
                'day_key': rec_day.isoformat() if rec_day else '',
                'day_dm': rec_day.strftime('%d/%m') if rec_day else '',
                'days_ago': days_ago,
                'play_url': '/web/content/%s?download=false' % att.id,
                'download_url': '/web/content/%s?download=true' % att.id,
            })
        # ===== Thống kê cuộc gọi THÁNG hiện tại =====
        month_start = fields.Datetime.to_datetime(date.today().replace(day=1))
        base = [
            ('user_id', '=', uid),
            ('create_date', '>=', month_start),
            ('lead_id', '!=', False),
        ]
        # NGHE MÁY = tín hiệu KH thực sự bắt máy: state='answered' HOẶC có
        # answer_time (Stringee tự clear nếu answerDuration=0) HOẶC có file ghi âm
        # (Stringee chỉ record sau khi bắt máy). KHÔNG dùng duration>0 vì cuộc
        # KHÔNG nghe máy vẫn có duration = thời gian ĐỔ CHUÔNG → đếm nhầm
        # (bug user báo 2026-09-24). (over3/over5 vẫn dùng duration = thời lượng.)
        answered_dom = ['|', '|', ('state', '=', 'answered'),
                        ('answer_time', '!=', False),
                        ('recording_attachment_id', '!=', False)]
        total = Call.search_count(base)
        answered = Call.search_count(base + answered_dom)
        over3 = Call.search_count(base + [('duration', '>=', 180)])
        over5 = Call.search_count(base + [('duration', '>=', 300)])

        def _pct(x):
            return round(x / total * 100) if total else 0

        stats = {
            'total': total,
            'answered': answered, 'answered_pct': _pct(answered),
            'over3': over3, 'over3_pct': _pct(over3),
            'over5': over5, 'over5_pct': _pct(over5),
        }
        return {'stats': stats, 'recordings': res, 'total': total_rec,
                'page_size': int(limit), 'offset': int(offset)}

    # ===== TOGGLE NHẬN KH TỪ PANCAKE =====
    # Admin tự bật/tắt cho từng NV — độc lập với cờ quá hạn ở trên.
    vd_can_receive_pancake = fields.Boolean(
        string='Nhận số (tự động + thủ công)',
        default=True, tracking=True,
        help='Công tắc nhận số DUY NHẤT của NV. Tắt = DỪNG cả chia tự động '
             '(Pancake/TikTok/Facebook) LẪN chia thủ công (đẩy file/dán/round-robin). '
             'Đồng bộ giữa báo cáo dashboard và bảng Thêm KH mới.',
    )
    # ===== TOGGLE NHẬN SỐ THEO TỪNG NGUỒN (user spec 2026-09-16) =====
    # Admin bật/tắt riêng từng kênh cho mỗi NV — áp dụng CẢ chia tự động (Pancake)
    # LẪN chia thủ công. Kết hợp với vd_can_receive_pancake (công tắc tổng):
    # NV nhận số TikTok  <=> vd_can_receive_pancake AND vd_can_receive_tiktok.
    # NV nhận số Facebook <=> vd_can_receive_pancake AND vd_can_receive_facebook.
    vd_can_receive_tiktok = fields.Boolean(
        string='Nhận số TikTok', default=True, tracking=True,
        help='Tắt = NV này KHÔNG nhận số nguồn TikTok (cả tự động lẫn thủ công).')
    vd_can_receive_facebook = fields.Boolean(
        string='Nhận số Facebook', default=True, tracking=True,
        help='Tắt = NV này KHÔNG nhận số nguồn Facebook (cả tự động lẫn thủ công).')
    vd_can_receive_zalo = fields.Boolean(
        string='Nhận số Zalo', default=True, tracking=True,
        help='Tắt = NV này KHÔNG nhận số nguồn Zalo (cả tự động lẫn thủ công).')

    # ============ THÔNG TIN LÀM VIỆC — số tháng + năng lực ============
    vd_work_start_date = fields.Date(
        string='Ngày bắt đầu làm việc',
        default=fields.Date.context_today,
        help='Ngày NV chính thức bắt đầu làm việc. Mặc định = ngày tạo user, '
             'admin có thể chỉnh sửa lại đúng thực tế.',
    )
    vd_work_months = fields.Integer(
        string='Số tháng làm việc',
        compute='_compute_vd_work_months',
        help='Số tháng tính từ vd_work_start_date đến hôm nay.',
    )
    vd_capacity_level = fields.Selection(
        [
            ('trainee', '🌱 Tập sự'),
            ('junior',  '🌿 Junior'),
            ('mid',     '🌳 Trung cấp'),
            ('senior',  '🏆 Senior'),
            ('expert',  '⭐ Expert'),
        ],
        string='Năng lực',
        default='junior',
        help='Đánh giá năng lực NV — admin set thủ công theo kết quả review định kỳ.',
    )

    @api.depends('vd_work_start_date')
    def _compute_vd_work_months(self):
        today = date.today()
        for u in self:
            if not u.vd_work_start_date:
                u.vd_work_months = 0
                continue
            d = u.vd_work_start_date
            months = (today.year - d.year) * 12 + (today.month - d.month)
            if today.day < d.day:
                months -= 1
            u.vd_work_months = max(0, months)

    # ============ PERFORMANCE / BONUS — cơ cấu chỉ tiêu VINADUY 2026 ============
    vd_contracts_month = fields.Integer(
        string='HĐ chốt tháng này',
        compute='_compute_vd_performance',
        help='Số lead đã ký HĐ (stage WON + vd_contract_signed) trong tháng này.',
    )
    vd_contracts_year = fields.Integer(
        string='HĐ chốt năm này',
        compute='_compute_vd_performance',
    )
    vd_bonus_month = fields.Monetary(
        string='Thưởng tháng (đ)',
        compute='_compute_vd_performance',
        currency_field='company_currency',
        help='Tổng thưởng tháng này theo bậc thang HĐ — file cơ cấu chỉ tiêu 2026.',
    )
    vd_target_month = fields.Integer(
        string='Chỉ tiêu/tháng', default=2,
        help='Chỉ tiêu cá nhân tối thiểu: 2 HĐ/tháng = 20 HĐ/năm.',
    )
    vd_perf_pct = fields.Float(
        string='% Hoàn thành tháng',
        compute='_compute_vd_performance',
        digits=(5, 1),
    )
    company_currency = fields.Many2one(
        'res.currency', compute='_compute_vd_performance',
        string='Currency (compute helper)',
    )

    @api.depends_context('uid')
    def _compute_vd_performance(self):
        """Tính HĐ chốt + bonus theo cơ cấu chỉ tiêu 2026.

        Bonus tiers (đã gồm 500k nóng/HĐ):
          HĐ #1 = 3,500,000đ
          HĐ #2 = 5,500,000đ  (tổng 9M)
          HĐ #3 = 7,500,000đ  (tổng 16.5M — đạt chỉ tiêu 3 HĐ)
          HĐ #4 = 8,500,000đ  (tổng 25M — vượt)
          HĐ #5 = 9,500,000đ  (tổng 34.5M — siêu vượt)
          HĐ #6+ = 9,500,000đ each
        """
        from datetime import date
        today = date.today()
        month_start = today.replace(day=1)
        year_start = today.replace(month=1, day=1)
        Lead = self.env['crm.lead'].sudo()
        vnd = self.env['res.currency'].sudo().search([('name', '=', 'VND')], limit=1) \
              or self.env.company.currency_id
        for user in self:
            cnt_month = Lead.search_count([
                ('user_id', '=', user.id),
                ('vd_contract_signed', '=', True),
                ('vd_contract_sign_date', '>=', month_start),
            ])
            cnt_year = Lead.search_count([
                ('user_id', '=', user.id),
                ('vd_contract_signed', '=', True),
                ('vd_contract_sign_date', '>=', year_start),
            ])
            user.vd_contracts_month = cnt_month
            user.vd_contracts_year = cnt_year
            user.vd_bonus_month = self._vd_calc_nv_bonus(cnt_month)
            target = user.vd_target_month or 2
            user.vd_perf_pct = (cnt_month / target * 100.0) if target else 0.0
            user.company_currency = vnd

    @api.model
    def _vd_calc_nv_bonus(self, n_contracts):
        """Bậc thang thưởng NV — ĐỌC TỪ CẤU HÌNH 'Thưởng cá nhân' (vd.bonus.personal).
        Cumulative: cộng dồn mốc của từng HĐ. HĐ vượt quá mốc cấu hình cao nhất →
        dùng mức của mốc cao nhất. Chưa cấu hình → fallback mốc cũ."""
        n = n_contracts or 0
        if n <= 0:
            return 0
        recs = self.env['vd.bonus.personal'].sudo().search([], order='contract_no')
        if recs:
            tiers = {r.contract_no: r.amount for r in recs}
            max_no = max(tiers)
            top = tiers[max_no]
            return sum(tiers.get(i, top) for i in range(1, n + 1))
        # Fallback khi CHƯA cấu hình mốc nào.
        TIERS = {1: 3_500_000, 2: 5_500_000, 3: 7_500_000, 4: 8_500_000, 5: 9_500_000}
        DEFAULT_HIGH = 9_500_000
        return sum(TIERS.get(i, DEFAULT_HIGH) for i in range(1, n + 1))

    @api.depends_context('uid')
    def _compute_vd_overdue_count(self):
        Lead = self.env['crm.lead'].sudo()
        now = fields.Datetime.now()
        threshold = int(
            self.env['ir.config_parameter'].sudo().get_param(
                'vd_crm_lead.overdue_block_threshold', _DEFAULT_OVERDUE_THRESHOLD,
            ) or _DEFAULT_OVERDUE_THRESHOLD
        )
        for user in self:
            cnt = Lead.search_count([
                ('user_id', '=', user.id),
                ('callback_date', '<', now),
                ('stage_is_won', '=', False),
                ('stage_is_lost', '=', False),
            ])
            user.vd_overdue_lead_count = cnt
            user.vd_overdue_threshold = threshold
            user.vd_can_receive_new_leads = cnt <= threshold

    @api.model
    def _vd_pick_next_assignee(self, exclude_user_ids=None, preferred_team_id=None, source=None, platform=None):
        """Round-robin: chọn NV tiếp theo được nhận lead mới.

        Logic:
        1. Lấy NV thuộc vd_crm_group_employee (active, not share)
        2. LOẠI mọi user có vai trò cao hơn (Trưởng nhóm / Phó GĐ / Admin) —
           lead phải xuống tay NV thuần, không phân cho lãnh đạo
        3. Filter: chỉ giữ NV có vd_can_receive_new_leads = True
        4. Nếu source='pancake' → thêm filter vd_can_receive_pancake = True
        5. CHIA ĐỀU TRONG NGÀY (user spec 2026-06-20): chọn NV được chia ÍT KHÁCH
           NHẤT HÔM NAY (giờ VN). Hoà → NV tải active ít hơn, rồi id nhỏ hơn.
        6. Trả về user record, hoặc empty nếu KHÔNG có NV nào eligible

        :param exclude_user_ids: list user IDs để loại trừ (vd: NV vừa được phân lead trước)
        :param preferred_team_id: nếu set, ưu tiên NV thuộc team này.
        :param source: 'pancake' khi lead đến từ Pancake webhook — áp thêm filter
                       vd_can_receive_pancake để admin có thể tắt riêng kênh này
                       cho từng NV mà không ảnh hưởng kênh khác.
        """
        # Pool ban đầu: tất cả sales NV (group_sale_salesman của Odoo gốc — tương
        # ứng với "NV Sale" đã được setup từ trước). Sau đó LOẠI những user có
        # vai trò cao hơn trong VD CRM phân quyền (Trưởng nhóm / Phó GĐ / Admin)
        # — lead Pancake không phân cho lãnh đạo.
        domain = [
            ('share', '=', False),
            ('active', '=', True),
            ('groups_id', 'in', self.env.ref('sales_team.group_sale_salesman').id),
        ]
        if exclude_user_ids:
            domain.append(('id', 'not in', list(exclude_user_ids)))
        candidates = self.sudo().search(domain)
        if source == 'pancake':
            # Pancake (user spec 2026-06-30): Trưởng nhóm / Giám đốc CŨNG nhận số
            # nếu đang BẬT — chỉ loại admin kỹ thuật. Union thêm họ (có thể không
            # nằm trong group_sale_salesman) rồi loại admin/system.
            bosses = self.sudo().search([
                ('share', '=', False), ('active', '=', True),
            ]).filtered(lambda u: u.vd_crm_role in ('team_leader', 'director'))
            if exclude_user_ids:
                _ex = set(exclude_user_ids)
                bosses = bosses.filtered(lambda u: u.id not in _ex)
            candidates = (candidates | bosses).filtered(
                lambda u: not (u._is_admin() or u.has_group('base.group_system')))
        else:
            # Kênh KHÁC: lead không phân cho lãnh đạo → loại Trưởng nhóm/Phó GĐ/Admin.
            candidates = candidates.filtered(
                lambda u: not u.has_group('vd_crm_lead.vd_crm_group_team_leader')
            )
        if preferred_team_id:
            team_members = candidates.filtered(
                lambda u: preferred_team_id in u.sale_team_id.ids if u.sale_team_id else False
            )
            if team_members:
                candidates = team_members
        Lead = self.env['crm.lead'].sudo()
        if source == 'pancake':
            # CHIA ĐỀU TUYỆT ĐỐI cho KH TikTok/Facebook (user spec 2026-06-23):
            # kênh Pancake CHỈ phụ thuộc nút BẬT/TẮT thủ công vd_can_receive_pancake
            # (admin tự tắt NV quá tải/nghỉ ngay trong báo cáo chia số). KHÔNG áp
            # cổng quá hạn / chặn tồn → để MỌI NV đang BẬT đều nhận đều như nhau.
            eligible = candidates.filtered('vd_can_receive_pancake')
            # LỌC THEO NGUỒN (user spec 2026-09-16): TikTok chỉ chia cho NV bật
            # 'Nhận TikTok'; Facebook chỉ cho NV bật 'Nhận Facebook'. platform lấy
            # từ trang Pancake (vd.pancake.page.platform) truyền vào.
            if platform == 'tiktok':
                eligible = eligible.filtered('vd_can_receive_tiktok')
            elif platform == 'facebook':
                eligible = eligible.filtered('vd_can_receive_facebook')
            elif platform == 'zalo':
                eligible = eligible.filtered('vd_can_receive_zalo')
            if not eligible:
                return self.env['res.users']  # empty
            # CHIA ĐỀU TẤT CẢ (user 2026-10-10): cân bằng theo TỔNG số KH đã chia
            # HÔM NAY (mọi nguồn: quét + Pancake) → NV nào hôm nay đã nhận nhiều
            # (kể cả số quét) thì nhận auto ít hơn → cuối ngày TỔNG ~ bằng nhau,
            # KHÔNG để người nhiều người ít. Hoà → tải active ít hơn, rồi id nhỏ.
            today_map = Lead._vd_today_assigned_count_map(eligible.ids)
        else:
            # Kênh KHÁC (nhập tay / auto nội bộ): giữ cổng quá hạn + chặn tồn.
            # ĐỒNG BỘ (user spec 2026-07-24): công tắc vd_can_receive_pancake giờ
            # là công tắc nhận số DUY NHẤT — tắt NV = tắt cả tự động LẪN thủ công.
            eligible = candidates.filtered(
                lambda u: u.vd_can_receive_new_leads and u.vd_can_receive_pancake)
            if not eligible:
                return self.env['res.users']  # empty
            # CHẶN CHIA SỐ (user spec 2026-06-12): loại NV đang tồn >= ngưỡng KH
            # mới CHƯA gọi. Nếu TẤT CẢ đều đầy → fallback chọn NV ÍT tồn nhất
            # (auto KHÔNG được rớt lead).
            threshold = Lead._vd_distribute_block_threshold()
            if threshold > 0:
                uncalled = Lead._vd_uncalled_new_count_map(eligible.ids)
                with_cap = eligible.filtered(
                    lambda u: uncalled.get(u.id, 0) < threshold)
                if with_cap:
                    eligible = with_cap
                else:
                    return min(eligible, key=lambda u: uncalled.get(u.id, 0))
            # CHIA ĐỀU TRONG NGÀY (user spec 2026-06-20): NV ít số nhất hôm nay.
            today_map = Lead._vd_today_assigned_count_map(eligible.ids)

        # TIÊU CHÍ: (1) ít số hôm nay nhất → cuối ngày mọi NV ~ bằng nhau. (2) HOÀ →
        # XOAY VÒNG công bằng: NV LÂU NHẤT chưa được chia (lần cuối nhận cũ nhất /
        # chưa nhận hôm nay = ưu tiên) → KHÔNG ai bị dồn/hụt. Bỏ 'active_load' cũ
        # (ưu tiên NV tồn ít → NV tồn ít LUÔN thắng hoà → ngày nào cũng nhận nhiều
        # nhất, lệch; user 2026-10-16 muốn chia đều TUYỆT ĐỐI, không theo tồn).
        last_map = Lead._vd_last_assigned_at_map(eligible.ids)
        import datetime as _dtm
        far_past = _dtm.datetime(2000, 1, 1)
        return min(eligible, key=lambda u: (
            today_map.get(u.id, 0), last_map.get(u.id) or far_past, u.id))

    # ============================================================
    # BẢNG QUẢN LÝ NHÂN VIÊN — 2 cột kéo thả (đang hoạt động / nghỉ-tạm dừng)
    # ============================================================
    _VD_TEAM_COLOR = {
        'HCM1': '#228be6', 'HCM2': '#15aabf', 'HCM3': '#0ca678',
        'HN': '#fa5252', 'QN': '#f59f00', 'CTV': '#12b886',
        'VINADUY': '#7048e8', 'Lọc số': '#e8590c', 'KHÁC': '#868e96',
    }
    _VD_ROLE_LABEL = {
        'admin': 'Admin', 'director': 'Phó GĐ', 'team_leader': 'Trưởng nhóm',
        'employee': 'Nhân viên', 'collaborator': 'CTV', 'attendance': 'Chấm công',
    }

    def _vd_board_card(self, lead_count=0):
        """Dict 1 thẻ NV cho bảng quản lý. lead_count = số KH đang quản lý."""
        self.ensure_one()
        import re as _re
        full = self.name or self.login or ''
        # Bỏ tiền tố team "HCM2 - " để lấy tên thuần.
        m = _re.match(r'^\s*[A-Za-zÀ-ỹ0-9]+\s*-\s*(.+)$', full)
        pure = (m.group(1) if m else full).strip()
        # Mã icon = chữ cái đầu của 2-3 từ cuối (vd "Mai Thị Thao" → "MTT").
        words = [w for w in _re.split(r'\s+', pure) if w]
        code = ''.join(w[0] for w in words[-3:]).upper() if words else (self.login or '?')[:3].upper()
        team = self.vd_team_label or 'KHÁC'
        role = self.vd_crm_role or 'employee'
        # Lọc số (Quỳnh Anh) → chức vụ hiển thị "Tổng hợp" (user 2026-10-12).
        role_label = ('Tổng hợp' if team == 'Lọc số'
                      else self._VD_ROLE_LABEL.get(role, 'Nhân viên'))
        # NHÓM 3 TAB (user 2026-10-12): HCM (HCM*), HN (HN*), còn lại → Khác.
        if team.startswith('HCM'):
            group = 'HCM'
        elif team.startswith('HN'):
            group = 'HN'
        else:
            group = 'Khác'
        return {
            'id': self.id,
            'name': pure or full,
            'code': code or '?',
            'team': team,
            'group': group,
            'team_color': self._VD_TEAM_COLOR.get(team, '#868e96'),
            'role': role,
            'role_label': role_label,
            'is_leader': role in ('team_leader', 'director'),
            'login': self.login or '',
            'active': bool(self.active),
            'lead_count': lead_count,
            'hidden': bool(self.vd_hide_from_dashboard),
        }

    @api.model
    def vd_user_board_data(self):
        """Dữ liệu 2 bảng: NV đang hoạt động vs nghỉ việc/tạm dừng (archived).
        Chỉ NV nội bộ (share=False). Sắp theo team rồi tên."""
        users = self.sudo().with_context(active_test=False).search([
            ('share', '=', False),
        ])
        # Số KH mỗi NV ĐANG QUẢN LÝ = lead CHƯA chốt & CHƯA hủy (bỏ won/lost) —
        # user 2026-10-12: trước đây đếm MỌI lead (gồm đã chốt/hủy) nên NV không còn
        # khách active vẫn hiện số. Gộp 1 query read_group.
        counts = {}
        groups = self.env['crm.lead'].sudo().read_group(
            [('user_id', 'in', users.ids),
             ('stage_is_won', '=', False), ('stage_is_lost', '=', False)],
            ['user_id'], ['user_id'],
        )
        for g in groups:
            if g.get('user_id'):
                counts[g['user_id'][0]] = g['user_id_count']
        working, off = [], []
        for u in users:
            (working if u.active else off).append(
                u._vd_board_card(lead_count=counts.get(u.id, 0)))
        keyf = lambda c: (c['team'], c['name'].lower())
        return {
            'working': sorted(working, key=keyf),
            'off': sorted(off, key=keyf),
        }

    @api.model
    def vd_set_user_active(self, user_id, working):
        """Kéo thẻ giữa 2 bảng → archive/unarchive NV. Chỉ admin/quản lý.
        KHÔNG cho tự archive chính mình hoặc tài khoản admin gốc."""
        caller = self.env.user
        allowed = (
            caller._is_admin()
            or caller.has_group('sales_team.group_sale_manager')
            or caller.has_group('vd_crm_lead.vd_crm_group_team_leader')
        )
        if not allowed:
            raise AccessError('Chỉ admin / quản lý mới được đổi trạng thái nhân viên.')
        target = self.sudo().with_context(active_test=False).browse(int(user_id))
        if not target.exists():
            return False
        self._vd_board_check_target(target)
        want = bool(working)
        if not want:
            # Chặn archive admin gốc + chính mình → tránh tự khoá.
            if target.id in (SUPERUSER_ID, caller.id):
                raise UserError('Không thể tạm dừng tài khoản admin gốc hoặc chính bạn.')
            # CHO NGHỈ VIỆC → TỰ CHIA LẠI khách ĐANG LÀM cho NV khác (user 2026-10-12).
            # Khách active, chưa chốt/chưa hủy → rải CÂN BẰNG (theo tải hiện tại) cho
            # các NV sale khác đang BẬT nhận số. KHÔNG chặn nghỉ việc nữa. Khách đã
            # chốt (won) giữ lịch sử; khách hủy/lost đã archive sẵn.
            Lead = self.env['crm.lead'].sudo()
            working_leads = Lead.search([
                ('user_id', '=', target.id),
                ('stage_is_won', '=', False),
                ('stage_is_lost', '=', False),
            ])
            if working_leads:
                salesman = self.env.ref('sales_team.group_sale_salesman').id
                eligible = self.sudo().search([
                    ('share', '=', False), ('active', '=', True),
                    ('id', '!=', target.id),
                    ('groups_id', 'in', salesman),
                ]).filtered(
                    lambda u: not u.has_group('vd_crm_lead.vd_crm_group_team_leader'))
                # Ưu tiên NV đang BẬT nhận Pancake; không có ai bật → mọi NV sale.
                enabled = eligible.filtered('vd_can_receive_pancake')
                targets = enabled or eligible
                if targets:
                    tids = targets.ids
                    load = {u.id: Lead.search_count([
                        ('user_id', '=', u.id),
                        ('stage_is_won', '=', False),
                        ('stage_is_lost', '=', False)]) for u in targets}
                    from collections import defaultdict
                    buckets = defaultdict(list)
                    for lead in working_leads:
                        best = min(tids, key=lambda i: (load[i], i))
                        buckets[best].append(lead.id)
                        load[best] += 1
                    for uid, lead_ids in buckets.items():
                        Lead.browse(lead_ids).write({'user_id': uid})
                else:
                    # Không còn NV nào nhận → đành gỡ về trống (hiếm).
                    working_leads.write({'user_id': False})
        target.write({'active': want})
        return want

    @api.model
    def vd_board_toggle_dashboard(self, user_id):
        """Bật/tắt HIỂN THỊ NV trên dashboard (user 2026-10-12). Trả trạng thái
        hidden mới. Chỉ admin/quản lý."""
        self._vd_board_check_manager()
        u = self.sudo().with_context(active_test=False).browse(int(user_id))
        if not u.exists():
            return False
        u.vd_hide_from_dashboard = not u.vd_hide_from_dashboard
        return bool(u.vd_hide_from_dashboard)

    def _vd_board_check_manager(self):
        """Chỉ admin / quản lý được sửa NV."""
        caller = self.env.user
        allowed = (
            caller._is_admin()
            or caller.has_group('sales_team.group_sale_manager')
            or caller.has_group('vd_crm_lead.vd_crm_group_team_leader')
        )
        if not allowed:
            raise AccessError('Chỉ admin / quản lý mới được sửa nhân viên.')

    def _vd_board_check_target(self, target=None, role=None):
        """Admin toàn quyền. Trưởng nhóm / Giám đốc chỉ quản NV DƯỚI mình: không tự đổi vai trò của mình,
        không cấp vai trò ngang/trên mình, không mở/sửa tài khoản ngang/trên mình (mật khẩu admin...)."""
        caller = self.env.user   # bản sudo → xét quyền bằng nhóm, không bằng env.su của nó
        if self.env.su or caller._is_admin():
            return
        my = _VD_ROLE_RANK.get(caller.vd_crm_role, 0)
        if target and role == target.vd_crm_role:
            role = None   # popup gửi lại vai trò cũ = không đổi
        bad = bool(role) and (_VD_ROLE_RANK.get(role, my) >= my or bool(target and target.id == caller.id))
        if target and target.id != caller.id:
            bad = bad or target._is_admin() or _VD_ROLE_RANK.get(target.vd_crm_role, 0) >= my
        if bad:
            raise AccessError('Chỉ được quản lý nhân viên cấp dưới mình.')

    @api.model
    def vd_board_load_user(self, user_id):
        """Nạp thông tin 1 NV để SỬA trong popup (user spec 2026-09-05):
        tên, đăng nhập, email, chức vụ, phòng ban + danh sách lựa chọn."""
        self._vd_board_check_manager()
        u = self.sudo().with_context(active_test=False).browse(int(user_id))
        if not u.exists():
            return {}
        self._vd_board_check_target(u)
        role_opts, team_opts = self._vd_board_role_team_options()
        return {
            'id': u.id,
            'name': u.name or '',
            'login': u.login or '',
            'email': u.email or '',
            'role': u.vd_crm_role or 'employee',
            'team': u.vd_team or '',
            'active': bool(u.active),
            'admin_password': u.vd_admin_set_password or '',
            'role_options': role_opts,
            'team_options': team_opts,
        }

    def _vd_board_role_team_options(self):
        """Danh sách chọn Chức vụ + Phòng ban cho popup (dùng chung sửa/thêm)."""
        role_opts = [{'value': k, 'label': v}
                     for k, v in self._fields['vd_crm_role'].selection]
        team_sel = self._fields['vd_team'].selection
        if callable(team_sel):
            team_sel = team_sel(self)
        team_opts = [{'value': k, 'label': v} for k, v in team_sel]
        return role_opts, team_opts

    @api.model
    def vd_board_new_defaults(self):
        """Lựa chọn Chức vụ + Phòng ban cho popup THÊM NV mới."""
        self._vd_board_check_manager()
        role_opts, team_opts = self._vd_board_role_team_options()
        return {'role_options': role_opts, 'team_options': team_opts}

    @api.model
    def vd_board_create_user(self, vals):
        """Tạo NV mới từ popup đơn giản. vals:
        {name, login, email, role, team, new_password}."""
        self._vd_board_check_manager()
        self._vd_board_check_target(role=vals.get('role') or 'employee')
        name = (vals.get('name') or '').strip()
        login = (vals.get('login') or '').strip()
        pw = (vals.get('new_password') or '').strip()
        if not name:
            raise UserError('Nhập tên nhân viên.')
        if not login:
            raise UserError('Nhập tên đăng nhập.')
        if len(pw) < 6:
            raise UserError('Mật khẩu đăng nhập tối thiểu 6 ký tự.')
        if self.sudo().with_context(active_test=False).search_count(
                [('login', '=', login)]):
            raise UserError('Tên đăng nhập "%s" đã tồn tại — chọn tên khác.' % login)
        create_vals = {
            'name': name,
            'login': login,
            'email': (vals.get('email') or '').strip() or False,
            'password': pw,
            'vd_admin_set_password': pw,
            'vd_crm_role': vals.get('role') or 'employee',
        }
        if vals.get('team'):
            create_vals['vd_team'] = vals['team']
        u = self.sudo().create(create_vals)
        return u._vd_board_card(lead_count=0)

    @api.model
    def vd_board_delete_user(self, user_id):
        """XÓA HẲN 1 NV — chỉ tài khoản CHƯA có dữ liệu. Còn khách / admin gốc /
        chính mình → chặn, khuyên dùng 'Cho nghỉ việc'."""
        self._vd_board_check_manager()
        u = self.sudo().with_context(active_test=False).browse(int(user_id))
        if not u.exists():
            return True
        self._vd_board_check_target(u)
        if u.id in (SUPERUSER_ID, self.env.uid):
            raise UserError('Không thể xóa tài khoản admin gốc hoặc chính bạn.')
        n = self.env['crm.lead'].sudo().with_context(active_test=False).search_count(
            [('user_id', '=', u.id)])
        if n:
            raise UserError(
                'Không thể XÓA: %s còn %d khách. Hãy chuyển hết khách sang NV khác, '
                'hoặc dùng "Cho nghỉ việc" để tạm dừng.' % (u.name, n))
        try:
            with self.env.cr.savepoint():
                u.unlink()
        except Exception:
            raise UserError(
                'Tài khoản này đã phát sinh dữ liệu nên không xóa được. '
                'Hãy dùng "Cho nghỉ việc" để tạm dừng thay vì xóa.')
        return True

    @api.model
    def vd_board_save_user(self, user_id, vals):
        """Lưu thông tin NV từ popup + đổi mật khẩu (nếu có). vals:
        {name, login, email, role, team, new_password}. (user 2026-09-05)"""
        self._vd_board_check_manager()
        u = self.sudo().with_context(active_test=False).browse(int(user_id))
        if not u.exists():
            raise UserError('Không tìm thấy nhân viên.')
        self._vd_board_check_target(u, vals.get('role'))
        write_vals = {}
        if 'name' in vals:
            write_vals['name'] = (vals.get('name') or '').strip()
        if 'login' in vals and (vals.get('login') or '').strip():
            write_vals['login'] = vals['login'].strip()
        if 'email' in vals:
            write_vals['email'] = (vals.get('email') or '').strip() or False
        if vals.get('role'):
            write_vals['vd_crm_role'] = vals['role']
        if 'team' in vals:
            write_vals['vd_team'] = vals.get('team') or False
        if write_vals:
            u.write(write_vals)
        pw = (vals.get('new_password') or '').strip()
        if pw:
            if len(pw) < 6:
                raise UserError('Mật khẩu mới tối thiểu 6 ký tự.')
            # Đặt mật khẩu + LƯU LẠI bản admin cấp để admin xem lại (user 2026-09-05).
            u.write({'password': pw, 'vd_admin_set_password': pw})
        return u._vd_board_card(
            lead_count=self.env['crm.lead'].sudo().search_count(
                [('user_id', '=', u.id)]))

    @api.model
    def vd_board_purge_resigned(self):
        """XÓA HẲN mọi NV đã nghỉ việc (archived, share=False). Bỏ qua admin gốc /
        chính mình / ai còn dữ liệu (unlink fail → giữ lại). Trả {deleted, skipped}."""
        self._vd_board_check_manager()
        from odoo import SUPERUSER_ID
        users = self.sudo().with_context(active_test=False).search([
            ('share', '=', False), ('active', '=', False),
        ])
        deleted = skipped = 0
        for u in users:
            if u.id in (SUPERUSER_ID, self.env.uid):
                skipped += 1
                continue
            try:
                with self.env.cr.savepoint():
                    u.unlink()
                deleted += 1
            except Exception:
                skipped += 1   # còn khách / dữ liệu → giữ lại (archive)
        return {'deleted': deleted, 'skipped': skipped}

    @api.model
    def vd_toggle_pancake_receive(self, user_id):
        """BẬT/TẮT nhận KH Pancake cho 1 NV (gọi từ nút trên báo cáo chia số).
        Chỉ admin / quản lý CRM được phép. Trả về trạng thái mới (bool)."""
        caller = self.env.user
        allowed = (
            caller._is_admin()
            or caller.has_group('sales_team.group_sale_manager')
            or caller.has_group('vd_crm_lead.vd_crm_group_team_leader')
        )
        if not allowed:
            from odoo.exceptions import AccessError
            raise AccessError('Chỉ admin / quản lý mới được bật/tắt nhận số Pancake.')
        target = self.sudo().browse(int(user_id))
        if not target.exists():
            return False
        new_val = not bool(target.vd_can_receive_pancake)
        target.write({'vd_can_receive_pancake': new_val})
        return new_val

    def _vd_check_toggle_perm(self):
        """Chỉ admin / quản lý CRM được bật/tắt nhận số."""
        caller = self.env.user
        allowed = (
            caller._is_admin()
            or caller.has_group('sales_team.group_sale_manager')
            or caller.has_group('vd_crm_lead.vd_crm_group_team_leader')
        )
        if not allowed:
            from odoo.exceptions import AccessError
            raise AccessError('Chỉ admin / quản lý mới được bật/tắt nhận số.')

    @api.model
    def vd_toggle_tiktok_receive(self, user_id):
        """BẬT/TẮT nhận số TikTok cho 1 NV (nút trên báo cáo chia số). Trả trạng
        thái mới (bool). user spec 2026-09-16."""
        self._vd_check_toggle_perm()
        target = self.sudo().browse(int(user_id))
        if not target.exists():
            return False
        new_val = not bool(target.vd_can_receive_tiktok)
        target.write({'vd_can_receive_tiktok': new_val})
        return new_val

    @api.model
    def vd_toggle_facebook_receive(self, user_id):
        """BẬT/TẮT nhận số Facebook cho 1 NV (nút trên báo cáo chia số). Trả trạng
        thái mới (bool). user spec 2026-09-16."""
        self._vd_check_toggle_perm()
        target = self.sudo().browse(int(user_id))
        if not target.exists():
            return False
        new_val = not bool(target.vd_can_receive_facebook)
        target.write({'vd_can_receive_facebook': new_val})
        return new_val

    @api.model
    def vd_toggle_zalo_receive(self, user_id):
        """BẬT/TẮT nhận số Zalo cho 1 NV (nút trên báo cáo chia số). Trả trạng
        thái mới (bool). user spec 2026-09-28."""
        self._vd_check_toggle_perm()
        target = self.sudo().browse(int(user_id))
        if not target.exists():
            return False
        new_val = not bool(target.vd_can_receive_zalo)
        target.write({'vd_can_receive_zalo': new_val})
        return new_val

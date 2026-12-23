# -*- coding: utf-8 -*-
"""Lưu MỌI hội thoại Pancake — kể cả khách CHƯA cho số điện thoại.

Mục đích: đo TỶ LỆ XIN SỐ = (số hội thoại có SĐT) / (tổng hội thoại khách nhắn).
Trước đây webhook Pancake gặp tin không có SĐT thì chỉ log rồi bỏ → không đếm
được lượng khách mới nhắn tin. Model này lưu lại để báo cáo CHIA SỐ hiển thị
tỷ lệ xin số theo từng nền tảng (TikTok / Facebook).

Mỗi (page_id, conversation_id) = 1 dòng. Webhook gọi _vd_touch() cho mỗi tin
nhắn KHÁCH gửi (idempotent). Khi KH để lại SĐT → has_phone=True + gắn lead_id.
"""
from odoo import api, fields, models


class VdPancakeConversation(models.Model):
    _name = 'vd.pancake.conversation'
    _description = 'Hội thoại Pancake (đo tỷ lệ xin số)'
    _order = 'last_message_at desc, id desc'

    page_id = fields.Many2one(
        'vd.pancake.page', string='Page', required=True,
        ondelete='cascade', index=True,
    )
    platform = fields.Selection(related='page_id.platform', store=True, index=True)
    conversation_id = fields.Char(string='Conversation ID', required=True, index=True)
    customer_id = fields.Char(string='Customer ID')
    customer_name = fields.Char(string='Tên khách')
    first_message_at = fields.Datetime(
        string='Tin đầu tiên', index=True, default=fields.Datetime.now,
        help='Lúc khách nhắn tin LẦN ĐẦU — dùng để đếm hội thoại mới theo ngày.',
    )
    last_message_at = fields.Datetime(string='Tin gần nhất')
    msg_count = fields.Integer(string='Số tin', default=0)
    has_phone = fields.Boolean(string='Đã cho SĐT', index=True)
    phone = fields.Char(string='SĐT')
    lead_id = fields.Many2one('crm.lead', string='Lead', ondelete='set null', index=True)

    _sql_constraints = [
        ('uniq_page_conv', 'unique(page_id, conversation_id)',
         'Mỗi hội thoại Pancake chỉ lưu 1 dòng.'),
    ]

    @api.model
    def _vd_touch(self, page, conv_id, customer_id=None, customer_name=None,
                  phone=None, lead=None, create_if_missing=True, when=None):
        """Upsert 1 hội thoại — idempotent theo (page, conv_id). An toàn để gọi
        mỗi event: chỉ NÂNG CẤP has_phone/lead khi có dữ liệu mới, không hạ cấp.

        create_if_missing=False → CHỈ cập nhật bản ghi đã có, KHÔNG tạo mới. Dùng
        cho luồng SYNC/CRON (kéo API): "khách nhắn" (mẫu số tỷ lệ) phải do WEBHOOK
        thời-gian-thực quyết định — webhook đã _vd_touch cho MỌI tin khách. Nếu
        cron cũng tạo bản ghi thì (a) set first_message_at = HÔM NAY cho khách CŨ
        và (b) customer_id = UUID API (khác PSID webhook) → đẻ 'khách' trùng lặp,
        thổi phồng "khách nhắn" (sự cố 06/07: +44 phantom). Mọi lỗi nuốt im."""
        if not page or not conv_id:
            return self.browse()
        now = fields.Datetime.now()
        rec = self.sudo().search([
            ('page_id', '=', page.id),
            ('conversation_id', '=', conv_id),
        ], limit=1)
        if not rec and not create_if_missing:
            return self.browse()
        if rec:
            vals = {'last_message_at': now, 'msg_count': (rec.msg_count or 0) + 1}
            if customer_name and not rec.customer_name:
                vals['customer_name'] = customer_name
            if customer_id and not rec.customer_id:
                vals['customer_id'] = customer_id
            if phone and not rec.has_phone:
                vals['has_phone'] = True
                vals['phone'] = phone
            if lead and not rec.lead_id:
                vals['lead_id'] = lead.id
            # HẠ first_message_at về thời điểm THẬT Pancake tạo hội thoại
            # (inserted_at) nếu sớm hơn giá trị đang lưu. Trước đây
            # first_message_at = lúc webhook GHI bản ghi (now) → khách CŨ quay lại
            # nhắn bị tính thành "khách mới hôm nay" (202 thay vì ~94 thật). Cron
            # kéo API (có when=inserted_at) sẽ tự chữa dần các bản ghi cũ.
            if when and rec.first_message_at and when < rec.first_message_at:
                vals['first_message_at'] = when
            try:
                rec.sudo().write(vals)
            except Exception:
                pass
            return rec
        # SAVEPOINT: 2 event/tiến trình vào CÙNG LÚC cùng conversation → cả 2 search
        # rỗng → cả 2 create → 1 đụng unique. KHÔNG bọc savepoint thì lỗi unique làm
        # ABORT cả transaction (PostgreSQL) → câu search cứu bên dưới cũng chết + cả
        # request webhook hỏng (mất tin khách). Bọc savepoint + flush ngay để lỗi chỉ
        # rollback phần create, transaction vẫn sống → tìm lại bản đã có an toàn.
        try:
            with self.env.cr.savepoint():
                rec = self.sudo().create({
                    'page_id': page.id,
                    'conversation_id': conv_id,
                    'customer_id': customer_id or '',
                    'customer_name': customer_name or '',
                    'first_message_at': when or now,
                    'last_message_at': now,
                    'msg_count': 1,
                    'has_phone': bool(phone),
                    'phone': phone or '',
                    'lead_id': lead.id if lead else False,
                })
                rec.flush_recordset()   # ép INSERT NGAY trong savepoint để bắt unique
            return rec
        except Exception:
            return self.sudo().search([
                ('page_id', '=', page.id),
                ('conversation_id', '=', conv_id),
            ], limit=1)

    @api.model
    def _vd_heal_first_message(self, page, conv_id, when):
        """Chỉ HẠ first_message_at về inserted_at THẬT của Pancake nếu sớm hơn.
        Không đụng msg_count/last_message_at (khác _vd_touch) → gọi được cho MỌI
        hội thoại mỗi lần cron chạy mà không phồng số tin. Dùng để chữa dần các
        bản ghi cũ có first_message_at = lúc webhook ghi (now) thay vì giờ thật."""
        if not (page and conv_id and when):
            return
        rec = self.sudo().search([
            ('page_id', '=', page.id),
            ('conversation_id', '=', conv_id),
        ], limit=1)
        if rec and rec.first_message_at and when < rec.first_message_at:
            try:
                rec.sudo().write({'first_message_at': when})
            except Exception:
                pass

# -*- coding: utf-8 -*-
"""Tiền quảng cáo Facebook theo ngày (user 2026-10-10).

Nhập chi phí QC FB/ngày → báo cáo chi phí/1 data (tiền ÷ số data FB về trong ngày)
trên tab Chia số. Chỉ FB có chạy quảng cáo (TikTok/Zalo không)."""
from odoo import _, api, fields, models
from odoo.exceptions import AccessError, UserError


class VdAdSpend(models.Model):
    _name = 'vd.ad.spend'
    _description = 'Tiền quảng cáo Facebook theo ngày'
    _order = 'date desc'

    date = fields.Date(string='Ngày', required=True, index=True)
    fb_amount = fields.Float(string='Tiền QC Facebook (đồng)')
    # NGÀY HẾT TIỀN của lần nạp (user 2026-12-23): QC hết tiền mà mấy ngày sau mới
    # nạp tiếp → kỳ chỉ tính tới ngày này; các ngày trống tới lần nạp kế = không
    # chạy QC, data FB lúc đó không gánh chi phí. Trống = chạy tới lần nạp kế.
    date_end = fields.Date(string='Ngày hết tiền')

    _sql_constraints = [
        ('uniq_date', 'unique(date)', 'Mỗi ngày chỉ nhập 1 dòng tiền quảng cáo.'),
    ]

    @api.model
    def vd_adspend_set(self, date_iso, fb_amount):
        """Lưu tiền QC FB cho 1 ngày (tạo mới hoặc cập nhật)."""
        d = fields.Date.from_string(date_iso)
        rec = self.sudo().search([('date', '=', d)], limit=1)
        amt = float(fb_amount or 0)
        if rec:
            rec.fb_amount = amt
        else:
            rec = self.sudo().create({'date': d, 'fb_amount': amt})
        return {'date': date_iso, 'fb_amount': rec.fb_amount}

    @api.model
    def vd_adspend_set_end(self, date_iso, end_iso=False):
        """Đặt / xoá NGÀY HẾT TIỀN cho lần nạp ngày date_iso — CHỈ quản lý.
        Ngày hết tiền phải nằm trong kỳ: từ ngày nạp tới trước lần nạp kế (≤ hôm nay)."""
        import pytz
        from datetime import timedelta
        if not self.env['crm.lead']._dashboard_is_manager():
            raise AccessError(_('Chỉ quản lý mới sửa được chi phí quảng cáo.'))
        Spend = self.sudo()
        rec = Spend.search([('date', '=', fields.Date.to_date(date_iso)), ('fb_amount', '>', 0)], limit=1)
        if not rec:
            raise UserError(_('Không tìm thấy lần nạp ngày %s.', date_iso))
        end = fields.Date.to_date(end_iso) if end_iso else False
        if end:
            today = pytz.utc.localize(fields.Datetime.now()).astimezone(
                pytz.timezone('Asia/Ho_Chi_Minh')).date()
            nxt = Spend.search([('date', '>', rec.date), ('fb_amount', '>', 0)], order='date asc', limit=1)
            last = min(nxt.date - timedelta(days=1), today) if nxt else today
            if not rec.date <= end <= last:
                raise UserError(_('Ngày hết tiền của kỳ này phải từ %(a)s đến %(b)s.',
                                  a=rec.date.strftime('%d/%m'), b=last.strftime('%d/%m')))
        rec.date_end = end
        return True

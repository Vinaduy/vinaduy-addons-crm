# -*- coding: utf-8 -*-
"""THÊM KHÁCH HÀNG MỚI — popup OWL tự viết (user 2026-10-06).

Backend sạch, độc lập: nhận danh sách KH (gõ tay hoặc nạp từ Excel) dưới dạng
JSON từ frontend → chống trùng SĐT (số ĐÃ CÓ mà kèm ghi chú → thêm ghi chú cho
khách cũ, không bỏ) → parse cột "Thông tin" vào trường khai thác → tạo lead + chia
cho nhân viên. KHÔNG dùng lại wizard transient cũ.
"""
import base64
import io
import logging
import re

from odoo import api, fields, models, _
from odoo.exceptions import UserError

_logger = logging.getLogger(__name__)

# Nguồn khách chọn được trong popup.
VD_QA_SOURCES = [
    ('quet', 'Quét số'),
    ('zalo', 'Zalo'),
    ('tiktok', 'TikTok'),
    ('facebook', 'Facebook'),
    ('referral', 'Giới thiệu'),
    ('manual', 'Khác'),
]
# Nguồn → kênh báo cáo (vd_lead_channel).
VD_QA_CHANNEL = {'quet': 'quet', 'zalo': 'zalo', 'tiktok': 'tiktok', 'facebook': 'facebook'}

# Header nhận dạng cột khi nạp Excel.
def _novn(s):
    """Bỏ dấu tiếng Việt + chuẩn hoá dấu nhân, về lowercase (để dò từ khoá)."""
    s = (s or '')
    for a, b in (('áàảãạâấầẩẫậăắằẳẵặ', 'a'), ('éèẻẽẹêếềểễệ', 'e'),
                 ('íìỉĩị', 'i'), ('óòỏõọôốồổỗộơớờởỡợ', 'o'),
                 ('úùủũụưứừửữự', 'u'), ('ýỳỷỹỵ', 'y'), ('đ', 'd')):
        for ch in a:
            s = s.replace(ch, b).replace(ch.upper(), b)
    return s.replace('✕', 'x').replace('×', 'x').lower()


class VdQuickAddLead(models.Model):
    _inherit = 'crm.lead'

    # ============================================================= META
    @api.model
    def vd_quickadd_meta(self):
        """Nguồn + danh sách NV cho popup."""
        return {
            'sources': [{'key': k, 'label': l} for k, l in VD_QA_SOURCES],
            'nvs': self._vd_qa_nv_list(),
        }

    @api.model
    def _vd_qa_nv_list(self):
        """NV bán hàng thật (loại admin/share) — cho ô chọn chia số."""
        Users = self.env['res.users'].sudo()
        gid = self.env.ref('sales_team.group_sale_salesman').id
        nvs = Users.search([
            ('share', '=', False), ('active', '=', True), ('groups_id', 'in', gid),
        ]).filtered(lambda u: not (u._is_admin() or u.has_group('base.group_system')))
        return [{'id': u.id, 'name': u.name,
                 'team': (getattr(u, 'vd_team_label', '') or ''),
                 'on': bool(getattr(u, 'vd_can_receive_pancake', True))}
                for u in nvs.sorted('name')]

    @api.model
    def vd_quickadd_check_phone(self, phone):
        """Kiểm tra NGAY 1 SĐT gõ tay: sai / mới / ĐÃ CÓ. Đã có → trả nhãn khách cũ
        để popup giữ dòng đó làm dòng THÊM GHI CHÚ (nhất quán với lúc nạp Excel)."""
        core = self._vd_qa_core(phone)
        if not core or not self._vd_qa_phone_ok('0' + core):
            return {'bad': True, 'exists': False}
        lead = self._vd_qa_leads_by_core([core]).get(core)
        return {'bad': False, 'exists': bool(lead),
                'old': self._vd_qa_old_label(lead) if lead else ''}

    # ============================================================ HELPERS
    def _vd_qa_core(self, phone):
        s = self._vd_normalize_phones_set(phone)
        return next(iter(s)) if s else ''

    @staticmethod
    def _vd_qa_phone_ok(cphone):
        return bool(re.match(r'^0[35789]\d{8}$', cphone or ''))

    def _vd_qa_leads_by_core(self, cores):
        """{core SĐT: lead ĐÃ CÓ trong hệ thống (kể cả lưu trữ)} — mỗi số lấy lead
        đang chăm (active) mới nhất."""
        variants = [v for c in cores for v in ('0' + c, c, '84' + c, '+84' + c)]
        out = {}
        if variants:
            for lead in self.with_context(active_test=False).sudo().search(
                    [('phone', 'in', variants)], order='active desc, create_date desc, id desc'):
                out.setdefault(self._vd_qa_core(lead.phone), lead)
        return out

    def _vd_qa_old_label(self, lead):
        """Nhãn khách cũ trong popup: 'Tên · NV' (+ 'đã lưu trữ')."""
        nv = self._vd_ov_short(lead.user_id.name or lead.vd_cancel_prev_user_id.name) or 'chưa giao NV'
        label = '%s · %s' % (lead.name or lead.partner_name or 'Khách cũ', nv)
        return label if lead.active else label + ' · đã lưu trữ'

    def _vd_qa_dedup(self, rows):
        """rows=[{phone,name,source,info}] → (clean, olds, dup, bad).
        clean = số MỚI · olds = số ĐÃ CÓ nhưng kèm ghi chú (→ thêm ghi chú cho khách
        cũ, có 'lead') · dup = số bỏ: trùng KHÔNG ghi chú, hoặc lặp trong lô (ghi chú
        dòng lặp gộp vào dòng đầu) · bad = SĐT sai."""
        staged = {}
        dup = bad = 0
        for r in rows:
            core = self._vd_qa_core(r.get('phone'))
            cphone = '0' + core if core else ''
            if not core or not self._vd_qa_phone_ok(cphone):
                bad += 1
                continue
            info = (r.get('info') or '').strip()
            s = staged.get(core)
            if s:
                dup += 1
                if info and info not in s['info']:
                    s['info'] = (s['info'] + '\n' + info).strip()
                continue
            staged[core] = {'phone': cphone, 'core': core,
                            'name': (r.get('name') or '').strip() or ('Khách ' + cphone[-4:]),
                            'source': r.get('source') or 'quet', 'info': info}
        existing = self._vd_qa_leads_by_core(list(staged))
        clean, olds = [], []
        for core, s in staged.items():
            if core not in existing:
                clean.append(s)
            elif s['info']:
                olds.append(dict(s, lead=existing[core]))
            else:
                dup += 1
        return clean, olds, dup, bad

    def _vd_qa_note_existing(self, lead, info):
        """Số TRÙNG kèm ghi chú → nối ghi chú vào ô "Ghi chú" của khách cũ (ghi ngày +
        người thêm; cùng nội dung thì không nối lại) + điền nốt trường khai thác còn
        TRỐNG parse từ ghi chú (không ghi đè dữ liệu đã có). Ghi chú KHÔNG vào
        "Ghi chú công năng" (đi theo nội dung copy Zalo gửi khách)."""
        vals = {f: v for f, v in self._vd_qa_parse_info(info).items()
                if f != 'vd_intake_function_notes' and not lead[f]}
        note = (lead.vd_problem_note or '').strip()
        if info not in note:
            day = fields.Date.context_today(self.with_context(tz='Asia/Ho_Chi_Minh'))
            line = '%s · %s: %s' % (day.strftime('%d/%m'), self.env.user.name, info)
            vals['vd_problem_note'] = note + '\n' + line if note else line
        if vals:
            lead.write(vals)

    # ========================================================= PARSE INFO
    def _vd_qa_parse_info(self, text):
        """Parse 'Thông tin' → dict vd_intake_*. Luôn giữ nguyên văn ở Ghi chú.
        Nhận: diện tích (5x20 / 120m2), số tầng (2 tầng / T1,T2,T3 / cấp 4),
        diện tích từng tầng (T1: 90m2), mẫu nhà (mái bằng/thái/nhật), ngân sách."""
        t = (text or '').strip()
        if not t:
            return {}
        v = {'vd_intake_function_notes': t}
        nov = _novn(t)

        # Diện tích tổng: Rộng x Dài, hoặc "120m2".
        m = re.search(r'(\d+(?:[.,]\d+)?)\s*m?\s*x\s*(\d+(?:[.,]\d+)?)\s*m?', nov)
        if m:
            try:
                w = float(m.group(1).replace(',', '.'))
                l = float(m.group(2).replace(',', '.'))
                if 2 <= w <= 100 and 2 <= l <= 300:
                    v['vd_intake_area_m2'] = round(w * l, 1)
            except ValueError:
                pass
        if 'vd_intake_area_m2' not in v:
            m = re.search(r'(\d{2,4})\s*m2?\b', nov)
            if m and 10 <= float(m.group(1)) <= 5000:
                v['vd_intake_area_m2'] = float(m.group(1))

        # Số tầng: "2 tang" / "cap 4".
        fm = re.search(r'(\d)\s*tang', nov)
        if fm and fm.group(1) in '1234567':
            v['vd_intake_floors_select'] = fm.group(1)
        elif re.search(r'c[aâ]p\s*4', nov):
            v['vd_intake_floors_select'] = '1'

        # T1/T2/T3... = số tầng (viết tắt) + diện tích từng tầng "T1: 90m2".
        hits = re.findall(r'\bt\s*([1-7])\s*[:=]?\s*(\d{2,4})?\s*m?2?', nov)
        if hits:
            if 'vd_intake_floors_select' not in v:
                v['vd_intake_floors_select'] = str(max(int(f) for f, _a in hits))
            for fno, area in hits:
                if area and 10 <= float(area) <= 2000:
                    v['vd_intake_floor_%s_m2' % fno] = float(area)

        # Mẫu nhà (mái).
        ht = 'mai_thai' if 'mai thai' in nov else \
             'mai_nhat' if 'mai nhat' in nov else \
             'mai_bang' if 'mai bang' in nov else None
        if ht and self._vd_qa_sel_ok('vd_intake_house_type', ht):
            v['vd_intake_house_type'] = ht

        # Ngân sách: "2 ty" / "900 tr".
        am = re.search(r'(\d+(?:[.,]\d+)?)\s*(ty|ti|tr|trieu|k|nghin)', nov)
        if am:
            num = float(am.group(1).replace(',', '.'))
            unit = am.group(2)
            mult = 1e9 if unit in ('ty', 'ti') else 1e6 if unit in ('tr', 'trieu') else 1e3
            v['vd_intake_budget_amount'] = num * mult

        if v.get('vd_intake_floors_select') and any(
                v.get('vd_intake_floor_%d_m2' % i) for i in range(1, 8)):
            pass
        return v

    def _vd_qa_sel_ok(self, fname, key):
        fld = self.env['crm.lead']._fields.get(fname)
        if not fld or fld.type != 'selection':
            return False
        sel = fld.selection
        if callable(sel):
            sel = sel(self.env['crm.lead'])
        return key in {k for k, _l in (sel or [])}

    # ========================================================= EXCEL PARSE
    @api.model
    def vd_quickadd_parse_excel(self, file_b64, filename):
        """Đọc Excel/CSV → {rows, old, dup, bad, total}. rows = số MỚI + số ĐÃ CÓ kèm
        ghi chú (dòng 'old' = nhãn khách cũ, bấm Chia mới thêm ghi chú); số trùng
        không ghi chú / SĐT sai bị bỏ. File cần cột SĐT; nhận thêm Tên / Nguồn / Thông tin."""
        try:
            data = base64.b64decode(file_b64)
        except Exception:
            raise UserError(_('File không hợp lệ.'))
        raw = self._vd_qa_read_rows(data, filename or '')
        if not raw:
            raise UserError(_('Không đọc được dòng nào. File cần có cột SĐT.'))
        rows = self._vd_qa_rows_to_dicts(raw)
        if not rows:
            raise UserError(_('Không tìm thấy SĐT nào trong file.'))
        clean, olds, dup, bad = self._vd_qa_dedup(rows)
        _logger.info('[QUICKADD] file=%s raw=%d sdt=%d new=%d old=%d dup=%d bad=%d',
                     filename, len(raw), len(rows), len(clean), len(olds), dup, bad)
        out = [{'phone': s['phone'], 'name': s['name'], 'source': s['source'],
                'info': s['info'], 'old': ''} for s in clean]
        out += [{'phone': s['phone'], 'name': s['name'], 'source': s['source'],
                 'info': s['info'], 'old': self._vd_qa_old_label(s['lead'])} for s in olds]
        return {'rows': out, 'old': len(olds), 'dup': dup, 'bad': bad, 'total': len(rows)}

    def _vd_qa_read_rows(self, data, filename):
        """bytes → list[list[str]]."""
        name = (filename or '').lower()
        if name.endswith('.csv') or (not name.endswith(('.xlsx', '.xls')) and b',' in data[:200]):
            text = None
            for enc in ('utf-8-sig', 'utf-8', 'cp1258', 'latin-1'):
                try:
                    text = data.decode(enc)
                    break
                except Exception:
                    continue
            if text is None:
                return []
            import csv
            delim = ';' if text.count(';') > text.count(',') else ','
            return [row for row in csv.reader(io.StringIO(text), delimiter=delim)]
        # xlsx
        try:
            from openpyxl import load_workbook
        except Exception:
            raise UserError(_('Server thiếu thư viện openpyxl để đọc .xlsx.'))
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        ws = wb.active
        out = []
        for row in ws.iter_rows(values_only=True):
            out.append(['' if c is None else self._vd_qa_cell(c) for c in row])
        return out

    @staticmethod
    def _vd_qa_cell(c):
        if isinstance(c, float) and c.is_integer():
            return str(int(c))
        return str(c).strip()

    def _vd_qa_rows_to_dicts(self, raw):
        """list[list] → list[{phone,name,source,info}].
        Tự tìm DÒNG HEADER (có thể KHÔNG phải dòng đầu — vd dòng đầu là ngày),
        khớp cột theo TỪ KHÓA CHỨA trong tên cột (nên 'Tên khách hàng',
        'SĐT', 'Thông tin', 'Nguồn' đều nhận ra); không thấy header → đoán."""
        PH = ('sdt', 'dien thoai', 'phone')
        NM = ('ten', 'ho ten', 'khach hang')
        SR = ('nguon', 'kenh', 'source')
        IF = ('thong tin', 'nhu cau', 'ghi chu', 'noi dung', 'info')

        def _match(h, kws):
            return any(k in h for k in kws)

        # Dòng header = dòng đầu tiên (trong 8 dòng đầu) có cột SĐT bằng CHỮ.
        hidx = -1
        header_norm = []
        for i, row in enumerate(raw[:8]):
            hn = [_novn(self._vd_qa_cell(c)).strip() for c in row]
            if any(_match(h, PH) for h in hn):
                hidx, header_norm = i, hn
                break

        ip = iname = isrc = iinfo = -1
        if hidx >= 0:
            def _first(kws):
                for j, h in enumerate(header_norm):
                    if _match(h, kws):
                        return j
                return -1
            ip, iname, isrc, iinfo = _first(PH), _first(NM), _first(SR), _first(IF)
            body = raw[hidx + 1:]
        else:
            body = raw

        out = []
        for row in body:
            cells = [self._vd_qa_cell(c) for c in row]
            if not any(cells):
                continue
            phone = name = source = info = ''
            if ip >= 0:
                phone = cells[ip] if ip < len(cells) else ''
                name = cells[iname] if 0 <= iname < len(cells) else ''
                source = cells[isrc] if 0 <= isrc < len(cells) else ''
                info = cells[iinfo] if 0 <= iinfo < len(cells) else ''
            else:
                # Không header: tìm ô giống SĐT, ô chữ dài nhất làm tên.
                for c in cells:
                    digits = re.sub(r'\D', '', c)
                    if 9 <= len(digits) <= 12 and not phone:
                        phone = c
                    elif re.search(r'[A-Za-zÀ-ỹ]', c) and len(c) > len(name):
                        name = c
            if not re.sub(r'\D', '', phone):
                continue
            out.append({'phone': phone, 'name': name,
                        'source': self._vd_qa_norm_source(source), 'info': info})
        return out

    @staticmethod
    def _vd_qa_norm_source(txt):
        s = _novn(txt)
        if 'zalo' in s:
            return 'zalo'
        if 'tiktok' in s or 'tik tok' in s:
            return 'tiktok'
        if 'face' in s or s == 'fb':
            return 'facebook'
        return 'quet'

    # =========================================================== DISTRIBUTE
    def _vd_qa_pool(self, nv_ids):
        """Recordset NV đích cho chia số. nv_ids rỗng → mọi NV đang BẬT nhận số."""
        Users = self.env['res.users'].sudo()
        if nv_ids:
            pool = Users.browse(nv_ids).exists()
        else:
            pool = Users.browse([d['id'] for d in self._vd_qa_nv_list()]).filtered(
                lambda u: bool(getattr(u, 'vd_can_receive_pancake', True)))
        if not pool:
            raise UserError(_('Chưa chọn nhân viên nào để chia số.'))
        return pool

    def _vd_qa_today_count_map(self, pool):
        """Số KH đã chia HÔM NAY (giờ VN) cho mỗi NV — MỌI nguồn (quét + Pancake)."""
        from datetime import datetime, time as _t, timedelta as _td
        import pytz
        Lead = self.env['crm.lead'].sudo()
        vn = pytz.timezone('Asia/Ho_Chi_Minh')
        d0 = datetime.now(vn).date()
        day_s = vn.localize(datetime.combine(d0, _t(0, 0))).astimezone(
            pytz.utc).replace(tzinfo=None)
        day_e = day_s + _td(days=1)
        today = {}
        for g in Lead.read_group(
                [('user_id', 'in', pool.ids),
                 ('create_date', '>=', day_s), ('create_date', '<', day_e)],
                ['user_id'], ['user_id']):
            if g.get('user_id'):
                today[g['user_id'][0]] = g.get('user_id_count', 0)
        return today

    def _vd_qa_assign_sequence(self, nv_ids, count):
        """Dãy NV (độ dài `count`) để gán số — CHIA ĐỀU THỰC SỰ kiểu LẤP DẦN
        (water-fill), GIỐNG round-robin Pancake _vd_pick_next_assignee: mỗi số gán
        cho NV ĐANG ÍT KH NHẤT HÔM NAY (mọi nguồn quét+Pancake), cập nhật NGAY sau
        mỗi số → NV bị TỤT (vd Hậu) được lấp TRƯỚC đến khi bằng người khác.

        Thay cho `order[i % n]` cũ (fix 2026-11-13): cái cũ chia đều PHẦN của riêng
        lô này nhưng KHÔNG bù lệch sẵn có — ai đã tụt (do lô trước / Pancake / bị
        sót) thì mỗi lô vẫn chỉ nhận 1 phần bằng mọi người → KHÔNG BAO GIỜ đuổi
        kịp. Water-fill dồn số cho người tụt trước nên cuối ngày tổng bằng nhau."""
        import datetime as _dtm
        pool = self._vd_qa_pool(nv_ids)
        Lead = self.env['crm.lead'].sudo()
        running = dict(self._vd_qa_today_count_map(pool))
        last_map = dict(Lead._vd_last_assigned_at_map(pool.ids))
        far_past = _dtm.datetime(2000, 1, 1)
        tick = _dtm.datetime.now()
        seq = []
        for _k in range(count):
            u = min(pool, key=lambda x: (running.get(x.id, 0),
                                         last_map.get(x.id) or far_past, x.id))
            seq.append(u)
            running[u.id] = running.get(u.id, 0) + 1
            # đẩy last_map để lần HOÀ kế tiếp xoay sang NV khác trong cùng lô.
            tick = tick + _dtm.timedelta(microseconds=1)
            last_map[u.id] = tick
        return seq

    @api.model
    def vd_quickadd_distribute(self, lead_ids, nv_ids=None):
        """Chia số KH ĐÃ CÓ (chọn bằng kéo chuột) cho NV — chỉ đổi NV phụ trách,
        GIỮ nguyên dữ liệu. nv_ids rỗng → chia đều NV đang nhận số.
        Round-robin theo tải. Trả {moved, detail}."""
        leads = self.env['crm.lead'].sudo().browse(lead_ids or []).exists()
        if not leads:
            raise UserError(_('Chưa chọn khách nào để chia.'))
        seq = self._vd_qa_assign_sequence(nv_ids, len(leads))
        Users = self.env['res.users'].sudo()
        from collections import Counter
        counts = Counter()
        for i, lead in enumerate(leads):
            u = seq[i]
            lead.with_context(
                vd_skip_reassign_check=True, vd_skip_assignment_balance=True,
            ).write({'user_id': u.id})
            counts[u.id] += 1
        detail = ', '.join('%s (%d)' % (Users.browse(uid).name or '?', c)
                           for uid, c in counts.most_common())
        return {'moved': len(leads), 'detail': detail}

    # ============================================================== SUBMIT
    @api.model
    def vd_quickadd_submit(self, rows, nv_ids=None):
        """Tạo lead số MỚI + chia NV; số ĐÃ CÓ kèm ghi chú → thêm ghi chú cho khách cũ
        (không tạo, không chia lại). rows=[{phone,name,source,info}]. nv_ids rỗng →
        chia đều NV đang nhận số. Trả {created, noted, dup, bad, detail}."""
        rows = rows or []
        clean, olds, dup, bad = self._vd_qa_dedup(rows)
        if not clean and not olds:
            raise UserError(_('Tất cả %d số đều TRÙNG (không có ghi chú) hoặc SAI — không có gì để lưu.')
                            % len(rows))
        for s in olds:
            self._vd_qa_note_existing(s['lead'], s['info'])
        res = {'created': len(clean), 'noted': len(olds), 'dup': dup, 'bad': bad, 'detail': ''}
        if not clean:
            return res

        seq = self._vd_qa_assign_sequence(nv_ids, len(clean))
        new_stage = self.env.ref('vd_crm_lead.stage_new', raise_if_not_found=False)
        Lead = self.env['crm.lead'].sudo()
        Users = self.env['res.users'].sudo()

        from collections import Counter
        counts = Counter()
        for i, c in enumerate(clean):
            u = seq[i]
            channel = VD_QA_CHANNEL.get(c['source'], 'other')
            vals = {
                'name': c['name'], 'partner_name': c['name'], 'phone': c['phone'],
                'user_id': u.id, 'type': 'lead',
                'vd_lead_channel': channel,
                # Mọi số thêm qua popup (gõ tay HOẶC Excel) đều là "QUÉT SỐ" —
                # vd_from_excel là cờ "quét số" cho báo cáo chia số (không để số
                # quét lọt vào cột "tự động" của Pancake) (fix 2026-10-08).
                'vd_from_excel': True,
            }
            if new_stage:
                vals['stage_id'] = new_stage.id
            if c['info']:
                vals.update(self._vd_qa_parse_info(c['info']))
                vals['vd_problem_note'] = c['info']     # ô "Ghi chú" NV thấy trên popup KH
            Lead.with_context(
                vd_skip_reassign_check=True, vd_skip_assignment_balance=True,
            ).create(vals)
            counts[u.id] += 1
        res['detail'] = ', '.join('%s (%d)' % (Users.browse(uid).name or '?', c)
                                  for uid, c in counts.most_common())
        return res

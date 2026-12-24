"""Thông tin tư vấn GÕ CHỮ trên popup KH (user spec 2026-12-24):
- Khởi công: "07/2027", "7/27", "T7 2027" → "Tháng 7/2027".
- Quy mô: "2 tầng 1 tum", "2t1tum", "1 tầng + lửng", "1 trệt 2 lầu" → số tầng / lửng / tum
  (đổi chữ là báo giá + các dòng công năng từng tầng đổi theo).
- Công năng từng tầng: chữ tự do, gõ tắt vẫn hiểu ("1 ngủ, 1 wc" → "1 phòng ngủ, 1 WC").
"""
import re
import unicodedata

from odoo import api, fields, models

VD_FLOOR_KEYS = ('1', '2', '3', '4', '5', '6', '7', 'lung', 'tum')

_EMOJI_PREFIX = re.compile(r'^[^\w]+', re.UNICODE)

# Công năng gõ tắt → tên chuẩn. Khoá = chữ thường không dấu, dấu chấm coi như cách.
_FUNC_ALIASES = {
    'ngu': 'phòng ngủ', 'pn': 'phòng ngủ', 'p ngu': 'phòng ngủ', 'phong ngu': 'phòng ngủ',
    'ngu master': 'phòng ngủ master', 'pn master': 'phòng ngủ master', 'master': 'phòng ngủ master',
    'wc': 'WC', 'vs': 'WC', 'nvs': 'WC', 've sinh': 'WC', 'nha ve sinh': 'WC', 'toilet': 'WC',
    'khach': 'khách', 'pk': 'phòng khách', 'p khach': 'phòng khách', 'phong khach': 'phòng khách',
    'bep': 'bếp', 'phong bep': 'bếp', 'bep an': 'bếp ăn',
    'an': 'phòng ăn', 'pa': 'phòng ăn', 'phong an': 'phòng ăn',
    'tho': 'phòng thờ', 'pt': 'phòng thờ', 'p tho': 'phòng thờ', 'phong tho': 'phòng thờ',
    'giat': 'giặt phơi', 'giat phoi': 'giặt phơi', 'phoi': 'sân phơi', 'san phoi': 'sân phơi',
    'kho': 'kho', 'xe': 'để xe', 'de xe': 'để xe', 'gara': 'gara',
    'lv': 'phòng làm việc', 'plv': 'phòng làm việc', 'lam viec': 'phòng làm việc',
    'phong lam viec': 'phòng làm việc',
    'sh': 'sinh hoạt chung', 'sinh hoat': 'sinh hoạt chung', 'sinh hoat chung': 'sinh hoạt chung',
    'bc': 'ban công', 'ban cong': 'ban công', 'san thuong': 'sân thượng',
    'kd': 'kinh doanh', 'tm': 'thang máy', 'thang may': 'thang máy', 'gieng troi': 'giếng trời',
}


def vd_plain(text):
    """Chữ thường không dấu (đ → d) để so khớp lối gõ tắt / gõ không dấu."""
    s = unicodedata.normalize('NFD', (text or '').replace('đ', 'd').replace('Đ', 'D'))
    return ''.join(c for c in s if unicodedata.category(c) != 'Mn').lower()


def vd_norm_functions(text):
    """'1 wc, 1 ngủ,bếp' → '1 WC, 1 phòng ngủ, bếp' — giữ thứ tự NV gõ, chữ lạ giữ nguyên."""
    out = []
    for part in re.split(r'[,;+\n]', text or ''):
        part = part.strip(' .-')
        if not part:
            continue
        cnt, word = '', part
        m = re.match(r'^(\d+)\s*(.*)$', part) or re.match(r'^(.*?)\s*(\d+)$', part)
        if m:
            a, b = m.groups()
            cnt, word = (a, b) if a.isdigit() else (b, a)
        key = re.sub(r'[\s.]+', ' ', vd_plain(word)).strip()
        out.append(f'{cnt} {_FUNC_ALIASES.get(key, word.strip())}'.strip())
    res = ', '.join(out)
    return res[:1].upper() + res[1:]


def vd_parse_scale(text):
    """'2 tầng 1 tum' / '2t1tum' / '1 tầng + lửng' / '1 trệt 2 lầu' / '3'
    → {'floors': n, 'lung': bool, 'tum': bool}; không đọc được → None."""
    s = vd_plain(text)
    if not s.strip():
        return None
    no = r'(?:0|khong|ko|k)\s*'
    has_tum = 'tum' in s and not re.search(no + 'tum', s)
    has_lung = 'lung' in s and not re.search(no + 'lung', s)
    tret, lau = re.search(r'(\d*)\s*tret', s), re.search(r'(\d+)\s*lau', s)
    if tret and lau:
        n = int(tret.group(1) or 1) + int(lau.group(1))
    else:
        m = (re.search(r'(\d+)\s*(?:tang|lau|t(?!um|ret))', s)
             or re.search(r'\d+', re.sub(r'\d+\s*(?:tum|lung)', '', s)))
        n = int(m.group(1) if m.groups() else m.group(0)) if m else None
    if n is None:
        if not (has_tum or has_lung):
            return None
        n = 1
    return {'floors': max(1, min(7, n)), 'lung': has_lung, 'tum': has_tum}


def vd_fmt_timeline(text, today):
    """'07/2027', '7/27', 'T7 2027', 'tháng 7/2027', '2027-07' → 'Tháng 7/2027';
    chỉ tháng ('7', 'T7') → tháng 7 sắp tới. Không đọc được → None (giữ chữ NV gõ)."""
    s = vd_plain(text).strip()
    if not s:
        return None
    m = re.search(r'\b(\d{4})\s*[-/.]\s*(\d{1,2})\b', s)
    if m:
        y, mo = int(m.group(1)), int(m.group(2))
    else:
        m = re.search(r'(\d{1,2})\s*[-/.\s]\s*(\d{4}|\d{2})\b', s)
        if m:
            mo, y = int(m.group(1)), int(m.group(2))
            y += 2000 if y < 100 else 0
        else:
            m = re.fullmatch(r'(?:thang|t)?\s*(\d{1,2})', s)
            if not m:
                return None
            mo = int(m.group(1))
            y = today.year + (1 if mo < today.month else 0)
    if not (1 <= mo <= 12 and 2000 <= y <= 2100):
        return None
    return f'Tháng {mo}/{y}'


def _func_text_field(key, label):
    """Ô công năng gõ chữ của 1 tầng. Mặc định = tên các tag công năng cũ (KH cũ
    không mất dữ liệu); đổi tag ở form đầy đủ thì chữ theo tag, NV gõ thì giữ chữ."""
    tags = f'vd_intake_floor_{key}_function_ids'
    text = f'vd_intake_floor_{key}_function_text'

    @api.depends(tags)
    def _compute(self):
        for rec in self:
            names = (_EMOJI_PREFIX.sub('', n or '').strip() for n in rec[tags].mapped('name'))
            rec[text] = ', '.join(filter(None, names)) or False

    return fields.Char(label, compute=_compute, store=True, readonly=False)


class CrmLead(models.Model):
    _inherit = 'crm.lead'

    vd_intake_floor_1_function_text = _func_text_field('1', 'Công năng tầng 1')
    vd_intake_floor_2_function_text = _func_text_field('2', 'Công năng tầng 2')
    vd_intake_floor_3_function_text = _func_text_field('3', 'Công năng tầng 3')
    vd_intake_floor_4_function_text = _func_text_field('4', 'Công năng tầng 4')
    vd_intake_floor_5_function_text = _func_text_field('5', 'Công năng tầng 5')
    vd_intake_floor_6_function_text = _func_text_field('6', 'Công năng tầng 6')
    vd_intake_floor_7_function_text = _func_text_field('7', 'Công năng tầng 7')
    vd_intake_floor_lung_function_text = _func_text_field('lung', 'Công năng lửng')
    vd_intake_floor_tum_function_text = _func_text_field('tum', 'Công năng tum')

    vd_intake_scale = fields.Char(
        'Quy mô', compute='_compute_intake_scale', inverse='_inverse_intake_scale',
        help='Gõ chữ: "2 tầng 1 tum", "2t1tum", "1 tầng + lửng", "1 trệt 2 lầu".')

    @api.depends('vd_intake_floors_select', 'vd_intake_floors_count', 'vd_intake_has_lung',
                 'vd_intake_has_tum', 'vd_intake_floor_1_m2')
    def _compute_intake_scale(self):
        for rec in self:
            n = int(rec.vd_intake_floors_select or 0) or rec.vd_intake_floors_count or 1
            if not (rec.vd_intake_floor_1_m2 or n > 1
                    or rec.vd_intake_has_lung or rec.vd_intake_has_tum):
                rec.vd_intake_scale = False     # chưa khai quy mô → ô trống
                continue
            parts = [f'{n} tầng'] + ['lửng'] * rec.vd_intake_has_lung + ['tum'] * rec.vd_intake_has_tum
            rec.vd_intake_scale = ' + '.join(parts)

    def _vd_scale_vals(self, text):
        p = vd_parse_scale(text)
        if not p:
            return {}
        vals = {
            'vd_intake_floors_count': p['floors'],
            'vd_intake_floors_select': str(p['floors']),
            'vd_intake_has_lung': p['lung'],
            'vd_intake_has_tum': p['tum'],
        }
        # Bỏ lửng / tum = xoá luôn diện tích + công năng của tầng đó (như nút bật/tắt cũ).
        for key in ('lung', 'tum'):
            if not p[key]:
                vals.update({
                    f'vd_intake_floor_{key}_m2': 0,
                    f'vd_intake_floor_{key}_function_ids': [(5, 0, 0)],
                    f'vd_intake_floor_{key}_function_text': False,
                })
        return vals

    @api.onchange('vd_intake_scale')
    def _onchange_intake_scale(self):
        vals = self._vd_scale_vals(self.vd_intake_scale)
        if vals:
            self.update(vals)
        self._vd_fill_floor_m2()

    def _vd_fill_floor_m2(self, old_area=0.0):
        """Kích thước Rộng × Dài → điền sẵn m² mọi tầng trong Quy mô (móng tính theo
        tầng 1) để báo giá ra ngay (user 24/12/2026: "5x10 thì móng 50m², tầng 1
        50m²"). Chỉ điền ô trống hoặc ô còn đúng số tự điền theo kích thước cũ —
        số NV đã sửa / cố ý xoá (vd_intake_manual_off) giữ nguyên; cân đối lại ở
        bảng báo giá."""
        area = int(round((self.vd_intake_house_width_m or 0) * (self.vd_intake_house_length_m or 0)))
        if area <= 0:
            return
        old_area = int(round(old_area))
        keys = [str(i) for i in range(1, int(self.vd_intake_floors_select or 1) + 1)]
        keys += [k for k in ('lung', 'tum') if self[f'vd_intake_has_{k}']]
        for k in keys:
            fname = f'vd_intake_floor_{k}_m2'
            cur = self[fname] or 0
            if (not cur or (old_area and cur == old_area)) and not self._vd_is_manual_off(fname):
                self[fname] = area

    @api.onchange('vd_intake_house_width_m', 'vd_intake_house_length_m')
    def _onchange_house_dims_fill(self):
        o = self._origin
        self._vd_fill_floor_m2((o.vd_intake_house_width_m or 0) * (o.vd_intake_house_length_m or 0))

    def _inverse_intake_scale(self):
        for rec in self:
            vals = {k: v for k, v in rec._vd_scale_vals(rec.vd_intake_scale).items()
                    if (bool(rec[k]) if k.endswith('_ids') else rec[k] != v)}
            if vals:
                rec.write(vals)

    @api.onchange('vd_intake_timeline')
    def _onchange_intake_timeline_text(self):
        fmt = vd_fmt_timeline(self.vd_intake_timeline, fields.Date.context_today(self))
        if fmt and fmt != self.vd_intake_timeline:
            self.vd_intake_timeline = fmt

    @api.onchange(*(f'vd_intake_floor_{k}_function_text' for k in VD_FLOOR_KEYS))
    def _onchange_floor_function_text(self):
        for k in VD_FLOOR_KEYS:
            fname = f'vd_intake_floor_{k}_function_text'
            norm = vd_norm_functions(self[fname]) or False
            if norm != self[fname]:
                self[fname] = norm

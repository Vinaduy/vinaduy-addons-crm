/** @odoo-module **/
// Cài đặt ▸ Báo giá: Đơn giá xây dựng + Hệ số tính nhẩm — 3 vùng cố định Bắc / Trung / Nam
// (mã bac/trung/nam gắn cứng trong code tính giá → KHÔNG thêm/xoá vùng, không sửa mã).
import { VdSetMatrix, vdSetPages } from "../vd_set";

const PCT = { fmt: "dec", unit: "%", min: 0 };
const VND = { fmt: "money", unit: "đ", min: 1 };
// Ghi các trường này → model bật thông báo đổi giá 24h + đánh dấu "giá cũ" cho khách đã có báo giá.
const PRICE_KEY = /^(san_|mong_|mai_|thong_)/;

vdSetPages.add("pricing", {
    menu: "vd_crm_lead.menu_vd_pricing_region",
    group: "quote", title: "Đơn giá xây dựng", icon: "wallet",
    desc: "Giá sàn, % móng, % mái theo từng miền",
    component: VdSetMatrix,
    props: {
        model: "vd.pricing.region",
        order: "sequence, code",
        hint: "Giá dùng để tự tính dự toán và báo giá cho khách theo tỉnh (Bắc / Trung / Nam). " +
              "Báo giá đã làm KHÔNG tự đổi khi sửa giá.",
        sections: [
            { t: "Móng", hint: "% × diện tích tầng 1 × đơn giá sàn", rows: [
                { f: "mong_don_lon", l: "Móng đơn — tầng 1 từ 70m²", ...PCT },
                { f: "mong_don_nho", l: "Móng đơn — tầng 1 dưới 70m²", ...PCT },
                { f: "mong_bang_lon", l: "Móng băng — tầng 1 từ 70m²", ...PCT },
                { f: "mong_bang_nho", l: "Móng băng — tầng 1 dưới 70m²", ...PCT },
                { f: "mong_coc_lon", l: "Móng cọc — tầng 1 từ 70m²", ...PCT },
                { f: "mong_coc_nho", l: "Móng cọc — tầng 1 dưới 70m²", ...PCT },
            ] },
            { t: "Sàn — ô tô vào được", hint: "đ/m², theo diện tích 1 sàn", rows: [
                { f: "san_75_oto", l: "Từ 75m²", ...VND },
                { f: "san_65_oto", l: "65 – dưới 75m²", ...VND },
                { f: "san_50_oto", l: "50 – dưới 65m²", ...VND },
                { f: "san_40_oto", l: "40 – dưới 50m²", ...VND },
                { f: "san_lt40_oto", l: "Dưới 40m²", ...VND },
            ] },
            { t: "Sàn — ô tô KHÔNG vào được", hint: "đ/m²", rows: [
                { f: "san_75_kxe", l: "Từ 75m²", ...VND },
                { f: "san_65_kxe", l: "65 – dưới 75m²", ...VND },
                { f: "san_50_kxe", l: "50 – dưới 65m²", ...VND },
                { f: "san_40_kxe", l: "40 – dưới 50m²", ...VND },
                { f: "san_lt40_kxe", l: "Dưới 40m²", ...VND },
            ] },
            { t: "Mái", hint: "% × diện tích tầng lớn nhất × đơn giá sàn", rows: [
                { f: "mai_bang", l: "Mái bằng", ...PCT },
                { f: "mai_nhat_kdt", l: "Mái Nhật không đổ trần", ...PCT },
                { f: "mai_nhat_cdt", l: "Mái Nhật có đổ trần", ...PCT },
                { f: "mai_thai_kdt", l: "Mái Thái không đổ trần", ...PCT },
                { f: "mai_thai_cdt", l: "Mái Thái có đổ trần", ...PCT },
                { f: "mai_ton", l: "Mái tôn", ...PCT },
                { f: "mai_ton_1m", l: "Mái tôn 1 mặt", ...PCT },
                { f: "mai_ton_2m", l: "Mái tôn 2 mặt", ...PCT },
                { f: "mai_ton_3m", l: "Mái tôn 3 mặt", ...PCT },
                { f: "mai_trang_tri", l: "Mái trang trí", ...PCT },
                { f: "mai_trang_tri_dt", l: "Mái trang trí đổ trần", ...PCT },
                { f: "thong_tang", l: "Thông tầng (nhà có lửng)", ...PCT },
            ] },
            { t: "Chỉ hiện trên bảng giá NV", hint: "không tính vào báo giá; bảng giá NV lấy số của Miền Bắc", rows: [
                { f: "tho_lon", l: "Xây thô trọn gói — từ 70m²", ...VND },
                { f: "tho_nho", l: "Xây thô trọn gói — dưới 70m²", ...VND },
                { f: "pct_mong_don", l: "Phụ phí móng đơn", ...PCT },
                { f: "pct_mong_bang_coc", l: "Phụ phí móng băng + cọc", ...PCT },
            ] },
            { t: "Ghi chú dưới bảng giá NV", hint: "để trống = dùng ghi chú mặc định", rows: [
                { f: "note", l: "Ghi chú của miền", fmt: "text", ph: "Để trống = ghi chú mặc định" },
            ] },
        ],
        confirm: (keys) => (keys.some((k) => PRICE_KEY.test(k))
            ? "Lưu đơn giá mới? Phòng kinh doanh sẽ thấy thông báo đổi giá trong 24 giờ, khách đã có báo giá " +
              "hiện nhãn \"giá cũ\". Báo giá đã làm không tự đổi."
            : null),
        savedMsg: "Đã lưu đơn giá. Dự toán mới tính theo giá mới; báo giá cũ giữ nguyên.",
    },
}, { sequence: 10 });

const HS = { fmt: "dec", min: 0 };
const KIEU = [["mb1", "1 tầng · mái bằng"], ["mb2", "2 tầng · mái bằng"], ["mn1", "1 tầng · mái Nhật"],
              ["mn2", "2 tầng · mái Nhật"], ["mt1", "1 tầng · mái Thái"]];
const hsRows = (mong) => KIEU.map(([k, l]) => ({ f: `hs_${mong}_${k}`, l, ...HS }));
const TR = { fmt: "int", unit: "tr", min: 0 };

vdSetPages.add("tinhnham", {
    menu: "vd_crm_lead.menu_vd_tinhnham",
    group: "quote", title: "Hệ số tính nhẩm", icon: "sliders",
    desc: "Hệ số NV tính nhanh tổng tiền theo miền",
    component: VdSetMatrix,
    props: {
        model: "vd.tinhnham.region",
        order: "sequence, id",
        hint: "Tổng tiền ≈ Hệ số × Diện tích sàn tầng 1 (m²) × Đơn giá (đ/m²). Bảng tham khảo để NV tính nhẩm — " +
              "hệ thống chưa dùng bảng này để tự tính báo giá (báo giá lấy theo Đơn giá xây dựng).",
        sections: [
            { t: "Móng đơn (cốc)", rows: hsRows("don") },
            { t: "Móng băng", rows: hsRows("bang") },
            { t: "Móng cọc", rows: hsRows("coc") },
            { t: "Nhà nhỏ", rows: [
                { f: "note_small_pct", l: "Diện tích tầng 1 dưới 70m² cộng thêm", fmt: "dec", unit: "%", min: 0 },
            ] },
            { t: "Phát sinh ngoài hợp đồng", hint: "khoảng từ – đến, triệu đồng", rows: [
                { f: "lung_min", f2: "lung_max", l: "Có gác lửng (giảm bớt)", ...TR },
                { f: "tum_min", f2: "tum_max", l: "Có tum", ...TR },
                { f: "epcoc_min", f2: "epcoc_max", l: "Ép cọc", ...TR },
                { f: "noithat_min", f2: "noithat_max", l: "Nội thất", ...TR },
                { f: "capphep_min", f2: "capphep_max", l: "Cấp phép", ...TR },
            ] },
        ],
    },
}, { sequence: 20 });

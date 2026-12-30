/** @odoo-module **/
// Cài đặt ▸ Template báo giá (file PDF mẫu nhiều trang) + Folder mẫu — thay list/kanban/form Odoo gốc.
// Thứ tự "Folder → Ưu tiên" CHÍNH LÀ thứ tự hệ thống tự chọn mẫu cho khách: giữ nguyên order.
import { VdSetCrud, vdSetPages } from "../vd_set";

const MENU = "vd_crm_lead.menu_vd_quote_template";
const isPdf = (fn) => /\.pdf$/i.test(fn || "");
// Lọc theo vùng = mẫu ÁP DỤNG cho vùng đó (gắn vùng đó HOẶC để trống vùng).
const region = (code) => () => [["active", "=", true], "|", ["region_ids", "=", false], ["region_ids.code", "=", code]];

vdSetPages.add("quote_tpl", {
    menu: MENU,
    group: "quote", title: "Template báo giá", icon: "doc",
    desc: "File PDF mẫu, tự chọn theo vùng / tầng / móng / mái",
    component: VdSetCrud,
    props: {
        model: "vd.quote.template",
        order: "category_id, sequence, id",
        unit: "mẫu",
        hint: "Khi NV bấm Xem trước / Tải PDF, báo giá giữ nguyên các trang của file mẫu, chỉ thay trang báo giá " +
              "bằng bảng giá của khách. Hệ thống tự dùng mẫu ĐẦU TIÊN (Folder → Ưu tiên) khớp khách.",
        empty: "Chưa có mẫu nào — bấm Thêm mẫu để tải file PDF lên.",
        search: ["name", "file_name"],
        searchPh: "Tìm tên mẫu, tên file...",
        filters: [
            { k: "on", l: "Đang dùng", domain: () => [["active", "=", true]] },
            { k: "bac", l: "Miền Bắc", domain: region("bac") },
            { k: "trung", l: "Miền Trung", domain: region("trung") },
            { k: "nam", l: "Miền Nam", domain: region("nam") },
            { k: "off", l: "Ngưng dùng", domain: () => [["active", "=", false]] },
        ],
        columns: [
            { f: "category_id", l: "Folder", none: "Không folder" },
            { f: "sequence", l: "Ưu tiên", edit: true, w: "92px" },
            { f: "name", l: "Tên mẫu" },
            { f: "region_ids", l: "Vùng", none: "Mọi vùng" },
            { f: "floor_range", l: "Tầng", none: "Tất cả" },
            { f: "foundation", l: "Móng", none: "Tất cả" },
            { f: "roof_simple", l: "Mái", none: "Tất cả" },
            { f: "quote_page_index", l: "Trang BG", r: true, w: "84px" },
            { f: "file_name", l: "File",
              show: (v) => (!v ? "Chưa có file" : isPdf(v) ? v : v + " — không phải PDF, báo giá chỉ 1 trang"),
              badge: (v) => (isPdf(v) ? "o_new" : "o_lost") },
            { f: "active", l: "Đang dùng", edit: true, w: "100px" },
        ],
        addLabel: "Thêm mẫu",
        recName: (r) => r.name,
        delMsg: (r) => `Xoá mẫu "${r.name}"? Mẫu đã dùng cho báo giá sẽ không xoá được — khi đó tắt "Đang dùng".`,
        form: [
            { t: "Mẫu báo giá", fields: [
                { f: "name", l: "Tên mẫu", req: true, ph: "Vd: 1TĐơn - Mái Bằng" },
                { f: "category_id", l: "Folder" },
                { f: "file_attachment", l: "File mẫu (PDF)", fn: "file_name", req: true, accept: ".pdf,application/pdf",
                  help: "PDF xuất từ PowerPoint. File khác PDF thì báo giá chỉ còn 1 trang bảng giá." },
                { f: "quote_page_index", l: "Trang báo giá số",
                  help: "Trang 'BẢNG BÁO GIÁ CHI TIẾT' trong file (đếm từ 1). Trang này được thay bằng bảng giá của khách." },
                { f: "sequence", l: "Thứ tự ưu tiên", help: "Số nhỏ đứng trước (trong cùng folder)." },
                { f: "active", l: "Đang dùng" },
            ] },
            { t: "Tự chọn cho khách",
              hint: "Để trống = áp dụng mọi khách. Mẫu tự chọn theo vùng / số tầng / móng / mái khách đã nhập; " +
                    "sửa ở đây chỉ áp dụng cho khách nhập thông tin sau đó.",
              fields: [
                { f: "region_ids", l: "Vùng miền" },
                { f: "floor_range", l: "Số tầng", none: "Tất cả" },
                { f: "foundation", l: "Loại móng", none: "Tất cả" },
                { f: "roof_simple", l: "Loại mái", none: "Tất cả" },
            ] },
            { t: "Ghi chú", fields: [
                { f: "description", l: "Mô tả", ph: "Áp dụng cho loại nhà nào, vùng nào..." },
                { f: "note", l: "Ghi chú nội bộ", ph: "Lưu ý khi dùng mẫu này..." },
            ] },
        ],
    },
}, { sequence: 30 });

vdSetPages.add("quote_tpl_folder", {
    menu: MENU,
    group: "quote", title: "Folder mẫu báo giá", icon: "layers",
    desc: "Gom mẫu theo folder, thứ tự folder = ưu tiên",
    component: VdSetCrud,
    props: {
        model: "vd.quote.template.category",
        order: "sequence, name",
        unit: "folder",
        hint: "Thứ tự folder = ưu tiên đầu tiên khi hệ thống tự chọn mẫu cho khách (số nhỏ đứng trước).",
        columns: [
            { f: "name", l: "Tên folder", edit: true },
            { f: "description", l: "Mô tả ngắn", edit: true },
            { f: "template_count", l: "Số mẫu đang dùng", r: true, w: "150px" },
            { f: "sequence", l: "Thứ tự", edit: true, w: "100px" },
            { f: "active", l: "Đang dùng", edit: true, w: "110px" },
        ],
        addLabel: "Thêm folder",
        delInList: true,
        delMsg: (r) => `Xoá folder "${r.name}"? Các mẫu trong folder thành "Không folder" và xuống cuối thứ tự ưu tiên.`,
        form: [
            { fields: [
                { f: "name", l: "Tên folder", req: true, ph: "Vd: BG MB, BG MN, BG - Gói 5T9" },
                { f: "description", l: "Mô tả ngắn" },
                { f: "sequence", l: "Thứ tự" },
                { f: "active", l: "Đang dùng" },
            ] },
        ],
    },
}, { sequence: 40 });

{
    'name': 'Vinaduy eLearning',
    'version': '18.0.2.2.0',
    'category': 'Website/eLearning',
    'summary': 'Giao dien hoc online cao cap cho Vinaduy',
    'description': 'Thiet ke lai trang tong quan khoa hoc (courses_home) theo phong cach cao cap, sac net, chuyen nghiep.',
    'author': 'Vinaduy',
    'depends': ['website_slides', 'vd_crm_lead'],
    'data': [
        'security/ir.model.access.csv',
        'data/courses.xml',
        'data/paths.xml',
        'views/slides_homepage.xml',
        'views/elearning_actions.xml',
        'report/course_report.xml',
    ],
    'assets': {
        'web.assets_frontend': [
            'vd_elearning/static/src/scss/elearning.scss',
        ],
        'web.assets_backend': [
            'vd_elearning/static/src/scss/elearning_backend.scss',
            # overview.scss PHAI eager: no dinh nghia base .o_vd_lib_filter +
            # @keyframes vdLibPulse (nut THU VIEN doc) + o_vd_step + @keyframes
            # vd-ring ma DASHBOARD vd_crm_lead DUNG LAI. Tach sang lazy se vo
            # hieu ung menu doc tren trang KH. Chi JS+XML tai theo yeu cau.
            'vd_elearning/static/src/scss/overview.scss',
            # Loader "mong" (eager): dang ky client action + shim THU VIEN.
            'vd_elearning/static/src/js/overview_lazy.js',
        ],
        # Chi JS (88KB) + XML (88KB) tai THEO YEU CAU khi mo Trang hoc / THU VIEN
        # cau hoi kho. SCSS giu eager (ben tren) de khong vo hieu ung dashboard.
        'vd_elearning.overview_assets': [
            'vd_elearning/static/src/js/overview.js',
            'vd_elearning/static/src/xml/overview.xml',
        ],
    },
    'installable': True,
    'application': False,
    'license': 'LGPL-3',
}

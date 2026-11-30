// ตั้งค่าการเชื่อมต่อ LINE LIFF และ Google Apps Script Web App
// แยกอัตโนมัติตามโดเมน: homesteelkk.github.io = Official (Production), อื่นๆ = Dev
const _IS_PROD = window.location.hostname.toLowerCase().indexOf('homesteelkk.github.io') !== -1;

window.HOMESTEEL_CONFIG = _IS_PROD ? {
  LIFF_ID: '2012882556-z6R2zkmi',
  GAS_API_URL: 'https://script.google.com/macros/s/AKfycbwC4-__hq_TfRpJSHAw3-iOT8e_wDec5a9aK6eToAhVRzFBaxk-Ax_eUij2ta3g9-iy2w/exec'
} : {
  LIFF_ID: '2012708957-yD1atJzF',
  GAS_API_URL: 'https://script.google.com/macros/s/AKfycby4POYOz4Wv-FC4FEMHduptTkGkeafqWuJ0AhSEqjb8WOtigScghYvaRquTZZwMh6b7Dg/exec'
};

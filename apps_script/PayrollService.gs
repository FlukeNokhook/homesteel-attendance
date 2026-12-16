/**
 * PayrollService.gs
 * เชื่อมต่อระบบลงเวลา/ลา/โอที (Factory_Payroll_DB) เข้ากับ Google Sheet เงินเดือน (PAYROLL_SHEET_ID)
 * โครงสร้าง Calculation ใหม่แบบ Simple (33 คอลัมน์ A-AG):
 *  - A-F: รหัส, ชื่อ-สกุล, ชื่อเล่น, ตำแหน่ง, วันเริ่มงาน, ฐานเงินเดือน
 *  - G-K: วันมาทำงาน, ชม.ทำงานปกติ, OT จ่ายจริง(ชม.), มาสายเกิน 5 น.(นาที), ขาดงาน(ชม.) [ซิงก์ตรงจาก Attendance_Daily]
 *  - L-R: OT(บาท), ค่าคอมฯ, ค่าวัดหน้างาน, ค่าหาโครง, เบี้ยขยัน, ค่าประจำตำแหน่ง, เงินพิเศษ/มือถือ
 *  - S-AA: หักขาดงาน, หักมาสาย(นาทีจริง), %PVD, หักPVD, หักยูนิฟอร์ม, หักสินค้า, หักเสียหาย, หักอื่นๆ, หักขาดวันห้ามหยุด
 *  - AB-AG: รายได้สุทธิ, ประกันสังคม(5% สูงสุด 875), ภาษี(PND 1), ยอดจ่ายสุทธิ, ธนาคาร, เลขบัญชี
 */

const CLEAN_CALC_HEADERS = [
  'รหัสพนักงาน', 'ชื่อ-นามสกุล', 'ชื่อเล่น', 'ตำแหน่ง', 'วันที่เริ่มงาน', 'ฐานเงินเดือน',
  'วันมาทำงาน', 'ชั่วโมงทำงานปกติ', 'OT จ่ายจริง (ชม.)', 'มาสาย (นาที)', 'ขาดงาน (ชม.)',
  'OT (บาท)', 'ค่าคอมมิชชั่น', 'ค่าวัดหน้างาน', 'ค่าหาโครง', 'เบี้ยขยัน', 'ค่าประจำตำแหน่ง', 'เงินพิเศษ / ค่ามือถือ',
  'หักขาดงาน (บาท)', 'หักมาสาย (บาท)', '% กองทุนสำรองฯ', 'หักกองทุนสำรองฯ',
  'หักค่าชุดยูนิฟอร์ม', 'หักค่าสินค้า', 'หักค่าเสียหาย', 'เงินหักอื่นๆ (ลืมสแกน)', 'หักขาดวันห้ามหยุด',
  'รายได้สุทธิ', 'ประกันสังคม', 'ภาษี (PND 1)', 'ยอดจ่ายเงินสุทธิ', 'ธนาคาร', 'เลขที่บัญชี'
];

function normEmpCode(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  return s.replace(/^0+/, '') || s;
}

function getPayrollDb() {
  const cfg = getAppConfig();
  if (!cfg.PAYROLL_SHEET_ID) {
    throw new Error('ยังไม่ได้ตั้งค่า PAYROLL_SHEET_ID ใน Script Properties (นำ ID ของ Google Sheet เงินเดือนมาใส่ก่อนครับ)');
  }
  return SpreadsheetApp.openById(cfg.PAYROLL_SHEET_ID);
}

/**
 * จัดระเบียบ Google Sheet เงินเดือน:
 * 1. สำรองชีต Calculation เดิมเป็น Calculation_Backup (ดึงฐานเงินเดือน/ธนาคาร/ค่าประจำตำแหน่งเดิมมาด้วย)
 * 2. สร้างชีต Calculation ใหม่แบบเรียบง่าย (33 คอลัมน์ A-AG) ผูกสูตรอัตโนมัติครบ
 * 3. ลบชีตที่ไม่ได้ใช้ (Sheet1, Sheet2, Attendant, เบี้ยขยันและเงินรางวัล) โดยเก็บ Time Clock ไว้ตรวจเทียบ
 */
function setupCleanPayrollSheet(actor) {
  const ss = getPayrollDb();

  // อ่านข้อมูลฐานเงินเดือน/ธนาคารเดิมจาก Calculation (ถ้ามี) เพื่อไม่ให้ต้องกรอกใหม่
  const oldMap = {};
  const oldCalc = ss.getSheetByName('Calculation');
  if (oldCalc && oldCalc.getLastRow() >= 3) {
    const lastCol = oldCalc.getLastColumn();
    const vals = oldCalc.getRange(1, 1, oldCalc.getLastRow(), Math.min(lastCol, 63)).getValues();
    const isAlreadyClean = String(vals[0][6] || '').indexOf('วันมาทำงาน') !== -1;
    for (let r = (isAlreadyClean ? 1 : 2); r < vals.length; r++) {
      const row = vals[r];
      const name = String(row[1] || '').trim();
      const nick = String(row[2] || '').trim();
      if (!name && !nick) continue;
      const info = isAlreadyClean ? {
        base_salary: Number(row[5]) || 0,
        position_allowance: Number(row[16]) || 0,
        phone_allowance: Number(row[17]) || 0,
        pvd_rate: Number(row[20]) || 0,
        bank: String(row[31] || ''),
        bank_account: String(row[32] || '')
      } : {
        base_salary: Number(row[5]) || 0,
        position_allowance: Number(row[46]) || 0,
        phone_allowance: Number(row[47]) || 0,
        pvd_rate: (Number(row[5]) > 0 && Number(row[50]) < 0) ? Math.round((Math.abs(Number(row[50])) / Number(row[5])) * 1000) / 1000 : 0,
        bank: String(row[61] || ''),
        bank_account: String(row[62] || '')
      };
      if (name) oldMap[name] = info;
      if (nick) oldMap[nick] = info;
    }

    // สำรองชีตเดิมไว้เป็น Calculation_Backup
    const oldBackup = ss.getSheetByName('Calculation_Backup');
    if (oldBackup) ss.deleteSheet(oldBackup);
    oldCalc.setName('Calculation_Backup');
  }

  const sheet = ss.insertSheet('Calculation', 0);
  sheet.getRange(1, 1, 1, CLEAN_CALC_HEADERS.length).setValues([CLEAN_CALC_HEADERS])
    .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff').setWrap(true);
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(3);

  // เติมรายชื่อพนักงานจาก Factory_Payroll_DB > Employees
  const emps = repoGetEmployees().filter(isActiveEmp);
  const rows = emps.map((e, idx) => {
    const r = idx + 2;
    const old = oldMap[String(e.name || '').trim()] || oldMap[String(e.nickname || '').trim()] || {};
    return [
      e.code || e.employee_id,
      e.name || '',
      e.nickname || '',
      e.position || '',
      e.hire_date || '',
      old.base_salary || 0,
      0, 0, 0, 0, 0,
      `=ROUND(I${r}*(F${r}/240)*1.5, 2)`,
      `=IFERROR(VLOOKUP(C${r}, 'ค่าคอมฯ'!X:AA, 4, 0), 0)`,
      0,
      0,
      0,
      old.position_allowance || 0,
      old.phone_allowance || 0,
      `=ROUND(-K${r}*(F${r}/240), 2)`,
      `=ROUND(-(J${r}/60)*(F${r}/240), 2)`,
      old.pvd_rate || 0,
      `=ROUND(-F${r}*U${r}, 2)`,
      0, 0, 0, 0, 0,
      `=ROUND(F${r}+SUM(L${r}:T${r})+SUM(V${r}:AA${r}), 0)`,
      `=IF(F${r}<100, 0, -ROUND(MIN(F${r}*0.05, 875), 0))`,
      0,
      `=ROUNDUP(AB${r}+AC${r}+AD${r}, 0)`,
      old.bank || '',
      old.bank_account || ''
    ];
  });

  if (rows.length) {
    sheet.getRange(2, 1, rows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 33, rows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 1, rows.length, CLEAN_CALC_HEADERS.length).setValues(rows);
    sheet.getRange(2, 6, rows.length, 1).setNumberFormat('#,##0.00');
    sheet.getRange(2, 12, rows.length, 9).setNumberFormat('#,##0.00');
    sheet.getRange(2, 21, rows.length, 1).setNumberFormat('0.0%');
    sheet.getRange(2, 22, rows.length, 10).setNumberFormat('#,##0.00');
  }

  // ลบชีตที่ไม่ได้ใช้ออก (ยังคง Time Clock, ค่าคอมฯ, ค่าวัดหน้างาน, ค่าหาโครง, Uniform, PND 1, สรุปบัญชีเงินเดือน, Calculation_Backup ไว้)
  const unusedTabs = ['Sheet1', 'Sheet2', 'Attendant', 'เบี้ยขยันและเงินรางวัล'];
  const deleted = [];
  unusedTabs.forEach(tabName => {
    const s = ss.getSheetByName(tabName);
    if (s) {
      ss.deleteSheet(s);
      deleted.push(tabName);
    }
  });

  repoAppendAuditLog(actor || 'admin', 'SETUP_CLEAN_PAYROLL', 'Calculation', 'INIT',
    null, { employeesAdded: rows.length, deletedTabs: deleted }, 'จัดโครงสร้างชีต Calculation ใหม่และลบชีตที่ไม่ได้ใช้');

  return { employeesAdded: rows.length, deletedTabs: deleted, sheetUrl: ss.getUrl() };
}

/**
 * ส่งข้อมูลของเดือนที่เลือกเข้า Google Sheet เงินเดือน:
 * 1. เขียนชีต "Time Clock" (15 คอลัมน์) เผื่อไว้ตรวจเทียบในช่วงแรก
 * 2. เขียนสรุปรายคนตรงเข้าชีต "Calculation" (วันมาทำงาน, ชม.ทำงาน, OT, นาทีสาย, ขาดงาน, เบี้ยขยันเบื้องต้น)
 */
function syncTimeClockToPayrollSheet(yearMonth, actor) {
  const payrollSs = getPayrollDb();

  // 1) เขียนชีต Time Clock (15 คอลัมน์)
  let tcSheet = payrollSs.getSheetByName('Time Clock');
  if (!tcSheet) tcSheet = payrollSs.insertSheet('Time Clock');

  const tcHeaders = [
    'รหัสพนักงาน', 'ชื่อ', 'วันที่', 'ตารางเวลา', 'เวลาทำงานจริง',
    'เวลาต้องทำ', 'โอที ระดับ1', 'โอที ระดับ2', 'โอที ระดับ3', 'มาสาย',
    'ออกก่อนเวลา', 'ขาดงาน', 'พักเที่ยง', 'เวลาเข้างาน', 'เวลาออกงาน'
  ];
  const holidaySet = repoGetHolidaySet();
  const dailyRows = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows
    .filter(r => String(r.work_date).indexOf(yearMonth) === 0)
    .sort((a, b) => (Number(a.code || a.employee_id) - Number(b.code || b.employee_id)) ||
      String(a.work_date).localeCompare(String(b.work_date)));

  if (!dailyRows.length) {
    throw new Error('ยังไม่มีข้อมูลรายวันของเดือน ' + yearMonth + ' กรุณากด "คำนวณใหม่" ก่อนส่งข้อมูลครับ');
  }

  const tcData = [tcHeaders];
  const byEmp = {};

  // นับจำนวนสแกนดิบต่อ (employee_id|work_date) จาก Attendance_Raw_YYYY เพื่อยังหักค่าลืมสแกน 10 บ./ครั้ง แม้แอดมินจะเติมเวลาให้แล้ว
  const rawCountByEmpDate = {};
  try {
    repoReadRawByYear(yearMonth.slice(0, 4)).rows.forEach(rw => {
      const ts = String(rw.timestamp || '').trim();
      if (ts.indexOf(yearMonth) !== 0) return;
      const d = ts.slice(0, 10);
      const eid = String(rw.employee_id || '').trim();
      if (!eid || !d) return;
      const rk = eid + '|' + d;
      rawCountByEmpDate[rk] = (rawCountByEmpDate[rk] || 0) + 1;
    });
  } catch (e) {
    Logger.log('read raw for missed scan penalty skip: ' + e.message);
  }

  dailyRows.forEach(r => {
    const p = String(r.work_date).split('-');
    const off = isOffDay(String(r.work_date), holidaySet);
    tcData.push([
      r.code || r.employee_id, r.name, p[2] + '/' + p[1] + '/' + p[0],
      off ? '' : 'ค่าเริ่มต้น',
      minutesToHhMm(r.work_minutes), off ? '0:00' : '8:00',
      hoursToHhMm(r.ot_paid_hours), '0:00', '0:00',
      minutesToHhMm(r.late_min), minutesToHhMm(r.early_leave_min), minutesToHhMm(r.absent_min),
      off ? '0:00' : '1:00', r.first_in || '', r.last_out || ''
    ]);

    const key = normEmpCode(r.code || r.employee_id);
    if (!byEmp[key]) {
      byEmp[key] = { workDays: 0, workMin: 0, otHours: 0, lateMin: 0, absentMin: 0, leaveHours: 0, missingScanCount: 0, days: [] };
    }
    if (r.first_in || Number(r.work_minutes || 0) > 0) byEmp[key].workDays++;
    byEmp[key].workMin += Number(r.work_minutes || 0);
    byEmp[key].otHours += Number(r.ot_paid_hours || 0);
    byEmp[key].lateMin += Number(r.late_min || 0);
    byEmp[key].absentMin += Number(r.absent_min || 0);
    byEmp[key].leaveHours += Number(r.leave_hours || 0);

    const rawKey = String(r.employee_id || '').trim() + '|' + String(r.work_date || '').trim();
    const rawCnt = rawCountByEmpDate[rawKey] || 0;
    const noteStr = String(r.admin_note || '');
    const isOffsiteNote = noteStr.indexOf('นอกสถานที่') !== -1 || noteStr.indexOf('ต่างจังหวัด') !== -1;
    if (String(r.missing_scan || '').trim()) {
      byEmp[key].missingScanCount += 1;
    } else if (String(r.status || '').toUpperCase() === 'CORRECTED' && (r.first_in || r.last_out) && !isOffsiteNote) {
      const expectedScans = (r.first_in ? 1 : 0) + (r.last_out ? 1 : 0);
      if (rawCnt < expectedScans) {
        byEmp[key].missingScanCount += (expectedScans - rawCnt);
      }
    }
    byEmp[key].days.push(r);
  });

  tcSheet.clearContents();
  if (tcData.length > tcSheet.getMaxRows()) {
    tcSheet.insertRowsAfter(tcSheet.getMaxRows(), tcData.length - tcSheet.getMaxRows());
  }
  tcSheet.getRange(1, 1, tcData.length, tcHeaders.length).setValues(tcData);

  // 2) ส่งสรุปรายคนตรงเข้าชีต Calculation (โครงสร้างใหม่ A-AG) + เพิ่มพนักงานใหม่ที่เป็น ACTIVE ให้อัตโนมัติ
  let calcUpdated = 0;
  let calcAdded = 0;
  const calcSheet = payrollSs.getSheetByName('Calculation');
  if (calcSheet && calcSheet.getLastRow() >= 1 && String(calcSheet.getRange(1, 7).getValue()).indexOf('วันมาทำงาน') !== -1) {
    // ตรวจหาพนักงาน ACTIVE ที่ยังไม่มีใน Calculation แล้วเพิ่มแถวพร้อมสูตรให้อัตโนมัติ
    const existingCodes = new Set();
    if (calcSheet.getLastRow() >= 2) {
      calcSheet.getRange(2, 1, calcSheet.getLastRow() - 1, 1).getValues().forEach(c => {
        const k = normEmpCode(c[0]);
        if (k) existingCodes.add(k);
      });
    }
    const activeEmps = repoGetEmployees().filter(isActiveEmp);
    const missingEmps = activeEmps.filter(e => !existingCodes.has(normEmpCode(e.code || e.employee_id)));
    if (missingEmps.length) {
      const startRow = calcSheet.getLastRow() + 1;
      const newRows = missingEmps.map((e, idx) => {
        const r = startRow + idx;
        return [
          e.code || e.employee_id, e.name || '', e.nickname || '', e.position || '', e.hire_date || '', 0,
          0, 0, 0, 0, 0,
          `=ROUND(I${r}*(F${r}/240)*1.5, 2)`,
          `=IFERROR(VLOOKUP(C${r}, 'ค่าคอมฯ'!X:AA, 4, 0), 0)`,
          0,
          0,
          0, 0, 0,
          `=ROUND(-K${r}*(F${r}/240), 2)`,
          `=ROUND(-(J${r}/60)*(F${r}/240), 2)`,
          0,
          `=ROUND(-F${r}*U${r}, 2)`,
          0, 0, 0, 0, 0,
          `=ROUND(F${r}+SUM(L${r}:T${r})+SUM(V${r}:AA${r}), 0)`,
          `=IF(F${r}<100, 0, -ROUND(MIN(F${r}*0.05, 875), 0))`,
          0,
          `=ROUNDUP(AB${r}+AC${r}+AD${r}, 0)`,
          '', ''
        ];
      });
      if (startRow + newRows.length - 1 > calcSheet.getMaxRows()) {
        calcSheet.insertRowsAfter(calcSheet.getMaxRows(), newRows.length);
      }
      calcSheet.getRange(startRow, 1, newRows.length, 1).setNumberFormat('@');
      calcSheet.getRange(startRow, 33, newRows.length, 1).setNumberFormat('@');
      calcSheet.getRange(startRow, 1, newRows.length, CLEAN_CALC_HEADERS.length).setValues(newRows);
      calcSheet.getRange(startRow, 6, newRows.length, 1).setNumberFormat('#,##0.00');
      calcSheet.getRange(startRow, 12, newRows.length, 9).setNumberFormat('#,##0.00');
      calcSheet.getRange(startRow, 21, newRows.length, 1).setNumberFormat('0.0%');
      calcSheet.getRange(startRow, 22, newRows.length, 10).setNumberFormat('#,##0.00');
      calcAdded = newRows.length;
    }

    const lastRow = calcSheet.getLastRow();
    if (lastRow >= 2) {
      ensureBonusSheets();
      ensureEmployeeProfileColumns();
      const empByCode = {};
      repoReadAll(SHEETS.EMPLOYEES).rows.forEach(e => {
        const k = normEmpCode(e.code || e.employee_id);
        if (k) empByCode[k] = e;
      });

      const prevStreakMap = getPrevMonthDiligenceStreaks(yearMonth);
      const codes = calcSheet.getRange(2, 1, lastRow - 1, 1).getValues();
      const profileGrid = calcSheet.getRange(2, 2, lastRow - 1, 4).getValues(); // B-E: name, nickname, position, hire_date
      const baseSalaryCol = calcSheet.getRange(2, 6, lastRow - 1, 1).getValues(); // F: ฐานเงินเดือน
      const statsGrid = calcSheet.getRange(2, 7, lastRow - 1, 5).getValues();   // G-K
      const diligenceCol = calcSheet.getRange(2, 16, lastRow - 1, 1).getValues(); // P: เบี้ยขยัน
      const posAllowCol = calcSheet.getRange(2, 17, lastRow - 1, 1).getValues();  // Q: ค่าประจำตำแหน่ง
      const pvdCol = calcSheet.getRange(2, 21, lastRow - 1, 1).getValues();       // U: % PVD

      // เก็บวันที่ลาป่วยแบบมีใบรับรองแพทย์ (SICK_WITH_CERT) ต่อพนักงาน (ยกเว้นไม่ถือว่าผิดกฎลาต่อเนื่อง)
      const certSickByCode = getCertifiedSickDatesByCode();
      const uniformCol = calcSheet.getRange(2, 23, lastRow - 1, 1).getValues();   // W: หักชุดยูนิฟอร์ม
      const otherDedCol = calcSheet.getRange(2, 26, lastRow - 1, 1).getValues();  // Z: เงินหักอื่นๆ (ลืมสแกน)
      const forbidCol = calcSheet.getRange(2, 27, lastRow - 1, 1).getValues();    // AA: หักขาดวันห้ามหยุด
      const bankGrid = calcSheet.getRange(2, 32, lastRow - 1, 2).getValues();     // AF-AG: bank, account
      const monthlyLogs = [];

      for (let i = 0; i < codes.length; i++) {
        const code = normEmpCode(codes[i][0]);
        const emp = empByCode[code];
        const baseSalary = Number(baseSalaryCol[i][0]) || 0;
        let uniformDeduct = 0;

        if (emp) {
          if (emp.name) profileGrid[i][0] = emp.name;
          if (emp.nickname) profileGrid[i][1] = emp.nickname;
          if (emp.position) profileGrid[i][2] = emp.position;
          if (emp.hire_date) profileGrid[i][3] = repoNormalizeDate(emp.hire_date);
          if (emp.pvd_rate !== undefined && String(emp.pvd_rate).trim() !== '') {
            const rawPvd = Number(String(emp.pvd_rate).replace('%', '').trim());
            if (!isNaN(rawPvd)) {
              pvdCol[i][0] = rawPvd > 1 ? Math.round(rawPvd * 100) / 10000 : rawPvd;
            }
          }
          if (emp.bank_name) bankGrid[i][0] = String(emp.bank_name);
          if (emp.bank_account) bankGrid[i][1] = String(emp.bank_account);

          // หักมัดจำชุดยูนิฟอร์มอัตโนมัติ (เป้า 4,000 บาท)
          const paid = Number(emp.uniform_deposit_paid) || 0;
          const monthly = Number(emp.uniform_monthly_deduct) || 0;
          if (monthly > 0 && paid < 4000) {
            uniformDeduct = Math.min(monthly, Math.max(0, 4000 - paid));
            uniformCol[i][0] = -round2(uniformDeduct);
          } else if (monthly > 0 && paid >= 4000) {
            uniformCol[i][0] = 0;
          }
        }

        const st = byEmp[code];
        if (!st) continue;
        statsGrid[i] = [
          st.workDays,
          round2(st.workMin / 60),
          round2(st.otHours),
          Math.round(st.lateMin),
          round2(st.absentMin / 60)
        ];

        // 1) เบี้ยขยันต่อเนื่องอัตโนมัติ (500 -> 650 -> 800)
        // กรณีเดือนเปลี่ยนผ่านที่ยังไม่มีประวัติเดือนก่อนหน้า (prevStreak = 0) แต่แอดมินตั้งไว้ที่ 650 หรือ 800 แล้ว -> คงขั้นนั้นไว้ไม่ให้ทับกลับเป็น 500
        const eligible = (st.lateMin === 0 && st.absentMin === 0 && st.leaveHours === 0 && st.workDays > 0);
        let streak = 0;
        let dilAmt = 0;
        if (eligible) {
          const prevSt = prevStreakMap[code] || 0;
          const existingDil = Number(diligenceCol[i][0]) || 0;
          if (prevSt === 0 && existingDil >= 800) {
            streak = 3;
            dilAmt = 800;
          } else if (prevSt === 0 && existingDil >= 650) {
            streak = 2;
            dilAmt = 650;
          } else {
            streak = prevSt + 1;
            dilAmt = streak >= 3 ? 800 : (streak === 2 ? 650 : 500);
          }
        }
        diligenceCol[i][0] = dilAmt;

        // 2) หักลืมสแกนนิ้วอัตโนมัติ (-10 บาท/ครั้ง)
        const missedPenalty = st.missingScanCount > 0 ? -(st.missingScanCount * 10) : 0;
        otherDedCol[i][0] = missedPenalty;

        // 3) ตรวจกฎลา/หยุดต่อเนื่อง (นับเฉพาะเต็มวัน >= 8 ชม.: วันทำงานติดกัน >= 24 ชม. หรือ รวมวันหยุด >= 32 ชม. และมีวันลา >= 16 ชม.; ยกเว้นลาป่วยมีใบรับรองแพทย์/ลาอบรม)
        // หักจากค่าประจำตำแหน่งตามจริงเท่านั้น (ไม่หักทั้งก้อนและไม่ไล่หักเงินอื่นอัตโนมัติ)
        const baseSal = Number(baseSalaryCol[i][0]) || 0;
        const posAllowance = Number(posAllowCol[i][0]) || 0;
        const forbid = computeForbidAbsentDeduction(st.days, baseSal, posAllowance, certSickByCode[code]);
        forbidCol[i][0] = forbid.deductAmount;

        monthlyLogs.push({
          year_month: yearMonth,
          employee_id: emp ? String(emp.employee_id) : code,
          code: emp ? String(emp.code || code) : String(codes[i][0] || code),
          name: emp ? String(emp.name || '') : String(profileGrid[i][0] || ''),
          work_days: st.workDays,
          late_min: Math.round(st.lateMin),
          absent_min: Math.round(st.absentMin),
          leave_hours: round2(st.leaveHours),
          diligence_eligible: eligible ? 'TRUE' : 'FALSE',
          diligence_streak: streak,
          diligence_amount: dilAmt,
          missing_scan_count: st.missingScanCount,
          forbid_absent_days: forbid.daysCount,
          forbid_absent_deduct: forbid.deductAmount,
          uniform_deducted: round2(uniformDeduct),
          uniform_applied: 'FALSE',
          updated_at: nowStr()
        });
        calcUpdated++;
      }

      calcSheet.getRange(2, 2, lastRow - 1, 4).setValues(profileGrid);
      calcSheet.getRange(2, 7, lastRow - 1, 5).setValues(statsGrid);
      calcSheet.getRange(2, 16, lastRow - 1, 1).setValues(diligenceCol);
      calcSheet.getRange(2, 21, lastRow - 1, 1).setNumberFormat('0.0%').setValues(pvdCol);
      calcSheet.getRange(2, 23, lastRow - 1, 1).setValues(uniformCol);
      calcSheet.getRange(2, 26, lastRow - 1, 1).setValues(otherDedCol);
      calcSheet.getRange(2, 27, lastRow - 1, 1).setValues(forbidCol);
      calcSheet.getRange(2, 32, lastRow - 1, 2).setNumberFormat('@').setValues(bankGrid);

      upsertPayrollMonthlyLogs(yearMonth, monthlyLogs);
    }
  }

  // ซิงก์ยอดรวม ค่าวัดหน้างาน (N), ค่าหาโครง (O), ค่าคอมมิชชั่น (M), และอัปเดต สรุปบัญชีเงินเดือน
  syncBonusTotalsToCalculation(yearMonth);
  syncCommissionToCalculation(yearMonth);
  SpreadsheetApp.flush();
  updateMonthlyAccountingSummary(yearMonth, actor);
  try { upsertPvdLedgerForMonth(yearMonth, actor); } catch (e) { Logger.log('upsertPvdLedgerForMonth skip: ' + e.message); }
  try { upsertYtdLedgerForMonth(yearMonth, actor); } catch (e) { Logger.log('upsertYtdLedgerForMonth skip: ' + e.message); }

  repoAppendAuditLog(actor || 'admin', 'SYNC_PAYROLL', 'Calculation', yearMonth,
    null, { timeClockRows: tcData.length - 1, calcUpdated: calcUpdated, calcAdded: calcAdded }, 'ส่งข้อมูลเวลาเข้า Calculation + Time Clock');

  return { rowsWritten: tcData.length - 1, calcUpdated: calcUpdated, calcAdded: calcAdded, sheetUrl: payrollSs.getUrl() };
}

/**
 * อ่านข้อมูลสรุปเงินเดือนและสลิปจากชีต Calculation (รองรับโครงสร้างใหม่ A-AG และแจ้งเตือนถ้ายังเป็นโครงสร้างเก่า)
 */
function getPayrollDashboardData(yearMonth) {
  const payrollSs = getPayrollDb();
  const sheet = payrollSs.getSheetByName('Calculation');
  if (!sheet) throw new Error('ไม่พบชีต "Calculation" ใน Google Sheet เงินเดือนครับ');

  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { sheetUrl: payrollSs.getUrl(), isCleanLayout: true, periodTitle: '', employees: [] };

  const isCleanLayout = String(sheet.getRange(1, 7).getValue()).indexOf('วันมาทำงาน') !== -1;
  const maxCol = isCleanLayout ? 33 : Math.min(sheet.getLastColumn(), 63);
  const values = sheet.getRange(1, 1, lastRow, maxCol).getValues();

  const numVal = v => { const n = Number(v); return isNaN(n) ? 0 : Math.round(n * 100) / 100; };
  const dateFmt = v => (v instanceof Date ? Utilities.formatDate(v, TIMEZONE, 'dd/MM/yyyy') : String(v || ''));

  const empProfileByCode = {};
  repoGetEmployees().forEach(e => {
    const k = normEmpCode(e.code || e.employee_id);
    if (k) empProfileByCode[k] = e;
  });

  // รวมชั่วโมงลาที่ได้สิทธิ์ และเก็บรายวันของแต่ละคนในเดือนที่เลือกจาก Attendance_Daily
  const leaveHrsByCode = {};
  const dailyRowsByCode = {};
  const ym = String(yearMonth || '').trim() || Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM');
  if (/^\d{4}-\d{2}$/.test(ym)) {
    repoReadAll(SHEETS.ATTENDANCE_DAILY).rows
      .filter(r => String(r.work_date || '').indexOf(ym) === 0)
      .forEach(r => {
        const k = normEmpCode(r.code || r.employee_id);
        if (!k) return;
        leaveHrsByCode[k] = round2((leaveHrsByCode[k] || 0) + Number(r.leave_hours || 0));
        (dailyRowsByCode[k] = dailyRowsByCode[k] || []).push(r);
      });
  }
  const certSickByCode = getCertifiedSickDatesByCode();

  // รวมยอดเงินสะสมกองทุนสำรองเลี้ยงชีพ (ส่วนพนักงานสะสม) จาก PVD_Ledger ตั้งแต่เริ่มจนถึงเดือนที่เลือก
  const pvdEmpAccumByCode = {};
  const pvdHasCurMonthSet = new Set();
  try {
    ensurePvdLedgerSheet();
    repoReadAll(SHEETS.PVD_LEDGER).rows.forEach(r => {
      const rym = String(r.year_month || '').trim();
      if (!/^\d{4}-\d{2}$/.test(rym) || rym > ym) return;
      const k = normEmpCode(r.code);
      if (!k) return;
      pvdEmpAccumByCode[k] = round2((pvdEmpAccumByCode[k] || 0) + (Number(r.emp_contribution) || 0));
      if (rym === ym) pvdHasCurMonthSet.add(k);
    });
  } catch (e) {
    Logger.log('read PVD_Ledger skip: ' + e.message);
  }

  // รวมยอดเงินสะสมรายปี (YTD: รายได้สุทธิ / ภาษี / ประกันสังคม) จาก YTD_Ledger ตั้งแต่มกราคมของปีนั้นจนถึงเดือนที่เลือก
  const ytdIncomeByCode = {};
  const ytdTaxByCode = {};
  const ytdSsoByCode = {};
  const ytdHasCurMonthSet = new Set();
  const ymYear = ym.slice(0, 4);
  try {
    ensureYtdLedgerSheet();
    repoReadAll(SHEETS.YTD_LEDGER).rows.forEach(r => {
      const rym = String(r.year_month || '').trim();
      if (!/^\d{4}-\d{2}$/.test(rym) || rym.slice(0, 4) !== ymYear || rym > ym) return;
      const k = normEmpCode(r.code);
      if (!k) return;
      ytdIncomeByCode[k] = round2((ytdIncomeByCode[k] || 0) + (Number(r.income) || 0));
      ytdTaxByCode[k] = round2((ytdTaxByCode[k] || 0) + Math.abs(Number(r.tax) || 0));
      ytdSsoByCode[k] = round2((ytdSsoByCode[k] || 0) + Math.abs(Number(r.sso) || 0));
      if (rym === ym) ytdHasCurMonthSet.add(k);
    });
  } catch (e) {
    Logger.log('read YTD_Ledger skip: ' + e.message);
  }

  // เช็กว่าเดือนนี้ทบยอดมัดจำยูนิฟอร์มไปแล้วหรือยัง (ใน Payroll_Monthly_Log)
  const uniAppliedSet = new Set();
  try {
    repoReadAll(SHEETS.PAYROLL_MONTHLY_LOG).rows
      .filter(r => String(r.year_month || '').trim() === ym && String(r.uniform_applied || '').toUpperCase() === 'TRUE')
      .forEach(r => {
        const k = normEmpCode(r.code || r.employee_id);
        if (k) uniAppliedSet.add(k);
      });
  } catch (e) {}

  const employees = [];
  const startRow = isCleanLayout ? 1 : 2;
  for (let r = startRow; r < values.length; r++) {
    const row = values[r];
    const code = String(row[0] || '').trim();
    const name = String(row[1] || '').trim();
    const nickname = String(row[2] || '').trim();
    if (!name && !nickname) continue;
    if (name.indexOf('รวม') === 0 || code.indexOf('รวม') === 0) continue;
    const normK = normEmpCode(code);
    const prof = empProfileByCode[normK] || {};

    if (isCleanLayout) {
      const curPvd = Math.abs(numVal(row[21]));
      const curUni = Math.abs(numVal(row[22]));
      const paidUni = Number(prof.uniform_deposit_paid) || 0;
      const uniAccum = round2(uniAppliedSet.has(normK) ? paidUni : (paidUni + curUni));
      const pvdEmpAccum = round2((pvdEmpAccumByCode[normK] || 0) + (pvdHasCurMonthSet.has(normK) ? 0 : curPvd));
      const curYtdInc = Math.max(0, round2(numVal(row[30])));
      const curYtdTax = round2(Math.abs(numVal(row[29])));
      const curYtdSso = round2(Math.abs(numVal(row[28])));
      const ytdIncome = round2((ytdIncomeByCode[normK] || 0) + (ytdHasCurMonthSet.has(normK) ? 0 : curYtdInc));
      const ytdTax = round2((ytdTaxByCode[normK] || 0) + (ytdHasCurMonthSet.has(normK) ? 0 : curYtdTax));
      const ytdSso = round2((ytdSsoByCode[normK] || 0) + (ytdHasCurMonthSet.has(normK) ? 0 : curYtdSso));
      const baseSalVal = numVal(row[5]);
      const posAllowVal = numVal(row[16]);
      const forbidInfo = computeForbidAbsentDeduction(dailyRowsByCode[normK] || [], baseSalVal, posAllowVal, certSickByCode[normK]);
      employees.push({
        rowIndex: r + 1,
        code: code, name: name, nickname: nickname, position: String(row[3] || ''),
        title: String(prof.title || ''),
        national_id: String(prof.national_id || ''),
        email: String(prof.email || ''),
        pvd_join_date: repoNormalizeDate(prof.pvd_join_date || ''),
        hire_date: dateFmt(row[4]), hire_date_iso: repoNormalizeDate(prof.hire_date || row[4]),
        base_salary: baseSalVal,
        work_days: numVal(row[6]), work_hours: numVal(row[7]), leave_hours: leaveHrsByCode[normK] || 0, ot15_hours: numVal(row[8]), late_min: numVal(row[9]), absent_hours: numVal(row[10]),
        ot_baht: numVal(row[11]), commission: numVal(row[12]), measurement: numVal(row[13]), frame_bonus: numVal(row[14]),
        diligence: numVal(row[15]), position_allowance: posAllowVal, phone_allowance: numVal(row[17]),
        deduct_absent: numVal(row[18]), deduct_late: numVal(row[19]),
        pvd_rate: (Number(row[20]) || 0) || ((Number(prof.pvd_rate) || 0) / 100),
        deduct_pvd: numVal(row[21]),
        deduct_uniform: numVal(row[22]), deduct_goods: numVal(row[23]), deduct_damage: numVal(row[24]),
        deduct_other: numVal(row[25]), deduct_forbid_absent: numVal(row[26]),
        forbid_info: forbidInfo,
        gross_income: numVal(row[27]), sso: numVal(row[28]), tax: numVal(row[29]), net_pay: numVal(row[30]),
        uniform_accum: uniAccum,
        pvd_emp_accum: pvdEmpAccum,
        ytd_income: ytdIncome,
        ytd_tax: ytdTax,
        ytd_sso: ytdSso,
        bank: String(prof.bank_name || row[31] || ''), bank_account: String(prof.bank_account || row[32] || '')
      });
    } else {
      employees.push({
        rowIndex: r + 1,
        code: code, name: name, nickname: nickname, position: String(row[3] || ''),
        hire_date: dateFmt(row[4]), hire_date_iso: repoNormalizeDate(row[4]),
        base_salary: numVal(row[5]),
        work_hours: numVal(row[37]), ot15_hours: numVal(row[38]),
        ot_baht: numVal(row[41]), commission: numVal(row[42]), measurement: numVal(row[43]), frame_bonus: numVal(row[44]),
        diligence: numVal(row[45]), position_allowance: numVal(row[46]), phone_allowance: numVal(row[47]),
        deduct_absent: numVal(row[48]), deduct_pvd: numVal(row[50]), deduct_uniform: numVal(row[51]),
        deduct_goods: numVal(row[52]), deduct_damage: numVal(row[53]), deduct_other: numVal(row[54]),
        deduct_forbid_absent: numVal(row[55]), deduct_late: numVal(row[56]),
        gross_income: numVal(row[57]), sso: numVal(row[58]), tax: numVal(row[59]), net_pay: numVal(row[60]),
        bank: String(row[61] || ''), bank_account: String(row[62] || '')
      });
    }
  }

  return {
    sheetUrl: payrollSs.getUrl(),
    isCleanLayout: isCleanLayout,
    periodTitle: isCleanLayout ? '' : String(values[0][6] || ''),
    logoDataUrl: typeof COMPANY_LOGO_DATA_URL !== 'undefined' ? COMPANY_LOGO_DATA_URL : '',
    holidays: Array.from(repoGetHolidaySet()),
    employees: employees
  };
}

/**
 * แปลงสลิปเงินเดือน HTML (พร้อมโลโก้บริษัท) เป็นไฟล์ PDF แล้วบันทึกเข้า Google Drive แบบ Private
 * โครงสร้างโฟลเดอร์: <DRIVE_FOLDER_ID>/PaySlips/<YYYY-MM>/
 */
function savePaySlipPdfToDrive(htmlContent, fileName, yearMonth, actor) {
  const cfg = getAppConfig();
  if (!cfg.DRIVE_FOLDER_ID) {
    throw new Error('ยังไม่ได้ตั้งค่า DRIVE_FOLDER_ID ใน Script Properties ครับ');
  }
  const root = DriveApp.getFolderById(cfg.DRIVE_FOLDER_ID);
  const slipsRoot = getOrCreateSubFolder(root, 'PaySlips');
  const monthFolder = getOrCreateSubFolder(slipsRoot, String(yearMonth || todayStr().slice(0, 7)));

  const safeName = String(fileName || 'PaySlip.pdf').replace(/[\\/:*?"<>|]/g, '_');
  const pdfBlob = Utilities.newBlob(htmlContent, 'text/html', 'slip.html')
    .getAs('application/pdf')
    .setName(safeName.endsWith('.pdf') ? safeName : safeName + '.pdf');

  // หากมีไฟล์ชื่อซ้ำในเดือนเดียวกัน ให้ลบไฟล์เก่าก่อนแล้วสร้างใหม่ (อัปเดตเวอร์ชันล่าสุด)
  const existing = monthFolder.getFilesByName(pdfBlob.getName());
  while (existing.hasNext()) existing.next().setTrashed(true);

  const file = monthFolder.createFile(pdfBlob);
  repoAppendAuditLog(actor || 'admin', 'SAVE_PAYSLIP_PDF', 'Drive_PaySlips', file.getId(),
    null, { fileName: file.getName(), yearMonth: yearMonth }, 'บันทึกสลิปเงินเดือน PDF ลง Google Drive');

  return {
    fileId: file.getId(),
    fileName: file.getName(),
    fileUrl: file.getUrl(),
    folderUrl: monthFolder.getUrl()
  };
}

function updatePayrollCalculationRow(rowIndex, updates, actor) {
  const payrollSs = getPayrollDb();
  const sheet = payrollSs.getSheetByName('Calculation');
  if (!sheet) throw new Error('ไม่พบชีต "Calculation" ใน Google Sheet เงินเดือนครับ');

  const isCleanLayout = String(sheet.getRange(1, 7).getValue()).indexOf('วันมาทำงาน') !== -1;
  const colMap = isCleanLayout ? {
    base_salary: 6, diligence: 16, position_allowance: 17, phone_allowance: 18,
    deduct_uniform: 23, deduct_goods: 24, deduct_damage: 25, deduct_other: 26, deduct_forbid_absent: 27, tax: 30
  } : {
    base_salary: 6, diligence: 46, position_allowance: 47, phone_allowance: 48,
    deduct_goods: 53, deduct_damage: 54, deduct_other: 55, deduct_forbid_absent: 56
  };

  const before = {};
  const after = {};
  Object.keys(colMap).forEach(key => {
    if (updates[key] !== undefined && updates[key] !== '') {
      const cell = sheet.getRange(rowIndex, colMap[key]);
      before[key] = cell.getValue();
      const val = Number(updates[key]);
      if (!isNaN(val)) { cell.setValue(val); after[key] = val; }
    }
  });

  SpreadsheetApp.flush();
  try { CacheService.getScriptCache().remove('cache_base_salary_map'); } catch (_) {}

  // หากแอดมินปรับยอดเบี้ยขยันเอง (เช่น กด 650 หรือ 800 ในเดือนเปลี่ยนผ่าน) -> บันทึก diligence_streak ลง Payroll_Monthly_Log เพื่อให้เดือนถัดไปนับขั้นต่อเนื่องอัตโนมัติ
  if (after.diligence !== undefined) {
    try {
      const ym = String(updates.year_month || '').trim() || Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM');
      if (/^\d{4}-\d{2}$/.test(ym)) {
        const meta = sheet.getRange(rowIndex, 1, 1, 2).getValues()[0];
        const rawCode = String(meta[0] || '').trim();
        const empName = String(meta[1] || '').trim();
        const k = normEmpCode(rawCode);
        if (k) {
          const dilVal = Number(after.diligence) || 0;
          const streak = dilVal >= 800 ? 3 : (dilVal >= 650 ? 2 : (dilVal >= 500 ? 1 : 0));
          ensureBonusSheets();
          const logRows = repoReadAll(SHEETS.PAYROLL_MONTHLY_LOG).rows;
          const hit = logRows.find(r => String(r.year_month || '').trim() === ym && normEmpCode(r.code || r.employee_id) === k);
          if (hit) {
            repoUpdateRow(SHEETS.PAYROLL_MONTHLY_LOG, hit._rowIndex, {
              diligence_eligible: streak > 0 ? 'TRUE' : 'FALSE',
              diligence_streak: streak,
              diligence_amount: dilVal,
              updated_at: nowStr()
            });
          } else {
            repoAppendRow(SHEETS.PAYROLL_MONTHLY_LOG, {
              year_month: ym,
              employee_id: rawCode,
              code: rawCode,
              name: empName,
              work_days: 0, late_min: 0, absent_min: 0, leave_hours: 0,
              diligence_eligible: streak > 0 ? 'TRUE' : 'FALSE',
              diligence_streak: streak,
              diligence_amount: dilVal,
              missing_scan_count: 0, forbid_absent_days: 0, forbid_absent_deduct: 0,
              uniform_deducted: 0, uniform_applied: 'FALSE',
              updated_at: nowStr()
            });
          }
          repoClearCache();
        }
      }
    } catch (e) {
      Logger.log('sync diligence streak skip: ' + e.message);
    }
  }

  repoAppendAuditLog(actor || 'admin', 'EDIT_PAYROLL_ROW', 'Calculation', 'ROW_' + rowIndex, before, after, 'แก้ไขตัวเลขเงินเดือนจาก Dashboard');
  return { ok: true };
}

function getBaseSalaryMapFromPayroll() {
  return repoCacheGet('cache_base_salary_map', 120, function () {
    const map = {};
    try {
      const payrollSs = getPayrollDb();
      const sheet = payrollSs.getSheetByName('Calculation');
      if (!sheet || sheet.getLastRow() < 2) return map;
      const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues();
      vals.forEach(row => {
        const sal = Number(row[5]) || 0;
        if (sal <= 0) return;
        const code = normEmpCode(row[0]);
        const name = String(row[1] || '').trim();
        if (code) map['c:' + code] = sal;
        if (name) map['n:' + name] = sal;
      });
    } catch (_) {}
    return map;
  });
}

/* ================= Frame Finding (ค่าหาโครง) & Site Measure (ค่าวัดหน้างาน) ================= */

function calcFrameFindingFee(salesAmount) {
  const s = Number(salesAmount) || 0;
  if (s >= 200000) return 200;
  if (s >= 150000) return 150;
  if (s >= 100000) return 100;
  if (s >= 50000) return 50;
  if (s >= 1) return 40;
  return 0;
}

function calcSiteMeasureFee(salesAmount) {
  const s = Number(salesAmount) || 0;
  if (s >= 1000000) return 500;
  if (s >= 100000) return 300;
  if (s >= 20000) return 100;
  if (s >= 1) return 50;
  return 0;
}

function parseParticipantsJson(str) {
  try {
    const arr = JSON.parse(String(str || '[]'));
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function getMonthBonusData(yearMonth) {
  ensureBonusSheets();
  const ym = String(yearMonth || '').trim();
  const frameRows = repoReadAll(SHEETS.FRAME_FINDING).rows
    .filter(r => String(r.year_month || '').trim() === ym)
    .map(r => ({
      record_id: String(r.record_id || ''),
      year_month: ym,
      employee_id: String(r.employee_id || ''),
      code: String(r.code || ''),
      name: String(r.name || ''),
      nickname: String(r.nickname || ''),
      bill_no: String(r.bill_no || ''),
      customer_name: String(r.customer_name || ''),
      sales_amount: Number(r.sales_amount) || 0,
      amount: Number(r.amount) || 0,
      note: String(r.note || ''),
      created_at: String(r.created_at || '')
    }));

  const allMeasureRows = repoReadAll(SHEETS.SITE_MEASURE).rows;
  const freqCount = {};
  allMeasureRows.forEach(r => {
    parseParticipantsJson(r.participants_json).forEach(p => {
      const id = String(p.employee_id || '').trim();
      if (id) freqCount[id] = (freqCount[id] || 0) + 1;
    });
  });
  const frequentMeasureEmpIds = Object.keys(freqCount)
    .sort((a, b) => freqCount[b] - freqCount[a])
    .slice(0, 6);

  const measureRows = allMeasureRows
    .filter(r => String(r.year_month || '').trim() === ym)
    .map(r => ({
      record_id: String(r.record_id || ''),
      year_month: ym,
      bill_no: String(r.bill_no || ''),
      customer_name: String(r.customer_name || ''),
      sales_amount: Number(r.sales_amount) || 0,
      total_amount: Number(r.total_amount) || 0,
      participants: parseParticipantsJson(r.participants_json),
      participants_summary: String(r.participants_summary || ''),
      note: String(r.note || ''),
      created_at: String(r.created_at || '')
    }));

  const frameByEmp = {};
  frameRows.forEach(r => {
    const k = normEmpCode(r.code || r.employee_id);
    if (!frameByEmp[k]) frameByEmp[k] = { code: r.code, name: r.name, nickname: r.nickname, count: 0, total: 0 };
    frameByEmp[k].count++;
    frameByEmp[k].total = round2(frameByEmp[k].total + r.amount);
  });

  const measureByEmp = {};
  measureRows.forEach(r => {
    r.participants.forEach(p => {
      const k = normEmpCode(p.code || p.employee_id);
      if (!measureByEmp[k]) measureByEmp[k] = { code: p.code, name: p.name, nickname: p.nickname, count: 0, total: 0 };
      measureByEmp[k].count++;
      measureByEmp[k].total = round2(measureByEmp[k].total + (Number(p.amount) || 0));
    });
  });

  return {
    yearMonth: ym,
    frameFindings: frameRows,
    siteMeasures: measureRows,
    frameSummary: Object.values(frameByEmp).sort((a, b) => b.total - a.total),
    measureSummary: Object.values(measureByEmp).sort((a, b) => b.total - a.total),
    frequentMeasureEmpIds: frequentMeasureEmpIds
  };
}

/**
 * รวมยอด ค่าวัดหน้างาน (คอลัมน์ N) และ ค่าหาโครง (คอลัมน์ O) ของเดือนที่เลือก
 * แล้วอัปเดตลงชีต Calculation ใน HomesteelKK_Salary โดยจับคู่จากรหัสพนักงาน (code)
 */
function syncBonusTotalsToCalculation(yearMonth) {
  try {
    ensureBonusSheets();
    const ym = String(yearMonth || '').trim();
    if (!/^\d{4}-\d{2}$/.test(ym)) return false;
    const cfg = getAppConfig();
    if (!cfg.PAYROLL_SHEET_ID) return false;

    const payrollSs = getPayrollDb();
    const calcSheet = payrollSs.getSheetByName('Calculation');
    if (!calcSheet || calcSheet.getLastRow() < 2) return false;
    if (String(calcSheet.getRange(1, 7).getValue()).indexOf('วันมาทำงาน') === -1) return false;

    const frameTotals = {};
    repoReadAll(SHEETS.FRAME_FINDING).rows
      .filter(r => String(r.year_month || '').trim() === ym)
      .forEach(r => {
        const k = normEmpCode(r.code || r.employee_id);
        frameTotals[k] = round2((frameTotals[k] || 0) + (Number(r.amount) || 0));
      });

    const measureTotals = {};
    repoReadAll(SHEETS.SITE_MEASURE).rows
      .filter(r => String(r.year_month || '').trim() === ym)
      .forEach(r => {
        parseParticipantsJson(r.participants_json).forEach(p => {
          const k = normEmpCode(p.code || p.employee_id);
          measureTotals[k] = round2((measureTotals[k] || 0) + (Number(p.amount) || 0));
        });
      });

    const lastRow = calcSheet.getLastRow();
    const codes = calcSheet.getRange(2, 1, lastRow - 1, 1).getValues();
    const measureCol = [];
    const frameCol = [];
    for (let i = 0; i < codes.length; i++) {
      const k = normEmpCode(codes[i][0]);
      measureCol.push([measureTotals[k] || 0]);
      frameCol.push([frameTotals[k] || 0]);
    }
    calcSheet.getRange(2, 14, lastRow - 1, 1).setValues(measureCol); // N: ค่าวัดหน้างาน
    calcSheet.getRange(2, 15, lastRow - 1, 1).setValues(frameCol);   // O: ค่าหาโครง
    SpreadsheetApp.flush();
    return true;
  } catch (e) {
    Logger.log('syncBonusTotalsToCalculation skip: ' + e.message);
    return false;
  }
}

function addFrameFinding(payload, actor) {
  ensureBonusSheets();
  const ym = String(payload.year_month || '').trim();
  if (!/^\d{4}-\d{2}$/.test(ym)) throw new Error('กรุณาระบุเดือนให้ถูกต้องครับ');
  const emp = repoFindEmployeeById(payload.employee_id);
  if (!emp) throw new Error('กรุณาเลือกพนักงานที่หาโครงครับ');

  const sales = Number(payload.sales_amount) || 0;
  const amount = (payload.amount !== undefined && payload.amount !== '' && payload.amount !== null)
    ? Number(payload.amount) : calcFrameFindingFee(sales);
  if (isNaN(amount) || amount < 0) throw new Error('จำนวนเงินค่าหาโครงไม่ถูกต้องครับ');
  const customer = String(payload.customer_name || '').trim();
  const billNo = String(payload.bill_no || '').trim();
  if (!customer && !billNo) throw new Error('กรุณาระบุเลขที่บิลหรือชื่อลูกค้าอย่างน้อย 1 ช่องครับ');

  const rec = {
    record_id: generateId('FF'),
    year_month: ym,
    employee_id: String(emp.employee_id),
    code: String(emp.code || emp.employee_id),
    name: String(emp.name || ''),
    nickname: String(emp.nickname || ''),
    bill_no: billNo,
    customer_name: customer,
    sales_amount: round2(sales),
    amount: round2(amount),
    note: String(payload.note || '').trim(),
    created_by: actor || 'admin',
    created_at: nowStr()
  };

  repoAppendRow(SHEETS.FRAME_FINDING, rec);
  repoAppendAuditLog(actor || 'admin', 'ADD_FRAME_FINDING', SHEETS.FRAME_FINDING, rec.record_id, null, rec, 'เพิ่มรายการค่าหาโครงจาก Dashboard');
  const synced = syncBonusTotalsToCalculation(ym);
  return { ok: true, synced: synced, data: getMonthBonusData(ym) };
}

function updateFrameFinding(recordId, payload, actor) {
  ensureBonusSheets();
  const rows = repoReadAll(SHEETS.FRAME_FINDING).rows;
  const target = rows.find(r => String(r.record_id) === String(recordId));
  if (!target) throw new Error('ไม่พบรายการค่าหาโครงที่ต้องการแก้ไขครับ');

  const emp = repoFindEmployeeById(payload.employee_id || target.employee_id);
  if (!emp) throw new Error('ไม่พบข้อมูลพนักงานครับ');
  const sales = Number(payload.sales_amount) || 0;
  const amount = (payload.amount !== undefined && payload.amount !== '' && payload.amount !== null)
    ? Number(payload.amount) : calcFrameFindingFee(sales);
  if (isNaN(amount) || amount < 0) throw new Error('จำนวนเงินค่าหาโครงไม่ถูกต้องครับ');

  const updates = {
    employee_id: String(emp.employee_id),
    code: String(emp.code || emp.employee_id),
    name: String(emp.name || ''),
    nickname: String(emp.nickname || ''),
    bill_no: String(payload.bill_no || '').trim(),
    customer_name: String(payload.customer_name || '').trim(),
    sales_amount: round2(sales),
    amount: round2(amount),
    note: String(payload.note || '').trim()
  };
  repoUpdateRow(SHEETS.FRAME_FINDING, target._rowIndex, updates);
  repoAppendAuditLog(actor || 'admin', 'UPDATE_FRAME_FINDING', SHEETS.FRAME_FINDING, recordId, target, updates, 'แก้ไขรายการค่าหาโครงจาก Dashboard');
  const ym = String(target.year_month || '').trim();
  const synced = syncBonusTotalsToCalculation(ym);
  return { ok: true, synced: synced, data: getMonthBonusData(ym) };
}

function deleteFrameFinding(recordId, actor) {
  ensureBonusSheets();
  const rows = repoReadAll(SHEETS.FRAME_FINDING).rows;
  const target = rows.find(r => String(r.record_id) === String(recordId));
  if (!target) throw new Error('ไม่พบรายการค่าหาโครงที่ต้องการลบครับ');

  const ym = String(target.year_month || '').trim();
  repoDeleteRow(SHEETS.FRAME_FINDING, target._rowIndex);
  repoAppendAuditLog(actor || 'admin', 'DELETE_FRAME_FINDING', SHEETS.FRAME_FINDING, recordId, target, null, 'ลบรายการค่าหาโครงจาก Dashboard');
  const synced = syncBonusTotalsToCalculation(ym);
  return { ok: true, synced: synced, data: getMonthBonusData(ym) };
}

function buildSiteMeasureParticipants(rawList) {
  if (!Array.isArray(rawList) || !rawList.length) {
    throw new Error('กรุณาเลือกพนักงานที่ไปวัดหน้างานอย่างน้อย 1 คนครับ');
  }
  const out = [];
  rawList.forEach(item => {
    const emp = repoFindEmployeeById(item.employee_id);
    if (!emp) throw new Error('ไม่พบข้อมูลพนักงานรหัส ' + item.employee_id);
    const amt = round2(Number(item.amount) || 0);
    if (amt < 0) throw new Error('จำนวนเงินส่วนแบ่งต้องไม่ติดลบครับ');
    out.push({
      employee_id: String(emp.employee_id),
      code: String(emp.code || emp.employee_id),
      name: String(emp.name || ''),
      nickname: String(emp.nickname || ''),
      amount: amt
    });
  });
  const summary = out.map(p => `${p.code}-${p.nickname || p.name} (${p.amount})`).join(', ');
  const total = round2(out.reduce((s, p) => s + p.amount, 0));
  return { list: out, summary: summary, total: total };
}

function addSiteMeasure(payload, actor) {
  ensureBonusSheets();
  const ym = String(payload.year_month || '').trim();
  if (!/^\d{4}-\d{2}$/.test(ym)) throw new Error('กรุณาระบุเดือนให้ถูกต้องครับ');
  const customer = String(payload.customer_name || '').trim();
  const billNo = String(payload.bill_no || '').trim();
  if (!customer && !billNo) throw new Error('กรุณาระบุเลขที่บิลหรือชื่อลูกค้าอย่างน้อย 1 ช่องครับ');

  const sales = Number(payload.sales_amount) || 0;
  const parts = buildSiteMeasureParticipants(payload.participants);
  const totalAmt = (payload.total_amount !== undefined && payload.total_amount !== '' && payload.total_amount !== null)
    ? round2(Number(payload.total_amount) || 0) : parts.total;

  const rec = {
    record_id: generateId('SM'),
    year_month: ym,
    bill_no: billNo,
    customer_name: customer,
    sales_amount: round2(sales),
    total_amount: totalAmt,
    participants_json: JSON.stringify(parts.list),
    participants_summary: parts.summary,
    note: String(payload.note || '').trim(),
    created_by: actor || 'admin',
    created_at: nowStr()
  };

  repoAppendRow(SHEETS.SITE_MEASURE, rec);
  repoAppendAuditLog(actor || 'admin', 'ADD_SITE_MEASURE', SHEETS.SITE_MEASURE, rec.record_id, null, rec, 'เพิ่มรายการค่าวัดหน้างานจาก Dashboard');
  const synced = syncBonusTotalsToCalculation(ym);
  return { ok: true, synced: synced, data: getMonthBonusData(ym) };
}

function updateSiteMeasure(recordId, payload, actor) {
  ensureBonusSheets();
  const rows = repoReadAll(SHEETS.SITE_MEASURE).rows;
  const target = rows.find(r => String(r.record_id) === String(recordId));
  if (!target) throw new Error('ไม่พบรายการค่าวัดหน้างานที่ต้องการแก้ไขครับ');

  const sales = Number(payload.sales_amount) || 0;
  const parts = buildSiteMeasureParticipants(payload.participants);
  const totalAmt = (payload.total_amount !== undefined && payload.total_amount !== '' && payload.total_amount !== null)
    ? round2(Number(payload.total_amount) || 0) : parts.total;

  const updates = {
    bill_no: String(payload.bill_no || '').trim(),
    customer_name: String(payload.customer_name || '').trim(),
    sales_amount: round2(sales),
    total_amount: totalAmt,
    participants_json: JSON.stringify(parts.list),
    participants_summary: parts.summary,
    note: String(payload.note || '').trim()
  };
  repoUpdateRow(SHEETS.SITE_MEASURE, target._rowIndex, updates);
  repoAppendAuditLog(actor || 'admin', 'UPDATE_SITE_MEASURE', SHEETS.SITE_MEASURE, recordId, target, updates, 'แก้ไขรายการค่าวัดหน้างานจาก Dashboard');
  const ym = String(target.year_month || '').trim();
  const synced = syncBonusTotalsToCalculation(ym);
  return { ok: true, synced: synced, data: getMonthBonusData(ym) };
}

function deleteSiteMeasure(recordId, actor) {
  ensureBonusSheets();
  const rows = repoReadAll(SHEETS.SITE_MEASURE).rows;
  const target = rows.find(r => String(r.record_id) === String(recordId));
  if (!target) throw new Error('ไม่พบรายการค่าวัดหน้างานที่ต้องการลบครับ');

  const ym = String(target.year_month || '').trim();
  repoDeleteRow(SHEETS.SITE_MEASURE, target._rowIndex);
  repoAppendAuditLog(actor || 'admin', 'DELETE_SITE_MEASURE', SHEETS.SITE_MEASURE, recordId, target, null, 'ลบรายการค่าวัดหน้างานจาก Dashboard');
  const synced = syncBonusTotalsToCalculation(ym);
  return { ok: true, synced: synced, data: getMonthBonusData(ym) };
}

/* ================= Monthly Commission (ค่าคอมมิชชั่น) ================= */

function defaultCommissionTeam(dept) {
  const d = String(dept || '').trim();
  if (d.indexOf('ขาย') !== -1) return 'sales';
  if (d.indexOf('ผลิต') !== -1 || d.indexOf('จัดส่ง') !== -1 || d.indexOf('วัดหน้างาน') !== -1) return 'prod';
  return 'none';
}

function getMonthCommissionData(yearMonth) {
  ensureBonusSheets();
  const ym = String(yearMonth || '').trim();
  const [yNum, mStr] = ym.split('-');
  const prevYm = (Number(yNum) - 1) + '-' + (mStr || '01');

  const commRows = repoReadAll(SHEETS.COMMISSION_MONTHLY).rows;
  const savedRow = commRows.find(r => String(r.year_month || '').trim() === ym) || null;
  const prevRow = commRows.find(r => String(r.year_month || '').trim() === prevYm) || null;

  // คำนวณชั่วโมงทำงานปกติ + วันลาที่ได้สิทธิ์ (ไม่รวม OT และไม่นับวันขาด) จาก Attendance_Daily
  const hoursByEmp = {};
  repoReadAll(SHEETS.ATTENDANCE_DAILY).rows
    .filter(r => String(r.work_date || '').indexOf(ym) === 0)
    .forEach(r => {
      const id = String(r.employee_id || '').trim();
      const hrs = (Number(r.work_minutes || 0) / 60) + Number(r.leave_hours || 0);
      hoursByEmp[id] = round2((hoursByEmp[id] || 0) + hrs);
    });

  let savedAllocs = null;
  if (savedRow && savedRow.allocations_json) {
    try { savedAllocs = JSON.parse(String(savedRow.allocations_json)); } catch (_) { savedAllocs = null; }
  }
  const savedAllocMap = {};
  if (Array.isArray(savedAllocs)) {
    savedAllocs.forEach(a => { savedAllocMap[String(a.employee_id)] = a; });
  }

  const emps = repoGetEmployees().filter(isActiveEmp).map(e => {
    const id = String(e.employee_id);
    const autoHrs = hoursByEmp[id] || 0;
    const prev = savedAllocMap[id];
    const team = prev ? prev.team : defaultCommissionTeam(e.department);
    return {
      employee_id: id,
      code: String(e.code || id),
      name: String(e.name || ''),
      nickname: String(e.nickname || ''),
      department: String(e.department || ''),
      position: String(e.position || ''),
      team: team,
      included: prev ? !!prev.included : (team === 'sales' || team === 'prod'),
      auto_hours: autoHrs,
      hours: prev !== undefined && prev.hours !== undefined ? Number(prev.hours) : autoHrs,
      amount: prev ? Number(prev.amount || 0) : 0
    };
  });

  const saved = savedRow ? {
    year_month: ym,
    gross_sales: Number(savedRow.gross_sales) || 0,
    prev_year_sales: Number(savedRow.prev_year_sales) || 0,
    capital: savedRow.capital !== '' ? Number(savedRow.capital) : 100000,
    credit_note: Number(savedRow.credit_note) || 0,
    incident_case: Number(savedRow.incident_case) || 0,
    supercoil: savedRow.supercoil !== '' ? Number(savedRow.supercoil) : 18000,
    pv_project_sales: Number(savedRow.pv_project_sales) || 0,
    extra_prod_sales: Number(savedRow.extra_prod_sales) || 0,
    sales_kpi_deduct: Number(savedRow.sales_kpi_deduct) || 0,
    prod_kpi_deduct: Number(savedRow.prod_kpi_deduct) || 0,
    updated_at: String(savedRow.updated_at || '')
  } : null;

  return {
    yearMonth: ym,
    prevYearMonth: prevYm,
    prevYearAutoSales: prevRow ? (Number(prevRow.gross_sales) || 0) : 0,
    saved: saved,
    employees: emps
  };
}

function saveMonthCommission(payload, actor) {
  ensureBonusSheets();
  const ym = String(payload.year_month || '').trim();
  if (!/^\d{4}-\d{2}$/.test(ym)) throw new Error('กรุณาระบุเดือนให้ถูกต้องครับ');

  const gross = Number(payload.gross_sales) || 0;
  const prevYear = Number(payload.prev_year_sales) || 0;
  const capital = Number(payload.capital) || 0;
  const creditNote = Number(payload.credit_note) || 0;
  const incident = Number(payload.incident_case) || 0;
  const supercoil = Number(payload.supercoil) || 0;
  const pvSales = Number(payload.pv_project_sales) || 0;
  const extraProd = Number(payload.extra_prod_sales) || 0;
  const salesKpi = Math.abs(Number(payload.sales_kpi_deduct) || 0);
  const prodKpi = Math.abs(Number(payload.prod_kpi_deduct) || 0);

  const netSales = round2(gross - (capital + creditNote + incident + supercoil));
  const frontStore = round2(netSales - pvSales);
  const isHigherYoY = (prevYear > 0 && gross > prevYear);
  const rateFull = isHigherYoY ? 0.15 : 0.10;
  const rateHalf = isHigherYoY ? 0.075 : 0.05;

  const salesPool = Math.max(0, round2(
    round2(frontStore * (rateFull / 100)) + round2(pvSales * (rateHalf / 100)) - salesKpi
  ));
  const prodPool = Math.max(0, round2(
    round2((frontStore + extraProd) * (rateFull / 100)) + round2(pvSales * (rateHalf / 100)) - prodKpi
  ));

  const members = Array.isArray(payload.members) ? payload.members : [];
  const salesMembers = members.filter(m => m.team === 'sales' && m.included && Number(m.hours) > 0);
  const prodMembers = members.filter(m => m.team === 'prod' && m.included && Number(m.hours) > 0);
  const salesHrsTotal = round2(salesMembers.reduce((s, m) => s + Number(m.hours || 0), 0));
  const prodHrsTotal = round2(prodMembers.reduce((s, m) => s + Number(m.hours || 0), 0));

  const empMap = {};
  repoGetEmployees().forEach(e => { empMap[String(e.employee_id)] = e; });

  const allocations = members.map(m => {
    const e = empMap[String(m.employee_id)] || {};
    const hrs = round2(Number(m.hours) || 0);
    let amt = 0;
    if (m.included && hrs > 0) {
      if (m.team === 'sales' && salesHrsTotal > 0) amt = round2((salesPool / salesHrsTotal) * hrs);
      else if (m.team === 'prod' && prodHrsTotal > 0) amt = round2((prodPool / prodHrsTotal) * hrs);
    }
    return {
      employee_id: String(m.employee_id),
      code: String(e.code || m.code || m.employee_id),
      name: String(e.name || m.name || ''),
      nickname: String(e.nickname || m.nickname || ''),
      team: String(m.team || 'none'),
      included: !!m.included,
      hours: hrs,
      amount: amt
    };
  });

  const rec = {
    year_month: ym,
    gross_sales: round2(gross),
    prev_year_sales: round2(prevYear),
    capital: round2(capital),
    credit_note: round2(creditNote),
    incident_case: round2(incident),
    supercoil: round2(supercoil),
    net_sales: netSales,
    pv_project_sales: round2(pvSales),
    front_store_sales: frontStore,
    extra_prod_sales: round2(extraProd),
    rate_full_pct: rateFull,
    rate_half_pct: rateHalf,
    sales_kpi_deduct: round2(salesKpi),
    prod_kpi_deduct: round2(prodKpi),
    sales_pool: salesPool,
    prod_pool: prodPool,
    sales_hours_total: salesHrsTotal,
    prod_hours_total: prodHrsTotal,
    allocations_json: JSON.stringify(allocations),
    updated_by: actor || 'admin',
    updated_at: nowStr()
  };

  const existing = repoReadAll(SHEETS.COMMISSION_MONTHLY).rows.find(r => String(r.year_month || '').trim() === ym);
  if (existing) {
    repoUpdateRow(SHEETS.COMMISSION_MONTHLY, existing._rowIndex, rec);
  } else {
    repoAppendRow(SHEETS.COMMISSION_MONTHLY, rec);
  }

  repoAppendAuditLog(actor || 'admin', 'SAVE_COMMISSION', SHEETS.COMMISSION_MONTHLY, ym,
    existing || null, { gross_sales: gross, prev_year_sales: prevYear, rate_full_pct: rateFull, sales_pool: salesPool, prod_pool: prodPool },
    'บันทึกค่าคอมมิชชั่นประจำเดือนจาก Dashboard');

  const synced = syncCommissionToCalculation(ym);
  return { ok: true, synced: synced, data: getMonthCommissionData(ym) };
}

function syncCommissionToCalculation(yearMonth) {
  try {
    ensureBonusSheets();
    const ym = String(yearMonth || '').trim();
    if (!/^\d{4}-\d{2}$/.test(ym)) return false;
    const cfg = getAppConfig();
    if (!cfg.PAYROLL_SHEET_ID) return false;

    const savedRow = repoReadAll(SHEETS.COMMISSION_MONTHLY).rows.find(r => String(r.year_month || '').trim() === ym);
    if (!savedRow || !savedRow.allocations_json) return false;

    const allocs = parseParticipantsJson(savedRow.allocations_json);
    const commByCode = {};
    allocs.forEach(a => {
      const k = normEmpCode(a.code || a.employee_id);
      if (k) commByCode[k] = round2((commByCode[k] || 0) + (Number(a.amount) || 0));
    });

    const payrollSs = getPayrollDb();
    const calcSheet = payrollSs.getSheetByName('Calculation');
    if (!calcSheet || calcSheet.getLastRow() < 2) return false;
    if (String(calcSheet.getRange(1, 7).getValue()).indexOf('วันมาทำงาน') === -1) return false;

    const lastRow = calcSheet.getLastRow();
    const codes = calcSheet.getRange(2, 1, lastRow - 1, 1).getValues();
    const commCol = codes.map(c => [commByCode[normEmpCode(c[0])] || 0]);
    calcSheet.getRange(2, 13, lastRow - 1, 1).setValues(commCol);
    SpreadsheetApp.flush();
    return true;
  } catch (e) {
    Logger.log('syncCommissionToCalculation skip: ' + e.message);
    return false;
  }
}

function getYearGrossSales(year) {
  ensureBonusSheets();
  const y = String(year || '').trim();
  const rows = repoReadAll(SHEETS.COMMISSION_MONTHLY).rows;
  const map = {};
  rows.forEach(r => {
    const ym = String(r.year_month || '').trim();
    if (ym.indexOf(y + '-') === 0) {
      map[ym] = Number(r.gross_sales) || 0;
    }
  });
  return { year: y, months: map };
}

function saveYearGrossSales(year, monthlyMap, actor) {
  ensureBonusSheets();
  const y = String(year || '').trim();
  if (!/^\d{4}$/.test(y)) throw new Error('รูปแบบปีไม่ถูกต้องครับ');
  const existingRows = repoReadAll(SHEETS.COMMISSION_MONTHLY).rows;
  const byYm = {};
  existingRows.forEach(r => { byYm[String(r.year_month || '').trim()] = r; });

  let savedCount = 0;
  for (let m = 1; m <= 12; m++) {
    const ym = y + '-' + pad2(m);
    if (monthlyMap[ym] === undefined || monthlyMap[ym] === '') continue;
    const val = round2(Number(monthlyMap[ym]) || 0);
    if (byYm[ym]) {
      repoUpdateRow(SHEETS.COMMISSION_MONTHLY, byYm[ym]._rowIndex, {
        gross_sales: val,
        updated_by: actor || 'admin',
        updated_at: nowStr()
      });
    } else if (val > 0) {
      repoAppendRow(SHEETS.COMMISSION_MONTHLY, {
        year_month: ym,
        gross_sales: val,
        prev_year_sales: 0, capital: 100000, credit_note: 0, incident_case: 0, supercoil: 18000,
        net_sales: 0, pv_project_sales: 0, front_store_sales: 0, extra_prod_sales: 0,
        rate_full_pct: 0.1, rate_half_pct: 0.05, sales_kpi_deduct: 0, prod_kpi_deduct: 0,
        sales_pool: 0, prod_pool: 0, sales_hours_total: 0, prod_hours_total: 0,
        allocations_json: '[]', updated_by: actor || 'admin', updated_at: nowStr()
      });
    }
    savedCount++;
  }
  repoAppendAuditLog(actor || 'admin', 'SAVE_YEAR_GROSS_SALES', SHEETS.COMMISSION_MONTHLY, y, null, monthlyMap, 'บันทึกยอดขายย้อนหลังรายปีสำหรับเทียบ YoY');
  return { ok: true, savedCount: savedCount };
}

function savePvdRates(updatesList, actor) {
  if (!Array.isArray(updatesList) || !updatesList.length) {
    throw new Error('ไม่มีข้อมูลอัตรา PVD ที่เปลี่ยนแปลงครับ');
  }
  ensureEmployeeProfileColumns();
  const payrollSs = getPayrollDb();
  const sheet = payrollSs.getSheetByName('Calculation');
  if (!sheet || sheet.getLastRow() < 2) throw new Error('ไม่พบชีต "Calculation" ในไฟล์เงินเดือนครับ');
  if (String(sheet.getRange(1, 7).getValue()).indexOf('วันมาทำงาน') === -1) {
    throw new Error('ชีต Calculation ยังไม่ใช่โครงสร้างใหม่ครับ');
  }

  const empRows = repoReadAll(SHEETS.EMPLOYEES).rows;
  const empByCode = {};
  empRows.forEach(e => {
    const k = normEmpCode(e.code || e.employee_id);
    if (k) empByCode[k] = e;
  });

  const changed = [];
  updatesList.forEach(item => {
    const rIdx = Number(item.rowIndex);
    if (!rIdx || rIdx < 2) return;
    const pct = Math.max(0, Math.min(15, Number(item.pvd_pct) || 0));
    const dec = Math.round(pct * 100) / 10000; // เช่น 3 -> 0.03, 2.5 -> 0.025
    const cell = sheet.getRange(rIdx, 21); // คอลัมน์ U (% กองทุนสำรองฯ)
    const oldVal = Number(cell.getValue()) || 0;
    const calcCode = normEmpCode(sheet.getRange(rIdx, 1).getValue());
    const empRec = empByCode[calcCode];

    const calcChanged = Math.abs(oldVal - dec) > 0.00001;
    const empChanged = empRec && String(empRec.pvd_rate || '') !== String(pct);

    if (calcChanged) {
      cell.setValue(dec).setNumberFormat('0.0%');
    }
    if (empChanged) {
      repoUpdateRow(SHEETS.EMPLOYEES, empRec._rowIndex, { pvd_rate: String(pct) });
    }
    if (calcChanged || empChanged) {
      changed.push({ rowIndex: rIdx, code: calcCode, oldPct: Math.round(oldVal * 1000) / 10, newPct: pct });
    }
  });

  SpreadsheetApp.flush();
  if (changed.length) {
    repoClearCache();
    repoAppendAuditLog(actor || 'admin', 'UPDATE_PVD_RATES', 'Employees+Calculation', 'PVD_BATCH', null, changed, 'แก้ไขอัตรากองทุนสำรองเลี้ยงชีพ (PVD) จาก Dashboard');
  }
  return { ok: true, updatedCount: changed.length, payroll: getPayrollDashboardData() };
}

/* ================= Employee Directory Management (Admin Only / PDPA) ================= */

function listAllEmployeesAdmin() {
  ensureEmployeeProfileColumns();
  const calcSalaryByCode = {};
  try {
    const cfg = getAppConfig();
    if (cfg.PAYROLL_SHEET_ID) {
      const calcSheet = getPayrollDb().getSheetByName('Calculation');
      if (calcSheet && calcSheet.getLastRow() >= 2 && String(calcSheet.getRange(1, 7).getValue()).indexOf('วันมาทำงาน') !== -1) {
        const rows = calcSheet.getRange(2, 1, calcSheet.getLastRow() - 1, 6).getValues();
        rows.forEach(r => {
          const k = normEmpCode(r[0]);
          if (k) calcSalaryByCode[k] = round2(Number(r[5]) || 0);
        });
      }
    }
  } catch (e) {
    Logger.log('listAllEmployeesAdmin read Calculation salary skip: ' + e.message);
  }
  return repoReadAll(SHEETS.EMPLOYEES).rows.map(e => {
    const k = normEmpCode(e.code || e.employee_id);
    return {
    rowIndex: e._rowIndex,
    employee_id: String(e.employee_id || ''),
    code: String(e.code || ''),
    title: String(e.title || ''),
    name: String(e.name || ''),
    nickname: String(e.nickname || ''),
    department: String(e.department || ''),
    position: String(e.position || ''),
    fingerprint_id: String(e.fingerprint_id || ''),
    line_user_id: String(e.line_user_id || ''),
    role: String(e.role || 'employee'),
    supervisor_id: String(e.supervisor_id || ''),
    status: String(e.status || 'ACTIVE'),
    hire_date: repoNormalizeDate(e.hire_date || ''),
    vacation_quota: (e.vacation_quota !== undefined && String(e.vacation_quota).trim().toUpperCase() !== 'AUTO') ? String(e.vacation_quota).trim() : '',
    vacation_auto: calcAutoVacationQuota(e.hire_date, todayStr()),
    base_salary: calcSalaryByCode[k] !== undefined ? String(calcSalaryByCode[k]) : '',
    national_id: String(e.national_id || ''),
    email: String(e.email || ''),
    phone: String(e.phone || ''),
    address: String(e.address || ''),
    bank_name: String(e.bank_name || ''),
    bank_account: String(e.bank_account || ''),
    pvd_join_date: repoNormalizeDate(e.pvd_join_date || ''),
    pvd_rate: e.pvd_rate !== undefined && e.pvd_rate !== '' ? String(e.pvd_rate) : '0',
    uniform_deposit_paid: e.uniform_deposit_paid !== undefined && e.uniform_deposit_paid !== '' ? String(e.uniform_deposit_paid) : '0',
    uniform_monthly_deduct: e.uniform_monthly_deduct !== undefined && e.uniform_monthly_deduct !== '' ? String(e.uniform_monthly_deduct) : '0',
    skip_scan: String(e.skip_scan || '').trim().toUpperCase() === 'TRUE'
  };
  });
}

function saveEmployeeAdmin(payload, actor) {
  ensureEmployeeProfileColumns();
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('กรุณาระบุชื่อ-นามสกุลพนักงานครับ');

  const rows = repoReadAll(SHEETS.EMPLOYEES).rows;
  const isEdit = !!payload.isEdit;
  const target = isEdit ? rows.find(r => String(r.employee_id) === String(payload.original_employee_id || payload.employee_id)) : null;

  let empId = String(payload.employee_id || '').trim();
  if (!isEdit && !empId) {
    const maxId = rows.reduce((m, r) => Math.max(m, Number(r.employee_id) || 0), 0);
    empId = String(maxId + 1);
  }
  if (!isEdit && rows.some(r => String(r.employee_id) === empId)) {
    throw new Error('รหัส employee_id ' + empId + ' ซ้ำกับที่มีอยู่แล้วครับ');
  }

  const fpId = String(payload.fingerprint_id || '').trim();
  if (fpId && rows.some(r => String(r.fingerprint_id) === fpId && (!target || r._rowIndex !== target._rowIndex))) {
    throw new Error('รหัสสแกนนิ้ว (fingerprint_id) ' + fpId + ' ซ้ำกับพนักงานคนอื่นครับ');
  }

  const pvdPct = (payload.pvd_rate !== undefined && String(payload.pvd_rate).trim() !== '')
    ? Math.max(0, Math.min(15, Number(payload.pvd_rate) || 0))
    : (target && target.pvd_rate !== undefined && String(target.pvd_rate).trim() !== '' ? Math.max(0, Math.min(15, Number(target.pvd_rate) || 0)) : 0);
  const uniPaid = Math.max(0, Number(payload.uniform_deposit_paid) || 0);
  const uniMonthly = Math.max(0, Number(payload.uniform_monthly_deduct) || 0);
  const rec = {
    employee_id: empId,
    code: String(payload.code || '').trim(),
    title: String(payload.title || '').trim(),
    name: name,
    nickname: String(payload.nickname || '').trim(),
    department: String(payload.department || '').trim(),
    position: String(payload.position || '').trim(),
    fingerprint_id: fpId,
    line_user_id: String(payload.line_user_id || '').trim(),
    role: String(payload.role || 'employee').trim().toLowerCase(),
    supervisor_id: String(payload.supervisor_id || '').trim(),
    status: String(payload.status || 'ACTIVE').trim().toUpperCase(),
    hire_date: repoNormalizeDate(payload.hire_date || ''),
    vacation_quota: (payload.vacation_quota !== undefined && String(payload.vacation_quota).trim() !== '') ? String(payload.vacation_quota).trim() : '',
    national_id: String(payload.national_id || '').trim(),
    email: String(payload.email || '').trim(),
    phone: String(payload.phone || '').trim(),
    address: String(payload.address || '').trim(),
    bank_name: String(payload.bank_name || '').trim(),
    bank_account: String(payload.bank_account || '').trim(),
    pvd_join_date: repoNormalizeDate(payload.pvd_join_date || ''),
    pvd_rate: String(pvdPct),
    uniform_deposit_paid: String(round2(uniPaid)),
    uniform_monthly_deduct: String(round2(uniMonthly)),
    skip_scan: payload.skip_scan ? 'TRUE' : 'FALSE'
  };

  const oldSkipScan = target ? (String(target.skip_scan || '').trim().toUpperCase() === 'TRUE') : false;
  const newSkipScan = !!payload.skip_scan;
  const oldStatus = target ? String(target.status || 'ACTIVE').trim().toUpperCase() : 'ACTIVE';
  const newStatus = rec.status;

  if (target) {
    repoUpdateRow(SHEETS.EMPLOYEES, target._rowIndex, rec);
    repoAppendAuditLog(actor || 'admin', 'UPDATE_EMPLOYEE', SHEETS.EMPLOYEES, empId,
      { name: target.name, status: target.status, role: target.role, skip_scan: oldSkipScan },
      { name: rec.name, status: rec.status, role: rec.role, pvd_join_date: rec.pvd_join_date, pvd_rate: rec.pvd_rate, uniform_deposit_paid: rec.uniform_deposit_paid, skip_scan: newSkipScan }, 'แก้ไขทะเบียนพนักงานจาก Dashboard');
  } else {
    repoAppendRow(SHEETS.EMPLOYEES, rec);
    repoAppendAuditLog(actor || 'admin', 'ADD_EMPLOYEE', SHEETS.EMPLOYEES, empId, null,
      { name: rec.name, code: rec.code, department: rec.department, skip_scan: newSkipScan }, 'เพิ่มพนักงานใหม่จาก Dashboard');
  }
  repoClearCache();

  // หากมีการเปิด/ปิดตัวเลือก "ไม่ต้องสแกนนิ้ว" หรือเปลี่ยนสถานะ ACTIVE/INACTIVE -> คำนวณเวลาทำงานเดือนปัจจุบันให้ใหม่ทันที
  if (oldSkipScan !== newSkipScan || oldStatus !== newStatus) {
    try {
      recomputeDailyForMonth(todayStr().slice(0, 7));
    } catch (e) {
      Logger.log('recompute after skip_scan toggle skip: ' + e.message);
    }
  }

  // ซิงก์ชื่อ ตำแหน่ง วันเริ่มงาน ธนาคาร เลขบัญชี และ % PVD เข้า Calculation หากมีแถวพนักงานคนนี้อยู่แล้ว
  try {
    const cfg = getAppConfig();
    if (cfg.PAYROLL_SHEET_ID && rec.code) {
      const calcSheet = getPayrollDb().getSheetByName('Calculation');
      if (calcSheet && calcSheet.getLastRow() >= 2 && String(calcSheet.getRange(1, 7).getValue()).indexOf('วันมาทำงาน') !== -1) {
        const codes = calcSheet.getRange(2, 1, calcSheet.getLastRow() - 1, 1).getValues();
        const k = normEmpCode(rec.code);
        for (let i = 0; i < codes.length; i++) {
          if (normEmpCode(codes[i][0]) === k) {
            const rIdx = i + 2;
            calcSheet.getRange(rIdx, 2, 1, 4).setValues([[rec.name, rec.nickname, rec.position, rec.hire_date]]);
            if (payload.base_salary !== undefined && String(payload.base_salary).trim() !== '') {
              const salVal = Number(payload.base_salary);
              if (!isNaN(salVal) && salVal >= 0) {
                calcSheet.getRange(rIdx, 6).setValue(round2(salVal)).setNumberFormat('#,##0.00');
              }
            }
            if (payload.pvd_rate !== undefined && payload.pvd_rate !== '') {
              calcSheet.getRange(rIdx, 21).setValue(Math.round(pvdPct * 100) / 10000).setNumberFormat('0.0%');
            }
            if (rec.bank_name || rec.bank_account) {
              calcSheet.getRange(rIdx, 32, 1, 2).setNumberFormat('@').setValues([[rec.bank_name, rec.bank_account]]);
            }
            break;
          }
        }
      }
    }
  } catch (e) {
    Logger.log('syncEmpToCalculation skip: ' + e.message);
  }

  return { ok: true, employees: listAllEmployeesAdmin() };
}

/**
 * ล้างค่า vacation_quota ที่เคยกรอกตายตัว เพื่อให้พนักงานทุกคนคำนวณโควตาพักร้อนอัตโนมัติจากวันเริ่มงาน (hire_date)
 */
function resetAllVacationQuotasToAuto(actor) {
  ensureEmployeeProfileColumns();
  const { sheet, headers, rows } = repoReadAll(SHEETS.EMPLOYEES);
  const colIdx = headers.indexOf('vacation_quota');
  if (colIdx === -1) throw new Error('ไม่พบคอลัมน์ vacation_quota ในชีต Employees ครับ');
  let cleared = 0;
  rows.forEach(r => {
    if (String(r.vacation_quota || '').trim() !== '') {
      sheet.getRange(r._rowIndex, colIdx + 1).setValue('');
      cleared++;
    }
  });
  repoClearCache();
  repoAppendAuditLog(actor || 'admin', 'RESET_VACATION_AUTO', SHEETS.EMPLOYEES, 'ALL',
    null, { clearedCount: cleared }, 'เปลี่ยนโควตาพักร้อนพนักงานทุกคนเป็นสูตรคำนวณอัตโนมัติตามอายุงาน');
  return { ok: true, cleared: cleared, employees: listAllEmployeesAdmin() };
}

function ensureAutoVacationQuotaMigration() {
  try {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty('MIGRATED_VACATION_AUTO_V1') === '1') return;
    resetAllVacationQuotasToAuto('SYSTEM_MIGRATION');
    props.setProperty('MIGRATED_VACATION_AUTO_V1', '1');
  } catch (e) {
    Logger.log('ensureAutoVacationQuotaMigration skip: ' + e.message);
  }
}

/* ================= Payroll Automations: Diligence Streak, Forbid Absent 3x, Uniform, Accounting Summary ================= */

function getPrevYearMonth(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return '';
  return m === 1 ? (y - 1) + '-12' : y + '-' + pad2(m - 1);
}

/**
 * อ่านจำนวนเดือนต่อเนื่องที่ผ่านเกณฑ์เบี้ยขยันของเดือนก่อนหน้าจาก Payroll_Monthly_Log
 */
function getPrevMonthDiligenceStreaks(yearMonth) {
  const prevYm = getPrevYearMonth(yearMonth);
  const map = {};
  if (!prevYm) return map;
  ensureBonusSheets();
  repoReadAll(SHEETS.PAYROLL_MONTHLY_LOG).rows
    .filter(r => String(r.year_month || '').trim() === prevYm)
    .forEach(r => {
      const k = normEmpCode(r.code || r.employee_id);
      if (k) map[k] = Number(r.diligence_streak) || 0;
    });
  return map;
}

function getCertifiedSickDatesByCode() {
  const certSickByCode = {};
  repoReadAll(SHEETS.LEAVE).rows.forEach(lv => {
    if (String(lv.leave_type || '') !== 'ลาป่วย' || String(lv.sub_type || '') !== 'SICK_WITH_CERT') return;
    const stLv = String(lv.status || '').toUpperCase();
    if (stLv === 'REJECTED' || stLv === 'CANCELLED' || stLv === 'ACKNOWLEDGED_UNPAID') return;
    const eRec = repoFindEmployeeById(lv.employee_id);
    const ck = normEmpCode((eRec && (eRec.code || eRec.employee_id)) || lv.employee_id);
    if (!ck) return;
    if (!certSickByCode[ck]) certSickByCode[ck] = new Set();
    const sd = new Date(String(lv.start_date) + 'T00:00:00+07:00');
    const ed = new Date(String(lv.end_date || lv.start_date) + 'T00:00:00+07:00');
    let g = 0;
    while (sd <= ed && g < 60) {
      certSickByCode[ck].add(Utilities.formatDate(sd, TIMEZONE, 'yyyy-MM-dd'));
      sd.setDate(sd.getDate() + 1);
      g++;
    }
  });
  return certSickByCode;
}

/**
 * ตรวจการฝ่าฝืนกฎลาหยุดต่อเนื่องตามกฎบริษัท (นับเฉพาะวันลา/ขาดเต็มวัน >= 8 ชม.):
 * - ข้อ 1: วันทำงานลา/ขาดเต็มวันติดต่อกัน >= 24 ชม. (3 วันทำงานติดกันขึ้นไป)
 * - ข้อ 2: รวมวันลา/ขาดเต็มวัน + (วันอาทิตย์/นักขัตฤกษ์ที่ติดกัน × 8 ชม.) >= 32 ชม. และมีวันลา/ขาดวันทำงาน >= 16 ชม.
 * - ข้อยกเว้น: ลาป่วยมีใบรับรองแพทย์ (certifiedSickDates) และ ลาอบรม ไม่นับเป็นวันฝ่าฝืน
 * - ยอดปรับตามจริง: วันที่ยังไม่เกินเกณฑ์ = 1 เท่า (ลาได้สิทธิ์=0, ขาดงาน=หัก1เท่าในขาดงานแล้ว)
 *                  ตั้งแต่วันที่เกินเกณฑ์ = 3 เท่า/วัน (ลาได้สิทธิ์=+3เท่า, ขาดงาน=+2เท่าเพิ่มเติมจากขาดงาน 1 เท่า)
 * - การหัก: หักจาก "ค่าประจำตำแหน่ง" ก่อนตามยอดจริง (ไม่หักทั้งก้อนและไม่ไปไล่หักเงินอื่นอัตโนมัติ)
 *          หากค่าประจำตำแหน่งไม่พอ/เป็น 0 -> คืน shortfall เพื่อให้แอดมินเลือกหักจาก OT หรือ ฐานเงินเดือน
 */
function computeForbidAbsentDeduction(empDailyRows, baseSalary, positionAllowance, certifiedSickDates) {
  if (!empDailyRows || !empDailyRows.length) {
    return { daysCount: 0, targetPenalty: 0, posDeduction: 0, deductAmount: 0, shortfall: 0 };
  }
  const sorted = empDailyRows.slice().sort((a, b) => String(a.work_date).localeCompare(String(b.work_date)));
  const certSet = certifiedSickDates || new Set();
  const dailyRate = round2((Number(baseSalary) || 0) / 30);

  let blockEvents = []; // { kind: 'WORK'|'OFF', absMin, leaveHrs }
  let workHours = 0;
  let totalContiguousHours = 0;
  let violatedDays = 0;
  let targetPenalty = 0;

  const flushBlock = () => {
    const isViolated = (workHours >= 24) || (workHours >= 16 && totalContiguousHours >= 32);
    if (isViolated && blockEvents.length) {
      let cumWork = 0;
      let cumTotal = 0;
      let triggered = false;
      blockEvents.forEach(ev => {
        if (ev.kind === 'OFF') {
          cumTotal += 8;
          return;
        }
        cumWork += 8;
        cumTotal += 8;
        if (!triggered && (cumWork >= 24 || (cumWork >= 16 && cumTotal >= 32))) {
          triggered = true;
        }
        if (triggered) {
          violatedDays++;
          // วันขาดงาน (absent_min >= 480) ถูกหัก 1 เท่าในช่องขาดงานแล้ว -> หักเพิ่มอีก 2 เท่าให้ครบ 3 เท่า
          // วันลาที่ได้สิทธิ์ (ลาพักร้อน/ลากิจ/ป่วยมีสิทธิ์) ไม่ถูกหักในช่องขาดงาน -> หักเต็ม 3 เท่า
          const mult = ev.absMin >= 480 ? 2 : 3;
          targetPenalty = round2(targetPenalty + round2(dailyRate * mult));
        }
      });
    }
    blockEvents = [];
    workHours = 0;
    totalContiguousHours = 0;
  };

  sorted.forEach(r => {
    const st = String(r.status || '').toUpperCase();
    const wd = String(r.work_date || '').trim();
    if (st === 'UPCOMING') {
      flushBlock();
      return;
    }
    if (st === 'OFF') {
      totalContiguousHours += 8;
      blockEvents.push({ kind: 'OFF' });
      return;
    }
    if (certSet.has(wd)) {
      flushBlock();
      return;
    }
    const absMin = Number(r.absent_min || 0);
    const leaveHrs = Number(r.leave_hours || 0);
    const totalOffMin = absMin + Math.round(leaveHrs * 60);
    const isFullDayOff = (absMin >= 480) || (leaveHrs >= 8) || (totalOffMin >= 480);
    if (isFullDayOff) {
      workHours += 8;
      totalContiguousHours += 8;
      blockEvents.push({ kind: 'WORK', absMin: absMin, leaveHrs: leaveHrs });
    } else {
      flushBlock();
    }
  });
  flushBlock();

  const posAmt = Math.max(0, Number(positionAllowance) || 0);
  const posDeduction = round2(Math.min(targetPenalty, posAmt));
  const shortfall = round2(Math.max(0, targetPenalty - posDeduction));
  const deductAmount = posDeduction > 0 ? -posDeduction : 0;
  return {
    daysCount: violatedDays,
    targetPenalty: targetPenalty,
    posDeduction: posDeduction,
    deductAmount: deductAmount,
    shortfall: shortfall
  };
}

function upsertPayrollMonthlyLogs(yearMonth, logs) {
  if (!logs || !logs.length) return;
  ensureBonusSheets();
  const sheet = repoGetMainDb().getSheetByName(SHEETS.PAYROLL_MONTHLY_LOG);
  const headers = DB_SCHEMA.Payroll_Monthly_Log;
  const existingRows = repoReadAll(SHEETS.PAYROLL_MONTHLY_LOG).rows;

  // รักษาสถานะ uniform_applied เดิมไว้ไม่ให้ถูกรีเซ็ตหากงวดนั้นเคยทบยอดมัดจำยูนิฟอร์มไปแล้ว
  const appliedMap = {};
  existingRows.filter(r => String(r.year_month || '').trim() === yearMonth).forEach(r => {
    if (String(r.uniform_applied).toUpperCase() === 'TRUE') {
      appliedMap[normEmpCode(r.code || r.employee_id)] = 'TRUE';
    }
  });

  const keep = existingRows
    .filter(r => String(r.year_month || '').trim() !== yearMonth)
    .map(r => headers.map(h => (r[h] !== undefined && r[h] !== null ? r[h] : '')));

  const added = logs.map(obj => {
    const k = normEmpCode(obj.code || obj.employee_id);
    if (appliedMap[k] === 'TRUE') obj.uniform_applied = 'TRUE';
    return headers.map(h => (obj[h] !== undefined && obj[h] !== null ? obj[h] : ''));
  });

  const lastRow = sheet.getLastRow();
  if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, headers.length).clearContent();
  repoWriteRowsAt(sheet, 2, keep.concat(added));
}

/**
 * ทบยอดมัดจำชุดยูนิฟอร์มที่หักในเดือนนั้นเข้า Employees.uniform_deposit_paid เมื่อปิดงวด (Lock)
 * (กันทบซ้ำด้วย flag uniform_applied = TRUE)
 */
function applyUniformDepositsOnLock(yearMonth, actor) {
  try {
    ensureBonusSheets();
    ensureEmployeeProfileColumns();
    const logs = repoReadAll(SHEETS.PAYROLL_MONTHLY_LOG).rows
      .filter(r => String(r.year_month || '').trim() === yearMonth && String(r.uniform_applied).toUpperCase() !== 'TRUE');
    if (!logs.length) return 0;

    const empRows = repoReadAll(SHEETS.EMPLOYEES).rows;
    const empByCode = {};
    empRows.forEach(e => { empByCode[normEmpCode(e.code || e.employee_id)] = e; });

    let count = 0;
    logs.forEach(log => {
      const amt = Math.abs(Number(log.uniform_deducted) || 0);
      if (amt <= 0) return;
      const emp = empByCode[normEmpCode(log.code || log.employee_id)];
      if (!emp) return;
      const newPaid = Math.min(4000, round2((Number(emp.uniform_deposit_paid) || 0) + amt));
      repoUpdateRow(SHEETS.EMPLOYEES, emp._rowIndex, { uniform_deposit_paid: String(newPaid) });
      repoUpdateRow(SHEETS.PAYROLL_MONTHLY_LOG, log._rowIndex, { uniform_applied: 'TRUE', updated_at: nowStr() });
      count++;
    });
    if (count > 0) {
      repoClearCache();
      repoAppendAuditLog(actor || 'admin', 'APPLY_UNIFORM_DEPOSIT', SHEETS.EMPLOYEES, yearMonth, null, { updatedEmployees: count }, 'ทบยอดมัดจำชุดยูนิฟอร์มสะสมเมื่อปิดงวด');
    }
    return count;
  } catch (e) {
    Logger.log('applyUniformDepositsOnLock skip: ' + e.message);
    return 0;
  }
}

/**
 * ฐานข้อมูลสรุปบัญชีเงินเดือนอัตโนมัติ (Factory_Payroll_DB -> Accounting_Monthly)
 * รองรับหลายปี (year_month = YYYY-MM) และไม่ต้องพึ่งพาแท็บ Manual ในไฟล์เงินเดือนเดิม
 */
const ACCOUNTING_HEADERS = [
  'year_month',
  'sal_exec_kk', 'sal_exec_ccs', 'sal_prod', 'sal_office', 'sal_intern_prod', 'sal_intern_office',
  'ot_prod', 'ot_office', 'ot_intern_prod', 'ot_intern_office',
  'comm_prod', 'comm_office', 'comm_intern_prod', 'comm_intern_office',
  'other_exec', 'other_prod', 'other_office', 'other_intern_prod',
  'rounding_diff',
  'uniform_deposit', 'sso', 'pvd', 'tax',
  'deduct_att', 'deduct_damage', 'deduct_goods',
  'total_income', 'total_deduct', 'net_pay', 'emp_count',
  'source', 'updated_at', 'updated_by', 'breakdown_json'
];

const ACCOUNTING_ROWS_DEF = [
  { key: 'sal_exec_kk', label: 'เงินเดือนบริหาร KK', kind: 'income' },
  { key: 'sal_exec_ccs', label: 'เงินเดือนบริหาร CCS', kind: 'income' },
  { key: 'sal_prod', label: 'เงินเดือน-ทีมผลิต', kind: 'income' },
  { key: 'sal_office', label: 'เงินเดือน-ออฟฟิศ', kind: 'income' },
  { key: 'sal_intern_prod', label: 'เงินเดือนฝึกงาน-ทีมผลิต', kind: 'income' },
  { key: 'sal_intern_office', label: 'เงินเดือนฝึกงาน-ออฟฟิศ', kind: 'income' },
  { key: 'ot_prod', label: 'ค่าล่วงเวลา (OT)-ทีมผลิต', kind: 'income' },
  { key: 'ot_office', label: 'ค่าล่วงเวลา (OT)-ออฟฟิศ', kind: 'income' },
  { key: 'ot_intern_prod', label: 'ค่าล่วงเวลา (OT) ฝึกงาน-ทีมผลิต', kind: 'income' },
  { key: 'ot_intern_office', label: 'ค่าล่วงเวลา (OT) ฝึกงาน-ออฟฟิศ', kind: 'income' },
  { key: 'comm_prod', label: 'ค่าคอมฯ + เบี้ยขยัน-ทีมผลิต', kind: 'income' },
  { key: 'comm_office', label: 'ค่าคอมฯ + เบี้ยขยัน-ออฟฟิศ', kind: 'income' },
  { key: 'comm_intern_prod', label: 'ค่าคอมฯ + เบี้ยขยัน ฝึกงาน-ทีมผลิต', kind: 'income' },
  { key: 'comm_intern_office', label: 'ค่าคอมฯ + เบี้ยขยัน ฝึกงาน-ออฟฟิศ', kind: 'income' },
  { key: 'other_exec', label: 'รายได้อื่นๆ-ทีมบริหาร', kind: 'income' },
  { key: 'other_prod', label: 'รายได้อื่นๆ-ทีมผลิต', kind: 'income' },
  { key: 'other_office', label: 'รายได้อื่นๆ-ออฟฟิศ', kind: 'income' },
  { key: 'other_intern_prod', label: 'รายได้อื่นๆ ฝึกงาน-ทีมผลิต', kind: 'income' },
  { key: 'rounding_diff', label: 'ปัดเศษสตางค์', kind: 'income' },
  { key: 'total_income', label: 'รวมรายได้ทั้งหมด', kind: 'summary' },
  { key: 'uniform_deposit', label: 'หักมัดจำชุดยูนิฟอร์ม', kind: 'deduct' },
  { key: 'sso', label: 'หักประกันสังคม (พนักงาน)', kind: 'deduct' },
  { key: 'pvd', label: 'หักกองทุนสำรองเลี้ยงชีพ (PVD)', kind: 'deduct' },
  { key: 'tax', label: 'หักภาษี ณ ที่จ่าย (ภ.ง.ด.1)', kind: 'deduct' },
  { key: 'deduct_att', label: 'หักขาด/ลา/มาสาย/ไม่สแกนนิ้ว', kind: 'deduct' },
  { key: 'deduct_damage', label: 'หักค่าเสียหายจากการทำงาน', kind: 'deduct' },
  { key: 'deduct_goods', label: 'หักค่าสินค้า', kind: 'deduct' },
  { key: 'total_deduct', label: 'รวมรายการหักทั้งหมด', kind: 'summary' },
  { key: 'net_pay', label: 'ยอดจ่ายเงินเดือนสุทธิ', kind: 'summary' },
  { key: 'emp_count', label: 'จำนวนพนักงาน (คน)', kind: 'count' }
];

function ensureAccountingMonthlySheet() {
  const db = repoGetMainDb();
  let sh = db.getSheetByName(SHEETS.ACCOUNTING_MONTHLY);
  if (!sh) {
    sh = db.insertSheet(SHEETS.ACCOUNTING_MONTHLY);
    sh.getRange(1, 1, 1, ACCOUNTING_HEADERS.length).setValues([ACCOUNTING_HEADERS])
      .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    return sh;
  }
  // อัปเกรดคอลัมน์อัตโนมัติ (เช่น เปลี่ยน sal_exec -> sal_exec_kk + เพิ่ม sal_exec_ccs)
  const lastCol = Math.max(1, sh.getLastColumn());
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
  const oldExecIdx = headers.indexOf('sal_exec');
  if (oldExecIdx !== -1 && headers.indexOf('sal_exec_kk') === -1) {
    sh.getRange(1, oldExecIdx + 1).setValue('sal_exec_kk');
    headers[oldExecIdx] = 'sal_exec_kk';
  }
  const missing = ACCOUNTING_HEADERS.filter(h => headers.indexOf(h) === -1);
  if (missing.length) {
    sh.getRange(1, headers.length + 1, 1, missing.length).setValues([missing])
      .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff');
  }
  return sh;
}

function saveAccountingMonthlyRow(yearMonth, accObj, source, actor, breakdownObj) {
  ensureAccountingMonthlySheet();
  const { rows } = repoReadAll(SHEETS.ACCOUNTING_MONTHLY);
  const hit = rows.find(r => String(r.year_month || '').trim() === yearMonth);
  let breakdownStr = '';
  if (breakdownObj) {
    try {
      const s = JSON.stringify(breakdownObj);
      breakdownStr = s.length <= 48000 ? s : '';
    } catch (e) { breakdownStr = ''; }
  }
  const rec = {
    year_month: yearMonth,
    sal_exec_kk: round2(accObj.sal_exec_kk || 0),
    sal_exec_ccs: round2(accObj.sal_exec_ccs || 0),
    sal_prod: round2(accObj.sal_prod || 0),
    sal_office: round2(accObj.sal_office || 0),
    sal_intern_prod: round2(accObj.sal_intern_prod || 0),
    sal_intern_office: round2(accObj.sal_intern_office || 0),
    ot_prod: round2(accObj.ot_prod || 0),
    ot_office: round2(accObj.ot_office || 0),
    ot_intern_prod: round2(accObj.ot_intern_prod || 0),
    ot_intern_office: round2(accObj.ot_intern_office || 0),
    comm_prod: round2(accObj.comm_prod || 0),
    comm_office: round2(accObj.comm_office || 0),
    comm_intern_prod: round2(accObj.comm_intern_prod || 0),
    comm_intern_office: round2(accObj.comm_intern_office || 0),
    other_exec: round2(accObj.other_exec || 0),
    other_prod: round2(accObj.other_prod || 0),
    other_office: round2(accObj.other_office || 0),
    other_intern_prod: round2(accObj.other_intern_prod || 0),
    rounding_diff: round2(accObj.rounding_diff || 0),
    uniform_deposit: round2(accObj.uniform_deposit || 0),
    sso: round2(accObj.sso || 0),
    pvd: round2(accObj.pvd || 0),
    tax: round2(accObj.tax || 0),
    deduct_att: round2(accObj.deduct_att || 0),
    deduct_damage: round2(accObj.deduct_damage || 0),
    deduct_goods: round2(accObj.deduct_goods || 0),
    total_income: round2(accObj.total_income || 0),
    total_deduct: round2(accObj.total_deduct || 0),
    net_pay: round2(accObj.net_pay || 0),
    emp_count: Math.round(Number(accObj.emp_count) || 0),
    source: source || 'AUTO_CALC',
    updated_at: nowStr(),
    updated_by: actor || 'ADMIN',
    breakdown_json: breakdownStr
  };
  if (hit) repoUpdateRow(SHEETS.ACCOUNTING_MONTHLY, hit._rowIndex, rec);
  else repoAppendRow(SHEETS.ACCOUNTING_MONTHLY, rec);
  return rec;
}

/**
 * คำนวณสรุปบัญชีเงินเดือนของงวดที่เลือกจากข้อมูลเงินเดือน (Calculation) แล้วบันทึกลงฐานข้อมูล Accounting_Monthly อัตโนมัติ
 */
function updateMonthlyAccountingSummary(yearMonth, actor) {
  const ym = String(yearMonth || '').trim();
  if (!/^\d{4}-\d{2}$/.test(ym)) throw new Error('รูปแบบเดือนไม่ถูกต้องครับ');
  const [yr, mo] = ym.split('-').map(Number);

  const data = getPayrollDashboardData(ym);
  const emps = data.employees || [];
  if (!emps.length) return { ok: false, message: 'ไม่มีข้อมูลพนักงานใน Calculation ของงวดนี้ครับ' };

  const empMetaByCode = {};
  repoReadAll(SHEETS.EMPLOYEES).rows.forEach(e => {
    empMetaByCode[normEmpCode(e.code || e.employee_id)] = e;
  });

  const refDate = new Date(yr, mo, 0);
  const acc = {
    sal_exec_kk: 0, sal_exec_ccs: 0, sal_prod: 0, sal_office: 0, sal_intern_prod: 0, sal_intern_office: 0,
    ot_prod: 0, ot_office: 0, ot_intern_prod: 0, ot_intern_office: 0,
    comm_prod: 0, comm_office: 0, comm_intern_prod: 0, comm_intern_office: 0,
    other_exec: 0, other_prod: 0, other_office: 0, other_intern_prod: 0,
    rounding_diff: 0,
    uniform_deposit: 0, sso: 0, pvd: 0, tax: 0,
    deduct_att: 0, deduct_damage: 0, deduct_goods: 0,
    total_income: 0, total_deduct: 0, net_pay: 0,
    emp_count: emps.length
  };

  const byKey = {};
  const empSummaries = [];
  const pushItem = (key, empObj, amount, detail) => {
    const v = round2(amount);
    if (v === 0) return;
    if (!byKey[key]) byKey[key] = [];
    byKey[key].push({
      code: empObj.code,
      name: empObj.name,
      nickname: empObj.nickname,
      group: empObj.group,
      amount: v,
      detail: detail || ''
    });
  };
  const fmtN = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  emps.forEach(e => {
    const meta = empMetaByCode[normEmpCode(e.code)] || {};
    const dept = String(meta.department || e.position || '');
    const isExec = dept.indexOf('Executive') !== -1 || dept.indexOf('บริหาร') !== -1;
    const isCcs = dept.toUpperCase().indexOf('CCS') !== -1 || String(e.position || '').toUpperCase().indexOf('CCS') !== -1;
    const isOffice = !isExec && (dept.indexOf('บัญชี') !== -1 || dept.indexOf('ขาย') !== -1 || dept.indexOf('IT') !== -1 || dept.indexOf('ออฟฟิศ') !== -1);

    let isIntern = false;
    const hireIso = e.hire_date_iso || repoNormalizeDate(meta.hire_date || '');
    if (hireIso && /^\d{4}-\d{2}-\d{2}$/.test(hireIso)) {
      const h = new Date(hireIso + 'T00:00:00');
      let mDiff = (refDate.getFullYear() - h.getFullYear()) * 12 + (refDate.getMonth() - h.getMonth());
      if (refDate.getDate() < h.getDate()) mDiff--;
      if (mDiff <= 3) isIntern = true;
    }

    const groupLabel = isExec ? (isCcs ? 'บริหาร CCS' : 'บริหาร KK')
      : isOffice ? (isIntern ? 'ฝึกงาน-ออฟฟิศ' : 'ออฟฟิศ')
      : (isIntern ? 'ฝึกงาน-ทีมผลิต' : 'ทีมผลิต');

    const empInfo = {
      code: String(e.code || ''),
      name: String(e.name || ''),
      nickname: String(e.nickname || ''),
      group: groupLabel
    };

    const baseSal = Number(e.base_salary) || 0;
    const otBaht = Number(e.ot_baht) || 0;
    const vComm = Number(e.commission) || 0;
    const vMeas = Number(e.measurement) || 0;
    const vFrame = Number(e.frame_bonus) || 0;
    const vDil = Number(e.diligence) || 0;
    const commDil = vComm + vMeas + vFrame + vDil;
    const vPos = Number(e.position_allowance) || 0;
    const vPhone = Number(e.phone_allowance) || 0;
    const otherInc = vPos + vPhone;

    const otParts = [];
    if (Number(e.ot15_hours) > 0) otParts.push('OT 1.5x ' + e.ot15_hours + ' ชม.');
    if (Number(e.ot2_hours) > 0) otParts.push('OT 2x ' + e.ot2_hours + ' ชม.');
    if (Number(e.ot3_hours) > 0) otParts.push('OT 3x ' + e.ot3_hours + ' ชม.');
    const otDetail = otParts.join(', ') || 'ค่าล่วงเวลา';

    const commParts = [];
    if (vComm) commParts.push('ค่าคอม ' + fmtN(vComm));
    if (vMeas) commParts.push('วัดหน้างาน ' + fmtN(vMeas));
    if (vFrame) commParts.push('หาโครง ' + fmtN(vFrame));
    if (vDil) commParts.push('เบี้ยขยัน ' + fmtN(vDil));
    const commDetail = commParts.join(' + ');

    const otherParts = [];
    if (vPos) otherParts.push('ประจำตำแหน่ง ' + fmtN(vPos));
    if (vPhone) otherParts.push('มือถือ/พิเศษ ' + fmtN(vPhone));
    const otherDetail = otherParts.join(' + ');

    const salDetail = (Number(e.work_days) > 0 ? ('มาทำงาน ' + e.work_days + ' วัน') : 'ฐานเงินเดือน') +
      (Number(e.leave_hours) > 0 ? (' • ลา ' + e.leave_hours + ' ชม.') : '');

    if (isExec) {
      if (isCcs) { acc.sal_exec_ccs += baseSal; pushItem('sal_exec_ccs', empInfo, baseSal, salDetail); }
      else { acc.sal_exec_kk += baseSal; pushItem('sal_exec_kk', empInfo, baseSal, salDetail); }
      acc.other_exec += otherInc;
      pushItem('other_exec', empInfo, otherInc, otherDetail);
    } else if (isOffice) {
      if (isIntern) {
        acc.sal_intern_office += baseSal; pushItem('sal_intern_office', empInfo, baseSal, salDetail);
        acc.ot_intern_office += otBaht; pushItem('ot_intern_office', empInfo, otBaht, otDetail);
        acc.comm_intern_office += commDil; pushItem('comm_intern_office', empInfo, commDil, commDetail);
      } else {
        acc.sal_office += baseSal; pushItem('sal_office', empInfo, baseSal, salDetail);
        acc.ot_office += otBaht; pushItem('ot_office', empInfo, otBaht, otDetail);
        acc.comm_office += commDil; pushItem('comm_office', empInfo, commDil, commDetail);
        acc.other_office += otherInc; pushItem('other_office', empInfo, otherInc, otherDetail);
      }
    } else {
      if (isIntern) {
        acc.sal_intern_prod += baseSal; pushItem('sal_intern_prod', empInfo, baseSal, salDetail);
        acc.ot_intern_prod += otBaht; pushItem('ot_intern_prod', empInfo, otBaht, otDetail);
        acc.comm_intern_prod += commDil; pushItem('comm_intern_prod', empInfo, commDil, commDetail);
        acc.other_intern_prod += otherInc; pushItem('other_intern_prod', empInfo, otherInc, otherDetail);
      } else {
        acc.sal_prod += baseSal; pushItem('sal_prod', empInfo, baseSal, salDetail);
        acc.ot_prod += otBaht; pushItem('ot_prod', empInfo, otBaht, otDetail);
        acc.comm_prod += commDil; pushItem('comm_prod', empInfo, commDil, commDetail);
        acc.other_prod += otherInc; pushItem('other_prod', empInfo, otherInc, otherDetail);
      }
    }

    const dUni = Math.abs(Number(e.deduct_uniform) || 0);
    const dSso = Math.abs(Number(e.sso) || 0);
    const dPvd = Math.abs(Number(e.deduct_pvd) || 0);
    const dTax = Math.abs(Number(e.tax) || 0);
    const dAbs = Math.abs(Number(e.deduct_absent) || 0);
    const dLate = Math.abs(Number(e.deduct_late) || 0);
    const dOther = Math.abs(Number(e.deduct_other) || 0);
    const dForbid = Math.abs(Number(e.deduct_forbid_absent) || 0);
    const dAtt = dAbs + dLate + dOther + dForbid;
    const dDmg = Math.abs(Number(e.deduct_damage) || 0);
    const dGds = Math.abs(Number(e.deduct_goods) || 0);

    const attParts = [];
    if (dAbs) attParts.push('ขาด ' + (e.absent_hours || 0) + ' ชม. (-' + fmtN(dAbs) + ')');
    if (dLate) attParts.push('สาย ' + (e.late_min || 0) + ' น. (-' + fmtN(dLate) + ')');
    if (dOther) attParts.push('อื่นๆ/ลืมสแกน (-' + fmtN(dOther) + ')');
    if (dForbid) attParts.push('ขาดวันห้ามหยุด (-' + fmtN(dForbid) + ')');

    acc.uniform_deposit -= dUni; pushItem('uniform_deposit', empInfo, -dUni, 'มัดจำชุดยูนิฟอร์ม');
    acc.sso -= dSso; pushItem('sso', empInfo, -dSso, 'ประกันสังคม 5%');
    acc.pvd -= dPvd; pushItem('pvd', empInfo, -dPvd, 'กองทุนสำรองเลี้ยงชีพ');
    acc.tax -= dTax; pushItem('tax', empInfo, -dTax, 'ภาษีหัก ณ ที่จ่าย');
    acc.deduct_att -= dAtt; pushItem('deduct_att', empInfo, -dAtt, attParts.join(' • '));
    acc.deduct_damage -= dDmg; pushItem('deduct_damage', empInfo, -dDmg, 'หักค่าเสียหายจากการทำงาน');
    acc.deduct_goods -= dGds; pushItem('deduct_goods', empInfo, -dGds, 'หักค่าสินค้า');

    const empIncome = baseSal + otBaht + commDil + otherInc;
    const empDeduct = dUni + dSso + dPvd + dTax + dAtt + dDmg + dGds;
    const empNet = Number(e.net_pay) || 0;
    const rDiff = round2(empNet - (empIncome - empDeduct));
    acc.rounding_diff += rDiff;
    pushItem('rounding_diff', empInfo, rDiff, 'ปัดเศษจ่ายจริง');
    acc.net_pay += empNet;

    empSummaries.push({
      code: empInfo.code,
      name: empInfo.name,
      nickname: empInfo.nickname,
      group: empInfo.group,
      income: round2(empIncome + rDiff),
      deduct: round2(-empDeduct),
      net: round2(empNet)
    });
  });

  acc.total_income = round2(
    acc.sal_exec_kk + acc.sal_exec_ccs + acc.sal_prod + acc.sal_office + acc.sal_intern_prod + acc.sal_intern_office +
    acc.ot_prod + acc.ot_office + acc.ot_intern_prod + acc.ot_intern_office +
    acc.comm_prod + acc.comm_office + acc.comm_intern_prod + acc.comm_intern_office +
    acc.other_exec + acc.other_prod + acc.other_office + acc.other_intern_prod + acc.rounding_diff
  );
  acc.total_deduct = round2(
    acc.uniform_deposit + acc.sso + acc.pvd + acc.tax + acc.deduct_att + acc.deduct_damage + acc.deduct_goods
  );
  acc.net_pay = round2(acc.net_pay);

  // 1. บันทึกลงฐานข้อมูลหลัก Accounting_Monthly (Factory_Payroll_DB) พร้อมรายละเอียดที่มาของแต่ละช่อง
  saveAccountingMonthlyRow(ym, acc, 'AUTO_CALC', actor || 'ADMIN', { byKey: byKey, employees: empSummaries });

  // 2. สำเนาลงแท็บเก่า "สรุปบัญชีเงินเดือน" ใน HomesteelKK_Salary ด้วย (ถ้ายังมีแท็บนั้นอยู่)
  try {
    const sumSheet = getPayrollDb().getSheetByName('สรุปบัญชีเงินเดือน');
    if (sumSheet) {
      const targetCol = mo + 1;
      const lastRow = Math.min(sumSheet.getLastRow(), 35);
      const labels = sumSheet.getRange(1, 1, lastRow, 1).getValues();
      const legacyRules = [
        ['เงินเดือนบริหาร KK', acc.sal_exec_kk],
        ['เงินเดือนบริหาร CCS', acc.sal_exec_ccs],
        ['เงินเดือน-ทีมผลิต', acc.sal_prod],
        ['เงินเดือนออฟฟิศ', acc.sal_office],
        ['เงินเดือนฝึกงาน-ทีมผลิต', acc.sal_intern_prod],
        ['เงินเดือนฝึกงาน-ออฟฟิศ', acc.sal_intern_office],
        ['ค่าล่วงเวลา-ทีมผลิต', acc.ot_prod],
        ['ค่าล่วงเวลาออฟฟิศ', acc.ot_office],
        ['ค่าล่วงเวลาฝึกงาน-ทีมผลิต', acc.ot_intern_prod],
        ['ค่าล่วงเวลาฝึกงานออฟฟิศ', acc.ot_intern_office],
        ['ค่าคอมต่างๆ +เบี้ยขยัน-ทีมผลิต', acc.comm_prod],
        ['ค่าคอมต่างๆ +เบี้ยขยัน-ออฟฟิศ', acc.comm_office],
        ['ค่าคอมต่างๆ +เบี้ยขยัน ฝึกงาน-ทีมผลิต', acc.comm_intern_prod],
        ['ค่าคอมต่างๆ +เบี้ยขยัน ฝึกงาน-ออฟฟิศ', acc.comm_intern_office],
        ['รายได้อื่นๆ -ทีมบริหาร', acc.other_exec],
        ['รายได้อื่นๆ -ทีมผลิต', acc.other_prod],
        ['รายได้อื่นๆ ออฟฟิศ', acc.other_office],
        ['รายได้อื่นๆ  ฝึกงาน -ทีมผลิต', acc.other_intern_prod],
        ['ปัดเศษสตางค์', acc.rounding_diff],
        ['ค่าชุดยูนิฟอร์ม มัดจำ', acc.uniform_deposit],
        ['ค่าประกันสังคม', acc.sso],
        ['กองทุนสำรองเลี้ยงชีพ', acc.pvd],
        ['หักขาดลามาสายไม่สแกนนิ้ว', acc.deduct_att],
        ['หักค่าเสียหายจากการทำงาน', acc.deduct_damage],
        ['หักค่าสินค้า', acc.deduct_goods],
        ['จำนวนพนักงาน', acc.emp_count]
      ];
      for (let r = 1; r < labels.length; r++) {
        const txt = String(labels[r][0] || '').trim();
        if (!txt) continue;
        for (let j = 0; j < legacyRules.length; j++) {
          if (txt.indexOf(legacyRules[j][0]) !== -1) {
            sumSheet.getRange(r + 1, targetCol).setValue(round2(legacyRules[j][1]));
            break;
          }
        }
      }
    }
  } catch (e) {
    Logger.log('mirror legacy accounting sheet skip: ' + e.message);
  }

  SpreadsheetApp.flush();
  repoAppendAuditLog(actor || 'admin', 'SYNC_ACCOUNTING_SUMMARY', SHEETS.ACCOUNTING_MONTHLY, ym,
    null, { netPay: acc.net_pay, empCount: acc.emp_count }, 'คำนวณและบันทึกสรุปบัญชีเงินเดือนอัตโนมัติ');
  return { ok: true, updatedRows: ACCOUNTING_ROWS_DEF.length, month: ym, netPay: acc.net_pay };
}

/**
 * นำเข้ายอดเดือนเก่าจากแท็บ "สรุปบัญชีเงินเดือน" เดิม (ทำครั้งเดียวเพื่อให้ประวัติทั้งปีครบ)
 * จะไม่เขียนทับเดือนที่มีข้อมูล AUTO_CALC จากระบบแล้ว
 */
function importLegacyAccountingSummary(year, actor) {
  const yr = Number(year) || Number(todayStr().slice(0, 4));
  const payrollSs = getPayrollDb();
  const sumSheet = payrollSs.getSheetByName('สรุปบัญชีเงินเดือน');
  if (!sumSheet) throw new Error('ไม่พบแท็บ "สรุปบัญชีเงินเดือน" ในไฟล์เงินเดือนเดิมครับ');

  ensureAccountingMonthlySheet();
  const existingRows = repoReadAll(SHEETS.ACCOUNTING_MONTHLY).rows;
  const existingAutoSet = new Set(
    existingRows.filter(r => String(r.source) === 'AUTO_CALC').map(r => String(r.year_month).trim())
  );

  const lastRow = Math.min(sumSheet.getLastRow(), 45);
  const grid = sumSheet.getRange(1, 1, lastRow, 13).getValues();
  const matchRules = [
    ['เงินเดือนบริหาร KK', 'sal_exec_kk'],
    ['เงินเดือนบริหาร CCS', 'sal_exec_ccs'],
    ['เงินเดือนบริหาร', 'sal_exec_kk'],
    ['เงินเดือน-ทีมผลิต', 'sal_prod'],
    ['เงินเดือนออฟฟิศ', 'sal_office'],
    ['เงินเดือนฝึกงาน-ทีมผลิต', 'sal_intern_prod'],
    ['เงินเดือนฝึกงาน-ออฟฟิศ', 'sal_intern_office'],
    ['ค่าล่วงเวลา-ทีมผลิต', 'ot_prod'],
    ['ค่าล่วงเวลาออฟฟิศ', 'ot_office'],
    ['ค่าล่วงเวลาฝึกงาน-ทีมผลิต', 'ot_intern_prod'],
    ['ค่าล่วงเวลาฝึกงานออฟฟิศ', 'ot_intern_office'],
    ['ค่าคอมต่างๆ +เบี้ยขยัน-ทีมผลิต', 'comm_prod'],
    ['ค่าคอมต่างๆ +เบี้ยขยัน-ออฟฟิศ', 'comm_office'],
    ['ค่าคอมต่างๆ +เบี้ยขยัน ฝึกงาน-ทีมผลิต', 'comm_intern_prod'],
    ['ค่าคอมต่างๆ +เบี้ยขยัน ฝึกงาน-ออฟฟิศ', 'comm_intern_office'],
    ['รายได้อื่นๆ -ทีมบริหาร', 'other_exec'],
    ['รายได้อื่นๆ -ทีมผลิต', 'other_prod'],
    ['รายได้อื่นๆ ออฟฟิศ', 'other_office'],
    ['รายได้อื่นๆ  ฝึกงาน -ทีมผลิต', 'other_intern_prod'],
    ['ปัดเศษสตางค์', 'rounding_diff'],
    ['ค่าชุดยูนิฟอร์ม มัดจำ', 'uniform_deposit'],
    ['ค่าประกันสังคม', 'sso'],
    ['กองทุนสำรองเลี้ยงชีพ', 'pvd'],
    ['ภาษี', 'tax'],
    ['หักขาดลามาสายไม่สแกนนิ้ว', 'deduct_att'],
    ['หักค่าเสียหายจากการทำงาน', 'deduct_damage'],
    ['หักค่าสินค้า', 'deduct_goods'],
    ['จำนวนพนักงาน', 'emp_count']
  ];

  let importedMonths = 0;
  for (let m = 1; m <= 12; m++) {
    const ym = yr + '-' + pad2(m);
    if (existingAutoSet.has(ym)) continue;

    const acc = {};
    let hasData = false;
    for (let r = 1; r < grid.length; r++) {
      const txt = String(grid[r][0] || '').trim();
      if (!txt) continue;
      const raw = grid[r][m];
      const num = (raw === '' || raw === null || raw === undefined) ? 0 : Number(raw);
      if (isNaN(num) || num === 0) continue;
      for (let j = 0; j < matchRules.length; j++) {
        if (txt.indexOf(matchRules[j][0]) !== -1) {
          acc[matchRules[j][1]] = round2(num);
          hasData = true;
          break;
        }
      }
    }
    if (!hasData) continue;

    const incKeys = ['sal_exec_kk', 'sal_exec_ccs', 'sal_prod', 'sal_office', 'sal_intern_prod', 'sal_intern_office', 'ot_prod', 'ot_office', 'ot_intern_prod', 'ot_intern_office', 'comm_prod', 'comm_office', 'comm_intern_prod', 'comm_intern_office', 'other_exec', 'other_prod', 'other_office', 'other_intern_prod', 'rounding_diff'];
    const dedKeys = ['uniform_deposit', 'sso', 'pvd', 'tax', 'deduct_att', 'deduct_damage', 'deduct_goods'];
    acc.total_income = round2(incKeys.reduce((s, k) => s + (Number(acc[k]) || 0), 0));
    if (acc.total_income <= 0) continue; // ข้ามเดือนที่ยังไม่มีรายได้จริง (เช่น แถวสูตรประกันสังคมค้างไว้ในเดือนอนาคต)
    acc.total_deduct = round2(dedKeys.reduce((s, k) => s + (-Math.abs(Number(acc[k]) || 0)), 0));
    dedKeys.forEach(k => { if (acc[k]) acc[k] = -Math.abs(Number(acc[k])); });
    acc.net_pay = round2(acc.total_income + acc.total_deduct);

    saveAccountingMonthlyRow(ym, acc, 'IMPORTED_SHEET', actor || 'ADMIN');
    importedMonths++;
  }

  repoAppendAuditLog(actor || 'admin', 'IMPORT_LEGACY_ACCOUNTING', SHEETS.ACCOUNTING_MONTHLY, String(yr),
    null, { importedMonths: importedMonths }, 'นำเข้ายอดสรุปบัญชีเดือนเก่าจาก Sheet เดิม');
  return { ok: true, year: yr, importedMonths: importedMonths };
}

/**
 * อ่านข้อมูลสรุปบัญชีเงินเดือนทั้งปี (ม.ค.–ธ.ค.) จากฐานข้อมูล Accounting_Monthly ใน Factory_Payroll_DB
 */
function getAccountingSummaryData(yearMonth) {
  const ym = String(yearMonth || Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM')).trim();
  const [yr, mo] = ym.split('-').map(Number);

  ensureAccountingMonthlySheet();
  const dbRows = repoReadAll(SHEETS.ACCOUNTING_MONTHLY).rows;
  const byMonth = {};
  const yearsSet = new Set([yr]);

  dbRows.forEach(r => {
    const rym = String(r.year_month || '').trim();
    if (/^\d{4}-\d{2}$/.test(rym)) {
      yearsSet.add(Number(rym.slice(0, 4)));
      if (rym.indexOf(yr + '-') === 0) {
        const mIdx = Number(rym.slice(5, 7)) - 1;
        if (mIdx >= 0 && mIdx < 12) byMonth[mIdx] = r;
      }
    }
  });

  const monthlyIncome = Array(12).fill(0);
  const monthlyDeduct = Array(12).fill(0);
  const monthlyNet = Array(12).fill(0);
  const monthlyEmp = Array(12).fill(0);
  const monthSources = Array(12).fill('');
  const monthUpdatedAt = Array(12).fill('');
  const monthHasBreakdown = Array(12).fill(false);

  for (let m = 0; m < 12; m++) {
    const rec = byMonth[m];
    if (!rec) continue;
    monthlyIncome[m] = round2(Number(rec.total_income) || 0);
    monthlyDeduct[m] = round2(Math.abs(Number(rec.total_deduct) || 0));
    monthlyNet[m] = round2(Number(rec.net_pay) || 0);
    monthlyEmp[m] = Math.round(Number(rec.emp_count) || 0);
    monthSources[m] = String(rec.source || '');
    monthUpdatedAt[m] = String(rec.updated_at || '');
    monthHasBreakdown[m] = Boolean(rec.breakdown_json && String(rec.breakdown_json).trim().length > 2);
  }

  const rows = ACCOUNTING_ROWS_DEF.map(def => {
    const months = [];
    for (let m = 0; m < 12; m++) {
      const rec = byMonth[m];
      months.push(rec ? round2(Number(rec[def.key]) || 0) : 0);
    }
    let total = 0;
    if (def.kind === 'count') {
      const active = months.filter(v => v > 0);
      total = active.length ? round2(active.reduce((a, b) => a + b, 0) / active.length) : 0;
    } else {
      total = round2(months.reduce((a, b) => a + b, 0));
    }
    return {
      key: def.key,
      label: def.label,
      kind: def.kind,
      months: months,
      total: total
    };
  });

  const hasAnyMonth = Object.keys(byMonth).length > 0;
  return {
    ok: true,
    year: yr,
    selectedMonth: mo,
    availableYears: Array.from(yearsSet).sort((a, b) => b - a),
    hasAnyMonth: hasAnyMonth,
    monthSources: monthSources,
    monthUpdatedAt: monthUpdatedAt,
    monthHasBreakdown: monthHasBreakdown,
    rows: rows,
    monthlyIncome: monthlyIncome,
    monthlyDeduct: monthlyDeduct,
    monthlyNet: monthlyNet,
    monthlyEmp: monthlyEmp
  };
}

/**
 * ดูที่มาของตัวเลขแต่ละช่องในตารางสรุปบัญชีเงินเดือน (รองรับทั้งช่องรายเดือน "YYYY-MM" และช่องรวมทั้งปี "YEAR:YYYY")
 */
function getAccountingCellDetail(yearMonthOrYear, rowKey) {
  const key = String(rowKey || '').trim();
  const def = ACCOUNTING_ROWS_DEF.find(d => d.key === key);
  if (!def) throw new Error('ไม่พบรายการที่เลือกครับ');

  ensureAccountingMonthlySheet();
  const dbRows = repoReadAll(SHEETS.ACCOUNTING_MONTHLY).rows;
  const target = String(yearMonthOrYear || '').trim();

  // กรณีคลิกช่อง "รวมทั้งปี"
  if (target.indexOf('YEAR:') === 0) {
    const yr = target.slice(5);
    const thShort = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
    const items = [];
    let sum = 0;
    let activeCnt = 0;
    for (let m = 1; m <= 12; m++) {
      const ym = yr + '-' + pad2(m);
      const rec = dbRows.find(r => String(r.year_month || '').trim() === ym);
      const val = rec ? round2(Number(rec[key]) || 0) : 0;
      if (val !== 0 || rec) {
        const src = rec ? String(rec.source || '') : '';
        if (val !== 0) { sum += val; activeCnt++; }
        if (val !== 0) {
          items.push({
            code: ym,
            name: thShort[m - 1] + ' ' + (Number(yr) + 543),
            nickname: '',
            group: src === 'AUTO_CALC' ? '🤖 คำนวณจากระบบ' : (src === 'IMPORTED_SHEET' ? '📥 นำเข้าจาก Sheet เดิม' : '-'),
            amount: val,
            detail: rec && rec.updated_at ? ('อัปเดตเมื่อ ' + rec.updated_at) : ''
          });
        }
      }
    }
    return {
      ok: true,
      mode: 'YEAR',
      yearMonth: target,
      rowKey: key,
      rowLabel: def.label,
      rowKind: def.kind,
      value: def.kind === 'count' ? (activeCnt ? round2(sum / activeCnt) : 0) : round2(sum),
      source: 'YEAR_TOTAL',
      hasBreakdown: true,
      items: items
    };
  }

  // กรณีคลิกช่องรายเดือน (YYYY-MM)
  const rec = dbRows.find(r => String(r.year_month || '').trim() === target);
  if (!rec) {
    return {
      ok: true,
      mode: 'MONTH',
      yearMonth: target,
      rowKey: key,
      rowLabel: def.label,
      rowKind: def.kind,
      value: 0,
      source: 'EMPTY',
      updatedAt: '',
      updatedBy: '',
      hasBreakdown: false,
      items: []
    };
  }

  const val = round2(Number(rec[key]) || 0);
  const src = String(rec.source || '');
  let parsed = null;
  if (rec.breakdown_json) {
    try { parsed = JSON.parse(String(rec.breakdown_json)); } catch (e) { parsed = null; }
  }

  let items = [];
  const fmtN = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (parsed) {
    if (key === 'total_income') {
      items = (parsed.employees || []).filter(e => Number(e.income) !== 0).map(e => ({
        code: e.code, name: e.name, nickname: e.nickname, group: e.group,
        amount: round2(e.income), detail: 'รวมรายได้ทั้งหมดของงวดนี้'
      }));
    } else if (key === 'total_deduct') {
      items = (parsed.employees || []).filter(e => Number(e.deduct) !== 0).map(e => ({
        code: e.code, name: e.name, nickname: e.nickname, group: e.group,
        amount: round2(e.deduct), detail: 'รวมรายการหักทั้งหมดของงวดนี้'
      }));
    } else if (key === 'net_pay') {
      items = (parsed.employees || []).map(e => ({
        code: e.code, name: e.name, nickname: e.nickname, group: e.group,
        amount: round2(e.net),
        detail: 'รายได้ ' + fmtN(e.income) + ' • หัก ' + fmtN(e.deduct)
      }));
    } else if (key === 'emp_count') {
      items = (parsed.employees || []).map(e => ({
        code: e.code, name: e.name, nickname: e.nickname, group: e.group,
        amount: 1,
        detail: 'สุทธิ ' + fmtN(e.net) + ' บ.'
      }));
    } else {
      items = ((parsed.byKey && parsed.byKey[key]) || []).slice();
    }
    if (key !== 'emp_count') {
      items.sort((a, b) => Math.abs(Number(b.amount) || 0) - Math.abs(Number(a.amount) || 0));
    }
  }

  return {
    ok: true,
    mode: 'MONTH',
    yearMonth: target,
    rowKey: key,
    rowLabel: def.label,
    rowKind: def.kind,
    value: val,
    source: src,
    updatedAt: String(rec.updated_at || ''),
    updatedBy: String(rec.updated_by || ''),
    hasBreakdown: Boolean(parsed),
    items: items
  };
}

/**
 * ลบยอดสรุปบัญชีเดิมของเดือนที่เลือก แล้วคำนวณใหม่จากข้อมูลเวลา/ลา/OT/เงินเดือนจริงทีละเดือน
 */
function rebuildAccountingMonths(yearMonths, actor) {
  const list = (Array.isArray(yearMonths) ? yearMonths : [yearMonths])
    .map(s => String(s || '').trim())
    .filter(s => /^\d{4}-\d{2}$/.test(s))
    .sort();
  if (!list.length) throw new Error('กรุณาระบุเดือนที่ต้องการคำนวณใหม่ครับ');

  ensureAccountingMonthlySheet();
  // ลบแถวเก่าของเดือนที่เลือกออกก่อน (ลบจากแถวล่างขึ้นบน)
  const existing = repoReadAll(SHEETS.ACCOUNTING_MONTHLY).rows
    .filter(r => list.indexOf(String(r.year_month || '').trim()) !== -1)
    .sort((a, b) => b._rowIndex - a._rowIndex);
  existing.forEach(r => repoDeleteRow(SHEETS.ACCOUNTING_MONTHLY, r._rowIndex));
  repoClearCache();

  const results = [];
  list.forEach(ym => {
    const syncRes = syncTimeClockToPayrollSheet(ym, actor || 'ADMIN');
    results.push({
      yearMonth: ym,
      calcUpdated: syncRes.calcUpdated || 0,
      rowsWritten: syncRes.rowsWritten || 0
    });
  });

  repoAppendAuditLog(actor || 'admin', 'REBUILD_ACCOUNTING_MONTHS', SHEETS.ACCOUNTING_MONTHLY, list.join(','),
    null, { results: results }, 'ลบยอดเดิมและคำนวณสรุปบัญชีเงินเดือนใหม่จากข้อมูลในระบบ');
  return { ok: true, months: list, results: results };
}

/**
 * ลบแถวสรุปบัญชีของเดือนที่เลือกออกจากฐานข้อมูล Accounting_Monthly (สำหรับล้างเดือนที่ยังไม่ถึงกำหนดหรือนำเข้าผิด)
 */
function deleteAccountingMonths(yearMonths, actor) {
  const list = (Array.isArray(yearMonths) ? yearMonths : [yearMonths])
    .map(s => String(s || '').trim())
    .filter(s => /^\d{4}-\d{2}$/.test(s))
    .sort();
  if (!list.length) throw new Error('กรุณาเลือกเดือนที่ต้องการลบครับ');

  ensureAccountingMonthlySheet();
  const existing = repoReadAll(SHEETS.ACCOUNTING_MONTHLY).rows
    .filter(r => list.indexOf(String(r.year_month || '').trim()) !== -1)
    .sort((a, b) => b._rowIndex - a._rowIndex);
  existing.forEach(r => repoDeleteRow(SHEETS.ACCOUNTING_MONTHLY, r._rowIndex));
  repoClearCache();

  repoAppendAuditLog(actor || 'admin', 'DELETE_ACCOUNTING_MONTHS', SHEETS.ACCOUNTING_MONTHLY, list.join(','),
    null, { deletedCount: existing.length }, 'ลบยอดสรุปบัญชีเงินเดือนของเดือนที่เลือกออกจากตาราง');
  return { ok: true, months: list, deletedCount: existing.length };
}

/**
 * ย้ายข้อมูลจริงเดือน ก.ย.–ต.ค. 2026 (เวลาสแกน, รายวัน, ลา, โอที, วันหยุด, ค่าพิเศษ)
 * และตารางสรุปบัญชีเงินเดือน (ม.ค.–ต.ค. 2026) จาก Dev Factory_Payroll_DB เข้า Official ครั้งเดียว
 * ไม่แตะต้องชีต Employees (line_user_id), Settings หรือข้อมูลเดือน พ.ย.–ธ.ค. ของ Official
 */
function ensureDevSepOctMigration() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('MIGRATED_DEV_SEPOCT_V1') === '1') return;

  const DEV_DB_ID = '1uUzRB7F2Xxy8oCDA7UJ0o3BMXeR2K0797tpabR6vWkw';
  const targetDb = repoGetMainDb();
  if (targetDb.getId() === DEV_DB_ID) return; // รันเฉพาะบน Official เท่านั้น

  withScriptLock(() => {
    if (props.getProperty('MIGRATED_DEV_SEPOCT_V1') === '1') return;
    let srcDb;
    try {
      srcDb = SpreadsheetApp.openById(DEV_DB_ID);
    } catch (e) {
      Logger.log('ensureDevSepOctMigration open Dev DB failed: ' + e.message);
      return;
    }

    ensureBonusSheets();
    ensureAccountingMonthlySheet();

    const normVal = (v, colName) => {
      if (v instanceof Date) {
        const cn = String(colName || '').toLowerCase();
        if (cn === 'first_in' || cn === 'last_out' || cn.indexOf('_start') !== -1 || cn.indexOf('_end') !== -1) {
          return Utilities.formatDate(v, TIMEZONE, 'HH:mm');
        }
        if (cn.indexOf('timestamp') !== -1 || cn.indexOf('_at') !== -1) {
          return Utilities.formatDate(v, TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
        }
        return Utilities.formatDate(v, TIMEZONE, 'yyyy-MM-dd');
      }
      return v;
    };

    const readSrcObjects = (sheetName) => {
      const sh = srcDb.getSheetByName(sheetName);
      if (!sh || sh.getLastRow() < 2) return [];
      const data = sh.getDataRange().getValues();
      const hdrs = data[0].map(h => String(h || '').trim());
      const out = [];
      for (let i = 1; i < data.length; i++) {
        const row = data[i];
        if (!row.some(c => c !== '' && c !== null && c !== undefined)) continue;
        const obj = {};
        for (let j = 0; j < hdrs.length; j++) {
          if (hdrs[j]) obj[hdrs[j]] = normVal(row[j], hdrs[j]);
        }
        out.push(obj);
      }
      return out;
    };

    const mergeSheet = (sheetName, filterFn, replaceTargetFn, dedupeKeyFn) => {
      const srcRows = readSrcObjects(sheetName).filter(filterFn);
      if (!srcRows.length) return 0;

      let dstSh = targetDb.getSheetByName(sheetName);
      if (!dstSh) {
        const srcSh = srcDb.getSheetByName(sheetName);
        const srcHdrs = srcSh.getRange(1, 1, 1, srcSh.getLastColumn()).getValues()[0];
        dstSh = targetDb.insertSheet(sheetName);
        dstSh.getRange(1, 1, 1, srcHdrs.length).setValues([srcHdrs]).setFontWeight('bold');
        dstSh.setFrozenRows(1);
      }

      const dstLastCol = Math.max(1, dstSh.getLastColumn());
      const dstHdrs = dstSh.getRange(1, 1, 1, dstLastCol).getValues()[0].map(h => String(h || '').trim());

      // อ่านแถวเดิมของปลายทาง
      const existingData = dstSh.getLastRow() >= 2
        ? dstSh.getRange(2, 1, dstSh.getLastRow() - 1, dstLastCol).getValues()
        : [];
      const existingObjs = existingData.map(row => {
        const o = {};
        for (let j = 0; j < dstHdrs.length; j++) {
          if (dstHdrs[j]) o[dstHdrs[j]] = normVal(row[j], dstHdrs[j]);
        }
        return o;
      });

      if (replaceTargetFn) {
        // เก็บเฉพาะแถวที่ไม่เข้าเงื่อนไข replace (เช่น พ.ย.–ธ.ค.) แล้วรวมกับแถวใหม่จาก Dev
        const kept = existingObjs.filter(o => !replaceTargetFn(o));
        const combined = kept.concat(srcRows);
        if (dstSh.getLastRow() >= 2) {
          dstSh.getRange(2, 1, dstSh.getLastRow() - 1, dstLastCol).clearContent();
        }
        if (combined.length) {
          const grid = combined.map(o => dstHdrs.map(h => (o[h] !== undefined && o[h] !== null) ? o[h] : ''));
          const needRows = 1 + grid.length;
          if (needRows > dstSh.getMaxRows()) dstSh.insertRowsAfter(dstSh.getMaxRows(), needRows - dstSh.getMaxRows());
          dstSh.getRange(2, 1, grid.length, dstHdrs.length).setValues(grid);
        }
        return srcRows.length;
      }

      const existKeys = new Set(existingObjs.map(o => dedupeKeyFn(o)));
      const toAdd = srcRows.filter(o => !existKeys.has(dedupeKeyFn(o)));
      if (toAdd.length) {
        const grid = toAdd.map(o => dstHdrs.map(h => (o[h] !== undefined && o[h] !== null) ? o[h] : ''));
        const startRow = dstSh.getLastRow() + 1;
        const needRows = startRow + grid.length - 1;
        if (needRows > dstSh.getMaxRows()) dstSh.insertRowsAfter(dstSh.getMaxRows(), needRows - dstSh.getMaxRows());
        dstSh.getRange(startRow, 1, grid.length, dstHdrs.length).setValues(grid);
      }
      return toAdd.length;
    };

    const isSepOct = d => {
      const s = String(d || '').trim();
      return s.indexOf('2026-09') === 0 || s.indexOf('2026-10') === 0;
    };
    const isJanToOct = ym => {
      const s = String(ym || '').trim();
      return /^2026-(0[1-9]|10)$/.test(s);
    };

    const summary = {};
    summary.holidays = mergeSheet(SHEETS.HOLIDAYS, () => true, null, o => String(o.holiday_date || '').trim());
    summary.rawScans = mergeSheet('Attendance_Raw_2026', o => isSepOct(o.timestamp), null,
      o => String(o.employee_id || '') + '|' + String(o.timestamp || ''));
    summary.daily = mergeSheet(SHEETS.ATTENDANCE_DAILY, o => isSepOct(o.work_date), o => isSepOct(o.work_date), null);
    summary.leaves = mergeSheet(SHEETS.LEAVE, o => isSepOct(o.start_date), null,
      o => String(o.request_id || '') || (o.employee_id + '|' + o.start_date + '|' + o.leave_type));
    summary.ots = mergeSheet(SHEETS.OT, o => isSepOct(o.ot_date), null,
      o => String(o.request_id || '') || (o.employee_id + '|' + o.ot_date + '|' + o.requested_start));
    summary.frameFinding = mergeSheet(SHEETS.FRAME_FINDING, o => isSepOct(o.year_month), null,
      o => String(o.record_id || ''));
    summary.siteMeasure = mergeSheet(SHEETS.SITE_MEASURE, o => isSepOct(o.year_month), null,
      o => String(o.record_id || ''));
    summary.commission = mergeSheet(SHEETS.COMMISSION_MONTHLY, o => isSepOct(o.year_month), o => isSepOct(o.year_month), null);
    summary.payrollLog = mergeSheet(SHEETS.PAYROLL_MONTHLY_LOG, o => isSepOct(o.year_month), o => isSepOct(o.year_month), null);
    summary.accounting = mergeSheet(SHEETS.ACCOUNTING_MONTHLY, o => isJanToOct(o.year_month), o => isJanToOct(o.year_month), null);

    SpreadsheetApp.flush();
    repoClearCache();
    props.setProperty('MIGRATED_DEV_SEPOCT_V1', '1');
    repoAppendAuditLog('SYSTEM_MIGRATION', 'MIGRATE_DEV_SEPOCT', 'ALL', '2026-09_2026-10',
      null, summary, 'ย้ายข้อมูล ก.ย.–ต.ค. 2026 วันหยุด และสรุปบัญชีเงินเดือนจาก Dev เข้า Official เรียบร้อย');
  });
}

/* ================= PVD Historical & Monthly Ledger (PVD_Ledger) ================= */

const PVD_LEDGER_HEADERS = [
  'year_month', 'installment', 'code', 'name',
  'emp_contribution', 'company_contribution', 'total',
  'source', 'updated_at'
];

function ensurePvdLedgerSheet() {
  const db = repoGetMainDb();
  let sh = db.getSheetByName(SHEETS.PVD_LEDGER);
  if (!sh) {
    sh = db.insertSheet(SHEETS.PVD_LEDGER);
    sh.getRange(1, 1, 1, PVD_LEDGER_HEADERS.length).setValues([PVD_LEDGER_HEADERS])
      .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.getRange(2, 3, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat('@');
  }
  return sh;
}

/**
 * นำเข้าประวัติเงินสะสมกองทุนสำรองเลี้ยงชีพ (CSV จาก Excel เดิม)
 * รูปแบบ: Period,Year,Month,Installment,MemberID,FullName,EmployeeContribution,EmployerContribution,Total
 */
function importPvdLedgerCsv(csvText, actor) {
  const text = String(csvText || '').trim();
  if (!text) throw new Error('กรุณาวางข้อมูล CSV ประวัติ PVD ก่อนนำเข้าครับ');

  const sh = ensurePvdLedgerSheet();
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const parsed = [];

  lines.forEach(line => {
    // รองรับทั้งก๊อปวางตรงๆ จาก Excel (คั่นด้วย Tab) และไฟล์ CSV (คั่นด้วย Comma)
    const parts = line.indexOf('\t') !== -1
      ? line.split('\t').map(s => s.trim())
      : line.split(',').map(s => s.trim());
    if (parts.length < 9) return;
    // แปลงวันที่งวด (รองรับทั้ง YYYY-MM-DD และใช้คอลัมน์ Year + Month เป็นหลัก)
    let ym = '';
    if (/^\d{4}-\d{2}/.test(parts[0])) {
      ym = parts[0].slice(0, 7);
    } else if (/^\d{4}$/.test(parts[1]) && /^\d{1,2}$/.test(parts[2])) {
      ym = parts[1] + '-' + pad2(Number(parts[2]));
    } else {
      return;
    }
    const installment = Number(parts[3]) || 0;
    const code = parts[4];
    const name = parts[5];
    const empAmt = round2(Number(String(parts[6]).replace(/,/g, '')) || 0);
    const compAmt = round2(Number(String(parts[7]).replace(/,/g, '')) || 0);
    const totalAmt = round2(Number(String(parts[8]).replace(/,/g, '')) || (empAmt + compAmt));
    if (!code || (empAmt === 0 && compAmt === 0 && totalAmt === 0)) return;
    parsed.push({
      year_month: ym,
      installment: installment,
      code: code,
      name: name,
      emp_contribution: empAmt,
      company_contribution: compAmt,
      total: totalAmt,
      source: 'CSV_IMPORT',
      updated_at: nowStr()
    });
  });

  if (!parsed.length) {
    throw new Error('ไม่พบแถวข้อมูล PVD ที่ถูกต้องครับ (ต้องขึ้นต้นด้วยวันที่ YYYY-MM-DD เช่น 2024-03-01,...)');
  }

  const existingRows = repoReadAll(SHEETS.PVD_LEDGER).rows;
  const existMap = {};
  existingRows.forEach(r => {
    const key = String(r.year_month || '').trim() + '|' + normEmpCode(r.code);
    existMap[key] = r;
  });

  let inserted = 0;
  let updated = 0;
  const toAppend = [];

  parsed.forEach(rec => {
    const key = rec.year_month + '|' + normEmpCode(rec.code);
    const hit = existMap[key];
    if (hit) {
      repoUpdateRow(SHEETS.PVD_LEDGER, hit._rowIndex, rec);
      updated++;
    } else {
      existMap[key] = rec;
      toAppend.push(PVD_LEDGER_HEADERS.map(h => rec[h]));
      inserted++;
    }
  });

  if (toAppend.length) {
    const startRow = sh.getLastRow() + 1;
    const needRows = startRow + toAppend.length - 1;
    if (needRows > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), needRows - sh.getMaxRows());
    sh.getRange(startRow, 3, toAppend.length, 1).setNumberFormat('@');
    sh.getRange(startRow, 1, toAppend.length, PVD_LEDGER_HEADERS.length).setValues(toAppend);
  }

  SpreadsheetApp.flush();
  repoClearCache();
  repoAppendAuditLog(actor || 'admin', 'IMPORT_PVD_LEDGER', SHEETS.PVD_LEDGER, 'CSV',
    null, { inserted: inserted, updated: updated }, 'นำเข้าประวัติกองทุนสำรองเลี้ยงชีพ (PVD) จาก CSV');
  return { ok: true, inserted: inserted, updated: updated, totalProcessed: parsed.length };
}

/**
 * บันทึก/อัปเดตยอด PVD ประจำงวดเดือนปัจจุบันลง PVD_Ledger อัตโนมัติ (จาก Calculation + กฎสมทบ 2%/3%)
 */
function upsertPvdLedgerForMonth(yearMonth, actor) {
  const ym = String(yearMonth || '').trim();
  if (!/^\d{4}-\d{2}$/.test(ym)) return { ok: false };
  const sh = ensurePvdLedgerSheet();
  const data = getPayrollDashboardData(ym);
  const emps = data.employees || [];
  if (!emps.length) return { ok: false };

  const [yr, mo] = ym.split('-').map(Number);
  const refDate = new Date(yr, mo, 0);

  const existingRows = repoReadAll(SHEETS.PVD_LEDGER).rows;
  const existMap = {};
  let maxInst = 0;
  existingRows.forEach(r => {
    const key = String(r.year_month || '').trim() + '|' + normEmpCode(r.code);
    existMap[key] = r;
    const inst = Number(r.installment) || 0;
    if (inst > maxInst && String(r.year_month || '').trim() < ym) maxInst = inst;
  });
  const curInst = maxInst > 0 ? maxInst + 1 : 1;

  const toAppend = [];
  let saved = 0;
  emps.forEach(e => {
    const empAmt = round2(Math.abs(Number(e.deduct_pvd) || 0));
    if (empAmt <= 0) return;
    const baseSal = Number(e.base_salary) || 0;
    const empPct = baseSal > 0 ? (empAmt / baseSal) * 100 : ((Number(e.pvd_rate) || 0) * 100);
    // กฎบริษัทสมทบ: อายุสมาชิกปีแรกสูงสุด 2%, ตั้งแต่ 1 ปีขึ้นไปสูงสุด 3%
    let maxMatchPct = 2;
    if (e.pvd_join_date && /^\d{4}-\d{2}-\d{2}$/.test(e.pvd_join_date)) {
      const jd = new Date(e.pvd_join_date + 'T00:00:00');
      let mDiff = (refDate.getFullYear() - jd.getFullYear()) * 12 + (refDate.getMonth() - jd.getMonth());
      if (refDate.getDate() < jd.getDate()) mDiff--;
      if (mDiff >= 12) maxMatchPct = 3;
    }
    const compPct = Math.min(empPct, maxMatchPct);
    const compAmt = round2(baseSal * (compPct / 100));
    const rec = {
      year_month: ym,
      installment: curInst,
      code: String(e.code || ''),
      name: String(e.name || ''),
      emp_contribution: empAmt,
      company_contribution: compAmt,
      total: round2(empAmt + compAmt),
      source: 'AUTO_SYNC',
      updated_at: nowStr()
    };
    const key = ym + '|' + normEmpCode(e.code);
    const hit = existMap[key];
    if (hit) {
      repoUpdateRow(SHEETS.PVD_LEDGER, hit._rowIndex, rec);
    } else {
      toAppend.push(PVD_LEDGER_HEADERS.map(h => rec[h]));
    }
    saved++;
  });

  if (toAppend.length) {
    const startRow = sh.getLastRow() + 1;
    const needRows = startRow + toAppend.length - 1;
    if (needRows > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), needRows - sh.getMaxRows());
    sh.getRange(startRow, 3, toAppend.length, 1).setNumberFormat('@');
    sh.getRange(startRow, 1, toAppend.length, PVD_LEDGER_HEADERS.length).setValues(toAppend);
  }
  SpreadsheetApp.flush();
  repoClearCache();
  return { ok: true, saved: saved };
}

/**
 * ดึงข้อมูล PVD_Ledger ทั้งหมดสำหรับหน้า Dashboard สรุปยอดสะสมกองทุนสำรองเลี้ยงชีพ (รายคน & รายเดือน)
 */
function getPvdDashboardData() {
  ensurePvdLedgerSheet();
  const ledgerRows = repoReadAll(SHEETS.PVD_LEDGER).rows;
  const empRows = repoReadAll(SHEETS.EMPLOYEES).rows;
  const empByCode = {};
  empRows.forEach(e => {
    const k = normEmpCode(e.code);
    if (k) empByCode[k] = e;
  });

  const rows = [];
  const yearSet = {};
  const empMap = {};

  ledgerRows.forEach(r => {
    const ym = String(r.year_month || '').trim();
    if (!/^\d{4}-\d{2}$/.test(ym)) return;
    const yr = ym.slice(0, 4);
    const rawCode = String(r.code || '').trim();
    const normCode = normEmpCode(rawCode);
    if (!normCode) return;

    const empRec = empByCode[normCode] || null;
    const isActive = !!(empRec && String(empRec.status || 'ACTIVE').trim().toUpperCase() === 'ACTIVE');
    const dispName = empRec ? (String(empRec.name || '').trim() || String(r.name || '').trim()) : String(r.name || '').trim();
    const dispNick = empRec ? String(empRec.nickname || '').trim() : '';
    const dispCode = empRec ? (String(empRec.code || '').trim() || rawCode) : rawCode;
    const empAmt = round2(Number(r.emp_contribution) || 0);
    const coAmt = round2(Number(r.company_contribution) || 0);
    const totAmt = round2((Number(r.total) || 0) || (empAmt + coAmt));

    yearSet[yr] = true;
    if (!empMap[normCode]) {
      empMap[normCode] = {
        norm_code: normCode,
        code: dispCode,
        name: dispName || normCode,
        nickname: dispNick,
        is_active: isActive
      };
    }

    rows.push({
      year_month: ym,
      year: yr,
      installment: Number(r.installment) || 0,
      code: dispCode,
      norm_code: normCode,
      name: dispName || normCode,
      nickname: dispNick,
      is_active: isActive,
      emp_contribution: empAmt,
      company_contribution: coAmt,
      total: totAmt,
      source: String(r.source || '').trim()
    });
  });

  rows.sort((a, b) => {
    if (a.year_month !== b.year_month) return a.year_month < b.year_month ? 1 : -1;
    return a.norm_code < b.norm_code ? -1 : (a.norm_code > b.norm_code ? 1 : 0);
  });

  const years = Object.keys(yearSet).sort((a, b) => (a < b ? 1 : -1));
  const employees = Object.keys(empMap).map(k => empMap[k]).sort((a, b) => {
    if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
    return a.code < b.code ? -1 : (a.code > b.code ? 1 : 0);
  });

  return {
    ok: true,
    rows: rows,
    years: years,
    employees: employees
  };
}

/* ================= YTD Historical & Monthly Ledger (YTD_Ledger) ================= */

const YTD_LEDGER_HEADERS = [
  'year_month', 'code', 'name',
  'income', 'tax', 'sso',
  'source', 'updated_at'
];

function ensureYtdLedgerSheet() {
  const db = repoGetMainDb();
  let sh = db.getSheetByName(SHEETS.YTD_LEDGER);
  if (!sh) {
    sh = db.insertSheet(SHEETS.YTD_LEDGER);
    sh.getRange(1, 1, 1, YTD_LEDGER_HEADERS.length).setValues([YTD_LEDGER_HEADERS])
      .setFontWeight('bold').setBackground('#0f766e').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.getRange(2, 2, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat('@');
  }
  return sh;
}

/**
 * นำเข้าประวัติยอดสะสมรายปี (YTD) จาก Excel / CSV
 * รูปแบบ: งวด,ปี,เดือน,รหัสพนักงาน,ชื่อ-นามสกุล,ชื่อเล่น,YTD Income,YTD Tax,YTD SSO[,YTD Uniform]
 * ระบบจะแปลงยอดสะสม YTD -> ยอดรายเดือนให้อัตโนมัติ (เดือนนี้ - เดือนก่อนหน้าในปีเดียวกัน) และเก็บลง YTD_Ledger
 */
function importYtdLedgerCsv(csvText, actor) {
  const text = String(csvText || '').trim();
  if (!text) throw new Error('กรุณาวางข้อมูล YTD จาก Excel หรือ CSV ก่อนนำเข้าครับ');

  const sh = ensureYtdLedgerSheet();
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const rawParsed = [];

  const parseLine = (line) => {
    if (line.indexOf('\t') !== -1) {
      return line.split('\t').map(c => c.trim().replace(/^"|"$/g, ''));
    }
    const cols = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === ',' && !inQ) { cols.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    cols.push(cur.trim());
    return cols;
  };
  const cleanNum = (v) => Number(String(v || '0').replace(/,/g, '').trim()) || 0;

  lines.forEach(line => {
    const cols = parseLine(line);
    if (cols.length < 9) return;
    const periodStr = String(cols[0] || '').trim();
    let ym = '';
    const mIso = periodStr.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/);
    const mSlash = periodStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (mIso) {
      ym = mIso[1] + '-' + String(Number(mIso[2])).padStart(2, '0');
    } else if (mSlash) {
      const yNum = Number(mSlash[3]) > 2400 ? Number(mSlash[3]) - 543 : Number(mSlash[3]);
      ym = yNum + '-' + String(Number(mSlash[2])).padStart(2, '0');
    } else {
      const yrCol = Number(cols[1]);
      const moCol = Number(cols[2]);
      if (yrCol >= 2000 && yrCol <= 2100 && moCol >= 1 && moCol <= 12) {
        ym = yrCol + '-' + String(moCol).padStart(2, '0');
      } else {
        return; // ข้ามบรรทัดหัวตาราง
      }
    }

    const rawCode = String(cols[3] || '').trim();
    const normCode = normEmpCode(rawCode);
    if (!normCode) return;

    rawParsed.push({
      year_month: ym,
      year: ym.slice(0, 4),
      code: rawCode,
      norm_code: normCode,
      name: String(cols[4] || '').trim(),
      ytd_income: round2(cleanNum(cols[6])),
      ytd_tax: round2(Math.abs(cleanNum(cols[7]))),
      ytd_sso: round2(Math.abs(cleanNum(cols[8])))
    });
  });

  if (!rawParsed.length) {
    throw new Error('ไม่พบแถวข้อมูล YTD ที่ถูกต้องครับ (รูปแบบ: งวด,ปี,เดือน,รหัสพนักงาน,ชื่อ-นามสกุล,ชื่อเล่น,YTD Income,YTD Tax,YTD SSO)');
  }

  // จัดกลุ่มตาม (ปี + รหัสพนักงาน) แล้วเรียงตามเดือนเพื่อแปลง YTD -> ยอดรายเดือน
  const groups = {};
  rawParsed.forEach(r => {
    const gk = r.year + '|' + r.norm_code;
    if (!groups[gk]) groups[gk] = [];
    groups[gk].push(r);
  });

  const monthlyRecords = [];
  Object.keys(groups).forEach(gk => {
    const list = groups[gk].sort((a, b) => a.year_month.localeCompare(b.year_month));
    // ถ้ามีเดือนซ้ำในไฟล์ ให้เก็บแถวสุดท้ายของเดือนนั้น
    const dedup = [];
    list.forEach(item => {
      if (dedup.length && dedup[dedup.length - 1].year_month === item.year_month) {
        dedup[dedup.length - 1] = item;
      } else {
        dedup.push(item);
      }
    });
    let prevInc = 0, prevTax = 0, prevSso = 0;
    dedup.forEach(item => {
      const mInc = round2(item.ytd_income - prevInc);
      const mTax = round2(item.ytd_tax - prevTax);
      const mSso = round2(item.ytd_sso - prevSso);
      prevInc = item.ytd_income;
      prevTax = item.ytd_tax;
      prevSso = item.ytd_sso;
      monthlyRecords.push({
        year_month: item.year_month,
        code: item.code,
        norm_code: item.norm_code,
        name: item.name,
        income: mInc,
        tax: mTax,
        sso: mSso,
        source: 'EXCEL_IMPORT',
        updated_at: nowStr()
      });
    });
  });

  const existingRows = repoReadAll(SHEETS.YTD_LEDGER).rows;
  const existMap = {};
  existingRows.forEach(r => {
    const key = String(r.year_month || '').trim() + '|' + normEmpCode(r.code);
    existMap[key] = r;
  });

  let inserted = 0, updated = 0;
  const toAppend = [];
  monthlyRecords.forEach(rec => {
    const key = rec.year_month + '|' + rec.norm_code;
    const hit = existMap[key];
    const rowObj = {
      year_month: rec.year_month,
      code: rec.code,
      name: rec.name,
      income: rec.income,
      tax: rec.tax,
      sso: rec.sso,
      source: rec.source,
      updated_at: rec.updated_at
    };
    if (hit) {
      repoUpdateRow(SHEETS.YTD_LEDGER, hit._rowIndex, rowObj);
      updated++;
    } else {
      toAppend.push(YTD_LEDGER_HEADERS.map(h => rowObj[h]));
      existMap[key] = { _pending: true };
      inserted++;
    }
  });

  if (toAppend.length) {
    const startRow = sh.getLastRow() + 1;
    const needRows = startRow + toAppend.length - 1;
    if (needRows > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), needRows - sh.getMaxRows());
    sh.getRange(startRow, 2, toAppend.length, 1).setNumberFormat('@');
    sh.getRange(startRow, 1, toAppend.length, YTD_LEDGER_HEADERS.length).setValues(toAppend);
  }
  SpreadsheetApp.flush();
  repoClearCache();
  repoAppendAuditLog(actor || 'admin', 'IMPORT_YTD_LEDGER', SHEETS.YTD_LEDGER, 'CSV',
    null, { inserted: inserted, updated: updated }, 'นำเข้าประวัติยอดสะสมรายปี (YTD) จาก Excel/CSV');
  return { ok: true, inserted: inserted, updated: updated, totalProcessed: monthlyRecords.length };
}

/**
 * บันทึก/อัปเดตยอดรายเดือน (Net Pay / ภาษี / ประกันสังคม) ลง YTD_Ledger อัตโนมัติตอนซิงก์เงินเดือน
 */
function upsertYtdLedgerForMonth(yearMonth, actor) {
  const ym = String(yearMonth || '').trim();
  if (!/^\d{4}-\d{2}$/.test(ym)) return { ok: false };
  const sh = ensureYtdLedgerSheet();
  const data = getPayrollDashboardData(ym);
  const emps = data.employees || [];
  if (!emps.length) return { ok: false };

  const existingRows = repoReadAll(SHEETS.YTD_LEDGER).rows;
  const existMap = {};
  existingRows.forEach(r => {
    const key = String(r.year_month || '').trim() + '|' + normEmpCode(r.code);
    existMap[key] = r;
  });

  const toAppend = [];
  let saved = 0;
  emps.forEach(e => {
    const incAmt = Math.max(0, round2(Number(e.net_pay) || 0));
    const taxAmt = round2(Math.abs(Number(e.tax) || 0));
    const ssoAmt = round2(Math.abs(Number(e.sso) || 0));
    if (incAmt <= 0 && taxAmt <= 0 && ssoAmt <= 0) return;

    const rec = {
      year_month: ym,
      code: String(e.code || ''),
      name: String(e.name || ''),
      income: incAmt,
      tax: taxAmt,
      sso: ssoAmt,
      source: 'AUTO_SYNC',
      updated_at: nowStr()
    };
    const key = ym + '|' + normEmpCode(e.code);
    const hit = existMap[key];
    if (hit) {
      repoUpdateRow(SHEETS.YTD_LEDGER, hit._rowIndex, rec);
    } else {
      toAppend.push(YTD_LEDGER_HEADERS.map(h => rec[h]));
    }
    saved++;
  });

  if (toAppend.length) {
    const startRow = sh.getLastRow() + 1;
    const needRows = startRow + toAppend.length - 1;
    if (needRows > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), needRows - sh.getMaxRows());
    sh.getRange(startRow, 2, toAppend.length, 1).setNumberFormat('@');
    sh.getRange(startRow, 1, toAppend.length, YTD_LEDGER_HEADERS.length).setValues(toAppend);
  }
  SpreadsheetApp.flush();
  repoClearCache();
  return { ok: true, saved: saved };
}

/**
 * ดึงข้อมูล YTD_Ledger ทั้งหมดสำหรับหน้า Dashboard ยอดสะสมรายปี (รายได้สุทธิ / ภาษี / ประกันสังคม)
 */
function getYtdDashboardData() {
  ensureYtdLedgerSheet();
  const ledgerRows = repoReadAll(SHEETS.YTD_LEDGER).rows;
  const empRows = repoReadAll(SHEETS.EMPLOYEES).rows;
  const empByCode = {};
  empRows.forEach(e => {
    const k = normEmpCode(e.code);
    if (k) empByCode[k] = e;
  });

  const rows = [];
  const yearSet = {};
  const empMap = {};

  ledgerRows.forEach(r => {
    const ym = String(r.year_month || '').trim();
    if (!/^\d{4}-\d{2}$/.test(ym)) return;
    const yr = ym.slice(0, 4);
    const rawCode = String(r.code || '').trim();
    const normCode = normEmpCode(rawCode);
    if (!normCode) return;

    const empRec = empByCode[normCode] || null;
    const isActive = !!(empRec && String(empRec.status || 'ACTIVE').trim().toUpperCase() === 'ACTIVE');
    const dispName = empRec ? (String(empRec.name || '').trim() || String(r.name || '').trim()) : String(r.name || '').trim();
    const dispNick = empRec ? String(empRec.nickname || '').trim() : '';
    const dispCode = empRec ? (String(empRec.code || '').trim() || rawCode) : rawCode;
    const incAmt = round2(Number(r.income) || 0);
    const taxAmt = round2(Math.abs(Number(r.tax) || 0));
    const ssoAmt = round2(Math.abs(Number(r.sso) || 0));

    yearSet[yr] = true;
    if (!empMap[normCode]) {
      empMap[normCode] = {
        norm_code: normCode,
        code: dispCode,
        name: dispName || normCode,
        nickname: dispNick,
        is_active: isActive
      };
    }

    rows.push({
      year_month: ym,
      year: yr,
      code: dispCode,
      norm_code: normCode,
      name: dispName || normCode,
      nickname: dispNick,
      is_active: isActive,
      income: incAmt,
      tax: taxAmt,
      sso: ssoAmt,
      source: String(r.source || '').trim()
    });
  });

  rows.sort((a, b) => {
    if (a.year_month !== b.year_month) return a.year_month < b.year_month ? 1 : -1;
    return a.norm_code < b.norm_code ? -1 : (a.norm_code > b.norm_code ? 1 : 0);
  });

  const years = Object.keys(yearSet).sort((a, b) => (a < b ? 1 : -1));
  const employees = Object.keys(empMap).map(k => empMap[k]).sort((a, b) => {
    if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
    return a.code < b.code ? -1 : (a.code > b.code ? 1 : 0);
  });

  return {
    ok: true,
    rows: rows,
    years: years,
    employees: employees
  };
}

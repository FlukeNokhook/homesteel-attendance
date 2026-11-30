/**
 * SeedSep2026.gs
 * นำเข้าข้อมูล ขาด / ลา / โอที / แก้เวลา (ไฟดับ, นอกสถานที่, วันที่ 21 ไม่มีกุญแจ)
 * ของเดือน 2026-09 จากชีต Attendant ในไฟล์ Excel เพื่อใช้ทดสอบเทียบยอดกับระบบ
 * - Idempotent: เช็กซ้ำก่อนเพิ่มทุกครั้ง (กดซ้ำได้ไม่สร้างแถวเบิ้ล)
 * - ไม่แก้ไข Attendance_Raw_2026 (ข้อมูลสแกนดิบคงเดิม 100%)
 */
function seedSep2026FromAttendant(actor) {
  const ym = '2026-09';
  const period = repoGetOrCreatePeriod(ym + '-01');
  if (String(period.status).toLowerCase() === 'locked') {
    throw new Error('งวดเดือน 2026-09 ถูกล็อกอยู่ กรุณาปลดล็อกก่อนนำเข้าข้อมูลทดสอบครับ');
  }

  const emps = repoGetEmployees();
  const empByNick = {};
  emps.forEach(e => {
    const nick = String(e.nickname || '').trim().toLowerCase();
    const name = String(e.name || '').trim().toLowerCase();
    if (nick) empByNick[nick] = e;
    if (name) empByNick[name] = e;
  });
  const findEmp = nick => empByNick[String(nick || '').trim().toLowerCase()] || null;
  const missingEmployees = new Set();

  // 1) ใบลาทั้งหมดจากชีต Attendant (ก.ย. 2026)
  // [nick, start, end, leaveType, mode, hours, days, status, reason]
  const LEAVE_SEED = [
    ['Pupae', '2026-09-09', '2026-09-09', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],
    ['Pupae', '2026-09-12', '2026-09-12', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],
    ['Pupae', '2026-09-15', '2026-09-15', 'ลากิจ', 'HOURS', 4, 0.5, 'ACKNOWLEDGED_PAID', 'ลากิจครึ่งบ่าย (จากชีต Attendant)'],
    ['Pupae', '2026-09-18', '2026-09-18', 'ลากิจ', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลากิจ (จากชีต Attendant)'],
    ['Pupae', '2026-09-25', '2026-09-25', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],

    ['Nop', '2026-09-10', '2026-09-10', 'ลากิจ', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลากิจ (จากชีต Attendant)'],
    ['Nop', '2026-09-21', '2026-09-21', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],
    ['Nop', '2026-09-30', '2026-09-30', 'ลาพักร้อน', 'FULL_DAY', 8, 1, 'APPROVED', 'ลาพักร้อน (จากชีต Attendant)'],

    ['Fon', '2026-09-14', '2026-09-16', 'ลาอบรม', 'FULL_DAY', 24, 3, 'RECORDED', 'Sale Training FY27'],
    ['Fon', '2026-09-22', '2026-09-22', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],

    ['Noom', '2026-09-21', '2026-09-21', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],

    ['Noon', '2026-09-01', '2026-09-01', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],
    ['Noon', '2026-09-21', '2026-09-21', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],

    ['Nu', '2026-09-24', '2026-09-24', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],

    ['Jo', '2026-09-03', '2026-09-03', 'ลากิจ', 'HOURS', 4, 0.5, 'ACKNOWLEDGED_PAID', 'ลากิจครึ่งบ่าย (จากชีต Attendant)'],
    ['Jo', '2026-09-09', '2026-09-09', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],
    ['Jo', '2026-09-18', '2026-09-18', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],

    ['Ben', '2026-09-12', '2026-09-12', 'ลาป่วย', 'HOURS', 4, 0.5, 'ACKNOWLEDGED_PAID', 'ลาป่วยครึ่งบ่าย (จากชีต Attendant)'],
    ['Ben', '2026-09-22', '2026-09-24', 'ลาป่วย', 'FULL_DAY', 24, 3, 'ACKNOWLEDGED_PAID', 'ลาป่วย 3 วัน (จากชีต Attendant)'],

    ['Noey', '2026-09-17', '2026-09-19', 'ลาอบรม', 'FULL_DAY', 24, 3, 'RECORDED', 'Sale Training FY27'],
    ['Noey', '2026-09-26', '2026-09-26', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],

    ['Ton', '2026-09-25', '2026-09-25', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)'],

    ['Null', '2026-09-14', '2026-09-14', 'ลาป่วย', 'FULL_DAY', 8, 1, 'ACKNOWLEDGED_PAID', 'ลาป่วย (จากชีต Attendant)']
  ];

  const existingLeaves = repoReadAll(SHEETS.LEAVE).rows;
  const leaveKeySet = new Set(existingLeaves.map(l =>
    String(l.employee_id) + '|' + String(l.start_date) + '|' + String(l.leave_type)
  ));

  let leavesAdded = 0, leavesSkipped = 0;
  const ts = nowStr();
  LEAVE_SEED.forEach((item, idx) => {
    const [nick, startDate, endDate, leaveType, mode, hours, days, status, reason] = item;
    const emp = findEmp(nick);
    if (!emp) { missingEmployees.add(nick); return; }
    const k = String(emp.employee_id) + '|' + startDate + '|' + leaveType;
    if (leaveKeySet.has(k)) { leavesSkipped++; return; }
    repoAppendRow(SHEETS.LEAVE, {
      request_id: 'LV_SEED_' + ym.replace('-', '') + '_' + (idx + 1),
      employee_id: String(emp.employee_id),
      name: emp.name,
      leave_type: leaveType,
      sub_type: leaveType === 'ลาป่วย' ? 'SICK_WITH_CERT' : '',
      start_date: startDate,
      end_date: endDate,
      duration_mode: mode,
      hours: hours,
      days: days,
      reason: reason,
      notice_type: 'ADVANCE',
      urgent_reason: '',
      attachment_file_id: '',
      status: status,
      flags: '',
      approver_id: actor || 'admin',
      approved_at: ts,
      reject_reason: '',
      submitted_at: ts,
      period_id: ym
    });
    leaveKeySet.add(k);
    leavesAdded++;
  });

  // 2) คำขอ OT ทั้งหมดจากชีต Attendant (ก.ย. 2026)
  // [nick, otDate, start, end, hours, offsiteOverride, jobRef]
  const OT_SEED = [
    ['Nop', '2026-09-08', '06:00', '08:00', 2, true, 'ไปส่งของเช้า'],
    ['Nop', '2026-09-08', '17:00', '18:00', 1, true, 'ไปส่งของเย็น'],
    ['Nop', '2026-09-17', '17:00', '18:00', 1, false, 'งานผลิต/วัดหน้างาน'],

    ['Noom', '2026-09-15', '17:00', '17:30', 0.5, false, 'OT เย็น'],
    ['Noom', '2026-09-17', '17:00', '18:00', 1, false, 'OT เย็น'],
    ['Noom', '2026-09-23', '17:00', '19:30', 2.5, true, 'ออกหน้างาน'],

    ['Noon', '2026-09-08', '06:00', '08:00', 2, true, 'ส่งของเช้า'],
    ['Noon', '2026-09-08', '17:00', '18:00', 1, true, 'ส่งของเย็น'],
    ['Noon', '2026-09-16', '17:00', '23:00', 6, true, 'เหมาต่างจังหวัด'],

    ['Koy', '2026-09-15', '17:00', '17:30', 0.5, false, 'OT เย็น'],
    ['Koy', '2026-09-17', '17:00', '18:00', 1, false, 'OT เย็น'],
    ['Koy', '2026-09-23', '17:00', '19:30', 2.5, true, 'ออกหน้างาน'],

    ['Nu', '2026-09-07', '08:00', '17:00', 8, true, 'งานนอกสถานที่ (OT 8 ชม.)'],
    ['Nu', '2026-09-15', '17:00', '17:30', 0.5, false, 'OT เย็น'],
    ['Nu', '2026-09-17', '17:00', '18:00', 1, false, 'OT เย็น'],

    ['Ben', '2026-09-03', '17:00', '21:00', 4, true, 'เหมาต่างจังหวัด'],
    ['Ben', '2026-09-07', '08:00', '17:00', 8, true, 'งานนอกสถานที่ (OT 8 ชม.)'],
    ['Ben', '2026-09-16', '17:00', '23:00', 6, true, 'เหมาต่างจังหวัด'],

    ['Ton', '2026-09-16', '17:00', '23:00', 6, true, 'เหมาต่างจังหวัด'],

    ['Mark', '2026-09-08', '06:00', '08:00', 2, true, 'ส่งของเช้า'],
    ['Mark', '2026-09-08', '17:00', '18:00', 1, true, 'ส่งของเย็น'],
    ['Mark', '2026-09-16', '17:00', '23:00', 6, true, 'เหมาต่างจังหวัด'],
    ['Mark', '2026-09-17', '17:00', '18:00', 1, false, 'OT เย็น'],
    ['Mark', '2026-09-23', '17:00', '19:30', 2.5, true, 'ออกหน้างาน'],

    ['Aod', '2026-09-15', '17:00', '17:30', 0.5, false, 'OT เย็น'],
    ['Aod', '2026-09-17', '17:00', '18:00', 1, false, 'OT เย็น'],
    ['Aod', '2026-09-23', '17:00', '19:30', 2.5, true, 'ออกหน้างาน'],

    ['Leo', '2026-09-15', '17:00', '17:30', 0.5, false, 'OT เย็น'],
    ['Leo', '2026-09-17', '17:00', '18:00', 1, false, 'OT เย็น'],
    ['Leo', '2026-09-23', '17:00', '19:30', 2.5, true, 'ออกหน้างาน'],
    ['Leo', '2026-09-29', '17:00', '18:00', 1, true, 'ออกหน้างาน']
  ];

  const existingOts = repoReadAll(SHEETS.OT).rows;
  const otKeySet = new Set(existingOts.map(o =>
    String(o.employee_id) + '|' + String(o.ot_date) + '|' + String(o.approved_start || o.requested_start)
  ));

  let otsAdded = 0, otsSkipped = 0;
  OT_SEED.forEach((item, idx) => {
    const [nick, otDate, startT, endT, hours, isOffsite, jobRef] = item;
    const emp = findEmp(nick);
    if (!emp) { missingEmployees.add(nick); return; }
    const k = String(emp.employee_id) + '|' + otDate + '|' + startT;
    if (otKeySet.has(k)) { otsSkipped++; return; }
    repoAppendRow(SHEETS.OT, {
      request_id: 'OT_SEED_' + ym.replace('-', '') + '_' + (idx + 1),
      employee_id: String(emp.employee_id),
      name: emp.name,
      ot_date: otDate,
      requested_start: startT,
      requested_end: endT,
      approved_start: startT,
      approved_end: endT,
      actual_start: isOffsite ? 'OFFSITE_OVERRIDE' : '',
      actual_end: '',
      requested_hours: hours,
      approved_hours: hours,
      job_reference: jobRef,
      reason: 'นำเข้าจากชีต Attendant',
      status: 'APPROVED',
      approver_id: actor || 'admin',
      approved_at: ts,
      reject_reason: '',
      submitted_at: ts,
      period_id: ym
    });
    otKeySet.add(k);
    otsAdded++;
  });

  // 3) คำนวณรายวันใหม่ก่อนนำเข้าการแก้ไขเวลา
  recomputeDailyForMonth(ym);

  // 4) การแก้ไขเวลาโดยแอดมิน (ไฟดับวันที่ 11, ไม่มีกุญแจวันที่ 21, งานนอกสถานที่/เหมา)
  // [nick, date, newIn, newOut, note, reason]
  const CORR_SEED = [
    // วันที่ 11: ไฟดับ ไม่มีสแกนออก -> เติม 17:00 (ใส่ [นอกสถานที่] เพื่อไม่หักค่าปรับลืมสแกน 10 บ.)
    ['Pupae', '2026-09-11', '07:52', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Nop', '2026-09-11', '08:07', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Fon', '2026-09-11', '07:52', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Noom', '2026-09-11', '08:05', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Noon', '2026-09-11', '08:04', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Koy', '2026-09-11', '12:58', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Nu', '2026-09-11', '07:58', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Jo', '2026-09-11', '08:38', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Ben', '2026-09-11', '08:01', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Noey', '2026-09-11', '08:03', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Null', '2026-09-11', '08:02', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Mark', '2026-09-11', '08:02', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Aod', '2026-09-11', '07:52', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],
    ['Leo', '2026-09-11', '08:04', '17:00', '[นอกสถานที่] ไฟดับ', 'ไฟดับ เติมเวลาออก 17:00'],

    // วันที่ 21: ไม่มีกุญแจเปิดโรงงาน (ฝนลาด่วน) -> ปรับเวลาเข้าเป็น 08:00 เพื่อไม่หักสาย
    // ยกเว้น Noey ที่ลืมสแกนออกจริง (ไม่ติ๊กนอกสถานที่ เพื่อให้หักค่าปรับลืมสแกน 10 บ. ตรง Excel)
    ['Pupae', '2026-09-21', '08:00', '17:03', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],
    ['Nu', '2026-09-21', '08:00', '17:01', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],
    ['Jo', '2026-09-21', '08:00', '17:00', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],
    ['Ben', '2026-09-21', '08:00', '17:01', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],
    ['Noey', '2026-09-21', '08:00', '17:00', 'ไม่มีกุญแจเปิดโรงงาน / ลืมสแกนออก', 'ไม่มีกุญแจ + ลืมสแกนออก (หัก 10 บ.)'],
    ['Ton', '2026-09-21', '08:00', '17:01', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],
    ['Null', '2026-09-21', '08:00', '17:01', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],
    ['Mark', '2026-09-21', '08:00', '17:01', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],
    ['Aod', '2026-09-21', '08:00', '17:01', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],
    ['Leo', '2026-09-21', '08:00', '17:01', '[นอกสถานที่] ไม่มีกุญแจเปิดโรงงาน', 'ไม่มีกุญแจเปิดโรงงาน ฝนลาด่วน'],

    // วันออกหน้างาน / ต่างจังหวัด / เหมา / ลากิจบ่าย
    ['Pupae', '2026-09-15', '07:51', '12:00', '[นอกสถานที่] ลากิจบ่าย 4 ชม.', 'ลากิจบ่าย 4 ชม. เติมเวลาออก 12:00'],
    ['Nop', '2026-09-08', '06:00', '18:00', '[นอกสถานที่] ไปส่งของ', 'ออกส่งของเช้า-เย็น'],
    ['Noom', '2026-09-23', '08:16', '19:30', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างาน OT 2.5 ชม.'],

    ['Noon', '2026-09-08', '06:00', '18:00', '[นอกสถานที่] ส่งของ', 'ออกส่งของเช้า-เย็น'],
    ['Noon', '2026-09-15', '08:00', '17:00', '[นอกสถานที่] เหมาต่างจังหวัด', 'งานเหมาต่างจังหวัด'],
    ['Noon', '2026-09-16', '08:00', '23:00', '[นอกสถานที่] เหมาต่างจังหวัด', 'งานเหมาต่างจังหวัด OT 6 ชม.'],
    ['Noon', '2026-09-22', '07:32', '17:00', '[นอกสถานที่] เหมาต่างจังหวัด', 'งานเหมาต่างจังหวัด'],
    ['Noon', '2026-09-23', '08:00', '17:00', '[นอกสถานที่] เหมาต่างจังหวัด', 'งานเหมาต่างจังหวัด'],
    ['Noon', '2026-09-24', '08:00', '17:00', '[นอกสถานที่] เหมาต่างจังหวัด', 'งานเหมาต่างจังหวัด'],

    ['Koy', '2026-09-23', '08:08', '19:30', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างาน OT 2.5 ชม.'],

    ['Nu', '2026-09-07', '08:00', '17:00', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างานต่างจังหวัด'],
    ['Nu', '2026-09-08', '08:00', '17:01', '[นอกสถานที่] ออกหน้างานเช้า', 'ออกหน้างานช่วงเช้า'],

    ['Jo', '2026-09-30', '09:19', '17:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด'],

    ['Ben', '2026-09-01', '08:04', '12:00', 'ขาดงานบ่าย 4 ชม.', 'ขาดงานบ่าย 4 ชม. (AT)'],
    ['Ben', '2026-09-02', '07:57', '17:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด'],
    ['Ben', '2026-09-03', '08:00', '21:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด OT 4 ชม.'],
    ['Ben', '2026-09-07', '08:00', '17:00', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างานต่างจังหวัด'],
    ['Ben', '2026-09-08', '08:00', '17:02', '[นอกสถานที่] ออกหน้างานเช้า', 'ออกหน้างานช่วงเช้า'],
    ['Ben', '2026-09-15', '08:00', '17:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด'],
    ['Ben', '2026-09-16', '08:00', '23:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด OT 6 ชม.'],
    ['Ben', '2026-09-29', '07:57', '17:00', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างานไม่ได้สแกนออก'],

    ['Ton', '2026-09-15', '08:00', '17:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด'],
    ['Ton', '2026-09-16', '08:00', '23:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด OT 6 ชม.'],
    ['Ton', '2026-09-22', '07:29', '17:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด'],
    ['Ton', '2026-09-23', '08:00', '17:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด'],
    ['Ton', '2026-09-24', '08:00', '17:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด'],

    ['Mark', '2026-09-08', '06:00', '18:00', '[นอกสถานที่] ส่งของ', 'ออกส่งของเช้า-เย็น'],
    ['Mark', '2026-09-15', '08:00', '17:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด'],
    ['Mark', '2026-09-16', '08:00', '23:00', '[นอกสถานที่] เหมา', 'งานเหมาต่างจังหวัด OT 6 ชม.'],
    ['Mark', '2026-09-23', '08:03', '19:30', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างาน OT 2.5 ชม.'],

    ['Aod', '2026-09-23', '07:52', '19:30', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างาน OT 2.5 ชม.'],

    ['Leo', '2026-09-23', '08:00', '19:30', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างาน OT 2.5 ชม.'],
    ['Leo', '2026-09-29', '07:57', '18:00', '[นอกสถานที่] ออกหน้างาน', 'ออกหน้างาน OT 1 ชม.']
  ];

  // โหลด Attendance_Daily ปัจจุบันเพื่อข้ามรายการที่ตรงกันอยู่แล้ว
  const dailyRows = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows;
  const dailyMap = {};
  dailyRows.forEach(r => {
    if (String(r.work_date || '').indexOf(ym) === 0) {
      dailyMap[String(r.employee_id) + '|' + String(r.work_date)] = r;
    }
  });

  let correctionsApplied = 0, correctionsSkipped = 0;
  CORR_SEED.forEach(item => {
    const [nick, workDate, newIn, newOut, note, reason] = item;
    const emp = findEmp(nick);
    if (!emp) { missingEmployees.add(nick); return; }
    const cur = dailyMap[String(emp.employee_id) + '|' + workDate];
    if (cur && cur.status === 'CORRECTED' && String(cur.first_in) === newIn && String(cur.last_out) === newOut) {
      correctionsSkipped++;
      return;
    }
    correctAttendance(workDate, String(emp.employee_id), newIn, newOut, note, reason, actor || 'admin');
    correctionsApplied++;
  });

  return {
    ok: true,
    yearMonth: ym,
    leavesAdded: leavesAdded,
    leavesSkipped: leavesSkipped,
    otsAdded: otsAdded,
    otsSkipped: otsSkipped,
    correctionsApplied: correctionsApplied,
    correctionsSkipped: correctionsSkipped,
    missingEmployees: Array.from(missingEmployees)
  };
}

/**
 * LeaveService.gs
 * ระบบกฎการลา (Leave Rules Engine):
 * - ไม่ปฏิเสธใบลาอัตโนมัติ (Never auto-reject) — บันทึกทุกใบลาแล้วติด Flag ให้ Admin ตรวจ
 * - รองรับเฉพาะ เต็มวัน (FULL_DAY) และ รายชั่วโมง (HOURS)
 * - ลาพักร้อน: รออนุมัติ (PENDING -> APPROVED / REJECTED)
 * - ลากิจ: บันทึกทันที (RECORDED) + แจ้งหัวหน้ารับทราบ + เช็กโควตา 3 วัน/ปี + ADVANCE/URGENT/LATE_NOTICE
 * - ลาป่วย: บันทึกทันที (RECORDED หรือ WAITING_MEDICAL_CERT) + นับครั้งที่ไม่มีใบรับรองแพทย์ของเดือน
 *   + ผู้อนุมัติเลือกได้ 2 ปุ่ม: "รับทราบและอนุมัติใช้สิทธิ์ได้" (ACKNOWLEDGED_PAID) หรือ "รับทราบและไม่อนุมัติการใช้สิทธิ์" (ACKNOWLEDGED_UNPAID)
 * - ตรวจจับการลาต่อเนื่องกัน >= 3 วันทำงาน (รวมทุกประเภทการลา) เพื่อแจ้ง Alert ผู้อนุมัติ
 */

function countLeaveDays(startDate, endDate) {
  const settings = repoGetSettings();
  const workingOnly = String(settings.COUNT_WORKING_DAYS_ONLY || 'TRUE').toUpperCase() === 'TRUE';
  const holidaySet = workingOnly ? repoGetHolidaySet() : new Set();

  let count = 0;
  const d = new Date(startDate + 'T00:00:00+07:00');
  const end = new Date(endDate + 'T00:00:00+07:00');
  while (d <= end) {
    const ds = Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
    if (!workingOnly || !isOffDay(ds, holidaySet)) count++;
    d.setDate(d.getDate() + 1);
  }
  return count;
}

function daysBetween(dateA, dateB) {
  const a = new Date(dateA + 'T00:00:00+07:00');
  const b = new Date(dateB + 'T00:00:00+07:00');
  return Math.round((b - a) / 86400000);
}

function shiftWorkingDay(dateStr, delta, holidaySet) {
  const d = new Date(dateStr + 'T00:00:00+07:00');
  for (let i = 0; i < 14; i++) {
    d.setDate(d.getDate() + delta);
    const ds = Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
    if (!isOffDay(ds, holidaySet)) return ds;
  }
  return dateStr;
}

/**
 * ตรวจจับการลาหยุดต่อเนื่องตามกฎบริษัท (ต้องผ่านทั้ง 2 เงื่อนไข):
 * - ข้อ 1 (นับเฉพาะวันทำงาน): ห้ามลาวันทำงานจริงติดต่อกันเกิน 2 วัน (ตั้งแต่ 3 วันทำงานขึ้นไป = ผิดกฎ)
 * - ข้อ 2 (นับรวมทุกวันหยุด): นับรวม วันลา + วันอาทิตย์ + วันหยุดนักขัตฤกษ์ ที่ติดกัน (ทั้งก่อน ระหว่าง และหลังวันลา) ต้องไม่เกิน 3 วัน (ตั้งแต่ 4 วันขึ้นไป = ผิดกฎ)
 * - ข้อยกเว้น: ลาป่วยที่มีใบรับรองแพทย์ตัวจริง (SICK_WITH_CERT) และ ลาอบรม ไม่ถือว่าฝ่าฝืนกฎ
 */
function checkConsecutiveLeaves(employeeId, startDate, endDate, allLeaves, currentLeaveObj) {
  const holidaySet = repoGetHolidaySet();
  const dayMap = {};

  const isExemptLeave = l => {
    if (!l) return true;
    if (String(l.leave_type || '') === 'ลาอบรม') return true;
    if (String(l.leave_type || '') === 'ลาป่วย' && String(l.sub_type || '') === 'SICK_WITH_CERT') return true;
    return false;
  };

  // นับเฉพาะวันลาเต็มวัน (>= 8 ชม.) เพื่อไม่ให้การลาแค่ 2-4 ชม. แล้วมาทำงานถูกนับเป็นวันหยุดต่อเนื่อง
  const isFullDayLeave = l => {
    if (!l) return false;
    if (String(l.duration_mode || '').toUpperCase() === 'FULL_DAY') return true;
    return (Number(l.hours) || 0) >= 8;
  };

  const addLeaveToMap = l => {
    if (isExemptLeave(l) || !isFullDayLeave(l)) return;
    const d = new Date(String(l.start_date) + 'T00:00:00+07:00');
    const e = new Date(String(l.end_date || l.start_date) + 'T00:00:00+07:00');
    let guard = 0;
    while (d <= e && guard < 60) {
      const ds = Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
      if (!isOffDay(ds, holidaySet)) {
        const sub = l.leave_type === 'ลาป่วย' ? 'ไม่มีใบรับรองฯ' : '';
        dayMap[ds] = l.leave_type + (sub ? ' (' + sub + ')' : '');
      }
      d.setDate(d.getDate() + 1);
      guard++;
    }
  };

  // ถ้าใบลาปัจจุบันได้รับการยกเว้น หรือเป็นลาครึ่งวัน/รายชั่วโมง (< 8 ชม.) -> ไม่ถือว่าฝ่าฝืนกฎลาต่อเนื่อง
  if (currentLeaveObj && (isExemptLeave(currentLeaveObj) || !isFullDayLeave(currentLeaveObj))) {
    return { consecutiveDays: 0, workLeaveDays: 0, isAlert: false, summaryText: '' };
  }

  allLeaves
    .filter(r => String(r.employee_id) === String(employeeId) && ['REJECTED', 'CANCELLED'].indexOf(String(r.status).toUpperCase()) === -1)
    .forEach(addLeaveToMap);
  if (currentLeaveObj) addLeaveToMap(currentLeaveObj);

  const shiftCalDay = (ds, delta) => {
    const dt = new Date(ds + 'T00:00:00+07:00');
    dt.setDate(dt.getDate() + delta);
    return Utilities.formatDate(dt, TIMEZONE, 'yyyy-MM-dd');
  };

  // ขยายไปข้างหลังและข้างหน้าครอบคลุมทั้งวันลาและวันหยุด (วันอาทิตย์/นักขัตฯ) ที่อยู่ติดกันทั้งหมด
  let curStart = startDate;
  let guardB = 0;
  while (guardB < 30) {
    const prev = shiftCalDay(curStart, -1);
    if (dayMap[prev] || isOffDay(prev, holidaySet)) { curStart = prev; guardB++; }
    else break;
  }
  let curEnd = endDate;
  let guardF = 0;
  while (guardF < 30) {
    const next = shiftCalDay(curEnd, 1);
    if (dayMap[next] || isOffDay(next, holidaySet)) { curEnd = next; guardF++; }
    else break;
  }

  const holidayMap = repoGetHolidayMap();
  const timeline = [];
  let workLeaveDays = 0;
  const d = new Date(curStart + 'T00:00:00+07:00');
  const e = new Date(curEnd + 'T00:00:00+07:00');
  let guard = 0;
  while (d <= e && guard < 60) {
    const ds = Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
    const shortD = ds.slice(8, 10) + '/' + ds.slice(5, 7);
    if (dayMap[ds]) {
      workLeaveDays++;
      timeline.push(shortD + ' ' + dayMap[ds]);
    } else if (isOffDay(ds, holidaySet)) {
      const hName = holidayMap[ds] ? ('วันหยุด:' + holidayMap[ds]) : 'วันหยุดอาทิตย์';
      timeline.push(shortD + ' (' + hName + ')');
    }
    d.setDate(d.getDate() + 1);
    guard++;
  }

  const totalDays = timeline.length;
  const workLeaveHours = workLeaveDays * 8;
  const totalContiguousHours = totalDays * 8;
  const violatesWork = workLeaveHours >= 24;
  const violatesTotal = workLeaveHours >= 16 && totalContiguousHours >= 32;
  const isAlert = violatesWork || violatesTotal;
  const reasons = [];
  if (violatesWork) reasons.push('ลาเต็มวันติดต่อกัน ' + workLeaveHours + ' ชม. (' + workLeaveDays + ' วันทำงาน)');
  if (violatesTotal) reasons.push('หยุดต่อเนื่องรวมวันหยุด ' + totalContiguousHours + ' ชม. (' + totalDays + ' วัน, ลา ' + workLeaveHours + ' ชม.)');

  return {
    consecutiveDays: totalDays,
    workLeaveDays: workLeaveDays,
    isAlert: isAlert,
    summaryText: isAlert ? ('ฝ่าฝืนกฎลาต่อเนื่อง — ' + reasons.join(' และ ') + ': ' + timeline.join(' → ') + ' (มีผลหักวันห้ามหยุดตามจริง)') : ''
  };
}

/**
 * คืนวันที่เส้นตายส่งใบรับรองแพทย์ของเดือนนั้น (วันที่ 28 ของเดือน)
 */
function getMedCertDeadline(dateStr) {
  const ym = String(dateStr || '').slice(0, 7);
  const p = ym.split('-');
  const lastDay = new Date(parseInt(p[0], 10), parseInt(p[1], 10), 0).getDate();
  return ym + '-' + String(Math.min(28, lastDay)).padStart(2, '0');
}

/**
 * คำนวณสิทธิ์วันลาพักร้อนอัตโนมัติตามอายุงาน (จาก hire_date):
 * - ยังไม่ครบ 1 ปีเต็ม -> 0 วัน
 * - ปีแรกที่ครบ 1 ปี: คิดตามสัดส่วนช่วงเวลาที่เหลือของปีนั้นจากฐาน 3 วัน (ปัดลงไม่มีทศนิยม เช่น เข้า 1 ก.ค. 2025 -> 1 ก.ค. 2026 ได้ floor(3 * 6/12) = 1 วัน)
 * - ปีปฏิทินถัดๆ ไป: เริ่ม 3+1 = 4 วัน, ปีถัดไป 5 วัน, สูงสุดไม่เกิน 6 วัน/ปี
 */
function calcAutoVacationQuota(hireDateStr, refDateStr) {
  const hd = repoNormalizeDate(hireDateStr || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hd)) return null;
  const ref = repoNormalizeDate(refDateStr || '') || todayStr();
  const hireYear = parseInt(hd.slice(0, 4), 10);
  const refYear = parseInt(ref.slice(0, 4), 10);

  // วันครบรอบ 1 ปี (จัดการ 29 ก.พ. -> 28 ก.พ. ด้วย)
  const mmdd = hd.slice(4) === '-02-29' ? '-02-28' : hd.slice(4);
  const firstAnniv = (hireYear + 1) + mmdd;

  if (ref < firstAnniv) return 0;

  if (refYear === hireYear + 1) {
    const startMs = new Date(firstAnniv + 'T00:00:00+07:00').getTime();
    const yearStartMs = new Date(refYear + '-01-01T00:00:00+07:00').getTime();
    const nextYearStartMs = new Date((refYear + 1) + '-01-01T00:00:00+07:00').getTime();
    const daysInYear = (nextYearStartMs - yearStartMs) / 86400000;
    const daysRemain = (nextYearStartMs - startMs) / 86400000;
    return Math.min(6, Math.max(0, Math.floor(3 * (daysRemain / daysInYear))));
  }

  const extraYears = refYear - (hireYear + 1);
  return Math.min(6, Math.max(0, 3 + extraYears));
}

/**
 * คำนวณสิทธิ์วันลาและประวัติการป่วยของเดือนนี้ + สิทธิ์ลาพักร้อนรายบุคคล
 */
function getLeaveQuotas(employeeId, refDateStr, preloadedRows) {
  const ref = refDateStr || todayStr();
  const year = ref.slice(0, 4);
  const ym = ref.slice(0, 7);

  const emp = repoFindEmployeeById(employeeId);
  const personalLimit = repoGetSettingNum('PERSONAL_LEAVE_LIMIT_DAYS', 3);
  const defaultVacLimit = repoGetSettingNum('VACATION_LEAVE_LIMIT_DAYS', 6);
  const autoVac = calcAutoVacationQuota(emp && emp.hire_date, ref);
  const rawVac = emp && emp.vacation_quota !== undefined ? String(emp.vacation_quota).trim() : '';
  const hasManualVac = rawVac !== '' && rawVac.toUpperCase() !== 'AUTO' && !isNaN(Number(rawVac));
  const vacationLimit = hasManualVac ? Number(rawVac) : (autoVac !== null ? autoVac : defaultVacLimit);
  const sickLimit = repoGetSettingNum('SICK_LEAVE_LIMIT_DAYS', 30);
  const sickNoCertMonthlyLimit = repoGetSettingNum('SICK_NO_CERT_MONTHLY_DAYS', 1);

  const rows = preloadedRows || repoReadAll(SHEETS.LEAVE).rows;
  const activeLeaves = rows.filter(r =>
    String(r.employee_id) === String(employeeId) &&
    ['REJECTED', 'CANCELLED'].indexOf(String(r.status).toUpperCase()) === -1
  );

  let personalUsedYear = 0;
  let vacationUsedYear = 0;
  let vacationPendingYear = 0;
  let sickUsedYear = 0;
  let sickNoCertUsedMonth = 0;
  let sickCountMonth = 0;
  let sickWithCertCountMonth = 0;
  let sickNoCertCountMonth = 0;

  activeLeaves.forEach(l => {
    const sd = String(l.start_date || '');
    const d = Number(l.days || 0);
    const st = String(l.status).toUpperCase();
    if (sd.indexOf(year) === 0) {
      if (l.leave_type === 'ลากิจ') personalUsedYear += d;
      if (l.leave_type === 'ลาพักร้อน') {
        if (st === 'APPROVED') vacationUsedYear += d;
        else if (st === 'PENDING') vacationPendingYear += d;
      }
      if (l.leave_type === 'ลาป่วย') sickUsedYear += d;
    }
    if (sd.indexOf(ym) === 0 && l.leave_type === 'ลาป่วย') {
      sickCountMonth++;
      if (String(l.sub_type) === 'SICK_WITH_CERT') {
        sickWithCertCountMonth++;
      } else {
        sickNoCertCountMonth++;
        sickNoCertUsedMonth += d;
      }
    }
  });

  return {
    year: year,
    yearMonth: ym,
    personalLimit: personalLimit,
    personalUsedYear: round2(personalUsedYear),
    personalRemaining: round2(Math.max(0, personalLimit - personalUsedYear)),
    vacationLimit: vacationLimit,
    vacationUsedYear: round2(vacationUsedYear),
    vacationPendingYear: round2(vacationPendingYear),
    vacationRemaining: round2(Math.max(0, vacationLimit - vacationUsedYear)),
    sickLimit: sickLimit,
    sickUsedYear: round2(sickUsedYear),
    sickRemainingYear: round2(Math.max(0, sickLimit - sickUsedYear)),
    sickNoCertMonthlyLimit: sickNoCertMonthlyLimit,
    sickNoCertUsedMonth: round2(sickNoCertUsedMonth),
    sickNoCertRemainingMonth: round2(Math.max(0, sickNoCertMonthlyLimit - sickNoCertUsedMonth)),
    sickCountMonth: sickCountMonth,
    sickWithCertCountMonth: sickWithCertCountMonth,
    sickNoCertCountMonth: sickNoCertCountMonth
  };
}

function getMinAdvanceWorkingDate(baseDateStr, advanceDays) {
  const holidaySet = repoGetHolidaySet();
  const d = new Date(baseDateStr + 'T00:00:00+07:00');
  d.setDate(d.getDate() + advanceDays);
  let guard = 0;
  while (guard < 14) {
    const ds = Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
    if (!isOffDay(ds, holidaySet)) return ds;
    d.setDate(d.getDate() + 1);
    guard++;
  }
  return Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
}

function submitLeaveRequest(emp, payload) {
  const startDate = String(payload.start_date || '').trim();
  const durationMode = String(payload.duration_mode || 'FULL_DAY').toUpperCase();
  const endDate = durationMode === 'FULL_DAY' ? String(payload.end_date || startDate).trim() : startDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new Error('กรุณาระบุวันที่ลาให้ถูกต้องครับ');
  if (endDate < startDate) throw new Error('วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่มลาครับ');

  const leaveType = String(payload.leave_type || '').trim();
  if (LEAVE_TYPES.indexOf(leaveType) === -1) throw new Error('กรุณาเลือกประเภทการลาครับ');

  const reason = String(payload.reason || '').trim();
  if (!reason) throw new Error('รบกวนระบุเหตุผลการลาสั้นๆ ด้วยนะครับ');

  const periodId = repoAssertPeriodEditable(startDate);
  if (endDate.slice(0, 7) !== startDate.slice(0, 7)) repoAssertPeriodEditable(endDate);

  const workHoursPerDay = repoGetSettingNum('WORK_HOURS_PER_DAY', 8);
  let hours = 0;
  let days = 0;

  if (durationMode === 'HOURS') {
    hours = Number(payload.hours || 0);
    if (!(hours >= 0.5 && hours < workHoursPerDay)) {
      throw new Error('จำนวนชั่วโมงลาต้องอยู่ระหว่าง 0.5 - ' + (workHoursPerDay - 0.5) + ' ชั่วโมงครับ');
    }
    days = Number((hours / workHoursPerDay).toFixed(3));
  } else {
    days = countLeaveDays(startDate, endDate);
    if (days === 0) throw new Error('ช่วงวันที่เลือกเป็นวันหยุดทั้งหมด ไม่จำเป็นต้องยื่นใบลาครับ');
    hours = days * workHoursPerDay;
  }

  let fileId = '';
  if (payload.attachment_base64) {
    const fname = 'leave_' + emp.employee_id + '_' + startDate + '_' + Date.now() + '.jpg';
    fileId = saveAttachmentToDrive(payload.attachment_base64, fname, payload.attachment_mime, startDate.slice(0, 7));
  }

  const allLeaves = repoReadAll(SHEETS.LEAVE).rows;

  // ตรวจสอบใบลาซ้ำซ้อนในวันเดียวกัน (ห้ามรวมกันเกินชั่วโมงทำงานต่อวัน เช่น 8 ชม.)
  const newDayHours = durationMode === 'HOURS' ? hours : workHoursPerDay;
  let hasSameDayOtherLeave = false;
  {
    const d = new Date(startDate + 'T00:00:00+07:00');
    const e = new Date(endDate + 'T00:00:00+07:00');
    let guard = 0;
    while (d <= e && guard < 60) {
      const ds = Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
      const sameDayLeaves = allLeaves.filter(r =>
        String(r.employee_id) === String(emp.employee_id) &&
        ['REJECTED', 'CANCELLED'].indexOf(String(r.status).toUpperCase()) === -1 &&
        ds >= String(r.start_date) && ds <= String(r.end_date || r.start_date)
      );
      if (sameDayLeaves.length > 0) {
        const usedHrs = sameDayLeaves.reduce((sum, r) =>
          sum + (String(r.duration_mode) === 'HOURS' ? Number(r.hours || 0) : workHoursPerDay), 0);
        if (usedHrs + newDayHours > workHoursPerDay) {
          const existingText = sameDayLeaves.map(r => r.leave_type + ' (' + (r.duration_mode === 'HOURS' ? r.hours + ' ชม.' : r.days + ' วัน') + ')').join(', ');
          throw new Error('วันที่ ' + ds + ' คุณมีใบลา ' + existingText + ' อยู่แล้ว ไม่สามารถยื่นลาซ้ำเกิน ' + workHoursPerDay + ' ชม./วันได้ครับ');
        }
        hasSameDayOtherLeave = true;
      }
      d.setDate(d.getDate() + 1);
      guard++;
    }
  }

  const today = todayStr();
  const diffDays = daysBetween(today, startDate);
  const quotas = getLeaveQuotas(emp.employee_id, startDate, allLeaves);
  const flags = [];
  if (hasSameDayOtherLeave) flags.push('SAME_DAY_MULTI_LEAVE');

  let subType = '';
  let noticeType = 'NORMAL';
  let urgentReason = String(payload.urgent_reason || '').trim();
  let status = 'RECORDED';
  let sickNoCertSeq = 0;

  if (leaveType === 'ลาพักร้อน') {
    if (durationMode === 'HOURS') {
      throw new Error('ลาพักร้อนไม่สามารถลาแบบรายชั่วโมงได้ครับ กรุณาเลือกเต็มวัน');
    }
    const minStr = getMinAdvanceWorkingDate(today, 3);
    if (startDate < minStr) {
      throw new Error('ลาพักร้อนต้องยื่นล่วงหน้าอย่างน้อย 3 วัน (เลือกวันทำงานได้ตั้งแต่ ' + minStr + ' เป็นต้นไป) ครับ');
    }
    status = 'PENDING';
    noticeType = 'ADVANCE';
  } else if (leaveType === 'ลาอบรม') {
    const minStr = getMinAdvanceWorkingDate(today, 3);
    if (startDate < minStr) {
      throw new Error('ลาอบรมต้องยื่นล่วงหน้าอย่างน้อย 3 วัน (เลือกวันทำงานได้ตั้งแต่ ' + minStr + ' เป็นต้นไป) ครับ');
    }
    if (!fileId) {
      throw new Error('การลาอบรมต้องแนบรูปเอกสารทางการประกอบการลาด้วยครับ');
    }
    status = 'RECORDED';
    noticeType = 'ADVANCE';
  } else if (leaveType === 'ลากิจ') {
    status = 'RECORDED';
    const settings = repoGetSettings();
    const workStart = settings.WORK_START_TIME || '08:00';
    const shiftStartMs = new Date(startDate + 'T' + workStart + ':00+07:00').getTime();
    const hoursAhead = (shiftStartMs - Date.now()) / 3600000;
    const minAdvHrs = repoGetSettingNum('PERSONAL_ADVANCE_HOURS', 8);
    if (hoursAhead >= minAdvHrs) {
      noticeType = 'ADVANCE';
    } else {
      noticeType = hoursAhead >= 0 ? 'URGENT' : 'LATE';
      if (!urgentReason) urgentReason = 'แจ้งล่วงหน้าน้อยกว่า ' + minAdvHrs + ' ชม.';
      flags.push('LATE_NOTICE');
      flags.push('PERSONAL_UNDER_8H_UNPAID');
    }
    if (quotas.personalUsedYear + days > quotas.personalLimit) {
      flags.push('PERSONAL_LIMIT_EXCEEDED');
    }
  } else if (leaveType === 'ลาป่วย') {
    subType = fileId ? 'SICK_WITH_CERT' : 'SICK_NO_CERT';
    const sickReasonType = String(payload.sick_reason_type || 'SUDDEN').toUpperCase();
    if (sickReasonType === 'APPOINTMENT') {
      if (diffDays < 0) {
        throw new Error('ลาป่วยกรณีนัดแพทย์ไม่สามารถเลือกวันย้อนหลังได้ครับ');
      }
      noticeType = diffDays > 0 ? 'APPOINTMENT_ADVANCE' : 'APPOINTMENT_SAME_DAY';
      if (diffDays === 0) flags.push('LATE_NOTICE');
    } else {
      if (diffDays < -7) {
        throw new Error('สามารถลาป่วยย้อนหลังได้ไม่เกิน 7 วันครับ');
      }
      noticeType = diffDays >= 0 ? 'SUDDEN' : 'LATE';
      if (diffDays < 0) flags.push('LATE_NOTICE');
    }
    if (quotas.sickUsedYear + days > quotas.sickLimit) {
      flags.push('SICK_LIMIT_EXCEEDED');
    }
    if (subType === 'SICK_NO_CERT') {
      sickNoCertSeq = quotas.sickNoCertCountMonth + 1;
      if (sickNoCertSeq > 1 || (quotas.sickNoCertUsedMonth + days > quotas.sickNoCertMonthlyLimit)) {
        status = 'WAITING_MEDICAL_CERT';
        flags.push('WAITING_MEDICAL_CERT');
      } else {
        status = 'RECORDED';
      }
    } else {
      status = 'RECORDED';
    }
  } else {
    status = 'RECORDED';
  }

  // ตรวจจับการลาต่อเนื่อง >= 3 วันทำงาน (รวมทุกประเภทลา)
  const consec = checkConsecutiveLeaves(emp.employee_id, startDate, endDate, allLeaves, {
    leave_type: leaveType, sub_type: subType, start_date: startDate, end_date: endDate
  });
  if (consec.isAlert) {
    flags.push('CONSECUTIVE_LEAVE_3PLUS');
  }

  const record = {
    request_id: generateId('LV'),
    employee_id: emp.employee_id,
    name: emp.name,
    leave_type: leaveType,
    sub_type: subType,
    start_date: startDate,
    end_date: endDate,
    duration_mode: durationMode === 'HOURS' ? 'HOURS' : 'FULL_DAY',
    hours: hours,
    days: days,
    reason: reason,
    notice_type: noticeType,
    urgent_reason: urgentReason,
    attachment_file_id: fileId,
    status: status,
    flags: flags.join(','),
    approver_id: '',
    approved_at: '',
    reject_reason: '',
    submitted_at: nowStr(),
    period_id: periodId
  };

  repoAppendRow(SHEETS.LEAVE, record);
  repoAppendAuditLog(emp.employee_id, 'CREATE_LEAVE', SHEETS.LEAVE, record.request_id, null, record, 'พนักงานยื่นใบลาผ่าน LINE');

  const updatedQuotas = getLeaveQuotas(emp.employee_id, startDate, allLeaves.concat([record]));
  notifyApproverNewLeave(record, {
    sickNoCertSeq: sickNoCertSeq,
    quotas: updatedQuotas,
    consecutiveAlert: consec.summaryText
  });

  return record;
}

function uploadMedicalCertForLeave(emp, requestId, base64Data, mimeType) {
  const { rows } = repoReadAll(SHEETS.LEAVE);
  const target = rows.find(r => r.request_id === requestId && String(r.employee_id) === String(emp.employee_id));
  if (!target) throw new Error('ไม่พบใบลาที่ระบุครับ');
  if (target.leave_type !== 'ลาป่วย') throw new Error('สามารถแนบใบรับรองแพทย์ได้เฉพาะใบลาป่วยครับ');

  // ตรวจสอบเส้นตายวันที่ 28 ของเดือนนั้น
  const deadline = getMedCertDeadline(target.start_date);
  if (todayStr() > deadline) {
    throw new Error('เลยกำหนดส่งใบรับรองแพทย์แล้ว (ต้องส่งภายในวันที่ ' + deadline + ') ระบบจึงไม่สามารถอัปเดตและไม่นับชั่วโมงทำงานของวันดังกล่าวได้ครับ');
  }

  repoAssertPeriodEditable(target.start_date);
  if (!base64Data) throw new Error('กรุณาเลือกรูปใบรับรองแพทย์ก่อนส่งครับ');

  const fname = 'medcert_' + emp.employee_id + '_' + target.start_date + '_' + Date.now() + '.jpg';
  const fileId = saveAttachmentToDrive(base64Data, fname, mimeType || 'image/jpeg', String(target.start_date).slice(0, 7));

  const remainFlags = String(target.flags || '')
    .split(',').map(f => f.trim()).filter(f => f && f !== 'WAITING_MEDICAL_CERT');

  const updates = {
    attachment_file_id: fileId,
    sub_type: 'SICK_WITH_CERT',
    status: target.status === 'WAITING_MEDICAL_CERT' ? 'RECORDED' : target.status,
    flags: remainFlags.join(',')
  };

  repoUpdateRow(SHEETS.LEAVE, target._rowIndex, updates);
  repoAppendAuditLog(emp.employee_id, 'UPLOAD_MEDICAL_CERT', SHEETS.LEAVE, requestId,
    { status: target.status, sub_type: target.sub_type, flags: target.flags },
    updates, 'พนักงานแนบใบรับรองแพทย์เพิ่มเติม');

  const updated = Object.assign({}, target, updates);
  notifyApproverMedicalCertUploaded(updated);
  return updated;
}

function listMyLeaves(employeeId) {
  const { rows } = repoReadAll(SHEETS.LEAVE);
  return rows
    .filter(r => String(r.employee_id) === String(employeeId))
    .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)))
    .slice(0, 30);
}

function listPendingVacationLeaves() {
  const allRows = repoReadAll(SHEETS.LEAVE).rows;
  return allRows
    .filter(r => String(r.status).toUpperCase() === 'PENDING')
    .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))
    .map(r => enrichLeaveForApprover(r, allRows));
}

function listUnacknowledgedLeaves() {
  const allRows = repoReadAll(SHEETS.LEAVE).rows;
  return allRows
    .filter(r => ['RECORDED', 'WAITING_MEDICAL_CERT'].indexOf(String(r.status).toUpperCase()) !== -1 && !r.approved_at)
    .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)))
    .slice(0, 50)
    .map(r => enrichLeaveForApprover(r, allRows));
}

/**
 * แนบข้อมูลประวัติการป่วยของเดือนนั้น + ลำดับครั้งที่ไม่มีใบรับรองแพทย์ + Alert ลาติดกัน 3 วัน
 * เพื่อให้ฝั่งผู้อนุมัติเห็นภาพครบก่อนกดตัดสินใจ
 */
function enrichLeaveForApprover(rec, allRows) {
  const out = Object.assign({}, rec);
  const emp = repoFindEmployeeById(rec.employee_id);
  out.nickname = emp ? String(emp.nickname || '').trim() : '';
  const consec = checkConsecutiveLeaves(rec.employee_id, rec.start_date, rec.end_date, allRows, null);
  out.consecutive_alert = consec.summaryText;

  const quotas = getLeaveQuotas(rec.employee_id, rec.start_date, allRows);
  if (rec.leave_type === 'ลาพักร้อน') {
    out.vacation_info = {
      usedDays: quotas.vacationUsedYear,
      remainingDays: quotas.vacationRemaining,
      limitDays: quotas.vacationLimit
    };
  }
  if (rec.leave_type === 'ลากิจ') {
    const fl = String(rec.flags || '');
    const reasons = [];
    if (fl.indexOf('PERSONAL_UNDER_8H_UNPAID') !== -1) reasons.push('แจ้งล่วงหน้าน้อยกว่า 8 ชม.');
    if (fl.indexOf('PERSONAL_LIMIT_EXCEEDED') !== -1) reasons.push('เกินโควตา ' + quotas.personalLimit + ' วัน/ปี');
    if (reasons.length) {
      out.personal_warning = 'ไม่ผ่านเกณฑ์ลากิจ (' + reasons.join(' และ ') + ') — ถึงกดรับทราบ ระบบก็จะหักเป็นวันขาดงานอัตโนมัติ';
    }
  }
  if (rec.leave_type === 'ลาป่วย') {
    const ym = String(rec.start_date || '').slice(0, 7);
    // หาลำดับครั้งที่เท่าไหร่ของเดือน (สำหรับลาป่วยไม่มีใบรับรองแพทย์ เรียงตามเวลาที่ยื่น)
    let noCertSeq = 0;
    if (String(rec.sub_type) === 'SICK_NO_CERT') {
      const sameMonthNoCert = allRows
        .filter(r =>
          String(r.employee_id) === String(rec.employee_id) &&
          r.leave_type === 'ลาป่วย' &&
          String(r.sub_type) === 'SICK_NO_CERT' &&
          String(r.start_date).indexOf(ym) === 0 &&
          ['REJECTED', 'CANCELLED'].indexOf(String(r.status).toUpperCase()) === -1
        )
        .sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)));
      noCertSeq = sameMonthNoCert.findIndex(r => r.request_id === rec.request_id) + 1;
    }
    out.sick_info = {
      noCertSeq: noCertSeq,
      monthTotalCount: quotas.sickCountMonth,
      monthWithCertCount: quotas.sickWithCertCountMonth,
      monthNoCertCount: quotas.sickNoCertCountMonth,
      yearUsedDays: quotas.sickUsedYear,
      yearRemainingDays: quotas.sickRemainingYear,
      yearLimit: quotas.sickLimit
    };
  }
  return out;
}

function decideVacationLeave(requestId, isApproved, actorId, rejectReason) {
  const { rows } = repoReadAll(SHEETS.LEAVE);
  const target = rows.find(r => r.request_id === requestId);
  if (!target) throw new Error('ไม่พบใบลาที่ระบุครับ');
  if (String(target.status).toUpperCase() !== 'PENDING') {
    throw new Error('ใบลานี้มีการดำเนินการไปแล้วครับ');
  }

  repoAssertPeriodEditable(target.start_date);

  const updates = {
    status: isApproved ? 'APPROVED' : 'REJECTED',
    approver_id: actorId,
    approved_at: nowStr(),
    reject_reason: isApproved ? '' : String(rejectReason || '').trim()
  };

  repoUpdateRow(SHEETS.LEAVE, target._rowIndex, updates);
  repoAppendAuditLog(actorId, isApproved ? 'APPROVE_LEAVE' : 'REJECT_LEAVE', SHEETS.LEAVE, requestId,
    { status: target.status }, updates, updates.reject_reason);

  notifyEmployeeDecision(target.employee_id, target.leave_type, target.start_date, isApproved, updates.reject_reason);
  safeRecomputeEmployeeDates(target.employee_id, target.start_date, target.end_date);
  return Object.assign({}, target, updates);
}

/**
 * ผู้อนุมัติตัดสินใจใบลาป่วย (2 ปุ่มชัดเจน):
 * - allowBenefit = true  -> รับทราบการลา และ อนุมัติใช้สิทธิ์ได้ (ACKNOWLEDGED_PAID)
 * - allowBenefit = false -> รับทราบการลา และ ไม่อนุมัติการใช้สิทธิ์ (ACKNOWLEDGED_UNPAID)
 */
function decideSickLeaveBenefit(requestId, allowBenefit, actorId, note) {
  const { rows } = repoReadAll(SHEETS.LEAVE);
  const target = rows.find(r => r.request_id === requestId);
  if (!target) throw new Error('ไม่พบใบลาป่วยที่ระบุครับ');
  if (target.leave_type !== 'ลาป่วย') throw new Error('ฟังก์ชันนี้ใช้สำหรับใบลาป่วยเท่านั้นครับ');

  repoAssertPeriodEditable(target.start_date);

  const newStatus = allowBenefit ? 'ACKNOWLEDGED_PAID' : 'ACKNOWLEDGED_UNPAID';
  const updates = {
    status: newStatus,
    approver_id: actorId,
    approved_at: nowStr(),
    reject_reason: allowBenefit ? '' : String(note || 'ไม่อนุมัติการใช้สิทธิ์ลาป่วยแบบได้รับค่าจ้าง').trim()
  };

  repoUpdateRow(SHEETS.LEAVE, target._rowIndex, updates);
  repoAppendAuditLog(actorId, allowBenefit ? 'SICK_ACK_PAID' : 'SICK_ACK_UNPAID', SHEETS.LEAVE, requestId,
    { status: target.status }, updates, updates.reject_reason);

  notifyEmployeeSickDecision(target.employee_id, target.start_date, allowBenefit, updates.reject_reason);
  safeRecomputeEmployeeDates(target.employee_id, target.start_date, target.end_date);
  return Object.assign({}, target, updates);
}

function acknowledgeLeave(requestId, actorId) {
  const { rows } = repoReadAll(SHEETS.LEAVE);
  const target = rows.find(r => r.request_id === requestId);
  if (!target) throw new Error('ไม่พบใบลาที่ระบุครับ');

  const updates = {
    approver_id: actorId,
    approved_at: nowStr()
  };
  if (String(target.status).toUpperCase() === 'RECORDED') {
    updates.status = 'ACKNOWLEDGED';
  }

  repoUpdateRow(SHEETS.LEAVE, target._rowIndex, updates);
  repoAppendAuditLog(actorId, 'ACKNOWLEDGE_LEAVE', SHEETS.LEAVE, requestId,
    { status: target.status }, updates, 'รับทราบใบลา');

  notifyEmployeeAcknowledged(target.employee_id, target.leave_type, target.start_date);
  safeRecomputeEmployeeDates(target.employee_id, target.start_date, target.end_date);
  return Object.assign({}, target, updates);
}

/**
 * ยกเลิกใบลา (รองรับทั้งแอดมินยกเลิกหลังอนุมัติ/รับทราบ และพนักงานยกเลิกเองกรณีรออนุมัติหรือวันล่วงหน้า)
 * คืนสิทธิ์วันลาให้อัตโนมัติ (เพราะ getLeaveQuotas ข้าม CANCELLED) และคำนวณ Attendance_Daily วันนั้นใหม่ทันที
 */
function cancelLeaveRequest(requestId, actorId, reason, isAdmin) {
  const { rows } = repoReadAll(SHEETS.LEAVE);
  const target = rows.find(r => r.request_id === requestId);
  if (!target) throw new Error('ไม่พบใบลาที่ระบุครับ');

  const st = String(target.status || '').toUpperCase();
  if (st === 'CANCELLED') throw new Error('ใบลานี้ถูกยกเลิกไปแล้วครับ');
  if (st === 'REJECTED') throw new Error('ใบลานี้ไม่ได้รับการอนุมัติอยู่แล้วครับ');

  repoAssertPeriodEditable(target.start_date);
  if (target.end_date && String(target.end_date).slice(0, 7) !== String(target.start_date).slice(0, 7)) {
    repoAssertPeriodEditable(target.end_date);
  }

  if (!isAdmin) {
    if (String(target.employee_id) !== String(actorId)) {
      throw new Error('คุณไม่มีสิทธิ์ยกเลิกใบลาของผู้อื่นครับ');
    }
    if (st !== 'PENDING' && String(target.start_date) <= todayStr()) {
      throw new Error('ถึงวันลาแล้ว ไม่สามารถยกเลิกเองได้ กรุณาแจ้งหัวหน้างานเพื่อยกเลิกครับ');
    }
  }

  const cancelReason = String(reason || '').trim() || (isAdmin ? 'ยกเลิกโดยผู้ดูแลระบบ' : 'พนักงานยกเลิกเอง');
  const updates = {
    status: 'CANCELLED',
    reject_reason: cancelReason,
    approver_id: isAdmin ? actorId : (target.approver_id || ''),
    approved_at: nowStr()
  };

  repoUpdateRow(SHEETS.LEAVE, target._rowIndex, updates);
  repoAppendAuditLog(actorId, 'CANCEL_LEAVE', SHEETS.LEAVE, requestId,
    { status: target.status, leave_type: target.leave_type, days: target.days },
    updates, cancelReason);

  const dateText = target.end_date && target.end_date !== target.start_date
    ? (target.start_date + ' ถึง ' + target.end_date)
    : target.start_date;
  if (isAdmin) {
    notifyEmployeeCancelled(target.employee_id, target.leave_type, dateText, cancelReason);
  } else {
    notifyApproverCancelled(target.employee_id, target.name, target.leave_type, dateText, cancelReason);
  }

  safeRecomputeEmployeeDates(target.employee_id, target.start_date, target.end_date || target.start_date);
  return Object.assign({}, target, updates);
}

function listMonthProcessedLeaves(yearMonth) {
  const { rows } = repoReadAll(SHEETS.LEAVE);
  return rows
    .filter(r => {
      const sd = String(r.start_date || '');
      const ed = String(r.end_date || sd);
      const inMonth = sd.indexOf(yearMonth) === 0 || ed.indexOf(yearMonth) === 0;
      if (!inMonth) return false;
      const st = String(r.status || '').toUpperCase();
      // แสดงใบลาที่ดำเนินการแล้ว (รวมถึง RECORDED ที่รับทราบแล้ว, APPROVED, ACKNOWLEDGED*, CANCELLED, REJECTED)
      if (st === 'PENDING') return false;
      if ((st === 'RECORDED' || st === 'WAITING_MEDICAL_CERT') && !r.approved_at) return false;
      return true;
    })
    .sort((a, b) => String(b.start_date).localeCompare(String(a.start_date)));
}

/**
 * แอดมินเพิ่มใบลา / ลาย้อนหลังให้พนักงานโดยตรงจาก Dashboard (อนุมัติชั่วโมงทำงาน/ให้สิทธิ์ทันที)
 */
function createLeaveByAdmin(payload, actor) {
  const empId = String(payload.employee_id || '').trim();
  const emp = repoFindEmployeeById(empId);
  if (!emp) throw new Error('ไม่พบข้อมูลพนักงานครับ');

  const leaveType = String(payload.leave_type || '').trim();
  if (LEAVE_TYPES.indexOf(leaveType) === -1) throw new Error('ประเภทการลาไม่ถูกต้องครับ');

  const startDate = String(payload.start_date || '').trim();
  const endDate = String(payload.end_date || startDate).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    throw new Error('รูปแบบวันที่ไม่ถูกต้องครับ');
  }
  if (endDate < startDate) throw new Error('วันที่สิ้นสุดต้องไม่น้อยกว่าวันที่เริ่มต้นครับ');
  const periodId = repoAssertPeriodEditable(startDate);

  const durationMode = String(payload.duration_mode || 'FULL_DAY').toUpperCase() === 'HOURS' ? 'HOURS' : 'FULL_DAY';
  const workHrsDay = Number(repoGetSettings().WORK_HOURS_PER_DAY || 8);
  const holidaySet = repoGetHolidaySet();

  let hours = 0, days = 0;
  if (durationMode === 'HOURS') {
    if (startDate !== endDate) throw new Error('การลารายชั่วโมงต้องเป็นวันเดียวกันครับ');
    hours = Math.max(0.5, Math.min(workHrsDay, Number(payload.hours || 4)));
    days = Number((hours / workHrsDay).toFixed(2));
  } else {
    days = countWorkingDays(startDate, endDate, holidaySet);
    if (days <= 0) throw new Error('ช่วงวันที่เลือกตรงกับวันหยุดทั้งหมด ไม่มีวันทำงานครับ');
    hours = days * workHrsDay;
  }

  const grantBenefit = payload.grant_benefit !== false;
  let status = 'ACKNOWLEDGED';
  let subType = '';
  if (leaveType === 'ลาพักร้อน') {
    status = grantBenefit ? 'APPROVED' : 'REJECTED';
  } else if (leaveType === 'ลาป่วย') {
    status = grantBenefit ? 'ACKNOWLEDGED_PAID' : 'ACKNOWLEDGED_UNPAID';
    subType = 'SICK_WITH_CERT';
  } else if (leaveType === 'ลากิจ') {
    status = grantBenefit ? 'ACKNOWLEDGED' : 'ACKNOWLEDGED_UNPAID';
  }

  const reason = String(payload.reason || '').trim() || 'แอดมินบันทึกใบลาย้อนหลัง';
  const record = {
    request_id: generateId('LV'),
    employee_id: emp.employee_id,
    name: emp.name,
    leave_type: leaveType,
    sub_type: subType,
    start_date: startDate,
    end_date: endDate,
    duration_mode: durationMode,
    hours: hours,
    days: days,
    reason: reason,
    notice_type: 'ADMIN_BACKDATED',
    urgent_reason: '',
    attachment_file_id: '',
    status: status,
    flags: '',
    approver_id: actor || 'ADMIN',
    approved_at: nowStr(),
    reject_reason: '',
    submitted_at: nowStr(),
    period_id: periodId
  };

  repoAppendRow(SHEETS.LEAVE, record);
  repoAppendAuditLog(actor || 'ADMIN', 'ADMIN_CREATE_LEAVE', SHEETS.LEAVE, record.request_id, null, record, 'แอดมินเพิ่มใบลาย้อนหลังจาก Dashboard');
  safeRecomputeEmployeeDates(emp.employee_id, startDate, endDate);
  return record;
}

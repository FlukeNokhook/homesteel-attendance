/**
 * ReportService.gs
 * - แจ้งลืมสแกนนิ้ว (Missed_Scan) และดูเวลาเข้า-ออกของพนักงาน
 * - นำเข้าเวลาสแกนนิ้วแบบ Manual (เฟส 1) และรับข้อมูลจาก Gateway (เฟส 2) ลง Attendance_Raw_YYYY
 * - คำนวณสรุปรายวัน (Attendance_Daily) + ปรับแก้เวลาพร้อม Audit_Log (ไม่แก้ Raw)
 * - รวบรวม Exception List ครบทุกเงื่อนไข
 * - Export CSV ชีต Time Clock (15 คอลัมน์) + สรุปวันลา/โอทีรายคน
 * - จัดการสถานะงวดเงินเดือน (open / review / locked + unlock พร้อม Audit_Log)
 */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function minutesToHhMm(mins) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  return Math.floor(m / 60) + ':' + pad2(m % 60);
}

function hoursToHhMm(hrs) {
  return minutesToHhMm(Math.round((Number(hrs) || 0) * 60));
}

function normalizeScanTime(input) {
  const s = String(input || '').trim().replace(/\s+/g, ' ');
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) return m[1] + '-' + pad2(m[2]) + '-' + pad2(m[3]) + ' ' + pad2(m[4]) + ':' + m[5] + ':' + (m[6] || '00');
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    let y = parseInt(m[3], 10);
    if (y > 2400) y -= 543;
    return y + '-' + pad2(m[2]) + '-' + pad2(m[1]) + ' ' + pad2(m[4]) + ':' + m[5] + ':' + (m[6] || '00');
  }
  return '';
}

/* ================= Missed Scan & Employee Attendance ================= */

function submitMissedScan(emp, payload) {
  const workDate = String(payload.work_date || '').trim();
  const scanType = String(payload.scan_type || 'IN').toUpperCase();
  const approxTime = String(payload.approx_time || '').trim();
  const approxTimeOut = String(payload.approx_time_out || '').trim();
  const isOffsite = !!payload.is_offsite;
  let reason = String(payload.reason || '').trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) throw new Error('กรุณาระบุวันที่ให้ถูกต้องครับ');
  if (['IN', 'OUT', 'BOTH'].indexOf(scanType) === -1) throw new Error('กรุณาเลือกประเภทการลืมสแกนครับ');
  if (!reason) throw new Error('รบกวนระบุเหตุผลสั้นๆ ด้วยนะครับ');

  repoAssertPeriodEditable(workDate);

  let storedTime = approxTime;
  if (scanType === 'BOTH') {
    storedTime = (approxTime || '08:00') + '-' + (approxTimeOut || '17:00');
  } else if (!storedTime) {
    storedTime = scanType === 'OUT' ? '17:00' : '08:00';
  }
  if (isOffsite && reason.indexOf('[นอกสถานที่]') === -1) {
    reason = '[นอกสถานที่] ' + reason;
  }

  const rec = {
    report_id: generateId('MS'),
    employee_id: emp.employee_id,
    name: emp.name,
    work_date: workDate,
    scan_type: scanType,
    approx_time: storedTime,
    reason: reason,
    status: 'OPEN',
    resolved_by: '',
    resolved_at: '',
    submitted_at: nowStr()
  };

  repoAppendRow(SHEETS.MISSED_SCAN, rec);
  repoAppendAuditLog(emp.employee_id, 'REPORT_MISSED_SCAN', SHEETS.MISSED_SCAN, rec.report_id, null, rec, 'พนักงานแจ้งลืมสแกนนิ้วผ่าน LINE');
  notifyApproverMissedScan(rec);
  return rec;
}

function listOpenMissedScans() {
  const missed = repoReadAll(SHEETS.MISSED_SCAN).rows.filter(m => String(m.status || '').toUpperCase() === 'OPEN');
  if (!missed.length) return [];
  const empById = {};
  repoGetEmployees().forEach(e => { empById[String(e.employee_id)] = e; });
  const dailyMap = {};
  repoReadAll(SHEETS.ATTENDANCE_DAILY).rows.forEach(r => {
    dailyMap[String(r.employee_id) + '|' + String(r.work_date)] = r;
  });

  return missed
    .map(m => {
      const emp = empById[String(m.employee_id)] || {};
      const day = dailyMap[String(m.employee_id) + '|' + String(m.work_date)] || {};
      const reasonStr = String(m.reason || '');
      const isOffsite = reasonStr.indexOf('[นอกสถานที่]') !== -1 || reasonStr.indexOf('นอกสถานที่') !== -1 || reasonStr.indexOf('ต่างจังหวัด') !== -1;
      const cleanReason = reasonStr.replace(/\[นอกสถานที่\]\s*/g, '').trim();
      const rawApprox = String(m.approx_time || '').trim();
      let reqIn = '', reqOut = '';
      if (String(m.scan_type).toUpperCase() === 'BOTH') {
        const parts = rawApprox.split('-');
        reqIn = (parts[0] || '08:00').trim();
        reqOut = (parts[1] || '17:00').trim();
      } else if (String(m.scan_type).toUpperCase() === 'OUT') {
        reqIn = String(day.first_in || '');
        reqOut = rawApprox || '17:00';
      } else {
        reqIn = rawApprox || '08:00';
        reqOut = String(day.last_out || '');
      }
      return {
        report_id: m.report_id,
        employee_id: m.employee_id,
        code: emp.code || m.employee_id,
        name: emp.name || m.name,
        nickname: emp.nickname || '',
        work_date: m.work_date,
        scan_type: String(m.scan_type || 'IN').toUpperCase(),
        approx_time: rawApprox,
        reason: cleanReason,
        is_offsite: isOffsite,
        current_in: String(day.first_in || ''),
        current_out: String(day.last_out || ''),
        proposed_in: reqIn,
        proposed_out: reqOut,
        submitted_at: m.submitted_at || ''
      };
    })
    .sort((a, b) => String(b.work_date).localeCompare(String(a.work_date)));
}

function approveMissedScanRequest(reportId, actor, overrideIn, overrideOut, isOffsiteFlag) {
  const { rows } = repoReadAll(SHEETS.MISSED_SCAN);
  const target = rows.find(r => String(r.report_id) === String(reportId));
  if (!target) throw new Error('ไม่พบรายการแจ้งลืมสแกนที่ระบุครับ');
  if (String(target.status || '').toUpperCase() !== 'OPEN') {
    throw new Error('รายการนี้ถูกดำเนินการไปแล้วครับ');
  }

  const day = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows.find(r =>
    String(r.employee_id) === String(target.employee_id) && String(r.work_date) === String(target.work_date));

  const scanType = String(target.scan_type || 'IN').toUpperCase();
  const rawApprox = String(target.approx_time || '').trim();
  let newIn = String(overrideIn || '').trim();
  let newOut = String(overrideOut || '').trim();
  if (!newIn && !newOut) {
    if (scanType === 'BOTH') {
      const parts = rawApprox.split('-');
      newIn = (parts[0] || '08:00').trim();
      newOut = (parts[1] || '17:00').trim();
    } else if (scanType === 'OUT') {
      newIn = day ? String(day.first_in || '') : '';
      newOut = rawApprox || '17:00';
    } else {
      newIn = rawApprox || '08:00';
      newOut = day ? String(day.last_out || '') : '';
    }
  }

  const reasonStr = String(target.reason || '');
  const isOffsite = isOffsiteFlag !== undefined && isOffsiteFlag !== null
    ? !!isOffsiteFlag
    : (reasonStr.indexOf('[นอกสถานที่]') !== -1 || reasonStr.indexOf('นอกสถานที่') !== -1 || reasonStr.indexOf('ต่างจังหวัด') !== -1);
  const cleanReason = reasonStr.replace(/\[นอกสถานที่\]\s*/g, '').trim();
  const adminNote = (isOffsite ? '[นอกสถานที่] ' : '') + 'ไม่ได้สแกน: ' + (cleanReason || (scanType === 'OUT' ? 'ไม่ได้สแกนออก' : 'ไม่ได้สแกนเข้า'));

  // แก้เวลาใน Attendance_Daily อัตโนมัติ (ซึ่งจะคำนวณชั่วโมงใหม่ + ปิดสถานะ Missed_Scan เป็น RESOLVED + บันทึก Audit Log ครบ)
  adminCorrectDaily(target.work_date, target.employee_id, newIn, newOut, adminNote, 'อนุมัติแจ้งไม่ได้สแกน (' + reportId + ')', actor || 'ADMIN');

  try {
    const scanLabel = scanType === 'IN' ? 'แจ้งไม่ได้สแกนเข้า' : scanType === 'OUT' ? 'แจ้งไม่ได้สแกนออก' : 'แจ้งไม่ได้สแกนเข้า-ออก';
    notifyEmployeeDecision(target.employee_id, scanLabel + ' (' + (newIn || '-') + '–' + (newOut || '-') + ')', formatThaiFullDate(target.work_date), true, '');
  } catch (_) {}

  return { ok: true, report_id: reportId, first_in: newIn, last_out: newOut };
}

function rejectMissedScanRequest(reportId, actor, rejectReason) {
  const { rows } = repoReadAll(SHEETS.MISSED_SCAN);
  const target = rows.find(r => String(r.report_id) === String(reportId));
  if (!target) throw new Error('ไม่พบรายการแจ้งลืมสแกนที่ระบุครับ');
  if (String(target.status || '').toUpperCase() !== 'OPEN') {
    throw new Error('รายการนี้ถูกดำเนินการไปแล้วครับ');
  }

  repoUpdateRow(SHEETS.MISSED_SCAN, target._rowIndex, {
    status: 'REJECTED',
    resolved_by: actor || 'ADMIN',
    resolved_at: nowStr()
  });
  repoAppendAuditLog(actor || 'ADMIN', 'REJECT_MISSED_SCAN', SHEETS.MISSED_SCAN, reportId,
    { status: target.status }, { status: 'REJECTED', reject_reason: rejectReason || '' }, 'ไม่อนุมัติคำขอแจ้งลืมสแกน');

  try {
    notifyEmployeeDecision(target.employee_id, 'แจ้งลืมสแกนนิ้ว', formatThaiFullDate(target.work_date), false, rejectReason || '');
  } catch (_) {}

  return { ok: true, report_id: reportId };
}

function listMyAttendance(employeeId, yearMonth) {
  const ym = yearMonth || Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM');
  const { rows } = repoReadAll(SHEETS.ATTENDANCE_DAILY);
  const { rows: missed } = repoReadAll(SHEETS.MISSED_SCAN);
  return {
    yearMonth: ym,
    daily: rows
      .filter(r => String(r.employee_id) === String(employeeId) && String(r.work_date).indexOf(ym) === 0)
      .sort((a, b) => String(b.work_date).localeCompare(String(a.work_date))),
    missedScans: missed
      .filter(m => String(m.employee_id) === String(employeeId))
      .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)))
      .slice(0, 15)
  };
}

/* ================= Raw Attendance Ingest (Manual Phase 1 + Gateway Phase 2) ================= */

function ingestRawScans(rowsInput, source, actor) {
  if (!Array.isArray(rowsInput) || rowsInput.length === 0) {
    throw new Error('ไม่พบข้อมูลสำหรับนำเข้าครับ');
  }

  const empRows = repoGetEmployees();
  const byYear = {};
  const invalidLines = [];
  const unknownIds = new Set();
  const affectedMonths = new Set();
  const receivedAt = nowStr();

  rowsInput.forEach((item, idx) => {
    const idOrFp = String(item.id || item.employee_id || item.fingerprint_id || '').trim();
    const ts = normalizeScanTime(item.timestamp || item.scan_time);
    if (!idOrFp || !ts) {
      invalidLines.push(idx + 1);
      return;
    }
    const emp = empRows.find(e => String(e.fingerprint_id) === idOrFp) ||
                empRows.find(e => String(e.employee_id) === idOrFp) ||
                empRows.find(e => String(e.code) === idOrFp);
    if (!emp) unknownIds.add(idOrFp);

    const empId = emp ? String(emp.employee_id) : idOrFp;
    const fpId = emp ? String(emp.fingerprint_id || emp.employee_id) : idOrFp;
    const deviceId = String(item.device_id || (source === 'MANUAL_IMPORT' ? 'MANUAL' : 'K50'));
    const txKey = item.transaction_key || (deviceId + '|' + fpId + '|' + ts.replace(/[-:\s]/g, ''));
    const year = ts.slice(0, 4);

    (byYear[year] = byYear[year] || []).push({
      transaction_key: txKey,
      device_id: deviceId,
      fingerprint_id: fpId,
      employee_id: empId,
      timestamp: ts,
      source: source,
      received_at: receivedAt
    });
    affectedMonths.add(ts.slice(0, 7));
  });

  let inserted = 0;
  let skipped = 0;

  Object.keys(byYear).forEach(year => {
    const existing = repoReadRawByYear(year).rows;
    const existingKeys = new Set(existing.map(r => String(r.transaction_key)));
    const fresh = [];
    byYear[year].forEach(r => {
      if (existingKeys.has(r.transaction_key)) {
        skipped++;
      } else {
        existingKeys.add(r.transaction_key);
        fresh.push(r);
      }
    });
    if (fresh.length) {
      repoAppendRawBulk(year, fresh);
      inserted += fresh.length;
    }
  });

  if (source === 'MANUAL_IMPORT') {
    repoAppendAuditLog(actor || 'admin', 'MANUAL_IMPORT_RAW', 'Attendance_Raw', 'BATCH_' + Date.now(),
      null, { inserted: inserted, skipped: skipped }, 'นำเข้าเวลาสแกนนิ้วแบบ Manual');
  }

  const recomputeErrors = [];
  affectedMonths.forEach(ym => {
    try {
      recomputeDailyForMonth(ym);
    } catch (e) {
      recomputeErrors.push(e.message);
    }
  });

  return {
    inserted: inserted,
    skipped: skipped,
    invalidLines: invalidLines.slice(0, 20),
    unknownIds: Array.from(unknownIds).slice(0, 20),
    recomputeErrors: recomputeErrors
  };
}

/* ================= Daily Calculation & Admin Corrections ================= */

function isEffectiveLeave(l) {
  const st = String(l.status).toUpperCase();
  const flags = String(l.flags || '');
  if (l.leave_type === 'ลาพักร้อน') return st === 'APPROVED';
  if (st === 'REJECTED' || st === 'CANCELLED' || st === 'ACKNOWLEDGED_UNPAID') return false;
  // ลากิจที่แจ้งล่วงหน้าน้อยกว่า 8 ชม. หรือเกินโควตาประจำปี (3 วัน/ปี) -> ถือเป็นวันขาดงาน ไม่นับชั่วโมงทำงาน
  if (l.leave_type === 'ลากิจ' && (flags.indexOf('PERSONAL_UNDER_8H_UNPAID') !== -1 || flags.indexOf('PERSONAL_LIMIT_EXCEEDED') !== -1)) return false;
  // ลาป่วยไม่มีใบรับรองแพทย์ครั้งที่ 2+ ที่เลยกำหนดวันที่ 28 ของเดือนนั้นแล้ว -> ไม่นับชั่วโมงทำงาน
  if (st === 'WAITING_MEDICAL_CERT' && todayStr() > getMedCertDeadline(l.start_date)) return false;
  return true;
}

/**
 * ใบลาที่ไม่ได้สิทธิ์ (ลากิจ < 8 ชม., ลากิจเกินโควตา, ลาป่วยเลยกำหนดใบรับรองแพทย์, ACKNOWLEDGED_UNPAID)
 * -> นับชั่วโมงช่วงที่ลาเป็น "ขาดงาน" (absent_min) แทน "มาสาย"
 */
function isUnpaidLeave(l) {
  const st = String(l.status || '').toUpperCase();
  const flags = String(l.flags || '');
  if (st === 'REJECTED' || st === 'CANCELLED') return false;
  if (st === 'ACKNOWLEDGED_UNPAID') return true;
  if (l.leave_type === 'ลากิจ' && (flags.indexOf('PERSONAL_UNDER_8H_UNPAID') !== -1 || flags.indexOf('PERSONAL_LIMIT_EXCEEDED') !== -1)) return true;
  if (st === 'WAITING_MEDICAL_CERT' && todayStr() > getMedCertDeadline(l.start_date)) return true;
  return false;
}

/**
 * แยกเวลาสแกน 4 รอบ/วัน (เข้าเช้า / ออกเที่ยง / เข้าบ่าย / ออกเย็น) โดยพักเที่ยงคือ 12:00-13:00
 * หมายเหตุ: เตือนลืมสแกนรอบเที่ยงเฉพาะวันที่ทำงานเต็มวัน (เข้าก่อน 12:00 และออกหลัง 13:00) และไม่หัก 10 บ.
 */
function extractFourScans(rawScans, firstIn, lastOut, offDay, skipScan) {
  const scans = (rawScans || []).slice().sort()
    .filter((t, i, arr) => i === 0 || parseHmToMinutes(t) - parseHmToMinutes(arr[i - 1]) > 2);
  const inMin = firstIn ? parseHmToMinutes(firstIn) : null;
  const outMin = lastOut ? parseHmToMinutes(lastOut) : null;
  const workedAcrossLunch = !offDay && !skipScan && inMin !== null && outMin !== null && inMin < 12 * 60 && outMin > 13 * 60;

  let morningIn = '';
  let lunchOut = '';
  let lunchIn = '';
  let eveningOut = '';

  const morningScans = [];
  const middayScans = [];
  const eveningScans = [];
  scans.forEach(t => {
    const m = parseHmToMinutes(t);
    if (m < 11 * 60 + 30) morningScans.push(t);
    else if (m <= 13 * 60 + 30) middayScans.push(t);
    else eveningScans.push(t);
  });

  if (morningScans.length) morningIn = morningScans[0];
  if (eveningScans.length) eveningOut = eveningScans[eveningScans.length - 1];

  if (middayScans.length >= 2) {
    lunchOut = middayScans[0];
    lunchIn = middayScans[middayScans.length - 1];
  } else if (middayScans.length === 1) {
    const t = middayScans[0];
    const m = parseHmToMinutes(t);
    if (!morningIn && eveningOut) {
      // มาทำงานครึ่งบ่าย (เช่น 12:14 - 17:03) -> สแกนเที่ยงคือเข้าบ่าย
      lunchIn = t;
    } else if (morningIn && !eveningOut) {
      // เข้าเช้าแล้วมีสแกนช่วงเที่ยงครั้งเดียว (เช่น 07:55 - 12:05 หรือ 07:59 - 12:59)
      if (m <= 12 * 60 + 30) lunchOut = t;
      else lunchIn = t;
    } else {
      if (m <= 12 * 60 + 30) lunchOut = t;
      else lunchIn = t;
    }
  }

  // รองรับกรณีแอดมินแก้เวลาเอง (CORRECTED) หรือ skip_scan ที่ไม่มี rawScans
  if (firstIn && !morningIn && inMin !== null && inMin < 12 * 60) morningIn = firstIn;
  if (firstIn && !morningIn && !lunchIn && inMin !== null && inMin >= 12 * 60) lunchIn = firstIn;
  if (lastOut && !eveningOut && outMin !== null && outMin > 13 * 60 + 30) eveningOut = lastOut;
  if (lastOut && !eveningOut && !lunchOut && outMin !== null && outMin <= 13 * 60 + 30 && lastOut !== lunchIn && lastOut !== morningIn) lunchOut = lastOut;

  return {
    morning_in: morningIn,
    lunch_out: lunchOut,
    lunch_in: lunchIn,
    evening_out: eveningOut,
    worked_across_lunch: workedAcrossLunch,
    missing_lunch_out: workedAcrossLunch && !lunchOut,
    missing_lunch_in: workedAcrossLunch && !lunchIn
  };
}

function isTodayBeforeCutoff(dateStr) {
  if (String(dateStr || '').trim() !== todayStr()) return false;
  const nowHm = Utilities.formatDate(new Date(), TIMEZONE, 'HH:mm');
  return nowHm < '17:30';
}

function isSkipScanEmp(emp) {
  return !!(emp && String(emp.skip_scan || '').trim().toUpperCase() === 'TRUE');
}

function computeDayMetrics(emp, dateStr, scanIn, scanOut, dayScansCount, dayLeaves, dayOTs, offDay, isFuture, settings, existingNote, existingManualStatus, unpaidDayLeaves) {
  const shiftStart = parseHmToMinutes(settings.WORK_START_TIME || '08:00');
  const shiftEnd = parseHmToMinutes(settings.WORK_END_TIME || '17:00');
  const lunchMin = Number(settings.LUNCH_MINUTES || 60);
  const workHoursDay = Number(settings.WORK_HOURS_PER_DAY || 8);
  const workHoursMin = workHoursDay * 60;
  const graceMin = Number(settings.GRACE_LATE_MINUTES || 0);
  const shortWorkMin = Number(settings.SHORT_WORK_THRESHOLD_HOURS || 4) * 60;

  let trainingHours = 0;
  let nonTrainingLeaveHours = 0;
  if (!offDay) {
    dayLeaves.forEach(l => {
      const h = String(l.duration_mode) === 'FULL_DAY' ? workHoursDay : Number(l.hours || 0);
      if (String(l.leave_type || '') === 'ลาอบรม') trainingHours += h;
      else nonTrainingLeaveHours += h;
    });
  }
  let unpaidLeaveHours = 0;
  if (!offDay && unpaidDayLeaves && unpaidDayLeaves.length) {
    unpaidDayLeaves.forEach(l => {
      const h = String(l.duration_mode) === 'FULL_DAY' ? workHoursDay : Number(l.hours || 0);
      unpaidLeaveHours += h;
    });
  }
  trainingHours = Math.min(workHoursDay, trainingHours);
  nonTrainingLeaveHours = Math.min(workHoursDay, nonTrainingLeaveHours);
  unpaidLeaveHours = Math.min(workHoursDay, unpaidLeaveHours);
  const totalEffectiveLeaveHours = Math.min(workHoursDay, trainingHours + nonTrainingLeaveHours);
  const trainingMin = Math.round(trainingHours * 60);
  const totalEffectiveLeaveMin = Math.round(totalEffectiveLeaveHours * 60);
  const unpaidLeaveMin = Math.round(unpaidLeaveHours * 60);
  // ลาอบรม: นับรวมในชั่วโมงทำงานปกติ + นับในค่าคอม + ไม่ตัดเบี้ยขยัน (จึงไม่ใส่ซ้ำใน leave_hours)
  const leaveHours = nonTrainingLeaveHours;
  const leaveType = dayLeaves.map(l => l.leave_type).join(', ');
  const otApprovedHours = dayOTs.reduce((acc, o) => acc + Number(o.approved_hours || o.requested_hours || 0), 0);

  const isInProgressToday = isTodayBeforeCutoff(dateStr);
  const skipScan = isSkipScanEmp(emp);

  // พนักงานที่ตั้งค่า "ไม่ต้องสแกนนิ้ว" -> นับเวลาทำงาน 08:00-17:00 อัตโนมัติทุกวันทำงาน (ยกเว้นวันที่มีใบลาเต็มวันหรือแก้ไขเวลาเอง)
  if (skipScan && !offDay && !isFuture && !existingManualStatus && totalEffectiveLeaveHours < workHoursDay && !(scanIn && scanOut)) {
    scanIn = settings.WORK_START_TIME || '08:00';
    scanOut = settings.WORK_END_TIME || '17:00';
    dayScansCount = 2;
  }

  let workMin = 0, lateMin = 0, earlyMin = 0, absentMin = 0, otActualMin = 0, otPaidHours = 0;
  let missingScan = '';
  const flags = [];
  const hasPair = !!(scanIn && scanOut);

  if ((dayScansCount === 1 || (scanIn && !scanOut) || (!scanIn && scanOut)) && !isInProgressToday) {
    missingScan = !scanIn ? 'MISSING_IN' : 'MISSING_OUT';
    flags.push('ODD_SCAN');
  }

  // กรณีมีทั้งใบลาเต็มวันและมีสแกนนิ้วในวันเดียวกัน
  if (totalEffectiveLeaveHours >= workHoursDay && (scanIn || scanOut)) {
    flags.push('LEAVE_SCAN_CONFLICT');
  }

  if (hasPair) {
    const inMin = parseHmToMinutes(scanIn);
    const outMin = parseHmToMinutes(scanOut);
    if (!offDay) {
      if (inMin > shiftStart + graceMin) {
        const lateLunchOverlap = Math.max(0, Math.min(inMin, 13 * 60) - 12 * 60);
        lateMin = Math.max(0, (inMin - shiftStart) - lateLunchOverlap);
      }
      if (outMin < shiftEnd) {
        const earlyLunchOverlap = Math.max(0, 13 * 60 - Math.max(outMin, 12 * 60));
        earlyMin = Math.max(0, (shiftEnd - outMin) - earlyLunchOverlap);
      }
      let remain = totalEffectiveLeaveMin;
      const cutLate = Math.min(lateMin, remain); lateMin -= cutLate; remain -= cutLate;
      earlyMin = Math.max(0, earlyMin - remain);

      const rs = Math.max(inMin, shiftStart);
      const re = Math.min(outMin, shiftEnd);
      const workLunchOverlap = Math.max(0, Math.min(re, 13 * 60) - Math.max(rs, 12 * 60));
      const scanWorkMin = Math.max(0, (re - rs) - workLunchOverlap);
      workMin = Math.min(workHoursMin, scanWorkMin + trainingMin);

      // ใบลาที่ไม่ได้สิทธิ์ (เช่น ลากิจ < 8 ชม.) -> แปลงชั่วโมงที่ไม่ได้สิทธิ์เป็นขาดงาน (absentMin) และหักออกจากสาย/กลับก่อน
      if (unpaidLeaveMin > 0) {
        let uRem = unpaidLeaveMin;
        const cutLateU = Math.min(lateMin, uRem); lateMin -= cutLateU; uRem -= cutLateU;
        const cutEarlyU = Math.min(earlyMin, uRem); earlyMin -= cutEarlyU;
        const maxPossibleAbs = Math.max(0, workHoursMin - workMin - totalEffectiveLeaveMin);
        absentMin = Math.min(maxPossibleAbs, unpaidLeaveMin);
      }

      // ออกก่อนเวลา 17:00 โดยไม่มีใบลาครอบคลุม -> แจ้งเตือน EARLY_LEAVE และรวมเป็นขาดงาน (หักขาดงาน)
      if (earlyMin > 0) {
        const maxPossibleAbs = Math.max(0, workHoursMin - workMin - totalEffectiveLeaveMin);
        absentMin = Math.min(maxPossibleAbs, absentMin + earlyMin);
        flags.push('EARLY_LEAVE');
      }

      if (workMin < shortWorkMin && totalEffectiveLeaveMin === 0 && unpaidLeaveMin === 0 && earlyMin === 0) {
        flags.push('SHORT_WORK');
      }
    } else {
      const offLunchOverlap = Math.max(0, Math.min(outMin, 13 * 60) - Math.max(inMin, 12 * 60));
      workMin = Math.max(0, (outMin - inMin) - offLunchOverlap);
    }

    dayOTs.forEach(o => {
      const reqMin = Math.round(Number(o.approved_hours || o.requested_hours || 0) * 60);
      if (String(o.actual_start || '') === 'OFFSITE_OVERRIDE') {
        otActualMin += reqMin;
        otPaidHours += reqMin / 60;
        return;
      }
      const w = otWindow(o.approved_start || o.requested_start, o.approved_end || o.requested_end);
      if (!w) return;
      const overlap = Math.max(0, Math.min(outMin, w.end) - Math.max(inMin, w.start));
      const paidMin = Math.min(reqMin, overlap);
      otActualMin += overlap;
      otPaidHours += paidMin / 60;
      if (paidMin < reqMin) flags.push('OT_CAPPED');
    });
  } else {
    if (!offDay && trainingMin > 0) {
      workMin = trainingMin;
    }
    if (!offDay && !isFuture && !isInProgressToday && !scanIn && !scanOut) {
      absentMin = Math.max(0, workHoursMin - totalEffectiveLeaveMin);
    }
    dayOTs.forEach(o => {
      const reqMin = Math.round(Number(o.approved_hours || o.requested_hours || 0) * 60);
      if (String(o.actual_start || '') === 'OFFSITE_OVERRIDE') {
        otActualMin += reqMin;
        otPaidHours += reqMin / 60;
      } else if (!isFuture && !isInProgressToday) {
        flags.push('OT_NO_SCAN');
      }
    });
  }

  let status;
  if (existingManualStatus === 'CORRECTED') status = 'CORRECTED';
  else if (existingManualStatus === 'RESOLVED') status = 'RESOLVED';
  else if (isFuture && !offDay && !scanIn && !scanOut) status = 'UPCOMING';
  else if (isInProgressToday && !offDay && !hasPair) {
    if (scanIn || scanOut) status = 'WORKING';
    else status = totalEffectiveLeaveHours > 0 ? 'NORMAL' : 'PENDING_SCAN';
  } else if (flags.length) status = 'EXCEPTION';
  else if (absentMin > 0) status = 'ABSENT';
  else if (offDay && !scanIn) status = 'OFF';
  else status = 'NORMAL';

  return {
    work_date: dateStr,
    employee_id: String(emp.employee_id),
    code: String(emp.code || emp.employee_id),
    name: emp.name,
    first_in: scanIn,
    last_out: scanOut,
    work_minutes: workMin,
    late_min: lateMin,
    early_leave_min: earlyMin,
    absent_min: absentMin,
    leave_hours: round2(leaveHours),
    leave_type: leaveType,
    ot_approved_hours: round2(otApprovedHours),
    ot_actual_min: otActualMin,
    ot_paid_hours: round2(otPaidHours),
    missing_scan: missingScan,
    status: status,
    flags: Array.from(new Set(flags)).join(','),
    admin_note: existingNote || '',
    period_id: dateStr.slice(0, 7),
    updated_at: nowStr()
  };
}

function recomputeDailyForMonth(yearMonth) {
  if (!/^\d{4}-\d{2}$/.test(String(yearMonth))) throw new Error('รูปแบบเดือนไม่ถูกต้อง');
  const period = repoGetOrCreatePeriod(yearMonth + '-01');
  if (String(period.status).toLowerCase() === 'locked') {
    throw new Error('งวดเดือน ' + yearMonth + ' ล็อกแล้ว จึงไม่คำนวณทับข้อมูลเดิมครับ');
  }

  const settings = repoGetSettings();
  const employees = repoGetEmployees().filter(isActiveEmp);
  const year = yearMonth.slice(0, 4);
  const rawScans = repoReadRawByYear(year).rows;
  const allLeaveRows = repoReadAll(SHEETS.LEAVE).rows;
  const leaves = allLeaveRows.filter(isEffectiveLeave);
  const unpaidLeaves = allLeaveRows.filter(isUnpaidLeave);
  const ots = repoReadAll(SHEETS.OT).rows.filter(o => String(o.status).toUpperCase() === 'APPROVED' && String(o.ot_date).indexOf(yearMonth) === 0);
  const holidaySet = repoGetHolidaySet();
  const today = todayStr();

  // คงค่าที่ Admin เคยแก้เวลาไว้เอง (CORRECTED) หรือกดตรวจแล้ว (RESOLVED)
  const existingDaily = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows;
  const preservedMap = {};
  existingDaily.forEach(r => {
    const st = String(r.status);
    if (String(r.work_date).indexOf(yearMonth) === 0 && (st === 'CORRECTED' || st === 'RESOLVED')) {
      preservedMap[String(r.employee_id) + '|' + String(r.work_date)] = r;
    }
  });

  const scanIndex = {};
  rawScans.forEach(s => {
    const t = String(s.timestamp || '');
    if (t.indexOf(yearMonth) !== 0) return;
    const key = String(s.employee_id) + '|' + t.slice(0, 10);
    (scanIndex[key] = scanIndex[key] || []).push(t.slice(11, 16));
  });

  const p = yearMonth.split('-');
  const daysInMonth = new Date(parseInt(p[0], 10), parseInt(p[1], 10), 0).getDate();
  const headers = DB_SCHEMA.Attendance_Daily;
  const newRows = [];

  employees.forEach(emp => {
    const empId = String(emp.employee_id);
    const hireDate = String(emp.hire_date || '');

    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = yearMonth + '-' + pad2(d);
      if (hireDate && dateStr < hireDate) continue;
      const offDay = isOffDay(dateStr, holidaySet);
      const isFuture = dateStr > today;

      const dayScans = (scanIndex[empId + '|' + dateStr] || [])
        .sort()
        .filter((t, i, arr) => i === 0 || parseHmToMinutes(t) - parseHmToMinutes(arr[i - 1]) > 2);

      const prev = preservedMap[empId + '|' + dateStr];
      const keepManualTimes = prev && (String(prev.status) === 'CORRECTED' || (String(prev.status) === 'RESOLVED' && (prev.first_in || prev.last_out)));
      const scanIn = keepManualTimes ? String(prev.first_in || '') : (dayScans.length > 0 ? dayScans[0] : '');
      const scanOut = keepManualTimes ? String(prev.last_out || '') : (dayScans.length > 1 ? dayScans[dayScans.length - 1] : '');
      const scanCount = keepManualTimes ? ((scanIn ? 1 : 0) + (scanOut ? 1 : 0)) : dayScans.length;

      const dayLeaves = leaves.filter(l => String(l.employee_id) === empId && dateStr >= String(l.start_date) && dateStr <= String(l.end_date));
      const dayUnpaidLeaves = unpaidLeaves.filter(l => String(l.employee_id) === empId && dateStr >= String(l.start_date) && dateStr <= String(l.end_date));
      const dayOTs = ots.filter(o => String(o.employee_id) === empId && String(o.ot_date) === dateStr);

      const obj = computeDayMetrics(emp, dateStr, scanIn, scanOut, scanCount, dayLeaves, dayOTs, offDay, isFuture, settings,
        prev ? prev.admin_note : '', prev ? String(prev.status) : '', dayUnpaidLeaves);
      newRows.push(headers.map(h => obj[h]));
    }
  });

  const sheet = repoGetMainDb().getSheetByName(SHEETS.ATTENDANCE_DAILY);
  const lastRow = sheet.getLastRow();
  let keep = [];
  if (lastRow > 1) {
    keep = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues().filter(r => {
      const wd = r[0] instanceof Date ? Utilities.formatDate(r[0], TIMEZONE, 'yyyy-MM-dd') : String(r[0]);
      return wd && wd.indexOf(yearMonth) !== 0;
    });
    sheet.getRange(2, 1, lastRow - 1, headers.length).clearContent();
  }
  repoWriteRowsAt(sheet, 2, keep.concat(newRows));

  return { rowsGenerated: newRows.length };
}

/**
 * เรียกคำนวณรายวันอัตโนมัติหลังอนุมัติ/รับทราบ โดยไม่ทำให้การอนุมัติล้มเหลวหากงวดถูกล็อก
 */
/**
 * อัปเดต Attendance_Daily เฉพาะพนักงานและวันที่ได้รับผลกระทบ (เร็วกว่าคำนวณทั้งเดือนมาก)
 * ใช้หลังกดอนุมัติ/รับทราบใน LIFF และ Admin เพื่อไม่ให้หน่วงเวลาตอบกลับ
 */
function safeRecomputeEmployeeDates(employeeId, startDate, endDate) {
  try {
    const emp = repoFindEmployeeById(employeeId);
    if (!emp) return;
    const sDate = String(startDate || '').trim();
    const eDate = String(endDate || sDate).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sDate)) return;

    const settings = repoGetSettings();
    const holidaySet = repoGetHolidaySet();
    const today = todayStr();
    const dailyData = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows;
    const allEmpLeaves = repoReadAll(SHEETS.LEAVE).rows.filter(l => String(l.employee_id) === String(emp.employee_id));
    const empLeaves = allEmpLeaves.filter(isEffectiveLeave);
    const empUnpaidLeaves = allEmpLeaves.filter(isUnpaidLeave);
    const empOTs = repoReadAll(SHEETS.OT).rows.filter(o => String(o.status).toUpperCase() === 'APPROVED' && String(o.employee_id) === String(emp.employee_id));

    const d = new Date(sDate + 'T00:00:00+07:00');
    const end = new Date(eDate + 'T00:00:00+07:00');
    let guard = 0;
    while (d <= end && guard < 14) {
      const dateStr = Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
      const existing = dailyData.find(r => String(r.employee_id) === String(emp.employee_id) && String(r.work_date) === dateStr);
      if (existing) {
        const scanIn = String(existing.first_in || '');
        const scanOut = String(existing.last_out || '');
        const scanCount = (scanIn ? 1 : 0) + (scanOut ? 1 : 0);
        const dayLeaves = empLeaves.filter(l => dateStr >= String(l.start_date) && dateStr <= String(l.end_date || l.start_date));
        const dayUnpaidLeaves = empUnpaidLeaves.filter(l => dateStr >= String(l.start_date) && dateStr <= String(l.end_date || l.start_date));
        const dayOTs = empOTs.filter(o => String(o.ot_date) === dateStr);
        const computed = computeDayMetrics(emp, dateStr, scanIn, scanOut, scanCount, dayLeaves, dayOTs,
          isOffDay(dateStr, holidaySet), dateStr > today, settings, existing.admin_note,
          (existing.status === 'CORRECTED' || existing.status === 'RESOLVED') ? existing.status : '', dayUnpaidLeaves);
        repoUpdateRow(SHEETS.ATTENDANCE_DAILY, existing._rowIndex, computed);
      }
      d.setDate(d.getDate() + 1);
      guard++;
    }
  } catch (e) {
    Logger.log('safeRecomputeEmployeeDates skip: ' + e.message);
  }
}

function safeAutoRecompute(dateStr) {
  try {
    const ym = String(dateStr || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(ym)) {
      recomputeDailyForMonth(ym);
    }
  } catch (e) {
    Logger.log('safeAutoRecompute skip: ' + e.message);
  }
}

/**
 * Admin แก้ไขเวลาเข้า-ออกใน Attendance_Daily พร้อมเหตุผล (ห้ามแก้ Attendance_Raw เด็ดขาด)
 * และปิดสถานะรายการแจ้งลืมสแกนของวันนั้นให้อัตโนมัติ
 */
function adminCorrectDaily(workDate, employeeId, firstIn, lastOut, adminNote, reason, actor) {
  if (!reason) throw new Error('กรุณาระบุเหตุผลการแก้ไขเพื่อบันทึกใน Audit Log ครับ');
  if (String(workDate) > todayStr()) {
    throw new Error('วันที่ ' + workDate + ' ยังไม่ถึงวันทำงาน ไม่สามารถแก้ไขเวลาเข้า-ออกล่วงหน้าได้ครับ');
  }
  repoAssertPeriodEditable(workDate);

  const emp = repoFindEmployeeById(employeeId);
  if (!emp) throw new Error('ไม่พบข้อมูลพนักงานครับ');

  const settings = repoGetSettings();
  const holidaySet = repoGetHolidaySet();
  const offDay = isOffDay(workDate, holidaySet);
  const allDayLeaves = repoReadAll(SHEETS.LEAVE).rows.filter(l =>
    String(l.employee_id) === String(emp.employee_id) &&
    workDate >= String(l.start_date) && workDate <= String(l.end_date));
  const leaves = allDayLeaves.filter(isEffectiveLeave);
  const unpaidLeaves = allDayLeaves.filter(isUnpaidLeave);
  const ots = repoReadAll(SHEETS.OT).rows.filter(o =>
    String(o.status).toUpperCase() === 'APPROVED' && String(o.employee_id) === String(emp.employee_id) && String(o.ot_date) === workDate);

  const scanIn = String(firstIn || '').trim();
  const scanOut = String(lastOut || '').trim();
  const scanCount = (scanIn ? 1 : 0) + (scanOut ? 1 : 0);
  const computed = computeDayMetrics(emp, workDate, scanIn, scanOut, scanCount, leaves, ots, offDay, false, settings,
    adminNote || reason, 'CORRECTED', unpaidLeaves);

  const { rows } = repoReadAll(SHEETS.ATTENDANCE_DAILY);
  const target = rows.find(r => String(r.employee_id) === String(emp.employee_id) && String(r.work_date) === workDate);

  if (target) {
    repoUpdateRow(SHEETS.ATTENDANCE_DAILY, target._rowIndex, computed);
    repoAppendAuditLog(actor || 'admin', 'CORRECT_ATTENDANCE', SHEETS.ATTENDANCE_DAILY, emp.employee_id + '|' + workDate,
      { first_in: target.first_in, last_out: target.last_out, admin_note: target.admin_note },
      { first_in: scanIn, last_out: scanOut, admin_note: computed.admin_note }, reason);
  } else {
    repoAppendRow(SHEETS.ATTENDANCE_DAILY, computed);
    repoAppendAuditLog(actor || 'admin', 'CORRECT_ATTENDANCE', SHEETS.ATTENDANCE_DAILY, emp.employee_id + '|' + workDate,
      null, { first_in: scanIn, last_out: scanOut, admin_note: computed.admin_note }, reason);
  }

  // ปิดรายการแจ้งลืมสแกน (Missed_Scan) ของพนักงานและวันเดียวกัน
  const missedRows = repoReadAll(SHEETS.MISSED_SCAN).rows;
  missedRows.forEach(m => {
    if (String(m.employee_id) === String(emp.employee_id) && String(m.work_date) === workDate && String(m.status) === 'OPEN') {
      repoUpdateRow(SHEETS.MISSED_SCAN, m._rowIndex, { status: 'RESOLVED', resolved_by: actor || 'admin', resolved_at: nowStr() });
    }
  });

  return computed;
}

/* ================= Exception List & Individual Report ================= */

function getMonthOverview(yearMonth) {
  const allEmployees = repoGetEmployees();
  const activeEmpSet = {};
  const empNickMap = {};
  allEmployees.forEach(e => {
    const eid = String(e.employee_id);
    empNickMap[eid] = String(e.nickname || '');
    if (isActiveEmp(e)) activeEmpSet[eid] = true;
  });

  const dailyRows = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows
    .filter(r => String(r.work_date).indexOf(yearMonth) === 0 && activeEmpSet[String(r.employee_id)]);
  const allLeaveRows = repoReadAll(SHEETS.LEAVE).rows;
  const leaves = allLeaveRows.filter(l => String(l.start_date).indexOf(yearMonth) === 0 && activeEmpSet[String(l.employee_id)]);
  const ots = repoReadAll(SHEETS.OT).rows.filter(o => String(o.ot_date).indexOf(yearMonth) === 0 && activeEmpSet[String(o.employee_id)]);
  const missed = repoReadAll(SHEETS.MISSED_SCAN).rows.filter(m => String(m.work_date).indexOf(yearMonth) === 0 && String(m.status) === 'OPEN' && activeEmpSet[String(m.employee_id)]);
  const settings = repoGetSettings();
  const workHoursDay = Number(settings.WORK_HOURS_PER_DAY || 8);
  const workHoursMin = workHoursDay * 60;

  const dailyByEmpDate = {};
  dailyRows.forEach(r => { dailyByEmpDate[String(r.employee_id) + '|' + String(r.work_date)] = r; });

  // พนักงานที่ส่งแจ้ง "ไม่ได้สแกนนิ้ว" (OPEN) เข้ามาแล้ว -> ยุบรวมเหลือแถวเดียวในภาพรวม ไม่ต้องแสดงซ้ำกับ ODD_SCAN/ABSENT
  const openMissedKeySet = {};
  missed.forEach(m => {
    openMissedKeySet[String(m.employee_id) + '|' + String(m.work_date)] = true;
  });

  // จัดกลุ่มใบลาที่ยังไม่ถูกยกเลิก/ไม่อนุมัติ ตาม employee_id เพื่อตรวจสอบว่าวันที่ absent_min > 0 มีใบลาครอบคลุมแล้วหรือไม่
  const activeLeavesByEmp = {};
  allLeaveRows.forEach(l => {
    const stUp = String(l.status || '').toUpperCase();
    if (stUp === 'REJECTED' || stUp === 'CANCELLED') return;
    const eid = String(l.employee_id);
    (activeLeavesByEmp[eid] = activeLeavesByEmp[eid] || []).push(l);
  });

  const exceptions = [];

  // 1. เคสจาก Attendance_Daily (ข้ามแถวที่กด "ตรวจแล้ว" RESOLVED หรือแอดมินแก้เวลา/อนุมัติแจ้งไม่ได้สแกนแล้ว CORRECTED)
  dailyRows.forEach(r => {
    const rSt = String(r.status).toUpperCase();
    if (rSt === 'RESOLVED' || rSt === 'CORRECTED') return;
    const empDateKey = String(r.employee_id) + '|' + String(r.work_date);
    const flags = String(r.flags || '').split(',').filter(Boolean);
    const absMin = Number(r.absent_min) || 0;

    // หากพนักงานส่งคำขอ "แจ้งไม่ได้สแกน" (OPEN) ของวันนั้นแล้ว และเป็นเคสสแกนไม่ครบ/ขาด/ออกก่อน -> ให้แสดงเป็นแถวแจ้งไม่ได้สแกนแถวเดียว
    const isScanIssueOnly = (!flags.length && absMin > 0) || flags.every(f => ['ODD_SCAN', 'ABSENT', 'EARLY_LEAVE', 'SHORT_WORK'].indexOf(f) !== -1);
    if (openMissedKeySet[empDateKey] && isScanIssueOnly) return;

    let unexplainedAbsentMin = 0;
    let hasAnyActiveLeave = false;
    if (!flags.length && absMin > 0) {
      const wd = String(r.work_date);
      const dayLeaves = (activeLeavesByEmp[String(r.employee_id)] || []).filter(l =>
        wd >= String(l.start_date) && wd <= String(l.end_date || l.start_date));
      hasAnyActiveLeave = dayLeaves.length > 0;
      let coveredMin = 0;
      dayLeaves.forEach(l => {
        const stUp = String(l.status || '').toUpperCase();
        // ใบลาที่ไม่ได้สิทธิ์ (isUnpaidLeave) หรือใบลาพักร้อนรออนุมัติ (PENDING) ถูกคิดเป็น absent_min แต่พนักงานยื่นใบลาแล้ว
        if (isUnpaidLeave(l) || stUp === 'PENDING') {
          const h = String(l.duration_mode || 'FULL_DAY').toUpperCase() === 'FULL_DAY' ? workHoursDay : Number(l.hours || 0);
          coveredMin += Math.round(h * 60);
        }
      });
      coveredMin = Math.min(workHoursMin, coveredMin);
      unexplainedAbsentMin = Math.max(0, absMin - coveredMin);
    }

    if (flags.length || unexplainedAbsentMin > 0) {
      const code = flags[0] || 'ABSENT';
      const labelMap = {
        ODD_SCAN: 'ไม่ได้สแกนเข้าหรือออก',
        SHORT_WORK: 'ชั่วโมงทำงานน้อยผิดปกติ',
        EARLY_LEAVE: 'ออกก่อนเวลา / ทำงานไม่ครบ 8 ชม.',
        OT_CAPPED: 'โอทีสแกนจริงน้อยกว่าที่อนุมัติ',
        OT_NO_SCAN: 'มีโอทีอนุมัติแต่ไม่มีสแกนนิ้วครบ',
        LEAVE_SCAN_CONFLICT: 'มีทั้งใบลาเต็มวันและสแกนนิ้วในวันเดียวกัน',
        ABSENT: 'ไม่พบสแกนนิ้วและไม่มีใบลา'
      };
      const absentDetail = hasAnyActiveLeave
        ? 'ไม่พบสแกนนิ้วส่วนที่เหลือ (' + minutesToHhMm(unexplainedAbsentMin) + ' ชม.)'
        : labelMap.ABSENT;
      exceptions.push({
        kind: 'DAILY',
        target_id: r.employee_id + '|' + r.work_date,
        work_date: r.work_date,
        employee_id: r.employee_id,
        name: r.name,
        nickname: empNickMap[String(r.employee_id)] || '',
        first_in: r.first_in,
        last_out: r.last_out,
        code: code,
        detail: flags.map(f => labelMap[f] || f).join(' • ') || absentDetail
      });
    }
  });

  // 2. เคสแจ้งไม่ได้สแกนนิ้วจากพนักงาน (Missed_Scan)
  missed.forEach(m => {
    const dRow = dailyByEmpDate[String(m.employee_id) + '|' + String(m.work_date)];
    const curIn = (dRow && dRow.first_in) || '';
    const curOut = (dRow && dRow.last_out) || '';
    const scanType = String(m.scan_type || 'IN').toUpperCase();
    const scanLabel = scanType === 'IN' ? 'เข้างาน' : scanType === 'OUT' ? 'ออกงาน' : 'เข้า-ออก';
    const rawApprox = String(m.approx_time || '').trim();
    const reasonStr = String(m.reason || '');
    const isOffsite = reasonStr.indexOf('[นอกสถานที่]') !== -1 || reasonStr.indexOf('นอกสถานที่') !== -1 || reasonStr.indexOf('ต่างจังหวัด') !== -1;
    const cleanReason = reasonStr.replace(/\[นอกสถานที่\]\s*/g, '').trim();
    let propIn = curIn, propOut = curOut;
    if (scanType === 'BOTH') {
      const parts = rawApprox.split('-');
      propIn = (parts[0] || '08:00').trim();
      propOut = (parts[1] || '17:00').trim();
    } else if (scanType === 'OUT') {
      propIn = curIn;
      propOut = rawApprox || '17:00';
    } else {
      propIn = rawApprox || '08:00';
      propOut = curOut;
    }
    exceptions.push({
      kind: 'MISSED_SCAN',
      target_id: m.report_id,
      work_date: m.work_date,
      employee_id: m.employee_id,
      name: m.name,
      nickname: empNickMap[String(m.employee_id)] || '',
      first_in: curIn,
      last_out: curOut,
      proposed_in: propIn,
      proposed_out: propOut,
      is_offsite: isOffsite,
      clean_reason: (isOffsite ? '[นอกสถานที่] ' : '') + (cleanReason || ('ไม่ได้สแกน' + scanLabel)),
      code: 'MISSED_SCAN_REPORT',
      detail: 'แจ้งไม่ได้สแกน' + scanLabel + (rawApprox ? ' (' + rawApprox + ')' : '') + ': ' + (cleanReason || '-')
    });
  });

  // 3. เคสจากกฎการลา (ข้ามใบลาที่ไม่อนุมัติ/ยกเลิกแล้ว; ถ้าแอดมินกดอนุมัติ/รับทราบแล้วให้ซ่อน Flag ตอนยื่นลาอัตโนมัติ เหลือเฉพาะเคสที่ต้องตามต่อ)
  leaves.forEach(l => {
    const stUp = String(l.status || '').toUpperCase();
    if (stUp === 'REJECTED' || stUp === 'CANCELLED') return;
    const dRow = dailyByEmpDate[String(l.employee_id) + '|' + String(l.start_date)];
    const hasScan = !!(dRow && (dRow.first_in || dRow.last_out));
    const isFullDay = String(l.duration_mode || 'FULL_DAY').toUpperCase() === 'FULL_DAY';
    const isReviewed = String(l.flags || '').split(',').map(f => f.trim()).indexOf('REVIEWED') !== -1;
    const isHandledByAdmin = ['APPROVED', 'ACKNOWLEDGED', 'ACKNOWLEDGED_PAID', 'ACKNOWLEDGED_UNPAID'].indexOf(stUp) !== -1;

    let rawFlags = String(l.flags || '').split(',').map(f => f.trim()).filter(f => f && f !== 'REVIEWED');
    if (isHandledByAdmin) {
      // แอดมินกดอนุมัติ/รับทราบแล้ว -> เคลียร์ Flag แจ้งเตือนตอนยื่นลาอัตโนมัติ (ยังคงค่าในฐานข้อมูลไว้คำนวณเงินเดือนตามปกติ)
      rawFlags = rawFlags.filter(f => f === 'WAITING_MEDICAL_CERT' && stUp === 'WAITING_MEDICAL_CERT');
    }
    if (stUp === 'PENDING') rawFlags.unshift('PENDING_VACATION');
    if (isFullDay && hasScan && !isReviewed && rawFlags.indexOf('LEAVE_SCAN_CONFLICT') === -1) {
      rawFlags.unshift('LEAVE_SCAN_CONFLICT');
    }
    if (rawFlags.length) {
      const map = {
        LEAVE_SCAN_CONFLICT: 'ยื่นลาเต็มวันแต่มีสแกนนิ้วทำงาน (ควรตรวจ/ยกเลิกใบลา)',
        PENDING_VACATION: 'ใบลาพักร้อนรออนุมัติ',
        WAITING_MEDICAL_CERT: 'รอใบรับรองแพทย์',
        SICK_LIMIT_EXCEEDED: 'ลาป่วยเกินโควตาปี',
        PERSONAL_LIMIT_EXCEEDED: 'ลากิจเกินโควตาปี (หักขาดงานอัตโนมัติ)',
        LATE_NOTICE: 'แจ้งลาช้ากว่ากำหนด',
        PERSONAL_UNDER_8H_UNPAID: 'ลากิจล่วงหน้าน้อยกว่า 8 ชม. (ถือเป็นขาดงาน ไม่นับ ชม. ทำงาน)',
        CONSECUTIVE_LEAVE_3PLUS: 'ฝ่าฝืนกฎลาหยุดต่อเนื่อง',
        SAME_DAY_MULTI_LEAVE: 'มีใบลาหลายรายการในวันเดียวกัน'
      };
      exceptions.push({
        kind: 'LEAVE',
        target_id: l.request_id,
        work_date: l.start_date,
        employee_id: l.employee_id,
        name: l.name,
        nickname: empNickMap[String(l.employee_id)] || '',
        first_in: (dRow && dRow.first_in) || '',
        last_out: (dRow && dRow.last_out) || '',
        code: rawFlags[0],
        detail: l.leave_type + ' • ' + rawFlags.map(f => map[f] || f).join(' • ')
      });
    }
  });

  // 4. เคส OT รออนุมัติ
  ots.filter(o => String(o.status).toUpperCase() === 'PENDING').forEach(o => {
    const dRow = dailyByEmpDate[String(o.employee_id) + '|' + String(o.ot_date)];
    exceptions.push({
      kind: 'OT',
      target_id: o.request_id,
      work_date: o.ot_date,
      employee_id: o.employee_id,
      name: o.name,
      nickname: empNickMap[String(o.employee_id)] || '',
      first_in: (dRow && dRow.first_in) || '',
      last_out: (dRow && dRow.last_out) || '',
      code: 'PENDING_OT',
      detail: 'คำขอโอที ' + formatOtDur(o.requested_hours) + ' รออนุมัติ (' + (o.job_reference || '-') + ')'
    });
  });

  exceptions.sort((a, b) => String(a.work_date).localeCompare(String(b.work_date)));
  const sum = k => dailyRows.reduce((s, r) => s + Number(r[k] || 0), 0);

  return {
    computed: dailyRows.length > 0,
    lastUpdated: dailyRows.reduce((m, r) => (String(r.updated_at) > m ? String(r.updated_at) : m), ''),
    stats: {
      exceptionCount: exceptions.length,
      lateCount: dailyRows.filter(r => Number(r.late_min) > 0).length,
      absentDays: round2(sum('absent_min') / 480),
      leaveHours: round2(sum('leave_hours')),
      otPaidHours: round2(sum('ot_paid_hours'))
    },
    exceptions: exceptions.slice(0, 300)
  };
}

/**
 * กด "ตรวจแล้ว" เพื่อปิดเคสใน Exception List และบันทึก Audit Log
 */
function resolveExceptionItem(kind, targetId, workDate, employeeId, actor) {
  if (kind === 'DAILY') {
    const { rows } = repoReadAll(SHEETS.ATTENDANCE_DAILY);
    const target = rows.find(r => String(r.employee_id) === String(employeeId) && String(r.work_date) === String(workDate));
    if (!target) throw new Error('ไม่พบข้อมูลรายวันที่ระบุครับ');
    const note = target.admin_note ? (target.admin_note + ' [ตรวจแล้ว]') : 'ตรวจแล้ว';
    repoUpdateRow(SHEETS.ATTENDANCE_DAILY, target._rowIndex, { status: 'RESOLVED', admin_note: note, updated_at: nowStr() });
    repoAppendAuditLog(actor || 'admin', 'RESOLVE_EXCEPTION', SHEETS.ATTENDANCE_DAILY, targetId,
      { status: target.status, flags: target.flags }, { status: 'RESOLVED' }, 'แอดมินกดตรวจแล้ว');
    return { ok: true };
  }
  if (kind === 'MISSED_SCAN') {
    const { rows } = repoReadAll(SHEETS.MISSED_SCAN);
    const target = rows.find(r => String(r.report_id) === String(targetId));
    if (!target) throw new Error('ไม่พบรายการแจ้งลืมสแกนครับ');
    repoUpdateRow(SHEETS.MISSED_SCAN, target._rowIndex, { status: 'RESOLVED', resolved_by: actor || 'admin', resolved_at: nowStr() });
    repoAppendAuditLog(actor || 'admin', 'RESOLVE_EXCEPTION', SHEETS.MISSED_SCAN, targetId,
      { status: target.status }, { status: 'RESOLVED' }, 'แอดมินกดตรวจแล้ว');
    return { ok: true };
  }
  if (kind === 'LEAVE') {
    const { rows } = repoReadAll(SHEETS.LEAVE);
    const target = rows.find(r => String(r.request_id) === String(targetId));
    if (!target) throw new Error('ไม่พบใบลาที่ระบุครับ');
    repoUpdateRow(SHEETS.LEAVE, target._rowIndex, { flags: 'REVIEWED' });
    repoAppendAuditLog(actor || 'admin', 'RESOLVE_EXCEPTION', SHEETS.LEAVE, targetId,
      { flags: target.flags }, { flags: 'REVIEWED' }, 'แอดมินกดตรวจ Flag ใบลาแล้ว');
    return { ok: true };
  }
  throw new Error('ไม่สามารถปิดเคสประเภทนี้ได้โดยตรง (กรุณาไปกดอนุมัติ/ไม่อนุมัติในแท็บ อนุมัติ / รับทราบ)');
}

function getIndividualTimesheet(employeeId, yearMonth) {
  const emp = repoFindEmployeeById(employeeId);
  if (!emp) throw new Error('ไม่พบข้อมูลพนักงานครับ');

  const holidayMap = repoGetHolidayMap();
  const holidaySet = new Set(Object.keys(holidayMap));
  const skipScan = isSkipScanEmp(emp);
  const rawScanByDate = {};
  try {
    repoReadRawByYear(yearMonth.slice(0, 4)).rows.forEach(s => {
      if (String(s.employee_id) !== String(emp.employee_id)) return;
      const t = String(s.timestamp || '');
      if (t.indexOf(yearMonth) !== 0) return;
      const wd = t.slice(0, 10);
      const hm = t.slice(11, 16);
      if (hm) (rawScanByDate[wd] = rawScanByDate[wd] || []).push(hm);
    });
  } catch (_) {}

  const daily = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows
    .filter(r => String(r.employee_id) === String(emp.employee_id) && String(r.work_date).indexOf(yearMonth) === 0)
    .sort((a, b) => String(a.work_date).localeCompare(String(b.work_date)))
    .map(r => {
      const wd = String(r.work_date);
      const off = isOffDay(wd, holidaySet);
      const four = extractFourScans(rawScanByDate[wd] || [], r.first_in, r.last_out, off, skipScan);
      return Object.assign({}, r, {
        is_off_day: off,
        holiday_name: holidayMap[wd] || '',
        raw_scans: rawScanByDate[wd] || [],
        morning_in: four.morning_in,
        lunch_out: four.lunch_out,
        lunch_in: four.lunch_in,
        evening_out: four.evening_out,
        worked_across_lunch: four.worked_across_lunch,
        missing_lunch_out: four.missing_lunch_out,
        missing_lunch_in: four.missing_lunch_in
      });
    });

  const leaves = repoReadAll(SHEETS.LEAVE).rows.filter(l =>
    String(l.employee_id) === String(emp.employee_id) &&
    (String(l.start_date).indexOf(yearMonth) === 0 || String(l.end_date).indexOf(yearMonth) === 0));
  const ots = repoReadAll(SHEETS.OT).rows.filter(o =>
    String(o.employee_id) === String(emp.employee_id) && String(o.ot_date).indexOf(yearMonth) === 0);
  const missedScans = repoReadAll(SHEETS.MISSED_SCAN).rows.filter(m =>
    String(m.employee_id) === String(emp.employee_id) && String(m.work_date).indexOf(yearMonth) === 0);

  const sum = k => daily.reduce((s, r) => s + Number(r[k] || 0), 0);
  const totalLateMin = sum('late_min');
  const totalAbsentMin = sum('absent_min');
  const totalLeaveHours = sum('leave_hours');

  const settings = repoGetSettings();
  const graceMin = Number(settings.GRACE_LATE_MINUTES !== undefined && settings.GRACE_LATE_MINUTES !== '' ? settings.GRACE_LATE_MINUTES : 5);
  const workStartTime = String(settings.WORK_START_TIME || '08:00');
  let baseSalary = 0;
  try {
    const salMap = getBaseSalaryMapFromPayroll();
    baseSalary = salMap['c:' + normEmpCode(emp.employee_code)] || salMap['n:' + String(emp.name || '').trim()] || 0;
  } catch (_) {}

  return {
    employee: emp,
    yearMonth: yearMonth,
    graceMin: graceMin,
    workStartTime: workStartTime,
    baseSalary: baseSalary,
    daily: daily,
    leaves: leaves,
    ots: ots,
    missedScans: missedScans,
    quotas: getLeaveQuotas(emp.employee_id, yearMonth + '-01'),
    summary: {
      workDays: daily.filter(r => r.first_in || Number(r.work_minutes || 0) > 0).length,
      totalLateMin: totalLateMin,
      lateCount: daily.filter(r => Number(r.late_min) > 0).length,
      totalAbsentMin: totalAbsentMin,
      totalLeaveHours: round2(totalLeaveHours),
      totalOtApproved: round2(sum('ot_approved_hours')),
      totalOtPaid: round2(sum('ot_paid_hours')),
      diligenceEligible: totalLateMin === 0 && totalAbsentMin === 0 && totalLeaveHours === 0
    }
  };
}

/**
 * ตารางเวลาทำงานทั้งเดือนแบบ Matrix (พนักงานทุกคน × วันที่ 1–31) แยกสีดูง่ายในหน้าเดียว
 */
function getMonthlyMatrix(yearMonth) {
  const p = String(yearMonth).split('-');
  const y = parseInt(p[0], 10);
  const m = parseInt(p[1], 10);
  const daysInMonth = new Date(y, m, 0).getDate();
  const dowTh = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
  const holidayMap = repoGetHolidayMap();
  const today = todayStr();

  const dayHeaders = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const ds = yearMonth + '-' + pad2(d);
    const dowIdx = new Date(ds + 'T00:00:00+07:00').getDay();
    dayHeaders.push({
      day: d,
      date: ds,
      dow: dowTh[dowIdx],
      isSunday: dowIdx === 0,
      holidayName: holidayMap[ds] || ''
    });
  }

  const settings = repoGetSettings();
  const shiftStart = parseHmToMinutes(settings.WORK_START_TIME || '08:00');
  const graceMin = Number(settings.GRACE_LATE_MINUTES !== undefined && settings.GRACE_LATE_MINUTES !== '' ? settings.GRACE_LATE_MINUTES : 5);
  const workHoursDay = Number(settings.WORK_HOURS_PER_DAY || 8);

  const employees = repoGetEmployees().filter(isActiveEmp);
  const dailyRows = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows
    .filter(r => String(r.work_date).indexOf(yearMonth) === 0);
  const allOts = repoReadAll(SHEETS.OT).rows
    .filter(o => String(o.ot_date).indexOf(yearMonth) === 0);
  const allLeaves = repoReadAll(SHEETS.LEAVE).rows
    .filter(l => String(l.start_date).indexOf(yearMonth) === 0 || String(l.end_date).indexOf(yearMonth) === 0);
  const allMissed = repoReadAll(SHEETS.MISSED_SCAN).rows
    .filter(m => String(m.work_date).indexOf(yearMonth) === 0);

  // ดึงเวลาสแกนนิ้วดิบ (Original) จาก Attendance_Raw_YYYY เพื่อเทียบกับเวลาที่แอดมินแก้
  const rawScanByKey = {};
  try {
    const rawRows = repoReadRawByYear(yearMonth.slice(0, 4)).rows;
    rawRows.forEach(s => {
      const t = String(s.timestamp || '');
      if (t.indexOf(yearMonth) !== 0) return;
      const k = String(s.employee_id) + '|' + t.slice(0, 10);
      if (!rawScanByKey[k]) rawScanByKey[k] = [];
      const hm = t.slice(11, 16);
      if (hm) rawScanByKey[k].push(hm);
    });
    Object.keys(rawScanByKey).forEach(k => { rawScanByKey[k].sort(); });
  } catch (_) {}

  // ดึงประวัติการแก้ไขเวลาโดยแอดมินจาก Audit_Log
  const corrByKey = {};
  try {
    repoReadAll(SHEETS.AUDIT_LOG).rows.forEach(a => {
      if (String(a.action || '') !== 'CORRECT_ATTENDANCE') return;
      const recId = String(a.target_id || a.record_id || '');
      if (recId.indexOf('|' + yearMonth) === -1) return;
      let bef = null, aft = null;
      const rawBef = a.before !== undefined ? a.before : a.before_json;
      const rawAft = a.after !== undefined ? a.after : a.after_json;
      try { bef = rawBef ? JSON.parse(String(rawBef)) : null; } catch (_) {}
      try { aft = rawAft ? JSON.parse(String(rawAft)) : null; } catch (_) {}
      if (!corrByKey[recId]) corrByKey[recId] = [];
      corrByKey[recId].push({
        timestamp: String(a.timestamp || ''),
        actor: String(a.who || a.actor || 'admin'),
        before_in: bef ? String(bef.first_in || '') : '',
        before_out: bef ? String(bef.last_out || '') : '',
        after_in: aft ? String(aft.first_in || '') : '',
        after_out: aft ? String(aft.last_out || '') : '',
        reason: String(a.reason || '')
      });
    });
  } catch (_) {}

  const dailyMap = {};
  dailyRows.forEach(r => { dailyMap[String(r.employee_id) + '|' + String(r.work_date)] = r; });

  const otByKey = {};
  const offsiteSet = new Set();
  allOts.forEach(o => {
    const k = String(o.employee_id) + '|' + String(o.ot_date);
    if (!otByKey[k]) otByKey[k] = [];
    otByKey[k].push(o);
    if (String(o.status).toUpperCase() === 'APPROVED' && String(o.actual_start || '') === 'OFFSITE_OVERRIDE') {
      offsiteSet.add(k);
    }
  });

  const leaveByKey = {};
  allLeaves.forEach(l => {
    const empId = String(l.employee_id);
    const s = String(l.start_date || '');
    const e = String(l.end_date || s);
    dayHeaders.forEach(dh => {
      if (dh.date >= s && dh.date <= e) {
        const k = empId + '|' + dh.date;
        if (!leaveByKey[k]) leaveByKey[k] = [];
        leaveByKey[k].push(l);
      }
    });
  });

  const missedByKey = {};
  allMissed.forEach(m => {
    const k = String(m.employee_id) + '|' + String(m.work_date);
    if (!missedByKey[k]) missedByKey[k] = [];
    missedByKey[k].push(m);
  });

  const shortLeaveLabel = (lt, hrs) => {
    const s = String(lt || '');
    const base = s.indexOf('อบรม') !== -1 ? 'อบรม'
      : (s.indexOf('ป่วย') !== -1 ? 'ป่วย'
      : (s.indexOf('กิจ') !== -1 ? 'กิจ'
      : (s.indexOf('พักร้อน') !== -1 ? 'พักร้อน' : 'ลา')));
    if (hrs > 0 && hrs < workHoursDay) return base + ' ' + round2(hrs);
    return base;
  };

  const rows = employees.map((emp, idx) => {
    const empId = String(emp.employee_id);
    const cells = dayHeaders.map(dh => {
      const key = empId + '|' + dh.date;
      const r = dailyMap[key];
      const isFuture = dh.date > today;
      const dayOts = otByKey[key] || [];
      const dayLeaves = leaveByKey[key] || [];
      const effLeaves = dayLeaves.filter(isEffectiveLeave);
      const dayMissed = missedByKey[key] || [];

      const adminNote = r ? String(r.admin_note || '') : '';
      const hasOffsiteNote = adminNote.indexOf('[นอกสถานที่]') !== -1 || adminNote.indexOf('นอกสถานที่') !== -1 || adminNote.indexOf('ต่างจังหวัด') !== -1;
      const isOffsite = offsiteSet.has(key) || hasOffsiteNote;
      const isCorrected = !!(r && r.status === 'CORRECTED');
      const otHrs = r ? Number(r.ot_paid_hours || 0) : 0;
      const otText = otHrs > 0 ? ('OT' + otHrs) : '';

      // สรุปแท็กลา (รองรับทั้งลาปกติและลาอบรม + แสดงตัวเลขเมื่อ < 8 ชม.)
      let leaveTag = '';
      let isTrainingOnly = false;
      let effLeaveTotalHrs = 0;
      if (effLeaves.length && !dh.holidayName && !dh.isSunday) {
        effLeaveTotalHrs = Math.min(workHoursDay, effLeaves.reduce((s, l) => s + (String(l.duration_mode) === 'FULL_DAY' ? workHoursDay : Number(l.hours || 0)), 0));
        const primaryType = effLeaves[0].leave_type;
        isTrainingOnly = effLeaves.every(l => String(l.leave_type) === 'ลาอบรม');
        leaveTag = shortLeaveLabel(primaryType, effLeaveTotalHrs);
      } else if (r && Number(r.leave_hours || 0) > 0) {
        effLeaveTotalHrs = Number(r.leave_hours);
        isTrainingOnly = String(r.leave_type || '').indexOf('อบรม') !== -1;
        leaveTag = shortLeaveLabel(r.leave_type, effLeaveTotalHrs);
      }

      const flags = r ? String(r.flags || '') : '';
      const rawInMin = (r && r.first_in) ? parseHmToMinutes(r.first_in) : null;
      let late = r ? Number(r.late_min || 0) : 0;
      const inProgToday = isTodayBeforeCutoff(dh.date);
      const isWorkingNow = r && (r.status === 'WORKING' || (inProgToday && r.first_in && !r.last_out && !dh.holidayName && !dh.isSunday));
      const isPendingScanNow = r && (r.status === 'PENDING_SCAN' || (inProgToday && !r.first_in && !r.last_out && !leaveTag && !dh.holidayName && !dh.isSunday));
      // กรณีลืมสแกนออก (ODD_SCAN) หรือกำลังทำงาน (WORKING) ยังไม่คำนวณ late_min แต่ถ้าสแกนเข้าสายเกิน 5 น. ให้โชว์แท็กย่อยด้วย (ตัดพักเที่ยง 12:00-13:00 ออก)
      const oddLateLunch = rawInMin !== null ? Math.max(0, Math.min(rawInMin, 13 * 60) - 12 * 60) : 0;
      const displayLate = late > 0 ? late
        : ((flags.indexOf('ODD_SCAN') !== -1 || isWorkingNow) && rawInMin !== null && rawInMin > shiftStart + graceMin && !dh.holidayName && !dh.isSunday ? Math.max(0, (rawInMin - shiftStart) - oddLateLunch) : 0);
      const abs = r ? Number(r.absent_min || 0) : 0;
      const absHrs = abs > 0 ? round2(abs / 60) : 0;
      const absentTag = absHrs > 0 ? ('ขาด ' + absHrs) : '';

      let type = 'empty';
      let text = '-';
      const subTags = [];

      if (dh.holidayName && (!r || !r.first_in)) {
        type = 'holiday'; text = 'นักขัตฯ';
      } else if (dh.isSunday && (!r || !r.first_in)) {
        type = 'sunday'; text = 'หยุด';
      } else if (leaveTag && (!r || r.status === 'UPCOMING' || (isFuture && !r.first_in && !r.last_out))) {
        type = isTrainingOnly ? 'training' : 'leave';
        text = leaveTag;
      } else if (!r || r.status === 'UPCOMING' || (isFuture && !r.first_in && !r.last_out && !leaveTag)) {
        type = 'upcoming'; text = '-';
      } else {
        if (isWorkingNow && !isCorrected) {
          type = 'working'; text = 'ทำงาน';
        } else if (isPendingScanNow && !isCorrected) {
          type = 'pending_scan'; text = 'รอสแกน';
        } else if (flags.indexOf('ODD_SCAN') !== -1) {
          type = 'missed'; text = 'ลืมสแกน';
        } else if (abs > 0) {
          type = 'absent'; text = absentTag;
        } else if (leaveTag && !r.first_in) {
          type = isTrainingOnly ? 'training' : 'leave';
          text = leaveTag;
        } else if (isOffsite) {
          type = 'offsite'; text = 'นอก';
        } else if (isCorrected) {
          type = 'corrected'; text = 'แก้';
        } else if (leaveTag) {
          type = isTrainingOnly ? 'training' : 'leave';
          text = leaveTag;
        } else if (displayLate > 0) {
          type = 'late'; text = 'สาย ' + displayLate;
        } else if (r.first_in || Number(r.work_minutes || 0) > 0) {
          type = 'normal'; text = '✓';
        } else {
          type = 'upcoming'; text = '-';
        }

        // แท็กย่อยสำหรับเคสซ้อน (เช่น ลืมสแกน/แก้/กำลังทำงาน + สาย + ลากิจ 2 ชม.)
        if (displayLate > 0 && type !== 'late') subTags.push('สาย ' + displayLate);
        if (leaveTag && type !== 'leave' && type !== 'training') subTags.push(leaveTag);
      }

      const tipParts = [];
      if (r && (r.first_in || r.last_out)) tipParts.push('เข้า ' + (r.first_in || '-') + ' • ออก ' + (r.last_out || '-'));
      else if (text && text !== '-') tipParts.push(text);
      if (displayLate > 0) tipParts.push('สาย ' + displayLate + ' น.');
      if (leaveTag) tipParts.push(leaveTag);
      if (absentTag) tipParts.push(absentTag + ' ชม.');
      if (otText) tipParts.push(otText);
      if (adminNote) tipParts.push(adminNote);
      const tip = tipParts.length ? tipParts.join(' • ') : (dh.holidayName || (dh.isSunday ? 'วันอาทิตย์' : ''));

      const dayRawScans = rawScanByKey[key] || [];
      const rawIn = dayRawScans.length >= 1 ? dayRawScans[0] : '';
      const rawOut = dayRawScans.length >= 2 ? dayRawScans[dayRawScans.length - 1] : '';
      const dayCorrs = corrByKey[key] || [];
      const four = extractFourScans(dayRawScans, r ? r.first_in : '', r ? r.last_out : '', !!(dh.holidayName || dh.isSunday), isSkipScanEmp(emp));

      return {
        date: dh.date,
        type: type,
        text: text,
        subTags: subTags,
        otText: otText,
        leaveTag: leaveTag,
        absentTag: absentTag,
        isOffsite: isOffsite,
        isCorrected: isCorrected,
        isSunday: dh.isSunday,
        holidayName: dh.holidayName || '',
        first_in: r ? (r.first_in || '') : '',
        last_out: r ? (r.last_out || '') : '',
        raw_scans: dayRawScans,
        raw_in: rawIn,
        raw_out: rawOut,
        lunch_out: four.lunch_out,
        lunch_in: four.lunch_in,
        missing_lunch_out: four.missing_lunch_out,
        missing_lunch_in: four.missing_lunch_in,
        corrections: dayCorrs,
        work_minutes: r ? Number(r.work_minutes || 0) : 0,
        late_min: displayLate,
        absent_min: abs,
        leave_hours: effLeaveTotalHrs,
        leave_type: r ? String(r.leave_type || '') : '',
        ot_paid_hours: otHrs,
        status: r ? String(r.status || '') : '',
        flags: flags,
        admin_note: adminNote,
        isFuture: isFuture,
        leaves: dayLeaves.map(l => ({
          leave_type: l.leave_type,
          duration_mode: l.duration_mode,
          hours: l.hours,
          days: l.days,
          status: l.status,
          flags: l.flags || '',
          is_unpaid: isUnpaidLeave(l),
          reason: l.reason || ''
        })),
        ots: dayOts.map(o => ({
          start: o.approved_start || o.requested_start,
          end: o.approved_end || o.requested_end,
          hours: o.approved_hours || o.requested_hours,
          status: o.status,
          offsite: String(o.actual_start || '') === 'OFFSITE_OVERRIDE',
          job_reference: o.job_reference || ''
        })),
        missedScans: dayMissed.map(m => ({
          scan_type: m.scan_type,
          approx_time: m.approx_time || '',
          reason: m.reason || ''
        })),
        tip: tip
      };
    });

    return {
      no: idx + 1,
      employee_id: empId,
      code: emp.code || empId,
      name: emp.name,
      nickname: emp.nickname || emp.name,
      cells: cells
    };
  });

  return { yearMonth: yearMonth, dayHeaders: dayHeaders, rows: rows };
}

/* ================= Export CSV (Excel Time Clock + Leave/OT Summary) ================= */

function csvEscape(v) {
  const s = String(v === undefined || v === null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportTimeClockCsv(yearMonth) {
  const headers = [
    'รหัสพนักงาน', 'ชื่อ', 'วันที่', 'ตารางเวลา', 'เวลาทำงานจริง',
    'เวลาต้องทำ', 'โอที ระดับ1', 'โอที ระดับ2', 'โอที ระดับ3', 'มาสาย',
    'ออกก่อนเวลา', 'ขาดงาน', 'พักเที่ยง', 'เวลาเข้างาน', 'เวลาออกงาน'
  ];
  const holidaySet = repoGetHolidaySet();
  const filtered = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows
    .filter(r => String(r.work_date).indexOf(yearMonth) === 0)
    .sort((a, b) => (Number(a.code || a.employee_id) - Number(b.code || b.employee_id)) ||
      String(a.work_date).localeCompare(String(b.work_date)));

  if (!filtered.length) throw new Error('ยังไม่มีข้อมูลสรุปของเดือนนี้ กรุณากด "คำนวณใหม่" ก่อน Export ครับ');

  const lines = [headers.join(',')];
  filtered.forEach(r => {
    const p = String(r.work_date).split('-');
    const off = isOffDay(String(r.work_date), holidaySet);
    lines.push([
      r.code || r.employee_id,
      r.name,
      p[2] + '/' + p[1] + '/' + p[0],
      off ? '' : 'ค่าเริ่มต้น',
      minutesToHhMm(r.work_minutes),
      off ? '0:00' : '8:00',
      hoursToHhMm(r.ot_paid_hours), // ตอนนี้โอทีทั้งหมดลงระดับ 1 ก่อน
      '0:00',
      '0:00',
      minutesToHhMm(r.late_min),
      minutesToHhMm(r.early_leave_min),
      minutesToHhMm(r.absent_min),
      off ? '0:00' : '1:00',
      r.first_in || '',
      r.last_out || ''
    ].map(csvEscape).join(','));
  });
  return '\uFEFF' + lines.join('\r\n');
}

function exportLeaveOtSummaryCsv(yearMonth) {
  const headers = [
    'รหัสพนักงาน', 'ชื่อ', 'แผนก', 'วันมาทำงาน', 'มาสาย (นาที)', 'ขาดงาน (ชม.)',
    'ลาป่วย (ชม.)', 'ลากิจ (ชม.)', 'ลาพักร้อน (ชม.)', 'รอใบรับรองแพทย์ (รายการ)',
    'โอทีอนุมัติ (ชม.)', 'โอทีจ่ายจริง (ชม.)', 'สิทธิ์เบี้ยขยันเบื้องต้น'
  ];
  const employees = repoGetEmployees().filter(isActiveEmp);
  const daily = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows.filter(r => String(r.work_date).indexOf(yearMonth) === 0);
  const leaves = repoReadAll(SHEETS.LEAVE).rows.filter(l => String(l.start_date).indexOf(yearMonth) === 0 && isEffectiveLeave(l));

  const lines = [headers.join(',')];
  employees.forEach(emp => {
    const id = String(emp.employee_id);
    const ed = daily.filter(r => String(r.employee_id) === id);
    const el = leaves.filter(l => String(l.employee_id) === id);
    const sumD = k => ed.reduce((s, r) => s + Number(r[k] || 0), 0);
    const sumL = type => el.filter(l => l.leave_type === type).reduce((s, l) => s + Number(l.hours || 0), 0);
    const lateMin = sumD('late_min');
    const absMin = sumD('absent_min');
    const leaveHrs = sumD('leave_hours');
    const waitingCert = el.filter(l => String(l.status) === 'WAITING_MEDICAL_CERT').length;

    lines.push([
      emp.code || id, emp.name, emp.department || '',
      ed.filter(r => r.first_in).length,
      lateMin, round2(absMin / 60),
      round2(sumL('ลาป่วย')), round2(sumL('ลากิจ')), round2(sumL('ลาพักร้อน')),
      waitingCert,
      round2(sumD('ot_approved_hours')), round2(sumD('ot_paid_hours')),
      (lateMin === 0 && absMin === 0 && leaveHrs === 0) ? 'ผ่านเกณฑ์' : 'ไม่ผ่าน'
    ].map(csvEscape).join(','));
  });
  return '\uFEFF' + lines.join('\r\n');
}

/* ================= Period Status (open / review / locked + unlock) ================= */

function setPeriodStatus(yearMonth, newStatus, actor, reason) {
  const st = String(newStatus || '').toLowerCase();
  if (['open', 'review', 'locked'].indexOf(st) === -1) throw new Error('สถานะงวดไม่ถูกต้อง');
  const period = repoGetOrCreatePeriod(yearMonth + '-01');
  if (String(period.status).toLowerCase() === 'locked' && st !== 'locked' && !reason) {
    throw new Error('กรุณาระบุเหตุผลการปลดล็อกงวดเพื่อบันทึกใน Audit Log ครับ');
  }
  const updates = {
    status: st,
    locked_by: st === 'locked' ? (actor || 'admin') : '',
    locked_at: st === 'locked' ? nowStr() : ''
  };
  repoUpdateRow(SHEETS.PAYROLL_PERIOD, period._rowIndex, updates);
  repoAppendAuditLog(actor || 'admin', 'CHANGE_PERIOD_STATUS', SHEETS.PAYROLL_PERIOD, yearMonth,
    { status: period.status }, updates, reason || ('เปลี่ยนสถานะงวดเป็น ' + st));
  if (st === 'locked') {
    if (typeof applyUniformDepositsOnLock === 'function') {
      applyUniformDepositsOnLock(yearMonth, actor);
    }
    if (typeof updateMonthlyAccountingSummary === 'function') {
      try { updateMonthlyAccountingSummary(yearMonth, actor); } catch (e) { Logger.log('auto accounting on lock skip: ' + e.message); }
    }
  }
  return Object.assign({}, period, updates);
}

/* ================= Holidays Management (Dashboard Settings) ================= */

function listHolidays() {
  return repoReadAll(SHEETS.HOLIDAYS).rows
    .filter(r => String(r.holiday_date || '').trim())
    .map(r => ({
      holiday_date: String(r.holiday_date || '').trim(),
      holiday_name: String(r.holiday_name || '').trim()
    }))
    .sort((a, b) => a.holiday_date.localeCompare(b.holiday_date));
}

/**
 * คำนวณ Attendance_Daily ใหม่เฉพาะเดือนที่มีข้อมูลคำนวณไว้แล้วและงวดยังไม่ถูกล็อก
 */
function safeRecomputeIfComputed(yearMonth) {
  try {
    if (!/^\d{4}-\d{2}$/.test(String(yearMonth || ''))) return false;
    const period = repoFindPeriod(yearMonth);
    if (period && String(period.status).toLowerCase() === 'locked') return false;
    const hasRows = repoReadAll(SHEETS.ATTENDANCE_DAILY).rows
      .some(r => String(r.work_date || '').indexOf(yearMonth) === 0);
    if (!hasRows) return false;
    recomputeDailyForMonth(yearMonth);
    return true;
  } catch (e) {
    Logger.log('safeRecomputeIfComputed skip: ' + e.message);
    return false;
  }
}

function addHoliday(holidayDate, holidayName, actor) {
  const dateStr = repoNormalizeDate(holidayDate);
  const nameStr = String(holidayName || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new Error('รูปแบบวันที่ไม่ถูกต้อง (ต้องเป็น yyyy-MM-dd)');
  if (!nameStr) throw new Error('กรุณาระบุชื่อวันหยุดครับ');

  const existing = repoReadAll(SHEETS.HOLIDAYS).rows.find(r => String(r.holiday_date || '').trim() === dateStr);
  if (existing) throw new Error('วันที่ ' + dateStr + ' มีอยู่ในรายการวันหยุดแล้วครับ (สามารถกดแก้ไขแทนได้)');

  repoAppendRow(SHEETS.HOLIDAYS, { holiday_date: dateStr, holiday_name: nameStr });
  repoAppendAuditLog(actor || 'admin', 'ADD_HOLIDAY', SHEETS.HOLIDAYS, dateStr, null,
    { holiday_date: dateStr, holiday_name: nameStr }, 'เพิ่มวันหยุดนักขัตฤกษ์จาก Dashboard');

  const recomputed = safeRecomputeIfComputed(dateStr.slice(0, 7));
  return { ok: true, recomputed: recomputed, holidays: listHolidays() };
}

function updateHoliday(oldDate, newDate, newName, actor) {
  const oldStr = repoNormalizeDate(oldDate);
  const newStr = repoNormalizeDate(newDate);
  const nameStr = String(newName || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(newStr)) throw new Error('รูปแบบวันที่ไม่ถูกต้อง (ต้องเป็น yyyy-MM-dd)');
  if (!nameStr) throw new Error('กรุณาระบุชื่อวันหยุดครับ');

  const rows = repoReadAll(SHEETS.HOLIDAYS).rows;
  const target = rows.find(r => String(r.holiday_date || '').trim() === oldStr);
  if (!target) throw new Error('ไม่พบวันหยุดวันที่ ' + oldStr + ' ในระบบครับ');

  if (newStr !== oldStr && rows.some(r => String(r.holiday_date || '').trim() === newStr)) {
    throw new Error('วันที่ ' + newStr + ' มีอยู่ในรายการวันหยุดแล้วครับ');
  }

  const before = { holiday_date: target.holiday_date, holiday_name: target.holiday_name };
  const after = { holiday_date: newStr, holiday_name: nameStr };
  repoUpdateRow(SHEETS.HOLIDAYS, target._rowIndex, after);
  repoAppendAuditLog(actor || 'admin', 'UPDATE_HOLIDAY', SHEETS.HOLIDAYS, newStr, before, after, 'แก้ไขวันหยุดนักขัตฤกษ์จาก Dashboard');

  const months = {};
  months[oldStr.slice(0, 7)] = true;
  months[newStr.slice(0, 7)] = true;
  let recomputed = false;
  Object.keys(months).forEach(ym => { if (safeRecomputeIfComputed(ym)) recomputed = true; });
  return { ok: true, recomputed: recomputed, holidays: listHolidays() };
}

function deleteHoliday(holidayDate, actor) {
  const dateStr = repoNormalizeDate(holidayDate);
  const rows = repoReadAll(SHEETS.HOLIDAYS).rows;
  const target = rows.find(r => String(r.holiday_date || '').trim() === dateStr);
  if (!target) throw new Error('ไม่พบวันหยุดวันที่ ' + dateStr + ' ในระบบครับ');

  repoDeleteRow(SHEETS.HOLIDAYS, target._rowIndex);
  repoAppendAuditLog(actor || 'admin', 'DELETE_HOLIDAY', SHEETS.HOLIDAYS, dateStr,
    { holiday_date: target.holiday_date, holiday_name: target.holiday_name }, null, 'ลบวันหยุดนักขัตฤกษ์จาก Dashboard');

  const recomputed = safeRecomputeIfComputed(dateStr.slice(0, 7));
  return { ok: true, recomputed: recomputed, holidays: listHolidays() };
}

/* ================= Absent / Missing-Scan LINE Reminder & Auto-Evening Trigger ================= */

function sendAbsentLineReminders(yearMonth, targetItems, actor) {
  let items = Array.isArray(targetItems) && targetItems.length ? targetItems : null;
  if (!items) {
    const ov = getMonthOverview(yearMonth);
    items = (ov.exceptions || []).filter(r => r.code === 'ABSENT' || r.code === 'ODD_SCAN');
  }
  if (!items.length) {
    return { sentCount: 0, skippedNoLine: 0, skippedNames: [], message: 'ไม่พบรายการขาดงานหรือลืมสแกนที่ต้องแจ้งเตือนครับ' };
  }

  const seen = {};
  let sentCount = 0;
  let skippedNoLine = 0;
  const skippedNames = [];

  items.forEach(it => {
    const empId = String(it.employee_id || '').trim();
    const wd = String(it.work_date || '').trim();
    if (!empId || !wd) return;
    const key = empId + '|' + wd;
    if (seen[key]) return;
    seen[key] = true;

    const detail = it.detail || (it.code === 'ODD_SCAN' ? 'พบการสแกนนิ้วไม่ครบ (เข้าหรือออกขาดหาย)' : 'ไม่พบข้อมูลสแกนนิ้วและยังไม่มีใบลาในระบบ');
    const res = notifyEmployeeAbsentReminder(empId, wd, detail);
    if (res && res.sent) {
      sentCount++;
      repoAppendAuditLog(actor || 'ADMIN', 'ABSENT_LINE_REMINDER', SHEETS.ATTENDANCE_DAILY, key,
        null, { employee_id: empId, work_date: wd, detail: detail }, 'ส่ง LINE เตือนพนักงานกรณีขาดงาน/ลืมสแกน');
    } else {
      skippedNoLine++;
      skippedNames.push(it.name || ('#' + empId));
    }
  });

  return {
    sentCount: sentCount,
    skippedNoLine: skippedNoLine,
    skippedNames: skippedNames
  };
}

function setAutoAbsentLineNotify(enabled, actor) {
  const on = !!enabled;
  repoSetSetting('AUTO_ABSENT_LINE_NOTIFY', on ? 'TRUE' : 'FALSE');

  // ลบ Trigger เดิมออกก่อนเสมอเพื่อไม่ให้ซ้ำ
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'runDailyAbsentReminderTrigger') {
      ScriptApp.deleteTrigger(t);
    }
  });

  if (on) {
    ScriptApp.newTrigger('runDailyAbsentReminderTrigger')
      .timeBased()
      .everyDays(1)
      .atHour(18)
      .create();
  }

  repoAppendAuditLog(actor || 'ADMIN', 'TOGGLE_AUTO_ABSENT_NOTIFY', SHEETS.SETTINGS, 'AUTO_ABSENT_LINE_NOTIFY',
    null, { enabled: on }, on ? 'เปิดส่ง LINE เตือนขาดงานอัตโนมัติเวลา 18:00 น.' : 'ปิดส่ง LINE เตือนขาดงานอัตโนมัติ');

  return { enabled: on };
}

/**
 * Trigger รายวันเวลา ~18:00 น. — แจ้งเตือนพนักงานทาง LINE เฉพาะวันที่ไม่มีสแกนนิ้วหรือสแกนไม่ครบในวันทำงานวันนี้
 */
function runDailyAbsentReminderTrigger() {
  const settings = repoGetSettings();
  if (String(settings.AUTO_ABSENT_LINE_NOTIFY || 'FALSE').toUpperCase() !== 'TRUE') return;

  const today = todayStr();
  if (isOffDay(today, repoGetHolidaySet())) return;

  const ym = today.slice(0, 7);
  const ov = getMonthOverview(ym);
  const todayItems = (ov.exceptions || []).filter(r =>
    String(r.work_date) === today && (r.code === 'ABSENT' || r.code === 'ODD_SCAN')
  );
  if (!todayItems.length) return;

  // กันส่งซ้ำในวันเดียวกัน (เช็กจาก Audit_Log)
  const auditRows = repoReadAll(SHEETS.AUDIT_LOG).rows;
  const alreadySent = new Set(
    auditRows
      .filter(a => String(a.action) === 'ABSENT_LINE_REMINDER' && String(a.target_id || '').indexOf('|' + today) !== -1)
      .map(a => String(a.target_id))
  );

  const toSend = todayItems.filter(r => !alreadySent.has(String(r.employee_id) + '|' + today));
  if (!toSend.length) return;

  sendAbsentLineReminders(ym, toSend, 'AUTO_TRIGGER');
}

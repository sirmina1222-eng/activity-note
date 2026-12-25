/**********************************************************************
 * 학급 활동소감 · 피드백 시스템 — Apps Script 백엔드 (Code.gs)
 * -------------------------------------------------------------------
 * 1) 이 파일 전체를 구글 스프레드시트 [확장 프로그램 > Apps Script]에
 *    붙여넣고 저장합니다. (기존 코드가 있으면 모두 지우고 붙여넣기)
 * 2) 교사 PIN(숫자 6자리)을 설정합니다. ('000000'·'111111'·'123456' 같은 쉬운 값은 거부)
 *    → 스프레드시트 메뉴 [활동소감 > 2) 선생님 PIN 설정] / 웹앱 [명렬·설정 > 교사 PIN 변경]
 *    → 또는 스크립트 편집기에서 setTeacherPin('482913') 를 한 번 실행
 *    PIN은 스크립트 속성에 솔트(SHA-256 해시)로만 저장되며, PIN을 바꾸면 기존 교사 로그인 토큰이 모두 무효화됩니다.
 *    CONFIG.TEACHER_PIN 은 아직 PIN을 한 번도 설정하지 않았을 때만 쓰이는 기본값입니다.
 * 3) [배포 > 새 배포] → 웹 앱
 *      - 실행 계정: 나(선생님)
 *      - 액세스 권한: 모든 사용자
 *    → 웹 앱 URL(.../exec)을 복사해 웹앱 [선생님 > 명렬·설정]에 붙여넣습니다.
 *
 * ※ 이 파일에는 학생 실명·학교명·시트 ID가 들어 있지 않습니다.
 * ※ 스프레드시트 [활동소감] 메뉴 → '1) 시트·폴더 초기 설정'을 한 번 실행하면
 *    헤더 서식·드롭다운·사진 폴더가 자동으로 준비됩니다. (실행하지 않아도 동작함)
 **********************************************************************/

const CONFIG = {
  // 아직 교사 PIN을 설정하지 않았을 때만 쓰이는 기본값(권장하지 않음).
  // 실제 PIN은 스크립트 속성 TEACHER_PIN 에 해시(sha256$솔트$해시)로 저장됩니다. ('000000'·'123456' 사용 금지)
  TEACHER_PIN: '000000',
  TEACHER_PIN_MAX_FAILS: 5,        // 교사 PIN 연속 실패 허용 횟수
  TEACHER_PIN_LOCK_SEC: 300,       // 5회 실패 시 잠금 시간(초)
  ROSTER_SHEET: '학생명렬',
  ACTIVITY_SHEET: '활동목록',
  SUBMISSION_SHEET: '제출기록',
  PHOTO_FOLDER_NAME: '학급_활동근거_사진',
  TOKEN_HOURS: 12,                 // 로그인 유지 시간(시간)
  MAX_IMAGE_BYTES: 4 * 1024 * 1024, // 첨부 사진 최대 용량(약 4MB)
  TZ: 'Asia/Seoul'
};

// ※ 새 열(학년·반·번호 / 공개학급)은 항상 기존 열 뒤에 덧붙입니다(기존 열 위치·데이터 유지).
const ROSTER_HEADERS = ['학번', '이름', 'PIN해시', '등록일시', '전달사항', '전달수정일시', '학년', '반', '번호'];
const NOTICE_MAX = 300;            // 선생님 전달사항(학생별) 최대 글자 수
const ACTIVITY_HEADERS = ['활동ID', '활동일', '영역', '활동제목', '안내문', '질문JSON', '공개여부', '생성일시', '공개학급'];
const SUBMISSION_HEADERS = ['기록ID', '활동ID', '활동일', '활동제목', '학번', '이름', '답변JSON', '답변요약텍스트',
  '첨부이미지URL', 'Drive파일ID', '상태', '교사주석', '수정일시', '참여여부', '검토여부', '검토일시'];

const AREAS = ['자율', '진로', '동아리', '행발'];
const VISIBILITIES = ['공개', '숨김'];
const STATUSES = ['제출', '보완요청', '재제출', '완료'];
const PARTICIPATIONS = ['참여', '불참', '참여대상'];
const REVIEWS = ['미검토', '검토완료'];

/* ============================ 웹 요청 진입점 ============================ */

/** GET(쿼리스트링·JSONP)으로 허용하는 비민감 조회 전용 액션.
 *  인증·쓰기·토큰이 필요한 요청(teacherAuth, teacherChangePin, studentAuth, studentSubmit,
 *  saveActivity 등)은 모두 POST 전용이며, GET으로 들어오면 거부합니다. */
const GET_ALLOWED_ACTIONS = ['ping', 'teacherAuthStatus', 'studentCheck'];

function doGet(e) {
  const p = (e && e.parameter) || {};
  const action = p.action || 'ping';
  if (GET_ALLOWED_ACTIONS.indexOf(action) < 0) {
    return respond_(err_('이 요청은 POST 방식으로만 보낼 수 있습니다.', 'METHOD_NOT_ALLOWED'), p.callback);
  }
  const params = paramsFromQuery_(p);
  return respond_(route_(action, params), p.callback);
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { body = {}; }
  const action = body.action || 'ping';
  const params = body.params || body;
  return respond_(route_(action, params), body.callback);
}

function paramsFromQuery_(p) {
  const out = {};
  if (p.payload) {
    try { Object.assign(out, JSON.parse(p.payload)); } catch (err) { /* ignore */ }
  }
  Object.keys(p).forEach(function (k) {
    if (k !== 'action' && k !== 'payload' && k !== 'callback') out[k] = p[k];
  });
  return out;
}

function respond_(res, callback) {
  const json = JSON.stringify(res);
  if (callback) {
    const safe = String(callback).replace(/[^A-Za-z0-9_$]/g, '');
    return ContentService.createTextOutput(safe + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function route_(action, params) {
  try {
    switch (action) {
      case 'ping': return ping_();
      case 'studentCheck': return studentCheck_(params);
      case 'studentAuth': return studentAuth_(params);
      case 'studentGetData': return studentGetData_(params);
      case 'studentSubmit': return studentSubmit_(params);
      case 'studentGetImage': return studentGetImage_(params);
      case 'teacherAuth': return teacherAuth_(params);
      case 'teacherAuthStatus': return teacherAuthStatus_(params);
      case 'teacherChangePin': return teacherChangePin_(params);
      case 'teacherGetAll': return teacherGetAll_(params);
      case 'setSettings': return setSettings_(params);
      case 'saveActivity': return saveActivity_(params);
      case 'setActivityVisibility': return setActivityVisibility_(params);
      case 'deleteActivity': return deleteActivity_(params);
      case 'importRoster': return importRoster_(params);
      case 'saveRoster': return saveRoster_(params);
      case 'deleteStudent': return deleteStudent_(params);
      case 'resetPin': return resetPin_(params);
      case 'saveStudentNotice': return saveStudentNotice_(params);
      case 'saveAnnotation': return saveAnnotation_(params);
      case 'setReview': return setReview_(params);
      case 'setParticipation': return setParticipation_(params);
      case 'getImageData': return getImageData_(params);
      default: return err_('알 수 없는 요청입니다: ' + action, 'UNKNOWN_ACTION');
    }
  } catch (err) {
    return err_((err && err.message) || '서버 오류가 발생했습니다.', (err && err.appCode) || 'ERROR');
  }
}

/* ============================ 공통 유틸 ============================ */

function ok_(extra) { return Object.assign({ ok: true }, extra || {}); }
function err_(message, code, meta) { return Object.assign({ ok: false, error: message, code: code || 'ERROR' }, meta || {}); }
function fail_(message, code) { const e = new Error(message); e.appCode = code || 'ERROR'; throw e; }

function nowStr_() { return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd HH:mm:ss'); }
function todayStr_() { return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd'); }
function cellStr_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TZ, 'yyyy-MM-dd HH:mm:ss');
  return String(v);
}
function dateStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TZ, 'yyyy-MM-dd');
  return cellStr_(v).trim().slice(0, 10);
}
function randId_(prefix, len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  const arr = Utilities.getUuid().replace(/-/g, '');
  for (let i = 0; i < (len || 4); i++) {
    const code = parseInt(arr.substr(i * 2, 2), 16);
    s += chars.charAt(code % chars.length);
  }
  return prefix + s;
}
function headerIndex_(headers, name) {
  for (let i = 0; i < headers.length; i++) if (String(headers[i]).trim() === name) return i;
  return -1;
}
function findCol_(headers, name) {
  const i = headerIndex_(headers, name);
  if (i < 0) fail_('시트에 "' + name + '" 열이 없습니다. setupSheets()를 실행해 주세요.', 'SHEET_COLUMN');
  return i;
}

function getScriptProps_() { return PropertiesService.getScriptProperties(); }

function getSecret_() {
  const props = getScriptProps_();
  let s = props.getProperty('APP_SECRET');
  if (!s) {
    s = Utilities.getUuid() + '-' + Utilities.getUuid();
    props.setProperty('APP_SECRET', s);
  }
  return s;
}

/* ============================ 보안 유틸 ============================ */

/** 상수 시간 문자열 비교(타이밍 차이 완화) */
function safeEqual_(a, b) {
  const x = String(a === null || a === undefined ? '' : a);
  const y = String(b === null || b === undefined ? '' : b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x.charCodeAt(i) ^ y.charCodeAt(i));
  return diff === 0;
}

function sha256Hex_(raw) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

/* ============================ 교사 PIN (해시 저장) ============================ */

/** TEACHER_PIN 저장 형식: sha256$<salt>$<hex> (salt + pin + APP_SECRET 을 SHA-256) */
function hashTeacherPin_(pin, salt) {
  return sha256Hex_(salt + ':' + pin + ':' + getSecret_());
}
function storeTeacherPinHash_(pin) {
  const salt = Utilities.getUuid().replace(/-/g, '');
  const stored = 'sha256$' + salt + '$' + hashTeacherPin_(pin, salt);
  getScriptProps_().setProperty('TEACHER_PIN', stored);
  return stored;
}
function parseTeacherPinHash_(stored) {
  const m = String(stored || '').trim().match(/^sha256\$([0-9a-f]{8,64})\$([0-9a-f]{64})$/i);
  return m ? { salt: m[1], hex: m[2].toLowerCase() } : null;
}

/** PIN 버전: 교사 PIN이 바뀔 때마다 +1 → 이전에 발급한 교사 토큰을 즉시 무효화 */
function getPinVersion_() {
  const v = parseInt(getScriptProps_().getProperty('PIN_VERSION') || '0', 10);
  return isNaN(v) ? 0 : v;
}
function bumpPinVersion_() {
  const next = getPinVersion_() + 1;
  getScriptProps_().setProperty('PIN_VERSION', String(next));
  return next;
}

/** 쉬운 6자리 PIN: 같은 숫자 반복(111111 등) · 이어지는 숫자(123456·654321·012345 등) */
function isWeakTeacherPinValue_(pin) {
  const p = String(pin || '').trim();
  if (!/^[0-9]{6}$/.test(p)) return false;
  if (/^([0-9])\1{5}$/.test(p)) return true;
  let inc = true, dec = true;
  for (let i = 1; i < 6; i++) {
    const d = p.charCodeAt(i) - p.charCodeAt(i - 1);
    if (d !== 1) inc = false;
    if (d !== -1) dec = false;
  }
  return inc || dec;
}
function weakTeacherPinMessage_(pin) {
  const p = String(pin || '').trim();
  if (p === '000000') return '000000은 사용할 수 없습니다. 다른 6자리 숫자를 입력해 주세요.';
  if (/^([0-9])\1{5}$/.test(p)) return '같은 숫자가 6번 반복되는 PIN은 사용할 수 없습니다. 다른 6자리 숫자를 입력해 주세요.';
  return '123456·654321처럼 이어지는 숫자는 너무 쉬운 비밀번호입니다. 다른 6자리 숫자를 사용해 주세요.';
}
function needsSixDigitPinFor_(pin) {
  const p = String(pin || '').trim();
  return !/^[0-9]{6}$/.test(p) || isWeakTeacherPinValue_(p);
}

/** 교사 PIN 규칙: 숫자 6자리, 반복·연속 숫자 같은 쉬운 값은 거부 */
function validateTeacherPin_(pin) {
  const p = String(pin || '').trim();
  if (!/^[0-9]{6}$/.test(p)) return { ok: false, message: '교사 PIN은 숫자 6자리로 입력해 주세요.' };
  if (isWeakTeacherPinValue_(p)) return { ok: false, message: weakTeacherPinMessage_(p) };
  return { ok: true, pin: p };
}

/** 입력 PIN 검증. 스크립트 속성에 구버전 평문이 남아 있으면 일치 시 즉시 해시로 1회 자동 이전한다. */
function verifyTeacherPin_(pin) {
  const candidate = String(pin || '').trim();
  if (!candidate) return { ok: false, source: 'none', migrated: false, needsSixDigitPin: false };
  const props = getScriptProps_();
  const saved = String(props.getProperty('TEACHER_PIN') || '').trim();
  if (!saved) {
    const cfg = String(CONFIG.TEACHER_PIN || '').trim();
    return { ok: safeEqual_(candidate, cfg), source: 'config', migrated: false, needsSixDigitPin: needsSixDigitPinFor_(candidate) };
  }
  const parsed = parseTeacherPinHash_(saved);
  if (parsed) {
    const h = hashTeacherPin_(candidate, parsed.salt);
    const matched = safeEqual_(h, parsed.hex);
    return { ok: matched, source: 'hash', migrated: false, needsSixDigitPin: matched ? needsSixDigitPinFor_(candidate) : false };
  }
  // 구버전 평문 저장값 → 일치하면 바로 해시로 바꿔 저장 (평문 제거)
  if (!safeEqual_(candidate, saved)) return { ok: false, source: 'legacy-plain', migrated: false, needsSixDigitPin: false };
  storeTeacherPinHash_(candidate);
  return { ok: true, source: 'legacy-plain', migrated: true, needsSixDigitPin: needsSixDigitPinFor_(candidate) };
}

/** 교사 PIN 을 해시로 저장하고 기존 토큰 버전을 올림 (선택 실행 함수 · 숫자 6자리 검증) */
function setTeacherPin(pin) {
  const v = validateTeacherPin_(pin);
  if (!v.ok) throw new Error(v.message + ' 사용법: setTeacherPin(\'482913\')');
  storeTeacherPinHash_(v.pin);
  bumpPinVersion_();
  clearPinFail_('tpinfail');
  return '교사 PIN(6자리)이 해시로 저장되었습니다. 이전에 로그인한 교사 토큰은 모두 만료됩니다.';
}

/* ============================ 토큰(로그인 유지) ============================ */

function makeToken_(role, sid) {
  const now = Date.now();
  const payload = { r: role, sid: sid || '', iat: now, exp: now + CONFIG.TOKEN_HOURS * 3600 * 1000 };
  if (role === 't') payload.v = getPinVersion_(); // PIN 변경 시 기존 교사 토큰 무효화
  const body = Utilities.base64EncodeWebSafe(JSON.stringify(payload));
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, getSecret_()));
  return body + '.' + sig;
}

function verifyToken_(token, role) {
  const t = String(token || '');
  const dot = t.indexOf('.');
  if (dot < 1) fail_('로그인이 필요합니다.', 'AUTH');
  const body = t.slice(0, dot);
  const sig = t.slice(dot + 1);
  const expect = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, getSecret_()));
  if (!safeEqual_(sig, expect)) fail_('로그인 정보가 올바르지 않습니다. 다시 로그인해 주세요.', 'AUTH');
  let payload;
  try { payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(body)).getDataAsString()); }
  catch (err) { fail_('로그인 정보를 읽을 수 없습니다.', 'AUTH'); }
  if (!payload || payload.exp < Date.now()) fail_('로그인이 만료되었습니다. 다시 로그인해 주세요.', 'AUTH_EXPIRED');
  if (payload.r !== role) fail_('접근 권한이 없습니다.', 'FORBIDDEN');
  if (role === 't') {
    // v가 없는 구버전 토큰은 0으로 간주 → PIN을 바꾸면 모두 무효화
    const tv = (payload.v === undefined || payload.v === null) ? 0 : Number(payload.v);
    if (tv !== getPinVersion_()) fail_('교사 PIN이 변경되었습니다. 다시 로그인해 주세요.', 'AUTH_EXPIRED');
  }
  return payload;
}

function hashPin_(studentId, pin) {
  return sha256Hex_(studentId + ':' + pin + ':' + getSecret_());
}

/* PIN 연속 실패 제한 */
function checkPinThrottle_(key) {
  const cache = CacheService.getScriptCache();
  const v = parseInt(cache.get(key) || '0', 10);
  if (v >= 5) fail_('비밀번호를 5회 잘못 입력했습니다. 5분 뒤 다시 시도해 주세요.', 'LOCKED');
  return { cache: cache, count: v };
}
function notePinFail_(state, key) {
  state.cache.put(key, String(state.count + 1), 300);
}
function clearPinFail_(key) {
  const cache = CacheService.getScriptCache();
  cache.remove(key);
  if (key === 'tpinfail') cache.remove('tpinlock_until'); // 잠금 만료 시각도 함께 초기화
}

/* 교사 PIN 연속 실패 횟수(tpinfail)·잠금 만료 시각(tpinlock_until) — CacheService, TTL 300초 */
function teacherPinStatus_() {
  const cache = CacheService.getScriptCache();
  const now = Date.now();
  let until = parseInt(cache.get('tpinlock_until') || '0', 10) || 0;
  let failCount = parseInt(cache.get('tpinfail') || '0', 10) || 0;
  const locked = until > now;
  if (!locked && until) {
    // 잠금 시간이 지났으면 잠금 표시를 지우고, 5회에 도달해 있던 횟수도 0으로 되돌림
    cache.remove('tpinlock_until');
    if (failCount >= CONFIG.TEACHER_PIN_MAX_FAILS) { cache.remove('tpinfail'); failCount = 0; }
  }
  const retryAfterSec = locked ? Math.max(1, Math.ceil((until - now) / 1000)) : 0;
  return { cache: cache, failCount: failCount, locked: locked, retryAfterSec: retryAfterSec };
}
function teacherPinMeta_(st) {
  const maxF = CONFIG.TEACHER_PIN_MAX_FAILS;
  const fc = st.failCount || 0;
  return {
    failCount: fc,
    maxFails: maxF,
    remaining: Math.max(0, maxF - fc),
    locked: !!st.locked,
    retryAfterSec: st.retryAfterSec || 0
  };
}
function fmtSecKo_(sec) {
  const s = Math.max(0, Math.ceil(Number(sec) || 0));
  const m = Math.floor(s / 60), r = s % 60;
  if (m > 0 && r > 0) return m + '분 ' + r + '초';
  if (m > 0) return m + '분';
  return r + '초';
}
function lockedTeacherPinErr_(st) {
  const lockTxt = fmtSecKo_(st.retryAfterSec);
  return err_('비밀번호를 ' + CONFIG.TEACHER_PIN_MAX_FAILS + '회 잘못 입력해 ' + fmtSecKo_(CONFIG.TEACHER_PIN_LOCK_SEC) + ' 동안 잠겼습니다. ' + lockTxt + ' 뒤 다시 시도해 주세요.', 'LOCKED', teacherPinMeta_(st));
}
/** 교사 PIN 실패 1회 기록 — 5회째면 300초 잠금. 실패 상태 메타를 함께 돌려줌 */
function failTeacherPin_() {
  const st = teacherPinStatus_();
  const maxF = CONFIG.TEACHER_PIN_MAX_FAILS;
  const fc = st.failCount + 1;
  if (fc >= maxF) {
    const until = Date.now() + CONFIG.TEACHER_PIN_LOCK_SEC * 1000;
    st.cache.put('tpinfail', String(fc), CONFIG.TEACHER_PIN_LOCK_SEC);
    st.cache.put('tpinlock_until', String(until), CONFIG.TEACHER_PIN_LOCK_SEC);
    const lockTxt = fmtSecKo_(CONFIG.TEACHER_PIN_LOCK_SEC);
    return err_('비밀번호를 ' + maxF + '회 잘못 입력해 ' + lockTxt + ' 동안 잠겼습니다. ' + lockTxt + ' 뒤 다시 시도해 주세요.', 'LOCKED',
      teacherPinMeta_({ failCount: fc, locked: true, retryAfterSec: CONFIG.TEACHER_PIN_LOCK_SEC }));
  }
  st.cache.put('tpinfail', String(fc), CONFIG.TEACHER_PIN_LOCK_SEC);
  return err_('교사 비밀번호가 올바르지 않습니다. (' + fc + '/' + maxF + '회 · ' + (maxF - fc) + '회 더 틀리면 ' + fmtSecKo_(CONFIG.TEACHER_PIN_LOCK_SEC) + ' 잠깁니다.)', 'AUTH',
    teacherPinMeta_({ failCount: fc, locked: false, retryAfterSec: 0 }));
}

/* ============================ 시트 읽기/쓰기 ============================ */

function getSS_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const firstRow = sh.getRange(1, 1, 1, Math.max(lastCol, headers.length)).getValues()[0].map(cellStr_);
  let changed = false;
  for (let i = 0; i < headers.length; i++) {
    if (firstRow[i] !== headers[i]) { firstRow[i] = headers[i]; changed = true; }
  }
  // 기존 헤더 뒤에 다른 내용이 있으면 건드리지 않음(앞쪽 헤더만 보정)
  if (changed) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers.slice()]);
  }
  return sh;
}

function readTable_(name, headersFallback) {
  const ss = getSS_();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ensureSheet_(ss, name, headersFallback);
  const values = sh.getDataRange().getValues();
  const headers = (values[0] || []).map(function (h) { return cellStr_(h).trim(); });
  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const arr = values[i];
    let empty = true;
    for (let j = 0; j < arr.length; j++) {
      if (arr[j] !== '' && arr[j] !== null && arr[j] !== undefined) { empty = false; break; }
    }
    if (empty) continue;
    const obj = {};
    for (let j = 0; j < headers.length; j++) obj[headers[j]] = arr[j];
    rows.push({ rowIndex: i + 1, data: obj });
  }
  return { sheet: sh, headers: headers, rows: rows };
}

/** 문자열을 서식 영향 없이(수식 해석 없이) 그대로 저장 */
function appendRowText_(sheet, arr) {
  const row = sheet.getLastRow() + 1;
  const range = sheet.getRange(row, 1, 1, arr.length);
  range.setNumberFormat('@');
  range.setValues([arr.map(function (v) { return v === null || v === undefined ? '' : String(v); })]);
  return row;
}

function writeRowText_(sheet, rowIndex, arr) {
  const range = sheet.getRange(rowIndex, 1, 1, arr.length);
  range.setNumberFormat('@');
  range.setValues([arr.map(function (v) { return v === null || v === undefined ? '' : String(v); })]);
}

function rowFromHeaders_(headers, map) {
  return headers.map(function (h) { return map[h] !== undefined && map[h] !== null ? String(map[h]) : ''; });
}

/* ============================ 명렬(학년·반·번호)·학급 유틸 ============================ */

function digitsOnly_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/[^0-9]/g, '');
}
function pad2_(v) {
  const s = digitsOnly_(v);
  return s.length >= 2 ? s : ('0' + s).slice(-2);
}
/** 숫자 부분 정규화: '01'·'1번'·'11반' → '1'·'1'·'11' (빈 값은 '') */
function normalizePartNum_(v) {
  const d = digitsOnly_(v);
  if (!d) return '';
  const n = parseInt(d, 10);
  return isNaN(n) ? '' : String(n);
}
/** 학번에서 학년·반·번호 추론: 11101(5자리)→1/11/1, 1101(4자리)→1/1/1, 101(3자리)→1/0/1 */
function parseStudentIdParts_(studentId) {
  const s = String(studentId || '').trim();
  if (!/^[0-9]{3,6}$/.test(s)) return { grade: '', classNo: '', number: '' };
  let g, c, n;
  if (s.length === 5) { g = s.slice(0, 1); c = s.slice(1, 3); n = s.slice(3, 5); }
  else if (s.length === 4) { g = s.slice(0, 1); c = s.slice(1, 2); n = s.slice(2, 4); }
  else if (s.length === 3) { g = s.slice(0, 1); c = s.slice(1, 2); n = s.slice(2, 3); }
  else { g = s.slice(0, 1); c = s.slice(1, 3); n = s.slice(3); } // 6자리: 학년1 + 반2 + 번호나머지
  const cn = normalizePartNum_(c), nn = normalizePartNum_(n);
  return { grade: normalizePartNum_(g), classNo: cn === '0' ? '' : cn, number: nn === '0' ? '' : nn };
}
/** 학번 자동 생성: 학년 + 2자리 반 + 2자리 번호 (1·11·1 → 11101, 1·6·5 → 10605) */
function makeStudentId_(grade, classNo, number) {
  const g = normalizePartNum_(grade), c = normalizePartNum_(classNo), n = normalizePartNum_(number);
  if (!g || !c || !n) return '';
  if (c.length > 2 || n.length > 2) return '';
  return g + pad2_(c) + pad2_(n);
}
/** 학급 키: 학년-반 (예: 1-11, 1-6) */
function rosterClassKey_(grade, classNo) {
  const g = normalizePartNum_(grade), c = normalizePartNum_(classNo);
  if (!g || !c) return '';
  return g + '-' + c;
}
function normalizeClassKey_(raw) {
  const m = String(raw === null || raw === undefined ? '' : raw).trim().match(/^([0-9]+)\s*[-–—]\s*([0-9]+)$/);
  if (!m) return '';
  const g = normalizePartNum_(m[1]), c = normalizePartNum_(m[2]);
  return (g && c) ? (g + '-' + c) : '';
}
function normalizeClassKeys_(list) {
  let arr = list;
  if (typeof arr === 'string') arr = arr.split(/[,;\s]+/);
  if (!Array.isArray(arr)) arr = [];
  const seen = {}, out = [];
  for (let i = 0; i < arr.length; i++) {
    const k = normalizeClassKey_(arr[i]);
    if (k && !seen[k]) { seen[k] = 1; out.push(k); }
  }
  out.sort(function (a, b) {
    const pa = a.split('-'), pb = b.split('-');
    return (parseInt(pa[0], 10) - parseInt(pb[0], 10)) || (parseInt(pa[1], 10) - parseInt(pb[1], 10));
  });
  return out;
}

/** 명렬 시트 행 → { studentId, grade, classNo, number, classKey, name, ... }
 *  학년·반·번호 열이 없거나 비어 있으면 학번에서 자동으로 추론(기존 데이터 100% 호환). */
function normalizeRosterRow_(d) {
  const studentId = cellStr_(d['학번']).trim();
  const parsed = parseStudentIdParts_(studentId);
  const grade = normalizePartNum_(d['학년']) || normalizePartNum_(parsed.grade);
  const classNo = normalizePartNum_(d['반']) || normalizePartNum_(parsed.classNo);
  const number = normalizePartNum_(d['번호']) || normalizePartNum_(parsed.number);
  const n = rosterNotice_(d);
  return {
    studentId: studentId,
    grade: grade, classNo: classNo, number: number,
    classKey: rosterClassKey_(grade, classNo),
    name: cellStr_(d['이름']).trim(),
    pinRegistered: !!cellStr_(d['PIN해시']).trim(),
    registeredAt: cellStr_(d['등록일시']),
    notice: n.notice,
    noticeUpdatedAt: n.noticeUpdatedAt
  };
}

/** 활동 공개 상태 — 공개여부('공개'/'숨김') + 공개학급('전체'/'숨김'/'1-6,1-11'/빈 값)
 *  기존 행처럼 공개학급이 비어 있으면 공개여부만으로 판정(하위 호환).
 *  공개여부가 '숨김'이면 학급 값과 관계없이 전체 숨김. */
function parseActivityVisibility_(visibilityRaw, classCellRaw) {
  const visibility = cellStr_(visibilityRaw).trim() === '숨김' ? '숨김' : '공개';
  const cell = cellStr_(classCellRaw).trim();
  if (visibility === '숨김') return { visibilityMode: 'none', visibility: '숨김', classes: [] };
  if (!cell || cell === '전체') return { visibilityMode: 'all', visibility: '공개', classes: [] };
  if (cell === '숨김' || cell === '없음') return { visibilityMode: 'none', visibility: '숨김', classes: [] };
  const keys = normalizeClassKeys_(cell);
  if (!keys.length) return { visibilityMode: 'all', visibility: '공개', classes: [] };
  return { visibilityMode: 'classes', visibility: '공개', classes: keys };
}
function activityClassCell_(mode, classes) {
  if (mode === 'none') return '숨김';
  if (mode === 'classes') {
    const keys = normalizeClassKeys_(classes);
    return keys.length ? keys.join(',') : '숨김';
  }
  return '전체';
}
/** 저장 요청의 공개 설정 정규화 (visibilityMode: all|none|classes, classes: ['1-6','1-11']) */
function normalizeActivityVisibilityInput_(a) {
  const src = a || {};
  let mode = String(src.visibilityMode || '').trim();
  let classes = normalizeClassKeys_(src.classes || src.publicClasses || src.classKeys || []);
  if (mode !== 'all' && mode !== 'none' && mode !== 'classes') {
    // 구버전 요청 호환: visibility('숨김') + classes 배열
    const vis = cellStr_(src.visibility).trim() === '숨김' ? '숨김' : '공개';
    mode = vis === '숨김' ? 'none' : (classes.length ? 'classes' : 'all');
  }
  if (mode === 'classes' && !classes.length) mode = 'none';
  return {
    visibilityMode: mode,
    visibility: mode === 'none' ? '숨김' : '공개',
    classes: mode === 'classes' ? classes : [],
    classCell: activityClassCell_(mode, classes)
  };
}
/** 활동 객체(normalizeActivity_ 결과·구버전 객체 모두) → 공개 상태 */
function activityVisibilityOf_(act) {
  if (!act) return { visibilityMode: 'none', visibility: '숨김', classes: [] };
  if (act.visibilityMode === 'all') return { visibilityMode: 'all', visibility: '공개', classes: [] };
  if (act.visibilityMode === 'none') return { visibilityMode: 'none', visibility: '숨김', classes: [] };
  if (act.visibilityMode === 'classes') {
    const keys = normalizeClassKeys_(act.classes || []);
    if (keys.length) return { visibilityMode: 'classes', visibility: '공개', classes: keys };
    return { visibilityMode: 'none', visibility: '숨김', classes: [] };
  }
  return parseActivityVisibility_(act.visibility, (act.classes || []).join(','));
}
/** 서버 측 접근 제어: 이 활동이 해당 학급(학년-반)에 공개되었는가 */
function isActivityVisibleToClass_(act, classKey) {
  const v = activityVisibilityOf_(act);
  if (v.visibilityMode === 'all') return true;
  if (v.visibilityMode === 'classes') {
    const key = normalizeClassKey_(classKey);
    return !!key && v.classes.indexOf(key) >= 0;
  }
  return false;
}

/** 휴지통으로 이동(복구 30일 가능) */
function trashFile_(fileId) {
  if (!fileId) return;
  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (err) { /* 이미 없으면 무시 */ }
}

/* ============================ 사진 폴더 ============================ */

function getPhotoFolder_() {
  const props = getScriptProps_();
  const savedId = props.getProperty('PHOTO_FOLDER_ID');
  if (savedId) {
    try { return DriveApp.getFolderById(savedId); } catch (err) { /* 아래에서 재생성 */ }
  }
  const it = DriveApp.getFoldersByName(CONFIG.PHOTO_FOLDER_NAME);
  let folder;
  if (it.hasNext()) folder = it.next();
  else folder = DriveApp.createFolder(CONFIG.PHOTO_FOLDER_NAME);
  try { folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (err) { /* 기본 비공개 */ }
  props.setProperty('PHOTO_FOLDER_ID', folder.getId());
  return folder;
}

/* ============================ 데이터 변환 ============================ */

function normalizeActivity_(row) {
  const d = row.data;
  let questions = [];
  try {
    const parsed = JSON.parse(cellStr_(d['질문JSON']) || '[]');
    if (Array.isArray(parsed)) {
      questions = parsed.map(function (q) { return typeof q === 'string' ? q : cellStr_(q && q.q); }).filter(function (q) { return q; });
    }
  } catch (err) { questions = []; }
  const vis = parseActivityVisibility_(d['공개여부'], d['공개학급']);
  return {
    id: cellStr_(d['활동ID']),
    date: dateStr_(d['활동일']),
    area: cellStr_(d['영역']) || '자율',
    title: cellStr_(d['활동제목']),
    guide: cellStr_(d['안내문']),
    questions: questions,
    visibility: vis.visibility,
    visibilityMode: vis.visibilityMode,
    classes: vis.classes,
    createdAt: cellStr_(d['생성일시'])
  };
}

function normalizeRecord_(row) {
  const d = row.data;
  let answers = [];
  try {
    const parsed = JSON.parse(cellStr_(d['답변JSON']) || '[]');
    if (Array.isArray(parsed)) {
      answers = parsed.map(function (a) {
        if (typeof a === 'string') return { q: '', a: a };
        return { q: cellStr_(a && a.q), a: cellStr_(a && a.a) };
      });
    }
  } catch (err) { answers = []; }
  return {
    recordId: cellStr_(d['기록ID']),
    activityId: cellStr_(d['활동ID']),
    activityDate: dateStr_(d['활동일']),
    activityTitle: cellStr_(d['활동제목']),
    studentId: cellStr_(d['학번']).trim(),
    name: cellStr_(d['이름']).trim(),
    answers: answers,
    hasImage: !!cellStr_(d['Drive파일ID']),
    imageUrl: cellStr_(d['첨부이미지URL']),
    status: cellStr_(d['상태']),
    teacherComment: cellStr_(d['교사주석']),
    updatedAt: cellStr_(d['수정일시']),
    participation: cellStr_(d['참여여부']),
    reviewed: cellStr_(d['검토여부']) === '검토완료' ? '검토완료' : '미검토',
    reviewedAt: cellStr_(d['검토일시'])
  };
}

/** 학생에게는 본인 기록에서 필요한 항목만 반환 (이미지 URL·파일ID 비노출) */
function studentRecord_(rec) {
  return {
    recordId: rec.recordId,
    activityId: rec.activityId,
    activityDate: rec.activityDate,
    activityTitle: rec.activityTitle,
    studentId: rec.studentId,
    name: rec.name,
    answers: rec.answers,
    hasImage: rec.hasImage,
    status: rec.status,
    teacherComment: rec.teacherComment,
    updatedAt: rec.updatedAt,
    participation: rec.participation,
    reviewed: rec.reviewed
  };
}

/* 선생님 전달사항(학생별) — 명렬 시트의 '전달사항'·'전달수정일시' 열에서 읽음 */
function rosterNotice_(d) {
  return { notice: cellStr_(d['전달사항']).trim(), noticeUpdatedAt: cellStr_(d['전달수정일시']) };
}

/** 명렬 시트에 '전달사항'·'전달수정일시'·'학년'·'반'·'번호' 열이 없으면 머리글만 뒤에 덧붙여 자동 업그레이드(기존 행·열은 그대로) */
function ensureRosterCols_(t) {
  const need = ['전달사항', '전달수정일시', '학년', '반', '번호'];
  const missing = need.filter(function (h) { return headerIndex_(t.headers, h) < 0; });
  if (missing.length) {
    const col = Math.max(t.headers.length, t.sheet.getLastColumn()) + 1;
    for (let i = 0; i < missing.length; i++) {
      const rg = t.sheet.getRange(1, col + i);
      rg.setNumberFormat('@');
      rg.setValue(missing[i]);
    }
    t = readTable_(CONFIG.ROSTER_SHEET, ROSTER_HEADERS);
  }
  ['학번', '이름', 'PIN해시'].forEach(function (h) { findCol_(t.headers, h); });
  return t;
}
/** 구버전 이름(전달사항 열 업그레이드) 호환 */
function ensureRosterNoticeCols_(t) { return ensureRosterCols_(t); }

/** 활동목록 시트에 '공개학급' 열이 없으면 머리글만 뒤에 덧붙임(기존 행은 빈 값 → 공개여부로 판정) */
function ensureActivityCols_(t) {
  if (headerIndex_(t.headers, '공개학급') < 0) {
    const col = Math.max(t.headers.length, t.sheet.getLastColumn()) + 1;
    const rg = t.sheet.getRange(1, col);
    rg.setNumberFormat('@');
    rg.setValue('공개학급');
    t = readTable_(CONFIG.ACTIVITY_SHEET, ACTIVITY_HEADERS);
  }
  findCol_(t.headers, '활동ID');
  return t;
}

function readActivities_() {
  const t = readTable_(CONFIG.ACTIVITY_SHEET, ACTIVITY_HEADERS);
  const list = t.rows.map(normalizeActivity_).filter(function (a) { return a.id; });
  list.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return 0;
  });
  return list;
}

function getActivityById_(id) {
  const list = readActivities_();
  for (let i = 0; i < list.length; i++) if (list[i].id === String(id)) return list[i];
  return null;
}

function buildSummary_(answers) {
  return answers.map(function (x, i) {
    return '[' + (i + 1) + '] ' + (x.q || '질문 ' + (i + 1)) + '\n' + (x.a || '');
  }).join('\n\n');
}

function lockOrFail_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail_('다른 요청을 처리 중입니다. 잠시 후 다시 시도해 주세요.', 'BUSY');
  return lock;
}

/* ============================ 학생 API ============================ */

function ping_() {
  return ok_({ app: 'activity-note', version: '1.0', time: nowStr_() });
}

function findRosterRow_(studentId) {
  const t = readTable_(CONFIG.ROSTER_SHEET, ROSTER_HEADERS);
  for (let i = 0; i < t.rows.length; i++) {
    if (cellStr_(t.rows[i].data['학번']).trim() === String(studentId).trim()) return { table: t, row: t.rows[i] };
  }
  return { table: t, row: null };
}

/* ============================ 앱 설정 (교사 제어) ============================ */

/** 학생이 처음 접속할 때 새 PIN을 스스로 등록할 수 있는지 여부 (기본 허용 = 기존 동작 유지) */
function getAllowNewStudentPin_() {
  const raw = getScriptProps_().getProperty('ALLOW_NEW_STUDENT_PIN');
  if (raw === null || raw === undefined || String(raw).trim() === '') return true;
  const s = String(raw).trim().toLowerCase();
  return !(s === 'false' || s === '0' || s === 'off' || s === 'n' || s === 'no');
}
function setAllowNewStudentPin_(allow) {
  getScriptProps_().setProperty('ALLOW_NEW_STUDENT_PIN', allow ? 'true' : 'false');
  return getAllowNewStudentPin_();
}
function settingsObj_() {
  return { allowNewStudentPin: getAllowNewStudentPin_() };
}

function studentCheck_(p) {
  const studentId = String(p.studentId || '').trim();
  const name = String(p.name || '').trim();
  if (!studentId || !name) return err_('학번과 이름을 모두 입력해 주세요.', 'INPUT');
  const found = findRosterRow_(studentId);
  const allow = getAllowNewStudentPin_();
  const nameMatches = !!found.row && cellStr_(found.row.data['이름']).trim() === name;
  if (!nameMatches) {
    // 없는 학번과 이름 불일치를 구분하지 않는다 (명렬 추측 방지)
    return ok_({ found: false, message: '학번 또는 이름을 다시 확인해 주세요.', allowNewStudentPin: allow });
  }
  // PIN 등록 여부(pinRegistered)는 인증 전에 돌려주지 않는다.
  return ok_({ found: true, allowNewStudentPin: allow });
}

function studentAuth_(p) {
  const studentId = String(p.studentId || '').trim();
  const name = String(p.name || '').trim();
  const pin = String(p.pin || '').trim();
  if (!studentId || !name) return err_('학번과 이름을 모두 입력해 주세요.', 'INPUT');
  if (!/^[0-9]{4}$/.test(pin)) return err_('PIN은 숫자 4자리로 입력해 주세요.', 'INPUT');

  const throttleKey = 'pin:' + studentId;
  // 실패 횟수 읽기→증가→쓰기를 락 안에서 처리해 동시 추측으로 5회 제한을 우회하지 못하게 함
  const lock = lockOrFail_();
  try {
    const throttle = checkPinThrottle_(throttleKey);
    const found = findRosterRow_(studentId);
    const lookupErr = '학번 또는 이름을 다시 확인해 주세요.';
    if (!found.row) { notePinFail_(throttle, throttleKey); return err_(lookupErr, 'AUTH'); }
    const row = found.row;
    if (cellStr_(row.data['이름']).trim() !== name) {
      notePinFail_(throttle, throttleKey);
      return err_(lookupErr, 'AUTH');
    }

    const stored = cellStr_(row.data['PIN해시']).trim();
    const hash = hashPin_(studentId, pin);
    const myNotice = rosterNotice_(row.data); // ★ 로그인한 본인의 전달사항만 반환

    if (!stored) {
      // 첫 접속: 입력한 PIN을 이 학생의 PIN으로 등록 (교사가 새 PIN 등록을 잠글 수 있음)
      if (!getAllowNewStudentPin_()) {
        return err_('지금은 새 PIN을 등록할 수 없습니다. 선생님께 문의해 주세요.', 'REG_CLOSED');
      }
      // 락 안에서 다시 읽어 최신 행 위치(rowIndex)·열 위치·시트를 사용한다 (행이 밀린 경우 엉뚱한 행에 쓰지 않도록)
      const recheck = findRosterRow_(studentId);
      if (!recheck.row) return err_(lookupErr, 'AUTH');
      const cur = cellStr_(recheck.row.data['PIN해시']).trim();
      if (cur) return err_('이미 PIN이 등록되어 있습니다. 본인이 설정한 PIN을 입력해 주세요.', 'AUTH');
      const rSheet = recheck.table.sheet;
      const rIdx = recheck.row.rowIndex;
      const rPinCol = findCol_(recheck.table.headers, 'PIN해시');
      const rRegCol = findCol_(recheck.table.headers, '등록일시');
      const rg = rSheet.getRange(rIdx, rPinCol + 1);
      rg.setNumberFormat('@'); rg.setValue(hash);
      const rg2 = rSheet.getRange(rIdx, rRegCol + 1);
      rg2.setNumberFormat('@'); rg2.setValue(nowStr_());
      clearPinFail_(throttleKey);
      return ok_({ firstTime: true, token: makeToken_('s', studentId), student: { studentId: studentId, name: name },
        notice: myNotice.notice, noticeUpdatedAt: myNotice.noticeUpdatedAt });
    }

    if (!safeEqual_(stored, hash)) {
      notePinFail_(throttle, throttleKey);
      return err_('PIN이 올바르지 않습니다. 다시 입력해 주세요.', 'AUTH');
    }
    clearPinFail_(throttleKey);
    return ok_({ firstTime: false, token: makeToken_('s', studentId), student: { studentId: studentId, name: name },
      notice: myNotice.notice, noticeUpdatedAt: myNotice.noticeUpdatedAt });
  } finally { lock.releaseLock(); }
}

function studentGetData_(p) {
  const sess = verifyToken_(p.token, 's');
  const sid = String(sess.sid);
  // ★ 서버 측 접근 제어: 로그인한 학생의 학급(학년-반)에 공개된 활동만 반환
  const rosterRow = findRosterRow_(sid).row;
  const me = rosterRow ? normalizeRosterRow_(rosterRow.data) : null;
  const myClassKey = me ? me.classKey : '';
  const activities = readActivities_().filter(function (a) { return isActivityVisibleToClass_(a, myClassKey); });
  const t = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
  // ★ 서버 측 데이터 격리: 토큰의 학번과 일치하는 기록만 반환
  const mine = t.rows.map(normalizeRecord_)
    .filter(function (r) { return r.studentId === sid; })
    .map(studentRecord_);
  // ★ 서버 측 격리: 토큰의 학번과 일치하는 본인 전달사항만 반환
  const myNotice = rosterRow ? rosterNotice_(rosterRow.data) : { notice: '', noticeUpdatedAt: '' };
  return ok_({
    student: {
      studentId: sid,
      grade: me ? me.grade : '', classNo: me ? me.classNo : '', number: me ? me.number : '',
      classKey: myClassKey
    },
    notice: myNotice.notice,
    noticeUpdatedAt: myNotice.noticeUpdatedAt,
    activities: activities.map(function (a) {
      return { id: a.id, date: a.date, area: a.area, title: a.title, guide: a.guide, questions: a.questions };
    }),
    submissions: mine
  });
}

function studentSubmit_(p) {
  const sess = verifyToken_(p.token, 's');
  const sid = String(sess.sid);
  const act = getActivityById_(p.activityId);
  if (!act) return err_('활동을 찾을 수 없습니다.', 'NOT_FOUND');
  // ★ 서버 측 접근 제어: 이 학생의 학급에 공개(숨김 아님)된 활동만 제출 허용
  const roster = findRosterRow_(sid);
  const me = roster.row ? normalizeRosterRow_(roster.row.data) : null;
  const myClassKey = me ? me.classKey : '';
  if (!isActivityVisibleToClass_(act, myClassKey)) return err_('현재 제출할 수 없는 활동입니다.', 'CLOSED');

  const inAnswers = Array.isArray(p.answers) ? p.answers : [];
  const answers = inAnswers.map(function (a, i) {
    return {
      q: String((a && a.q) || act.questions[i] || ('질문 ' + (i + 1))),
      a: String((a && a.a) || '').trim()
    };
  }).filter(function (a) { return a.a; });
  if (!answers.length) return err_('답변을 한 개 이상 작성해 주세요.', 'INPUT');

  // 명렬에서 이름 확인
  const myName = me ? me.name : cellStr_(p.name || '').trim();
  if (!myName) return err_('명렬에서 학생 정보를 찾을 수 없습니다.', 'AUTH');

  const lock = lockOrFail_();
  try {
    const t = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
    let existing = null;
    for (let i = 0; i < t.rows.length; i++) {
      const d = t.rows[i].data;
      if (cellStr_(d['활동ID']) === act.id && cellStr_(d['학번']).trim() === sid) { existing = t.rows[i]; break; }
    }

    let driveFileId = existing ? cellStr_(existing.data['Drive파일ID']) : '';
    let imageUrl = existing ? cellStr_(existing.data['첨부이미지URL']) : '';

    // 이미지 저장 (있을 때만)
    if (p.imageBase64) {
      let raw = String(p.imageBase64);
      if (raw.slice(0, 5) === 'data:') {
        const comma = raw.indexOf(',');
        if (comma > 0) raw = raw.slice(comma + 1);
      }
      raw = raw.replace(/\s/g, '');
      let mime = String(p.imageMime || 'image/jpeg').toLowerCase();
      if (!/^image\/(jpeg|jpg|png|webp)$/.test(mime)) mime = 'image/jpeg';
      if (mime === 'image/jpg') mime = 'image/jpeg';
      const bytes = Utilities.base64Decode(raw);
      if (bytes.length > CONFIG.MAX_IMAGE_BYTES) return err_('사진 용량이 너무 큽니다. 다시 첨부해 주세요.', 'TOO_LARGE');
      const folder = getPhotoFolder_();
      const ext = mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : 'jpg');
      const stamp = Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyyMMdd_HHmmss');
      const fileName = act.id + '_' + sid + '_' + stamp + '.' + ext;
      const file = folder.createFile(Utilities.newBlob(bytes, mime, fileName));
      try { file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (err2) { /* 폴더 기본 비공개 */ }
      if (driveFileId) trashFile_(driveFileId); // 이전 사진은 휴지통으로(30일 복구 가능)
      driveFileId = file.getId();
      imageUrl = file.getUrl();
    }

    const now = nowStr_();
    const answersJson = JSON.stringify(answers);
    const summary = buildSummary_(answers);
    let status = '제출';
    if (existing) {
      const prev = cellStr_(existing.data['상태']);
      if (prev === '보완요청' || prev === '완료' || prev === '재제출') status = '재제출';
    }

    let recordId;
    if (existing) {
      recordId = cellStr_(existing.data['기록ID']) || randId_('REC-', 6);
      const next = Object.assign({}, existing.data, {
        '기록ID': recordId, '활동ID': act.id, '활동일': act.date, '활동제목': act.title,
        '학번': sid, '이름': myName, '답변JSON': answersJson, '답변요약텍스트': summary,
        '첨부이미지URL': imageUrl, 'Drive파일ID': driveFileId, '상태': status,
        '수정일시': now, '참여여부': '참여', '검토여부': '미검토', '검토일시': ''
      });
      writeRowText_(t.sheet, existing.rowIndex, rowFromHeaders_(t.headers, next));
    } else {
      recordId = randId_('REC-', 6);
      const row = {
        '기록ID': recordId, '활동ID': act.id, '활동일': act.date, '활동제목': act.title,
        '학번': sid, '이름': myName, '답변JSON': answersJson, '답변요약텍스트': summary,
        '첨부이미지URL': imageUrl, 'Drive파일ID': driveFileId, '상태': status, '교사주석': '',
        '수정일시': now, '참여여부': '참여', '검토여부': '미검토', '검토일시': ''
      };
      appendRowText_(t.sheet, rowFromHeaders_(t.headers, row));
    }

    return ok_({
      updated: !!existing,
      record: studentRecord_({
        recordId: recordId, activityId: act.id, activityDate: act.date, activityTitle: act.title,
        studentId: sid, name: myName, answers: answers, hasImage: !!driveFileId,
        status: status, teacherComment: existing ? cellStr_(existing.data['교사주석']) : '',
        updatedAt: now, participation: '참여', reviewed: '미검토'
      })
    });
  } finally { lock.releaseLock(); }
}

function imageResponse_(record) {
  const fileId = record.driveFileId;
  if (!fileId) return err_('첨부된 사진이 없습니다.', 'NOT_FOUND');
  let file;
  try { file = DriveApp.getFileById(fileId); } catch (err) { return err_('사진 파일을 찾을 수 없습니다.', 'NOT_FOUND'); }
  const blob = file.getBlob();
  return ok_({ base64: Utilities.base64Encode(blob.getBytes()), mimeType: blob.getContentType() || 'image/jpeg' });
}

function studentGetImage_(p) {
  const sess = verifyToken_(p.token, 's');
  const sid = String(sess.sid);
  const t = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
  for (let i = 0; i < t.rows.length; i++) {
    const d = t.rows[i].data;
    if (cellStr_(d['기록ID']) === String(p.recordId)) {
      // ★ 본인 기록의 사진만 허용
      if (cellStr_(d['학번']).trim() !== sid) return err_('본인 사진만 볼 수 있습니다.', 'FORBIDDEN');
      return imageResponse_({ driveFileId: cellStr_(d['Drive파일ID']) });
    }
  }
  return err_('기록을 찾을 수 없습니다.', 'NOT_FOUND');
}

/* ============================ 교사 API ============================ */

function teacherAuth_(p) {
  const st = teacherPinStatus_();
  if (st.locked) return lockedTeacherPinErr_(st);
  const pin = String(p.pin || '').trim();
  if (!pin) return err_('비밀번호를 입력해 주세요.', 'INPUT', teacherPinMeta_(st));
  const v = verifyTeacherPin_(pin);
  // 전환 호환: 저장된 PIN 이 4자리(구버전)거나 쉬운 6자리여도 일치하면 로그인 허용 + 변경 경고
  if (!v.ok) return failTeacherPin_();
  clearPinFail_('tpinfail');
  const needsSixDigitPin = !!v.needsSixDigitPin;
  return ok_(Object.assign({
    token: makeToken_('t', ''),
    defaultPin: needsSixDigitPin,
    needsSixDigitPin: needsSixDigitPin
  }, teacherPinMeta_({ failCount: 0, locked: false, retryAfterSec: 0 })));
}

/** 로그인 화면에 표시할 실패 횟수·잠금 상태만 조회 (민감 정보 없음) */
function teacherAuthStatus_() {
  return ok_(teacherPinMeta_(teacherPinStatus_()));
}

/** 교사 PIN 변경 — 교사 토큰 필수 · 현재 PIN 실패는 로그인과 같은 tpinfail 로 카운트.
 *  성공 시 PIN_VERSION 을 올려 이전에 발급한 12시간 교사 토큰을 모두 무효화한다. */
function teacherChangePin_(p) {
  verifyToken_(p.token, 't');
  const st = teacherPinStatus_();
  if (st.locked) return lockedTeacherPinErr_(st);
  const currentPin = String(p.currentPin || '').trim();
  const newPin = String(p.newPin || '').trim();
  const confirmPin = String(p.confirmPin || '').trim();
  if (!currentPin) return err_('현재 비밀번호를 입력해 주세요.', 'INPUT', teacherPinMeta_(st));
  const cur = verifyTeacherPin_(currentPin);
  if (!cur.ok) return failTeacherPin_();
  // 현재 비밀번호가 맞았으면 실패 횟수 초기화
  clearPinFail_('tpinfail');
  const zeroMeta = teacherPinMeta_({ failCount: 0, locked: false, retryAfterSec: 0 });
  const v = validateTeacherPin_(newPin);
  if (!v.ok) return err_(v.message, 'INPUT', zeroMeta);
  if (newPin !== confirmPin) return err_('새 비밀번호 두 칸이 서로 다릅니다. 다시 확인해 주세요.', 'INPUT', zeroMeta);
  if (newPin === currentPin) return err_('현재 비밀번호와 다른 6자리 숫자로 바꿔 주세요.', 'INPUT', zeroMeta);
  storeTeacherPinHash_(newPin);
  bumpPinVersion_();
  clearPinFail_('tpinfail');
  return ok_(Object.assign({
    token: makeToken_('t', ''),
    defaultPin: false,
    needsSixDigitPin: false
  }, zeroMeta));
}

function teacherGetAll_(p) {
  verifyToken_(p.token, 't');
  const rt = readTable_(CONFIG.ROSTER_SHEET, ROSTER_HEADERS);
  const roster = rt.rows.map(function (r) { return normalizeRosterRow_(r.data); }).filter(function (s) { return s.studentId; });
  roster.sort(function (a, b) { return a.studentId.localeCompare(b.studentId, 'ko', { numeric: true }); });
  const classKeys = normalizeClassKeys_(roster.map(function (s) { return s.classKey; }).filter(function (k) { return k; }));

  const activities = readActivities_();
  const st = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
  const submissions = st.rows.map(normalizeRecord_)
    .filter(function (r) { return r.activityId && r.studentId; })
    .map(function (r) { const o = Object.assign({}, r); delete o.imageUrl; return o; });

  return ok_({ roster: roster, activities: activities, submissions: submissions, classes: classKeys, settings: settingsObj_() });
}

/** 교사 설정 저장 (교사 토큰 필수) — 학생 새 PIN 등록 허용/잠금 등 */
function setSettings_(p) {
  verifyToken_(p.token, 't');
  if (p.allowNewStudentPin !== undefined) setAllowNewStudentPin_(!!p.allowNewStudentPin);
  return ok_({ settings: settingsObj_() });
}

function cleanQuestions_(list) {
  let arr = list;
  if (typeof arr === 'string') { try { arr = JSON.parse(arr); } catch (err) { arr = []; } }
  if (!Array.isArray(arr)) arr = [];
  return arr.map(function (q) { return String(q || '').trim(); }).filter(function (q) { return q; });
}

function saveActivity_(p) {
  verifyToken_(p.token, 't');
  const a = p.activity || {};
  const date = String(a.date || '').trim();
  const title = String(a.title || '').trim();
  const area = AREAS.indexOf(String(a.area || '')) >= 0 ? String(a.area) : '자율';
  const vis = normalizeActivityVisibilityInput_(a);
  const guide = String(a.guide || '').trim();
  const questions = cleanQuestions_(a.questions);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err_('활동 날짜를 선택해 주세요.', 'INPUT');
  if (!title) return err_('활동 제목을 입력해 주세요.', 'INPUT');
  if (!questions.length) return err_('질문을 한 개 이상 입력해 주세요.', 'INPUT');

  const lock = lockOrFail_();
  try {
    let t = readTable_(CONFIG.ACTIVITY_SHEET, ACTIVITY_HEADERS);
    t = ensureActivityCols_(t);
    if (a.id) {
      for (let i = 0; i < t.rows.length; i++) {
        if (cellStr_(t.rows[i].data['활동ID']) === String(a.id)) {
          const next = Object.assign({}, t.rows[i].data, {
            '활동일': date, '영역': area, '활동제목': title, '안내문': guide,
            '질문JSON': JSON.stringify(questions),
            '공개여부': vis.visibility, '공개학급': vis.classCell
          });
          writeRowText_(t.sheet, t.rows[i].rowIndex, rowFromHeaders_(t.headers, next));
          // 제출기록의 활동일·활동제목 캐시도 함께 갱신
          const st = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
          for (let j = 0; j < st.rows.length; j++) {
            const d = st.rows[j].data;
            if (cellStr_(d['활동ID']) === String(a.id)) {
              const upd = Object.assign({}, d, { '활동일': date, '활동제목': title });
              writeRowText_(st.sheet, st.rows[j].rowIndex, rowFromHeaders_(st.headers, upd));
            }
          }
          return ok_({ activity: normalizeActivity_({ data: next }) });
        }
      }
    }
    const id = randId_('ACT-' + date.replace(/-/g, '') + '-', 4);
    const row = {
      '활동ID': id, '활동일': date, '영역': area, '활동제목': title, '안내문': guide,
      '질문JSON': JSON.stringify(questions), '공개여부': vis.visibility, '생성일시': nowStr_(),
      '공개학급': vis.classCell
    };
    appendRowText_(t.sheet, rowFromHeaders_(t.headers, row));
    return ok_({ activity: normalizeActivity_({ data: row }) });
  } finally { lock.releaseLock(); }
}

/** 활동의 학급별 공개 설정만 빠르게 변경 (활동 목록 카드의 원클릭 토글) */
function setActivityVisibility_(p) {
  verifyToken_(p.token, 't');
  const id = String(p.activityId || p.id || '').trim();
  if (!id) return err_('공개 설정을 바꿀 활동을 지정해 주세요.', 'INPUT');
  const mode = String(p.visibilityMode || p.mode || '').trim();
  if (mode !== 'all' && mode !== 'none' && mode !== 'classes') return err_('공개 설정 값이 올바르지 않습니다.', 'INPUT');
  const vis = normalizeActivityVisibilityInput_({ visibilityMode: mode, classes: p.classes || [] });
  const lock = lockOrFail_();
  try {
    let t = readTable_(CONFIG.ACTIVITY_SHEET, ACTIVITY_HEADERS);
    t = ensureActivityCols_(t);
    for (let i = 0; i < t.rows.length; i++) {
      if (cellStr_(t.rows[i].data['활동ID']) === id) {
        const next = Object.assign({}, t.rows[i].data, { '공개여부': vis.visibility, '공개학급': vis.classCell });
        writeRowText_(t.sheet, t.rows[i].rowIndex, rowFromHeaders_(t.headers, next));
        return ok_({ activity: normalizeActivity_({ data: next }) });
      }
    }
    return err_('활동을 찾을 수 없습니다.', 'NOT_FOUND');
  } finally { lock.releaseLock(); }
}

function deleteActivity_(p) {
  verifyToken_(p.token, 't');
  const id = String(p.activityId || p.id || '').trim();
  if (!id) return err_('삭제할 활동을 지정해 주세요.', 'INPUT');
  const lock = lockOrFail_();
  try {
    const at = readTable_(CONFIG.ACTIVITY_SHEET, ACTIVITY_HEADERS);
    let actRowIndex = -1;
    for (let i = 0; i < at.rows.length; i++) {
      if (cellStr_(at.rows[i].data['활동ID']) === id) { actRowIndex = at.rows[i].rowIndex; break; }
    }
    if (actRowIndex < 0) return err_('활동을 찾을 수 없습니다.', 'NOT_FOUND');

    const st = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
    const del = [];
    for (let i = 0; i < st.rows.length; i++) {
      if (cellStr_(st.rows[i].data['활동ID']) === id) {
        trashFile_(cellStr_(st.rows[i].data['Drive파일ID']));
        del.push(st.rows[i].rowIndex);
      }
    }
    del.sort(function (a, b) { return b - a; });
    for (let i = 0; i < del.length; i++) st.sheet.deleteRow(del[i]);
    at.sheet.deleteRow(actRowIndex);
    return ok_({ deletedSubmissions: del.length });
  } finally { lock.releaseLock(); }
}

/** 명렬 한 줄 파싱 — ① 학년\t반\t번호\t이름 4열(탭·쉼표·공백) ② 학번\t이름 2열(하위 호환) */
function parseRosterEntries_(text) {
  const lines = String(text || '').split(/\r?\n/);
  const entries = [];
  const skipped = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line) continue;
    let cells;
    if (rawLine.indexOf('\t') >= 0) cells = rawLine.split('\t').map(function (s) { return s.trim(); });
    else if (line.indexOf(',') >= 0) cells = line.split(',').map(function (s) { return s.trim(); });
    else cells = line.split(/\s+/);
    while (cells.length && cells[cells.length - 1] === '') cells.pop();
    if (!cells.length) continue;
    // 머리글 줄 건너뛰기 (학년·반·번호·이름 / 학번·이름 / grade·class·number·name)
    const low = cells.map(function (c) { return String(c || '').trim().toLowerCase(); });
    const hasNameH = low.some(function (c) { return /^(이름|성명|name|학생명)$/.test(c); });
    const hasNumH = low.some(function (c) { return /^(학년|반|번호|학번|grade|class|number|no\.?|#)$/.test(c); });
    if (hasNameH && hasNumH) continue;
    if (/^(학번|번호|no\.?|#)$/.test(low[0]) && /^(이름|성명|name)$/.test(low[1] || '')) continue;

    // ① 4열: 학년 / 반 / 번호 / 이름
    if (cells.length >= 4 && digitsOnly_(cells[0]) && digitsOnly_(cells[1]) && digitsOnly_(cells[2])) {
      const grade = normalizePartNum_(cells[0]);
      const classNo = normalizePartNum_(cells[1]);
      const number = normalizePartNum_(cells[2]);
      const name4 = cells.slice(3).join(' ').trim();
      const sid4 = makeStudentId_(grade, classNo, number);
      if (!grade || !classNo || !number || !name4) {
        skipped.push({ line: i + 1, text: line, reason: '학년·반·번호·이름을 모두 확인해 주세요.' });
        continue;
      }
      if (!sid4) {
        skipped.push({ line: i + 1, text: line, reason: '반·번호는 숫자 두 자리까지 입력할 수 있습니다.' });
        continue;
      }
      entries.push({ studentId: sid4, grade: grade, classNo: classNo, number: number, name: name4 });
      continue;
    }

    // ② 2열(하위 호환): 학번 / 이름
    let studentId, name2;
    if (cells.length >= 2) { studentId = cells[0].trim(); name2 = cells.slice(1).join(' ').trim(); }
    else {
      const m = line.match(/^(\S+)\s+(.+)$/);
      if (!m) { skipped.push({ line: i + 1, text: line, reason: '학번과 이름을 확인해 주세요.' }); continue; }
      studentId = m[1].trim(); name2 = m[2].trim();
    }
    if (!studentId || !name2) { skipped.push({ line: i + 1, text: line, reason: '학번과 이름을 확인해 주세요.' }); continue; }
    if (/^(학번|번호|no\.?|#)$/i.test(studentId) || /^(이름|성명|name)$/i.test(name2)) continue;
    // 1~2자리 숫자 '학번'이나 숫자만 있는 '이름'은 학생 줄이 아님(예: 학년·반만 붙여넣은 "1 11")
    if (/^[0-9]{1,2}$/.test(studentId) || !/[^0-9\s]/.test(name2)) {
      skipped.push({ line: i + 1, text: line, reason: '학번과 이름을 확인해 주세요.' });
      continue;
    }
    const parsed2 = parseStudentIdParts_(studentId);
    entries.push({
      studentId: studentId,
      grade: normalizePartNum_(parsed2.grade),
      classNo: normalizePartNum_(parsed2.classNo),
      number: normalizePartNum_(parsed2.number),
      name: name2
    });
  }
  return { entries: entries, skipped: skipped };
}

function importRoster_(p) {
  verifyToken_(p.token, 't');
  const parsed = parseRosterEntries_(String(p.text || ''));
  const entries = parsed.entries;
  if (!entries.length) return err_('등록할 학생이 없습니다. "학년\t반\t번호\t이름"(예: 1 11 1 홍길동) 또는 "10101 홍길동" 형식으로 한 줄에 한 명씩 입력해 주세요.', 'INPUT');

  const lock = lockOrFail_();
  try {
    let t = readTable_(CONFIG.ROSTER_SHEET, ROSTER_HEADERS);
    t = ensureRosterCols_(t);
    const map = {};
    for (let i = 0; i < t.rows.length; i++) map[cellStr_(t.rows[i].data['학번']).trim()] = t.rows[i];

    let added = 0, updated = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const cur = map[e.studentId];
      if (cur) {
        const next = Object.assign({}, cur.data, {
          '이름': e.name,
          '학년': e.grade || cellStr_(cur.data['학년']),
          '반': e.classNo || cellStr_(cur.data['반']),
          '번호': e.number || cellStr_(cur.data['번호'])
        });
        const changed = ['이름', '학년', '반', '번호'].some(function (h) {
          return cellStr_(cur.data[h]).trim() !== cellStr_(next[h]).trim();
        });
        if (changed) {
          writeRowText_(t.sheet, cur.rowIndex, rowFromHeaders_(t.headers, next));
          cur.data = next;
          updated++;
        }
      } else {
        const row = { '학번': e.studentId, '이름': e.name, 'PIN해시': '', '등록일시': '', '학년': e.grade, '반': e.classNo, '번호': e.number };
        const idx = appendRowText_(t.sheet, rowFromHeaders_(t.headers, row));
        map[e.studentId] = { rowIndex: idx, data: row };
        added++;
      }
    }
    return ok_({ added: added, updated: updated, total: Object.keys(map).length, skipped: parsed.skipped.length });
  } finally { lock.releaseLock(); }
}

/** 학생 1명 추가·수정 — 학년·반·번호·이름을 받아 학번을 정규화해 저장한다.
 *  · 수정 시 학년·반·번호를 바꾸지 않았으면 기존 학번(4자리 등)을 그대로 유지
 *  · 학번이 바뀌면 PIN 해시를 초기화하고(해시가 학번에 묶여 있음) 그 학생의 제출기록 학번·이름도 함께 이전 */
function saveRoster_(p) {
  verifyToken_(p.token, 't');
  const originalId = String(p.originalStudentId || '').trim();
  const name = String(p.name || '').trim();
  let grade = normalizePartNum_(p.grade);
  let classNo = normalizePartNum_(p.classNo);
  let number = normalizePartNum_(p.number);
  let studentId = String(p.studentId || '').trim();

  if (!grade || !classNo || !number) {
    const source = studentId || originalId;
    const parsed = parseStudentIdParts_(source);
    if (!parsed.grade || !parsed.classNo || !parsed.number) {
      return err_('학년·반·번호를 모두 입력해 주세요.', 'INPUT');
    }
    if (!grade) grade = normalizePartNum_(parsed.grade);
    if (!classNo) classNo = normalizePartNum_(parsed.classNo);
    if (!number) number = normalizePartNum_(parsed.number);
  }
  const madeId = makeStudentId_(grade, classNo, number);
  if (!madeId) return err_('학년·반·번호를 확인해 주세요. (반·번호는 숫자 두 자리까지)', 'INPUT');
  if (originalId) {
    const orig = parseStudentIdParts_(originalId);
    const sameParts = orig.grade === grade && orig.classNo === classNo && orig.number === number;
    studentId = sameParts ? originalId : madeId;
  } else {
    studentId = madeId;
  }
  if (!name) return err_('이름을 입력해 주세요.', 'INPUT');

  const lock = lockOrFail_();
  try {
    let t = readTable_(CONFIG.ROSTER_SHEET, ROSTER_HEADERS);
    t = ensureRosterCols_(t);

    let target = null, dup = null;
    for (let i = 0; i < t.rows.length; i++) {
      const sid = cellStr_(t.rows[i].data['학번']).trim();
      if (originalId && sid === originalId) target = t.rows[i];
      if (sid === studentId) dup = t.rows[i];
    }
    if (originalId && !target) return err_('수정할 학생을 명렬에서 찾을 수 없습니다.', 'NOT_FOUND');
    if (!originalId && dup) return err_('이미 등록된 학번(' + studentId + ')입니다. 기존 학생을 수정하거나 다른 번호를 입력해 주세요.', 'DUPLICATE');
    if (originalId && dup && dup.rowIndex !== target.rowIndex) return err_('이미 다른 학생이 쓰는 학번(' + studentId + ')입니다.', 'DUPLICATE');

    if (target) {
      const idChanged = studentId !== originalId;
      const next = Object.assign({}, target.data, { '학번': studentId, '이름': name, '학년': grade, '반': classNo, '번호': number });
      if (idChanged) { next['PIN해시'] = ''; next['등록일시'] = ''; }
      writeRowText_(t.sheet, target.rowIndex, rowFromHeaders_(t.headers, next));
      if (idChanged) {
        const st = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
        for (let j = 0; j < st.rows.length; j++) {
          const d = st.rows[j].data;
          if (cellStr_(d['학번']).trim() === originalId) {
            const upd = Object.assign({}, d, { '학번': studentId, '이름': name });
            writeRowText_(st.sheet, st.rows[j].rowIndex, rowFromHeaders_(st.headers, upd));
          }
        }
        clearPinFail_('pin:' + originalId);
        clearPinFail_('pin:' + studentId);
      }
      return ok_({ added: false, updated: true, pinReset: idChanged, student: normalizeRosterRow_(next) });
    }

    const row = { '학번': studentId, '이름': name, 'PIN해시': '', '등록일시': '', '학년': grade, '반': classNo, '번호': number };
    appendRowText_(t.sheet, rowFromHeaders_(t.headers, row));
    return ok_({ added: true, updated: false, pinReset: false, student: normalizeRosterRow_(row) });
  } finally { lock.releaseLock(); }
}

function deleteStudent_(p) {
  verifyToken_(p.token, 't');
  const sid = String(p.studentId || '').trim();
  if (!sid) return err_('학생을 지정해 주세요.', 'INPUT');
  const lock = lockOrFail_();
  try {
    const t = readTable_(CONFIG.ROSTER_SHEET, ROSTER_HEADERS);
    let rowIndex = -1;
    for (let i = 0; i < t.rows.length; i++) {
      if (cellStr_(t.rows[i].data['학번']).trim() === sid) { rowIndex = t.rows[i].rowIndex; break; }
    }
    if (rowIndex < 0) return err_('학생을 찾을 수 없습니다.', 'NOT_FOUND');
    const st = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
    const del = [];
    for (let i = 0; i < st.rows.length; i++) {
      if (cellStr_(st.rows[i].data['학번']).trim() === sid) {
        trashFile_(cellStr_(st.rows[i].data['Drive파일ID']));
        del.push(st.rows[i].rowIndex);
      }
    }
    del.sort(function (a, b) { return b - a; });
    for (let i = 0; i < del.length; i++) st.sheet.deleteRow(del[i]);
    t.sheet.deleteRow(rowIndex);
    return ok_({ deletedSubmissions: del.length });
  } finally { lock.releaseLock(); }
}

function resetPin_(p) {
  verifyToken_(p.token, 't');
  const sid = String(p.studentId || '').trim();
  const found = findRosterRow_(sid);
  if (!found.row) return err_('학생을 찾을 수 없습니다.', 'NOT_FOUND');
  const pinCol = findCol_(found.table.headers, 'PIN해시');
  const regCol = findCol_(found.table.headers, '등록일시');
  const r1 = found.table.sheet.getRange(found.row.rowIndex, pinCol + 1);
  r1.setNumberFormat('@'); r1.setValue('');
  const r2 = found.table.sheet.getRange(found.row.rowIndex, regCol + 1);
  r2.setNumberFormat('@'); r2.setValue('');
  clearPinFail_('pin:' + sid);
  return ok_({ studentId: sid });
}

/* 선생님 전달사항 저장 (교사 전용 · 학생별 최대 300자 · 빈 문자열이면 비움) */
function saveStudentNotice_(p) {
  verifyToken_(p.token, 't');
  const sid = String(p.studentId || '').trim();
  if (!sid) return err_('전달사항을 저장할 학생을 지정해 주세요.', 'INPUT');
  if (p.notice === undefined || p.notice === null) return err_('전달사항 내용을 보내 주세요.', 'INPUT');
  const notice = String(p.notice).replace(/\r\n?/g, '\n').trim();
  if (notice.length > NOTICE_MAX) {
    return err_('선생님 전달사항은 ' + NOTICE_MAX + '자까지 입력할 수 있습니다. (현재 ' + notice.length + '자)', 'NOTICE_TOO_LONG');
  }
  const lock = lockOrFail_();
  try {
    function findRow_(table) {
      for (let i = 0; i < table.rows.length; i++) {
        if (cellStr_(table.rows[i].data['학번']).trim() === sid) return table.rows[i];
      }
      return null;
    }
    let t = readTable_(CONFIG.ROSTER_SHEET, ROSTER_HEADERS);
    if (!findRow_(t)) return err_('명렬에서 학생을 찾을 수 없습니다.', 'NOT_FOUND'); // 명렬에 없는 학생이면 시트를 건드리지 않음
    t = ensureRosterNoticeCols_(t); // '전달사항'·'전달수정일시' 열이 없으면 머리글만 덧붙임
    const row = findRow_(t);
    if (!row) return err_('명렬에서 학생을 찾을 수 없습니다.', 'NOT_FOUND');
    const updatedAt = notice ? nowStr_() : '';
    const next = Object.assign({}, row.data, { '전달사항': notice, '전달수정일시': updatedAt });
    writeRowText_(t.sheet, row.rowIndex, rowFromHeaders_(t.headers, next));
    return ok_({ studentId: sid, notice: notice, noticeUpdatedAt: updatedAt });
  } finally { lock.releaseLock(); }
}

function findRecordRow_(t, recordId) {
  for (let i = 0; i < t.rows.length; i++) {
    if (cellStr_(t.rows[i].data['기록ID']) === String(recordId)) return t.rows[i];
  }
  return null;
}

function saveAnnotation_(p) {
  verifyToken_(p.token, 't');
  const lock = lockOrFail_();
  try {
    const t = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
    const row = findRecordRow_(t, p.recordId);
    if (!row) return err_('제출 기록을 찾을 수 없습니다.', 'NOT_FOUND');
    const now = nowStr_();
    const next = Object.assign({}, row.data);
    if (p.comment !== undefined) next['교사주석'] = String(p.comment || '').trim();
    const status = String(p.status || '').trim();
    if (status && STATUSES.indexOf(status) >= 0) next['상태'] = status;
    // 보완요청·완료 처리는 '검토완료'로 자동 기록
    if ((status === '보완요청' || status === '완료') && p.reviewed !== false) {
      next['검토여부'] = '검토완료';
      next['검토일시'] = now;
    }
    next['수정일시'] = now;
    writeRowText_(t.sheet, row.rowIndex, rowFromHeaders_(t.headers, next));
    return ok_({ record: normalizeRecord_({ data: next }) });
  } finally { lock.releaseLock(); }
}

function setReview_(p) {
  verifyToken_(p.token, 't');
  const lock = lockOrFail_();
  try {
    const t = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
    const row = findRecordRow_(t, p.recordId);
    if (!row) return err_('제출 기록을 찾을 수 없습니다.', 'NOT_FOUND');
    const reviewed = !!p.reviewed;
    const next = Object.assign({}, row.data, {
      '검토여부': reviewed ? '검토완료' : '미검토',
      '검토일시': reviewed ? nowStr_() : ''
    });
    writeRowText_(t.sheet, row.rowIndex, rowFromHeaders_(t.headers, next));
    const rec = normalizeRecord_({ data: next });
    return ok_({ record: Object.assign({}, rec, { imageUrl: undefined }) });
  } finally { lock.releaseLock(); }
}

function hasAnswers_(d) {
  const json = cellStr_(d['답변JSON']).trim();
  if (json && json !== '[]' && json !== '{}') {
    try {
      const a = JSON.parse(json);
      if (Array.isArray(a) && a.some(function (x) { return String((x && x.a) || '').trim(); })) return true;
    } catch (err) { return true; }
  }
  return !!cellStr_(d['Drive파일ID']).trim();
}

function setParticipation_(p) {
  verifyToken_(p.token, 't');
  const activityId = String(p.activityId || '').trim();
  const studentId = String(p.studentId || '').trim();
  let participation = String(p.participation || '').trim();
  if (PARTICIPATIONS.indexOf(participation) < 0) return err_('참여 상태 값이 올바르지 않습니다.', 'INPUT');

  const lock = lockOrFail_();
  try {
    const t = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
    let existing = null;
    for (let i = 0; i < t.rows.length; i++) {
      const d = t.rows[i].data;
      if (cellStr_(d['활동ID']) === activityId && cellStr_(d['학번']).trim() === studentId) { existing = t.rows[i]; break; }
    }

    if (existing) {
      // 참여대상으로 되돌릴 때: 답안·사진이 없는 껍데기 행이면 행 자체를 삭제(미제출 상태로 복귀)
      if (participation === '참여대상' && !hasAnswers_(existing.data)) {
        t.sheet.deleteRow(existing.rowIndex);
        return ok_({ deleted: true, participation: '' });
      }
      let value = participation;
      if (participation === '참여대상' && hasAnswers_(existing.data)) value = '참여';
      const next = Object.assign({}, existing.data, { '참여여부': value });
      writeRowText_(t.sheet, existing.rowIndex, rowFromHeaders_(t.headers, next));
      const rec = normalizeRecord_({ data: next });
      return ok_({ deleted: false, record: Object.assign({}, rec, { imageUrl: undefined }) });
    }

    if (participation === '참여대상') return ok_({ deleted: true, participation: '' });

    const act = getActivityById_(activityId);
    if (!act) return err_('활동을 찾을 수 없습니다.', 'NOT_FOUND');
    const roster = findRosterRow_(studentId);
    if (!roster.row) return err_('명렬에서 학생을 찾을 수 없습니다.', 'NOT_FOUND');
    const name = cellStr_(roster.row.data['이름']).trim();
    const now = nowStr_();
    const row = {
      '기록ID': randId_('REC-', 6), '활동ID': act.id, '활동일': act.date, '활동제목': act.title,
      '학번': studentId, '이름': name, '답변JSON': '[]', '답변요약텍스트': '',
      '첨부이미지URL': '', 'Drive파일ID': '', '상태': '', '교사주석': '',
      '수정일시': now, '참여여부': participation, '검토여부': '미검토', '검토일시': ''
    };
    appendRowText_(t.sheet, rowFromHeaders_(t.headers, row));
    const rec = normalizeRecord_({ data: row });
    return ok_({ deleted: false, record: Object.assign({}, rec, { imageUrl: undefined }) });
  } finally { lock.releaseLock(); }
}

function getImageData_(p) {
  verifyToken_(p.token, 't');
  const t = readTable_(CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);
  const row = findRecordRow_(t, p.recordId);
  if (!row) return err_('기록을 찾을 수 없습니다.', 'NOT_FOUND');
  return imageResponse_({ driveFileId: cellStr_(row.data['Drive파일ID']) });
}

/* ============================ 시트·폴더 초기 설정 ============================ */

function setupSheets() {
  const ss = getSS_();
  getSecret_(); // 앱 비밀키 고정 생성 (PIN 해시·토큰에 사용)

  const roster = ensureSheet_(ss, CONFIG.ROSTER_SHEET, ROSTER_HEADERS);
  const acts = ensureSheet_(ss, CONFIG.ACTIVITY_SHEET, ACTIVITY_HEADERS);
  const subs = ensureSheet_(ss, CONFIG.SUBMISSION_SHEET, SUBMISSION_HEADERS);

  styleSheet_(roster, CONFIG.ROSTER_SHEET, [
    { header: '학번', width: 100 }, { header: '이름', width: 120 },
    { header: 'PIN해시', width: 300 }, { header: '등록일시', width: 170 },
    { header: '전달사항', width: 300 }, { header: '전달수정일시', width: 170 },
    { header: '학년', width: 60 }, { header: '반', width: 60 }, { header: '번호', width: 60 }
  ], [
    { header: '학번', values: null, note: '학년+2자리 반+2자리 번호로 자동 생성된 학번입니다(예: 1학년 11반 1번 → 11101). 학생 로그인에 쓰입니다.' },
    { header: '이름', values: null }, { header: 'PIN해시', values: null, note: '학생이 처음 설정한 PIN의 해시값입니다. 직접 수정하지 마세요. (PIN 초기화: 웹앱 > 명렬·설정)' },
    { header: '등록일시', values: null },
    { header: '전달사항', values: null, note: '학생별 선생님 전달사항(최대 300자). 학생 화면 맨 위에 표시됩니다. 웹앱 [선생님 > 전달사항]에서 편집하세요.' },
    { header: '전달수정일시', values: null, note: '전달사항을 마지막으로 저장한 일시 (자동 기록)' },
    { header: '학년', values: null, note: '학년(숫자). 비어 있으면 학번에서 자동으로 추론합니다.' },
    { header: '반', values: null, note: '반(숫자). 비어 있으면 학번에서 자동으로 추론합니다.' },
    { header: '번호', values: null, note: '번호(숫자). 비어 있으면 학번에서 자동으로 추론합니다.' }
  ]);

  styleSheet_(acts, CONFIG.ACTIVITY_SHEET, [
    { header: '활동ID', width: 170 }, { header: '활동일', width: 110 }, { header: '영역', width: 80 },
    { header: '활동제목', width: 240 }, { header: '안내문', width: 300 }, { header: '질문JSON', width: 340 },
    { header: '공개여부', width: 90 }, { header: '생성일시', width: 170 }, { header: '공개학급', width: 140 }
  ], [
    { header: '영역', values: AREAS }, { header: '공개여부', values: VISIBILITIES },
    { header: '활동일', values: null, note: 'YYYY-MM-DD 형식' },
    { header: '질문JSON', values: null, note: '["질문1","질문2", ...] 형태 — 웹앱 [활동 관리]에서 편집하는 것을 권장' },
    { header: '공개학급', values: null, note: '전체 = 모든 학급 공개 / 숨김 = 전체 숨김 / 1-6,1-11 = 쉼표로 구분한 학급만 공개. 비워 두면 공개여부만 따릅니다(기존 행 호환).' }
  ]);

  styleSheet_(subs, CONFIG.SUBMISSION_SHEET, [
    { header: '기록ID', width: 150 }, { header: '활동ID', width: 170 }, { header: '활동일', width: 105 },
    { header: '활동제목', width: 200 }, { header: '학번', width: 85 }, { header: '이름', width: 95 },
    { header: '답변JSON', width: 320 }, { header: '답변요약텍스트', width: 320 }, { header: '첨부이미지URL', width: 220 },
    { header: 'Drive파일ID', width: 200 }, { header: '상태', width: 95 }, { header: '교사주석', width: 280 },
    { header: '수정일시', width: 160 }, { header: '참여여부', width: 90 }, { header: '검토여부', width: 90 },
    { header: '검토일시', width: 160 }
  ], [
    { header: '상태', values: STATUSES, note: '제출 → (교사) 보완요청 / 완료 → (학생 재제출) 재제출' },
    { header: '참여여부', values: PARTICIPATIONS, note: '제출하면 자동 참여 · 참여하지 않은 학생은 불참 · 되돌리면 참여대상' },
    { header: '검토여부', values: REVIEWS, note: '선생님이 답안을 읽고 확인했는지 여부' }
  ]);

  const folder = getPhotoFolder_();
  return {
    ok: true,
    message: '초기 설정 완료',
    photoFolderId: folder.getId(),
    photoFolderName: folder.getName()
  };
}

function styleSheet_(sh, name, widths, validations) {
  const lastCol = sh.getLastColumn();
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(cellStr_);
  // 머리글 서식
  const head = sh.getRange(1, 1, 1, lastCol);
  head.setBackground('#215C52').setFontColor('#FFFFFF').setFontWeight('bold')
    .setHorizontalAlignment('center').setVerticalAlignment('middle');
  sh.setRowHeight(1, 34);
  sh.setFrozenRows(1);
  // 본문 서식(텍스트) + 줄바꿈
  if (sh.getMaxRows() > 1) {
    const body = sh.getRange(2, 1, sh.getMaxRows() - 1, lastCol);
    body.setNumberFormat('@').setVerticalAlignment('top');
  }
  widths.forEach(function (w) {
    const i = headers.indexOf(w.header);
    if (i >= 0) sh.setColumnWidth(i + 1, w.width);
  });
  validations.forEach(function (v) {
    const i = headers.indexOf(v.header);
    if (i < 0) return;
    const cell = sh.getRange(1, i + 1);
    if (v.note) cell.setNote(v.note);
    if (v.values && v.values.length) {
      const rule = SpreadsheetApp.newDataValidation().requireValueInList(v.values, true)
        .setAllowInvalid(true).build();
      sh.getRange(2, i + 1, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(rule);
    }
  });
  // 머리글 메모가 남아있는지와 무관하게 자동 필터는 사용하지 않음(학생 데이터와 섞임 방지)
}

/* ============================ 스프레드시트 메뉴 ============================ */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('활동소감')
    .addItem('1) 시트·폴더 초기 설정', 'setupSheets')
    .addItem('2) 선생님 PIN 설정', 'promptTeacherPin')
    .addItem('3) 근거 사진 폴더 열기', 'showPhotoFolder')
    .addToUi();
}

function promptTeacherPin() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('선생님 PIN 설정', '새로 사용할 교사 비밀번호(숫자 6자리)를 입력하세요. (000000·123456은 사용할 수 없습니다):', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() === ui.Button.OK) {
    const pin = String(res.getResponseText() || '').trim();
    const v = validateTeacherPin_(pin);
    if (!v.ok) { ui.alert(v.message); return; }
    setTeacherPin(v.pin);
    ui.alert('교사 PIN(6자리)이 저장되었습니다. (Code.gs의 TEACHER_PIN 상수보다 이 값이 우선 적용됩니다)');
  }
}

function showPhotoFolder() {
  const folder = getPhotoFolder_();
  SpreadsheetApp.getUi().alert('근거 사진 폴더: ' + folder.getName() + '\n' + folder.getUrl() + '\n\n공유 범위는 비공개(선생님 계정만)로 유지하세요.');
}

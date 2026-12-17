/**
 * 한나의 정리 서재 · 서버 (Google Apps Script)
 * 파일은 내 구글 드라이브의 "정리 서재 보관함" 폴더에 저장되고, 앱은 내가 정한 코드로만 열립니다.
 * 배포: 배포 > 새 배포 > 유형 "웹 앱" > 실행 계정 "나" > 액세스 권한 "모든 사용자"
 */
var ROOT_NAME = '정리 서재 보관함';
var CATS = { love: '연애', money: '재테크', work: '업무', mi: '자기관리(미)', jin: '자기관리(진)', seon: '자기관리(선)' };
var PARTS = '_큰 파일 조각';
var THUMBS = '_표지';
var MAX_B64 = 12 * 1024 * 1024;   // 한 번에 받는 조각의 최대 길이(base64 글자 수)
var MAX_FAILS = 8;                // 코드를 이만큼 틀리면
var LOCK_MIN = 15;                // 이 시간(분) 동안 잠급니다

function doGet() { return out_({ ok: true, app: 'seojae' }); }

function doPost(e) {
  var res;
  try {
    res = route_(JSON.parse(e.postData.contents));
  } catch (err) {
    res = { ok: false, error: (err && err.code) || 'server', message: String((err && err.message) || err) };
  }
  return out_(res);
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(code, msg) { var e = new Error(msg || code); e.code = code; throw e; }

function route_(q) {
  var P = PropertiesService.getScriptProperties();
  var a = q.action;
  if (a === 'status') return { ok: true, v: 4, hasCode: !!P.getProperty('CODE_HASH') };
  if (a === 'setup') return locked_(function () {
    if (P.getProperty('CODE_HASH')) fail_('already', '이미 코드가 설정되어 있습니다.');
    setCode_(P, q.code);
    root_(P);
    return { ok: true };
  });

  auth_(P, q.code);

  if (a === 'list') return { ok: true, items: readIdx_(P) };
  if (a === 'save') return save_(P, q);
  if (a === 'put') return put_(P, q);
  if (a === 'get') return get_(P, q);
  if (a === 'thumbs') return thumbs_(P, q);
  if (a === 'add') return add_(P, q);
  if (a === 'update') return locked_(function () { return update_(P, q); });
  if (a === 'replace') return replace_(P, q);
  if (a === 'remove') return locked_(function () { return remove_(P, q); });
  if (a === 'changeCode') return locked_(function () { setCode_(P, q.newCode); return { ok: true }; });
  fail_('bad_request', '알 수 없는 요청입니다.');
}

/* ───── 코드 확인 ───── */
function hash_(salt, code) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + code, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) { var b = (bytes[i] + 256) % 256; hex += (b < 16 ? '0' : '') + b.toString(16); }
  return hex;
}
function setCode_(P, code) {
  code = String(code || '');
  if (code.length < 6 || code.length > 64) fail_('bad_code', '코드는 6자 이상이어야 합니다.');
  var salt = Utilities.getUuid();
  P.setProperty('CODE_SALT', salt);
  P.setProperty('CODE_HASH', hash_(salt, code));
}
function auth_(P, code) {
  var hash = P.getProperty('CODE_HASH');
  if (!hash) fail_('no_code', '아직 코드가 설정되지 않았습니다.');
  var now = Date.now();
  var until = Number(P.getProperty('LOCK_UNTIL') || 0);
  if (until > now) fail_('locked', '코드를 여러 번 틀려 잠시 잠겼습니다.');
  if (hash_(P.getProperty('CODE_SALT') || '', String(code || '')) === hash) {
    if (P.getProperty('FAILS')) P.deleteProperty('FAILS');
    return;
  }
  var f = {};
  try { f = JSON.parse(P.getProperty('FAILS') || '{}'); } catch (e) { f = {}; }
  if (!f.t || now - f.t > LOCK_MIN * 60000) f = { n: 0, t: now };
  f.n++;
  if (f.n >= MAX_FAILS) { P.setProperty('LOCK_UNTIL', String(now + LOCK_MIN * 60000)); P.deleteProperty('FAILS'); }
  else P.setProperty('FAILS', JSON.stringify(f));
  fail_('auth', '코드가 맞지 않습니다.');
}
function locked_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ───── 드라이브 폴더 ───── */
function root_(P) {
  var id = P.getProperty('FOLDER_ID');
  if (id) {
    try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {}
  }
  var made = DriveApp.createFolder(ROOT_NAME);
  P.setProperty('FOLDER_ID', made.getId());
  return made;
}
function sub_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function folder_(P, name) {   // 자주 쓰는 폴더는 id를 기억해 두어 매번 찾지 않습니다
  var key = 'F_' + name, id = P.getProperty(key);
  if (id) {
    try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {}
  }
  var made = sub_(root_(P), name);
  P.setProperty(key, made.getId());
  return made;
}
function safeName_(s) {
  s = String(s || '').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, 80) || '정리본';
}

/* ───── 목록(index.json) ───── */
function idxFile_(P) {
  var id = P.getProperty('INDEX_ID');
  if (id) {
    try { var f = DriveApp.getFileById(id); if (!f.isTrashed()) return f; } catch (e) {}
  }
  var made = root_(P).createFile('index.json', '[]', 'application/json');
  P.setProperty('INDEX_ID', made.getId());
  return made;
}
function readIdx_(P) {
  var text = idxFile_(P).getBlob().getDataAsString();
  var arr = JSON.parse(text);            // 깨졌으면 여기서 멈춰, 빈 목록으로 덮어쓰지 않습니다
  if (Object.prototype.toString.call(arr) !== '[object Array]') fail_('server', '목록 파일 형식이 올바르지 않습니다.');
  return arr;
}
function writeIdx_(P, arr) { idxFile_(P).setContent(JSON.stringify(arr)); idsCache_(arr); }
function idsCache_(arr) {   // 내려받기 확인용: 서재에 있는 파일 id 목록을 6시간 기억해 둔다
  var ids = [];
  for (var i = 0; i < arr.length; i++) ids = ids.concat(arr[i].fileIds || []);
  var s = ids.join(',');
  try { if (s.length < 95000) CacheService.getScriptCache().put('IDS', s, 21600); } catch (e) {}
  return ids;
}
function find_(arr, id) {
  for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return i;
  return -1;
}

/* ───── 파일 올리기: 작은 파일은 save 한 번, 큰 파일은 put(조각마다) → add ───── */
function newItem_(m, ids) {
  m = m || {};
  if (!CATS[m.cat]) fail_('bad_request', '탭 정보가 올바르지 않습니다.');
  return {
    id: Utilities.getUuid(),
    title: String(m.title || '제목 없음').slice(0, 120),
    cat: m.cat,
    kind: String(m.kind || '기타').slice(0, 10),
    memo: '',
    ftype: { pdf: 1, img: 1, hwp: 1 }[m.ftype] ? m.ftype : 'pdf',
    ext: /^[a-z0-9]{2,5}$/.test(String(m.ext || '')) ? m.ext : 'pdf',
    size: Number(m.size) || 0,
    pages: Number(m.pages) || null,
    fileIds: ids,
    thumbId: null,
    createdAt: Date.now()
  };
}
function thumb_(P, item, thumb) {
  if (!thumb || String(thumb).length > 400000) return;
  try {
    var tb = Utilities.newBlob(Utilities.base64Decode(String(thumb)), 'image/jpeg', item.id + '.jpg');
    item.thumbId = folder_(P, THUMBS).createFile(tb).getId();
  } catch (e) {}
}
function pushItem_(P, item) {   // 목록을 고치는 순간만 잠급니다(여러 파일을 동시에 올릴 수 있게)
  return locked_(function () {
    var arr = readIdx_(P);
    arr.push(item);
    writeIdx_(P, arr);
    return { ok: true, item: item };
  });
}
function bytes_(data) {
  data = String(data || '');
  if (!data || data.length > MAX_B64) fail_('too_large', '조각이 너무 큽니다.');
  return Utilities.base64Decode(data);
}
function save_(P, q) {
  var item = newItem_(q.meta, []);
  var blob = Utilities.newBlob(bytes_(q.data), String(q.mime || 'application/octet-stream'), safeName_(item.title) + '.' + item.ext);
  item.fileIds = [folder_(P, CATS[item.cat]).createFile(blob).getId()];
  thumb_(P, item, q.thumb);
  return pushItem_(P, item);
}
function put_(P, q) {
  var blob = Utilities.newBlob(bytes_(q.data), String(q.mime || 'application/octet-stream'), safeName_(q.name));
  return { ok: true, fileId: folder_(P, PARTS).createFile(blob).getId() };
}
function add_(P, q) {
  var ids = q.fileIds || [];
  if (ids.length < 2 || ids.length > 12) fail_('bad_request', '파일 정보가 없습니다.');
  var partsId = folder_(P, PARTS).getId();
  for (var i = 0; i < ids.length; i++) {
    var ps = DriveApp.getFileById(String(ids[i])).getParents();
    if (!ps.hasNext() || ps.next().getId() !== partsId) fail_('bad_request', '올린 파일을 찾을 수 없습니다.');
  }
  var item = newItem_(q.meta, ids);
  thumb_(P, item, q.thumb);
  return pushItem_(P, item);
}

/* ───── 내려받기 ───── */
function get_(P, q) {
  var id = String(q.fileId || '');
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) fail_('not_found', '파일을 찾을 수 없습니다.');
  var cached = null;
  try { cached = CacheService.getScriptCache().get('IDS'); } catch (e) {}
  var known = cached != null && (',' + cached + ',').indexOf(',' + id + ',') >= 0;
  if (!known) known = idsCache_(readIdx_(P)).indexOf(id) >= 0;   // 캐시에 없으면 목록 파일로 다시 확인
  if (!known) fail_('not_found', '파일을 찾을 수 없습니다.');
  var blob = DriveApp.getFileById(id).getBlob();
  return { ok: true, data: Utilities.base64Encode(blob.getBytes()) };
}
function thumbs_(P, q) {
  var want = (q.ids || []).slice(0, 12);
  var arr = readIdx_(P);
  var res = {};
  for (var i = 0; i < want.length; i++) {
    var at = find_(arr, want[i]);
    if (at < 0 || !arr[at].thumbId) continue;
    try { res[want[i]] = Utilities.base64Encode(DriveApp.getFileById(arr[at].thumbId).getBlob().getBytes()); } catch (e) {}
  }
  return { ok: true, thumbs: res };
}

/* ───── 수정 · 삭제 ───── */
function update_(P, q) {
  var arr = readIdx_(P);
  var at = find_(arr, q.id);
  if (at < 0) fail_('not_found', '정리본을 찾을 수 없습니다.');
  var it = arr[at];
  var oldTitle = it.title, oldCat = it.cat;
  applyPatch_(it, q.patch || {});
  writeIdx_(P, arr);
  try {   // 드라이브 안의 파일 이름·폴더도 맞춰 둡니다(실패해도 목록은 이미 저장됨)
    if (it.fileIds.length === 1) {
      var f = DriveApp.getFileById(it.fileIds[0]);
      if (it.title !== oldTitle) f.setName(safeName_(it.title) + '.' + it.ext);
      if (it.cat !== oldCat) f.moveTo(folder_(P, CATS[it.cat]));
    }
  } catch (e) {}
  return { ok: true, item: it };
}
function applyPatch_(it, p) {
  if (p.title != null && String(p.title).trim()) it.title = String(p.title).trim().slice(0, 120);
  if (p.cat != null && CATS[p.cat]) it.cat = p.cat;
  if (p.kind != null) it.kind = String(p.kind).slice(0, 10);
  if (p.memo != null) it.memo = String(p.memo).slice(0, 600);
  if (p.extra != null) it.extra = String(p.extra).slice(0, 20000);       // 보충 설명
  if (p.summary != null) it.summary = String(p.summary).slice(0, 20000); // 요약
  if (p.notes != null && typeof p.notes === 'object') {                   // 쪽별 메모: {쪽: {a 보충 설명, b 요약, c 더 공부할 것, d 해야 할 일}}
    var notes = {}, count = 0;
    for (var key in p.notes) {
      var pg = Math.floor(Number(key)), src = p.notes[key];
      if (!(pg >= 1 && pg <= 5000) || !src || typeof src !== 'object' || count >= 300) continue;
      var one = {}, any = false;
      ['a', 'b', 'c', 'd'].forEach(function (f) { if (src[f]) { one[f] = String(src[f]).slice(0, 10000); any = true; } });
      if (any) { notes[pg] = one; count++; }
    }
    it.notes = notes;
  }
  if (p.stars != null) {                                                  // 즐겨찾기한 쪽 번호
    var seen = {}, stars = [];
    for (var i = 0; i < p.stars.length && stars.length < 300; i++) {
      var n = Math.floor(Number(p.stars[i]));
      if (n >= 1 && n <= 5000 && !seen[n]) { seen[n] = 1; stars.push(n); }
    }
    stars.sort(function (x, y) { return x - y; });
    it.stars = stars;
  }
}

/* 쪽 끼워 넣기 등으로 파일 내용이 바뀌었을 때: 새 파일로 바꾸고, 쪽 번호가 밀린 메모·별표도 함께 고친다 */
function replace_(P, q) {
  var m = q.meta || {}, ids, made = [];
  var cur = (function () { var arr = readIdx_(P), at = find_(arr, q.id); if (at < 0) fail_('not_found', '정리본을 찾을 수 없습니다.'); return arr[at]; })();
  if (q.data) {
    var blob = Utilities.newBlob(bytes_(q.data), String(q.mime || 'application/pdf'), safeName_(cur.title) + '.' + (cur.ext || 'pdf'));
    ids = [folder_(P, CATS[cur.cat] || CATS.love).createFile(blob).getId()];
    made = ids.slice();
  } else {
    ids = q.fileIds || [];
    if (ids.length < 2 || ids.length > 12) fail_('bad_request', '파일 정보가 없습니다.');
    var partsId = folder_(P, PARTS).getId();
    for (var i = 0; i < ids.length; i++) {
      var ps = DriveApp.getFileById(String(ids[i])).getParents();
      if (!ps.hasNext() || ps.next().getId() !== partsId) fail_('bad_request', '올린 파일을 찾을 수 없습니다.');
    }
  }
  var tmp = { id: cur.id, thumbId: null };
  thumb_(P, tmp, q.thumb);
  if (tmp.thumbId) made.push(tmp.thumbId);
  var res;
  try {
    res = locked_(function () {
      var arr = readIdx_(P), at = find_(arr, q.id);
      if (at < 0) fail_('not_found', '정리본을 찾을 수 없습니다.');
      var it = arr[at], old = (it.fileIds || []).slice();
      it.fileIds = ids;
      if (Number(m.size)) it.size = Number(m.size);
      if (Number(m.pages)) it.pages = Number(m.pages);
      if (tmp.thumbId) { if (it.thumbId) old.push(it.thumbId); it.thumbId = tmp.thumbId; }
      applyPatch_(it, q.patch || {});
      writeIdx_(P, arr);
      return { it: it, old: old };
    });
  } catch (err) {
    for (var k = 0; k < made.length; k++) { try { DriveApp.getFileById(made[k]).setTrashed(true); } catch (e) {} }
    throw err;
  }
  for (var j = 0; j < res.old.length; j++) {   // 예전 파일은 드라이브 휴지통으로
    if (ids.indexOf(res.old[j]) >= 0) continue;
    try { DriveApp.getFileById(res.old[j]).setTrashed(true); } catch (e) {}
  }
  return { ok: true, item: res.it };
}
function remove_(P, q) {
  var arr = readIdx_(P);
  var at = find_(arr, q.id);
  if (at < 0) return { ok: true };
  var it = arr.splice(at, 1)[0];
  writeIdx_(P, arr);
  var ids = (it.fileIds || []).concat(it.thumbId ? [it.thumbId] : []);
  for (var i = 0; i < ids.length; i++) {
    try { DriveApp.getFileById(ids[i]).setTrashed(true); } catch (e) {}
  }
  return { ok: true };
}

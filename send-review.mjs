
// Daily review notification - Workload Identity Federation
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { pathToFileURL } from 'node:url';

const subjects = [
  '형사법 총론', '형사법 각론', '수사ㆍ증거',
  '헌법', '경찰학 총론', '경찰학 각론'
];

export function koreaDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
}

export function plus(date, n) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function buildList(studies, date) {
  return studies.flatMap(s => {
    if (
      typeof s.date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(s.date) ||
      !Array.isArray(s.intervals) ||
      !Number.isFinite(Date.parse(s.date + 'T12:00:00Z'))
    ) return [];

    return s.intervals
      .filter(n =>
        Number.isInteger(n) &&
        n > 0 &&
        plus(s.date, n) === date &&
        !s.completed?.[n]
      )
      .map(n => ({
        subject: s.subject || '미분류',
        topic: s.topic || '학습',
        book: s.book || '',
        pages: s.pages || '',
        round: s.intervals.indexOf(n) + 1
      }));
  }).sort((a, b) =>
    (subjects.indexOf(a.subject) < 0 ? 99 : subjects.indexOf(a.subject)) -
    (subjects.indexOf(b.subject) < 0 ? 99 : subjects.indexOf(b.subject)) ||
    a.topic.localeCompare(b.topic, 'ko')
  );
}

const clean = s => String(s).replace(/[\r\n\t]/g, ' ').trim();

export function makeBody(list) {
  if (!list.length) {
    return '오늘 예정된 미완료 복습이 없습니다.';
  }

  let body = `오늘 복습 ${list.length}개`;
  let shown = 0;

  for (const r of list) {
    const line = '\n' + [
      r.subject,
      r.topic,
      r.book,
      r.pages ? 'p. ' + r.pages : '',
      `${r.round}차`
    ].map(clean).filter(Boolean).join(' · ');

    if (Buffer.byteLength(body + line, 'utf8') > 2200) break;

    body += line;
    shown++;
  }

  if (shown < list.length) {
    body += `\n외 ${list.length - shown}개 · 앱에서 확인`;
  }

  return body;
}

async function main() {
  const uid = process.env.REVIEW_USER_UID?.trim();

  if (!uid || uid.includes('/')) {
    throw Error('REVIEW_USER_UID 설정 누락');
  }

  initializeApp({
    credential: applicationDefault(),
    projectId: 'memory-cycle'
  });

  const db = getFirestore();
  const date = koreaDate();
  const user = db.collection('users').doc(uid);

  const [studies, devices] = await Promise.all([
    user.collection('studies').get(),
    user.collection('notificationDevices').get()
  ]);

  const list = buildList(
    studies.docs.map(d => d.data()), date
  );

  const tokens = [...new Set(
    devices.docs
      .map(d => d.data())
      .filter(d =>
        d.enabled === true &&
        typeof d.token === 'string' &&
        d.token
      )
      .map(d => d.token)
  )];

  if (!tokens.length) {
    throw Error('등록된 알림 기기가 없습니다.');
  }

  const data = {
    title: '오늘의 복습 목록',
    body: makeBody(list),
    tag: 'memory-cycle-review-' + date,
    recipient: uid
  };

  let success = 0;
  let failed = 0;

  for (const token of tokens) {
    try {
      await getMessaging().send({
        token,
        data,
        webpush: {
          headers: {
            TTL: '21600',
            Urgency: 'high'
          }
        }
      });
      success++;
    } catch (e) {
      failed++;
      console.error('푸시 발송 실패:', e.code || 'unknown');
    }
  }

  console.log(`발송 요청 성공 ${success}건, 실패 ${failed}건`);

  if (failed) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch(e => {
    console.error('예약 발송 실패:', e.code || e.message);
    process.exitCode = 1;
  });
}

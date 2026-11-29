// Запуск: node tests/webapp.test.mjs
import assert from 'node:assert/strict';
import * as C from '../webapp/js/crypto.js';
import * as R from '../webapp/js/reports.js';
import * as M from '../webapp/js/model.js';
import { seal as workerSeal } from '../worker/src/seal.js';

let n = 0;
const ok = (name) => console.log(`✓ ${++n}. ${name}`);

// ---------- crypto ----------
const { meta, dek, recoveryCode } = await C.createVault('correct horse battery');
assert.equal(meta.v, 1);
assert.equal(meta.kdf.iter, 600_000);
assert.match(recoveryCode, /^[0-9A-Z]{5}(-[0-9A-Z]{5}){4}$/);
assert.ok(!JSON.stringify(meta).includes('correct horse'));
ok('createVault: meta без пароля, код відновлення у форматі');

const rec = { t: 'e', a: 12345, c: 'UAH', cat: '🍔 Їжа', d: '2026-11-28', n: 'кава', ca: 1 };
const id = C.newId();
assert.match(id, /^[A-Za-z0-9_-]{22}$/);
const blob = await C.encryptRecord(dek, id, rec);
assert.match(blob, /^v1\.[A-Za-z0-9+/]+={0,2}$/);
assert.ok(!blob.includes('кава'));
assert.deepEqual(await C.decryptRecord(dek, id, blob), rec);
ok('encrypt/decrypt запису');

const blob2 = await C.encryptRecord(dek, id, { ...rec, n: 'к' });
assert.equal(blob.length, blob2.length);
ok('padding: довжина шифру не видає довжину нотатки');

await assert.rejects(C.decryptRecord(dek, C.newId(), blob));
ok('шифр не можна «пересадити» на інший ID (AAD)');

const dek2 = await C.unlockWithPassword(meta, 'correct horse battery');
assert.deepEqual(await C.decryptRecord(dek2, id, blob), rec);
await assert.rejects(C.unlockWithPassword(meta, 'wrong password!!'), C.WrongSecretError);
ok('unlock паролем + невірний пароль');

await assert.rejects(globalThis.crypto.subtle.exportKey('raw', dek2));
ok('робочий ключ неекспортований');

const dekRc = await C.unlockWithRecovery(meta, recoveryCode.toLowerCase().replace(/-/g, ' '), true);
const meta2 = await C.changePassword(meta, dekRc, 'new password 2026');
await assert.rejects(C.unlockWithPassword(meta2, 'correct horse battery'), C.WrongSecretError);
const dek3 = await C.unlockWithPassword(meta2, 'new password 2026');
assert.deepEqual(await C.decryptRecord(dek3, id, blob), rec);
assert.ok(await C.unlockWithRecovery(meta2, recoveryCode));
ok('відновлення кодом → новий пароль, старі записи читаються');

const dekX = await C.unlockWithPassword(meta2, 'new password 2026', true);
const { meta: meta3, recoveryCode: rc2 } = await C.newRecoveryCode(meta2, dekX);
await assert.rejects(C.unlockWithRecovery(meta3, recoveryCode), C.WrongSecretError);
assert.ok(await C.unlockWithRecovery(meta3, rc2));
ok('новий код відновлення анулює старий');

await assert.rejects(C.unlockWithPassword({ ...meta, kdf: { ...meta.kdf, iter: 1 } }, 'x'));
ok('відмова від підозріло слабкого KDF із сервера');

const s = await C.encryptSettings(dek, { currency: 'UAH' });
assert.deepEqual(await C.decryptSettings(dek2, s), { currency: 'UAH' });
await assert.rejects(C.decryptRecord(dek, 'settings', s));
ok('налаштування шифруються окремо');

// ---------- reports ----------
assert.deepEqual(R.periodRange('week', '2026-11-28'), { from: '2026-11-23', to: '2026-11-29' });
assert.deepEqual(R.periodRange('week', '2026-11-23'), { from: '2026-11-23', to: '2026-11-29' });
assert.deepEqual(R.periodRange('month', '2026-02-10'), { from: '2026-02-01', to: '2026-02-28' });
assert.deepEqual(R.periodRange('month', '2028-02-10'), { from: '2028-02-01', to: '2028-02-29' });
assert.deepEqual(R.periodRange('quarter', '2026-11-28'), { from: '2026-10-01', to: '2026-12-31' });
assert.deepEqual(R.periodRange('year', '2026-11-28'), { from: '2026-01-01', to: '2026-12-31' });
assert.deepEqual(R.periodRange('custom', '2026-11-28', { from: '2026-11-20', to: '2026-11-05' }),
  { from: '2026-11-05', to: '2026-11-20' });
ok('межі періодів (тиждень з понеділка, лютий, високосний, квартал)');

assert.equal(R.shiftAnchor('month', '2026-01-31', 1), '2026-02-01');
assert.equal(R.shiftAnchor('month', '2026-01-15', -1), '2025-12-01');
assert.equal(R.shiftAnchor('quarter', '2026-11-28', 1), '2027-02-01');
assert.deepEqual(R.prevRange('quarter', '2026-11-28'), { from: '2026-07-01', to: '2026-09-30' });
assert.deepEqual(R.prevRange('custom', '2026-11-28', { from: '2026-11-11', to: '2026-11-20' }),
  { from: '2026-11-01', to: '2026-11-10' });
assert.equal(R.addDays('2026-03-28', 2), '2026-03-30'); // перехід на літній час
ok('зсув періодів і попередній період');

assert.equal(R.periodLabel('month', R.periodRange('month', '2026-11-28')), 'Листопад 2026');
assert.equal(R.periodLabel('quarter', R.periodRange('quarter', '2026-11-28')), 'IV квартал 2026');
assert.equal(R.periodLabel('week', R.periodRange('week', '2026-11-28')), '23–29 листопада 2026');
assert.equal(R.periodLabel('week', R.periodRange('week', '2026-12-01')), '30 листопада – 6 грудня 2026');
assert.equal(R.periodLabel('week', R.periodRange('week', '2027-01-01')), '28 грудня 2026 – 3 січня 2027');
ok('підписи періодів');

const recs = [
  { t: 'i', a: 3200000, c: 'UAH', cat: 'Зарплата', d: '2026-11-05' },
  { t: 'e', a: 600000, c: 'UAH', cat: 'Житло', d: '2026-11-01' },
  { t: 'e', a: 45050, c: 'UAH', cat: 'Їжа', d: '2026-11-05' },
  { t: 'e', a: 30000, c: 'UAH', cat: 'Їжа', d: '2026-11-30' },
  { t: 'e', a: 99, c: 'USD', cat: 'Підписки', d: '2026-11-10' },
  { t: 'e', a: 100000, c: 'UAH', cat: 'Їжа', d: '2026-10-31' },
];
const nov = R.periodRange('month', '2026-11-01');
const sum = R.summarize(recs, nov, 'UAH', '2026-11-30');
assert.equal(sum.income, 3200000);
assert.equal(sum.expense, 675050);
assert.equal(sum.balance, 3200000 - 675050);
assert.equal(sum.count, 4);
assert.deepEqual(sum.cats.e.map((c) => c.cat), ['Житло', 'Їжа']);
assert.equal(sum.days, 30);
assert.equal(R.summarize(recs, nov, 'UAH', '2026-11-10').days, 10);
assert.deepEqual(R.currenciesIn(recs, nov).sort(), ['UAH', 'USD']);
ok('підсумки місяця, категорії, валюти окремо');

const { unit, buckets } = R.makeBuckets('month', nov);
assert.equal(unit, 'day');
assert.equal(buckets.length, 30);
const daily = R.bucketSums(recs, buckets, 'e', 'UAH');
assert.equal(daily[0], 600000);
assert.equal(daily[4], 45050);
assert.equal(daily[29], 30000);
assert.equal(daily.reduce((a, b) => a + b), 675050);
const q = R.makeBuckets('quarter', R.periodRange('quarter', '2026-11-01'));
assert.equal(q.unit, 'week');
assert.equal(q.buckets[0].from, '2026-10-01');
assert.equal(q.buckets[0].to, '2026-10-04');
assert.equal(q.buckets.at(-1).to, '2026-12-31');
const qs = R.bucketSums(recs, q.buckets, 'e', 'UAH');
assert.equal(qs.reduce((a, b) => a + b), 775050);
const y = R.makeBuckets('year', R.periodRange('year', '2026-05-05'));
assert.equal(y.buckets.length, 12);
assert.equal(R.makeBuckets('custom', { from: '2026-01-01', to: '2026-12-31' }).unit, 'month');
ok('кошики графіка: дні / тижні / місяці, суми сходяться');

assert.equal(R.parseAmount('1 234,56'), 123456);
assert.equal(R.parseAmount('1234.5'), 123450);
assert.equal(R.parseAmount('1,234.56'), 123456);
assert.equal(R.parseAmount('250'), 25000);
assert.equal(R.parseAmount('0'), null);
assert.equal(R.parseAmount('-5'), null);
assert.equal(R.parseAmount('1,2,3'), null);
assert.equal(R.parseAmount('12.345'), null);
assert.equal(R.amountToInput(123450), '1234,50');
assert.equal(R.amountToInput(25000), '250');
ok('парсинг сум');

assert.equal(R.fmtMoney(123456, 'UAH').replace(/\s/g, ' '), '1 234,56 ₴');
assert.equal(R.fmtMoney(-25000, 'UAH', { sign: true }).replace(/\s/g, ' '), '−250 ₴');
assert.equal(R.fmtMoney(99, 'USD', { sign: true }).replace(/\s/g, ' '), '+0,99 $');
ok('форматування грошей');

assert.equal(R.deltaPct(120, 100), 20);
assert.equal(R.deltaPct(5, 0), null);
const csv = R.toCsv([{ t: 'e', a: 100, c: 'UAH', cat: 'Їжа', d: '2026-11-01', n: 'a, "b"', ca: 1, acc: 'cash', tg: ['дім'] }],
  (id) => ({ cash: 'Готівка' }[id] || ''));
assert.equal(csv.split('\n')[1], '2026-11-01,витрата,1.00,UAH,Їжа,Готівка,,,дім,,"a, ""b""",,');
const csv2 = R.toCsv([{ t: 'e', a: 1, c: 'UAH', d: '2026-11-02', ca: 2, cm: 'рядок 1\nрядок 2', phn: { p1: 'гарантія' } }]);
assert.ok(csv2.endsWith(',"рядок 1\nрядок 2 · гарантія"'), csv2);
ok('CSV експорт (з коментарями)');

// ---------- v2: PIN, фото, скринька Моно ----------
{
  const { dekX, dek: work } = await C.createVault('password for pin test');
  const secret = C.randomBytes(32);
  const dev = C.newId();
  const { kek, proof } = await C.pinKeys('482913', secret);
  const wrapped = await C.pinWrap(dekX, kek, dev);
  const again = await C.pinKeys('482913', secret);
  assert.deepEqual(again.proof, proof);
  const viaPin = await C.pinUnwrap(wrapped, again.kek, dev);
  const blob0 = await C.encryptRecord(work, 'r1', { x: 1 });
  assert.deepEqual(await C.decryptRecord(viaPin, 'r1', blob0), { x: 1 });
  const wrongPin = await C.pinKeys('482914', secret);
  assert.notDeepEqual(wrongPin.proof, proof);
  await assert.rejects(C.pinUnwrap(wrapped, wrongPin.kek, dev));
  const otherDevice = await C.pinKeys('482913', C.randomBytes(32));
  assert.notDeepEqual(otherDevice.proof, proof);
  await assert.rejects(C.pinUnwrap(wrapped, again.kek, C.newId()));
  assert.match(await C.sha256hex(proof), /^[0-9a-f]{64}$/);
  ok('PIN: той самий PIN+пристрій відкриває ключ; інший PIN, пристрій чи ID — ні');

  const photo = C.randomBytes(5000);
  const enc1 = await C.encryptBlob(work, 'ph1', photo);
  assert.equal(String.fromCharCode(...enc1.subarray(0, 3)), 'FV1');
  assert.deepEqual(await C.decryptBlob(viaPin, 'ph1', enc1), photo);
  await assert.rejects(C.decryptBlob(work, 'ph2', enc1));
  ok('фото чека: шифрування і прив\'язка до ID');

  const keys = await C.newInboxKeys();
  const plain = JSON.stringify({ account: 'acc1', statementItem: { id: 'abc', description: 'Сільпо', amount: -45050 } });
  const sealed = await workerSeal(C.unb64(keys.pub), new TextEncoder().encode(plain));
  const opened = await C.openSealed(await C.importInboxKey(keys.priv), keys.pub, sealed);
  assert.equal(opened.statementItem.description, 'Сільпо');
  const strangers = await C.newInboxKeys();
  await assert.rejects(C.openSealed(await C.importInboxKey(strangers.priv), strangers.pub, sealed));
  ok('скринька Моно: Worker (сервер) запечатує → телефон відкриває; чужий ключ — ні');
}

// ---------- v2: модель ----------
{
  const v1 = { currency: 'USD', lockMinutes: 15, categories: { e: ['Їжа', 'Інше'], i: ['Зарплата', 'Інше'] } };
  const st = M.mergeSettings(v1);
  assert.equal(st.v, 2);
  assert.equal(st.currency, 'USD');
  // v1 → v2 додає Попутку, а набір категорій v2 (Таксі, Пальне…) — теж, і все перед «Інше»
  assert.deepEqual(st.categories.e.slice(0, 2), ['Їжа', '🚗 Попутка']);
  assert.equal(st.categories.e.at(-1), 'Інше');
  assert.ok(st.categories.e.includes('🚕 Таксі') && st.categories.i.includes('↩️ Повернення'));
  assert.ok(st.categories.i.includes('👨‍👩‍👦 Від батьків'));
  assert.deepEqual(st.accounts.map((a) => a.id), ['cash', 'privat', 'abank']);
  assert.equal(st.templates[0].title, '🚗 Попутка');
  assert.equal(st.templates[0].a, 6000);
  const st2 = M.mergeSettings({ ...st, templates: [] });
  assert.deepEqual(st2.templates, []);
  assert.deepEqual(M.mergeSettings(st2).categories.e, st.categories.e);
  ok('налаштування: міграція v1 → v2 (Попутка, Від батьків, рахунки, швидка кнопка)');

  assert.ok(M.validRecord({ t: 'e', a: 1, c: 'UAH', d: '2026-11-01', cat: 'x' }));
  assert.ok(M.validRecord({ t: 'x', a: 1, c: 'UAH', d: '2026-11-01', acc: 'a', to: 'b' }));
  assert.ok(M.validRecord({ t: 'd', a: 1, c: 'UAH', d: '2026-11-01', p: 'Андрій', dir: 'give' }));
  assert.ok(!M.validRecord({ t: 'd', a: 1, c: 'UAH', d: '2026-11-01', p: '', dir: 'give' }));
  assert.ok(!M.validRecord({ t: 'x', a: 1, c: 'UAH', d: '2026-11-01', acc: 'a' }));
  assert.ok(!M.validRecord({ t: 'q', a: 1, c: 'UAH', d: '2026-11-01' }));
  const old = M.normalizeRecord({ t: 'e', a: 1, c: 'UAH', d: '2026-11-01', cat: 'x' }, 'id1', st);
  assert.equal(old.acc, 'cash');
  assert.deepEqual(M.toStored({ ...old, n: '', tg: [] }), { t: 'e', a: 1, c: 'UAH', d: '2026-11-01', cat: 'x', ca: 0, acc: 'cash' });
  ok('записи v2: валідація типів, старі записи отримують рахунок за замовчуванням');

  const S = {
    ...st, currency: 'UAH',
    accounts: [{ id: 'cash', name: 'Готівка', currency: 'UAH', start: 100000 }, { id: 'mono', name: 'Моно', currency: 'UAH', start: 0 },
      { id: 'usd', name: 'USD', currency: 'USD', start: 0 }],
  };
  const recs = [
    { t: 'e', a: 6000, c: 'UAH', d: '2026-11-02', acc: 'cash', cat: '🚗 Попутка' },
    { t: 'i', a: 3000000, c: 'UAH', d: '2026-11-05', acc: 'mono', cat: 'Зарплата', src: 'mono', bal: 3500000, ca: 2 },
    { t: 'e', a: 45000, c: 'UAH', d: '2026-11-06', acc: 'mono', cat: 'Їжа', src: 'mono', bal: 3455000, ca: 3 },
    { t: 'x', a: 200000, c: 'UAH', d: '2026-11-07', acc: 'mono', to: 'cash' },
    { t: 'x', a: 410000, c: 'UAH', d: '2026-11-08', acc: 'mono', to: 'usd', c2: 'USD', a2: 10000 },
    { t: 'd', a: 50000, c: 'UAH', d: '2026-11-09', acc: 'cash', p: 'Андрій', dir: 'give', sub: 'lend', due: '2026-11-20' },
    { t: 'd', a: 20000, c: 'UAH', d: '2026-11-15', acc: 'cash', p: 'Андрій', dir: 'take', sub: 'back_in' },
    { t: 'd', a: 100000, c: 'UAH', d: '2026-11-10', acc: 'mono', p: 'Мама', dir: 'take', sub: 'borrow' },
    { t: 'e', a: 12500, c: 'UAH', d: '2026-11-11', acc: 'cash', cat: 'Транспорт', w: 'wait' },
    { t: 'e', a: 30000, c: 'UAH', d: '2026-11-12', acc: 'cash', cat: 'Їжа', w: 'done' },
    { t: 'i', a: 30000, c: 'UAH', d: '2026-11-13', acc: 'cash', cat: M.WORK_INCOME_CAT, w: 'in' },
  ];
  const bal = Object.fromEntries(M.accountBalances(recs, S).map((a) => [a.id, a]));
  assert.equal(bal.cash.balance, 100000 - 6000 + 200000 - 50000 + 20000 - 12500 - 30000 + 30000);
  assert.equal(bal.mono.balance, 3000000 - 45000 - 200000 - 410000 + 100000);
  assert.equal(bal.mono.bank, 3455000);
  assert.equal(bal.usd.balance, 10000);
  ok('баланси рахунків: витрати, доходи, перекази (зокрема обмін валют), борги, банківський баланс Моно');

  const debts = M.debtsByPerson(recs, '2026-11-28');
  assert.deepEqual(debts.map((d) => [d.person, d.open[0][1], d.overdue]), [['Андрій', 30000, true], ['Мама', -100000, false]]);
  const work = M.workSummary(recs);
  assert.deepEqual(work.sums, [['UAH', 12500]]);
  const nov = R.periodRange('month', '2026-11-01');
  const sum = R.summarize(recs, nov, 'UAH', '2026-11-30');
  assert.equal(sum.expense, 6000 + 45000);
  assert.equal(sum.income, 3000000);
  assert.equal(R.summarize(recs, nov, 'UAH', '2026-11-30', (r) => r.acc === 'cash').expense, 6000);
  assert.equal(sum.cats.e.find((c) => c.cat === '🚗 Попутка').n, 1);
  ok('борги по людях, компенсації, звіти без переказів/боргів/компенсацій, фільтр за рахунком');

  assert.deepEqual(M.tagsFrom('#Ремонт, дім  #ремонт'), ['ремонт', 'дім']);
  const tagged = [{ t: 'e', a: 100, c: 'UAH', d: '2026-11-03', cat: 'x', tg: ['ремонт'] },
    { t: 'e', a: 50, c: 'UAH', d: '2026-11-04', cat: 'x', tg: ['ремонт', 'дім'] }];
  assert.deepEqual(R.tagsSummary(tagged, nov, 'UAH').map((t) => [t.tag, t.e, t.n]), [['ремонт', 150, 2], ['дім', 50, 1]]);
  const tr = R.monthTrend(recs, '2026-11-28', 'UAH', 3);
  assert.deepEqual(tr.map((x) => x.label), ['вер', 'жов', 'лис']);
  assert.equal(tr[2].expense, 51000);
  const bp = R.budgetsProgress(sum, { 'Їжа': 40000 });
  assert.equal(Math.round(bp[0].pct), 113);
  ok('теги, тренд за місяцями, бюджети');

  const tpls = M.mergeSettings({ ...st, templates: [{ id: 't1', title: 'Оренда', t: 'e', a: 600000, c: 'UAH', cat: 'Житло', acc: 'cash', quick: false, day: 5, last: '2026-10' }] });
  assert.equal(M.dueTemplates(tpls, '2026-11-04').length, 0);
  assert.equal(M.dueTemplates(tpls, '2026-11-05')[0].dueDate, '2026-11-05');
  tpls.templates[0].last = '2026-11';
  assert.equal(M.dueTemplates(tpls, '2026-11-28').length, 0);
  ok('регулярні платежі: нагадування з потрібного дня, один раз на місяць');

  const ms = M.mergeSettings({ v: 2, rules: { 'кава тут': { cat: '☕ Кафе', t: 'e' } } });
  const accInfo = { acc: 'm1', currency: 'UAH' };
  const base = { id: 'X1', time: 1764324000, amount: -45050, currencyCode: 980, balance: 999, mcc: 5411, description: 'Сільпо' };
  const r1 = M.monoItemToRecord(base, accInfo, ms);
  assert.deepEqual([r1.t, r1.cat, r1.a, r1.src, r1.ext, r1.acc, r1.bal], ['e', '🍔 Їжа', 45050, 'mono', 'X1', 'm1', 999]);
  assert.equal(M.monoItemToRecord({ ...base, mcc: 5814 }, accInfo, ms).cat, '☕ Кафе');
  assert.equal(M.monoItemToRecord({ ...base, mcc: 1234, description: 'Невідомий отримувач' }, accInfo, ms).cat, '📦 Інше');
  assert.equal(M.monoItemToRecord({ ...base, mcc: 1234 }, accInfo, ms).cat, '🍔 Їжа'); // «Сільпо» — за назвою
  assert.equal(M.monoItemToRecord({ ...base, description: 'Кава тут 24' }, accInfo, ms).cat, '☕ Кафе');
  const atm = M.monoItemToRecord({ ...base, mcc: 6011, description: 'Банкомат' }, accInfo, ms);
  assert.deepEqual([atm.t, atm.to], ['x', 'cash']);
  const sal = M.monoItemToRecord({ ...base, amount: 3000000, mcc: 4829, description: 'Зарплата за листопад' }, accInfo, ms);
  assert.deepEqual([sal.t, sal.cat], ['i', '💼 Зарплата']);
  const fx = M.monoItemToRecord({ ...base, currencyCode: 840, operationAmount: -1299, description: 'OpenAI' }, accInfo, ms);
  assert.match(fx.n, /12\.99 USD/);
  assert.equal(M.monoItemToRecord({ ...base, amount: 0 }, accInfo, ms), null);
  assert.equal(M.monoAccountName({ type: 'black', maskedPan: ['537541******1234'], currencyCode: 980 }), '🖤 Моно ••1234');
  assert.equal(M.ruleKey('Кава тут 24 №3'), 'кава тут');
  ok('Монобанк: MCC → категорії, правила, банкомат → переказ у готівку, зарплата, валюта');

  const q = M.parseFiscalQr('https://cabinet.tax.gov.ua/cashregs/check?mac=001A&date=20220904&time=1130&id=45&sm=780.00&fn=3000898168');
  assert.deepEqual([q.d, q.a, q.fisc.fn, q.fisc.id, q.fisc.time], ['2022-09-04', 78000, '3000898168', '45', '11:30']);
  assert.equal(M.parseFiscalQr('https://evil.example/cashregs/check?date=20220904&sm=1'), null);
  assert.equal(M.parseFiscalQr('просто текст'), null);
  assert.equal(M.parseFiscalQr('https://cabinet.tax.gov.ua/cashregs/check?date=20221399&sm=1'), null);
  assert.ok(M.isTaxUrl(q.fisc.url));
  assert.ok(!M.isTaxUrl('javascript:alert(1)'));
  ok('QR фіскального чека: сума, дата, каса; чужі адреси відкидаються');
}

// ---------- v3: слоти пристрою (відбиток / автовхід), «Що показувати» ----------
{
  const { dekX, dek: work } = await C.createVault('password for device slots');
  const secret = C.randomBytes(32);
  const dev = C.newId();
  const k1 = await C.deviceKeys(secret);
  const wrapped = await C.pinWrap(dekX, k1.kek, dev);
  const k2 = await C.deviceKeys(secret);
  assert.deepEqual(k2.proof, k1.proof);
  const opened = await C.pinUnwrap(wrapped, k2.kek, dev);
  const blob = await C.encryptRecord(work, 'r1', { ok: true });
  assert.deepEqual(await C.decryptRecord(opened, 'r1', blob), { ok: true });
  const other = await C.deviceKeys(C.randomBytes(32));
  assert.notDeepEqual(other.proof, k1.proof);
  await assert.rejects(C.pinUnwrap(wrapped, other.kek, dev));
  const pinK = await C.pinKeys('482913', secret);
  assert.notDeepEqual(pinK.proof, k1.proof); // PIN-слот і слот без PIN з тим самим секретом — різні ключі
  ok('слоти пристрою (відбиток/автовхід): той самий секрет відкриває, інший — ні');

  const st = M.mergeSettings({ v: 2 });
  assert.ok(M.shown(st, 'debts') && M.shown(st, 'transfers'));
  const st2 = M.mergeSettings({ ...st, ui: { hide: { debts: true, bogus: true }, hiddenCats: { e: [], i: ['👨‍👩‍👦 Від батьків', 'Немає такої'] } } });
  assert.ok(!M.shown(st2, 'debts'));
  assert.ok(M.shown(st2, 'transfers'));
  assert.equal(st2.ui.hide.bogus, undefined);
  assert.deepEqual(st2.ui.hiddenCats.i, ['👨‍👩‍👦 Від батьків']);
  assert.ok(!M.sortedCategories(st2, [], 'i').includes('👨‍👩‍👦 Від батьків'));
  assert.ok(M.sortedCategories(st2, [], 'i').includes('💼 Зарплата'));
  ok('«Що показувати»: сховані розділи і категорії, сміття в налаштуваннях відкидається');
}

// ---------- Монобанк: стара історія, перекази між своїми картками, сейф ----------
{
  const st = M.mergeSettings({ v: 2 });
  const info = { acc: 'mono_black', currency: 'UAH' };
  const atmItem = { id: 'a1', time: 1764300000, description: 'Банкомат', mcc: 6011, amount: -100000, currencyCode: 980 };
  assert.equal(M.monoItemToRecord(atmItem, info, st).t, 'x'); // за замовчуванням — у «Готівку»
  const asExp = M.monoItemToRecord(atmItem, info, st, { atmAsExpense: true });
  assert.deepEqual([asExp.t, asExp.cat], ['e', M.ATM_CAT]);
  ok('стара історія: зняття в банкоматі можна імпортувати як витрату');

  const base = { src: 'mono', c: 'UAH', d: '2026-11-20' };
  const recs = [
    { ...base, id: 'o1', t: 'e', a: 500000, acc: 'mono_black', ca: 1_000_000, ext: 'x1', bal: 100 },
    { ...base, id: 'i1', t: 'i', a: 500000, acc: 'mono_white', ca: 1_030_000, ext: 'x2', bal: 900 },
    { ...base, id: 'o2', t: 'e', a: 500000, acc: 'mono_black', ca: 9_000_000, ext: 'x3' }, // через 2 год — не пара
    { ...base, id: 'i2', t: 'i', a: 700000, acc: 'mono_white', ca: 1_010_000, ext: 'x4' }, // інша сума
    { ...base, id: 'i3', t: 'i', a: 500000, acc: 'mono_black', ca: 1_000_500, ext: 'x5' }, // та сама картка
  ];
  const pairs = M.findOwnTransferPairs(recs);
  assert.deepEqual(pairs.map((p) => [p.out.id, p.inn.id]), [['o1', 'i1']]);
  const merged = M.mergeOwnTransfer(pairs[0].out, pairs[0].inn);
  assert.deepEqual([merged.t, merged.acc, merged.to, merged.a, merged.ext, merged.ext2, merged.bal, merged.bal2],
    ['x', 'mono_black', 'mono_white', 500000, 'x1', 'x2', 100, 900]);
  const st3 = M.mergeSettings({ v: 2, accounts: [
    { id: 'mono_black', name: 'B', currency: 'UAH', mono: 'b' }, { id: 'mono_white', name: 'W', currency: 'UAH', mono: 'w' },
  ] });
  const bals = M.accountBalances([{ ...merged, id: 'm1' }], st3);
  assert.deepEqual(bals.map((a) => a.bank), [100, 900]);
  ok('переказ між своїми картками Моно: пара → один переказ, залишки обох карток свіжі');

  const st4 = M.mergeSettings({ v: 2, accounts: [
    { id: 'cash', name: 'Готівка', currency: 'UAH', start: 1000 }, { id: 'safe1', name: '🔒 Сейф', currency: 'UAH', start: 50000, safe: true },
    { id: 'stash', name: 'Запаси', currency: 'UAH', hideBal: true },
  ] });
  assert.deepEqual(st4.accounts.map((a) => [a.id, a.safe, a.hideBal]), [['cash', false, false], ['safe1', true, false], ['stash', false, true]]);
  assert.deepEqual(M.safeAccounts(st4).map((a) => a.id), ['safe1']);
  assert.deepEqual(st4.accounts.filter(M.onMain).map((a) => a.id), ['cash']);
  ok('сейф і «ховати залишок»: зберігаються в налаштуваннях і не потрапляють на головний');
}

// ---------- коментарі до запису і підписи до фото ----------
{
  const st5 = M.mergeSettings({});
  const r = M.normalizeRecord({ t: 'e', a: 5, c: 'UAH', d: '2026-11-29', ph: ['p1', 'p2'], cm: 'дві пари',
    phn: { p1: '  гарантія  ', p2: '', gone: 'фото вже прибране', p3: 7 } }, 'r1', st5);
  assert.deepEqual(r.phn, { p1: 'гарантія' }, 'підписи лише до наявних фото і непорожні');
  assert.equal(r.cm, 'дві пари');
  assert.equal(M.commentText(r), 'дві пари · гарантія');
  const bare = M.toStored(M.normalizeRecord({ t: 'e', a: 5, c: 'UAH', d: '2026-11-29', cm: '' }, 'r2', st5));
  assert.ok(!('cm' in bare) && !('phn' in bare), 'порожні коментарі не зберігаються');
  assert.equal(M.photoNotes(['a'], { a: 'x'.repeat(500) }).a.length, 200);
  // запис із максимальним коментарем і 10 підписами вміщається в ліміт сервера (16 КБ шифротексту)
  const ids = Array.from({ length: 10 }, () => C.newId());
  const big = M.toStored({ t: 'e', a: 1, c: 'UAH', d: '2026-11-29', ca: Date.now(), cat: '🛒 Продукти', acc: 'cash',
    n: 'ї'.repeat(200), cm: 'ї'.repeat(1000), ph: ids, phn: Object.fromEntries(ids.map((i) => [i, 'ї'.repeat(200)])),
    tg: Array.from({ length: 10 }, (_, i) => 'тег' + i), p: 'ї'.repeat(40) });
  const bytes = new TextEncoder().encode(JSON.stringify(big)).length;
  assert.ok(bytes < 11500, `запис ${bytes} Б`);
  const { dek: dk } = await C.createVault('password for comments');
  const ct = await C.encryptRecord(dk, 'rid', big);
  assert.ok(ct.length < 16 * 1024, `шифротекст ${ct.length}`);
  ok('коментар до запису і підписи до фото: чистяться, шукаються, вміщаються в ліміт');
}

{
  const st = M.mergeSettings(null);
  const from = st.categories.e[0];
  const other = st.categories.i[0];
  st.ui.hiddenCats.e = [from];
  st.budgets[from] = 5000;
  st.rules.k1 = { cat: from, t: 'e' };
  st.rules.k2 = { cat: from, t: 'i' }; // інший тип — не чіпаємо
  st.templates.push({ id: 't1', title: 'x', t: 'e', cat: from });
  const match = M.renameCategory(st, 'e', from, '🍕 Нова');
  assert.equal(st.categories.e[0], '🍕 Нова');
  assert.ok(!st.categories.e.includes(from));
  assert.deepEqual(st.ui.hiddenCats.e, ['🍕 Нова']);
  assert.equal(st.budgets['🍕 Нова'], 5000);
  assert.ok(!(from in st.budgets));
  assert.equal(st.rules.k1.cat, '🍕 Нова');
  assert.equal(st.rules.k2.cat, from);
  assert.equal(st.templates.find((x) => x.id === 't1').cat, '🍕 Нова');
  assert.equal(st.categories.i[0], other);
  assert.ok(match({ t: 'e', cat: from }));
  assert.ok(!match({ t: 'i', cat: from }));
  ok('перейменування категорії: список, сховані, бюджети, правила, швидкі кнопки; записи того ж типу');
}

// ---------- Монобанк: розширені категорії ----------
{
  const st = M.mergeSettings(null);
  const acc = { acc: 'm1', currency: 'UAH' };
  const op = (amount, mcc, description) => M.monoItemToRecord({ id: 'z' + mcc + amount, time: 1764324000, amount, currencyCode: 980, mcc, description }, acc, st).cat;
  assert.equal(op(-15000, 4121, 'Uber'), '🚕 Таксі');
  assert.equal(op(-15000, 9999, 'Bolt'), '🚕 Таксі');
  assert.equal(op(-15000, 9999, 'Bolt Food'), '☕ Кафе');
  assert.equal(op(-150000, 5542, 'WOG'), '⛽ Пальне');
  assert.equal(op(-50000, 4829, 'Олена К.'), '💸 Перекази людям');
  assert.equal(op(-50000, 4829, 'Повернись живим'), '💙 Донати');
  assert.equal(op(-50000, 4829, 'На збір на дрони'), '💙 Донати');
  assert.equal(op(-7000, 4215, 'Нова пошта'), '🛍 Покупки');
  assert.equal(op(-7000, 9999, 'NOVA POSHTA'), '🛍 Покупки');
  assert.ok(!st.categories.e.includes('📮 Пошта'));
  // у сейфі, де «📮 Пошта» вже є, — «Перерозкласти» переносить її в «Покупки»
  const withPost = M.mergeSettings({ v: 2, catv: 2, categories: { e: ['🛍 Покупки', '📮 Пошта', '📦 Інше'], i: ['📦 Інше'] } });
  assert.equal(M.monoItemToRecord({ id: 'np', time: 1764324000, amount: -7000, currencyCode: 980, mcc: 4215, description: 'Нова пошта' }, acc, withPost).cat, '🛍 Покупки');
  assert.deepEqual(M.reclassifyMono(withPost, [{ id: 'np1', t: 'e', src: 'mono', cat: '📮 Пошта', mcc: 4215, n: 'Нова пошта' }]).map(([r, p]) => [r.id, p.cat]), [['np1', '🛍 Покупки']]);
  assert.equal(op(-99900, 5399, 'Rozetka'), '🛍 Покупки');
  assert.equal(op(-99900, 5732, 'Comfy'), '💻 Техніка');
  assert.equal(op(-30000, 5977, 'EVA'), '💄 Краса');
  assert.equal(op(-30000, 5995, 'MasterZoo'), '🐾 Тварини');
  assert.equal(op(-30000, 9311, 'Податок'), '🏛 Податки');
  assert.equal(op(-29900, 9999, 'Netflix'), '🔁 Підписки');
  assert.equal(op(-29900, 9999, 'Київстар'), '📱 Зв\'язок');
  assert.equal(op(-29900, 9999, 'YASNO'), '🧾 Комуналка');
  assert.equal(op(-29900, 3012, 'Ryanair'), '✈️ Подорожі');
  // надходження
  assert.equal(op(45050, 5411, 'Сільпо'), '↩️ Повернення');
  assert.equal(op(50000, 4829, 'Від: Іван Петренко'), '🤝 Перекази від людей');
  assert.equal(op(1500, 9999, 'Відсотки на залишок'), '🏦 Відсотки');
  assert.equal(op(1500, 9999, 'Кешбек'), '💳 Кешбек');
  assert.equal(op(100000, 9999, 'OLX доставка'), '🏷 Продаж');
  // нової категорії немає (людина видалила) — запасна стара
  const old = M.mergeSettings({ v: 2, catv: 2, categories: { e: ['🚌 Транспорт', '📦 Інше'], i: ['📦 Інше'] } });
  assert.equal(M.monoItemToRecord({ id: 'q', time: 1764324000, amount: -100, currencyCode: 980, mcc: 5542, description: 'OKKO' }, acc, old).cat, '🚌 Транспорт');
  assert.deepEqual(old.categories.e, ['🚌 Транспорт', '📦 Інше'], 'видалені категорії не повертаються (catv уже 2)');
  // міграція старого сейфу: нові категорії один раз, без дублів власних
  const mig = M.mergeSettings({ v: 2, categories: { e: ['🍔 Їжа', 'Моє таксі', '📦 Інше'], i: ['💼 Зарплата', '📦 Інше'] } });
  assert.equal(mig.catv, M.CAT_VERSION);
  assert.ok(!mig.categories.e.includes('🚕 Таксі'), 'власне «таксі» не дублюється');
  assert.ok(mig.categories.e.includes('⛽ Пальне') && mig.categories.i.includes('🏦 Відсотки'));
  assert.equal(mig.categories.e.at(-1), '📦 Інше');
  // перерозкласти «Інше»
  const recs = [
    { id: 'a', t: 'e', src: 'mono', cat: '📦 Інше', mcc: 4121, n: 'Uklon' },
    { id: 'b', t: 'e', src: 'mono', cat: '📦 Інше', mcc: 1, n: 'Незрозуміло що' },
    { id: 'c', t: 'e', cat: '📦 Інше', mcc: 4121, n: 'вручну' },
    { id: 'd', t: 'i', src: 'mono', cat: '📦 Інше', mcc: 4829, n: 'Від: Мама' },
    { id: 'e', t: 'e', src: 'mono', cat: '🍔 Їжа', mcc: 4121, n: 'Uber' },
  ];
  assert.deepEqual(M.reclassifyMono(st, recs).map(([r, p]) => [r.id, p.cat]), [['a', '🚕 Таксі'], ['d', '🤝 Перекази від людей']]);
  ok('Монобанк: таксі, пальне, перекази, донати, пошта → покупки, повернення, відсотки; міграція і «Перерозкласти»');
}

// ---------- Монобанк: свої картки («Приват я»), ФОП, скасовані оплати ----------
{
  const st = M.mergeSettings(null); // рахунки за замовчуванням: cash, privat (💳 Приват), abank
  st.accounts.push({ id: 'm1', name: '🖤 Моно ••1234', currency: 'UAH', start: 0, mono: 'acc1' });
  const acc = { acc: 'm1', currency: 'UAH' };
  const mk = (id, amount, mcc, description, extra = {}) =>
    M.monoItemToRecord({ id, time: 1764324000 + (extra.dt || 0), amount, currencyCode: extra.cur || 980, mcc, description,
      ...(extra.op ? { operationAmount: extra.op } : {}) }, acc, st);
  // «Приват я»: витрата з Моно → переказ Моно → Приват; надходження → Приват → Моно
  const out = mk('p1', -200000, 4829, 'Приват я');
  assert.deepEqual([out.t, out.acc, out.to, out.cat], ['x', 'm1', 'privat', undefined]);
  const inn = mk('p2', 150000, 4829, 'Приват я');
  assert.deepEqual([inn.t, inn.acc, inn.to], ['x', 'privat', 'm1']);
  assert.equal(mk('p3', -5000, 4829, 'А-Банк я').to, 'abank');
  // без «я» — це переказ людині, а не собі
  assert.equal(mk('p4', -5000, 4829, 'Приватний Олег').cat, '💸 Перекази людям');
  // ФОП із кодом переказу — це покупка
  assert.equal(mk('f1', -45000, 4829, 'ФОП Іваненко Олена').cat, '🛍 Покупки');
  assert.equal(mk('f2', -45000, 5814, 'ФОП Кава на розі').cat, '☕ Кафе', 'код магазину точніший за «ФОП»');
  // правило-переказ: «Мама картка» → завжди переказ на А-Банк
  st.rules[M.ruleKey('Мій ощад')] = { t: 'x', to: 'abank' };
  assert.deepEqual([mk('r1', -1000, 4829, 'Мій ощад').t, mk('r1', -1000, 4829, 'Мій ощад').to], ['x', 'abank']);
  const kept = M.mergeSettings({ v: 2, catv: 2, rules: { 'мій ощад': { t: 'x', to: 'abank' }, 'сміття': { t: 'x' } } });
  assert.deepEqual(kept.rules['мій ощад'], { t: 'x', to: 'abank' });
  assert.ok(!kept.rules['сміття']);
  // «Перерозкласти»: «Приват я», що лежить у «Перекази людям», стає переказом
  const old = [{ id: 'o1', t: 'e', src: 'mono', cat: '💸 Перекази людям', mcc: 4829, n: 'Приват я', acc: 'm1', c: 'UAH', a: 100 }];
  const [[, patch]] = M.reclassifyMono(st, old);
  assert.deepEqual([patch.t, patch.acc, patch.to, patch.cat], ['x', 'm1', 'privat', undefined]);

  // скасована оплата: Oracle −1 $ (41,50 ₴), повернення +1 $ (41,30 ₴) — за доларами
  const o1 = { ...mk('or1', -4150, 7372, 'Oracle', { cur: 840, op: -100 }), id: 'R1' };
  const o2 = { ...mk('or2', 4130, 7372, 'Oracle', { cur: 840, op: 100, dt: 3600 }), id: 'R2' };
  assert.deepEqual([o1.oa, o1.oc], [100, 'USD']);
  // старий запис без oa/oc — сума в доларах з нотатки «(1.00 USD)»
  const o3 = { id: 'R3', t: 'e', src: 'mono', acc: 'm1', a: 4200, c: 'UAH', ca: 1764324000000 + 7200_000, n: 'Oracle (1.00 USD)', mcc: 7372, cat: 'x' };
  const o4 = { id: 'R4', t: 'i', src: 'mono', acc: 'm1', a: 4190, c: 'UAH', ca: 1764324000000 + 9000_000, n: 'Oracle (1.00 USD)', mcc: 7372, cat: 'y' };
  // повернення названо прямо, опис інший
  const s1 = { id: 'S1', t: 'e', src: 'mono', acc: 'm1', a: 99900, c: 'UAH', ca: 1764324000000, n: 'Rozetka', mcc: 5399, cat: 'z' };
  const s2 = { id: 'S2', t: 'i', src: 'mono', acc: 'm1', a: 99900, c: 'UAH', ca: 1764324000000 + 86_400_000, n: 'Скасування покупки', mcc: 5399, cat: 'z' };
  // переказ людині і та сама сума назад від неї — НЕ скасування (це повернений борг / інша операція)
  const p1 = { id: 'P1', t: 'e', src: 'mono', acc: 'm1', a: 50000, c: 'UAH', ca: 1764324000000, n: 'Олег', mcc: 4829, cat: 'z' };
  const p2 = { id: 'P2', t: 'i', src: 'mono', acc: 'm1', a: 50000, c: 'UAH', ca: 1764324000000 + 3600_000, n: 'Олег', mcc: 4829, cat: 'z' };
  // те саме, але на іншій картці — не пара
  const q1 = { ...s1, id: 'Q1', acc: 'other' };
  const pairs = M.findReversalPairs([o1, o2, o3, o4, s1, s2, p1, p2, q1]).map(({ out: a, inn: b }) => `${a.id}>${b.id}`).sort();
  assert.deepEqual(pairs, ['R1>R2', 'R3>R4', 'S1>S2']);
  // позначені пари не рахуються у звітах
  assert.ok(R.countable({ t: 'e', a: 1 }) && !R.countable({ t: 'e', a: 1, rv: 'R2' }));
  assert.deepEqual(M.findReversalPairs([{ ...o1, rv: 'R2' }, { ...o2, rv: 'R1' }]), []);
  ok('Монобанк: «Приват я» → переказ на свою картку, ФОП → покупки, правило-переказ, скасовані оплати (Oracle $) не рахуються');

  // обмін між своїми картками Моно: −4150 ₴ (операція 1.00 $) на гривневій і +1.00 $ на доларовій
  const t0 = 1764324000000;
  const uah = { id: 'U1', t: 'e', src: 'mono', acc: 'm1', a: 4150, c: 'UAH', ca: t0, n: 'Купівля валюти (1.00 USD)', oa: 100, oc: 'USD', cat: '💸 Перекази людям', ext: 'e1' };
  const usd = { id: 'D1', t: 'i', src: 'mono', acc: 'mUSD', a: 100, c: 'USD', ca: t0 + 20_000, n: 'З гривневого рахунку', cat: '📦 Інше', ext: 'e2' };
  // без oa — сума з нотатки іншої сторони: +41.50 ₴ записано як «(41.50 UAH)» на доларовій
  const uah2 = { id: 'U2', t: 'e', src: 'mono', acc: 'm1', a: 8300, c: 'UAH', ca: t0 + 600_000, n: 'Олена', cat: 'x', ext: 'e3' };
  const usd2 = { id: 'D2', t: 'i', src: 'mono', acc: 'mUSD', a: 200, c: 'USD', ca: t0 + 630_000, n: 'Поповнення (83.00 UAH)', cat: 'x', ext: 'e4' };
  // різні валюти без зв'язку і не поруч у часі — не пара
  const lone = { id: 'L1', t: 'i', src: 'mono', acc: 'mUSD', a: 500, c: 'USD', ca: t0 + 5_000_000, n: 'Від: Джон', cat: 'x', ext: 'e5' };
  const fxPairs = M.findOwnTransferPairs([uah, usd, uah2, usd2, lone]).map(({ out: a, inn: b }) => `${a.id}>${b.id}`);
  assert.deepEqual(fxPairs, ['U1>D1', 'U2>D2']);
  const merged = M.mergeOwnTransfer(uah, usd);
  assert.deepEqual([merged.t, merged.acc, merged.to, merged.a, merged.c, merged.a2, merged.c2, merged.ext, merged.ext2],
    ['x', 'm1', 'mUSD', 4150, 'UAH', 100, 'USD', 'e1', 'e2']);
  assert.match(merged.n, /обмін валют/);
  ok('свої картки Моно: переказ ₴ → $ склеюється в один переказ з обміном (за сумою операції у валюті)');

  // перевірка правил «Мої картки»: які не діють і чому
  const st2 = M.mergeSettings(null);
  st2.accounts.push({ id: 'blk', name: '🖤 Моно ••0554', currency: 'UAH', start: 0, mono: 'a1' },
    { id: 'usd', name: '🖤 Моно ••3272 USD', currency: 'USD', start: 0, mono: 'a2' });
  const ops = [
    { id: '1', t: 'i', src: 'mono', acc: 'blk', a: 4150, c: 'UAH', n: 'З доларової картки', cat: 'x' },
    { id: '2', t: 'i', src: 'mono', acc: 'blk', a: 9000, c: 'UAH', n: 'Від: Ivanenko Ivan', cat: 'x' },
    { id: '3', t: 'e', src: 'mono', acc: 'blk', a: 500, c: 'UAH', n: 'Переказ на картку', cat: 'x' },
  ];
  const sameCard = M.transferRuleStatus(st2, ops, 'з доларової картки', { t: 'x', to: 'blk' });
  assert.deepEqual([sameCard.n, sameCard.works], [1, 0]);
  assert.match(sameCard.warn, /Не діє: ці операції і так на/);
  assert.match(M.transferRuleStatus(st2, ops, 'з доларової картки', { t: 'x', to: 'usd' }).warn, /інша валюта/);
  const good = M.transferRuleStatus(st2, ops, 'від: ivanenko ivan', { t: 'x', to: 'privat' });
  assert.deepEqual([good.n, good.works, good.warn], [1, 1, null]);
  assert.ok(M.isGenericDesc('переказ на картку') && !M.isGenericDesc('від: ivanenko ivan'));
  assert.match(M.transferRuleStatus(st2, ops, 'переказ на картку', { t: 'x', to: 'privat' }).warn, /Надто загальний/);
  ok('«Мої картки»: правило на ту саму картку / іншу валюту — «не діє», загальний опис — попередження');
}

// ---------- Екран картки: операції по днях, залишок на кінець дня, «де витрачено» ----------
{
  const st = M.mergeSettings(null);
  st.accounts.push({ id: 'm1', name: '🖤 Моно', currency: 'UAH', start: 0, mono: 'x' });
  const T = (d, h) => Date.parse(`${d}T${String(h).padStart(2, '0')}:00:00Z`);
  const recs = [
    // Моно: банк повідомляє залишок після кожної операції
    { id: 'a', t: 'e', src: 'mono', acc: 'm1', a: 10000, c: 'UAH', d: '2026-11-01', ca: T('2026-11-01', 9), bal: 90000, n: 'Сільпо', cat: '🍔 Їжа' },
    { id: 'b', t: 'e', src: 'mono', acc: 'm1', a: 5000, c: 'UAH', d: '2026-11-01', ca: T('2026-11-01', 18), bal: 85000, n: 'Uber', cat: '🚕 Таксі' },
    { id: 'c', t: 'i', src: 'mono', acc: 'm1', a: 20000, c: 'UAH', d: '2026-11-03', ca: T('2026-11-03', 10), bal: 105000, n: 'Від: Мама', cat: '🤝 Перекази від людей' },
    { id: 'd', t: 'e', src: 'mono', acc: 'm1', a: 3000, c: 'UAH', d: '2026-11-05', ca: T('2026-11-05', 12), bal: 102000, n: 'Сільпо', cat: '🍔 Їжа' },
    // скасована оплата — в списку є, у «витрачено» дня — ні
    { id: 'e', t: 'e', src: 'mono', acc: 'm1', a: 4000, c: 'UAH', d: '2026-11-05', ca: T('2026-11-05', 13), bal: 98000, n: 'Oracle', cat: '🔁 Підписки', rv: 'f' },
    { id: 'f', t: 'i', src: 'mono', acc: 'm1', a: 4000, c: 'UAH', d: '2026-11-05', ca: T('2026-11-05', 14), bal: 102000, n: 'Oracle', cat: '↩️ Повернення', rv: 'e' },
    // переказ на Приват — залишок Моно падає
    { id: 'g', t: 'x', src: 'mono', acc: 'm1', to: 'privat', a: 2000, c: 'UAH', d: '2026-11-06', ca: T('2026-11-06', 8), bal: 100000, n: 'Приват я' },
    // інша картка — не наша
    { id: 'h', t: 'e', acc: 'cash', a: 777, c: 'UAH', d: '2026-11-02', ca: T('2026-11-02', 8), n: '', cat: '🍔 Їжа' },
  ];
  const days = M.accountDays(recs, st, 'm1', { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(days.map((x) => x.d), ['2026-11-06', '2026-11-05', '2026-11-03', '2026-11-01']);
  assert.deepEqual(days.map((x) => x.end), [100000, 102000, 105000, 85000], 'залишок на кінець дня — від банку');
  assert.deepEqual(days.find((x) => x.d === '2026-11-01').rows.map((r) => r.id), ['b', 'a'], 'у дні новіші першими');
  assert.equal(days.find((x) => x.d === '2026-11-05').spent, 3000, 'скасована оплата не в «витрачено»');
  assert.equal(days.find((x) => x.d === '2026-11-03').income, 20000);
  assert.equal(M.accountEffect(recs[6], 'm1', 'UAH'), -2000);
  assert.equal(M.accountEffect(recs[6], 'privat', 'UAH'), 2000);
  // готівка без банку: залишок рахується назад від поточного (стартовий 1000 ₴, витрата 7,77 ₴)
  st.accounts.find((a) => a.id === 'cash').start = 100000;
  const cash = M.accountDays(recs, st, 'cash', { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(cash.map((x) => [x.d, x.end, x.spent]), [['2026-11-02', 99223, 777]]);
  // вікно місяця: дні за межами не повертаються, але залишок рахується правильно
  assert.deepEqual(M.accountDays(recs, st, 'm1', { from: '2026-11-01', to: '2026-11-03' }).map((x) => x.end), [105000, 85000]);
  // де витрачено: за описом Моно, без скасованих
  const places = M.placesSummary(recs, (r) => r.acc === 'm1');
  assert.deepEqual(places.map((p) => [p.place, p.sum, p.n]), [['Сільпо', 13000, 2], ['Uber', 5000, 1]]);
  ok('екран картки: операції по днях, залишок на кінець дня (банк / назад від поточного), де витрачено');
}

// ---------- Версії: застосунок, сервер і VERSION мають збігатися ----------
{
  const { readFileSync } = await import('node:fs');
  const file = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();
  const { VERSION: appV } = await import('../webapp/js/version.js');
  const { VERSION: workerV } = await import('../worker/src/version.js');
  assert.match(file, /^\d+\.\d+\.\d+$/, `VERSION має бути у форматі 4.1.0, а там «${file}»`);
  assert.equal(appV, file, `webapp/js/version.js (${appV}) ≠ VERSION (${file}) — онови номер у застосунку`);
  assert.equal(workerV, file, `worker/src/version.js (${workerV}) ≠ VERSION (${file}) — онови номер на сервері`);
  ok(`версія ${file} однакова у VERSION, застосунку і Worker`);

  // самооновлення: порівняння версій
  const U = await import('../webapp/js/update.js');
  assert.ok(U.isNewer('4.2.1', '4.2.0') && U.isNewer('4.10.0', '4.9.9') && U.isNewer('5.0.0', '4.99.99'));
  assert.ok(!U.isNewer('4.2.0', '4.2.0') && !U.isNewer('4.1.9', '4.2.0'));
  // деплой (pages.yml) дописує ?v= до кожного імпорту — тому всі імпорти мають бути саме from './x.js'
  const { readdirSync } = await import('node:fs');
  const dir = new URL('../webapp/js/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/^\s*import\b[^;]*?from\s+(['"])([^'"]+)\1/gms)) {
      assert.match(m[2], /^\.\/[A-Za-z0-9_-]+\.js$/, `${f}: імпорт «${m[2]}» має бути у вигляді './назва.js' в одинарних лапках`);
      assert.equal(m[1], "'", `${f}: імпорт «${m[2]}» — лише в одинарних лапках`);
    }
    assert.ok(!/\bimport\s*\(/.test(src), `${f}: динамічний import() не отримає версію при деплої`);
  }
  ok('самооновлення: порівняння версій; усі імпорти отримають ?v= при деплої');
}

console.log(`\nУсі ${n} перевірок пройдено`);

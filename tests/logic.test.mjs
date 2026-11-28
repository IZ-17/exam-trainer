// Запуск: npm test  (чистый Node, без зависимостей)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCore, EXAM_SIZE } from '../src/lib/core.js';

const questions = JSON.parse(readFileSync(new URL('../src/data/questions.json', import.meta.url), 'utf8'));
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
let t = 1000;
const make = (storage = mem()) => ({ storage, core: createCore({ questions, storage, now: () => (t += 1000) }) });
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };

const correctId = (core, key) => { const s = core.getState().sessions[key]; return core.qmap.get(s.order[s.index]).correctAnswerId; };
const wrongId = (core, key) => { const s = core.getState().sessions[key]; const q = core.qmap.get(s.order[s.index]); return q.answers.find((a) => a.id !== q.correctAnswerId).id; };

test('база: 300 вопросов, 6 блоков по 50, у каждого есть правильный ответ', () => {
  assert.equal(questions.length, 300);
  assert.equal(new Set(questions.map((q) => q.id)).size, 300);
  for (let b = 1; b <= 6; b++) assert.equal(questions.filter((q) => q.blockId === b).length, 50);
  for (const q of questions) {
    assert.equal(q.answers.length, 5);
    assert.ok(q.answers.some((a) => a.id === q.correctAnswerId), 'нет правильного ответа в q' + q.id);
    assert.ok(!/^\s*[а-д]\)/.test(q.answers[0].text), 'метка варианта осталась в тексте');
  }
});

test('экзамен: 40 уникальных вопросов, ответы перемешаны, правильность — по id', () => {
  const { core } = make();
  core.startSession({ mode: 'exam' });
  const s = core.getState().sessions.active;
  assert.equal(s.order.length, EXAM_SIZE);
  assert.equal(new Set(s.order).size, EXAM_SIZE);
  let moved = 0;
  for (const id of s.order) {
    assert.deepEqual([...s.shuf[id]].sort(), core.qmap.get(id).answers.map((a) => a.id).sort());
    if (s.shuf[id][0] !== core.qmap.get(id).answers[0].id) moved++;
  }
  assert.ok(moved > 20, 'ответы должны перемешиваться');
});

test('экзамен: статистика не меняется до конца, затем фиксируется; результат считается верно', () => {
  const { core } = make();
  core.startSession({ mode: 'exam' });
  for (let i = 0; i < 40; i++) {
    assert.equal(core.getState().answers && Object.keys(core.getState().answers).length, 0, 'до завершения ответы не фиксируются');
    core.chooseAnswer('active', i < 30 ? correctId(core, 'active') : wrongId(core, 'active'));
    const done = core.nextQuestion('active');
    if (i < 39) assert.equal(done, null); else assert.equal(done.percent, 75);
  }
  const st = core.getState();
  assert.equal(st.history.length, 1);
  assert.equal(st.history[0].correct, 30);
  assert.equal(Object.keys(st.answers).length, 40);
  assert.equal(core.mistakeIds().length, 10);
});

test('нельзя пропустить вопрос и нельзя изменить ответ', () => {
  const { core } = make();
  core.startSession({ mode: 'learn', blockId: 1, orderType: 'seq' });
  assert.equal(core.nextQuestion('learn-1'), null);
  assert.equal(core.getState().sessions['learn-1'].index, 0);
  assert.equal(core.chooseAnswer('learn-1', wrongId(core, 'learn-1')), true);
  assert.equal(core.chooseAnswer('learn-1', correctId(core, 'learn-1')), false);
  const qid = core.getState().sessions['learn-1'].order[0];
  assert.equal(core.getState().answers[qid].last, false);
});

test('обучение: порядок «по порядку» и «случайный»', () => {
  const { core } = make();
  core.startSession({ mode: 'learn', blockId: 2, orderType: 'seq' });
  assert.deepEqual(core.getState().sessions['learn-2'].order, Array.from({ length: 50 }, (_, i) => 51 + i));
  core.startSession({ mode: 'learn', blockId: 2, orderType: 'random' });
  const o = core.getState().sessions['learn-2'].order;
  assert.equal(new Set(o).size, 50);
  assert.notDeepEqual(o, Array.from({ length: 50 }, (_, i) => 51 + i));
});

test('ошибки: попадают после неверного ответа и удаляются только после верного', () => {
  const { core } = make();
  core.startSession({ mode: 'learn', blockId: 1, orderType: 'seq' });
  core.chooseAnswer('learn-1', wrongId(core, 'learn-1'));
  assert.deepEqual(core.mistakeIds(), [1]);
  core.nextQuestion('learn-1');
  // повторное открытие вопроса без ответа ошибку не удаляет
  core.startSession({ mode: 'mistakes' });
  assert.deepEqual(core.mistakeIds(), [1]);
  core.chooseAnswer('active', correctId(core, 'active'));
  assert.deepEqual(core.mistakeIds(), []);
  const a = core.getState().answers[1];
  assert.deepEqual([a.c, a.w, a.last], [1, 1, true]);
});

test('вариант Б: изученные — уникальные вопросы, учитывается последний ответ', () => {
  const { core } = make();
  const qid = 42;
  for (let n = 0; n < 5; n++) { // один и тот же вопрос пять раз; последний ответ — неверный
    core.startSession({ mode: 'mistakes', ids: [qid], single: true });
    core.chooseAnswer('single', n < 4 ? correctId(core, 'single') : wrongId(core, 'single'));
    core.nextQuestion('single');
  }
  const s = core.computeStats();
  assert.equal(s.studied, 1);
  assert.equal(s.accuracy, 0);
  assert.equal(core.getState().history.length, 0, 'повтор одного вопроса не попадает в историю');
});

test('история попыток независима от последующих ответов', () => {
  const { core } = make();
  core.startSession({ mode: 'custom', count: 3 });
  const ids = [...core.getState().sessions.active.order];
  ids.forEach(() => { core.chooseAnswer('active', wrongId(core, 'active')); core.nextQuestion('active'); });
  const before = JSON.stringify(core.getState().history[0]);
  assert.equal(core.getState().history[0].percent, 0);
  core.startSession({ mode: 'mistakes' });
  const n = core.getState().sessions.active.order.length;
  for (let i = 0; i < n; i++) { core.chooseAnswer('active', correctId(core, 'active')); core.nextQuestion('active'); }
  assert.equal(core.mistakeIds().length, 0);
  const hist = core.getState().history;
  assert.equal(JSON.stringify(hist[0]), before, 'старая попытка не изменилась');
  assert.equal(hist[0].percent, 0);
  assert.equal(hist[1].percent, 100);
});

test('пользовательский тест и «все 300»: без повторов', () => {
  const { core } = make();
  core.startSession({ mode: 'custom', count: 123 });
  const o = core.getState().sessions.active.order;
  assert.equal(o.length, 123); assert.equal(new Set(o).size, 123);
  core.startSession({ mode: 'all', orderType: 'random' });
  assert.equal(new Set(core.getState().sessions.active.order).size, 300);
});

test('прогресс сохраняется и восстанавливается; «Продолжить» ведёт к месту остановки', () => {
  const { core, storage } = make();
  assert.equal(core.learnContinue().started, false);
  core.startSession({ mode: 'learn', blockId: 3, orderType: 'seq' });
  for (let i = 0; i < 11; i++) { core.chooseAnswer('learn-3', correctId(core, 'learn-3')); core.nextQuestion('learn-3'); }
  const core2 = createCore({ questions, storage });
  const c = core2.learnContinue();
  assert.equal(c.to, '/quiz/learn-3');
  assert.match(c.info, /вопрос 12 из 50/);
  assert.equal(core2.computeStats().studied, 11);
  assert.equal(core2.computeStats().blocks[2].progress, 22);
  // завершили блок → продолжить ведёт к следующему
  for (let i = 0; i < 39; i++) { core2.chooseAnswer('learn-3', correctId(core2, 'learn-3')); core2.nextQuestion('learn-3'); }
  assert.equal(core2.getState().history.length, 1);
  assert.equal(core2.learnContinue().to, '/learn/4');
});

test('избранное и сброс статистики (избранное сохраняется)', () => {
  const { core } = make();
  core.toggleFavorite(5); core.toggleFavorite(7); core.toggleFavorite(5);
  assert.deepEqual(core.getState().favorites, [7]);
  core.startSession({ mode: 'favorites' });
  assert.deepEqual(core.getState().sessions.active.order, [7]);
  core.chooseAnswer('active', wrongId(core, 'active')); core.nextQuestion('active');
  core.resetStats();
  const s = core.getState();
  assert.deepEqual([Object.keys(s.answers).length, s.history.length, s.favorites.length], [0, 0, 1]);
});

test('формулы 198–217: H_A(B) в тексте и ответ «а)» совпадает с независимым расчётом H(B|A)', () => {
  const fr = (str) => { const [a, b] = str.split('/').map(Number); return b ? a / b : a; };
  const H = (ps) => -ps.filter((p) => p > 0).reduce((s, p) => s + p * Math.log2(p), 0);
  for (let id = 198; id <= 217; id++) {
    const q = questions[id - 1];
    assert.ok(q.question.includes('H<sub>A</sub>(B)'), 'нет формулы в вопросе ' + id);
    const pa = q.tables[0][1].slice(1).map((c) => fr(c.t));
    const rows = q.tables[1].slice(2);
    const h = rows.reduce((s, r, i) => s + pa[i] * H(r.slice(1).map((c) => fr(c.t))), 0);
    const correct = q.answers.find((a) => a.id === q.correctAnswerId).text;
    assert.ok(Math.abs(h - fr(correct)) < 1e-9, `вопрос ${id}: расчёт ${h} ≠ ответ ${correct}`);
  }
});

test('защита от потери: conflictFor видит незавершённый тест с ответами и не мешает пустому', () => {
  const { core } = make();
  core.startSession({ mode: 'exam' });
  assert.equal(core.conflictFor({ mode: 'custom', count: 5 }), null, 'пока ответов нет — потерь нет');
  core.chooseAnswer('active', correctId(core, 'active')); core.nextQuestion('active');
  const c = core.conflictFor({ mode: 'all', orderType: 'seq' });
  assert.deepEqual([c.mode, c.answered, c.total], ['exam', 1, 40]);
  assert.equal(core.conflictFor({ mode: 'mistakes', ids: [1], single: true }), null, 'повтор одной ошибки не затирает экзамен');
  core.startSession({ mode: 'learn', blockId: 4, orderType: 'seq' });
  core.chooseAnswer('learn-4', correctId(core, 'learn-4'));
  assert.equal(core.conflictFor({ mode: 'learn', blockId: 4, orderType: 'random' }).label, 'Блок 4');
  assert.equal(core.conflictFor({ mode: 'learn', blockId: 5, orderType: 'random' }), null);
});

test('незавершённые тесты переживают перезапуск: экзамен и блок обучения независимы', () => {
  const { core, storage } = make();
  core.startSession({ mode: 'exam' });
  for (let i = 0; i < 7; i++) { core.chooseAnswer('active', wrongId(core, 'active')); core.nextQuestion('active'); }
  core.startSession({ mode: 'learn', blockId: 1, orderType: 'seq' });
  for (let i = 0; i < 3; i++) { core.chooseAnswer('learn-1', correctId(core, 'learn-1')); core.nextQuestion('learn-1'); }
  const core2 = createCore({ questions, storage });
  const st = core2.getState();
  assert.equal(st.sessions.active.index, 7);
  assert.equal(Object.keys(st.sessions.active.chosen).length, 7);
  assert.equal(st.sessions['learn-1'].index, 3);
  assert.equal(Object.keys(st.answers).length, 3, 'ответы экзамена не попали в статистику до завершения');
});

console.log(`\nУспешно: ${passed} тестов`);

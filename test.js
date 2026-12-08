'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {calculate, chain, updateCalendar, prepareRecord, copyRecord, eventsFor, pendingEvents, nearest, matches, rollover, validateBackup, KEY} = require('./script.js');
const fixed = date => ({type: 'fixed', date});
const relative = (from, days, dayType = 'calendar') => ({type: 'relative', from, days, dayType});
test('Отсчёт, выходные, праздники и переход года', () => {
  assert.equal(calculate(relative('2026-01-01', 1)), '2026-01-02');
  assert.equal(calculate(relative('2026-01-02', 1)), '2026-01-05');
  assert.equal(calculate(relative('2026-01-02', 1, 'working'), undefined, {'2026-01-05': false, '2026-01-06': false}), '2026-01-07');
  assert.equal(calculate(relative('2026-01-02', 1, 'working'), undefined, {'2026-01-03': true}), '2026-01-03');
  assert.equal(calculate(fixed('2027-01-01'), undefined, {'2027-01-01': false, '2027-01-04': false}), '2027-01-05');
  assert.equal(calculate(relative('2026-12-31', 1)), '2027-01-01');
});
test('Цепочка начинается от перенесённого срока, фиксированная дата независима', () => {
  assert.deepEqual(chain([fixed('2026-01-03'), relative(null, 1), fixed('2026-01-10'), relative(null, 1)]), ['2026-01-05', '2026-01-06', '2026-01-12', '2026-01-13']);
});
test('Ошибочные даты и ограничения не допускаются', () => {
  for (const rule of [fixed('2026-02-29'), relative('2026-01-01', 0), relative('2026-01-01', 1.5), relative('2026-01-01', 4000), relative('2026-01-01', 1, 'other')]) assert.throws(() => calculate(rule));
  assert.throws(() => calculate(fixed('9999-12-31'), undefined, {'9999-12-31': false}));
});
test('Изменение календаря пересчитывает записи целиком или не меняет их', () => {
  const state = {exceptions: {}, records: [{name: 'Пример', deadlines: [{rules: [fixed('2026-01-02')], dates: ['2026-01-02']}]}, {name: 'Черновик', draft: true}]};
  const next = updateCalendar(state, {'2026-01-02': false});
  assert.equal(next.records[0].deadlines[0].dates[0], '2026-01-05');
  assert.equal(state.records[0].deadlines[0].dates[0], '2026-01-02');
  const blocked = {};
  for (let t = Date.UTC(2026, 0, 2); t <= Date.UTC(2036, 0, 2); t += 86400000) blocked[new Date(t).toISOString().slice(0, 10)] = false;
  assert.throws(() => updateCalendar(state, blocked), /Пример/);
  assert.deepEqual(state.exceptions, {});
});
test('Проверка полей, несколько сроков и независимая цепочка', () => {
  const record = {name: ' Тестовая субсидия ', reportForm: 'Форма', documents: 'Документы', law: 'НПА', deadlines: [
    {name: 'Отчёт', rules: [relative('2026-01-01', 1), relative(null, 1), fixed('2026-01-10'), relative(null, 1)], completed: [true, false, true, false]},
    {name: 'Документы', rules: [fixed('2026-02-02')]}
  ]};
  const before = JSON.stringify(record);
  const result = prepareRecord(record, {}, 2026);
  assert.deepEqual(result.deadlines.map(item => item.dates), [['2026-01-02', '2026-01-05', '2026-01-12', '2026-01-13'], ['2026-02-02']]);
  assert.equal(JSON.stringify(record), before);
  assert.deepEqual(copyRecord(result).deadlines[0].completed, [false, false, false, false]);
  assert.deepEqual(result.deadlines[0].completed, [true, false, true, false]);
  assert.throws(() => prepareRecord({...record, name: ' '}, {}, 2026));
  assert.throws(() => prepareRecord({...record, deadlines: []}, {}, 2026));
  assert.throws(() => prepareRecord({...record, deadlines: [{name: '', rules: [fixed('2026-01-01')]}]}, {}, 2026));
  assert.throws(() => prepareRecord({...record, deadlines: [{name: 'Отчёт', rules: [fixed('2026-01-01'), relative(null, 1)]}]}, {}, 2026));
  assert.throws(() => prepareRecord({...record, deadlines: [{name: 'Отчёт', rules: [relative('2026-01-01', 0)]}]}, {}, 2026));
  assert.equal(prepareRecord({...record, deadlines: [{name: 'Отчёт', rules: [{...relative('', 1), source: 'year'}]}]}, {}, 2026).deadlines[0].dates[0], '2026-01-02');
});
test('Поиск, ближайшие и просроченные сроки, границы и совпадения', () => {
  const record = {name: 'Субсидия Б', year: 2026, reportForm: 'Квартальная форма', documents: 'Общий список', deadlines: [
    {name: 'Отчёт', documents: 'Справка', dates: ['2026-01-01', '2026-01-05', '2026-01-12', '2026-01-13'], completed: [false, false, false, false]},
    {name: 'Акт', dates: ['2026-01-05'], completed: [false]}
  ]};
  assert.equal(matches(record, 'сУбСиДиЯ'), true);
  assert.equal(matches(record, 'ФОРМА'), true);
  assert.equal(matches(record, 'справка'), true);
  assert.equal(matches(record, 'несуществующее'), false);
  assert.equal(matches(record, ''), true);
  assert.equal(nearest(record).date, '2026-01-01');
  record.deadlines[0].completed[0] = true;
  assert.equal(nearest(record).events.length, 2);
  const events = pendingEvents([record, {...record, name: 'Черновик', draft: true}, {...record, name: 'Прошлый год', year: 2025}], 2026, '2026-01-05');
  assert.deepEqual(events.map(item => item.date), ['2026-01-05', '2026-01-05', '2026-01-12']);
  assert.equal(events.some(item => item.date === '2026-01-13'), false);
  const sorted = pendingEvents([{...record, name: 'Яблоко'}, {...record, name: 'Абрикос'}], 2026, '2026-01-05');
  assert.deepEqual(sorted.slice(0, 4).map(item => item.name), ['Абрикос', 'Абрикос', 'Яблоко', 'Яблоко']);
  record.deadlines[0].completed[0] = false;
  assert.equal(pendingEvents([record], 2026, '2026-01-05')[0].date, '2026-01-01');
  assert.equal(pendingEvents([], 2026, '2026-01-05').length, 0);
  assert.equal(eventsFor({...record, draft: true}).length, 0);
  for (const deadline of record.deadlines) deadline.completed = deadline.dates.map(() => true);
  assert.equal(nearest(record), null);
  assert.equal(pendingEvents([record], 2026, '2026-01-05').length, 0);
  assert.equal(nearest({...record, draft: true}).draft, true);
});
test('Новый год сохраняет старые записи, переносит даты и создаёт исправляемые черновики', () => {
  const source = {exceptions: {}, records: [
    prepareRecord({name: 'Обычная', deadlines: [{name: 'Срок', rules: [fixed('2024-02-01')], completed: [true]}]}, {}, 2024),
    prepareRecord({name: 'Високосная', deadlines: [{name: 'Срок', rules: [fixed('2024-02-29')], completed: [true]}]}, {}, 2024),
    prepareRecord({name: 'Конкретная', deadlines: [{name: 'Срок', rules: [{...relative('2024-01-01', 1), source: 'date'}], completed: [true]}]}, {}, 2024)
  ]};
  const before = JSON.stringify(source);
  const result = rollover(source, 2024, 2025);
  assert.equal(JSON.stringify(source), before);
  assert.equal(result.records.length, 6);
  assert.equal(result.records[3].deadlines[0].rules[0].date, '2025-02-01');
  assert.equal(result.records[3].deadlines[0].completed[0], false);
  assert.equal(result.records[4].draft, true);
  assert.equal(result.records[4].deadlines[0].rules[0].date, '');
  assert.equal(result.records[5].draft, true);
  assert.equal(result.records[5].deadlines[0].rules[0].from, '');
  assert.equal(eventsFor(result.records[4]).length, 0);
  const draft = JSON.parse(JSON.stringify(result.records[4]));
  draft.deadlines[0].rules[0].date = '2025-02-28';
  assert.equal(prepareRecord(draft, {}, 2025).draft, false);
  assert.throws(() => rollover(result, 2024, 2025));
  assert.deepEqual(validateBackup({version: 1, data: result}), result);
});
test('При переносе года фиксированные даты сохраняют сдвиг относительно года записи', () => {
  const record = prepareRecord({name: 'Проверочная', deadlines: [
    {name: 'Текущий год', rules: [fixed('2026-02-10')]},
    {name: 'Следующий год', rules: [fixed('2027-01-15')]}
  ]}, {}, 2026);
  const result = rollover({exceptions: {}, records: [record]}, 2026, 2027);
  assert.deepEqual(result.records[1].deadlines.map(item => item.rules[0].date), ['2027-02-10', '2028-01-15']);
});
test('Резервная копия отклоняет повреждённые или несогласованные данные', () => {
  const year = new Date().getFullYear();
  const record = prepareRecord({name: 'Пример', deadlines: [{name: 'Срок', rules: [fixed(`${year}-01-01`)]}]}, {}, year);
  const backup = {version: 1, data: {workingYear: year, exceptions: {}, records: [record]}};
  assert.deepEqual(validateBackup(JSON.parse(JSON.stringify(backup))), backup.data);
  for (const corrupt of [null, {}, {version: 2, data: backup.data}, {version: 1, data: {exceptions: [], records: []}}, {version: 1, data: {exceptions: {'2026-02-29': true}, records: []}}]) assert.throws(() => validateBackup(corrupt));
  const altered = JSON.parse(JSON.stringify(backup)); altered.data.records[0].deadlines[0].dates[0] = `${year}-01-01`;
  if (record.deadlines[0].dates[0] === `${year}-01-01`) altered.data.records[0].deadlines[0].dates[0] = `${year}-01-02`;
  assert.throws(() => validateBackup(altered));
  altered.data.records[0].deadlines[0].completed = ['нет'];
  assert.throws(() => validateBackup(altered));
});
function browser(initial) {
  class Element {
    constructor() { this.value = ''; this.textContent = ''; this.children = []; this.handlers = {}; this.disabled = false; }
    addEventListener(name, handler) { this.handlers[name] = handler; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren() { this.children = []; }
    querySelector() { return this.button || (this.button = new Element()); }
    reset() { elements['exception-date'].value = ''; elements['exception-type'].value = 'false'; }
    focus() {}
    fire(name) { this.handlers[name]({preventDefault() {}}); }
  }
  const elements = Object.fromEntries(['exception-form', 'exception-date', 'exception-type', 'exceptions', 'message', 'cancel-edit'].map(id => [id, new Element()]));
  elements['exception-type'].value = 'false';
  const data = initial || {};
  const window = {document: {getElementById: id => elements[id], createElement: () => new Element()}, localStorage: {getItem: k => data[k] || null, setItem: (k, v) => {data[k] = v;}}, confirm: () => window.answer};
  vm.runInNewContext(fs.readFileSync('script.js', 'utf8'), {window});
  return {elements, data, window};
}
test('Добавление, изменение, дубликаты, отмена удаления и сохранение после перезагрузки', () => {
  const {elements: e, data, window} = browser();
  const submit = (date, type) => {e['exception-date'].value = date; e['exception-type'].value = type; e['exception-form'].fire('submit');};
  submit('2026-01-03', 'true');
  assert.equal(JSON.parse(data[KEY]).exceptions['2026-01-03'], true);
  submit('2026-01-03', 'false');
  assert.equal(JSON.parse(data[KEY]).exceptions['2026-01-03'], true);
  e.exceptions.children[0].children[1].fire('click');
  submit('2026-01-03', 'false');
  assert.equal(JSON.parse(data[KEY]).exceptions['2026-01-03'], false);
  assert.equal(browser(data).elements.exceptions.children.length, 1);
  window.answer = false; e.exceptions.children[0].children[2].fire('click');
  assert.equal(JSON.parse(data[KEY]).exceptions['2026-01-03'], false);
  window.answer = true; e.exceptions.children[0].children[2].fire('click');
  assert.deepEqual(JSON.parse(data[KEY]).exceptions, {});
});
